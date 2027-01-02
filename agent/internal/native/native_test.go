package native

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/coderog-software/rootadmin/agent/internal/build"
	"github.com/coderog-software/rootadmin/agent/internal/container"
)

const buildID = "0b7d8f6e-1111-4a2b-9c3d-123456789abc"

type fake struct {
	t     *testing.T
	repo  map[string]string // files the "clone" creates
	calls []string
	// active answers systemctl is-active.
	active bool
}

func (f *fake) exec(_ context.Context, name string, args ...string) (string, int, error) {
	f.calls = append(f.calls, name+" "+strings.Join(args, " "))
	if name == "runuser" { // as the project's user: here, the test's own
		name, args = args[3], args[4:]
	}
	switch name {
	case "mkdir":
		if out, err := exec.Command("mkdir", args...).CombinedOutput(); err != nil {
			return string(out), 1, err
		}
	case "cp":
		// Real copies; ownership options are harmless for the test user.
		out, err := exec.Command("cp", filterCp(args)...).CombinedOutput()
		if err != nil {
			return string(out), 1, err
		}
	case "systemctl":
		if len(args) > 0 && args[0] == "is-active" && !f.active {
			return "", 3, nil
		}
	case "journalctl":
		return "boom: cannot find module\n", 0, nil
	}
	return "", 0, nil
}

func filterCp(args []string) []string {
	var out []string
	for _, a := range args {
		if a != "--no-preserve=ownership" {
			out = append(out, a)
		}
	}
	return out
}

func (f *fake) stream(_ context.Context, dir string, _ []string, w io.Writer, name string, args ...string) error {
	f.calls = append(f.calls, name+" "+strings.Join(args, " "))
	if name == "git" && args[0] == "clone" {
		dest := args[len(args)-1]
		for p, body := range f.repo {
			full := filepath.Join(dest, p)
			if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
				return err
			}
			if target, ok := strings.CutPrefix(body, "link:"); ok {
				if err := os.Symlink(target, full); err != nil {
					return err
				}
				continue
			}
			if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
				return err
			}
		}
		return os.MkdirAll(filepath.Join(dest, ".git"), 0o755)
	}
	if name == "git" && args[0] == "rev-parse" {
		_, err := io.WriteString(w, strings.Repeat("a", 40)+"\n")
		return err
	}
	if name == "systemd-run" && strings.Contains(strings.Join(args, " "), "npm run build") {
		// The build script writes dist/ in the release.
		if err := os.MkdirAll(filepath.Join(dir, "dist"), 0o755); err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(dir, "dist", "index.html"), []byte("<h1>built</h1>"), 0o644)
	}
	return nil
}

