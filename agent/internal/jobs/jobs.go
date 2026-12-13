// Package jobs runs the small, fixed set of actions the control plane may
// ask for. There is no shell and no free-form command: each kind maps to
// one exact program and argument list, and service actions must be on the
// agent's local allow-list.
package jobs

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/addon"
	"github.com/coderog-software/rootadmin/agent/internal/backup"
	"github.com/coderog-software/rootadmin/agent/internal/build"
	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/container"
	"github.com/coderog-software/rootadmin/agent/internal/edge"
	"github.com/coderog-software/rootadmin/agent/internal/security"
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
	// Roots verifies served certificates; nil means the system pool.
	Roots *x509.CertPool
	// Builder runs build.run jobs (one at a time).
	Builder *build.Builder
	// Containers runs container.run and container.remove jobs.
	Containers *container.Manager
	// Addons runs addon.run and addon.remove jobs (databases, storage).
	Addons *addon.Manager
	// Backups runs backup.* jobs (module M12).
	Backups *backup.Manager
	// Shield keeps the edge routes and rate-limit blocks (M15).
	Shield *edge.Shield
	// Security reads the security posture and applies firewall rules (M15).
	Security *security.Scanner
	// Logs opens a live log for a job; nil discards output.
	Logs func(jobID string) io.WriteCloser
}

// BackupTimeout bounds one backup or restore.
const BackupTimeout = 6 * time.Hour

// BuildTimeout bounds one build, clone included.
const BuildTimeout = 30 * time.Minute

var errEdgeOff = errors.New("edge is not enabled on this agent; set edge.caddy_admin_url in agent.json")

var errFirewallOff = errors.New("firewall management is not enabled on this agent; set firewall.enabled in agent.json")

var errBuildsOff = errors.New("builds and deploys are not enabled on this agent; set builds.enabled in agent.json")

func (r *Runner) openLog(id string) io.WriteCloser {
	if r.Logs == nil {
		return nopCloser{io.Discard}
	}
	return r.Logs(id)
}

type nopCloser struct{ io.Writer }

func (nopCloser) Close() error { return nil }

func strictJSON(raw json.RawMessage, v any) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return errors.New("invalid job arguments")
	}
	return nil
}

// NewRunner uses the real system.
func NewRunner(cfg *config.Config) *Runner {
	return &Runner{
		Config:  cfg,
		Exec:    systemExec,
		Now:     time.Now,
		Builder: &build.Builder{WorkDir: cfg.BuildDir(), Run: build.SystemStream},
		Containers: &container.Manager{
			Exec:   container.Exec(systemExec),
			EnvDir: filepath.Join(cfg.DataDir, "env"),
			Dial:   container.TCPDial,
		},
		Addons: &addon.Manager{
			Exec: container.Exec(systemExec),
			Dir:  filepath.Join(cfg.DataDir, "addons"),
			Dial: container.TCPDial,
		},
		Shield:   edge.NewShield(),
		Security: &security.Scanner{Exec: security.Exec(systemExec), Exists: security.FileExists},
		Backups: &backup.Manager{
			Pipe: backup.SystemPipe,
			Exec: container.Exec(systemExec),
			Dir:  filepath.Join(cfg.DataDir, "backups"),
		},
	}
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
	case "edge.apply":
		if r.Config.Edge == nil {
			return nil, errEdgeOff
		}
		var a struct {
			Routes []edge.Route `json:"routes"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
		defer cancel()
		caddy := edge.NewCaddy(r.Config.Edge.CaddyAdminURL)
		caddy.AccessLogAddr = r.Config.Edge.AccessLog()
		return r.Shield.Apply(ctx, caddy, a.Routes)

	case "edge.bans":
		if r.Config.Edge == nil {
			return nil, errEdgeOff
		}
		return map[string]any{"bans": r.Shield.Bans()}, nil

	case "build.run":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a build.Args
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		log := r.openLog(j.ID)
		defer log.Close()
		ctx, cancel := context.WithTimeout(ctx, BuildTimeout)
		defer cancel()
		res, err := r.Builder.Build(ctx, a, log)
		if err != nil {
			fmt.Fprintf(log, "==> Failed: %v\n", err)
			return nil, err
		}
		return res, nil

	case "container.run":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a container.RunArgs
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		log := r.openLog(j.ID)
		defer log.Close()
		ctx, cancel := context.WithTimeout(ctx, 11*time.Minute)
		defer cancel()
		res, err := r.Containers.Run(ctx, a, log)
		if err != nil {
			fmt.Fprintf(log, "==> Failed: %v\n", err)
			return nil, err
		}
		return res, nil

	case "container.once":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a container.OnceArgs
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		log := r.openLog(j.ID)
		defer log.Close()
		res, err := r.Containers.RunOnce(ctx, a, log)
		if err != nil {
			fmt.Fprintf(log, "==> Failed: %v\n", err)
			return nil, err
		}
		return res, nil

	case "container.remove":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a struct {
			Name string `json:"name"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		return r.Containers.Remove(ctx, a.Name)

	case "container.logs":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a struct {
			Name string `json:"name"`
			Tail int    `json:"tail"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		log := r.openLog(j.ID)
		defer log.Close()
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		return r.Containers.Logs(ctx, a.Name, a.Tail, log)

	case "addon.run":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a addon.Args
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		log := r.openLog(j.ID)
		defer log.Close()
		// The first run may pull a large image.
		ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
		defer cancel()
		res, err := r.Addons.Run(ctx, a, log)
		if err != nil {
			fmt.Fprintf(log, "==> Failed: %v\n", err)
			return nil, err
		}
		return res, nil

	case "addon.remove":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a struct {
			Name       string `json:"name"`
			DeleteData bool   `json:"deleteData"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		return r.Addons.Remove(ctx, a.Name, a.DeleteData)

	case "backup.create", "backup.restore":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a backup.Args
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		log := r.openLog(j.ID)
		defer log.Close()
		ctx, cancel := context.WithTimeout(ctx, BackupTimeout)
		defer cancel()
		if j.Kind == "backup.create" {
			return r.Backups.Create(ctx, a, log)
		}
		return r.Backups.Restore(ctx, a, log)

	case "backup.delete", "backup.test":
		var a backup.Args
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if j.Kind == "backup.delete" {
			return r.Backups.Delete(ctx, a)
		}
		return r.Backups.Test(ctx, a)

	case "security.scan":
		return r.Security.Scan(ctx, r.Now()), nil

	case "firewall.apply":
		if !r.Config.FirewallEnabled() {
			return nil, errFirewallOff
		}
		var a struct {
			Rules []security.Rule `json:"rules"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		defer cancel()
		return r.Security.Apply(ctx, a.Rules)

	case "edge.status":
		if r.Config.Edge == nil {
			return nil, errEdgeOff
		}
		var a struct {
			Host string `json:"host"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		addr := r.Config.Edge.TLSAddr
		if addr == "" {
			addr = "127.0.0.1:443"
		}
		return edge.Status(ctx, addr, a.Host, r.Roots)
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
