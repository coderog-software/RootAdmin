package backup

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/addon"
	"github.com/coderog-software/rootadmin/agent/internal/container"
)

// Pipe runs a program with stdin and stdout streams and returns its stderr
// (last few KB). Replaceable in tests.
type Pipe func(ctx context.Context, stdin io.Reader, stdout io.Writer, name string, args ...string) (stderr string, err error)

// SystemPipe runs a real program with a minimal environment.
func SystemPipe(ctx context.Context, stdin io.Reader, stdout io.Writer, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	if home := os.Getenv("HOME"); home != "" {
		cmd.Env = append(cmd.Env, "HOME="+home)
	}
	cmd.Stdin = stdin
	cmd.Stdout = stdout
	var stderr tail
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stderr.String(), err
}

// tail keeps the last 4 KB written to it.
type tail struct{ b []byte }

func (t *tail) Write(p []byte) (int, error) {
	t.b = append(t.b, p...)
	if len(t.b) > 4096 {
		t.b = t.b[len(t.b)-4096:]
	}
	return len(p), nil
}
func (t *tail) String() string { return strings.TrimSpace(string(t.b)) }

// Fixed dump and restore commands per kind. They run inside the add-on
// container through "sh -c", which only expands the credentials that the
// container already has in its environment, so no secret reaches docker's
// arguments or the agent's process list.
var dumps = map[string]string{
	"postgres": `exec pg_dump --format=custom --no-owner -U "$POSTGRES_USER" "$POSTGRES_DB"`,
	"mysql":    `MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump --single-transaction --routines --triggers --events --no-tablespaces -uroot "$MYSQL_DATABASE"`,
	"mariadb":  `MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb-dump --single-transaction --routines --triggers --events -uroot "$MARIADB_DATABASE"`,
	// "--rdb -" would append the replication EOF marker, so go through a file.
	"redis":  rdbDump("redis-cli"),
	"valkey": rdbDump("valkey-cli"),
}

func rdbDump(cli string) string {
	return `set -e; f=$(mktemp); trap 'rm -f "$f"' EXIT; REDISCLI_AUTH="$ADDON_PASSWORD" ` + cli + ` --rdb "$f" >&2; cat "$f"`
}

var restores = map[string]string{
	"postgres": `exec pg_restore --clean --if-exists --no-owner --single-transaction --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"`,
	"mysql":    `MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"`,
	"mariadb":  `MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -uroot "$MARIADB_DATABASE"`,
}

// Supported lists the add-on kinds that can be backed up.
func Supported(kind string) bool { _, ok := dumps[kind]; return ok || kind == "s3" }

