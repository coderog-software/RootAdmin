// Package native builds and runs projects without Docker (module M19).
//
// Each project gets its own Linux system user. Builds (npm install and the
// build script, which run the project's own code) run as that user in a
// transient systemd unit with a read-only system, no home folders and a
// memory cap. A Node app runs as a sandboxed systemd service under that user,
// listening on a loopback port behind Caddy. Static sites have no process:
// Caddy serves their files.
//
// Every program runs with a fixed argument list and no shell, like the
// rest of the agent.
package native

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/build"
	"github.com/coderog-software/rootadmin/agent/internal/container"
	"github.com/coderog-software/rootadmin/agent/internal/inventory"
	"github.com/coderog-software/rootadmin/agent/internal/portguard"
)

// Exec runs a program and returns its combined output. Replaceable in tests.
type Exec func(ctx context.Context, name string, args ...string) (output string, exitCode int, err error)

// Manager builds and runs native projects.
type Manager struct {
	Exec Exec
	// Stream runs a program with live output (builds). Replaceable in tests.
	Stream build.Stream
	// SitesDir holds each project's releases, static files and data
	// (default /var/lib/rootadmin/sites). Readable paths only where needed.
	SitesDir string
	// StateDir is the agent's own folder for build records, env files and
	// static routes. Mode 0700, root only.
	StateDir string
	// WorkDir holds temporary checkouts.
	WorkDir string
	// RuntimesDir holds language runtimes (default /opt/rootadmin/runtimes).
	RuntimesDir string
	// UnitDir is where service files go (default /etc/systemd/system).
	UnitDir string
	// SbinDir is where php-fpm is looked for (default /usr/sbin).
	SbinDir string
	// PHPConfDir holds PHP-FPM pool files (default /etc/rootadmin/php).
	PHPConfDir string
	// BinDir is where workers' and cron jobs' programs are looked up
	// (default /usr/bin).
	BinDir string
	// WorkerGrace is how long a worker must stay up. Default 5s.
	WorkerGrace time.Duration
	// NodeBase overrides where Node.js is downloaded from (a mirror).
	NodeBase string
	// Download fetches a URL and returns its sha256. Replaceable in tests.
	Download func(ctx context.Context, url string, w io.Writer) (string, error)
	// Dial and HTTPGet check that an app is up. Replaceable in tests.
	Dial    func(ctx context.Context, addr string) error
	HTTPGet func(ctx context.Context, url string) (int, error)
	// UserExists reports whether a system user exists. Replaceable in tests.
	UserExists func(name string) bool

	buildMu sync.Mutex
	mu      sync.Mutex
}

// Record is what a native build left behind, keyed by its image name.
type Record struct {
	Image     string   `json:"image"`
	Slug      string   `json:"slug"`
	User      string   `json:"user"`
	Framework string   `json:"framework"`
	Kind      string   `json:"kind"`
	Release   string   `json:"release"`
	Root      string   `json:"root,omitempty"`
	Start     []string `json:"start,omitempty"`
	// DocRoot is the PHP web root inside the release (PHP-FPM's root).
	DocRoot string `json:"docRoot,omitempty"`
}

// static is a static site copy: Caddy serves Root for 127.0.0.1:Port.
type static struct {
	Port int    `json:"port"`
	Root string `json:"root"`
	// PHPRoot is set for PHP copies: Caddy sends .php requests to PHP-FPM
	// on Port with this document root, and serves other files from Root.
	PHPRoot string `json:"php_root,omitempty"`
}

var (
	imageRe = regexp.MustCompile(`^rootadmin/([a-z0-9][a-z0-9-]{0,39}):([A-Za-z0-9_.-]{1,64})$`)
	nameRe  = regexp.MustCompile(`^ra-[a-z0-9][a-z0-9-]{0,62}$`)
)

// KeepReleases is how many builds a project keeps, besides running ones.
const KeepReleases = 5

func (m *Manager) unitDir() string {
	if m.UnitDir == "" {
		return "/etc/systemd/system"
	}
	return m.UnitDir
}

// UserFor names a project's system user: "ra-" and the slug, shortened
// with a hash when it would pass the 32 characters Linux allows.
func UserFor(slug string) string {
	u := "ra-" + slug
	if len(u) <= 32 {
		return u
	}
	sum := sha256.Sum256([]byte(slug))
	return "ra-" + strings.TrimRight(slug[:20], "-") + "-" + hex.EncodeToString(sum[:])[:6]
}

