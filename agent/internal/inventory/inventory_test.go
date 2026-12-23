package inventory

import (
	"archive/tar"
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func has(t *testing.T, list []Package, eco, name, version string) {
	t.Helper()
	for _, p := range list {
		if p.Ecosystem == eco && p.Name == name && p.Version == version {
			return
		}
	}
	t.Errorf("missing %s %s %s in %+v", eco, name, version, list)
}

func TestParsers(t *testing.T) {
	has(t, npmLock([]byte(`{"lockfileVersion":3,"packages":{"":{"name":"app"},
		"node_modules/@babel/core":{"version":"7.24.0"},
		"node_modules/a/node_modules/lodash":{"version":"4.17.20"},
		"packages/local":{"version":"1.0.0","link":true}}}`)), "npm", "@babel/core", "7.24.0")
	has(t, npmLock([]byte(`{"lockfileVersion":1,"dependencies":{"express":{"version":"4.17.1",
		"dependencies":{"qs":{"version":"6.7.0"}}}}}`)), "npm", "qs", "6.7.0")

	yarn := yarnLock([]byte("# yarn lockfile v1\n\n\"@scope/pkg@^1.0.0\", \"@scope/pkg@^1.1.0\":\n  version \"1.2.3\"\n  resolved \"x\"\n\nlodash@^4.17.0:\n  version \"4.17.21\"\n"))
	has(t, yarn, "npm", "@scope/pkg", "1.2.3")
	has(t, yarn, "npm", "lodash", "4.17.21")
	has(t, yarnLock([]byte("\"react@npm:^18.2.0\":\n  version: 18.2.0\n  resolution: \"react@npm:18.2.0\"\n")), "npm", "react", "18.2.0")

	pnpm := pnpmLock([]byte("lockfileVersion: '9.0'\n\nimporters:\n  .:\n    dependencies: {}\n\npackages:\n\n  '@types/node@20.1.0':\n    resolution: {integrity: x}\n\n  react-dom@18.2.0(react@18.2.0):\n    resolution: {}\n"))
	has(t, pnpm, "npm", "@types/node", "20.1.0")
	has(t, pnpm, "npm", "react-dom", "18.2.0")
	has(t, pnpmLock([]byte("lockfileVersion: 5.4\npackages:\n  /left-pad/1.3.0:\n    resolution: {}\n")), "npm", "left-pad", "1.3.0")

	has(t, composerLock([]byte(`{"packages":[{"name":"laravel/framework","version":"v11.0.1"}],"packages-dev":[{"name":"x/y","version":"dev-main"}]}`)), "Packagist", "laravel/framework", "11.0.1")

	req := requirementsTxt([]byte("# deps\nDjango==4.2.1 ; python_version>'3'\nrequests[socks]==2.31.0\nflask>=2\n-r other.txt\nZope.Interface==6.0\n"))
	has(t, req, "PyPI", "django", "4.2.1")
	has(t, req, "PyPI", "requests", "2.31.0")
	has(t, req, "PyPI", "zope-interface", "6.0")
	if len(req) != 3 {
		t.Errorf("unpinned lines must be skipped: %+v", req)
	}
	has(t, pipfileLock([]byte(`{"default":{"jinja2":{"version":"==3.1.2"}},"develop":{}}`)), "PyPI", "jinja2", "3.1.2")
	has(t, tomlPackages("PyPI", false)([]byte("[[package]]\nname = \"Werkzeug\"\nversion = \"3.0.1\"\n\n[package.dependencies]\nname = \"x\"\n")), "PyPI", "werkzeug", "3.0.1")

	cargo := tomlPackages("crates.io", true)([]byte("[[package]]\nname = \"app\"\nversion = \"0.1.0\"\n\n[[package]]\nname = \"serde\"\nversion = \"1.0.190\"\nsource = \"registry+https://github.com/rust-lang/crates.io-index\"\n"))
	if len(cargo) != 1 {
		t.Errorf("workspace crates must be skipped: %+v", cargo)
	}
	has(t, cargo, "crates.io", "serde", "1.0.190")

	gomod := goMod([]byte("module example.com/app\n\ngo 1.22\n\nrequire github.com/a/b v1.2.3\n\nrequire (\n\tgolang.org/x/net v0.17.0 // indirect\n)\n"))
	has(t, gomod, "Go", "github.com/a/b", "v1.2.3")
	has(t, gomod, "Go", "golang.org/x/net", "v0.17.0")

	gems := gemfileLock([]byte("GEM\n  remote: https://rubygems.org/\n  specs:\n    nokogiri (1.15.4-x86_64-linux)\n      racc (~> 1.4)\n    rails (7.1.0)\n\nPLATFORMS\n  ruby\n"))
	has(t, gems, "RubyGems", "nokogiri", "1.15.4")
	has(t, gems, "RubyGems", "rails", "7.1.0")
	if len(gems) != 2 {
		t.Errorf("nested requirements must be skipped: %+v", gems)
	}
}

func TestFromDirSkipsVendoredAndLinks(t *testing.T) {
	dir := t.TempDir()
	write := func(rel, body string) {
		p := filepath.Join(dir, rel)
		_ = os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("api/requirements.txt", "flask==3.0.0\n")
	write("web/package-lock.json", `{"packages":{"node_modules/vue":{"version":"3.4.0"}}}`)
	write("node_modules/x/package-lock.json", `{"packages":{"node_modules/evil":{"version":"1.0.0"}}}`)
	outside := filepath.Join(t.TempDir(), "requirements.txt")
	_ = os.WriteFile(outside, []byte("secret==1.0\n"), 0o644)
	_ = os.Symlink(outside, filepath.Join(dir, "requirements.txt"))

	pkgs, files := FromDir(dir)
	if strings.Join(files, ",") != "api/requirements.txt,web/package-lock.json" {
		t.Errorf("files = %v", files)
	}
	if len(pkgs) != 2 {
		t.Errorf("pkgs = %+v", pkgs)
	}
	has(t, pkgs, "PyPI", "flask", "3.0.0")
}

func TestEcosystemFor(t *testing.T) {
	for _, c := range [][3]string{
		{"debian", "12", "Debian:12"},
		{"ubuntu", "22.04", "Ubuntu:22.04:LTS"},
		{"ubuntu", "23.10", "Ubuntu:23.10"},
		{"alpine", "3.20.3", "Alpine:v3.20"},
		{"fedora", "40", ""},
	} {
		if got := ecosystemFor(c[0], c[1]); got != c[2] {
			t.Errorf("%s %s = %q, want %q", c[0], c[1], got, c[2])
		}
	}
}

func tarOf(files map[string]string) []byte {
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for name, body := range files {
		_ = tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body)), Typeflag: tar.TypeReg})
		_, _ = tw.Write([]byte(body))
	}
	_ = tw.Close()
	return buf.Bytes()
}

