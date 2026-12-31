package native

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func exists(p string) bool { _, err := os.Lstat(p); return err == nil }

// Caddy follows links, so a published copy may only link to itself.
func TestPublishedLinksStayInside(t *testing.T) {
	secret := filepath.Join(t.TempDir(), "site.key")
	if err := os.WriteFile(secret, []byte("KEY"), 0o600); err != nil {
		t.Fatal(err)
	}
	f := &fake{t: t, repo: map[string]string{
		"index.html": "hi", "img/a.png": "a",
		"ok.png": "link:img/a.png", "okdir": "link:img",
		"key.txt": "link:" + secret, "dir": "link:" + filepath.Dir(secret),
		"up.txt": "link:../../../state/static.json", "hop.txt": "link:key.txt",
		"later.txt": "link:/nonexistent/later",
	}}
	m := manager(t, f)
	if _, err := m.Build(context.Background(), args("rootadmin/site:3"), io.Discard); err != nil {
		t.Fatal(err)
	}
	rec, _ := m.Lookup("rootadmin/site:3")
	for _, p := range []string{"index.html", "ok.png", "okdir"} {
		if !exists(filepath.Join(rec.Root, p)) {
			t.Errorf("%s should be published", p)
		}
	}
	for _, p := range []string{"key.txt", "dir", "up.txt", "hop.txt", "later.txt"} {
		if exists(filepath.Join(rec.Root, p)) {
			t.Errorf("%s leaves the site and must not be published", p)
		}
	}

	// A copy an older agent published is cleaned when the agent starts.
	old := filepath.Join(rec.Root, "old.txt")
	if err := os.Symlink(secret, old); err != nil {
		t.Fatal(err)
	}
	if err := m.CleanPublished(); err != nil {
		t.Fatal(err)
	}
	if exists(old) || !exists(filepath.Join(rec.Root, "ok.png")) || !exists(secret) {
		t.Error("CleanPublished must drop outside links, and only those")
	}
}

func TestLaravelRefusesLinkedCache(t *testing.T) {
	outside := t.TempDir()
	f := &fake{t: t, repo: map[string]string{
		"artisan": "", "composer.json": "{}", "public/index.php": "<?php", "bootstrap": "link:" + outside,
	}}
	m := manager(t, f)
	m.SbinDir = t.TempDir()
	_ = os.WriteFile(filepath.Join(m.SbinDir, "php-fpm8.3"), nil, 0o755)
	if _, err := m.Build(context.Background(), args("rootadmin/shop:4"), io.Discard); err == nil {
		t.Fatal("a bootstrap folder outside the release must be refused")
	}
}

func TestDetectDoesNotFollowLinksOut(t *testing.T) {
	out := filepath.Join(t.TempDir(), "package.json")
	_ = os.WriteFile(out, []byte(`{"scripts":{"start":"x"}}`), 0o644)
	dir := t.TempDir()
	_ = os.Symlink(out, filepath.Join(dir, "package.json"))
	if p, err := Detect(dir); err == nil {
		t.Fatalf("read a file outside the repo: %+v", p)
	}
}
