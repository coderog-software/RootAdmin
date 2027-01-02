package container

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func good() RunArgs {
	return RunArgs{
		Name: "ra-site-production-3", Image: "rootadmin/site:3", Port: 20001, ContainerPort: 8080,
		Env:    map[string]string{"API_KEY": "s3cret", "NODE_ENV": "production"},
		Labels: map[string]string{"rootadmin.project": "abc"},
	}
}

func TestValidate(t *testing.T) {
	if err := (&RunArgs{}).Validate(); err == nil {
		t.Fatal("empty args must fail")
	}
	a := good()
	if err := a.Validate(); err != nil {
		t.Fatal(err)
	}
	bad := []func(*RunArgs){
		func(a *RunArgs) { a.Name = "nginx" },
		func(a *RunArgs) { a.Name = "ra-x --privileged" },
		func(a *RunArgs) { a.Image = "alpine:latest" },
		func(a *RunArgs) { a.Port = 22 },
		func(a *RunArgs) { a.Port = 80 },
		func(a *RunArgs) { a.ContainerPort = 0 },
		func(a *RunArgs) { a.Env = map[string]string{"BAD-KEY": "x"} },
		func(a *RunArgs) { a.Env = map[string]string{"A": "line1\nB=evil"} },
		func(a *RunArgs) { a.Labels = map[string]string{"com.docker.x": "y"} },
	}
	for i, f := range bad {
		a := good()
		f(&a)
		if err := a.Validate(); err == nil {
			t.Errorf("case %d should fail: %+v", i, a)
		}
	}
}

type fake struct {
	calls   [][]string
	running string
	envSeen string
}

func (f *fake) exec(_ context.Context, name string, args ...string) (string, int, error) {
	f.calls = append(f.calls, append([]string{name}, args...))
	switch args[0] {
	case "run":
		for i, a := range args {
			if a == "--env-file" {
				raw, _ := os.ReadFile(args[i+1])
				f.envSeen = string(raw)
			}
		}
		return "0123456789abcdef0123\n", 0, nil
	case "inspect":
		return f.running + "\n", 0, nil
	case "logs":
		return "Error: listen EADDRINUSE", 0, nil
	}
	return "", 0, nil
}

