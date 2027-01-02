package native

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/container"
)

func TestExecLineQuotes(t *testing.T) {
	got := execLine([]string{"/usr/bin/php", "artisan", `say "hi"`, "50%", "$HOME", `a\b`})
	want := `"/usr/bin/php" "artisan" "say \"hi\"" "50%%" "$$HOME" "a\\b"`
	if got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

func nodeApp(t *testing.T) (*Manager, *fake, *Record) {
	f := &fake{t: t, active: true, repo: map[string]string{"package.json": `{"scripts":{"start":"node server.js"}}`}}
	m := manager(t, f)
	m.WorkerGrace = time.Millisecond
	m.BinDir = t.TempDir()
	if _, err := m.Build(context.Background(), args("rootadmin/api:3"), io.Discard); err != nil {
		t.Fatal(err)
	}
	rec, _ := m.Lookup("rootadmin/api:3")
	return m, f, rec
}

func TestWorkerRunsAsService(t *testing.T) {
	m, _, rec := nodeApp(t)
	w := container.RunArgs{Name: "ra-api-prod-3-w-queue", Image: rec.Image, Worker: true,
		Command: []string{"npm", "run", "queue"}, Env: map[string]string{"TOKEN": "s3cret"},
		Limits: container.Limits{MemoryMB: 128}, Slice: "ra-tenant-0123456789abcdef.slice"}
	res, err := m.Run(context.Background(), w, rec, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if res["worker"] != true || res["port"] != nil {
		t.Fatalf("result %v", res)
	}
	unit, _ := os.ReadFile(filepath.Join(m.UnitDir, "ra-api-prod-3-w-queue.service"))
	for _, want := range []string{
		`ExecStart="` + filepath.Join(m.NodeDir(), "bin", "npm") + `" "run" "queue"`,
		"Restart=always", "port-guard 0\n", "User=ra-api", "Slice=ra-tenant-0123456789abcdef.slice", "MemoryMax=128M", "ProtectSystem=strict",
	} {
		if !strings.Contains(string(unit), want) {
			t.Errorf("unit lacks %q:\n%s", want, unit)
		}
	}
	if strings.Contains(string(unit), "s3cret") {
		t.Fatal("secrets must stay in the env file")
	}
	if !m.Has("ra-api-prod-3-w-queue") {
		t.Fatal("worker not known")
	}
}

func TestWorkerThatExitsFails(t *testing.T) {
	m, f, rec := nodeApp(t)
	f.active = false
	_, err := m.Run(context.Background(), container.RunArgs{Name: "ra-api-prod-3-w-q", Image: rec.Image, Worker: true,
		Command: []string{"node", "worker.js"}}, rec, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "exited") {
		t.Fatalf("err = %v", err)
	}
	if m.Has("ra-api-prod-3-w-q") {
		t.Fatal("a failed worker must be removed")
	}
}

func TestResolveCommand(t *testing.T) {
	m, _, rec := nodeApp(t)
	if err := os.WriteFile(filepath.Join(m.BinDir, "php"), nil, 0o755); err != nil {
		t.Fatal(err)
	}
	cases := map[string]string{
		"php":         filepath.Join(m.BinDir, "php"),
		"./bin/run":   filepath.Join(rec.Release, "bin", "run"),
		"/usr/bin/sh": "/usr/bin/sh",
		"npx":         filepath.Join(m.NodeDir(), "bin", "npx"),
	}
	for in, want := range cases {
		got, err := m.resolve([]string{in, "x"}, rec, m.NodeDir())
		if err != nil || got[0] != want || got[1] != "x" {
			t.Errorf("%s: %v %v", in, got, err)
		}
	}
	for _, bad := range [][]string{{"../../etc/x"}, {"nope-not-here"}, {""}, {"php", "a\nb"}} {
		if _, err := m.resolve(bad, rec, m.NodeDir()); err == nil {
			t.Errorf("%q must be refused", bad)
		}
	}
}

func TestRunOnceIsSandboxed(t *testing.T) {
	m, f, rec := nodeApp(t)
	a := container.OnceArgs{Name: "ra-api-cron-0b7d8f6e-1111-4a2b-9c3d-123456789abc", Image: rec.Image,
		Command: []string{"node", "cron.js"}, Env: map[string]string{"TOKEN": "s3cret"},
		Limits: container.Limits{MemoryMB: 64}, TimeoutSeconds: 30, Slice: "ra-tenant-0123456789abcdef.slice"}
	var envSeen string
	exec0 := f.exec
	m.Exec = func(ctx context.Context, name string, args ...string) (string, int, error) {
		if name == "systemd-run" {
			for i, x := range args {
				if x == "-p" && strings.HasPrefix(args[i+1], "EnvironmentFile=") {
					b, _ := os.ReadFile(strings.TrimPrefix(args[i+1], "EnvironmentFile="))
					envSeen = string(b)
				}
			}
			f.calls = append(f.calls, name+" "+strings.Join(args, " "))
			return "done\n", 0, nil
		}
		return exec0(ctx, name, args...)
	}
	res, err := m.RunOnce(context.Background(), a, rec, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if res["exitCode"] != 0 || res["output"] != "done" {
		t.Fatalf("result %v", res)
	}
	call := f.calls[len(f.calls)-1]
	for _, want := range []string{"--unit=" + a.Name, "--uid=ra-api", "--wait", "-p ProtectSystem=strict",
		"-p RuntimeMaxSec=30", "port-guard 0", "--slice=ra-tenant-0123456789abcdef.slice", "-p MemoryMax=64M", "-- " + filepath.Join(m.NodeDir(), "bin", "node") + " cron.js"} {
		if !strings.Contains(call, want) {
			t.Errorf("call lacks %q: %s", want, call)
		}
	}
	if strings.Contains(call, "s3cret") || !strings.Contains(envSeen, `TOKEN="s3cret"`) {
		t.Fatalf("secrets must go through the env file: %s / %s", call, envSeen)
	}
	if _, err := os.Stat(m.envPath(a.Name)); err == nil {
		t.Fatal("env file left behind")
	}

	m.Exec = func(ctx context.Context, name string, args ...string) (string, int, error) {
		if name == "systemd-run" {
			return "oops\n", 2, nil
		}
		return exec0(ctx, name, args...)
	}
	if _, err := m.RunOnce(context.Background(), a, rec, io.Discard); err == nil || !strings.Contains(err.Error(), "exit code 2: oops") {
		t.Fatalf("err = %v", err)
	}
	a.TimeoutSeconds = 0
	if _, err := m.RunOnce(context.Background(), a, rec, io.Discard); err == nil {
		t.Fatal("a timeout is required")
	}
	static := &Record{Kind: KindStatic, Release: rec.Release}
	a.TimeoutSeconds = 5
	if _, err := m.RunOnce(context.Background(), a, static, io.Discard); err == nil {
		t.Fatal("static sites have nothing to run commands in")
	}
}