func parseImage(img string) (slug, tag string, err error) {
	p := imageRe.FindStringSubmatch(img)
	if p == nil {
		return "", "", fmt.Errorf("invalid image name %q", img)
	}
	return p[1], p[2], nil
}

func (m *Manager) recordPath(img string) string {
	slug, tag, _ := parseImage(img)
	return filepath.Join(m.StateDir, "builds", slug, tag+".json")
}

// Lookup returns the native build behind an image name, if there is one.
func (m *Manager) Lookup(img string) (*Record, bool) {
	if _, _, err := parseImage(img); err != nil {
		return nil, false
	}
	raw, err := os.ReadFile(m.recordPath(img))
	if err != nil {
		return nil, false
	}
	var r Record
	if json.Unmarshal(raw, &r) != nil {
		return nil, false
	}
	return &r, true
}

func writeJSON(path string, v any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (m *Manager) run(ctx context.Context, name string, args ...string) error {
	out, code, err := m.Exec(ctx, name, args...)
	if code > 0 {
		return fmt.Errorf("%s exited with %d: %s", name, code, clip(out))
	}
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return nil
}

func (m *Manager) userExists(name string) bool {
	if m.UserExists != nil {
		return m.UserExists(name)
	}
	_, code, err := m.Exec(context.Background(), "id", "-u", "--", name)
	return err == nil && code == 0
}

// ensureProject creates the project's user and folders:
//
//	<sites>/<slug>            root 0711 (Caddy may pass through, not list)
//	<sites>/<slug>/releases   user 0700 (code; read-only for the running app)
//	<sites>/<slug>/home       user 0700 (npm cache)
//	<sites>/<slug>/data       user 0700 (the only folder the app may write)
//	<sites>/<slug>/public     root 0755 (static files for Caddy)
func (m *Manager) ensureProject(ctx context.Context, slug string) (string, string, error) {
	user := UserFor(slug)
	if !m.userExists(user) {
		if err := m.run(ctx, "useradd", "--system", "--user-group", "--home-dir", "/nonexistent",
			"--no-create-home", "--shell", "/usr/sbin/nologin", "--", user); err != nil {
			return "", "", err
		}
	}
	base := filepath.Join(m.SitesDir, slug)
	if err := os.MkdirAll(m.SitesDir, 0o711); err != nil {
		return "", "", err
	}
	if err := os.MkdirAll(base, 0o711); err != nil {
		return "", "", err
	}
	if err := os.Chmod(base, 0o711); err != nil {
		return "", "", err
	}
	for _, d := range []string{"releases", "home", "data"} {
		p := filepath.Join(base, d)
		if err := os.MkdirAll(p, 0o700); err != nil {
			return "", "", err
		}
		if err := m.run(ctx, "chown", user+":"+user, "--", p); err != nil {
			return "", "", err
		}
	}
	if err := os.MkdirAll(filepath.Join(base, "public"), 0o755); err != nil {
		return "", "", err
	}
	return user, base, nil
}

// sandboxed runs a build command as the project's user in a transient
// systemd unit: read-only system, no access to home folders, private /tmp,
// no new privileges, capped memory and process count. Only the release and
// the project's npm cache are writable.
func (m *Manager) sandboxed(ctx context.Context, user, release, home, nodeDir, slice string, log io.Writer, argv ...string) error {
	args := []string{
		"--quiet", "--pipe", "--wait", "--collect",
		"--uid=" + user, "--gid=" + user,
		"--working-directory=" + release,
		"-p", "ProtectSystem=strict",
		"-p", "ProtectHome=yes",
		"-p", "PrivateTmp=yes",
		"-p", "PrivateDevices=yes",
		"-p", "NoNewPrivileges=yes",
		"-p", "ReadWritePaths=" + release + " " + home,
		"-p", "MemoryMax=3G",
		"-p", "TasksMax=1024",
		"-p", "RuntimeMaxSec=1500",
		"-E", "HOME=" + home,
		"-E", "PATH=" + pathFor(nodeDir),
		"-E", "npm_config_cache=" + filepath.Join(home, ".npm"),
		"-E", "COMPOSER_HOME=" + filepath.Join(home, ".composer"),
		"-E", "PIP_CACHE_DIR=" + filepath.Join(home, ".cache", "pip"),
		"-E", "npm_config_update_notifier=false",
		"-E", "CI=1",
	}
	args = append(args, "-p", portguard.ExecStartPre(0))
	if slice != "" {
		args = append(args, "--slice="+slice)
	}
	args = append(args, "--")
	return m.Stream(ctx, release, nil, log, "systemd-run", append(args, argv...)...)
}

func pathFor(nodeDir string) string {
	if nodeDir == "" {
		return "/usr/bin:/bin"
	}
	return filepath.Join(nodeDir, "bin") + ":/usr/bin:/bin"
}

// Build clones a repository and builds it natively into a new release.
// The Result names the release by image, like a Docker build, so the
// panel's deploys work unchanged.
func (m *Manager) Build(ctx context.Context, a build.Args, log io.Writer) (*build.Result, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	slug, tag, err := parseImage(a.Image)
	if err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "==> Waiting for other builds on this server\n")
	m.buildMu.Lock()
	defer m.buildMu.Unlock()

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
	plan, err := Detect(ctxDir)
	if err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "==> Detected %s (native, no Docker)\n", plan.Framework)

	user, base, err := m.ensureProject(ctx, slug)
	if err != nil {
		return nil, err
	}
	release := filepath.Join(base, "releases", tag)
	_ = os.RemoveAll(release)
	// The checkout without its Git history, owned by the project's user.
	_ = os.RemoveAll(filepath.Join(dir, ".git"))
	if err := m.run(ctx, "cp", "-a", "--", ctxDir, release); err != nil {
		return nil, err
	}
	if err := m.run(ctx, "chown", "-R", user+":"+user, "--", release); err != nil {
		return nil, err
	}
	home := filepath.Join(base, "home")

	var nodeDir string
	if len(plan.Install) > 0 || plan.Kind == KindNode {
		if nodeDir, err = m.EnsureNode(ctx, log); err != nil {
			return nil, err
		}
	}
	steps := [][]string{plan.Install, plan.Build}
	if plan.Kind == KindPHP {
		if _, _, err := m.EnsurePHP(ctx, log); err != nil {
			return nil, err
		}
		if plan.Composer {
			composer := []string{"composer", "install", "--no-dev", "--optimize-autoloader",
				"--no-interaction", "--no-progress", "--prefer-dist"}
			steps = append([][]string{composer}, steps...)
		}
	}
	if plan.Kind == KindPython {
		py, err := m.EnsurePython(ctx, log)
		if err != nil {
			return nil, err
		}
		steps = append(pythonSteps(py, release, plan), steps...)
		if len(plan.PipExtra) > 0 {
			fmt.Fprintf(log, "==> Adding %s to run the app\n", strings.Join(plan.PipExtra, " "))
		}
	}
	for _, step := range steps {
		if len(step) == 0 {
			continue
		}
		fmt.Fprintf(log, "==> %s\n", strings.Join(step, " "))
		if err := m.sandboxed(ctx, user, release, home, nodeDir, a.Slice, log, step...); err != nil {
			return nil, fmt.Errorf("%s failed: %w", strings.Join(step, " "), err)
		}
	}

	rec := Record{
		Image: a.Image, Slug: slug, User: user, Framework: plan.Framework,
		Kind: plan.Kind, Release: release, Start: plan.Start,
	}
	switch plan.Kind {
	case KindStatic:
		root, err := m.publish(ctx, base, release, plan.Out, tag, "index.html")
		if err != nil {
			return nil, err
		}
		rec.Root = root
	case KindPHP:
		if plan.Laravel {
			if err := m.shareStorage(ctx, user, base, release); err != nil {
				return nil, err
			}
		}
		// Caddy serves the web root's other files from a public copy and
		// passes .php requests to PHP-FPM, which reads the release itself.
		root, err := m.publish(ctx, base, release, plan.DocRoot, tag, "index.php")
		if err != nil {
			return nil, err
		}
		rec.Root = root
		rec.DocRoot = filepath.Join(release, filepath.FromSlash(plan.DocRoot))
	}
	if err := writeJSON(m.recordPath(a.Image), rec); err != nil {
		return nil, err
	}
	m.prune(ctx, slug, base)
	fmt.Fprintf(log, "==> Built release %s\n", tag)

	app, files := inventory.FromDir(ctxDir)
	inv := &build.Inventory{Lockfiles: files, App: [][3]string{}, OSPackages: [][3]string{},
		Note: "Native build: OS packages are the server's own."}
	for _, p := range app {
		if len(inv.App) == 5000 {
			break
		}
		inv.App = append(inv.App, [3]string{p.Ecosystem, p.Name, p.Version})
	}
	return &build.Result{Commit: sha, Message: msg, Framework: plan.Framework, Image: a.Image, Inventory: inv}, nil
}

