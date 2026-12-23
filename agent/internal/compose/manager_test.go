package compose

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/coderog-software/rootadmin/agent/internal/build"
	"github.com/coderog-software/rootadmin/agent/internal/container"
)

const sha = "0123456789abcdef0123456789abcdef01234567"

type fake struct {
	calls   []string
	file    string // the compose file written by "git clone"
	config  func(dir string) string
	upFails bool
	dialErr error
}

func (f *fake) stream(_ context.Context, dir string, _ []string, w io.Writer, name string, args ...string) error {
	f.calls = append(f.calls, name+" "+strings.Join(args, " "))
	switch {
	case name == "git" && args[0] == "clone":
		dest := args[len(args)-1]
		_ = os.MkdirAll(filepath.Join(dest, "app"), 0o755)
		_ = os.WriteFile(filepath.Join(dest, "app", "Dockerfile"), []byte("FROM scratch\n"), 0o644)
		return os.WriteFile(filepath.Join(dest, "compose.yaml"), []byte(f.file), 0o644)
	case name == "git" && args[0] == "rev-parse":
		fmt.Fprintln(w, sha)
	case name == "git" && args[0] == "log":
		fmt.Fprintln(w, "Add stack")
	}
	return nil
}

func (f *fake) exec(_ context.Context, name string, args ...string) (string, int, error) {
	line := name + " " + strings.Join(args, " ")
	f.calls = append(f.calls, line)
	switch {
	case strings.Contains(line, " config --format json --output "):
		dir := args[indexOf(args, "--project-directory")+1]
		out := args[len(args)-1]
		return "", 0, os.WriteFile(out, []byte(f.config(dir)), 0o600)
	case strings.HasPrefix(line, "docker image inspect"):
		return "postgres@sha256:aaaa\n", 0, nil
	case strings.Contains(line, " up --detach") && f.upFails:
		return "boom", 1, nil
	case strings.HasPrefix(line, "docker inspect"):
		return "true\n", 0, nil
	}
	return "", 0, nil
}

func indexOf(list []string, s string) int {
	for i, v := range list {
		if v == s {
			return i
		}
	}
	return -1
}

func manager(t *testing.T, f *fake) *Manager {
	dir := t.TempDir()
	return &Manager{
		Exec: f.exec, Stream: f.stream, Dir: filepath.Join(dir, "state"), WorkDir: filepath.Join(dir, "work"),
		Dial: func(context.Context, string) error { return f.dialErr }, Poll: 1,
	}
}

func stackConfig(dir string) string {
	return `{"name":"ra-shop-build","services":{
		"web":{"build":{"context":"` + dir + `/app","dockerfile":"Dockerfile"},"expose":["3000"]},
		"db":{"image":"postgres:18","volumes":[{"type":"volume","source":"data","target":"/var/lib/postgresql"}]}},
		"volumes":{"data":{"name":"ra-shop-build_data"}}}`
}

func goodArgs() build.Args {
	return build.Args{BuildID: "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", RepoURL: "https://example.com/shop.git",
		Branch: "main", Image: "rootadmin/shop:7", Engine: "compose", Token: "tok-secret"}
}

