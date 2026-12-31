package native

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/container"
)

// Workers and one-off commands (cron jobs) of native projects. A worker is a
// systemd service like an app copy, with no port; a one-off command is a
// transient systemd unit that the agent waits for. Both run as the
// project's user, in the build's release, with the same sandbox as apps.

// onceRe names one-off runs; the panel adds a job id, so it is longer
// than a copy's name.
var onceRe = regexp.MustCompile(`^ra-[a-z0-9][a-z0-9-]{0,120}$`)

// hardening is the sandbox every native process gets, as systemd
// properties. Writable folders and limits are added per process.
var hardening = []string{
	"NoNewPrivileges=yes",
	"CapabilityBoundingSet=",
	"ProtectSystem=strict",
	"ProtectHome=yes",
	"PrivateTmp=yes",
	"PrivateDevices=yes",
	"ProtectKernelTunables=yes",
	"ProtectKernelModules=yes",
	"ProtectKernelLogs=yes",
	"ProtectControlGroups=yes",
	"ProtectClock=yes",
	"ProtectHostname=yes",
	"RestrictSUIDSGID=yes",
	"RestrictNamespaces=yes",
	"RestrictRealtime=yes",
	"LockPersonality=yes",
	"RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX",
	"UMask=0077",
}

// reservedPorts are loopback ports a project may not listen on: the panel's,
// the agent's, and those of other projects' copies. Without this, an app
// could take one over while its owner restarts and receive its traffic.
// Only enforced where systemd is built with BPF_FRAMEWORK (Debian 13, Ubuntu
// 26.04); Debian 12 and Ubuntu 22.04 and 24.04 ignore it.
var reservedPorts = []string{
	"SocketBindDeny=tcp:2019-2022",
	"SocketBindDeny=tcp:3333",
	fmt.Sprintf("SocketBindDeny=tcp:%d-%d", container.MinPort, container.MaxPort),
}

// execArg quotes one argument for a systemd command line: double quotes,
// with backslashes and quotes escaped, and % and $ doubled so systemd
// expands neither specifiers nor variables.
func execArg(s string) string {
	s = strings.NewReplacer(`\`, `\\`, `"`, `\"`, "%", "%%", "$", "$$").Replace(s)
	return `"` + s + `"`
}

func execLine(argv []string) string {
	q := make([]string, len(argv))
	for i, a := range argv {
		q[i] = execArg(a)
	}
	return strings.Join(q, " ")
}

func (m *Manager) binDir() string {
	if m.BinDir == "" {
		return "/usr/bin"
	}
	return m.BinDir
}

// runtimeFor makes sure the project's language runtime is installed and
// returns its Node.js folder ("" for PHP projects).
func (m *Manager) runtimeFor(ctx context.Context, rec *Record, log io.Writer) (string, error) {
	switch rec.Kind {
	case KindStatic:
		return "", errors.New("a static site has no process to run commands in; set the project's runtime to Docker")
	case KindPHP:
		_, _, err := m.EnsurePHP(ctx, log)
		return "", err
	case KindPython:
		_, err := m.EnsurePython(ctx, log)
		return "", err
	}
	return m.EnsureNode(ctx, log)
}

// resolve turns the panel's argv into one systemd can start: node, npm
// and npx come from the agent's Node.js, a path with a slash is inside the
// release, and other names are looked up in the system's bin folder.
func (m *Manager) resolve(argv []string, rec *Record, nodeDir string) ([]string, error) {
	if len(argv) == 0 || argv[0] == "" {
		return nil, errors.New("a command is required")
	}
	for _, a := range argv {
		if strings.ContainsAny(a, "\x00\r\n") {
			return nil, errors.New("the command has a control character")
		}
	}
	out := append([]string(nil), argv...)
	name := argv[0]
	switch {
	case nodeDir != "" && (name == "node" || name == "npm" || name == "npx"):
		out[0] = filepath.Join(nodeDir, "bin", name)
		return out, nil
	case filepath.IsAbs(name):
		return out, nil
	case strings.Contains(name, "/"):
		p := filepath.Join(rec.Release, name)
		if rel, err := filepath.Rel(rec.Release, p); err != nil || rel == ".." || strings.HasPrefix(rel, "../") {
			return nil, fmt.Errorf("%s is outside the project", name)
		}
		out[0] = p
		return out, nil
	}
	dirs := []string{m.binDir(), "/bin"}
	if rec.Kind == KindPython {
		dirs = append([]string{venvBin(rec.Release)}, dirs...)
	}
	if nodeDir != "" {
		dirs = append([]string{filepath.Join(nodeDir, "bin")}, dirs...)
	}
	for _, d := range dirs {
		p := filepath.Join(d, name)
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			out[0] = p
			return out, nil
		}
	}
	return nil, fmt.Errorf("%s was not found on this server", name)
}

// processEnv is what the agent adds to a worker's or command's environment.
func processEnv(rec *Record, base, nodeDir string) map[string]string {
	env := map[string]string{"HOME": filepath.Join(base, "data"), "PATH": pathFor(nodeDir)}
	switch rec.Kind {
	case KindPython:
		env["PATH"] = venvBin(rec.Release) + ":/usr/bin:/bin"
		env["VIRTUAL_ENV"] = filepath.Dir(venvBin(rec.Release))
		// The release is read-only to the app: no .pyc files, and logs
		// reach the journal as they are written.
		env["PYTHONDONTWRITEBYTECODE"] = "1"
		env["PYTHONUNBUFFERED"] = "1"
	case KindPHP:
	default:
		env["NODE_ENV"] = "production"
	}
	return env
}

