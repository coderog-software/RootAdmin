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
	"github.com/coderog-software/rootadmin/agent/internal/tenant"
	"io"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/addon"
	"github.com/coderog-software/rootadmin/agent/internal/backup"
	"github.com/coderog-software/rootadmin/agent/internal/build"
	"github.com/coderog-software/rootadmin/agent/internal/compose"
	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/container"
	"github.com/coderog-software/rootadmin/agent/internal/cpanel"
	"github.com/coderog-software/rootadmin/agent/internal/edge"
	"github.com/coderog-software/rootadmin/agent/internal/fleet"
	"github.com/coderog-software/rootadmin/agent/internal/mail"
	"github.com/coderog-software/rootadmin/agent/internal/native"
	"github.com/coderog-software/rootadmin/agent/internal/security"
	"github.com/coderog-software/rootadmin/agent/internal/update"
	"github.com/coderog-software/rootadmin/agent/internal/wake"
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
	// Tenants writes customers' systemd slices (M19).
	Tenants *tenant.Manager
	Exec    Exec
	Now     func() time.Time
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
	// CPanel imports sites from cPanel backups (M18).
	CPanel *cpanel.Manager
	// Shield keeps the edge routes and rate-limit blocks (M15).
	Shield *edge.Shield
	// Waker serves the wake page of sleeping projects (M16), or nil.
	Waker *wake.Waker
	// Security reads the security posture and applies firewall rules (M15).
	Security *security.Scanner
	// Fleet joins the WireGuard mesh and the private registry (M16).
	Fleet *fleet.Manager
	// Native builds and runs projects without Docker (M19).
	Native *native.Manager
	// Compose builds and runs projects' own Docker Compose stacks (M19).
	Compose *compose.Manager
	// Mail runs the mail server (M21).
	Mail *mail.Manager
	// ConfigPath is where Config was loaded from (docker.install saves it).
	ConfigPath string
	// Restart asks the agent to restart itself (systemd brings it back),
	// so new settings take effect. Nil does nothing.
	Restart func()
	// Version is the running agent's version.
	Version string
	// Updater replaces this agent with the panel's version, or nil when that
	// is off or rootadmin-update takes care of it (the panel's own server).
	Updater *update.Updater
	// PanelHost: the panel runs here, so its updates and channel do too.
	PanelHost bool
	// Logs opens a live log for a job; nil discards output.
	Logs func(jobID string) io.WriteCloser
}

// BackupTimeout bounds one backup or restore.
const BackupTimeout = 6 * time.Hour

// BuildTimeout bounds one build, clone included.
const BuildTimeout = 30 * time.Minute

var errEdgeOff = errors.New("edge is not enabled on this agent; set edge.caddy_admin_url in agent.json")

var errFirewallOff = errors.New("firewall management is not enabled on this agent; set firewall.enabled in agent.json")

var errFleetOff = errors.New("multi-server projects are not enabled on this agent; set fleet.enabled in agent.json")

var errDockerManageOff = errors.New("Docker management is not enabled on this agent; set docker.manage in agent.json")

