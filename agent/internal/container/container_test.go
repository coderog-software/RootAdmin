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