var (
	objectRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{0,80}(/[a-z0-9][a-z0-9_.-]{0,80}){0,5}\.rab$`)
	idRe     = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

// Target is where backups go: an S3 bucket, or this server's disk.
type Target struct {
	Kind string `json:"kind"` // s3 | local
	S3   *S3    `json:"s3,omitempty"`
	// Prefix is prepended to object keys on S3 (e.g. "rootadmin/").
	Prefix string `json:"prefix,omitempty"`
}

var prefixRe = regexp.MustCompile(`^([a-z0-9][a-z0-9_.-]{0,60}/){0,3}$`)

func (t *Target) validate() error {
	switch t.Kind {
	case "local":
		if t.S3 != nil {
			return errors.New("a local target has no S3 settings")
		}
	case "s3":
		if t.S3 == nil {
			return errors.New("S3 settings are missing")
		}
		if err := t.S3.Validate(); err != nil {
			return err
		}
	default:
		return fmt.Errorf("unknown target kind %q", t.Kind)
	}
	if !prefixRe.MatchString(t.Prefix) {
		return errors.New("invalid prefix (lowercase folders ending in /)")
	}
	return nil
}

// Args is what the panel sends for backup.create, backup.restore and backup.delete.
type Args struct {
	ID     string `json:"id"`
	Addon  string `json:"addon"`
	Kind   string `json:"kind"`
	Target Target `json:"target"`
	Object string `json:"object"`
	// Key is the target's 32-byte encryption key, base64.
	Key string `json:"key,omitempty"`
	// Source holds a storage add-on's own bucket and keys (kind s3). The
	// agent fills in the endpoint from the container's address.
	Source *S3 `json:"source,omitempty"`
}

func (a *Args) validate(needKey bool) ([]byte, error) {
	if !idRe.MatchString(a.ID) {
		return nil, errors.New("invalid backup id")
	}
	if !objectRe.MatchString(a.Object) || strings.Contains(a.Object, "..") {
		return nil, errors.New("invalid object name")
	}
	if err := a.Target.validate(); err != nil {
		return nil, err
	}
	if !needKey {
		return nil, nil
	}
	if !addon.ValidName(a.Addon) {
		return nil, fmt.Errorf("invalid add-on name %q", a.Addon)
	}
	if !Supported(a.Kind) {
		return nil, fmt.Errorf("backups of %s add-ons are not supported yet", a.Kind)
	}
	if (a.Kind == "s3") != (a.Source != nil) {
		return nil, errors.New("storage credentials are only for storage add-ons")
	}
	key, err := base64.StdEncoding.DecodeString(a.Key)
	if err != nil || len(key) != 32 {
		return nil, errors.New("invalid backup key")
	}
	return key, nil
}

// Manager creates, restores and deletes backups.
type Manager struct {
	// sourceURL replaces a storage add-on's address in tests.
	sourceURL string
	Pipe      Pipe
	Exec      container.Exec
	// Dir holds local backups (Dir/<object>) and temporary restore files. Mode 0700.
	Dir string
}

func (m *Manager) localPath(object string) (string, error) {
	root := filepath.Join(m.Dir, "store")
	p := filepath.Join(root, filepath.FromSlash(object))
	if !strings.HasPrefix(p, root+string(filepath.Separator)) {
		return "", errors.New("invalid object name")
	}
	return p, nil
}

func (a *Args) key() string { return a.Target.Prefix + a.Object }

// counter hashes and counts what passes through it.
type counter struct {
	w io.Writer
	h hash.Hash
	n int64
}

func (c *counter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.h.Write(p[:n])
	c.n += int64(n)
	return n, err
}

// Create dumps the add-on, compresses and encrypts the stream, and stores it.
func (m *Manager) Create(ctx context.Context, a Args, log io.Writer) (map[string]any, error) {
	key, err := a.validate(true)
	if err != nil {
		return nil, err
	}
	start := time.Now()
	fmt.Fprintf(log, "==> Backing up %s (%s) to %s\n", a.Addon, a.Kind, a.where())

	// dump -> gzip -> plain pipe -> encrypt -> counter -> sink pipe -> store
	plainR, plainW := io.Pipe()
	sinkR, sinkW := io.Pipe()
	var dumpBytes int64
	go func() {
		gz, _ := gzip.NewWriterLevel(plainW, gzip.DefaultCompression)
		cw := &counter{w: gz, h: sha256.New()}
		var stderr string
		var err error
		if a.Kind == "s3" {
			var src *S3
			if src, err = m.sourceS3(ctx, a); err == nil {
				var n int
				n, err = dumpBucket(ctx, src, cw, log)
				fmt.Fprintf(log, "==> Read %d objects from %s\n", n, src.Bucket)
			}
		} else {
			stderr, err = m.Pipe(ctx, nil, cw, "docker", "exec", "--", a.Addon, "sh", "-c", dumps[a.Kind])
		}
		dumpBytes = cw.n
		if err == nil {
			err = gz.Close()
		}
		if err == nil && cw.n == 0 {
			err = errors.New("the dump was empty")
		}
		if err != nil && stderr != "" {
			err = fmt.Errorf("%w: %s", err, clipText(stderr, 600))
		}
		plainW.CloseWithError(err)
	}()
	sum := &counter{w: sinkW, h: sha256.New()}
	go func() {
		sinkW.CloseWithError(Encrypt(sum, plainR, key))
	}()

	if err := m.store(ctx, a, sinkR); err != nil {
		plainR.CloseWithError(err)
		sinkR.CloseWithError(err)
		fmt.Fprintf(log, "==> Failed: %v\n", err)
		return nil, err
	}
	took := time.Since(start).Round(time.Second)
	fmt.Fprintf(log, "==> Stored %s (%d bytes encrypted, %d bytes of dump) in %s\n", a.key(), sum.n, dumpBytes, took)
	return map[string]any{
		"object": a.key(), "sizeBytes": sum.n, "dumpBytes": dumpBytes,
		"sha256": hex.EncodeToString(sum.h.Sum(nil)), "seconds": int(took.Seconds()),
	}, nil
}

func (a *Args) where() string {
	if a.Target.Kind == "local" {
		return "this server's disk"
	}
	return a.Target.S3.Bucket + " on " + a.Target.S3.Endpoint
}

func (m *Manager) store(ctx context.Context, a Args, r io.Reader) error {
	if a.Target.Kind == "s3" {
		return a.Target.S3.Put(ctx, a.key(), r)
	}
	p, err := m.localPath(a.Object)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	tmp := p + ".part"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(f, r)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, p)
}

func (m *Manager) open(ctx context.Context, a Args) (io.ReadCloser, error) {
	if a.Target.Kind == "s3" {
		return a.Target.S3.Get(ctx, a.key())
	}
	p, err := m.localPath(a.Object)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}

// Restore replaces the add-on's data with a backup. The backup is first
// downloaded, decrypted and checked in full, so a damaged or cut-off file
// never touches the database.
func (m *Manager) Restore(ctx context.Context, a Args, log io.Writer) (map[string]any, error) {
	key, err := a.validate(true)
	if err != nil {
		return nil, err
	}
	tmpDir := filepath.Join(m.Dir, "restore")
	if err := os.MkdirAll(tmpDir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.CreateTemp(tmpDir, "restore-*.gz")
	if err != nil {
		return nil, err
	}
	defer os.Remove(f.Name())
	defer f.Close()

	fmt.Fprintf(log, "==> Downloading and decrypting %s\n", a.key())
	src, err := m.open(ctx, a)
	if err != nil {
		return nil, err
	}
	plain, err := Decrypt(src, key)
	if err == nil {
		_, err = io.Copy(f, plain)
	}
	src.Close()
	if err != nil {
		return nil, err
	}
	// Check the whole compressed stream (gzip CRC) before restoring.
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	gz, err := gzip.NewReader(f)
	if err == nil {
		_, err = io.Copy(io.Discard, gz)
	}
	if err != nil {
		return nil, fmt.Errorf("backup check failed: %w", err)
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, err
	}
	if gz, err = gzip.NewReader(f); err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "==> Backup checked; restoring into %s\n", a.Addon)

	switch a.Kind {
	case "redis", "valkey":
		err = m.restoreRDB(ctx, a, gz, log)
	case "s3":
		var src *S3
		if src, err = m.sourceS3(ctx, a); err == nil {
			_, err = restoreBucket(ctx, src, gz, log)
		}
	default:
		var stderr string
		stderr, err = m.Pipe(ctx, gz, io.Discard, "docker", "exec", "-i", "--", a.Addon, "sh", "-c", restores[a.Kind])
		if err != nil && stderr != "" {
			err = fmt.Errorf("%w: %s", err, clipText(stderr, 600))
		}
	}
	if err != nil {
		fmt.Fprintf(log, "==> Restore failed: %v\n", err)
		return nil, err
	}
	fmt.Fprintf(log, "==> Restored %s from %s\n", a.Addon, a.key())
	return map[string]any{"restored": true, "object": a.key()}, nil
}

const rdbRestoreScript = `set -e
cat > /data/restore.rdb.tmp
rm -rf /data/appendonlydir /data/appendonly.aof
mv /data/restore.rdb.tmp /data/dump.rdb
SERVER --dir /data --dbfilename dump.rdb --appendonly no --save "" --port 6390 --bind 127.0.0.1 --daemonize yes
i=0
until CLI -p 6390 info persistence 2>/dev/null | grep -q "^loading:0"; do i=$((i+1)); [ $i -lt 3000 ] || exit 1; sleep 0.2; done
CLI -p 6390 config set appendonly yes >/dev/null
i=0
until CLI -p 6390 info persistence | tr -d '\r' | grep -q "^aof_rewrite_in_progress:0" && CLI -p 6390 info persistence | tr -d '\r' | grep -q "^aof_rewrite_scheduled:0" && CLI -p 6390 info persistence | tr -d '\r' | grep -q "^aof_enabled:1"; do i=$((i+1)); [ $i -lt 3000 ] || exit 1; sleep 0.2; done
CLI -p 6390 shutdown >/dev/null 2>&1 || true
i=0
while CLI -p 6390 ping >/dev/null 2>&1; do i=$((i+1)); [ $i -lt 300 ] || exit 1; sleep 0.2; done
`

// restoreRDB swaps the data file of a stopped Redis or Valkey container.
// The append-only files are removed so the server loads the snapshot.
func (m *Manager) restoreRDB(ctx context.Context, a Args, rdb io.Reader, log io.Writer) error {
	img, code, err := m.Exec(ctx, "docker", "inspect", "--format", "{{.Config.Image}}", "--", a.Addon)
	img = strings.TrimSpace(img)
	if err != nil || code != 0 || !addon.KnownImage(a.Kind, img) {
		return fmt.Errorf("could not find the %s add-on container", a.Kind)
	}
	fmt.Fprintf(log, "==> Stopping %s to replace its data file\n", a.Addon)
	if out, code, err := m.Exec(ctx, "docker", "stop", "--", a.Addon); err != nil || code != 0 {
		return fmt.Errorf("docker stop failed: %s", clipText(out, 300))
	}
	bin := map[string]string{"redis": "redis", "valkey": "valkey"}[a.Kind]
	// A server started with appendonly ignores dump.rdb, so a throwaway
	// server inside the helper loads the snapshot and writes fresh
	// append-only files from it before the add-on starts again.
	script := strings.NewReplacer("SERVER", bin+"-server", "CLI", bin+"-cli").Replace(rdbRestoreScript)
	stderr, err := m.Pipe(ctx, rdb, io.Discard, "docker", "run", "--rm", "-i", "--network", "none",
		"--volume", addon.Volume(a.Addon)+":/data", "--entrypoint", "sh", "--", img, "-c", script)
	// Start it again whatever happened, so a failed restore leaves the old data running.
	out, code, serr := m.Exec(ctx, "docker", "start", "--", a.Addon)
	if err != nil {
		return fmt.Errorf("writing the data file failed: %w %s", err, clipText(stderr, 300))
	}
	if serr != nil || code != 0 {
		return fmt.Errorf("docker start failed: %s", clipText(out, 300))
	}
	return nil
}

// Delete removes a stored backup. A missing one is not an error.
func (m *Manager) Delete(ctx context.Context, a Args) (map[string]any, error) {
	if _, err := a.validate(false); err != nil {
		return nil, err
	}
	if a.Target.Kind == "s3" {
		if err := a.Target.S3.Delete(ctx, a.key()); err != nil {
			return nil, err
		}
	} else {
		p, err := m.localPath(a.Object)
		if err != nil {
			return nil, err
		}
		if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
	}
	return map[string]any{"deleted": true, "object": a.key()}, nil
}

// Test writes, reads back and deletes a small encrypted object, to check a
// target's settings before the first backup.
func (m *Manager) Test(ctx context.Context, a Args) (map[string]any, error) {
	if _, err := a.validate(false); err != nil {
		return nil, err
	}
	probe := make([]byte, 32)
	_, _ = rand.Read(probe)
	if err := m.store(ctx, a, bytes.NewReader(probe)); err != nil {
		return nil, fmt.Errorf("write failed: %w", err)
	}
	r, err := m.open(ctx, a)
	if err != nil {
		return nil, fmt.Errorf("read failed: %w", err)
	}
	got, err := io.ReadAll(io.LimitReader(r, 1024))
	r.Close()
	if err != nil || !bytes.Equal(got, probe) {
		return nil, errors.New("read back different data")
	}
	if _, err := m.Delete(ctx, a); err != nil {
		return nil, fmt.Errorf("delete failed: %w", err)
	}
	return map[string]any{"ok": true, "where": a.where()}, nil
}

// RestoreCommand is the fixed restore command for a kind ("" when none).
// cPanel imports (M18) load a site's MySQL dump through it.
func RestoreCommand(kind string) string { return restores[kind] }
