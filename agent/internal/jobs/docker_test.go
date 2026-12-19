package jobs

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/coderog-software/rootadmin/agent/internal/config"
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
	if len(*calls) != len(dockerSteps) || (*calls)[1].name != "env" || !strings.Contains(strings.Join((*calls)[1].args, " "), "apt-get install -y -q docker.io") {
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
