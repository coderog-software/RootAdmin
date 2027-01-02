package compose

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/build"
	"github.com/coderog-software/rootadmin/agent/internal/container"
	"github.com/coderog-software/rootadmin/agent/internal/inventory"
)

// Framework is what a compose build reports to the panel.
const Framework = "compose"

// MaxFileBytes caps the compose file.
const MaxFileBytes = 256 << 10

// Manager builds and runs compose stacks with the Docker Compose plugin.
type Manager struct {
	// Exec runs docker for short commands; Stream runs long ones with a
	// live log (build, pull).
	Exec   container.Exec
	Stream build.Stream
	// Dir keeps build records (records/) and running stacks (run/). 0700.
	Dir string
	// WorkDir holds the temporary checkouts.
	WorkDir string
	// Dial and HTTPGet check that the web service answers.
	Dial    func(ctx context.Context, addr string) error
	HTTPGet func(ctx context.Context, url string) (int, error)
	// Poll is how often the health check retries. Default 1s.
	Poll time.Duration
	mu   sync.Mutex
}

// Record is what a compose build left behind, keyed by its image name.
// Spec is ready to run: built services name their images, nothing is
// built at run time, and no file of the repository is needed any more.
type Record struct {
	Image         string `json:"image"`
	Slug          string `json:"slug"`
	Web           string `json:"web"`
	ContainerPort int    `json:"containerPort,omitempty"`
	Spec          Spec   `json:"spec"`
}

var (
	imageRe = regexp.MustCompile(`^rootadmin/([a-z0-9][a-z0-9-]{0,39}):([A-Za-z0-9_.-]{1,64})$`)
	nameRe  = regexp.MustCompile(`^ra-[a-z0-9][a-z0-9-]{0,62}$`)
)

func parseImage(img string) (slug, tag string, ok bool) {
	p := imageRe.FindStringSubmatch(img)
	if p == nil {
		return "", "", false
	}
	return p[1], p[2], true
}

func (m *Manager) recordPath(img string) string {
	slug, tag, _ := parseImage(img)
	return filepath.Join(m.Dir, "records", slug, tag+".json")
}

func (m *Manager) runPath(name string) string {
	return filepath.Join(m.Dir, "run", name+".json")
}

// Lookup returns the compose build behind an image name, if there is one.
func (m *Manager) Lookup(img string) (*Record, bool) {
	if _, _, ok := parseImage(img); !ok || m == nil {
		return nil, false
	}
	raw, err := os.ReadFile(m.recordPath(img))
	if err != nil {
		return nil, false
	}
	var r Record
	if json.Unmarshal(raw, &r) != nil || r.Spec == nil {
		return nil, false
	}
	return &r, true
}

// Has reports whether a stack by that name was started here.
func (m *Manager) Has(name string) bool {
	if m == nil || !nameRe.MatchString(name) {
		return false
	}
	_, err := os.Stat(m.runPath(name))
	return err == nil
}

