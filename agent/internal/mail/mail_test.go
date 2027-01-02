package mail

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDomainValidate(t *testing.T) {
	ok := func() Domain {
		return Domain{Name: "acme.example", CatchAll: "anna", Mailboxes: []Mailbox{
			{ID: "id-anna-1", Name: "anna", Enabled: true, Aliases: []string{"info"}, PasswordHash: hash1},
			{ID: "id-bert-1", Name: "bert.b", QuotaMB: 10},
		}, Remove: []string{"id-carl-1"}}
	}
	d := ok()
	if err := d.validate(); err != nil {
		t.Fatal(err)
	}
	bad := map[string]func(*Domain){
		"domain":           func(d *Domain) { d.Name = "Acme.example" },
		"ip":               func(d *Domain) { d.Name = "10.0.0.1" },
		"mailbox name":     func(d *Domain) { d.Mailboxes[0].Name = "an na" },
		"at sign":          func(d *Domain) { d.Mailboxes[0].Name = "a@b" },
		"double dot":       func(d *Domain) { d.Mailboxes[1].Name = "a..b" },
		"alias twice":      func(d *Domain) { d.Mailboxes[1].Aliases = []string{"info"} },
		"alias is mailbox": func(d *Domain) { d.Mailboxes[1].Aliases = []string{"anna"} },
		"id twice":         func(d *Domain) { d.Mailboxes[1].ID = "id-anna-1" },
		"no id":            func(d *Domain) { d.Mailboxes[1].ID = "" },
		"plain password":   func(d *Domain) { d.Mailboxes[0].PasswordHash = "secret" },
		"weak hash":        func(d *Domain) { d.Mailboxes[0].PasswordHash = "$1$abc$def" },
		"catch-all":        func(d *Domain) { d.CatchAll = "nobody" },
		"keep and remove":  func(d *Domain) { d.Remove = []string{"id-anna-1"} },
		"quota":            func(d *Domain) { d.Mailboxes[0].QuotaMB = -1 },
		"display name":     func(d *Domain) { d.Mailboxes[0].DisplayName = "a\nb" },
	}
	for name, change := range bad {
		d := ok()
		change(&d)
		if d.validate() == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestSame(t *testing.T) {
	have := object{"a": 1.0, "b": object{"x": true, "y": "z"}, "c": nil}
	if !same(have, object{"a": 1, "b": object{"x": true}, "c": nil, "d": nil}) {
		t.Error("equal values differ")
	}
	if same(have, object{"b": object{"x": false}}) || same(have, object{"c": 1}) {
		t.Error("different values are equal")
	}
}

func testOptions(host string) Options {
	return Options{Hostname: host, MailboxHour: 100, DomainHour: 1000, Pause: true}
}

func testManager(t *testing.T) *Manager {
	dir := t.TempDir()
	m := &Manager{BinDir: filepath.Join(dir, "bin"), DataDir: filepath.Join(dir, "mail"), StateDir: filepath.Join(dir, "agent"),
		UnitDir: dir, CaddyDir: filepath.Join(dir, "caddy"), Arch: "amd64", Chown: func(string) error { return nil }}
	m.Exec = func(context.Context, string, ...string) (string, int, error) { return "", 0, nil }
	return m
}

func TestNotInstalled(t *testing.T) {
	m := testManager(t)
	if _, err := m.Apply(context.Background(), Domain{Name: "acme.example"}, io.Discard); !errors.Is(err, ErrNotInstalled) {
		t.Errorf("apply: %v", err)
	}
	if s, err := m.Status(context.Background()); err != nil || s.Installed || s.Latest != Version {
		t.Errorf("status: %+v %v", s, err)
	}
	if m.Installed() != "" {
		t.Error("installed")
	}
	for _, h := range []string{"example.com", "mail", "mail.example.com\nx", "Mail.example.com"} {
		if _, err := m.Install(context.Background(), testOptions(h), io.Discard); err == nil {
			t.Errorf("hostname %q accepted", h)
		}
	}
}

// Data the agent did not write is never touched.
func TestInstallKeepsForeignData(t *testing.T) {
	m := testManager(t)
	_ = os.MkdirAll(m.store(), 0o700)
	file := filepath.Join(m.store(), "CURRENT")
	_ = os.WriteFile(file, []byte("x"), 0o600)
	if _, err := m.Install(context.Background(), testOptions("mail.acme.example"), io.Discard); err == nil || !strings.Contains(err.Error(), "already holds") {
		t.Errorf("install: %v", err)
	}
	if _, err := os.Stat(file); err != nil {
		t.Error("the file is gone")
	}
}

func TestPortsFree(t *testing.T) {
	l, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	old := PublicPorts
	defer func() { PublicPorts = old }()
	PublicPorts = []int{l.Addr().(*net.TCPAddr).Port}
	if err := portsFree(); err == nil || !strings.Contains(err.Error(), "already used") {
		t.Errorf("busy port: %v", err)
	}
}

func TestFetchChecksChecksum(t *testing.T) {
	m := testManager(t)
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	_ = tw.WriteHeader(&tar.Header{Name: "stalwart", Mode: 0o644, Size: 4, Typeflag: tar.TypeReg})
	_, _ = tw.Write([]byte("bin!"))
	_ = tw.Close()
	_ = gz.Close()
	sum := "bad"
	m.Download = func(_ context.Context, url string, w io.Writer) (string, error) {
		if !strings.HasPrefix(url, officialBase+"/v"+Version+"/") {
			t.Errorf("url %s", url)
		}
		_, err := w.Write(buf.Bytes())
		return sum, err
	}
	if err := m.fetch(context.Background(), io.Discard); err == nil {
		t.Error("a wrong checksum was accepted")
	}
	if _, err := os.Stat(m.binary(Version)); err == nil {
		t.Error("a bad download was unpacked")
	}
	sum = releases["amd64"].sum
	if err := m.fetch(context.Background(), io.Discard); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(m.binary(Version))
	if err != nil || info.Mode().Perm() != 0o755 {
		t.Errorf("binary: %v %v", info, err)
	}
}

func TestFindCertificate(t *testing.T) {
	m := testManager(t)
	if m.findCertificate("mail.acme.example") != nil {
		t.Error("found a certificate in an empty folder")
	}
	writeCert(t, m.CaddyDir, "mail.acme.example", 30)
	if c := m.findCertificate("mail.acme.example"); c == nil || c.leaf.SerialNumber.Int64() != 30 {
		t.Errorf("certificate: %+v", c)
	}
	// Links in Caddy's folder are not followed.
	p, _ := filepath.Glob(filepath.Join(m.CaddyDir, "certificates", "*", "mail.acme.example", "*.key"))
	secret := filepath.Join(t.TempDir(), "secret")
	_ = os.Rename(p[0], secret)
	_ = os.Symlink(secret, p[0])
	if m.findCertificate("mail.acme.example") != nil {
		t.Error("followed a link")
	}
}

func TestUnit(t *testing.T) {
	u := testManager(t).unit()
	for _, want := range []string{"User=rootadmin-mail", "NoNewPrivileges=yes", "ProtectSystem=strict", "MemoryMax=50%"} {
		if !strings.Contains(u, want) {
			t.Errorf("unit lacks %s", want)
		}
	}
	if strings.Contains(u, "RECOVERY") {
		t.Error("the unit has the setup login")
	}
}
