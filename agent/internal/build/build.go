// Package build clones a Git repository and builds a Docker image from it.
// Every program runs with a fixed argument list and no shell. The Git token
// for private repos is passed through the environment, never on the command
// line or in a URL, so it does not show up in process lists or logs.
package build

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/coderog-software/rootadmin/agent/internal/tenant"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/inventory"
)

// Args is what the panel sends for a build.run job.
type Args struct {
	BuildID string `json:"buildId"`
	RepoURL string `json:"repoUrl"`
	Branch  string `json:"branch"`
	Commit  string `json:"commit"`
	Token   string `json:"token"`
	RootDir string `json:"rootDir"`
	Image   string `json:"image"`
	// Engine is "native", "docker", "compose" or "" (native when this
	// server can, M19).
	Engine string `json:"engine,omitempty"`
	// ComposeFile and ComposeService are for the compose engine: the file
	// in the root directory ("" for compose.yaml and the usual names) and
	// the service that gets web traffic ("" for the only one, or "web").
	ComposeFile    string `json:"composeFile,omitempty"`
	ComposeService string `json:"composeService,omitempty"`
	// Tenant is the hosting customer, if any (M19): its slice caps what
	// all of the customer's processes use together. Slice is set by the agent.
	Tenant *tenant.Tenant `json:"tenant,omitempty"`
	Slice  string         `json:"-"`
}

// Result goes back to the panel.
type Result struct {
	Commit    string     `json:"commit"`
	Message   string     `json:"message"`
	Framework string     `json:"framework"`
	Image     string     `json:"image"`
	Inventory *Inventory `json:"inventory,omitempty"`
}

// Inventory lists what the build contains, for vulnerability checks in the
// panel. Packages are [ecosystem, name, version], kept compact on purpose.
type Inventory struct {
	Lockfiles  []string    `json:"lockfiles"`
	App        [][3]string `json:"app"`
	OS         string      `json:"os"`
	OSPackages [][3]string `json:"osPackages"`
	Note       string      `json:"note,omitempty"`
}

// Caps on what one build reports (the panel keeps the result).
const (
	maxAppPackages = 5000
	maxOSPackages  = 3000
)

func compact(list []inventory.Package, max int) [][3]string {
	out := make([][3]string, 0, len(list))
	for _, p := range list {
		if len(out) == max {
			break
		}
		out = append(out, [3]string{p.Ecosystem, p.Name, p.Version})
	}
	return out
}

// takeInventory lists app packages from the checkout and OS packages from
// the image. It never fails the build: problems end up in the note.
func (b *Builder) takeInventory(ctx context.Context, dir, image string, log io.Writer) *Inventory {
	app, files := inventory.FromDir(dir)
	inv := &Inventory{Lockfiles: files, App: compact(app, maxAppPackages), OSPackages: [][3]string{}}
	docker := func(ctx context.Context, w io.Writer, args ...string) error {
		return b.Run(ctx, dir, nil, w, "docker", args...)
	}
	img, err := inventory.FromImage(ctx, docker, image)
	if err != nil {
		inv.Note = err.Error()
	} else {
		inv.OS = img.OS
		inv.OSPackages = compact(img.Packages, maxOSPackages)
		inv.Note = img.Note
	}
	// Keep the answer well under what the panel accepts for a build.
	for size(inv) > maxInventoryBytes && (len(inv.App) > 0 || len(inv.OSPackages) > 0) {
		inv.App = inv.App[:len(inv.App)*3/4]
		inv.OSPackages = inv.OSPackages[:len(inv.OSPackages)*3/4]
		inv.Note = "The package list was cut short (too many packages)."
	}
	fmt.Fprintf(log, "==> Listed %d app packages from %d lockfiles and %d OS packages (%s)\n",
		len(inv.App), len(files), len(inv.OSPackages), orNone(inv.OS))
	return inv
}

const maxInventoryBytes = 768 << 10

func size(inv *Inventory) int {
	b, _ := json.Marshal(inv)
	return len(b)
}

func orNone(s string) string {
	if s == "" {
		return "no OS"
	}
	return s
}