func TestFromImage(t *testing.T) {
	fs := map[string]map[string]string{
		"/etc/os-release": {"os-release": "ID=debian\nVERSION_ID=\"12\"\n"},
		"/var/lib/dpkg/status": {"status": "Package: libssl3\nStatus: install ok installed\nSource: openssl\nVersion: 3.0.11-1~deb12u2\n\n" +
			"Package: removed\nStatus: deinstall ok config-files\nVersion: 1.0\n\n" +
			"Package: libc6\nStatus: install ok installed\nSource: glibc (2.36-9+deb12u4)\nVersion: 2.36-9+deb12u4b1\n"},
	}
	var calls [][]string
	docker := func(_ context.Context, w io.Writer, args ...string) error {
		calls = append(calls, args)
		if args[0] == "cp" {
			path := strings.SplitN(args[1], ":", 2)[1]
			files, ok := fs[path]
			if !ok {
				return io.EOF
			}
			_, _ = w.Write(tarOf(files))
		}
		return nil
	}
	img, err := FromImage(context.Background(), docker, "rootadmin/web:1")
	if err != nil {
		t.Fatal(err)
	}
	if img.OS != "debian 12" || len(img.Packages) != 2 {
		t.Fatalf("img = %+v", img)
	}
	has(t, img.Packages, "Debian:12", "openssl", "3.0.11-1~deb12u2")
	has(t, img.Packages, "Debian:12", "glibc", "2.36-9+deb12u4")
	if calls[0][0] != "create" || calls[len(calls)-1][0] != "rm" {
		t.Errorf("calls = %v", calls)
	}

	alpine := map[string]map[string]string{
		"/etc/os-release":       {"os-release": "ID=alpine\nVERSION_ID=3.20.3\n"},
		"/lib/apk/db/installed": {"installed": "P:libcrypto3\nV:3.3.2-r0\no:openssl\n\nP:musl\nV:1.2.5-r0\n"},
	}
	fs = alpine
	img, _ = FromImage(context.Background(), docker, "rootadmin/web:1")
	has(t, img.Packages, "Alpine:v3.20", "openssl", "3.3.2-r0")
	has(t, img.Packages, "Alpine:v3.20", "musl", "1.2.5-r0")

	fs = map[string]map[string]string{}
	img, _ = FromImage(context.Background(), docker, "rootadmin/web:1")
	if img.Note == "" || len(img.Packages) != 0 {
		t.Errorf("scratch image: %+v", img)
	}
}