var errNativeOff = errors.New("native projects are not enabled on this agent; set native.enabled in agent.json")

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
	fl := &fleet.Manager{
		Exec:     fleet.Exec(systemExec),
		Dir:      filepath.Join(cfg.DataDir, "fleet"),
		CertsDir: "/etc/docker/certs.d",
		Dial:     container.TCPDial,
	}
	r := &Runner{
		Fleet:   fl,
		Config:  cfg,
		Exec:    systemExec,
		Now:     time.Now,
		Tenants: &tenant.Manager{Exec: tenant.Exec(systemExec)},
		Builder: &build.Builder{WorkDir: cfg.BuildDir(), Run: build.SystemStream},
		Containers: &container.Manager{
			Exec:        container.Exec(systemExec),
			EnvDir:      filepath.Join(cfg.DataDir, "env"),
			Dial:        container.TCPDial,
			MeshAddress: fl.Address,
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
	r.Native = &native.Manager{
		Exec:        native.Exec(systemExec),
		Stream:      build.SystemStream,
		SitesDir:    cfg.SitesDir(),
		StateDir:    filepath.Join(cfg.DataDir, "native"),
		WorkDir:     filepath.Join(cfg.DataDir, "native-builds"),
		RuntimesDir: "/opt/rootadmin/runtimes",
	}
	r.Compose = &compose.Manager{
		Exec:    container.Exec(systemExec),
		Stream:  build.SystemStream,
		Dir:     filepath.Join(cfg.DataDir, "compose"),
		WorkDir: filepath.Join(cfg.DataDir, "compose-builds"),
		Dial:    container.TCPDial,
	}
	r.Mail = &mail.Manager{
		Exec:     mail.Exec(systemExec),
		BinDir:   "/opt/rootadmin/mail",
		WebDir:   "/opt/rootadmin/webmail",
		DataDir:  "/var/lib/rootadmin/mail",
		StateDir: cfg.DataDir,
		UnitDir:  "/etc/systemd/system",
		CaddyDir: cfg.CaddyDir(),
		Arch:     runtime.GOARCH,
	}
	if cfg.Mail != nil {
		r.Mail.Base, r.Mail.WebBase = cfg.Mail.DownloadBase, cfg.Mail.WebmailBase
	}
	r.CPanel = &cpanel.Manager{
		Pipe:       backup.SystemPipe,
		Exec:       container.Exec(systemExec),
		Containers: r.Containers,
		Dir:        filepath.Join(cfg.DataDir, "imports"),
	}
	return r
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
		if r.Waker != nil {
			caddy.WakeAddr = r.Config.Edge.Wake()
		}
		out, err := r.Shield.Apply(ctx, caddy, r.withWebmail(withStatic(withLocalRoutes(a.Routes, r.Config.Edge.LocalRoutes), r.Native.Sites())))
		if err == nil && r.Waker != nil {
			var sleeping []string
			for _, rt := range a.Routes {
				if rt.Sleeping && !rt.Suspended {
					sleeping = append(sleeping, rt.Host)
				}
			}
			r.Waker.SetSleeping(sleeping)
		}
		return out, err

	case "mail.install", "mail.status", "mail.apply", "mail.remove", "mail.stop", "mail.queue", "mail.queue.set":
		return r.runMail(ctx, j)

	case "edge.bans":
		if r.Config.Edge == nil {
			return nil, errEdgeOff
		}
		return map[string]any{"bans": r.Shield.Bans()}, nil

	case "build.run":
		var a build.Args
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		slice, err := r.slice(ctx, a.Tenant)
		if err != nil {
			return nil, err
		}
		a.Slice = slice
		if a.Engine == "compose" {
			return r.buildCompose(ctx, j.ID, a)
		}
		useNative, err := r.buildEngine(a.Engine)
		if err != nil {
			return nil, err
		}
		log := r.openLog(j.ID)
		defer log.Close()
		ctx, cancel := context.WithTimeout(ctx, BuildTimeout)
		defer cancel()
		var res *build.Result
		if useNative {
			res, err = r.Native.Build(ctx, a, log)
			// Automatic engine: what cannot build natively uses Docker when it is on.
			if errors.Is(err, native.ErrNeedsDocker) && a.Engine == "" && r.Config.BuildsEnabled() {
				fmt.Fprintf(log, "==> %v; building with Docker instead\n", err)
				res, err = r.Builder.Build(ctx, a, log)
			}
		} else {
			res, err = r.Builder.Build(ctx, a, log)
		}
		if err != nil {
			fmt.Fprintf(log, "==> Failed: %v\n", err)
			return nil, err
		}
		return res, nil

	case "container.run":
		var a container.RunArgs
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		slice, err := r.slice(ctx, a.Tenant)
		if err != nil {
			return nil, err
		}
		a.Slice = slice
		if n := a.Tenant.NetworkName(); n != "" && a.Network != "" {
			a.Network = n
		}
		if rec, ok := r.Compose.Lookup(a.Image); ok {
			if !r.Config.BuildsEnabled() {
				return nil, errBuildsOff
			}
			log := r.openLog(j.ID)
			defer log.Close()
			ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
			defer cancel()
			res, err := r.Compose.Run(ctx, a, rec, log)
			if err != nil {
				fmt.Fprintf(log, "==> Failed: %v\n", err)
			}
			return res, err
		}
		if rec, ok := r.Native.Lookup(a.Image); ok {
			if !r.Config.NativeEnabled() {
				return nil, errNativeOff
			}
			log := r.openLog(j.ID)
			defer log.Close()
			ctx, cancel := context.WithTimeout(ctx, 11*time.Minute)
			defer cancel()
			res, err := r.Native.Run(ctx, a, rec, log)
			if err != nil {
				fmt.Fprintf(log, "==> Failed: %v\n", err)
			}
			return res, err
		}
		// A fleet server without builds may still run copies for a project
		// on another server (M16): only on its mesh address.
		if !r.Config.BuildsEnabled() && !(r.Config.FleetEnabled() && a.BindIP != "") {
			return nil, errBuildsOff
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
		var a container.OnceArgs
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		slice, err := r.slice(ctx, a.Tenant)
		if err != nil {
			return nil, err
		}
		a.Slice = slice
		if n := a.Tenant.NetworkName(); n != "" && a.Network != "" {
			a.Network = n
		}
		if _, ok := r.Compose.Lookup(a.Image); ok {
			return nil, errors.New("one-off commands and cron jobs are not available for compose stacks")
		}
		if rec, ok := r.Native.Lookup(a.Image); ok {
			if !r.Config.NativeEnabled() {
				return nil, errNativeOff
			}
			log := r.openLog(j.ID)
			defer log.Close()
			res, err := r.Native.RunOnce(ctx, a, rec, log)
			if err != nil {
				fmt.Fprintf(log, "==> Failed: %v\n", err)
			}
			return res, err
		}
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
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
		var a struct {
			Name string `json:"name"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if r.Native.Has(a.Name) {
			return r.Native.Remove(ctx, a.Name)
		}
		if r.Compose.Has(a.Name) {
			return r.Compose.Remove(ctx, a.Name)
		}
		if !r.Config.BuildsEnabled() && !r.Config.FleetEnabled() {
			if r.Config.NativeEnabled() {
				// No Docker here, so there is no container by that name.
				return map[string]any{"name": a.Name, "removed": true}, nil
			}
			return nil, errBuildsOff
		}
		return r.Containers.Remove(ctx, a.Name)

	case "container.logs":
		var a struct {
			Name string `json:"name"`
			Tail int    `json:"tail"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		native := r.Native.Has(a.Name)
		if !native && !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		log := r.openLog(j.ID)
		defer log.Close()
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		if native {
			return r.Native.Logs(ctx, a.Name, a.Tail, log)
		}
		if r.Compose.Has(a.Name) {
			return r.Compose.Logs(ctx, a.Name, a.Tail, log)
		}
		return r.Containers.Logs(ctx, a.Name, a.Tail, log)

	case "addon.run":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a addon.Args
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		slice, err := r.slice(ctx, a.Tenant)
		if err != nil {
			return nil, err
		}
		a.Slice = slice
		a.Network = a.Tenant.NetworkName()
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

	case "project.volumes.remove":
		var a struct {
			Project string `json:"project"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		if !r.Config.BuildsEnabled() {
			// No Docker here, so there are no volumes.
			return map[string]any{"removed": []string{}}, nil
		}
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		return r.Compose.RemoveVolumes(ctx, a.Project)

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

	case "cpanel.site":
		if !r.Config.BuildsEnabled() {
			return nil, errBuildsOff
		}
		var a cpanel.Args
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		log := r.openLog(j.ID)
		defer log.Close()
		ctx, cancel := context.WithTimeout(ctx, BackupTimeout)
		defer cancel()
		return r.CPanel.Site(ctx, a, log)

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

	case "docker.install":
		if !r.Config.DockerManaged() {
			return nil, errDockerManageOff
		}
		if err := strictJSON(j.Args, &struct{}{}); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
		defer cancel()
		return r.installDocker(ctx, j.ID)

	case "agent.update":
		return r.updateAgent(ctx, j)

	case "panel.update":
		return r.updatePanel(ctx, j.Args)

	case "panel.channel":
		return r.setChannel(ctx, j.Args)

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

	case "mesh.init", "mesh.apply", "mesh.status", "fleet.key", "registry.trust",
		"registry.run", "image.push", "image.pull":
		if !r.Config.FleetEnabled() {
			return nil, errFleetOff
		}
		return r.runFleet(ctx, j)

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

// runFleet handles the multi-server jobs (M16 part 2).
func (r *Runner) runFleet(ctx context.Context, j Job) (any, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	switch j.Kind {
	case "mesh.init":
		var a fleet.InitArgs
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		return r.Fleet.MeshInit(ctx, a)
	case "mesh.apply":
		var a struct {
			Peers []fleet.Peer `json:"peers"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		return r.Fleet.MeshApply(ctx, a.Peers)
	case "mesh.status":
		return r.Fleet.MeshStatus(ctx, r.Now())
	case "fleet.key":
		var a struct {
			Name string `json:"name"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		return r.Fleet.PublicKey(a.Name)
	case "registry.trust":
		var a fleet.TrustArgs
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		return r.Fleet.RegistryTrust(a)
	case "registry.run":
		var a fleet.RunArgs
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		return r.Fleet.RegistryRun(ctx, a)
	case "image.push", "image.pull":
		var a struct {
			Image  string `json:"image"`
			Target string `json:"target,omitempty"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		log := r.openLog(j.ID)
		defer log.Close()
		if j.Kind == "image.push" {
			if _, ok := r.Native.Lookup(a.Image); ok {
				return nil, errors.New("this build was made without Docker, so other servers cannot run it: build the project again")
			}
			return r.Fleet.Push(ctx, a.Image, a.Target, log)
		}
		return r.Fleet.Pull(ctx, a.Image, log)
	}
	return nil, fmt.Errorf("unknown job kind %q", j.Kind)
}

// withLocalRoutes adds the server's own routes from its config. A local route
// wins over a panel route for the same host, so the panel cannot move the
// address it is reached on.
// buildEngine picks native or Docker for a build.run job.
func (r *Runner) buildEngine(engine string) (useNative bool, err error) {
	switch engine {
	case "native":
		if !r.Config.NativeEnabled() {
			return false, errNativeOff
		}
		return true, nil
	case "docker":
		if !r.Config.BuildsEnabled() {
			return false, errBuildsOff
		}
		return false, nil
	}
	if r.Config.NativeEnabled() {
		return true, nil
	}
	if r.Config.BuildsEnabled() {
		return false, nil
	}
	return false, errors.New("builds are not enabled on this agent; set native.enabled in agent.json, or install Docker")
}

// buildCompose builds a project's own compose stack; it needs Docker.
func (r *Runner) buildCompose(ctx context.Context, jobID string, a build.Args) (any, error) {
	if !r.Config.BuildsEnabled() {
		return nil, errors.New("compose projects need Docker on this server: install it from the server's page first")
	}
	log := r.openLog(jobID)
	defer log.Close()
	ctx, cancel := context.WithTimeout(ctx, BuildTimeout)
	defer cancel()
	res, err := r.Compose.Build(ctx, a, log)
	if err != nil {
		fmt.Fprintf(log, "==> Failed: %v\n", err)
		return nil, err
	}
	return res, nil
}

// withStatic serves native static and PHP sites (M19): a route whose
// upstreams are all copies of the same site gets its folders.
func withStatic(routes []edge.Route, sites map[string]native.Site) []edge.Route {
	if len(sites) == 0 {
		return routes
	}
	out := make([]edge.Route, len(routes))
	for i, rt := range routes {
		out[i] = rt
		ups := rt.Upstreams
		if len(ups) == 0 {
			ups = []string{rt.Upstream}
		}
		site, ok := sites[ups[0]]
		for _, u := range ups[1:] {
			if other, also := sites[u]; !also || other.PHPRoot != site.PHPRoot {
				ok = false
			}
		}
		if ok {
			out[i].Root, out[i].PHPRoot = site.Root, site.PHPRoot
		}
	}
	return out
}

func withLocalRoutes(routes []edge.Route, local []config.LocalRoute) []edge.Route {
	if len(local) == 0 {
		return routes
	}
	mine := map[string]bool{}
	for _, l := range local {
		mine[l.Host] = true
	}
	out := make([]edge.Route, 0, len(routes)+len(local))
	for _, rt := range routes {
		if !mine[rt.Host] {
			out = append(out, rt)
		}
	}
	for _, l := range local {
		out = append(out, edge.Route{Host: l.Host, Upstream: l.Upstream})
	}
	return out
}

// slice makes sure a customer's slice exists and returns its name; "" when
// the job is not a customer's.
func (r *Runner) slice(ctx context.Context, t *tenant.Tenant) (string, error) {
	if t == nil {
		return "", nil
	}
	if r.Tenants == nil {
		r.Tenants = &tenant.Manager{Exec: tenant.Exec(r.Exec)}
	}
	return r.Tenants.Ensure(ctx, t)
}