// publish copies a static build's output to public/<tag>, owned by root
// and readable by all (Caddy serves it; these files are public anyway).
func (m *Manager) publish(ctx context.Context, base, release, out, tag, index string) (string, error) {
	src := filepath.Join(release, filepath.FromSlash(out))
	rel, err := filepath.Rel(release, src)
	if err != nil || strings.HasPrefix(rel, "..") {
		return "", errors.New("invalid output folder")
	}
	st, err := os.Lstat(src)
	if err != nil || !st.IsDir() {
		return "", fmt.Errorf("the build did not produce %s/", out)
	}
	if _, err := os.Stat(filepath.Join(src, index)); err != nil {
		return "", fmt.Errorf("%s/ has no %s", out, index)
	}
	root := filepath.Join(base, "public", tag)
	_ = os.RemoveAll(root)
	// Links are copied as links; the ones that leave the copy are dropped
	// below, because Caddy follows links wherever they point.
	if err := m.run(ctx, "cp", "-a", "--no-preserve=ownership", "--", src, root); err != nil {
		return "", err
	}
	for _, p := range []string{".git", "node_modules", ".env"} {
		_ = os.RemoveAll(filepath.Join(root, p))
	}
	if err := m.run(ctx, "chown", "-R", "root:root", "--", root); err != nil {
		return "", err
	}
	if err := dropOutsideLinks(root); err != nil {
		_ = os.RemoveAll(root)
		return "", err
	}
	if err := m.run(ctx, "chmod", "-R", "u=rwX,go=rX", "--", root); err != nil {
		return "", err
	}
	return root, nil
}