var (
	uuid           = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	branch         = regexp.MustCompile(`^[A-Za-z0-9._/-]{1,200}$`)
	commit         = regexp.MustCompile(`^([0-9a-f]{40}|[0-9a-f]{64})$`)
	rootDir        = regexp.MustCompile(`^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$`)
	composeService = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)
	image          = regexp.MustCompile(`^rootadmin/[a-z0-9][a-z0-9-]{0,39}:[A-Za-z0-9_.-]{1,64}$`)
)

// Validate re-checks everything from the panel before running anything.
func (a *Args) Validate() error {
	if !uuid.MatchString(a.BuildID) {
		return errors.New("invalid build id")
	}
	u, err := url.Parse(a.RepoURL)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Host == "" || u.RawQuery != "" || u.Fragment != "" {
		return fmt.Errorf("repository URL must be https without credentials")
	}
	b := a.Branch
	if !branch.MatchString(b) || strings.HasPrefix(b, "-") || strings.Contains(b, "..") ||
		strings.Contains(b, "//") || strings.HasSuffix(b, "/") || strings.HasSuffix(b, ".") {
		return fmt.Errorf("invalid branch %q", b)
	}
	if a.Commit != "" && !commit.MatchString(a.Commit) {
		return errors.New("invalid commit")
	}
	if a.RootDir != "" {
		if !rootDir.MatchString(a.RootDir) {
			return fmt.Errorf("invalid root directory %q", a.RootDir)
		}
		for _, seg := range strings.Split(a.RootDir, "/") {
			if seg == "." || seg == ".." {
				return fmt.Errorf("invalid root directory %q", a.RootDir)
			}
		}
	}
	if a.Engine != "" && a.Engine != "native" && a.Engine != "docker" && a.Engine != "compose" {
		return fmt.Errorf("invalid engine %q", a.Engine)
	}
	if a.Engine != "compose" && (a.ComposeFile != "" || a.ComposeService != "") {
		return errors.New("a compose file or service needs the compose engine")
	}
	if f := a.ComposeFile; f != "" {
		if len(f) > 200 || !rootDir.MatchString(f) {
			return fmt.Errorf("invalid compose file %q", f)
		}
		for _, seg := range strings.Split(f, "/") {
			if seg == "." || seg == ".." {
				return fmt.Errorf("invalid compose file %q", f)
			}
		}
	}
	if a.ComposeService != "" && !composeService.MatchString(a.ComposeService) {
		return fmt.Errorf("invalid compose service %q", a.ComposeService)
	}
	if !image.MatchString(a.Image) {
		return fmt.Errorf("invalid image name %q", a.Image)
	}
	if len(a.Token) > 500 || strings.ContainsAny(a.Token, "\r\n") {
		return errors.New("invalid token")
	}
	return nil
}

