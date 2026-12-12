package jobs

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/coderog-software/rootadmin/agent/internal/config"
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