// prune keeps the newest KeepReleases builds of a project and every build a
// running app or static site still uses.
func (m *Manager) prune(ctx context.Context, slug, base string) {
	dir := filepath.Join(m.StateDir, "builds", slug)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type rec struct {
		r  Record
		at time.Time
	}
	var all []rec
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		info, ierr := e.Info()
		var r Record
		if err != nil || ierr != nil || json.Unmarshal(raw, &r) != nil {
			continue
		}
		all = append(all, rec{r, info.ModTime()})
	}
	sort.Slice(all, func(i, j int) bool { return all[i].at.After(all[j].at) })
	used := m.inUse()
	for i, x := range all {
		if i < KeepReleases || used[x.r.Release] || (x.r.Root != "" && used[x.r.Root]) {
			continue
		}
		if !strings.HasPrefix(x.r.Release, base+string(os.PathSeparator)) {
			continue
		}
		_ = os.RemoveAll(x.r.Release)
		if x.r.Root != "" && strings.HasPrefix(x.r.Root, base+string(os.PathSeparator)) {
			_ = os.RemoveAll(x.r.Root)
		}
		_ = os.Remove(m.recordPath(x.r.Image))
	}
}

// inUse lists release folders of installed services and static roots.
func (m *Manager) inUse() map[string]bool {
	used := map[string]bool{}
	for _, s := range m.statics() {
		used[s.Root] = true
	}
	units, _ := filepath.Glob(filepath.Join(m.unitDir(), "ra-*.service"))
	for _, u := range units {
		raw, err := os.ReadFile(u)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(raw), "\n") {
			if v, ok := strings.CutPrefix(line, "WorkingDirectory="); ok {
				used[v] = true
			}
		}
	}
	return used
}

func (m *Manager) staticsPath() string { return filepath.Join(m.StateDir, "static.json") }

func (m *Manager) statics() map[string]static {
	out := map[string]static{}
	raw, err := os.ReadFile(m.staticsPath())
	if err == nil {
		_ = json.Unmarshal(raw, &out)
	}
	return out
}

// Site is how Caddy serves a native copy without a plain proxy.
type Site struct {
	Root    string // files served from disk
	PHPRoot string // PHP-FPM document root, for PHP copies
}

