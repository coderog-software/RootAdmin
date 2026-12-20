// Package container runs and removes app containers built by RootAdmin.
// Containers only publish on loopback; Caddy (module M6) is the only way in
// from outside. Names, images, ports and env keys are checked here again,
// whatever the panel sent, and docker runs without a shell.
package container

import (
	"context"
	"errors"
	"fmt"
	"github.com/coderog-software/rootadmin/agent/internal/tenant"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/sysinfo"
)

// Port range the panel allocates host ports from.
const (
	MinPort = 20000
	MaxPort = 29999
	maxEnv  = 200
)

var (
	name   = regexp.MustCompile(`^ra-[a-z0-9][a-z0-9-]{0,62}$`)
	image  = regexp.MustCompile(`^(?:\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}/)?rootadmin/[a-z0-9][a-z0-9-]{0,39}:[A-Za-z0-9_.-]{1,64}$`)
	envKey = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
	label  = regexp.MustCompile(`^[A-Za-z0-9_.:/-]{0,200}$`)
)

// RunArgs is what the panel sends for container.run.
type RunArgs struct {
	Name          string            `json:"name"`
	Image         string            `json:"image"`
	Port          int               `json:"port"`
	ContainerPort int               `json:"containerPort"`
	Env           map[string]string `json:"env"`
	Labels        map[string]string `json:"labels"`
	// HealthSeconds to wait for the app to accept connections. Default 60.
	HealthSeconds int `json:"healthSeconds"`
	// HealthPath, when set, must answer HTTP 2xx or 3xx (not just accept TCP).
	HealthPath string `json:"healthPath"`
	// Command overrides the image's CMD (workers, cron). Argv, no shell.
	Command []string `json:"command"`
	// Worker containers publish no port; healthy means still running.
	Worker bool   `json:"worker"`
	Limits Limits `json:"limits"`
	// Network is "" (docker's default bridge) or "rootadmin", the private
	// network shared with add-on services such as databases (M10).
	Network string `json:"network"`
	// BindIP publishes the port on this server's mesh address instead of
	// loopback, so the edge on another server can reach it (M16). It must be
	// the address this server joined the mesh with.
	BindIP string `json:"bindIp,omitempty"`
	// App names a catalogue app (M18): its image comes from Apps, not from
	// the panel, and Volumes may mount named volumes at the app's data paths.
	App     string   `json:"app,omitempty"`
	Volumes []Volume `json:"volumes,omitempty"`
	// Tenant is the hosting customer, if any (M19): its slice caps what
	// all of the customer's processes use together. Slice is set by the agent.
	Tenant *tenant.Tenant `json:"tenant,omitempty"`
	Slice  string         `json:"-"`
}

// privateRegistry reports whether an image name's registry prefix, if any,
// is a private address.
func privateRegistry(img string) bool {
	i := strings.Index(img, "/rootadmin/")
	if i < 0 {
		return true
	}
	host, _, err := net.SplitHostPort(img[:i])
	ip := net.ParseIP(host)
	return err == nil && ip != nil && ip.IsPrivate()
}

// Network is the private docker network apps and add-ons share. Nothing on
// it is published to the host.
const Network = "rootadmin"

// tenantNetwork is a hosting customer's own network (M19).
var tenantNetwork = regexp.MustCompile(`^ra-net-[a-f0-9]{16}$`)

func validNetwork(n string) error {
	if n != "" && n != Network && !tenantNetwork.MatchString(n) {
		return fmt.Errorf("invalid network %q", n)
	}
	return nil
}

// EnsureNetwork creates a network (the shared one, or a customer's own)
// when it does not exist yet. Docker keeps separate bridge networks from
// reaching each other.
func EnsureNetwork(ctx context.Context, exec Exec, name string) error {
	if err := validNetwork(name); err != nil || name == "" {
		return fmt.Errorf("invalid network %q", name)
	}
	if _, code, err := exec(ctx, "docker", "network", "inspect", "--format", "{{.Name}}", "--", name); err == nil && code == 0 {
		return nil
	}
	out, code, err := exec(ctx, "docker", "network", "create", "--driver", "bridge", "--label", "rootadmin.managed=true", "--", name)
	if (err != nil || code != 0) && !strings.Contains(out, "already exists") {
		return fmt.Errorf("docker network create failed (exit %d): %s", code, clip(out))
	}
	return nil
}

