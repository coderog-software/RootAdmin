package jobs

import (
	"context"
	"fmt"
	"io"
	"strings"

	"github.com/coderog-software/rootadmin/agent/internal/config"
)

// dockerSteps install the distribution's Docker and start it. Exact
// programs and arguments only; nothing comes from the panel.
var dockerSteps = [][]string{
	{"env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "update", "-q"},
	{"env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y", "-q", "docker.io"},
	{"systemctl", "enable", "--now", "docker"},
	{"docker", "version", "--format", "{{.Server.Version}}"},
}

// installDocker adds Docker to a server that runs without it (M19), then
// turns on container work in the agent's config and restarts the agent.
func (r *Runner) installDocker(ctx context.Context, jobID string) (any, error) {
	log := r.openLog(jobID)
	defer log.Close()
	var version string
	for _, step := range dockerSteps {
		fmt.Fprintf(log, "$ %s\n", strings.Join(step, " "))
		out, code, err := r.Exec(ctx, step[0], step[1:]...)
		io.WriteString(log, tail(out, 4096))
		if code > 0 {
			return nil, fmt.Errorf("%s exited with %d: %s", strings.Join(step, " "), code, strings.TrimSpace(tail(out, 400)))
		}
		if err != nil {
			return nil, fmt.Errorf("%s: %w", strings.Join(step, " "), err)
		}
		version = strings.TrimSpace(out)
	}
	compose := r.installCompose(ctx, log)
	restart := false
	if !r.Config.BuildsEnabled() {
		if r.Config.Builds == nil {
			r.Config.Builds = &config.Builds{}
		}
		r.Config.Builds.Enabled = true
		if r.ConfigPath != "" {
			if err := r.Config.Save(r.ConfigPath); err != nil {
				return nil, fmt.Errorf("Docker is installed, but the agent config could not be saved: %w", err)
			}
		}
		restart = r.Restart != nil
	}
	if restart {
		fmt.Fprintln(log, "Container work is on. The agent restarts to pick it up.")
		r.Restart()
	}
	return map[string]any{"installed": true, "version": version, "compose": compose, "restarting": restart}, nil
}

// composePackages hold the Docker Compose plugin: Ubuntu names it
// docker-compose-v2, Debian docker-compose. The first that installs wins.
var composePackages = []string{"docker-compose-v2", "docker-compose"}

// installCompose adds the Compose plugin for compose projects. Docker
// works without it, so a failure is only logged.
func (r *Runner) installCompose(ctx context.Context, log io.Writer) string {
	for _, pkg := range composePackages {
		fmt.Fprintf(log, "$ apt-get install -y -q %s\n", pkg)
		out, code, err := r.Exec(ctx, "env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y", "-q", pkg)
		io.WriteString(log, tail(out, 2048))
		if err != nil || code != 0 {
			continue
		}
		v, code, err := r.Exec(ctx, "docker", "compose", "version", "--short")
		if err == nil && code == 0 {
			return strings.TrimSpace(v)
		}
	}
	fmt.Fprintln(log, "The Docker Compose plugin could not be installed; compose projects will not build on this server.")
	return ""
}

func tail(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[len(s)-n:]
}