// Sites maps the loopback upstream of each static or PHP copy to how Caddy
// serves it.
func (m *Manager) Sites() map[string]Site {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]Site{}
	for _, s := range m.statics() {
		out[net.JoinHostPort("127.0.0.1", strconv.Itoa(s.Port))] = Site{Root: s.Root, PHPRoot: s.PHPRoot}
	}
	return out
}

func (m *Manager) unitPath(name string) string {
	return filepath.Join(m.unitDir(), name+".service")
}

func (m *Manager) envPath(name string) string {
	return filepath.Join(m.StateDir, "env", name+".env")
}

// Has reports whether a copy with this name runs natively.
func (m *Manager) Has(name string) bool {
	if !nameRe.MatchString(name) {
		return false
	}
	if _, err := os.Stat(m.unitPath(name)); err == nil {
		return true
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	_, ok := m.statics()[name]
	return ok
}

// ErrUnsupported marks container features that have no native version yet.
var ErrUnsupported = errors.New("not available for native projects yet")

// Run starts one copy of a native build on a loopback port and waits until
// it is healthy. a is the same request the panel sends for a container.
func (m *Manager) Run(ctx context.Context, a container.RunArgs, rec *Record, log io.Writer) (map[string]any, error) {
	switch {
	case !nameRe.MatchString(a.Name):
		return nil, fmt.Errorf("invalid name %q", a.Name)
	case len(a.Command) > 0 && !a.Worker:
		return nil, fmt.Errorf("commands for app copies are %w", ErrUnsupported)
	case a.App != "" || len(a.Volumes) > 0:
		return nil, fmt.Errorf("catalogue apps need Docker on this server")
	case a.BindIP != "":
		return nil, fmt.Errorf("copies on other servers are %w", ErrUnsupported)
	case a.Worker:
		return m.runWorker(ctx, a, rec, log)
	case a.Port < container.MinPort || a.Port > container.MaxPort:
		return nil, fmt.Errorf("port %d is outside %d-%d", a.Port, container.MinPort, container.MaxPort)
	}
	switch rec.Kind {
	case KindStatic:
		return m.runStatic(a, rec, log)
	case KindPHP:
		return m.runPHP(ctx, a, rec, log)
	case KindPython:
		return m.runPython(ctx, a, rec, log)
	}
	return m.runService(ctx, a, rec, log)
}

func (m *Manager) runStatic(a container.RunArgs, rec *Record, log io.Writer) (map[string]any, error) {
	if _, err := os.Stat(filepath.Join(rec.Root, "index.html")); err != nil {
		return nil, fmt.Errorf("the files of this build are gone; build again")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	all := m.statics()
	all[a.Name] = static{Port: a.Port, Root: rec.Root}
	if err := writeJSON(m.staticsPath(), all); err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "==> %s serves %s (static, no process)\n", a.Name, rec.Root)
	return map[string]any{"name": a.Name, "port": a.Port, "healthy": true, "native": true, "static": true}, nil
}

var envKey = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)

// service is what a native copy runs: its command, the environment the
// agent adds and the folders it may write.
type service struct {
	start    []string
	env      map[string]string
	writable []string
}

// unit is the systemd service of one copy of an app.
func (m *Manager) unit(a container.RunArgs, rec *Record, svc service, envFile string) string {
	start := svc.start
	var b strings.Builder
	w := func(s string) { b.WriteString(s + "\n") }
	w("# Written by rootadmin-agent; changes are overwritten.")
	w("[Unit]")
	w("Description=RootAdmin app " + a.Name)
	w("After=network.target")
	w("")
	w("[Service]")
	w("User=" + rec.User)
	w("Group=" + rec.User)
	w("WorkingDirectory=" + rec.Release)
	w("EnvironmentFile=" + envFile)
	own := a.Port
	if a.Worker {
		own = 0
	}
	w(portguard.ExecStartPre(own))
	w("ExecStart=" + execLine(start))
	if a.Worker {
		// Queue workers exit on purpose (max jobs, max time) and restart.
		w("Restart=always")
	} else {
		w("Restart=on-failure")
	}
	w("RestartSec=2")
	if a.Limits.MemoryMB > 0 {
		w(fmt.Sprintf("MemoryMax=%dM", a.Limits.MemoryMB))
	}
	if a.Limits.CPUs > 0 {
		w(fmt.Sprintf("CPUQuota=%d%%", int(a.Limits.CPUs*100)))
	}
	w("TasksMax=512")
	if a.Slice != "" {
		w("Slice=" + a.Slice)
	}
	for _, h := range hardening {
		w(h)
	}
	w("ReadWritePaths=" + strings.Join(svc.writable, " "))
	w("")
	w("[Install]")
	w("WantedBy=multi-user.target")
	return b.String()
}