// networkArgs joins the network, ensuring it exists first.
func (m *Manager) networkArgs(ctx context.Context, n string) ([]string, error) {
	if n == "" {
		return nil, nil
	}
	if err := EnsureNetwork(ctx, m.Exec, n); err != nil {
		return nil, err
	}
	return []string{"--network", n}, nil
}

// Limits caps a container's resources. Zero means no limit.
type Limits struct {
	MemoryMB int     `json:"memoryMb"`
	CPUs     float64 `json:"cpus"`
}

var healthPath = regexp.MustCompile(`^/[A-Za-z0-9._~/%-]{0,200}$`)

func (l Limits) validate() error {
	if l.MemoryMB != 0 && (l.MemoryMB < 32 || l.MemoryMB > 1024*1024) {
		return errors.New("memory limit must be 32 MB or more")
	}
	if l.CPUs < 0 || l.CPUs > 256 {
		return errors.New("invalid CPU limit")
	}
	return nil
}

// DockerArgs turns limits into docker run flags. A pids limit is always set.
func (l Limits) DockerArgs() []string {
	args := []string{"--pids-limit", "512"}
	if l.MemoryMB > 0 {
		args = append(args, "--memory", fmt.Sprintf("%dm", l.MemoryMB))
	}
	if l.CPUs > 0 {
		args = append(args, "--cpus", strconv.FormatFloat(l.CPUs, 'f', 2, 64))
	}
	return args
}

func validCommand(cmd []string) error {
	if len(cmd) > 64 {
		return errors.New("command has too many arguments")
	}
	for _, a := range cmd {
		if len(a) > 4096 || strings.ContainsRune(a, 0) {
			return errors.New("invalid command argument")
		}
	}
	return nil
}

// Validate re-checks everything before docker is called.
func (a *RunArgs) Validate() error {
	if !name.MatchString(a.Name) {
		return fmt.Errorf("invalid container name %q", a.Name)
	}
	if err := a.validateApp(); err != nil {
		return err
	}
	if a.App != "" {
		a.Image = Apps[a.App].Image
	} else if !image.MatchString(a.Image) || !privateRegistry(a.Image) {
		return fmt.Errorf("invalid image %q", a.Image)
	}
	if a.Worker {
		if a.Port != 0 || a.HealthPath != "" {
			return errors.New("workers publish no port and have no health path")
		}
	} else {
		if a.Port < MinPort || a.Port > MaxPort {
			return fmt.Errorf("host port %d is outside %d-%d", a.Port, MinPort, MaxPort)
		}
		if a.ContainerPort < 1 || a.ContainerPort > 65535 {
			return fmt.Errorf("invalid container port %d", a.ContainerPort)
		}
	}
	if a.HealthPath != "" && !healthPath.MatchString(a.HealthPath) {
		return fmt.Errorf("invalid health path %q", a.HealthPath)
	}
	if err := validCommand(a.Command); err != nil {
		return err
	}
	if err := validNetwork(a.Network); err != nil {
		return err
	}
	if err := a.Limits.validate(); err != nil {
		return err
	}
	if len(a.Env) > maxEnv {
		return fmt.Errorf("too many environment variables (max %d)", maxEnv)
	}
	for k, v := range a.Env {
		if !envKey.MatchString(k) {
			return fmt.Errorf("invalid environment variable name %q", k)
		}
		// docker --env-file is line based.
		if strings.ContainsAny(v, "\x00\r\n") || len(v) > 32*1024 {
			return fmt.Errorf("value of %s must be one line, up to 32 KiB", k)
		}
	}
	for k, v := range a.Labels {
		if !strings.HasPrefix(k, "rootadmin.") || !label.MatchString(k) || !label.MatchString(v) {
			return fmt.Errorf("invalid label %q", k)
		}
	}
	if a.HealthSeconds < 0 || a.HealthSeconds > 600 {
		return errors.New("healthSeconds must be 0-600")
	}
	return nil
}

