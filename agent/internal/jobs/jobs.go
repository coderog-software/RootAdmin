// Package jobs runs the small, fixed set of actions the control plane may
// ask for. There is no shell and no free-form command: each kind maps to
// one exact program and argument list, and service actions must be on the
// agent's local allow-list.
package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/config"
)

// Job is one unit of work from the control plane.
type Job struct {
	ID   string          `json:"id"`
	Kind string          `json:"kind"`
	Args json.RawMessage `json:"args"`
}

// Exec runs a program and returns its combined output and exit code.
// Replaceable in tests.
type Exec func(ctx context.Context, name string, args ...string) (output string, exitCode int, err error)

// Runner executes jobs.
type Runner struct {
	Config *config.Config
	Exec   Exec
	Now    func() time.Time
}

// NewRunner uses the real system.
func NewRunner(cfg *config.Config) *Runner {
	return &Runner{Config: cfg, Exec: systemExec, Now: time.Now}
}

type serviceArgs struct {
	Service string `json:"service"`
}

// Run executes a job and returns its output, or an error the panel will show.
func (r *Runner) Run(ctx context.Context, j Job) (any, error) {
	switch j.Kind {
	case "ping":
		return map[string]any{"pong": true, "agentTime": r.Now().UTC().Format(time.RFC3339)}, nil

	case "service.status":
		svc, err := parseService(j.Args)
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		out, code, err := r.Exec(ctx, "systemctl", "is-active", "--", svc)
		if err != nil && code < 0 {
			return nil, fmt.Errorf("systemctl: %w", err)
		}
		state := strings.TrimSpace(out)
		return map[string]any{"service": svc, "state": state, "active": state == "active"}, nil

	case "service.restart":
		svc, err := parseService(j.Args)
		if err != nil {
			return nil, err
		}
		if !r.Config.AllowsService(svc) {
			return nil, fmt.Errorf("service %q is not in this agent's allowed_services", svc)
		}
		ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
		defer cancel()
		out, code, err := r.Exec(ctx, "systemctl", "restart", "--", svc)
		if err != nil || code != 0 {
			return nil, fmt.Errorf("restart %s failed (exit %d): %s", svc, code, clip(out, 500))
		}
		return map[string]any{"service": svc, "restarted": true}, nil
	}
	return nil, fmt.Errorf("unknown job kind %q", j.Kind)
}

func parseService(raw json.RawMessage) (string, error) {
	var a serviceArgs
	if err := json.Unmarshal(raw, &a); err != nil {
		return "", errors.New("invalid job arguments")
	}
	if !config.ServiceName.MatchString(a.Service) {
		return "", fmt.Errorf("invalid service name %q", a.Service)
	}
	return a.Service, nil
}

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n] + "…"
	}
	return s
}

func systemExec(ctx context.Context, name string, args ...string) (string, int, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	out, err := cmd.CombinedOutput()
	if cmd.ProcessState == nil {
		return string(out), -1, err
	}
	return string(out), cmd.ProcessState.ExitCode(), err
}