func (m *Manager) runService(ctx context.Context, a container.RunArgs, rec *Record, log io.Writer) (map[string]any, error) {
	if len(rec.Start) == 0 {
		return nil, errors.New("this build has no start command")
	}
	if _, err := os.Stat(rec.Release); err != nil {
		return nil, fmt.Errorf("the files of this build are gone; build again")
	}
	nodeDir, err := m.EnsureNode(ctx, log)
	if err != nil {
		return nil, err
	}
	base := filepath.Dir(filepath.Dir(rec.Release))
	start := slices.Clone(rec.Start)
	if start[0] == "npm" || start[0] == "node" {
		start[0] = filepath.Join(nodeDir, "bin", start[0])
	}
	port := strconv.Itoa(a.Port)
	// The app listens on its own loopback port; Caddy is the only way in.
	return m.startService(ctx, a, rec, service{
		start: start,
		env: map[string]string{
			"PORT": port, "HOST": "127.0.0.1", "HOSTNAME": "127.0.0.1",
			"NITRO_HOST": "127.0.0.1", "NITRO_PORT": port, "NODE_ENV": "production",
			"HOME": filepath.Join(base, "data"), "PATH": pathFor(nodeDir),
		},
		writable: []string{filepath.Join(base, "data")},
	}, log)
}

// startService writes and starts a copy's systemd service and waits until
// it is healthy; on failure it is removed again.
func (m *Manager) startService(ctx context.Context, a container.RunArgs, rec *Record, svc service, log io.Writer) (map[string]any, error) {
	env := map[string]string{}
	for k, v := range a.Env {
		if !envKey.MatchString(k) || strings.ContainsAny(v, "\x00\r\n") || len(v) > 32*1024 {
			return nil, fmt.Errorf("invalid environment variable %q", k)
		}
		env[k] = v
	}
	for k, v := range svc.env {
		env[k] = v
	}
	envFile := m.envPath(a.Name)
	if err := writeEnv(envFile, env); err != nil {
		return nil, err
	}
	unitFile := m.unitPath(a.Name)
	if err := os.WriteFile(unitFile, []byte(m.unit(a, rec, svc, envFile)), 0o644); err != nil {
		return nil, err
	}
	fail := func(err error) (map[string]any, error) {
		logs, _, _ := m.Exec(ctx, "journalctl", "--unit", a.Name, "--lines", "40", "--no-pager", "--output", "cat")
		_, _ = m.Remove(ctx, a.Name)
		fmt.Fprintf(log, "==> App output:\n%s\n", logs)
		return nil, fmt.Errorf("%w; last output: %s", err, clip(logs))
	}
	if err := m.run(ctx, "systemctl", "daemon-reload"); err != nil {
		return fail(err)
	}
	if a.Worker {
		fmt.Fprintf(log, "==> Starting worker %s as %s\n", a.Name, rec.User)
	} else {
		fmt.Fprintf(log, "==> Starting %s as %s on 127.0.0.1:%d\n", a.Name, rec.User, a.Port)
	}
	if err := m.run(ctx, "systemctl", "enable", "--now", a.Name+".service"); err != nil {
		return fail(err)
	}
	if err := m.waitHealthy(ctx, a); err != nil {
		return fail(err)
	}
	fmt.Fprintf(log, "==> %s is up\n", a.Name)
	return map[string]any{"name": a.Name, "port": a.Port, "healthy": true, "native": true}, nil
}

func writeEnv(path string, env map[string]string) error {
	keys := make([]string, 0, len(env))
	for k := range env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		// systemd EnvironmentFile: quote so spaces, quotes and $ stay literal.
		v := strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(env[k])
		b.WriteString(k + "=\"" + v + "\"\n")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(b.String()), 0o600)
}