func writePrivate(path string, v any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// args are the parts of every compose command: no .env from the
// repository or the server, an explicit file and project name.
func composeArgs(project, file, dir string, rest ...string) []string {
	a := []string{"compose", "--env-file", os.DevNull, "--project-name", project, "--file", file}
	if dir != "" {
		a = append(a, "--project-directory", dir)
	}
	a = append(a, "--progress", "plain")
	return append(a, rest...)
}

// findFile returns the compose file in dir: the one named, or the first
// of DefaultFiles. Links out of the repository are refused.
func findFile(dir, named string) (string, error) {
	names := DefaultFiles
	if named != "" {
		names = []string{named}
	}
	for _, n := range names {
		p := filepath.Join(dir, filepath.FromSlash(n))
		st, err := os.Stat(p)
		if err != nil || !st.Mode().IsRegular() {
			continue
		}
		if !insideReal(dir, p) {
			return "", fmt.Errorf("%s points outside the repository", n)
		}
		if st.Size() > MaxFileBytes {
			return "", fmt.Errorf("%s is larger than %d KB", n, MaxFileBytes>>10)
		}
		return p, nil
	}
	if named != "" {
		return "", fmt.Errorf("the repository has no %s", named)
	}
	return "", errors.New("the repository has no compose.yaml or docker-compose.yml")
}

// pickWeb is the service that gets web traffic: the one named, the only
// one, or the one called "web".
func pickWeb(s Spec, named string) (string, error) {
	if named != "" {
		return named, nil
	}
	services := asMap(s["services"])
	if len(services) == 1 {
		for k := range services {
			return k, nil
		}
	}
	if _, ok := services["web"]; ok {
		return "web", nil
	}
	return "", errors.New("the stack has several services: name the one that gets web traffic in the project's settings")
}

// Build checks out the repository, checks its compose file, builds the
// services that have a build section and pulls the others.
func (m *Manager) Build(ctx context.Context, a build.Args, log io.Writer) (*build.Result, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	slug, tag, ok := parseImage(a.Image)
	if !ok {
		return nil, fmt.Errorf("invalid image name %q", a.Image)
	}
	fmt.Fprintf(log, "==> Waiting for other builds on this server\n")
	m.mu.Lock()
	defer m.mu.Unlock()

	if err := os.MkdirAll(m.WorkDir, 0o700); err != nil {
		return nil, err
	}
	dir := filepath.Join(m.WorkDir, a.BuildID)
	_ = os.RemoveAll(dir)
	defer os.RemoveAll(dir)
	log = redact(log, a.Token)

	sha, msg, ctxDir, err := build.Checkout(ctx, m.Stream, m.WorkDir, dir, a, log)
	if err != nil {
		return nil, err
	}
	file, err := findFile(ctxDir, a.ComposeFile)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	if err := CheckRaw(raw); err != nil {
		return nil, err
	}
	rel, _ := filepath.Rel(ctxDir, file)
	fmt.Fprintf(log, "==> Reading %s\n", rel)
	project := "ra-" + slug + "-build"
	// What the agent writes stays out of the checkout (see ScratchDir).
	scratch, err := build.ScratchDir(m.WorkDir)
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(scratch)
	normalized := filepath.Join(scratch, "config.json")
	if out, code, err := m.Exec(ctx, "docker",
		composeArgs(project, file, ctxDir, "config", "--format", "json", "--output", normalized)...); err != nil || code != 0 {
		return nil, fmt.Errorf("the compose file is not valid: %s", clip(out))
	}
	cfg, err := os.ReadFile(normalized)
	if err != nil {
		return nil, err
	}
	var spec Spec
	if err := json.Unmarshal(cfg, &spec); err != nil {
		return nil, errors.New("could not read what docker compose config wrote")
	}
	web, err := pickWeb(spec, a.ComposeService)
	if err != nil {
		return nil, err
	}
	if err := spec.Check(ctxDir, web); err != nil {
		return nil, fmt.Errorf("the compose file is not allowed: %w", err)
	}

	// Built services get RootAdmin image names, tagged with this build.
	services := asMap(spec["services"])
	built := 0
	for _, name := range sortedKeys(services) {
		svc := asMap(services[name])
		if svc["build"] != nil {
			svc["image"] = "rootadmin/" + slug + "-" + strings.ReplaceAll(name, "_", "-") + ":" + tag
			svc["pull_policy"] = "build"
			built++
		}
	}
	plan := filepath.Join(scratch, "compose.json")
	if err := writePrivate(plan, spec); err != nil {
		return nil, err
	}
	// Each built service is a plain docker build, so a customer's build
	// steps run in the customer's slice like any other build.
	for _, name := range sortedKeys(services) {
		svc := asMap(services[name])
		if svc["pull_policy"] != "build" {
			continue
		}
		img, _ := svc["image"].(string)
		fmt.Fprintf(log, "==> Building service %s as %s\n", name, img)
		args := buildArgs(asMap(svc["build"]), img, a.BuildID, sha, a.Slice)
		if err := m.Stream(ctx, ctxDir, []string{"DOCKER_BUILDKIT=1"}, log, "docker", args...); err != nil {
			return nil, fmt.Errorf("docker build of service %s failed: %w", name, err)
		}
	}
	if built < len(services) {
		fmt.Fprintf(log, "==> Pulling images\n")
		if err := m.Stream(ctx, ctxDir, nil, log, "docker",
			composeArgs(project, plan, ctxDir, "pull", "--ignore-buildable")...); err != nil {
			return nil, fmt.Errorf("docker compose pull failed: %w", err)
		}
	}
	// Pin pulled images to what was pulled now, so a redeploy or rollback
	// of this build runs the same images.
	for _, name := range sortedKeys(services) {
		svc := asMap(services[name])
		delete(svc, "build")
		if svc["pull_policy"] == "build" {
			svc["pull_policy"] = "never"
			continue
		}
		img, _ := svc["image"].(string)
		out, code, err := m.Exec(ctx, "docker", "image", "inspect", "--format", "{{index .RepoDigests 0}}", "--", img)
		if d := strings.TrimSpace(out); err == nil && code == 0 && strings.Contains(d, "@sha256:") {
			svc["image"] = d
			fmt.Fprintf(log, "==> %s: %s\n", name, d)
		}
		delete(svc, "pull_policy")
	}

	rec := Record{Image: a.Image, Slug: slug, Web: web, ContainerPort: spec.WebPort(web), Spec: spec}
	if err := writePrivate(m.recordPath(a.Image), rec); err != nil {
		return nil, err
	}
	app, files := inventory.FromDir(ctxDir)
	inv := &build.Inventory{Lockfiles: files, App: compactPkgs(app), OSPackages: [][3]string{},
		Note: "Images of a compose stack are not scanned for OS packages yet."}
	fmt.Fprintf(log, "==> Stack ready: %d service(s), web traffic to %s\n", len(services), web)
	return &build.Result{Commit: sha, Message: msg, Framework: Framework, Image: a.Image, Inventory: inv}, nil
}

// buildArgs is the docker build command for a checked build section.
func buildArgs(b map[string]any, img, buildID, sha, slice string) []string {
	ctxDir, _ := b["context"].(string)
	args := []string{"build", "--progress", "plain", "--tag", img,
		"--label", "rootadmin.build=" + buildID,
		"--label", "org.opencontainers.image.revision=" + sha}
	if f, _ := b["dockerfile"].(string); f != "" {
		if !filepath.IsAbs(f) {
			f = filepath.Join(ctxDir, f)
		}
		args = append(args, "--file", f)
	}
	if t, _ := b["target"].(string); t != "" {
		args = append(args, "--target", t)
	}
	for _, k := range sortedKeys(asMap(b["args"])) {
		// A null value means "from the environment", which is empty here.
		if v, ok := asMap(b["args"])[k].(string); ok {
			args = append(args, "--build-arg", k+"="+v)
		}
	}
	for _, k := range sortedKeys(asMap(b["labels"])) {
		if v, ok := asMap(b["labels"])[k].(string); ok && !strings.HasPrefix(k, "rootadmin.") {
			args = append(args, "--label", k+"="+v)
		}
	}
	if slice != "" {
		args = append(args, "--cgroup-parent", slice)
	}
	return append(args, "--", ctxDir)
}

func compactPkgs(list []inventory.Package) [][3]string {
	out := make([][3]string, 0, len(list))
	for _, p := range list {
		if len(out) == 5000 {
			break
		}
		out = append(out, [3]string{p.Ecosystem, p.Name, p.Version})
	}
	return out
}

// Run starts the stack of a build as one copy and waits for its web
// service to answer on its loopback port.
func (m *Manager) Run(ctx context.Context, a container.RunArgs, rec *Record, log io.Writer) (map[string]any, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	if a.Worker || len(a.Command) > 0 || a.App != "" || len(a.Volumes) > 0 || a.BindIP != "" {
		return nil, errors.New("a compose stack runs as one copy: no workers, commands, app volumes or other servers")
	}
	if rec.ContainerPort > 0 {
		a.ContainerPort = rec.ContainerPort
	}
	if a.HealthSeconds == 0 {
		a.HealthSeconds = 90
	}
	spec := rec.Spec
	if err := spec.Check("/", rec.Web); err != nil {
		return nil, fmt.Errorf("the stack is not allowed: %w", err)
	}
	if a.Network != "" {
		if err := container.EnsureNetwork(ctx, m.Exec, a.Network); err != nil {
			return nil, err
		}
	}
	for _, v := range spec.Volumes(rec.Slug) {
		out, code, err := m.Exec(ctx, "docker", "volume", "create",
			"--label", "rootadmin.managed=true", "--label", "rootadmin.project="+rec.Slug, "--", v)
		if err != nil || code != 0 {
			return nil, fmt.Errorf("docker volume create failed (exit %d): %s", code, clip(out))
		}
	}
	file := m.runPath(a.Name)
	run := spec.Rewrite(Options{
		Project: a.Name, Slug: rec.Slug, Web: rec.Web, Port: a.Port, ContainerPort: a.ContainerPort,
		Network: a.Network, Slice: a.Slice, Env: a.Env, MemoryMB: a.Limits.MemoryMB, CPUs: a.Limits.CPUs,
	})
	// A leftover stack of the same name (a retried deploy) goes first.
	if m.Has(a.Name) {
		_, _, _ = m.Exec(ctx, "docker", composeArgs(a.Name, file, "", "down", "--remove-orphans", "--timeout", "10")...)
	}
	if err := writePrivate(file, run); err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "==> Starting stack %s (%d services), web service %s on 127.0.0.1:%d\n",
		a.Name, len(asMap(run["services"])), rec.Web, a.Port)
	out, code, err := m.Exec(ctx, "docker", composeArgs(a.Name, file, "", "up", "--detach", "--remove-orphans", "--no-build")...)
	if err != nil || code != 0 {
		m.down(ctx, a.Name, log)
		return nil, fmt.Errorf("docker compose up failed (exit %d): %s", code, clip(out))
	}
	fmt.Fprintf(log, "==> Waiting up to %ds for %s\n", a.HealthSeconds, healthWhat(a))
	if err := m.waitHealthy(ctx, a, rec.Web); err != nil {
		logs, _, _ := m.Exec(ctx, "docker", composeArgs(a.Name, file, "", "logs", "--no-color", "--tail", "40")...)
		fmt.Fprintf(log, "==> Stack logs:\n%s\n", logs)
		m.down(ctx, a.Name, log)
		return nil, fmt.Errorf("%w; last output: %s", err, clip(logs))
	}
	fmt.Fprintf(log, "==> %s is up\n", a.Name)
	return map[string]any{"name": a.Name, "port": a.Port, "healthy": true, "services": len(asMap(run["services"]))}, nil
}

