package build

import (
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func good() Args {
	return Args{
		BuildID: "11111111-2222-3333-4444-555555555555",
		RepoURL: "https://github.com/acme/web.git",
		Branch:  "main",
		Image:   "rootadmin/web:1",
	}
}

func TestValidate(t *testing.T) {
	if err := (&Args{}).Validate(); err == nil {
		t.Fatal("empty args must fail")
	}
	a := good()
	if err := a.Validate(); err != nil {
		t.Fatal(err)
	}
	bad := []func(*Args){
		func(a *Args) { a.RepoURL = "http://github.com/acme/web" },
		func(a *Args) { a.RepoURL = "https://user:pw@github.com/acme/web" },
		func(a *Args) { a.RepoURL = "file:///etc" },
		func(a *Args) { a.RepoURL = "ext::sh -c touch% /tmp/pwned" },
		func(a *Args) { a.Branch = "--upload-pack=evil" },
		func(a *Args) { a.Branch = "a..b" },
		func(a *Args) { a.Branch = "main;reboot" },
		func(a *Args) { a.Commit = "abc" },
		func(a *Args) { a.RootDir = "../etc" },
		func(a *Args) { a.RootDir = "/etc" },
		func(a *Args) { a.RootDir = "apps/../.." },
		func(a *Args) { a.Image = "evil/image:1" },
		func(a *Args) { a.Token = "a\nb" },
	}
	for i, f := range bad {
		a := good()
		f(&a)
		if err := a.Validate(); err == nil {
			t.Errorf("case %d (%+v) should fail", i, a)
		}
	}
}

func write(t *testing.T, dir, name, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestDetect(t *testing.T) {
	cases := []struct {
		files map[string]string
		want  string
	}{
		{map[string]string{"Dockerfile": "FROM scratch", "package.json": "{}"}, "dockerfile"},
		{map[string]string{"package.json": `{"dependencies":{"next":"15"},"scripts":{"build":"next build","start":"next start"}}`}, "nextjs"},
		{map[string]string{"package.json": `{"devDependencies":{"vite":"7"},"scripts":{"build":"vite build"}}`}, "static-build"},
		{map[string]string{"package.json": `{"scripts":{"start":"node server.js"}}`}, "node"},
		{map[string]string{"index.html": "<h1>hi</h1>"}, "static"},
		{map[string]string{"composer.json": "{}", "artisan": "", "public/index.php": "", "package.json": `{"scripts":{"build":"vite build"}}`}, "laravel"},
		{map[string]string{"index.php": "<?php echo 1;"}, "php"},
	}
	for _, tc := range cases {
		dir := t.TempDir()
		for n, b := range tc.files {
			write(t, dir, n, b)
		}
		p, err := Detect(dir)
		if err != nil || p.Framework != tc.want {
			t.Errorf("%v: got %+v %v, want %s", tc.files, p, err, tc.want)
		}
	}
	if _, err := Detect(t.TempDir()); err == nil {
		t.Error("empty repo must fail detection")
	}
	dir := t.TempDir()
	write(t, dir, "package.json", `{"scripts":{"test":"x"}}`)
	if _, err := Detect(dir); err == nil {
		t.Error("package.json without start or build must fail")
	}
}

type call struct {
	dir  string
	env  []string
	name string
	args []string
}

// fakeStream plays git and docker: clone writes the repo files.
func fakeStream(files map[string]string, calls *[]call) Stream {
	return func(_ context.Context, dir string, env []string, w io.Writer, name string, args ...string) error {
		*calls = append(*calls, call{dir, env, name, args})
		switch {
		case name == "git" && args[0] == "clone":
			dest := args[len(args)-1]
			for n, b := range files {
				p := filepath.Join(dest, n)
				_ = os.MkdirAll(filepath.Dir(p), 0o755)
				_ = os.WriteFile(p, []byte(b), 0o644)
			}
			io.WriteString(w, "Cloning into 'x'... token=s3cret-token\n")
		case name == "git" && args[0] == "rev-parse":
			io.WriteString(w, "0123456789abcdef0123456789abcdef01234567\n")
		case name == "git" && args[0] == "log":
			io.WriteString(w, "Add homepage\n")
		case name == "docker":
			io.WriteString(w, "#1 DONE\n")
		}
		return nil
	}
}

func TestBuildGeneratesDockerfileAndHidesToken(t *testing.T) {
	var calls []call
	work := t.TempDir()
	b := &Builder{WorkDir: work, Run: fakeStream(map[string]string{"site/index.html": "<h1>hi</h1>"}, &calls)}
	a := good()
	a.Token = "s3cret-token"
	a.RootDir = "site"
	var log bytes.Buffer
	res, err := b.Build(context.Background(), a, &log)
	if err != nil {
		t.Fatal(err)
	}
	if res.Framework != "static" || res.Commit != "0123456789abcdef0123456789abcdef01234567" || res.Message != "Add homepage" {
		t.Errorf("res = %+v", res)
	}
	for _, c := range calls {
		if strings.Contains(strings.Join(c.args, " "), "s3cret") {
			t.Errorf("token leaked into argv: %v", c.args)
		}
	}
	clone := calls[0]
	if clone.name != "git" || !strings.Contains(strings.Join(clone.args, " "), "--branch main -- https://github.com/acme/web.git") {
		t.Errorf("clone = %+v", clone)
	}
	if !strings.Contains(strings.Join(clone.env, " "), "GIT_CONFIG_VALUE_0=Authorization: Basic") {
		t.Errorf("token header missing from env: %v", clone.env)
	}
	if strings.Contains(log.String(), "s3cret-token") {
		t.Error("token must be redacted from the log")
	}
	var docker call
	for _, c := range calls {
		if c.name == "docker" && c.args[0] == "build" {
			docker = c
		}
	}
	joined := strings.Join(docker.args, " ")
	if docker.name != "docker" || !strings.Contains(joined, "--tag rootadmin/web:1 --tag rootadmin/web:0123456789ab") ||
		!strings.Contains(joined, ".rootadmin.Dockerfile") {
		t.Errorf("docker = %v", docker.args)
	}
	entries, _ := os.ReadDir(work)
	if len(entries) != 0 {
		t.Errorf("checkout must be removed, found %v", entries)
	}
}

func TestBuildMissingRootDir(t *testing.T) {
	var calls []call
	b := &Builder{WorkDir: t.TempDir(), Run: fakeStream(map[string]string{"index.html": "x"}, &calls)}
	a := good()
	a.RootDir = "nope"
	if _, err := b.Build(context.Background(), a, io.Discard); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Fatalf("err = %v", err)
	}
	for _, c := range calls {
		if c.name == "docker" {
			t.Fatal("docker must not run")
		}
	}
}

func TestLaravelDockerfile(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "composer.json", "{}")
	write(t, dir, "artisan", "")
	write(t, dir, "public/index.php", "")
	write(t, dir, "package.json", `{"scripts":{"build":"vite build"}}`)
	p, err := Detect(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"FROM composer:2 AS vendor", "FROM node:24-alpine AS assets", "SERVER_ROOT=/app/public", "COPY --from=vendor /app /app", "chown -R www-data:www-data storage"} {
		if !strings.Contains(p.Dockerfile, want) {
			t.Errorf("Dockerfile missing %q:\n%s", want, p.Dockerfile)
		}
	}
}