func TestBuildAndRun(t *testing.T) {
	f := &fake{file: "services:\n  web:\n    build: ./app\n", config: stackConfig}
	m := manager(t, f)
	ba := goodArgs()
	ba.Slice = "ra-tenant-0123456789abcdef.slice"
	res, err := m.Build(context.Background(), ba, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if res.Framework != "compose" || res.Image != "rootadmin/shop:7" || res.Commit != sha {
		t.Fatalf("result %+v", res)
	}
	all := strings.Join(f.calls, "\n")
	for _, want := range []string{
		"docker compose --env-file " + os.DevNull + " --project-name ra-shop-build --file ",
		"docker build --progress plain --tag rootadmin/shop-web:7", "--cgroup-parent ra-tenant-0123456789abcdef.slice -- ",
		"/app/Dockerfile", " pull --ignore-buildable", "docker image inspect --format {{index .RepoDigests 0}} -- postgres:18",
	} {
		if !strings.Contains(all, want) {
			t.Fatalf("missing %q in\n%s", want, all)
		}
	}
	rec, ok := m.Lookup("rootadmin/shop:7")
	if !ok || rec.Web != "web" || rec.ContainerPort != 3000 {
		t.Fatalf("record %+v %v", rec, ok)
	}
	svcs := asMap(rec.Spec["services"])
	if asMap(svcs["web"])["image"] != "rootadmin/shop-web:7" || asMap(svcs["web"])["build"] != nil {
		t.Fatalf("web %v", svcs["web"])
	}
	if asMap(svcs["db"])["image"] != "postgres@sha256:aaaa" {
		t.Fatalf("db not pinned: %v", svcs["db"])
	}
	if entries, _ := os.ReadDir(m.WorkDir); len(entries) != 0 {
		t.Fatal("checkout left behind")
	}

	f.calls = nil
	a := container.RunArgs{Name: "ra-shop-ab12", Image: "rootadmin/shop:7", Port: 21000, ContainerPort: 8080,
		Env: map[string]string{"DATABASE_URL": "postgres://db/shop"}, Network: "rootadmin", Slice: "ra-tenant-0123456789abcdef.slice"}
	out, err := m.Run(context.Background(), a, rec, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if out["healthy"] != true || out["services"] != 2 {
		t.Fatalf("run %v", out)
	}
	all = strings.Join(f.calls, "\n")
	if !strings.Contains(all, "docker volume create --label rootadmin.managed=true --label rootadmin.project=shop -- ra-vol-shop-data") ||
		!strings.Contains(all, " up --detach --remove-orphans --no-build") {
		t.Fatalf("calls:\n%s", all)
	}
	if !m.Has("ra-shop-ab12") {
		t.Fatal("stack not recorded")
	}
	st, _ := os.Stat(m.runPath("ra-shop-ab12"))
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("stack file mode %v", st.Mode())
	}
	raw, _ := os.ReadFile(m.runPath("ra-shop-ab12"))
	var run Spec
	_ = json.Unmarshal(raw, &run)
	web := asMap(asMap(run["services"])["web"])
	port := web["ports"].([]any)[0].(map[string]any)
	if port["target"] != float64(3000) || port["published"] != "21000" {
		t.Fatalf("port %v", port)
	}
	if _, err := m.Remove(context.Background(), "ra-shop-ab12"); err != nil || m.Has("ra-shop-ab12") {
		t.Fatalf("remove: %v", err)
	}
	if strings.Contains(strings.Join(f.calls, "\n"), "volume rm") {
		t.Fatal("removing a stack removed its volumes")
	}
}

func TestBuildRefusesBadFiles(t *testing.T) {
	f := &fake{file: "services:\n  web:\n    image: a\n    env_file: /etc/shadow\n", config: stackConfig}
	if _, err := manager(t, f).Build(context.Background(), goodArgs(), io.Discard); err == nil || !strings.Contains(err.Error(), "env_file") {
		t.Fatalf("env_file: %v", err)
	}
	f = &fake{file: "x", config: func(string) string {
		return `{"services":{"web":{"image":"a","privileged":true}}}`
	}}
	if _, err := manager(t, f).Build(context.Background(), goodArgs(), io.Discard); err == nil || !strings.Contains(err.Error(), "privileged") {
		t.Fatalf("privileged: %v", err)
	}
	f = &fake{file: "x", config: func(string) string {
		return `{"services":{"api":{"image":"a"},"worker":{"image":"b"}}}`
	}}
	if _, err := manager(t, f).Build(context.Background(), goodArgs(), io.Discard); err == nil || !strings.Contains(err.Error(), "name the one") {
		t.Fatalf("no web: %v", err)
	}
	a := goodArgs()
	a.ComposeFile = "../x.yml"
	if _, err := manager(t, f).Build(context.Background(), a, io.Discard); err == nil {
		t.Fatal("accepted ../ compose file")
	}
}

func TestComposeFileLinkOut(t *testing.T) {
	dir := t.TempDir()
	_ = os.Symlink("/etc/hostname", filepath.Join(dir, "compose.yaml"))
	if _, err := findFile(dir, ""); err == nil {
		t.Fatal("followed a link out of the repository")
	}
}

func TestRunFailureTakesTheStackDown(t *testing.T) {
	f := &fake{file: "x", config: stackConfig, dialErr: errors.New("refused")}
	m := manager(t, f)
	if _, err := m.Build(context.Background(), goodArgs(), io.Discard); err != nil {
		t.Fatal(err)
	}
	rec, _ := m.Lookup("rootadmin/shop:7")
	a := container.RunArgs{Name: "ra-shop-ab12", Image: "rootadmin/shop:7", Port: 21000, ContainerPort: 3000, HealthSeconds: 1}
	if _, err := m.Run(context.Background(), a, rec, io.Discard); err == nil {
		t.Fatal("unhealthy stack reported up")
	}
	if m.Has("ra-shop-ab12") || !strings.Contains(strings.Join(f.calls, "\n"), " down --remove-orphans") {
		t.Fatal("failed stack left running")
	}
	a.Worker, a.Port, a.ContainerPort = true, 0, 0
	if _, err := m.Run(context.Background(), a, rec, io.Discard); err == nil {
		t.Fatal("ran a compose stack as a worker")
	}
}

func TestRemoveVolumes(t *testing.T) {
	var calls []string
	m := &Manager{Exec: func(_ context.Context, name string, args ...string) (string, int, error) {
		line := name + " " + strings.Join(args, " ")
		calls = append(calls, line)
		switch {
		case strings.Contains(line, "volume ls"):
			// Only names of this project are removed, whatever the label says.
			return "ra-vol-shop-db-data\nother\n", 0, nil
		case strings.Contains(line, "volume inspect"):
			return "ra-vol-shop-data\n", 0, nil
		}
		return "", 0, nil
	}}
	out, err := m.RemoveVolumes(context.Background(), "shop")
	if err != nil {
		t.Fatal(err)
	}
	got := strings.Join(out["removed"].([]string), ",")
	if !strings.Contains(got, "ra-vol-shop-db-data") || !strings.Contains(got, "ra-vol-shop-data") || strings.Contains(got, "other") {
		t.Fatalf("removed %s", got)
	}
	if _, err := m.RemoveVolumes(context.Background(), "../x"); err == nil {
		t.Fatal("bad slug accepted")
	}
}