func healthWhat(a container.RunArgs) string {
	if a.HealthPath != "" {
		return "GET " + a.HealthPath + " to answer"
	}
	return "port " + strconv.Itoa(a.ContainerPort)
}

func (m *Manager) waitHealthy(ctx context.Context, a container.RunArgs, web string) error {
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(a.Port))
	check := func() error { return m.Dial(ctx, addr) }
	if a.HealthPath != "" {
		check = func() error {
			get := m.HTTPGet
			if get == nil {
				get = container.HTTPGet
			}
			code, err := get(ctx, "http://"+addr+a.HealthPath)
			if err == nil && (code < 200 || code >= 400) {
				err = fmt.Errorf("HTTP %d", code)
			}
			return err
		}
	}
	poll := m.Poll
	if poll == 0 {
		poll = time.Second
	}
	deadline := time.Now().Add(time.Duration(a.HealthSeconds) * time.Second)
	cname := a.Name + "-" + web + "-1"
	var last error
	for {
		state, _, _ := m.Exec(ctx, "docker", "inspect", "--format", "{{.State.Running}}", "--", cname)
		if strings.TrimSpace(state) == "false" {
			return fmt.Errorf("the %s service exited during start-up", web)
		}
		if last = check(); last == nil {
			return nil
		}
		if time.Now().After(deadline) {
			if a.HealthPath != "" {
				return fmt.Errorf("health check GET %s failed for %ds: %v", a.HealthPath, a.HealthSeconds, last)
			}
			return fmt.Errorf("the %s service did not accept connections on port %d within %ds", web, a.ContainerPort, a.HealthSeconds)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(poll):
		}
	}
}

