package jobs

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/edge"
	"github.com/coderog-software/rootadmin/agent/internal/native"
)

func TestDockerInstallNeedsOptIn(t *testing.T) {
	r, calls := runner()
	if _, err := r.Run(context.Background(), Job{Kind: "docker.install", Args: []byte(`{}`)}); err == nil || !strings.Contains(err.Error(), "docker.manage") {
		t.Fatalf("err = %v", err)
	}
	if len(*calls) != 0 {
		t.Fatal("nothing may run unless docker.manage is set")
	}
	r.Config.Docker = &config.Docker{Manage: true}
	if _, err := r.Run(context.Background(), Job{Kind: "docker.install", Args: []byte(`{"package":"evil"}`)}); err == nil {
		t.Fatal("arguments must be refused")
	}
}

func TestDockerInstallTurnsOnContainers(t *testing.T) {
	r, calls := runner()
	dir := t.TempDir()
	r.Config.ControlPlaneURL = "http://127.0.0.1:3333"
	r.Config.DataDir = dir
	r.Config.Docker = &config.Docker{Manage: true}
	r.ConfigPath = filepath.Join(dir, "agent.json")
	restarted := false
	r.Restart = func() { restarted = true }
	out, err := r.Run(context.Background(), Job{ID: "j", Kind: "docker.install", Args: []byte(`{}`)})
	if err != nil {
		t.Fatal(err)
	}
	if len(*calls) != len(dockerSteps)+2 || !strings.Contains(fmt.Sprint((*calls)[len(dockerSteps)]), "docker-compose-v2") || (*calls)[1].name != "env" || !strings.Contains(strings.Join((*calls)[1].args, " "), "apt-get install -y -q docker.io") {
		t.Fatalf("calls = %v", *calls)
	}
	if !r.Config.BuildsEnabled() || !restarted || out.(map[string]any)["restarting"] != true {
		t.Fatalf("builds=%v restarted=%v out=%v", r.Config.BuildsEnabled(), restarted, out)
	}
	saved, err := config.Load(r.ConfigPath)
	if err != nil || !saved.BuildsEnabled() {
		t.Fatalf("saved config: %v %v", saved, err)
	}
	if info, _ := os.Stat(r.ConfigPath); info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode())
	}
	// Already on: no restart needed.
	restarted = false
	if _, err := r.Run(context.Background(), Job{Kind: "docker.install", Args: []byte(`{}`)}); err != nil || restarted {
		t.Fatalf("second run: %v restarted=%v", err, restarted)
	}
}

func TestDockerInstallStopsOnFailure(t *testing.T) {
	r, _ := runner()
	r.Config.Docker = &config.Docker{Manage: true}
	r.Exec = func(_ context.Context, name string, args ...string) (string, int, error) {
		return "E: Unable to locate package docker.io", 100, nil
	}
	if _, err := r.Run(context.Background(), Job{Kind: "docker.install", Args: []byte(`{}`)}); err == nil || r.Config.BuildsEnabled() {
		t.Fatalf("err=%v builds=%v", err, r.Config.BuildsEnabled())
	}
}

func TestWithStatic(t *testing.T) {
	roots := map[string]native.Site{"127.0.0.1:20001": {Root: "/s/a/public/1"}, "127.0.0.1:20002": {Root: "/s/a/public/1"}, "127.0.0.1:20005": {Root: "/s/p/public/2", PHPRoot: "/s/p/releases/2/public"}}
	out := withStatic([]edge.Route{
		{Host: "a.example.com", Upstream: "127.0.0.1:20001"},
		{Host: "b.example.com", Upstream: "127.0.0.1:20009"},
		{Host: "c.example.com", Upstream: "127.0.0.1:20001", Upstreams: []string{"127.0.0.1:20001", "127.0.0.1:20002"}},
		{Host: "d.example.com", Upstream: "127.0.0.1:20001", Upstreams: []string{"127.0.0.1:20001", "127.0.0.1:20009"}},
		{Host: "e.example.com", Upstream: "127.0.0.1:20005"},
	}, roots)
	if out[0].Root != "/s/a/public/1" || out[1].Root != "" || out[2].Root != "/s/a/public/1" || out[3].Root != "" ||
		out[4].PHPRoot != "/s/p/releases/2/public" || out[4].Root != "/s/p/public/2" || out[0].PHPRoot != "" {
		t.Fatalf("%+v", out)
	}
}

func TestNativeBuildNeedsOptIn(t *testing.T) {
	r, _ := runner()
	args := []byte(`{"buildId":"0b7d8f6e-1111-4a2b-9c3d-123456789abc","repoUrl":"https://example.com/a.git","branch":"main","image":"rootadmin/a:1","engine":"native"}`)
	if _, err := r.Run(context.Background(), Job{Kind: "build.run", Args: args}); err == nil || !strings.Contains(err.Error(), "native.enabled") {
		t.Fatalf("err = %v", err)
	}
	bad := []byte(`{"buildId":"0b7d8f6e-1111-4a2b-9c3d-123456789abc","repoUrl":"https://example.com/a.git","branch":"main","image":"rootadmin/a:1","engine":"podman"}`)
	r.Config.Native = &config.Native{Enabled: true}
	r.Native.Stream = func(context.Context, string, []string, io.Writer, string, ...string) error {
		t.Fatal("nothing may run for an invalid engine")
		return nil
	}
	if _, err := r.Run(context.Background(), Job{Kind: "build.run", Args: bad}); err == nil {
		t.Fatal("invalid engine accepted")
	}
}

func TestRemoveWithoutDockerOnNativeServer(t *testing.T) {
	r, calls := runner()
	r.Config.Native = &config.Native{Enabled: true}
	r.Native.UnitDir = t.TempDir()
	r.Native.StateDir = t.TempDir()
	out, err := r.Run(context.Background(), Job{Kind: "container.remove", Args: []byte(`{"name":"ra-x-prod-1"}`)})
	if err != nil || out.(map[string]any)["removed"] != true || len(*calls) != 0 {
		t.Fatalf("%v %v %v", out, err, *calls)
	}
}
