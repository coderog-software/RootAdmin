package cpanel

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/container"
)

const importID = "0b7f8a1e-2c3d-4e5f-8a9b-0c1d2e3f4a5b"

func backupFile(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	add := func(name string, typ byte, body string, mode int64) {
		h := &tar.Header{Name: name, Typeflag: typ, Mode: mode, Size: int64(len(body)), Uid: 1001}
		if typ == tar.TypeSymlink {
			h.Linkname, h.Size = "/etc/passwd", 0
			body = ""
		}
		if typ == tar.TypeDir {
			h.Size, body = 0, ""
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	top := "backup-12.18.2026_10-00-00_acme/"
	add(top, tar.TypeDir, "", 0o755)
	add(top+"homedir/public_html/", tar.TypeDir, "", 0o750)
	add(top+"homedir/public_html/index.php", tar.TypeReg, "<?php echo 1;", 0o4755)
	add(top+"homedir/public_html/wp-config.php", tar.TypeReg,
		"<?php\ndefine( 'DB_NAME', 'acme_wp' );\ndefine('DB_USER', \"acme_u\"); // old\n  define( 'DB_PASSWORD', 'p\\'w' );\ndefine( 'DB_HOST', 'localhost' );\n$table_prefix = 'wp_';\n", 0o644)
	add(top+"homedir/public_html/wp-content/uploads/a.jpg", tar.TypeReg, "JPEG", 0o644)
	add(top+"homedir/public_html/evil", tar.TypeSymlink, "", 0o777)
	add(top+"homedir/public_html_old/secret.txt", tar.TypeReg, "nope", 0o644)
	add(top+"homedir/.ssh/id_rsa", tar.TypeReg, "KEY", 0o600)
	add(top+"mysql/acme_wp.sql", tar.TypeReg,
		"CREATE DATABASE `acme_wp`;\nUSE `acme_wp`;\nCREATE TABLE t (a int);\n/*!50013 DEFINER=`acme_u`@`localhost` SQL SECURITY DEFINER */\nINSERT INTO t VALUES (1);\n", 0o600)
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

type fake struct {
	archive []byte
	files   map[string]*tar.Header
	bodies  map[string]string
	dump    string
	calls   []string
}

func (f *fake) manager(t *testing.T) *Manager {
	exec := func(ctx context.Context, name string, args ...string) (string, int, error) {
		f.calls = append(f.calls, strings.Join(args, " "))
		switch {
		case args[0] == "volume" && args[1] == "inspect":
			return "", 1, nil
		case args[0] == "image" && args[1] == "inspect":
			return time.Now().Format(time.RFC3339Nano), 0, nil
		}
		return "", 0, nil
	}
	return &Manager{
		Dir:        t.TempDir(),
		Exec:       exec,
		Containers: &container.Manager{Exec: exec},
		Download: func(ctx context.Context, path string, w io.Writer) error {
			if path != "/agent/v1/imports/"+importID+"/archive" {
				t.Fatalf("download path %s", path)
			}
			_, err := w.Write(f.archive)
			return err
		},
		Pipe: func(ctx context.Context, stdin io.Reader, stdout io.Writer, name string, args ...string) (string, error) {
			joined := strings.Join(args, " ")
			f.calls = append(f.calls, joined)
			if strings.HasPrefix(joined, "run ") {
				tr := tar.NewReader(stdin)
				for {
					h, err := tr.Next()
					if err == io.EOF {
						return "", nil
					}
					if err != nil {
						return "", err
					}
					body, _ := io.ReadAll(tr)
					f.files[h.Name] = h
					f.bodies[h.Name] = string(body)
				}
			}
			raw, _ := io.ReadAll(stdin)
			f.dump = string(raw)
			return "", nil
		},
	}
}

func args(f *fake) Args {
	sum := sha256.Sum256(f.archive)
	return Args{
		ImportID:  importID,
		SHA256:    hex.EncodeToString(sum[:]),
		Size:      int64(len(f.archive)),
		DocRoot:   "public_html",
		Volume:    "ra-vol-acme-data",
		Database:  &DB{Dump: "acme_wp.sql", Addon: "ra-addon-acme-db", Kind: "mariadb"},
		WordPress: true,
	}
}

func TestSiteCopiesOnlyTheDocumentRootAndLoadsTheDump(t *testing.T) {
	f := &fake{archive: backupFile(t), files: map[string]*tar.Header{}, bodies: map[string]string{}}
	out, err := f.manager(t).Site(context.Background(), args(f), io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if out["files"] != 3 || out["skipped"] != 1 || out["wordpress"] != true || out["database"] != true {
		t.Fatalf("result %v", out)
	}
	for _, name := range []string{"index.php", "wp-config.php", "wp-content/uploads/a.jpg"} {
		h := f.files[name]
		if h == nil {
			t.Fatalf("%s was not copied; got %v", name, f.files)
		}
		if h.Uid != WWWData || h.Gid != WWWData {
			t.Fatalf("%s owner %d:%d", name, h.Uid, h.Gid)
		}
	}
	if f.files["index.php"].Mode != 0o755 {
		t.Fatalf("set-id bit kept: %o", f.files["index.php"].Mode)
	}
	for name := range f.files {
		if strings.Contains(name, "secret") || strings.Contains(name, "ssh") || strings.Contains(name, "evil") {
			t.Fatalf("copied %s", name)
		}
	}
	cfg := f.bodies["wp-config.php"]
	for _, want := range []string{"getenv('WORDPRESS_DB_NAME')", "getenv('WORDPRESS_DB_USER')", "getenv('WORDPRESS_DB_PASSWORD')", "getenv('WORDPRESS_DB_HOST')", "$table_prefix = 'wp_';"} {
		if !strings.Contains(cfg, want) {
			t.Fatalf("wp-config.php lacks %s:\n%s", want, cfg)
		}
	}
	if strings.Contains(cfg, "acme_u") || strings.Contains(cfg, "localhost") {
		t.Fatalf("old settings left:\n%s", cfg)
	}
	if !strings.Contains(f.dump, "-- USE `acme_wp`;") || !strings.Contains(f.dump, "-- CREATE DATABASE") {
		t.Fatalf("dump switches databases: %q", f.dump)
	}
	if strings.Contains(f.dump, "DEFINER=") || !strings.Contains(f.dump, "INSERT INTO t VALUES (1);") {
		t.Fatalf("dump %q", f.dump)
	}
	joined := strings.Join(f.calls, "\n")
	if !strings.Contains(joined, "--network none") || !strings.Contains(joined, "exec -i -- ra-addon-acme-db sh -c") {
		t.Fatalf("calls %s", joined)
	}
}

func TestSiteRefusesAChangedArchiveAndBadArgs(t *testing.T) {
	f := &fake{archive: backupFile(t), files: map[string]*tar.Header{}, bodies: map[string]string{}}
	a := args(f)
	a.SHA256 = strings.Repeat("0", 64)
	if _, err := f.manager(t).Site(context.Background(), a, io.Discard); err == nil || !strings.Contains(err.Error(), "does not match") {
		t.Fatalf("got %v", err)
	}
	for _, bad := range []func(*Args){
		func(a *Args) { a.DocRoot = "../etc" },
		func(a *Args) { a.DocRoot = "public_html/../../x" },
		func(a *Args) { a.DocRoot = "/home/acme" },
		func(a *Args) { a.Volume = "/var/lib" },
		func(a *Args) { a.Database.Dump = "../x.sql" },
		func(a *Args) { a.Database.Kind = "postgres" },
		func(a *Args) { a.ImportID = "x" },
	} {
		b := args(f)
		db := *b.Database
		b.Database = &db
		bad(&b)
		if b.Validate() == nil {
			t.Fatalf("accepted %+v", b)
		}
	}
}

func TestSiteNeverOverwritesAVolume(t *testing.T) {
	f := &fake{archive: backupFile(t), files: map[string]*tar.Header{}, bodies: map[string]string{}}
	m := f.manager(t)
	m.Exec = func(ctx context.Context, name string, args ...string) (string, int, error) {
		return "[{}]", 0, nil
	}
	if _, err := m.Site(context.Background(), args(f), io.Discard); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("got %v", err)
	}
}