// Exec runs a program and returns its combined output. Replaceable in tests.
type Exec func(ctx context.Context, name string, args ...string) (output string, exitCode int, err error)

// Manager talks to docker.
type Manager struct {
	Exec Exec
	// EnvDir holds env files for the moment docker reads them. Mode 0700.
	EnvDir string
	// Dial checks the app is up. Replaceable in tests.
	Dial func(ctx context.Context, addr string) error
	// HTTPGet checks a health URL and returns the status code. Replaceable in tests.
	HTTPGet func(ctx context.Context, url string) (int, error)
	// WorkerGrace is how long a worker must stay up. Default 5s.
	WorkerGrace time.Duration
	// MeshAddress is this server's mesh address, or "" (M16).
	MeshAddress func() string
}

// bindIP is where a web container's port is published.
func (m *Manager) bindIP(a RunArgs) (string, error) {
	if a.BindIP == "" {
		return "127.0.0.1", nil
	}
	if m.MeshAddress == nil || m.MeshAddress() == "" || a.BindIP != m.MeshAddress() {
		return "", fmt.Errorf("can only publish on this server's mesh address, not %q", a.BindIP)
	}
	return a.BindIP, nil
}

func (m *Manager) workerGrace() time.Duration {
	if m.WorkerGrace > 0 {
		return m.WorkerGrace
	}
	return 5 * time.Second
}

func (m *Manager) httpCheck(ctx context.Context, url string) error {
	get := m.HTTPGet
	if get == nil {
		get = HTTPGet
	}
	code, err := get(ctx, url)
	if err != nil {
		return err
	}
	if code < 200 || code >= 400 {
		return fmt.Errorf("HTTP %d", code)
	}
	return nil
}

// HTTPGet does a plain GET without following redirects or using a proxy.
func HTTPGet(ctx context.Context, url string) (int, error) {
	client := &http.Client{
		Timeout:       3 * time.Second,
		Transport:     &http.Transport{Proxy: nil, DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", "rootadmin-health")
	res, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64*1024))
	res.Body.Close()
	return res.StatusCode, nil
}