func processWritable(rec *Record, base string) []string {
	w := []string{filepath.Join(base, "data")}
	if rec.Framework == "laravel" {
		w = append(w, filepath.Join(rec.Release, "bootstrap", "cache"))
	}
	return w
}

// runWorker starts a worker copy: the project's command as a service with
// no port. Healthy means it is still running after a grace period.
func (m *Manager) runWorker(ctx context.Context, a container.RunArgs, rec *Record, log io.Writer) (map[string]any, error) {
	if _, err := os.Stat(rec.Release); err != nil {
		return nil, fmt.Errorf("the files of this build are gone; build again")
	}
	nodeDir, err := m.runtimeFor(ctx, rec, log)
	if err != nil {
		return nil, err
	}
	argv, err := m.resolve(a.Command, rec, nodeDir)
	if err != nil {
		return nil, err
	}
	base := filepath.Dir(filepath.Dir(rec.Release))
	res, err := m.startService(ctx, a, rec, service{
		start:    argv,
		env:      processEnv(rec, base, nodeDir),
		writable: processWritable(rec, base),
	}, log)
	if err != nil {
		return nil, err
	}
	res["worker"] = true
	delete(res, "port")
	return res, nil
}

func (m *Manager) workerGrace() time.Duration {
	if m.WorkerGrace > 0 {
		return m.WorkerGrace
	}
	return 5 * time.Second
}

// RunOnce runs a command (a cron job) as the project's user in a
// transient systemd unit, waits for it and returns its output. A non-zero
// exit is an error carrying the output tail, as with containers.
func (m *Manager) RunOnce(ctx context.Context, a container.OnceArgs, rec *Record, log io.Writer) (map[string]any, error) {
	switch {
	case !onceRe.MatchString(a.Name):
		return nil, fmt.Errorf("invalid name %q", a.Name)
	case len(a.Command) == 0:
		return nil, errors.New("a command is required")
	case a.TimeoutSeconds < 1 || a.TimeoutSeconds > 3600:
		return nil, errors.New("timeoutSeconds must be 1-3600")
	}
	if _, err := os.Stat(rec.Release); err != nil {
		return nil, fmt.Errorf("the files of this build are gone; build again")
	}
	nodeDir, err := m.runtimeFor(ctx, rec, log)
	if err != nil {
		return nil, err
	}
	argv, err := m.resolve(a.Command, rec, nodeDir)
	if err != nil {
		return nil, err
	}
	env := map[string]string{}
	for k, v := range a.Env {
		if !envKey.MatchString(k) || strings.ContainsAny(v, "\x00\r\n") || len(v) > 32*1024 {
			return nil, fmt.Errorf("invalid environment variable %q", k)
		}
		env[k] = v
	}
	base := filepath.Dir(filepath.Dir(rec.Release))
	for k, v := range processEnv(rec, base, nodeDir) {
		env[k] = v
	}
	// Secrets go in a root-only file systemd reads, never on a command line.
	envFile := m.envPath(a.Name)
	if err := writeEnv(envFile, env); err != nil {
		return nil, err
	}
	defer os.Remove(envFile)

	args := []string{
		"--quiet", "--pipe", "--wait", "--collect",
		"--unit=" + a.Name,
		"--uid=" + rec.User, "--gid=" + rec.User,
		"--working-directory=" + rec.Release,
		"-p", "EnvironmentFile=" + envFile,
		"-p", "ReadWritePaths=" + strings.Join(processWritable(rec, base), " "),
		"-p", "RuntimeMaxSec=" + strconv.Itoa(a.TimeoutSeconds),
		"-p", "TasksMax=512",
	}
	if a.Slice != "" {
		args = append(args, "--slice="+a.Slice)
	}
	for _, h := range append(slices.Clone(hardening), reservedPorts...) {
		args = append(args, "-p", h)
	}
	if a.Limits.MemoryMB > 0 {
		args = append(args, "-p", fmt.Sprintf("MemoryMax=%dM", a.Limits.MemoryMB))
	}
	if a.Limits.CPUs > 0 {
		args = append(args, "-p", fmt.Sprintf("CPUQuota=%d%%", int(a.Limits.CPUs*100)))
	}
	args = append(args, "--")
	args = append(args, argv...)
	fmt.Fprintf(log, "==> Running %q as %s (native)\n", strings.Join(a.Command, " "), rec.User)

	// systemd stops the unit at RuntimeMaxSec; the extra time is for that.
	runCtx, cancel := context.WithTimeout(ctx, time.Duration(a.TimeoutSeconds)*time.Second+30*time.Second)
	defer cancel()
	start := time.Now()
	out, code, err := m.Exec(runCtx, "systemd-run", args...)
	took := time.Since(start).Round(time.Millisecond)
	fmt.Fprintf(log, "%s\n", strings.TrimRight(out, "\n"))
	if runCtx.Err() != nil || took >= time.Duration(a.TimeoutSeconds)*time.Second {
		_, _, _ = m.Exec(context.Background(), "systemctl", "stop", a.Name+".service")
		if code != 0 {
			return nil, fmt.Errorf("timed out after %ds", a.TimeoutSeconds)
		}
	}
	if err != nil && code < 0 {
		return nil, fmt.Errorf("systemd-run failed: %w", err)
	}
	fmt.Fprintf(log, "==> Exit code %d after %s\n", code, took)
	if code != 0 {
		return nil, fmt.Errorf("exit code %d: %s", code, clip(out))
	}
	return map[string]any{"exitCode": code, "durationMs": took.Milliseconds(), "output": clip(out), "native": true}, nil
}
