// Package cpanel imports one site from a cPanel full backup (M18): its
// document root goes into a named volume and its MySQL dump into a MariaDB
// or MySQL add-on. The archive comes from the panel, which keeps it only
// until the import is done.
package cpanel

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/addon"
	"github.com/coderog-software/rootadmin/agent/internal/backup"
	"github.com/coderog-software/rootadmin/agent/internal/container"
)

// MaxArchive is the largest backup the agent downloads (64 GiB).
const MaxArchive = 64 << 30

// WWWData is the user Apache runs PHP as in the php-apache runtime.
const WWWData = 33

var (
	idRe     = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	shaRe    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	volumeRe = regexp.MustCompile(`^ra-vol-[a-z0-9][a-z0-9-]{0,62}$`)
	dumpRe   = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,160}\.sql$`)
	// A path under the account's home directory, e.g. public_html/blog.
	docRootRe = regexp.MustCompile(`^[A-Za-z0-9._@+ -]+(/[A-Za-z0-9._@+ -]+)*$`)
	definerRe = regexp.MustCompile("DEFINER=`[^`]*`@`[^`]*`")
)

// DB is the dump to load and the add-on to load it into.
type DB struct {
	Dump  string `json:"dump"`
	Addon string `json:"addon"`
	Kind  string `json:"kind"`
}

// Args is what the panel sends for cpanel.site.
type Args struct {
	ImportID string `json:"importId"`
	SHA256   string `json:"sha256"`
	Size     int64  `json:"size"`
	// DocRoot is relative to the account's home directory.
	DocRoot string `json:"docRoot"`
	Volume  string `json:"volume"`
	// Database is optional: a site without one only gets its files.
	Database *DB `json:"database,omitempty"`
	// WordPress rewrites wp-config.php to read its database settings from
	// the WORDPRESS_DB_* variables the panel sets.
	WordPress bool `json:"wordpress"`
}

func (a *Args) Validate() error {
	if !idRe.MatchString(a.ImportID) {
		return errors.New("invalid import id")
	}
	if !shaRe.MatchString(a.SHA256) || a.Size <= 0 || a.Size > MaxArchive {
		return errors.New("invalid archive checksum or size")
	}
	if !docRootRe.MatchString(a.DocRoot) || strings.Contains("/"+a.DocRoot+"/", "/../") || strings.Contains("/"+a.DocRoot+"/", "/./") {
		return fmt.Errorf("invalid document root %q", a.DocRoot)
	}
	if !volumeRe.MatchString(a.Volume) {
		return fmt.Errorf("invalid volume name %q", a.Volume)
	}
	if d := a.Database; d != nil {
		if !dumpRe.MatchString(d.Dump) || strings.HasPrefix(d.Dump, ".") {
			return fmt.Errorf("invalid dump name %q", d.Dump)
		}
		if !addon.ValidName(d.Addon) {
			return fmt.Errorf("invalid add-on name %q", d.Addon)
		}
		if d.Kind != "mariadb" && d.Kind != "mysql" {
			return errors.New("MySQL dumps load into MariaDB or MySQL add-ons only")
		}
	}
	return nil
}

// Manager runs cPanel imports.
type Manager struct {
	// Download fetches a panel path (the archive) into w.
	Download   func(ctx context.Context, path string, w io.Writer) error
	Pipe       backup.Pipe
	Exec       container.Exec
	Containers *container.Manager
	// Dir holds the downloaded archive while a job runs. Mode 0700.
	Dir string
}

// Site imports one site and removes the downloaded archive afterwards.
func (m *Manager) Site(ctx context.Context, a Args, log io.Writer) (map[string]any, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	if m.Download == nil {
		return nil, errors.New("this agent cannot download from the panel")
	}
	if out, code, _ := m.Exec(ctx, "docker", "volume", "inspect", "--", a.Volume); code == 0 && strings.TrimSpace(out) != "" {
		return nil, fmt.Errorf("volume %s already exists; it is not overwritten", a.Volume)
	}
	if err := os.MkdirAll(m.Dir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.CreateTemp(m.Dir, "cpanel-*.tar.gz")
	if err != nil {
		return nil, err
	}
	defer os.Remove(f.Name())
	defer f.Close()

	fmt.Fprintf(log, "==> Downloading the backup (%d MB)\n", a.Size>>20)
	h := sha256.New()
	cw := &countWriter{w: io.MultiWriter(f, h), max: a.Size}
	if err := m.Download(ctx, "/agent/v1/imports/"+a.ImportID+"/archive", cw); err != nil {
		return nil, fmt.Errorf("downloading the backup: %w", err)
	}
	if cw.n != a.Size || hex.EncodeToString(h.Sum(nil)) != a.SHA256 {
		return nil, errors.New("the downloaded backup does not match the uploaded one")
	}

	image, err := m.Containers.EnsureAppImage(ctx, "php-apache", log)
	if err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "==> Copying %s into %s\n", a.DocRoot, a.Volume)
	files, skipped, rewrote, err := m.copyFiles(ctx, f.Name(), a, image)
	if err != nil {
		_, _, _ = m.Exec(ctx, "docker", "volume", "rm", "--", a.Volume)
		return nil, err
	}
	fmt.Fprintf(log, "==> Copied %d files (%d links or special files left out)\n", files, skipped)
	if rewrote {
		fmt.Fprintf(log, "==> wp-config.php now reads its database settings from the environment\n")
	}

	loaded := false
	if a.Database != nil {
		fmt.Fprintf(log, "==> Loading %s into %s\n", a.Database.Dump, a.Database.Addon)
		if err := m.loadDump(ctx, f.Name(), a.Database); err != nil {
			return nil, err
		}
		loaded = true
	}
	fmt.Fprintf(log, "==> Done\n")
	return map[string]any{"files": files, "skipped": skipped, "wordpress": rewrote, "database": loaded}, nil
}

type countWriter struct {
	w      io.Writer
	n, max int64
}

func (c *countWriter) Write(p []byte) (int, error) {
	if c.n+int64(len(p)) > c.max {
		return 0, errors.New("the download is larger than the uploaded backup")
	}
	c.n += int64(len(p))
	return c.w.Write(p)
}

// walk calls fn for every entry of the archive with its path relative to the
// archive's top folder ("homedir/public_html/index.php").
func walk(file string, fn func(rel string, h *tar.Header, r io.Reader) error) error {
	f, err := os.Open(file)
	if err != nil {
		return err
	}
	defer f.Close()
	gz, err := gzip.NewReader(bufio.NewReaderSize(f, 1<<20))
	if err != nil {
		return fmt.Errorf("not a gzip file: %w", err)
	}
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return fmt.Errorf("reading the backup: %w", err)
		}
		name := strings.TrimPrefix(path.Clean("/"+h.Name), "/")
		// cPanel puts everything under one folder (backup-..._user or cpmove-user).
		_, rel, ok := strings.Cut(name, "/")
		if !ok {
			continue
		}
		if err := fn(rel, h, tr); err != nil {
			return err
		}
	}
}

// copyFiles streams the document root into the volume through tar running
// in the runtime image. Only regular files and folders are copied, owned
// by www-data, without set-id bits.
func (m *Manager) copyFiles(ctx context.Context, archive string, a Args, image string) (files, skipped int, rewrote bool, err error) {
	prefix := "homedir/" + a.DocRoot + "/"
	pr, pw := io.Pipe()
	done := make(chan error, 1)
	go func() {
		stderr, err := m.Pipe(ctx, pr, io.Discard, "docker", "run", "--rm", "-i", "--network", "none",
			"--entrypoint", "tar", "--mount", "type=volume,source="+a.Volume+",target=/dst",
			"--", image, "-x", "-C", "/dst")
		if err != nil && stderr != "" {
			err = fmt.Errorf("%w: %s", err, clip(stderr))
		}
		pr.CloseWithError(err)
		done <- err
	}()
	tw := tar.NewWriter(pw)
	// The volume is new (Site refuses an existing one), so its top folder can
	// belong to the web server too, as public_html belonged to the cPanel user.
	werr := tw.WriteHeader(&tar.Header{Name: "./", Typeflag: tar.TypeDir, Mode: 0o755, ModTime: time.Now(), Uid: WWWData, Gid: WWWData, Format: tar.FormatPAX})
	if werr == nil {
		werr = walk(archive, func(rel string, h *tar.Header, r io.Reader) error {
			if !strings.HasPrefix(rel+"/", prefix) {
				return nil
			}
			inner := strings.TrimPrefix(strings.TrimPrefix(rel, strings.TrimSuffix(prefix, "/")), "/")
			if inner == "" || strings.HasPrefix(inner, "../") {
				return nil
			}
			out := &tar.Header{Name: inner, ModTime: h.ModTime, Uid: WWWData, Gid: WWWData, Format: tar.FormatPAX}
			switch h.Typeflag {
			case tar.TypeDir:
				out.Typeflag, out.Mode = tar.TypeDir, 0o755
				return tw.WriteHeader(out)
			case tar.TypeReg:
				out.Typeflag, out.Mode = tar.TypeReg, 0o644|(h.Mode&0o111)
				body := r
				size := h.Size
				if a.WordPress && inner == "wp-config.php" && h.Size < 1<<20 {
					raw, err := io.ReadAll(r)
					if err != nil {
						return err
					}
					fixed := RewriteWPConfig(raw)
					rewrote = !bytes.Equal(fixed, raw)
					body, size = bytes.NewReader(fixed), int64(len(fixed))
				}
				out.Size = size
				if err := tw.WriteHeader(out); err != nil {
					return err
				}
				if _, err := io.CopyN(tw, body, size); err != nil {
					return err
				}
				files++
				return nil
			default:
				skipped++ // links, devices and the like stay behind
				return nil
			}
		})
	}
	if werr == nil {
		werr = tw.Close()
	}
	pw.CloseWithError(werr)
	perr := <-done
	if werr != nil {
		return 0, 0, false, werr
	}
	if perr != nil {
		return 0, 0, false, fmt.Errorf("writing the files: %w", perr)
	}
	if files == 0 {
		return 0, 0, false, fmt.Errorf("the backup has no files under %s", a.DocRoot)
	}
	return files, skipped, rewrote, nil
}

var wpDefine = regexp.MustCompile(`(?m)^(\s*)define\(\s*['"](DB_NAME|DB_USER|DB_PASSWORD|DB_HOST)['"]\s*,.*\);[^\n]*$`)

// RewriteWPConfig points WordPress's database settings at the environment,
// where the panel puts the add-on's connection details.
func RewriteWPConfig(src []byte) []byte {
	return wpDefine.ReplaceAllFunc(src, func(line []byte) []byte {
		m := wpDefine.FindSubmatch(line)
		return []byte(fmt.Sprintf("%sdefine( '%s', getenv('WORDPRESS_%s') );", m[1], m[2], m[2]))
	})
}

// loadDump pipes mysql/<dump> into the add-on. DEFINER clauses name cPanel
// users that do not exist here, so they are dropped.
func (m *Manager) loadDump(ctx context.Context, archive string, d *DB) error {
	found := false
	err := walk(archive, func(rel string, h *tar.Header, r io.Reader) error {
		if found || rel != "mysql/"+d.Dump || h.Typeflag != tar.TypeReg {
			return nil
		}
		found = true
		pr, pw := io.Pipe()
		go func() { pw.CloseWithError(stripDefiners(r, pw)) }()
		stderr, err := m.Pipe(ctx, pr, io.Discard, "docker", "exec", "-i", "--", d.Addon, "sh", "-c", backup.RestoreCommand(d.Kind))
		pr.Close()
		if err != nil {
			if stderr != "" {
				err = fmt.Errorf("%w: %s", err, clip(stderr))
			}
			return fmt.Errorf("loading the database: %w", err)
		}
		return nil
	})
	if err != nil {
		return err
	}
	if !found {
		return fmt.Errorf("the backup has no mysql/%s", d.Dump)
	}
	return nil
}

func stripDefiners(r io.Reader, w io.Writer) error {
	br := bufio.NewReaderSize(r, 1<<20)
	bw := bufio.NewWriterSize(w, 1<<20)
	for {
		line, err := br.ReadSlice('\n')
		if err == bufio.ErrBufferFull {
			// A long INSERT: pass it through in pieces.
			if _, werr := bw.Write(line); werr != nil {
				return werr
			}
			continue
		}
		if bytes.Contains(line, []byte("DEFINER=")) {
			line = definerRe.ReplaceAll(line, nil)
		}
		// The add-on has its own database: a dump that switches or creates
		// databases would write somewhere else.
		if bytes.HasPrefix(line, []byte("USE `")) || bytes.HasPrefix(line, []byte("CREATE DATABASE")) {
			line = append([]byte("-- "), line...)
		}
		if _, werr := bw.Write(line); werr != nil {
			return werr
		}
		if err == io.EOF {
			return bw.Flush()
		}
		if err != nil {
			return err
		}
	}
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 600 {
		return s[len(s)-600:]
	}
	return s
}