func (m *Manager) waitHealthy(ctx context.Context, a container.RunArgs) error {
	if a.Worker {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(m.workerGrace()):
		}
		if _, code, _ := m.Exec(ctx, "systemctl", "is-active", "--quiet", a.Name+".service"); code != 0 {
			return errors.New("the worker exited during start-up")
		}
		return nil
	}
	secs := a.HealthSeconds
	if secs == 0 {
		secs = 60
	}
	deadline := time.Now().Add(time.Duration(secs) * time.Second)
	addr := net.JoinHostPort("127.0.0.1", strconv.Itoa(a.Port))
	dial := m.Dial
	if dial == nil {
		dial = container.TCPDial
	}
	check := func() error { return dial(ctx, addr) }
	if a.HealthPath != "" {
		get := m.HTTPGet
		if get == nil {
			get = container.HTTPGet
		}
		check = func() error {
			code, err := get(ctx, "http://"+addr+a.HealthPath)
			if err != nil {
				return err
			}
			if code < 200 || code >= 400 {
				return fmt.Errorf("HTTP %d", code)
			}
			return nil
		}
	}
	for {
		if _, code, _ := m.Exec(ctx, "systemctl", "is-active", "--quiet", a.Name+".service"); code != 0 {
			return errors.New("the app exited during start-up")
		}
		last := check()
		if last == nil {
			return nil
		}
		if time.Now().After(deadline) {
			if a.HealthPath != "" {
				return fmt.Errorf("health check GET %s failed for %ds: %v", a.HealthPath, secs, last)
			}
			return fmt.Errorf("the app did not accept connections on port %d within %ds", a.Port, secs)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
}

// Remove stops a native copy and deletes its service, or drops a static
// site copy. Unknown names are not an error (nothing to remove).
func (m *Manager) Remove(ctx context.Context, name string) (map[string]any, error) {
	if !nameRe.MatchString(name) {
		return nil, fmt.Errorf("invalid name %q", name)
	}
	unitFile := m.unitPath(name)
	if _, err := os.Stat(unitFile); err == nil {
		_, _, _ = m.Exec(ctx, "systemctl", "disable", "--now", name+".service")
		if err := os.Remove(unitFile); err != nil {
			return nil, err
		}
		_ = os.Remove(m.envPath(name))
		_ = os.Remove(filepath.Join(m.phpConfDir(), name+".conf"))
		_, _, _ = m.Exec(ctx, "systemctl", "daemon-reload")
	}
	m.mu.Lock()
	all := m.statics()
	if _, ok := all[name]; ok {
		delete(all, name)
		if err := writeJSON(m.staticsPath(), all); err != nil {
			m.mu.Unlock()
			return nil, err
		}
	}
	m.mu.Unlock()
	return map[string]any{"name": name, "removed": true}, nil
}

// Logs returns the last lines a native app wrote.
func (m *Manager) Logs(ctx context.Context, name string, tail int, log io.Writer) (map[string]any, error) {
	if !nameRe.MatchString(name) {
		return nil, fmt.Errorf("invalid name %q", name)
	}
	if tail < 1 || tail > 5000 {
		return nil, errors.New("tail must be 1-5000 lines")
	}
	if _, err := os.Stat(m.unitPath(name)); err != nil {
		_, _ = io.WriteString(log, "Static sites have no process and no log.\n")
		return map[string]any{"name": name, "bytes": 0, "truncated": false}, nil
	}
	out, code, err := m.Exec(ctx, "journalctl", "--unit", name, "--lines", strconv.Itoa(tail), "--no-pager", "--output", "short-iso")
	if err != nil && code < 0 {
		return nil, fmt.Errorf("journalctl: %w", err)
	}
	truncated := len(out) > container.MaxLogBytes
	if truncated {
		out = out[len(out)-container.MaxLogBytes:]
	}
	_, _ = io.WriteString(log, out)
	return map[string]any{"name": name, "bytes": len(out), "truncated": truncated}, nil
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 600 {
		return "…" + s[len(s)-600:]
	}
	return s
}

type redactor struct {
	w      io.Writer
	secret string
}

func redact(w io.Writer, secret string) io.Writer {
	if secret == "" {
		return w
	}
	return &redactor{w, secret}
}

func (r *redactor) Write(p []byte) (int, error) {
	if !strings.Contains(string(p), r.secret) {
		return r.w.Write(p)
	}
	if _, err := r.w.Write([]byte(strings.ReplaceAll(string(p), r.secret, "****"))); err != nil {
		return 0, err
	}
	return len(p), nil
}