// SystemStream runs a real program with a minimal environment.
func SystemStream(ctx context.Context, dir string, env []string, w io.Writer, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	// Keep the agent's HOME (Docker reads registry logins from ~/.docker).
	// Never point it into the checkout, or tools would write into the image.
	home := os.Getenv("HOME")
	if home == "" {
		home = "/"
	}
	cmd.Env = append([]string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C", "HOME=" + home}, env...)
	cmd.Stdout = w
	cmd.Stderr = w
	cmd.WaitDelay = 5 * time.Second
	return cmd.Run()
}

// Stream runs a program in dir with extra environment, writing its combined
// output to w. Replaceable in tests.
type Stream func(ctx context.Context, dir string, env []string, w io.Writer, name string, args ...string) error

// Builder runs builds one at a time, so a server is not swamped.
type Builder struct {
	// WorkDir holds one temporary checkout per build; removed afterwards.
	WorkDir string
	Run     Stream
	mu      sync.Mutex
}

// Build clones, detects the framework and runs docker build.
func (b *Builder) Build(ctx context.Context, a Args, log io.Writer) (*Result, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "==> Waiting for other builds on this server\n")
	b.mu.Lock()
	defer b.mu.Unlock()

	if err := os.MkdirAll(b.WorkDir, 0o700); err != nil {
		return nil, err
	}
	dir := filepath.Join(b.WorkDir, a.BuildID)
	_ = os.RemoveAll(dir)
	defer os.RemoveAll(dir)

	log = &redactor{w: log, secret: a.Token}
	sha, msg, ctxDir, err := Checkout(ctx, b.Run, b.WorkDir, dir, a, log)
	if err != nil {
		return nil, err
	}
	plan, err := Detect(ctxDir)
	if err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "==> Detected %s\n", plan.Framework)
	dockerfile := filepath.Join(ctxDir, "Dockerfile")
	if plan.Dockerfile == "" && !inRepo(ctxDir, "Dockerfile") {
		return nil, errors.New("the Dockerfile points outside the repo")
	}
	if plan.Dockerfile != "" {
		scratch, err := ScratchDir(b.WorkDir)
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(scratch)
		dockerfile = filepath.Join(scratch, "Dockerfile")
		if err := os.WriteFile(dockerfile, []byte(plan.Dockerfile), 0o600); err != nil {
			return nil, err
		}
		fmt.Fprintf(log, "==> No Dockerfile in the repo; using a generated one:\n%s\n", plan.Dockerfile)
		// Never ship .git (history, maybe secrets) inside a generated image.
		if !inRepo(ctxDir, ".dockerignore") {
			if err := writeIgnore(ctxDir, ".git\nnode_modules\n.env\n.env.*\n"); err != nil {
				return nil, err
			}
		}
	}

	fmt.Fprintf(log, "==> Building image %s\n", a.Image)
	shaTag := strings.SplitN(a.Image, ":", 2)[0] + ":" + short(sha)
	args := []string{"build",
		"--progress", "plain",
		"--file", dockerfile,
		"--tag", a.Image, "--tag", shaTag,
		"--label", "rootadmin.build=" + a.BuildID,
		"--label", "org.opencontainers.image.revision=" + sha,
	}
	if a.Slice != "" {
		// A customer's build steps count against the customer's slice.
		args = append(args, "--cgroup-parent", a.Slice)
	}
	args = append(args, "--", ctxDir)
	if err := b.Run(ctx, ctxDir, []string{"DOCKER_BUILDKIT=1"}, log, "docker", args...); err != nil {
		return nil, fmt.Errorf("docker build failed: %w", err)
	}
	fmt.Fprintf(log, "==> Built %s (also tagged %s)\n", a.Image, shaTag)
	inv := b.takeInventory(ctx, ctxDir, a.Image, log)
	return &Result{Commit: sha, Message: msg, Framework: plan.Framework, Image: a.Image, Inventory: inv}, nil
}

// Checkout clones the repository into dir (inside workDir) at the requested
// branch or commit, and returns the commit, its subject line and the build
// context (dir, or its root directory). Shared by Docker and native builds.
// log should already hide the token.
func Checkout(ctx context.Context, run Stream, workDir, dir string, a Args, log io.Writer) (sha, subject, ctxDir string, err error) {
	env := gitEnv(a.Token)

	fmt.Fprintf(log, "==> Cloning %s (%s)\n", a.RepoURL, a.Branch)
	if err := run(ctx, workDir, env, log, "git", "clone", "--depth", "50", "--single-branch",
		"--no-tags", "--branch", a.Branch, "--", a.RepoURL, dir); err != nil {
		return "", "", "", fmt.Errorf("git clone failed: %w", err)
	}
	if a.Commit != "" {
		fmt.Fprintf(log, "==> Checking out %s\n", a.Commit[:12])
		if err := run(ctx, dir, env, log, "git", "checkout", "--quiet", "--detach", a.Commit); err != nil {
			// Not in the shallow history: fetch that one commit.
			if err := run(ctx, dir, env, log, "git", "fetch", "--quiet", "--depth", "1", "origin", a.Commit); err != nil {
				return "", "", "", fmt.Errorf("commit %s not found on %s", a.Commit[:12], a.Branch)
			}
			if err := run(ctx, dir, env, log, "git", "checkout", "--quiet", "--detach", a.Commit); err != nil {
				return "", "", "", fmt.Errorf("git checkout failed: %w", err)
			}
		}
	}
	var head, msg strings.Builder
	if err := run(ctx, dir, env, &head, "git", "rev-parse", "HEAD"); err != nil {
		return "", "", "", fmt.Errorf("git rev-parse failed: %w", err)
	}
	_ = run(ctx, dir, env, &msg, "git", "log", "-1", "--format=%s")
	sha = strings.TrimSpace(head.String())
	fmt.Fprintf(log, "==> Commit %s %s\n", short(sha), strings.TrimSpace(msg.String()))

	ctxDir = dir
	if a.RootDir != "" {
		ctxDir = filepath.Join(dir, filepath.FromSlash(a.RootDir))
		if !isDir(ctxDir) {
			return "", "", "", fmt.Errorf("root directory %q does not exist in the repo", a.RootDir)
		}
		// A link in the repository must not point the build at the
		// server's own files.
		real, err1 := filepath.EvalSymlinks(ctxDir)
		top, err2 := filepath.EvalSymlinks(dir)
		if rel, err := filepath.Rel(top, real); err1 != nil || err2 != nil || err != nil || rel == ".." || strings.HasPrefix(rel, "../") {
			return "", "", "", fmt.Errorf("root directory %q points outside the repo", a.RootDir)
		}
	}
	return sha, strings.TrimSpace(msg.String()), ctxDir, nil
}