func TestRunPublishesOnLoopbackAndKeepsSecretsOffArgv(t *testing.T) {
	f := &fake{running: "true"}
	dir := filepath.Join(t.TempDir(), "env")
	m := &Manager{Exec: f.exec, EnvDir: dir, Dial: func(context.Context, string) error { return nil }}
	out, err := m.Run(context.Background(), good(), io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if out["healthy"] != true {
		t.Errorf("out = %v", out)
	}
	var run []string
	for _, c := range f.calls {
		if c[1] == "run" {
			run = c
		}
	}
	joined := strings.Join(run, " ")
	if !strings.Contains(joined, "--publish 127.0.0.1:20001:8080") || !strings.HasSuffix(joined, "-- rootadmin/site:3") {
		t.Errorf("run = %s", joined)
	}
	if strings.Contains(joined, "s3cret") {
		t.Error("env values must not be on the command line")
	}
	if f.envSeen != "API_KEY=s3cret\nNODE_ENV=production\n" {
		t.Errorf("env file = %q", f.envSeen)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Error("env file must be removed after start")
	}
}

func TestRunRemovesUnhealthyContainer(t *testing.T) {
	f := &fake{running: "false"}
	m := &Manager{Exec: f.exec, EnvDir: t.TempDir(), Dial: func(context.Context, string) error { return errors.New("refused") }}
	_, err := m.Run(context.Background(), good(), io.Discard)
	if err == nil || !strings.Contains(err.Error(), "exited") || !strings.Contains(err.Error(), "EADDRINUSE") {
		t.Fatalf("err = %v", err)
	}
	last := f.calls[len(f.calls)-1]
	if strings.Join(last, " ") != "docker rm --force -- ra-site-production-3" {
		t.Errorf("last call = %v", last)
	}
}

func TestRemoveOnlyManagedNames(t *testing.T) {
	f := &fake{}
	m := &Manager{Exec: f.exec}
	if _, err := m.Remove(context.Background(), "postgres"); err == nil {
		t.Fatal("must refuse containers RootAdmin did not create")
	}
	if _, err := m.Remove(context.Background(), "ra-site-production-2"); err != nil {
		t.Fatal(err)
	}
}

func TestWorkerLimitsAndCommand(t *testing.T) {
	f := &fake{running: "true"}
	m := &Manager{Exec: f.exec, EnvDir: t.TempDir(), WorkerGrace: 1, Dial: func(context.Context, string) error { return errors.New("no port") }}
	a := good()
	a.Name = "ra-site-prod-3-w-queue"
	a.Worker, a.Port, a.ContainerPort = true, 0, 0
	a.Command = []string{"php", "artisan", "queue:work"}
	a.Limits = Limits{MemoryMB: 256, CPUs: 0.5}
	a.Slice = "ra-tenant-0123456789abcdef.slice"
	if _, err := m.Run(context.Background(), a, io.Discard); err != nil {
		t.Fatal(err)
	}
	var run string
	for _, c := range f.calls {
		if c[1] == "run" {
			run = strings.Join(c, " ")
		}
	}
	if strings.Contains(run, "--publish") {
		t.Error("workers must not publish ports")
	}
	for _, want := range []string{"--memory 256m", "--cpus 0.50", "--pids-limit 512", "--cgroup-parent ra-tenant-0123456789abcdef.slice", "-- rootadmin/site:3 php artisan queue:work"} {
		if !strings.Contains(run, want) {
			t.Errorf("run missing %q: %s", want, run)
		}
	}
	bad := good()
	bad.Limits = Limits{MemoryMB: 4}
	if err := bad.Validate(); err == nil {
		t.Error("tiny memory limits must be refused")
	}
}

func TestHealthPathNeedsSuccess(t *testing.T) {
	f := &fake{running: "true"}
	codes := []int{502, 503, 200}
	m := &Manager{Exec: f.exec, EnvDir: t.TempDir(),
		HTTPGet: func(_ context.Context, url string) (int, error) {
			if url != "http://127.0.0.1:20001/health" {
				t.Errorf("url = %s", url)
			}
			c := codes[0]
			codes = codes[1:]
			return c, nil
		}}
	a := good()
	a.HealthPath = "/health"
	a.HealthSeconds = 10
	if _, err := m.Run(context.Background(), a, io.Discard); err != nil {
		t.Fatal(err)
	}
	if len(codes) != 0 {
		t.Error("expected retries until 200")
	}
	a.HealthPath = "http://evil/"
	if err := a.Validate(); err == nil {
		t.Error("health path must be a path")
	}
}

func TestRunOnce(t *testing.T) {
	calls := [][]string{}
	m := &Manager{EnvDir: t.TempDir(), Exec: func(_ context.Context, name string, args ...string) (string, int, error) {
		calls = append(calls, args)
		if args[0] == "run" {
			return "migrated 3 tables\n", 0, nil
		}
		return "", 0, nil
	}}
	a := OnceArgs{Name: "ra-site-cron-7", Image: "rootadmin/site:3", Command: []string{"php", "artisan", "schedule:run"}, TimeoutSeconds: 60}
	out, err := m.RunOnce(context.Background(), a, io.Discard)
	if err != nil || out["exitCode"] != 0 {
		t.Fatalf("out=%v err=%v", out, err)
	}
	run := strings.Join(calls[1], " ")
	if !strings.Contains(run, "run --rm --name ra-site-cron-7") || strings.Contains(run, "--publish") {
		t.Errorf("run = %s", run)
	}
	a.Command = nil
	if _, err := m.RunOnce(context.Background(), a, io.Discard); err == nil {
		t.Error("a command is required")
	}
}

func TestMeshBindAndRegistryImages(t *testing.T) {
	f := &fake{running: "true"}
	var dialed string
	m := &Manager{Exec: f.exec, EnvDir: t.TempDir(),
		Dial:        func(_ context.Context, addr string) error { dialed = addr; return nil },
		MeshAddress: func() string { return "10.88.0.2" }}
	a := good()
	a.Image = "10.88.0.1:5443/rootadmin/site:3"
	a.BindIP = "10.88.0.2"
	if _, err := m.Run(context.Background(), a, io.Discard); err != nil {
		t.Fatal(err)
	}
	var run string
	for _, c := range f.calls {
		if c[1] == "run" {
			run = strings.Join(c, " ")
		}
	}
	if !strings.Contains(run, "--publish 10.88.0.2:20001:8080") || dialed != "10.88.0.2:20001" {
		t.Fatalf("run = %s, dialed %s", run, dialed)
	}
	for _, bad := range []func(*RunArgs){
		func(a *RunArgs) { a.BindIP = "10.88.0.9" }, // not this server's mesh address
		func(a *RunArgs) { a.BindIP = "0.0.0.0" },   // never every interface
		func(a *RunArgs) { a.Image = "203.0.113.7:5000/rootadmin/site:3" },
	} {
		b := good()
		bad(&b)
		if _, err := m.Run(context.Background(), b, io.Discard); err == nil {
			t.Fatalf("expected %+v to be refused", b)
		}
	}
	noMesh := &Manager{Exec: f.exec, EnvDir: t.TempDir(), Dial: m.Dial}
	b := good()
	b.BindIP = "10.88.0.2"
	if _, err := noMesh.Run(context.Background(), b, io.Discard); err == nil {
		t.Fatal("without a mesh address nothing may publish beyond loopback")
	}
}

func TestCustomerNetworks(t *testing.T) {
	a := good()
	a.Network = "ra-net-0123456789abcdef"
	if err := a.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"ra-net-xyz", "host", "bridge", "ra-net-0123456789ABCDEF"} {
		a.Network = bad
		if a.Validate() == nil {
			t.Errorf("network %q must be refused", bad)
		}
	}
}
