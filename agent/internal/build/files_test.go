package build

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// hostileRepo builds a repository whose links point at victim.
func hostileRepo(t *testing.T, files map[string]string) error {
	t.Helper()
	b := &Builder{WorkDir: t.TempDir()}
	b.Run = func(_ context.Context, _ string, _ []string, w io.Writer, name string, args ...string) error {
		if name == "git" && args[0] == "clone" {
			dir := args[len(args)-1]
			_ = os.MkdirAll(dir, 0o755)
			for p, body := range files {
				full := filepath.Join(dir, p)
				if target, ok := strings.CutPrefix(body, "link:"); ok {
					if err := os.Symlink(target, full); err != nil {
						return err
					}
				} else if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
					return err
				}
			}
		}
		if name == "git" && args[0] == "rev-parse" {
			_, _ = io.WriteString(w, strings.Repeat("a", 40))
		}
		return nil
	}
	_, err := b.Build(context.Background(), Args{BuildID: "11111111-2222-3333-4444-555555555555",
		RepoURL: "https://example.com/a/b.git", Branch: "main", Image: "rootadmin/web:1"}, io.Discard)
	return err
}

func TestBuildNeverWritesThroughLinks(t *testing.T) {
	victim := filepath.Join(t.TempDir(), "passwd")
	if err := os.WriteFile(victim, []byte("root"), 0o644); err != nil {
		t.Fatal(err)
	}
	missing := filepath.Join(t.TempDir(), "nologin")
	if err := hostileRepo(t, map[string]string{"index.html": "x",
		".rootadmin.Dockerfile": "link:" + victim, ".dockerignore": "link:" + missing}); err != nil {
		t.Fatal(err)
	}
	if raw, _ := os.ReadFile(victim); string(raw) != "root" {
		t.Errorf("the build overwrote a file outside the repo: %q", raw)
	}
	if _, err := os.Stat(missing); err == nil {
		t.Error("the build created a file outside the repo")
	}
}

func TestBuildRefusesOutsideDockerfile(t *testing.T) {
	secret := filepath.Join(t.TempDir(), "shadow")
	_ = os.WriteFile(secret, []byte("root:hash"), 0o600)
	if err := hostileRepo(t, map[string]string{"Dockerfile": "link:" + secret}); err == nil {
		t.Fatal("a Dockerfile outside the repo must be refused")
	}
}