// gitEnv keeps git non-interactive, https only, and passes the token as an
// HTTP header via GIT_CONFIG_* (git 2.31+), not in argv or the URL.
func gitEnv(token string) []string {
	env := []string{
		"GIT_TERMINAL_PROMPT=0",
		"GIT_ALLOW_PROTOCOL=https",
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_CONFIG_GLOBAL=/dev/null",
	}
	if token != "" {
		basic := base64.StdEncoding.EncodeToString([]byte("x-access-token:" + token))
		env = append(env,
			"GIT_CONFIG_COUNT=1",
			"GIT_CONFIG_KEY_0=http.extraHeader",
			"GIT_CONFIG_VALUE_0=Authorization: Basic "+basic,
		)
	}
	return env
}

func short(sha string) string {
	if len(sha) > 12 {
		return sha[:12]
	}
	return sha
}

func isDir(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

// redactor hides the token if a tool ever prints it.
type redactor struct {
	w      io.Writer
	secret string
}

func (r *redactor) Write(p []byte) (int, error) {
	if r.secret == "" || !strings.Contains(string(p), r.secret) {
		return r.w.Write(p)
	}
	if _, err := r.w.Write([]byte(strings.ReplaceAll(string(p), r.secret, "****"))); err != nil {
		return 0, err
	}
	return len(p), nil
}

// Plan is how a project will be built.
type Plan struct {
	Framework string
	// Dockerfile is set when the repo has none and one was generated.
	Dockerfile string
}

// Detect picks a build plan from the files in dir.
func Detect(dir string) (*Plan, error) {
	if fileExists(filepath.Join(dir, "Dockerfile")) {
		return &Plan{Framework: "dockerfile"}, nil
	}
	// PHP before Node: Laravel apps usually have a package.json for assets too.
	if fileExists(filepath.Join(dir, "composer.json")) || fileExists(filepath.Join(dir, "index.php")) {
		return phpPlan(dir), nil
	}
	if raw, err := ReadIn(dir, "package.json"); err == nil {
		return nodePlan(dir, raw)
	}
	if fileExists(filepath.Join(dir, "index.html")) {
		return &Plan{Framework: "static", Dockerfile: staticDockerfile(".")}, nil
	}
	return nil, errors.New("could not detect how to build this project: add a Dockerfile, a package.json or an index.html")
}

type pkgJSON struct {
	Scripts         map[string]string `json:"scripts"`
	Dependencies    map[string]string `json:"dependencies"`
	DevDependencies map[string]string `json:"devDependencies"`
	PackageManager  string            `json:"packageManager"`
}

func nodePlan(dir string, raw []byte) (*Plan, error) {
	var p pkgJSON
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, fmt.Errorf("package.json is not valid JSON: %w", err)
	}
	has := func(dep string) bool {
		_, a := p.Dependencies[dep]
		_, b := p.DevDependencies[dep]
		return a || b
	}
	install := "npm install --no-audit --no-fund"
	if fileExists(filepath.Join(dir, "package-lock.json")) {
		install = "npm ci --no-audit --no-fund"
	}
	build := ""
	if _, ok := p.Scripts["build"]; ok {
		build = "RUN npm run build\n"
	}
	_, hasStart := p.Scripts["start"]

	switch {
	case has("next"):
		return &Plan{Framework: "nextjs", Dockerfile: nodeDockerfile(install, build, `["npm", "start"]`)}, nil
	case has("nuxt"):
		return &Plan{Framework: "nuxt", Dockerfile: nodeDockerfile(install, build, `["node", ".output/server/index.mjs"]`)}, nil
	case !hasStart && build != "" && (has("vite") || has("astro") || has("@vue/cli-service") || has("react-scripts")):
		out := "dist"
		if has("react-scripts") {
			out = "build"
		}
		return &Plan{Framework: "static-build", Dockerfile: staticBuildDockerfile(install, out)}, nil
	case hasStart:
		return &Plan{Framework: "node", Dockerfile: nodeDockerfile(install, build, `["npm", "start"]`)}, nil
	}
	return nil, errors.New("package.json has no start script and no known static build; add a Dockerfile")
}