func manager(t *testing.T, f *fake) *Manager {
	root := t.TempDir()
	m := &Manager{
		Exec:        f.exec,
		Stream:      f.stream,
		SitesDir:    filepath.Join(root, "sites"),
		StateDir:    filepath.Join(root, "state"),
		WorkDir:     filepath.Join(root, "work"),
		RuntimesDir: filepath.Join(root, "runtimes"),
		UnitDir:     filepath.Join(root, "units"),
		UserExists:  func(string) bool { return true },
		Dial:        func(context.Context, string) error { return nil },
	}
	if err := os.MkdirAll(filepath.Join(m.NodeDir(), "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(m.NodeDir(), "bin", "node"), nil, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(m.UnitDir, 0o755); err != nil {
		t.Fatal(err)
	}
	return m
}

func args(img string) build.Args {
	return build.Args{BuildID: buildID, RepoURL: "https://example.com/a/b.git", Branch: "main", Image: img}
}

func TestDetect(t *testing.T) {
	cases := map[string]struct {
		files map[string]string
		fw    string
		kind  string
		err   string
	}{
		"static":   {files: map[string]string{"index.html": "x"}, fw: "static", kind: KindStatic},
		"vite":     {files: map[string]string{"package.json": `{"scripts":{"build":"vite build"},"devDependencies":{"vite":"7"}}`}, fw: "static-build", kind: KindStatic},
		"next":     {files: map[string]string{"package.json": `{"scripts":{"build":"next build","start":"next start"},"dependencies":{"next":"16"}}`}, fw: "nextjs", kind: KindNode},
		"node":     {files: map[string]string{"package.json": `{"scripts":{"start":"node server.js"}}`}, fw: "node", kind: KindNode},
		"php":      {files: map[string]string{"index.php": "<?php"}, fw: "php", kind: KindPHP},
		"laravel":  {files: map[string]string{"artisan": "", "composer.json": "{}"}, fw: "laravel", kind: KindPHP},
		"docker":   {files: map[string]string{"Dockerfile": "FROM x"}, err: "needs Docker"},
		"nothing":  {files: map[string]string{"README": "x"}, err: "could not detect"},
		"no start": {files: map[string]string{"package.json": `{"scripts":{}}`}, err: "no start script"},
	}
	for name, c := range cases {
		dir := t.TempDir()
		for p, b := range c.files {
			if err := os.WriteFile(filepath.Join(dir, p), []byte(b), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		p, err := Detect(dir)
		if c.err != "" {
			if err == nil || !strings.Contains(err.Error(), c.err) {
				t.Errorf("%s: err = %v", name, err)
			}
			continue
		}
		if err != nil || p.Framework != c.fw || p.Kind != c.kind {
			t.Errorf("%s: %+v %v", name, p, err)
		}
	}
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "Dockerfile"), []byte("FROM x"), 0o644)
	if _, err := Detect(dir); !errors.Is(err, ErrNeedsDocker) {
		t.Errorf("a Dockerfile project must ask for Docker: %v", err)
	}
}

func TestUserFor(t *testing.T) {
	if UserFor("shop") != "ra-shop" {
		t.Fatal(UserFor("shop"))
	}
	long := strings.Repeat("a", 40)
	u := UserFor(long)
	if len(u) > 32 || !strings.HasPrefix(u, "ra-") || u == UserFor(strings.Repeat("a", 39)+"b") {
		t.Fatalf("UserFor(long) = %q", u)
	}
}

func TestStaticBuildRunRemove(t *testing.T) {
	f := &fake{t: t, repo: map[string]string{"index.html": "<h1>hi</h1>", ".env": "SECRET=1"}}
	m := manager(t, f)
	res, err := m.Build(context.Background(), args("rootadmin/site:3"), io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if res.Framework != "static" || res.Commit != strings.Repeat("a", 40) {
		t.Fatalf("result %+v", res)
	}
	rec, ok := m.Lookup("rootadmin/site:3")
	if !ok || rec.Kind != KindStatic || rec.User != "ra-site" {
		t.Fatalf("record %+v %v", rec, ok)
	}
	if _, err := os.Stat(filepath.Join(rec.Root, "index.html")); err != nil {
		t.Fatal("static files were not published")
	}
	if _, err := os.Stat(filepath.Join(rec.Root, ".env")); err == nil {
		t.Fatal(".env must not be published")
	}
	if _, err := os.Stat(filepath.Join(rec.Release, ".git")); err == nil {
		t.Fatal("the release must not contain .git")
	}
	run := container.RunArgs{Name: "ra-site-prod-1", Image: "rootadmin/site:3", Port: 20001, ContainerPort: 8080}
	if _, err := m.Run(context.Background(), run, rec, io.Discard); err != nil {
		t.Fatal(err)
	}
	if got := m.Sites()["127.0.0.1:20001"].Root; got != rec.Root {
		t.Fatalf("sites %v", m.Sites())
	}
	if !m.Has("ra-site-prod-1") {
		t.Fatal("Has")
	}
	if _, err := m.Remove(context.Background(), "ra-site-prod-1"); err != nil {
		t.Fatal(err)
	}
	if len(m.Sites()) != 0 || m.Has("ra-site-prod-1") {
		t.Fatal("static copy not removed")
	}
}

func TestViteBuildRunsSandboxed(t *testing.T) {
	f := &fake{t: t, repo: map[string]string{
		"package.json":      `{"scripts":{"build":"vite build"},"devDependencies":{"vite":"7"}}`,
		"package-lock.json": "{}",
	}}
	m := manager(t, f)
	if _, err := m.Build(context.Background(), args("rootadmin/app:1"), io.Discard); err != nil {
		t.Fatal(err)
	}
	var runs []string
	for _, c := range f.calls {
		if strings.HasPrefix(c, "systemd-run ") {
			runs = append(runs, c)
		}
	}
	if len(runs) != 2 || !strings.HasSuffix(runs[0], "-- npm ci --no-audit --no-fund") || !strings.HasSuffix(runs[1], "-- npm run build") {
		t.Fatalf("sandboxed runs: %v", runs)
	}
	for _, want := range []string{"--uid=ra-app", "ProtectSystem=strict", "ProtectHome=yes", "NoNewPrivileges=yes", "MemoryMax=", "ExecStartPre=-+/usr/local/bin/rootadmin-agent port-guard 0"} {
		if !strings.Contains(runs[0], want) {
			t.Errorf("build sandbox lacks %s: %s", want, runs[0])
		}
	}
	rec, _ := m.Lookup("rootadmin/app:1")
	if !strings.HasSuffix(rec.Root, filepath.Join("public", "1")) {
		t.Fatalf("root %q", rec.Root)
	}
}

func TestNodeServiceUnit(t *testing.T) {
	f := &fake{t: t, active: true, repo: map[string]string{"package.json": `{"scripts":{"start":"node server.js"}}`}}
	m := manager(t, f)
	if _, err := m.Build(context.Background(), args("rootadmin/api:7"), io.Discard); err != nil {
		t.Fatal(err)
	}
	rec, _ := m.Lookup("rootadmin/api:7")
	run := container.RunArgs{
		Name: "ra-api-prod-2", Image: "rootadmin/api:7", Port: 20002, ContainerPort: 3000,
		Env:    map[string]string{"GREETING": `say "hi" $HOME`, "PORT": "3000"},
		Limits: container.Limits{MemoryMB: 256, CPUs: 0.5},
	}
	if _, err := m.Run(context.Background(), run, rec, io.Discard); err != nil {
		t.Fatal(err)
	}
	unit, err := os.ReadFile(filepath.Join(m.UnitDir, "ra-api-prod-2.service"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"User=ra-api", "WorkingDirectory=" + rec.Release, "MemoryMax=256M", "CPUQuota=50%",
		"ProtectSystem=strict", "NoNewPrivileges=yes", "port-guard 2", "CapabilityBoundingSet=\n",
		"ExecStart=\"" + filepath.Join(m.NodeDir(), "bin", "npm") + "\" \"start\"",
	} {
		if !strings.Contains(string(unit), want) {
			t.Errorf("unit lacks %q:\n%s", want, unit)
		}
	}
	envFile := filepath.Join(m.StateDir, "env", "ra-api-prod-2.env")
	env, _ := os.ReadFile(envFile)
	if !strings.Contains(string(env), `PORT="20002"`) || !strings.Contains(string(env), `GREETING="say \"hi\" $HOME"`) {
		t.Fatalf("env file:\n%s", env)
	}
	if st, _ := os.Stat(envFile); st.Mode().Perm() != 0o600 {
		t.Fatalf("env mode %v", st.Mode())
	}
	// A running app keeps its release through pruning.
	if !m.inUse()[rec.Release] {
		t.Fatal("running release not marked in use")
	}
	if _, err := m.Remove(context.Background(), "ra-api-prod-2"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(envFile); err == nil {
		t.Fatal("env file left behind")
	}
}

func TestNodeServiceFailsCleanly(t *testing.T) {
	f := &fake{t: t, active: false, repo: map[string]string{"package.json": `{"scripts":{"start":"node server.js"}}`}}
	m := manager(t, f)
	if _, err := m.Build(context.Background(), args("rootadmin/api:1"), io.Discard); err != nil {
		t.Fatal(err)
	}
	rec, _ := m.Lookup("rootadmin/api:1")
	_, err := m.Run(context.Background(), container.RunArgs{Name: "ra-api-prod-1", Image: rec.Image, Port: 20003}, rec, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "cannot find module") {
		t.Fatalf("err = %v", err)
	}
	if m.Has("ra-api-prod-1") {
		t.Fatal("a failed copy must be removed")
	}
}

func TestRunRefusesContainerOnlyFeatures(t *testing.T) {
	m := manager(t, &fake{t: t})
	rec := &Record{Kind: KindStatic}
	for _, a := range []container.RunArgs{
		{Name: "ra-x-1", Port: 20000, Worker: true, Command: []string{"node", "w.js"}},
		{Name: "ra-x-1", Port: 20000, Command: []string{"x"}},
		{Name: "ra-x-1", Port: 20000, App: "wordpress"},
		{Name: "ra-x-1", Port: 20000, BindIP: "10.88.0.2"},
		{Name: "ra-x-1", Port: 80},
		{Name: "bad", Port: 20000},
	} {
		if _, err := m.Run(context.Background(), a, rec, io.Discard); err == nil {
			t.Errorf("%+v must be refused", a)
		}
	}
}

func TestEnsureNodeChecksChecksum(t *testing.T) {
	f := &fake{t: t}
	m := manager(t, f)
	os.RemoveAll(m.NodeDir())
	m.Download = func(_ context.Context, url string, w io.Writer) (string, error) {
		if !strings.HasPrefix(url, NodeBase+"/v"+NodeVersion+"/node-v"+NodeVersion+"-linux-") {
			t.Errorf("url %s", url)
		}
		_, _ = io.WriteString(w, "not node")
		return "0000", nil
	}
	if _, err := m.EnsureNode(context.Background(), io.Discard); err == nil || !strings.Contains(err.Error(), "checksum") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Stat(m.NodeDir()); err == nil {
		t.Fatal("nothing may be installed after a bad download")
	}
}

func TestLaravelBuildAndRun(t *testing.T) {
	f := &fake{t: t, active: true, repo: map[string]string{
		"artisan":                    "#!/usr/bin/env php",
		"composer.json":              "{}",
		"public/index.php":           "<?php echo 'hi';",
		"public/robots.txt":          "User-agent: *",
		"storage/app/.gitignore":     "*",
		"storage/logs/.gitignore":    "*",
		"bootstrap/cache/.gitignore": "*",
		".env":                       "APP_KEY=secret",
	}}
	m := manager(t, f)
	sbin := t.TempDir()
	m.SbinDir = sbin
	m.PHPConfDir = t.TempDir()
	// PHP is "installed" by apt-get in this test.
	exec0 := f.exec
	m.Exec = func(ctx context.Context, name string, args ...string) (string, int, error) {
		if name == "env" && strings.Contains(strings.Join(args, " "), "apt-get install") {
			_ = os.WriteFile(filepath.Join(sbin, "php-fpm8.3"), nil, 0o755)
		}
		return exec0(ctx, name, args...)
	}
	res, err := m.Build(context.Background(), args("rootadmin/shop:4"), io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if res.Framework != "laravel" {
		t.Fatal(res.Framework)
	}
	var composer string
	for _, c := range f.calls {
		if strings.HasPrefix(c, "systemd-run ") && strings.Contains(c, "-- composer install --no-dev") {
			composer = c
		}
	}
	if composer == "" || !strings.Contains(composer, "COMPOSER_HOME=") {
		t.Fatalf("composer did not run sandboxed: %v", f.calls)
	}
	joined := strings.Join(f.calls, "\n")
	if !strings.Contains(joined, "systemctl disable --now php8.3-fpm.service") {
		t.Error("the distribution's php-fpm service must be turned off")
	}
	rec, _ := m.Lookup("rootadmin/shop:4")
	if rec.Kind != KindPHP || rec.DocRoot != filepath.Join(rec.Release, "public") {
		t.Fatalf("record %+v", rec)
	}
	link, err := os.Readlink(filepath.Join(rec.Release, "storage"))
	if err != nil || !strings.HasSuffix(link, filepath.Join("data", "storage")) {
		t.Fatalf("storage must point at the data folder: %q %v", link, err)
	}
	if _, err := os.Stat(filepath.Join(link, "framework", "views")); err != nil {
		t.Fatal("Laravel's storage folders were not made")
	}
	if _, err := os.Stat(filepath.Join(rec.Root, "robots.txt")); err != nil {
		t.Fatal("the web root was not published")
	}
	run := container.RunArgs{Name: "ra-shop-prod-4", Image: rec.Image, Port: 20010, HealthPath: "/up",
		Limits: container.Limits{MemoryMB: 512}, Env: map[string]string{"APP_KEY": "base64:x"}}
	if _, err := m.Run(context.Background(), run, rec, io.Discard); err != nil {
		t.Fatal(err)
	}
	unit, _ := os.ReadFile(filepath.Join(m.UnitDir, "ra-shop-prod-4.service"))
	conf, _ := os.ReadFile(filepath.Join(m.PHPConfDir, "ra-shop-prod-4.conf"))
	for _, want := range []string{"User=ra-shop", "php-fpm8.3\" \"--nodaemonize\" \"--fpm-config\"", "ProtectSystem=strict",
		"ReadWritePaths=" + filepath.Dir(link) + " " + filepath.Join(rec.Release, "bootstrap", "cache")} {
		if !strings.Contains(string(unit), want) {
			t.Errorf("unit lacks %q:\n%s", want, unit)
		}
	}
	if !strings.Contains(string(conf), "listen = 127.0.0.1:20010") || !strings.Contains(string(conf), "pm.max_children = 8") ||
		strings.Contains(string(conf), "base64:x") {
		t.Errorf("pool config:\n%s", conf)
	}
	site := m.Sites()["127.0.0.1:20010"]
	if site.PHPRoot != rec.DocRoot || site.Root != rec.Root {
		t.Fatalf("site %+v", site)
	}
	if _, err := m.Remove(context.Background(), "ra-shop-prod-4"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(m.PHPConfDir, "ra-shop-prod-4.conf")); err == nil || len(m.Sites()) != 0 {
		t.Fatal("pool config or site left behind")
	}
}