// Run starts a container and waits until its port accepts connections.
// On failure the container is removed and its last log lines are returned.
func (m *Manager) Run(ctx context.Context, a RunArgs, log io.Writer) (map[string]any, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	bind, err := m.bindIP(a)
	if err != nil {
		return nil, err
	}
	if a.HealthSeconds == 0 {
		a.HealthSeconds = 60
	}
	envFile, err := m.writeEnv(a)
	if err != nil {
		return nil, err
	}
	defer os.Remove(envFile)

	// A leftover container with the same name (a retried deploy) goes first.
	_, _, _ = m.Exec(ctx, "docker", "rm", "--force", "--", a.Name)

	args := []string{"run", "--detach", "--name", a.Name,
		"--restart", "unless-stopped",
		"--env-file", envFile,
		"--security-opt", "no-new-privileges",
		"--label", "rootadmin.managed=true",
	}
	if !a.Worker {
		args = append(args, "--publish", fmt.Sprintf("%s:%d:%d", bind, a.Port, a.ContainerPort))
	}
	netArgs, err := m.networkArgs(ctx, a.Network)
	if err != nil {
		return nil, err
	}
	args = append(args, netArgs...)
	args = append(args, a.Limits.DockerArgs()...)
	if a.Slice != "" {
		args = append(args, "--cgroup-parent", a.Slice)
	}
	keys := make([]string, 0, len(a.Labels))
	for k := range a.Labels {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		args = append(args, "--label", k+"="+a.Labels[k])
	}
	for _, v := range a.Volumes {
		args = append(args, "--mount", "type=volume,source="+v.Name+",target="+v.Path)
	}
	if a.App != "" {
		if _, err := m.EnsureAppImage(ctx, a.App, log); err != nil {
			return nil, err
		}
	}
	args = append(args, "--", a.Image)
	args = append(args, a.Command...)
	if a.Worker {
		fmt.Fprintf(log, "==> Starting worker %s from %s\n", a.Name, a.Image)
	} else {
		fmt.Fprintf(log, "==> Starting %s from %s on %s:%d\n", a.Name, a.Image, bind, a.Port)
	}
	out, code, err := m.Exec(ctx, "docker", args...)
	if err != nil || code != 0 {
		return nil, fmt.Errorf("docker run failed (exit %d): %s", code, clip(out))
	}
	id := strings.TrimSpace(out)

	switch {
	case a.Worker:
		fmt.Fprintf(log, "==> Checking the worker stays up\n")
	case a.HealthPath != "":
		fmt.Fprintf(log, "==> Waiting up to %ds for GET %s to answer\n", a.HealthSeconds, a.HealthPath)
	default:
		fmt.Fprintf(log, "==> Waiting up to %ds for port %d\n", a.HealthSeconds, a.ContainerPort)
	}
	if err := m.waitHealthy(ctx, a, bind); err != nil {
		logs, _, _ := m.Exec(ctx, "docker", "logs", "--tail", "40", "--", a.Name)
		_, _, _ = m.Exec(ctx, "docker", "rm", "--force", "--", a.Name)
		fmt.Fprintf(log, "==> Container logs:\n%s\n", logs)
		return nil, fmt.Errorf("%w; last output: %s", err, clip(logs))
	}
	fmt.Fprintf(log, "==> %s is up\n", a.Name)
	return map[string]any{"name": a.Name, "id": short(id), "port": a.Port, "healthy": true}, nil
}