func (m *Manager) down(ctx context.Context, name string, log io.Writer) {
	out, code, err := m.Exec(ctx, "docker", composeArgs(name, m.runPath(name), "", "down", "--remove-orphans", "--timeout", "10")...)
	if err != nil || code != 0 {
		fmt.Fprintf(log, "==> docker compose down (exit %d): %s\n", code, clip(out))
	}
	_ = os.Remove(m.runPath(name))
}

// Remove stops a stack and deletes its containers and networks. Its
// volumes stay: they belong to the project, not to one deploy.
func (m *Manager) Remove(ctx context.Context, name string) (map[string]any, error) {
	if !nameRe.MatchString(name) {
		return nil, fmt.Errorf("invalid name %q", name)
	}
	out, code, err := m.Exec(ctx, "docker", composeArgs(name, m.runPath(name), "", "down", "--remove-orphans", "--timeout", "10")...)
	if err != nil || code != 0 {
		return nil, fmt.Errorf("docker compose down failed (exit %d): %s", code, clip(out))
	}
	_ = os.Remove(m.runPath(name))
	return map[string]any{"name": name, "removed": true}, nil
}

var slugRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

// RemoveVolumes deletes a deleted project's data: its stack volumes
// (labelled with the project) and a catalogue app's data volume. A volume
// still in use by a container is not removed and fails the job.
func (m *Manager) RemoveVolumes(ctx context.Context, slug string) (map[string]any, error) {
	if !slugRe.MatchString(slug) {
		return nil, fmt.Errorf("invalid project %q", slug)
	}
	out, code, err := m.Exec(ctx, "docker", "volume", "ls", "--quiet", "--filter", "label=rootadmin.project="+slug)
	if err != nil || code != 0 {
		return nil, fmt.Errorf("docker volume ls failed (exit %d): %s", code, clip(out))
	}
	names := strings.Fields(out)
	app := "ra-vol-" + slug + "-data"
	if _, code, err := m.Exec(ctx, "docker", "volume", "inspect", "--format", "{{.Name}}", "--", app); err == nil && code == 0 {
		names = append(names, app)
	}
	removed := []string{}
	seen := map[string]bool{}
	for _, n := range names {
		// Only RootAdmin's own volumes for this project, whatever the label says.
		if seen[n] || !strings.HasPrefix(n, "ra-vol-"+slug+"-") {
			continue
		}
		seen[n] = true
		out, code, err := m.Exec(ctx, "docker", "volume", "rm", "--", n)
		if err != nil || code != 0 {
			return nil, fmt.Errorf("could not remove volume %s (exit %d): %s", n, code, clip(out))
		}
		removed = append(removed, n)
	}
	return map[string]any{"removed": removed}, nil
}

