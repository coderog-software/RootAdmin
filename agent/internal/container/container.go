// Package container runs and removes app containers built by RootAdmin.
// Containers only publish on loopback; Caddy (module M6) is the only way in
// from outside. Names, images, ports and env keys are checked here again,
// whatever the panel sent, and docker runs without a shell.
package container

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Port range the panel allocates host ports from.
const (
	MinPort = 20000
	MaxPort = 29999
	maxEnv  = 200
)

var (
	name   = regexp.MustCompile(`^ra-[a-z0-9][a-z0-9-]{0,62}$`)
	image  = regexp.MustCompile(`^rootadmin/[a-z0-9][a-z0-9-]{0,39}:[A-Za-z0-9_.-]{1,64}$`)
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
}

// Validate re-checks everything before docker is called.
func (a *RunArgs) Validate() error {
	if !name.MatchString(a.Name) {
		return fmt.Errorf("invalid container name %q", a.Name)
	}
	if !image.MatchString(a.Image) {
		return fmt.Errorf("invalid image %q", a.Image)
	}
	if a.Port < MinPort || a.Port > MaxPort {
		return fmt.Errorf("host port %d is outside %d-%d", a.Port, MinPort, MaxPort)
	}
	if a.ContainerPort < 1 || a.ContainerPort > 65535 {
		return fmt.Errorf("invalid container port %d", a.ContainerPort)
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
}

// Run starts a container and waits until its port accepts connections.
// On failure the container is removed and its last log lines are returned.
func (m *Manager) Run(ctx context.Context, a RunArgs, log io.Writer) (map[string]any, error) {
	if err := a.Validate(); err != nil {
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
		"--publish", fmt.Sprintf("127.0.0.1:%d:%d", a.Port, a.ContainerPort),
		"--security-opt", "no-new-privileges",
		"--label", "rootadmin.managed=true",
	}
	keys := make([]string, 0, len(a.Labels))
	for k := range a.Labels {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		args = append(args, "--label", k+"="+a.Labels[k])
	}
	args = append(args, "--", a.Image)
	fmt.Fprintf(log, "==> Starting %s from %s on 127.0.0.1:%d\n", a.Name, a.Image, a.Port)
	out, code, err := m.Exec(ctx, "docker", args...)
	if err != nil || code != 0 {
		return nil, fmt.Errorf("docker run failed (exit %d): %s", code, clip(out))
	}
	id := strings.TrimSpace(out)

	fmt.Fprintf(log, "==> Waiting up to %ds for port %d\n", a.HealthSeconds, a.ContainerPort)
	if err := m.waitHealthy(ctx, a); err != nil {
		logs, _, _ := m.Exec(ctx, "docker", "logs", "--tail", "40", "--", a.Name)
		_, _, _ = m.Exec(ctx, "docker", "rm", "--force", "--", a.Name)
		fmt.Fprintf(log, "==> Container logs:\n%s\n", logs)
		return nil, fmt.Errorf("%w; last output: %s", err, clip(logs))
	}
	fmt.Fprintf(log, "==> %s is up\n", a.Name)
	return map[string]any{"name": a.Name, "id": short(id), "port": a.Port, "healthy": true}, nil
}

func (m *Manager) waitHealthy(ctx context.Context, a RunArgs) error {
	deadline := time.Now().Add(time.Duration(a.HealthSeconds) * time.Second)
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(a.Port))
	for {
		state, _, _ := m.Exec(ctx, "docker", "inspect", "--format", "{{.State.Running}}", "--", a.Name)
		if strings.TrimSpace(state) == "false" {
			return errors.New("the app exited during start-up")
		}
		if err := m.Dial(ctx, addr); err == nil {
			return nil
		}
		if time.Now().After(deadline) {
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