func (m *Manager) waitHealthy(ctx context.Context, a RunArgs, bind string) error {
	running := func() bool {
		state, _, _ := m.Exec(ctx, "docker", "inspect", "--format", "{{.State.Running}}", "--", a.Name)
		return strings.TrimSpace(state) != "false"
	}
	if a.Worker {
		// A worker has no port: it is healthy if it is still running after a few seconds.
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(m.workerGrace()):
		}
		if !running() {
			return errors.New("the worker exited during start-up")
		}
		return nil
	}
	deadline := time.Now().Add(time.Duration(a.HealthSeconds) * time.Second)
	addr := net.JoinHostPort(bind, strconv.Itoa(a.Port))
	check := func() error { return m.Dial(ctx, addr) }
	if a.HealthPath != "" {
		check = func() error { return m.httpCheck(ctx, "http://"+addr+a.HealthPath) }
	}
	var last error
	for {
		if !running() {
			return errors.New("the app exited during start-up")
		}
		if last = check(); last == nil {
			return nil
		}
		if time.Now().After(deadline) {
			if a.HealthPath != "" {
				return fmt.Errorf("health check GET %s failed for %ds: %v", a.HealthPath, a.HealthSeconds, last)
			}
			return fmt.Errorf("the app did not accept connections on port %d within %ds", a.ContainerPort, a.HealthSeconds)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

// Remove stops and deletes a container RootAdmin created.
func (m *Manager) Remove(ctx context.Context, n string) (map[string]any, error) {
	if !name.MatchString(n) {
		return nil, fmt.Errorf("invalid container name %q", n)
	}
	out, code, err := m.Exec(ctx, "docker", "rm", "--force", "--", n)
	if (err != nil || code != 0) && !strings.Contains(out, "No such container") {
		return nil, fmt.Errorf("docker rm failed (exit %d): %s", code, clip(out))
	}
	return map[string]any{"name": n, "removed": true}, nil
}

func (m *Manager) writeEnv(a RunArgs) (string, error) {
	if err := os.MkdirAll(m.EnvDir, 0o700); err != nil {
		return "", err
	}
	if err := os.Chmod(m.EnvDir, 0o700); err != nil {
		return "", err
	}
	keys := make([]string, 0, len(a.Env))
	for k := range a.Env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		b.WriteString(k + "=" + a.Env[k] + "\n")
	}
	p := filepath.Join(m.EnvDir, a.Name+".env")
	if err := os.WriteFile(p, []byte(b.String()), 0o600); err != nil {
		return "", err
	}
	return p, nil
}

// TCPDial is the real health check: can we open a TCP connection?
func TCPDial(ctx context.Context, addr string) error {
	d := net.Dialer{Timeout: 2 * time.Second}
	c, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	return c.Close()
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 800 {
		return s[len(s)-800:]
	}
	return s
}

func short(id string) string {
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

// OnceArgs is what the panel sends for container.once (cron jobs, one-off tasks).
type OnceArgs struct {
	Name           string            `json:"name"`
	Image          string            `json:"image"`
	Command        []string          `json:"command"`
	Env            map[string]string `json:"env"`
	Limits         Limits            `json:"limits"`
	TimeoutSeconds int               `json:"timeoutSeconds"`
	Network        string            `json:"network"`
	// Tenant is the hosting customer, if any (M19): its slice caps what
	// all of the customer's processes use together. Slice is set by the agent.
	Tenant *tenant.Tenant `json:"tenant,omitempty"`
	Slice  string         `json:"-"`
}

// Validate re-checks a one-off run.
func (a *OnceArgs) Validate() error {
	r := RunArgs{Name: a.Name, Image: a.Image, Env: a.Env, Command: a.Command, Limits: a.Limits, Worker: true, Network: a.Network}
	if err := r.Validate(); err != nil {
		return err
	}
	if len(a.Command) == 0 {
		return errors.New("a command is required")
	}
	if a.TimeoutSeconds < 1 || a.TimeoutSeconds > 3600 {
		return errors.New("timeoutSeconds must be 1-3600")
	}
	return nil
}

// RunOnce runs a command in a fresh container from the image, waits for it,
// and removes it. A non-zero exit is an error carrying the output tail.
func (m *Manager) RunOnce(ctx context.Context, a OnceArgs, log io.Writer) (map[string]any, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	envFile, err := m.writeEnv(RunArgs{Name: a.Name, Env: a.Env})
	if err != nil {
		return nil, err
	}
	defer os.Remove(envFile)
	_, _, _ = m.Exec(ctx, "docker", "rm", "--force", "--", a.Name)

	args := []string{"run", "--rm", "--name", a.Name,
		"--env-file", envFile,
		"--security-opt", "no-new-privileges",
		"--label", "rootadmin.managed=true",
		"--label", "rootadmin.once=true",
	}
	netArgs, err := m.networkArgs(ctx, a.Network)
	if err != nil {
		return nil, err
	}
	args = append(args, netArgs...)
	args = append(args, a.Limits.DockerArgs()...)
	if a.Slice != "" {
		args = append(args, "--cgroup-parent", a.Slice)
	}
	args = append(args, "--", a.Image)
	args = append(args, a.Command...)
	fmt.Fprintf(log, "==> Running %q in %s\n", strings.Join(a.Command, " "), a.Image)

	runCtx, cancel := context.WithTimeout(ctx, time.Duration(a.TimeoutSeconds)*time.Second)
	defer cancel()
	start := time.Now()
	out, code, err := m.Exec(runCtx, "docker", args...)
	took := time.Since(start).Round(time.Millisecond)
	fmt.Fprintf(log, "%s\n", strings.TrimRight(out, "\n"))
	if runCtx.Err() != nil {
		// The docker CLI was killed; make sure the container goes too.
		_, _, _ = m.Exec(context.Background(), "docker", "rm", "--force", "--", a.Name)
		return nil, fmt.Errorf("timed out after %ds", a.TimeoutSeconds)
	}
	if err != nil && code < 0 {
		return nil, fmt.Errorf("docker run failed: %w", err)
	}
	fmt.Fprintf(log, "==> Exit code %d after %s\n", code, took)
	if code != 0 {
		return nil, fmt.Errorf("exit code %d: %s", code, clip(out))
	}
	return map[string]any{"exitCode": code, "durationMs": took.Milliseconds(), "output": clip(out)}, nil
}

// Stats samples CPU and memory of every container RootAdmin manages. Errors
// mean no sample this time; they never fail a heartbeat.
func (m *Manager) Stats(ctx context.Context) []sysinfo.ContainerStat {
	out, code, err := m.Exec(ctx, "docker", "ps", "--filter", "label=rootadmin.managed=true", "--format", "{{.Names}}")
	if err != nil || code != 0 {
		return nil
	}
	var names []string
	for _, n := range strings.Fields(out) {
		if name.MatchString(n) && len(names) < 200 {
			names = append(names, n)
		}
	}
	if len(names) == 0 {
		return nil
	}
	args := append([]string{"stats", "--no-stream", "--format", "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}", "--"}, names...)
	out, code, err = m.Exec(ctx, "docker", args...)
	if err != nil || code != 0 {
		return nil
	}
	return parseStats(out)
}

func parseStats(out string) []sysinfo.ContainerStat {
	var stats []sysinfo.ContainerStat
	for _, line := range strings.Split(out, "\n") {
		f := strings.Split(strings.TrimSpace(line), "\t")
		if len(f) != 4 || !name.MatchString(f[0]) {
			continue
		}
		stats = append(stats, sysinfo.ContainerStat{
			Name:       f[0],
			CPUPercent: percent(f[1]),
			MemMB:      sizeMB(strings.TrimSpace(strings.SplitN(f[2], "/", 2)[0])),
			MemPercent: percent(f[3]),
		})
	}
	return stats
}

func percent(s string) float64 {
	v, _ := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(s), "%"), 64)
	return v
}