// Logs writes the last lines of every service of a stack.
func (m *Manager) Logs(ctx context.Context, name string, tail int, log io.Writer) (map[string]any, error) {
	if !nameRe.MatchString(name) {
		return nil, fmt.Errorf("invalid name %q", name)
	}
	if tail <= 0 || tail > 2000 {
		tail = 200
	}
	out, code, err := m.Exec(ctx, "docker", composeArgs(name, m.runPath(name), "", "logs", "--no-color", "--tail", strconv.Itoa(tail))...)
	if err != nil || code != 0 {
		return nil, fmt.Errorf("docker compose logs failed (exit %d): %s", code, clip(out))
	}
	_, _ = io.WriteString(log, out)
	return map[string]any{"name": name, "lines": strings.Count(out, "\n")}, nil
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 600 {
		return s[:600] + "…"
	}
	return s
}

func redact(w io.Writer, secret string) io.Writer {
	if secret == "" {
		return w
	}
	return &redactor{w: w, secret: secret}
}

type redactor struct {
	w      io.Writer
	secret string
}

func (r *redactor) Write(p []byte) (int, error) {
	if !bytes.Contains(p, []byte(r.secret)) {
		return r.w.Write(p)
	}
	if _, err := r.w.Write(bytes.ReplaceAll(p, []byte(r.secret), []byte("****"))); err != nil {
		return 0, err
	}
	return len(p), nil
}
