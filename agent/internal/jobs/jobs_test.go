package jobs

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/edge"
)

type call struct {
	name string
	args []string
}

func runner(allowed ...string) (*Runner, *[]call) {
	calls := &[]call{}
	r := NewRunner(&config.Config{AllowedServices: allowed})
	r.Exec = func(_ context.Context, name string, args ...string) (string, int, error) {
		*calls = append(*calls, call{name, args})
		return "active\n", 0, nil
	}
	return r, calls
}

func job(kind, svc string) Job {
	args, _ := json.Marshal(map[string]string{"service": svc})
	return Job{ID: "1", Kind: kind, Args: args}
}

func TestPing(t *testing.T) {
	r, _ := runner()
	out, err := r.Run(context.Background(), Job{Kind: "ping"})
	if err != nil || out.(map[string]any)["pong"] != true {
		t.Fatalf("ping: %v %v", out, err)
	}
}

func TestStatusUsesFixedArguments(t *testing.T) {
	r, calls := runner()
	out, err := r.Run(context.Background(), job("service.status", "nginx"))
	if err != nil {
		t.Fatal(err)
	}
	if out.(map[string]any)["active"] != true {
		t.Errorf("out = %v", out)
	}
	c := (*calls)[0]
	if c.name != "systemctl" || strings.Join(c.args, " ") != "is-active -- nginx" {
		t.Errorf("call = %+v", c)
	}
}

func TestRestartNeedsAllowList(t *testing.T) {
	r, calls := runner("nginx")
	if _, err := r.Run(context.Background(), job("service.restart", "postgresql")); err == nil {
		t.Fatal("restart of a service that is not allowed must fail")
	}
	if len(*calls) != 0 {
		t.Fatal("nothing may run for a refused job")
	}
	if _, err := r.Run(context.Background(), job("service.restart", "nginx")); err != nil {
		t.Fatal(err)
	}
	if strings.Join((*calls)[0].args, " ") != "restart -- nginx" {
		t.Errorf("call = %+v", (*calls)[0])
	}
}

func TestRejectsBadInput(t *testing.T) {
	r, calls := runner("nginx")
	for _, svc := range []string{"-H evil", "../../etc", "a b", "nginx;reboot", ""} {
		if _, err := r.Run(context.Background(), job("service.status", svc)); err == nil {
			t.Errorf("service %q should be rejected", svc)
		}
	}
	if _, err := r.Run(context.Background(), Job{Kind: "shell", Args: []byte(`{}`)}); err == nil {
		t.Error("unknown kinds must be rejected")
	}
	if len(*calls) != 0 {
		t.Errorf("unexpected calls: %+v", *calls)
	}
}

func TestEdgeJobsNeedEdgeConfig(t *testing.T) {
	r, _ := runner()
	for _, k := range []string{"edge.apply", "edge.status"} {
		if _, err := r.Run(context.Background(), Job{Kind: k, Args: []byte(`{}`)}); err == nil || !strings.Contains(err.Error(), "not enabled") {
			t.Errorf("%s without edge config: %v", k, err)
		}
	}
	r.Config.Edge = &config.Edge{CaddyAdminURL: "http://127.0.0.1:1"}
	if _, err := r.Run(context.Background(), Job{Kind: "edge.apply", Args: []byte(`{"routes":[],"exec":"x"}`)}); err == nil {
		t.Error("unknown argument fields must be rejected")
	}
}

func TestBuildNeedsBuildsEnabled(t *testing.T) {
	r, _ := runner()
	_, err := r.Run(context.Background(), Job{Kind: "build.run", Args: []byte(`{}`)})
	if err == nil || !strings.Contains(err.Error(), "not enabled") {
		t.Fatalf("err = %v", err)
	}
}

func TestFirewallNeedsOptIn(t *testing.T) {
	r, _ := runner()
	called := false
	r.Security.Exec = func(_ context.Context, name string, args ...string) (string, int, error) {
		called = true
		return "", 0, nil
	}
	args, _ := json.Marshal(map[string]any{"rules": []any{}})
	if _, err := r.Run(context.Background(), Job{Kind: "firewall.apply", Args: args}); err == nil {
		t.Fatal("firewall.apply must be refused unless firewall.enabled is set")
	}
	if called {
		t.Error("no command may run when the firewall is not enabled")
	}
	r.Config.Firewall = &config.Firewall{Enabled: true}
	bad, _ := json.Marshal(map[string]any{"rules": []any{}, "extra": 1})
	if _, err := r.Run(context.Background(), Job{Kind: "firewall.apply", Args: bad}); err == nil {
		t.Fatal("unknown arguments must be refused")
	}
}

func TestFleetJobsNeedOptIn(t *testing.T) {
	r, _ := runner()
	for _, kind := range []string{"mesh.init", "mesh.apply", "fleet.key", "registry.run", "image.pull"} {
		if _, err := r.Run(context.Background(), Job{Kind: kind, Args: []byte(`{}`)}); err == nil || !strings.Contains(err.Error(), "fleet.enabled") {
			t.Fatalf("%s: err = %v", kind, err)
		}
	}
	// A fleet server without builds runs only copies published on its mesh address.
	r.Config.Fleet = &config.Fleet{Enabled: true}
	run := []byte(`{"name":"ra-shop-prod-1","image":"rootadmin/shop:1","port":20000,"containerPort":3000}`)
	if _, err := r.Run(context.Background(), Job{Kind: "container.run", Args: run}); err == nil || !strings.Contains(err.Error(), "builds.enabled") {
		t.Fatalf("a loopback container needs builds.enabled: %v", err)
	}
	if _, err := r.Run(context.Background(), Job{Kind: "build.run", Args: []byte(`{}`)}); err == nil {
		t.Fatal("fleet alone must not allow builds")
	}
}

func TestLocalRoutesWinOverPanelRoutes(t *testing.T) {
	got := withLocalRoutes(
		[]edge.Route{{Host: "app.example.com", Upstream: "127.0.0.1:20000"}, {Host: "panel.example.com", Upstream: "127.0.0.1:9999"}},
		[]config.LocalRoute{{Host: "panel.example.com", Upstream: "127.0.0.1:3333"}},
	)
	if len(got) != 2 || got[0].Host != "app.example.com" || got[1].Upstream != "127.0.0.1:3333" {
		t.Fatalf("got %+v", got)
	}
	if out := withLocalRoutes(nil, nil); out != nil {
		t.Fatalf("want nil, got %+v", out)
	}
}