// sizeMB reads docker's sizes such as 12.5MiB, 1.2GiB or 900kB.
func sizeMB(s string) float64 {
	units := []struct {
		suffix string
		mb     float64
	}{{"GiB", 1024}, {"MiB", 1}, {"KiB", 1.0 / 1024}, {"GB", 1000 * 1000 * 1000 / 1048576.0},
		{"MB", 1000 * 1000 / 1048576.0}, {"kB", 1000 / 1048576.0}, {"B", 1 / 1048576.0}}
	for _, u := range units {
		if strings.HasSuffix(s, u.suffix) {
			v, err := strconv.ParseFloat(strings.TrimSuffix(s, u.suffix), 64)
			if err != nil {
				return 0
			}
			return float64(int(v*u.mb*10+0.5)) / 10
		}
	}
	return 0
}

// MaxLogBytes caps the log text one container.logs job sends back.
const MaxLogBytes = 512 * 1024

// Logs writes the last lines of a managed container's output (stdout and
// stderr, with timestamps) to log.
func (m *Manager) Logs(ctx context.Context, n string, tail int, log io.Writer) (map[string]any, error) {
	if !name.MatchString(n) {
		return nil, fmt.Errorf("invalid container name %q", n)
	}
	if tail < 1 || tail > 5000 {
		return nil, errors.New("tail must be 1-5000 lines")
	}
	out, code, err := m.Exec(ctx, "docker", "logs", "--tail", strconv.Itoa(tail), "--timestamps", "--", n)
	if err != nil && code < 0 {
		return nil, fmt.Errorf("docker logs: %w", err)
	}
	if code != 0 {
		return nil, fmt.Errorf("docker logs failed (exit %d): %s", code, clip(out))
	}
	truncated := len(out) > MaxLogBytes
	if truncated {
		out = out[len(out)-MaxLogBytes:]
	}
	_, _ = io.WriteString(log, out)
	return map[string]any{"name": n, "bytes": len(out), "truncated": truncated}, nil
}