func TestBuildReportsInventory(t *testing.T) {
	var calls []call
	b := &Builder{WorkDir: t.TempDir(), Run: fakeStream(map[string]string{
		"package.json":      `{"name":"web","scripts":{"start":"node server.js"}}`,
		"package-lock.json": `{"lockfileVersion":3,"packages":{"":{},"node_modules/lodash":{"version":"4.17.20"}}}`,
	}, &calls)}
	var log bytes.Buffer
	res, err := b.Build(context.Background(), good(), &log)
	if err != nil {
		t.Fatal(err)
	}
	inv := res.Inventory
	if inv == nil || len(inv.App) != 1 || inv.App[0] != [3]string{"npm", "lodash", "4.17.20"} || inv.Lockfiles[0] != "package-lock.json" {
		t.Fatalf("inventory = %+v", inv)
	}
	// The image is opened without running it, and the container is removed.
	var created, removed bool
	for _, c := range calls {
		j := strings.Join(c.args, " ")
		if c.name == "docker" && strings.HasPrefix(j, "create --name rootadmin-inventory-") && strings.Contains(j, "--network none") {
			created = true
		}
		if c.name == "docker" && strings.HasPrefix(j, "rm --force rootadmin-inventory-") {
			removed = true
		}
		if c.name == "docker" && (c.args[0] == "run" || c.args[0] == "start") {
			t.Errorf("image must never run: %v", c.args)
		}
	}
	if !created || !removed {
		t.Errorf("created=%v removed=%v", created, removed)
	}
	if !strings.Contains(log.String(), "Listed 1 app packages from 1 lockfiles") {
		t.Errorf("log = %s", log.String())
	}
}

// The catalogue's starter templates (repo folder templates/) must build with
// automatic detection, as the panel deploys them without a Dockerfile.
func TestCatalogueTemplatesAreDetected(t *testing.T) {
	want := map[string]string{
		"static":        "static",
		"node":          "node",
		"node-postgres": "node",
		"nextjs":        "nextjs",
		"vite-react":    "static-build",
		"php":           "php",
	}
	root := filepath.Join("..", "..", "..", "templates")
	entries, err := os.ReadDir(root)
	if err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		seen++
		framework, ok := want[e.Name()]
		if !ok {
			t.Errorf("template %s: add it to this test", e.Name())
			continue
		}
		p, err := Detect(filepath.Join(root, e.Name()))
		if err != nil {
			t.Errorf("template %s: %v", e.Name(), err)
			continue
		}
		if p.Framework != framework {
			t.Errorf("template %s detected as %s, want %s", e.Name(), p.Framework, framework)
		}
	}
	if seen != len(want) {
		t.Errorf("found %d templates, want %d", seen, len(want))
	}
}