// Images are pinned to major versions; updates arrive with RootAdmin releases.
const (
	nodeImage     = "node:24-alpine"
	caddyImage    = "caddy:2-alpine"
	composerImage = "composer:2"
	// FrankenPHP: PHP inside Caddy, one small container, no separate nginx or FPM.
	phpImage = "dunglas/frankenphp:1-php8.4-alpine"
)

// phpPlan serves PHP and Laravel apps with FrankenPHP on port 8080.
func phpPlan(dir string) *Plan {
	laravel := fileExists(filepath.Join(dir, "artisan"))
	composer := fileExists(filepath.Join(dir, "composer.json"))
	root := "/app"
	if fileExists(filepath.Join(dir, "public", "index.php")) {
		root = "/app/public"
	}
	assets := false
	if raw, err := ReadIn(dir, "package.json"); err == nil {
		var p pkgJSON
		if json.Unmarshal(raw, &p) == nil {
			_, assets = p.Scripts["build"]
		}
	}
	install := "npm install --no-audit --no-fund"
	if fileExists(filepath.Join(dir, "package-lock.json")) {
		install = "npm ci --no-audit --no-fund"
	}

	var b strings.Builder
	src := "."
	if composer {
		b.WriteString("FROM " + composerImage + " AS vendor\nWORKDIR /app\n" +
			"COPY composer.json composer.lock* ./\n" +
			"RUN composer install --no-dev --no-interaction --no-scripts --prefer-dist --no-autoloader --ignore-platform-reqs\n" +
			"COPY . .\n" +
			"RUN composer dump-autoload --optimize --no-dev --no-scripts\n\n")
	}
	if assets {
		b.WriteString("FROM " + nodeImage + " AS assets\nWORKDIR /app\n" +
			"COPY package*.json ./\nRUN " + install + "\nCOPY . .\nRUN npm run build\n\n")
	}
	b.WriteString("FROM " + phpImage + "\n" +
		"ENV SERVER_NAME=:8080 SERVER_ROOT=" + root + "\n" +
		"WORKDIR /app\n")
	if composer {
		b.WriteString("COPY --from=vendor /app /app\n")
	} else {
		b.WriteString("COPY " + src + " /app\n")
	}
	if assets {
		b.WriteString("COPY --from=assets /app/public /app/public\n")
	}
	if laravel {
		b.WriteString("RUN mkdir -p storage/framework/cache storage/framework/sessions storage/framework/views storage/logs bootstrap/cache \\\n" +
			"  && chown -R www-data:www-data storage bootstrap/cache\n")
	}
	b.WriteString("EXPOSE 8080\n")
	fw := "php"
	if laravel {
		fw = "laravel"
	}
	return &Plan{Framework: fw, Dockerfile: b.String()}
}

func nodeDockerfile(install, build, cmd string) string {
	return `FROM ` + nodeImage + `
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package*.json ./
RUN NODE_ENV=development ` + install + `
COPY . .
` + build + `USER node
EXPOSE 3000
CMD ` + cmd + `
`
}

func staticBuildDockerfile(install, out string) string {
	return `FROM ` + nodeImage + ` AS build
WORKDIR /app
COPY package*.json ./
RUN ` + install + `
COPY . .
RUN npm run build

FROM ` + caddyImage + `
COPY --from=build /app/` + out + ` /srv
EXPOSE 8080
CMD ["caddy", "file-server", "--root", "/srv", "--listen", ":8080"]
`
}

func staticDockerfile(src string) string {
	return `FROM ` + caddyImage + `
COPY ` + src + ` /srv
EXPOSE 8080
CMD ["caddy", "file-server", "--root", "/srv", "--listen", ":8080"]
`
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.Mode().IsRegular()
}
