package mail

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/smtp"
	"net/textproto"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

// fakeSystemd runs the engine as a plain process the way the unit would:
// same command, clean environment, and the setup drop-in while it is there.
type fakeSystemd struct {
	t   *testing.T
	m   *Manager
	cmd *exec.Cmd
	log *os.File
}

func (f *fakeSystemd) stop() {
	if f.cmd != nil {
		_ = f.cmd.Process.Signal(syscall.SIGTERM)
		_ = f.cmd.Wait()
		f.cmd = nil
	}
}

func (f *fakeSystemd) exec(_ context.Context, name string, args ...string) (string, int, error) {
	switch name + " " + args[0] {
	case "systemctl is-active":
		if f.cmd != nil {
			return "active\n", 0, nil
		}
		return "inactive\n", 3, nil
	case "systemctl stop", "systemctl disable":
		f.stop()
	case "systemctl restart":
		f.stop()
		f.cmd = exec.Command(f.m.current(), "--config", f.m.config())
		f.cmd.Env = []string{"PATH=/usr/bin"}
		if _, err := os.Stat(f.m.dropIn()); err == nil {
			env, _ := os.ReadFile(f.m.setupEnv())
			f.cmd.Env = append(f.cmd.Env, strings.Fields(string(env))...)
		}
		f.cmd.Stdout, f.cmd.Stderr = f.log, f.log
		if err := f.cmd.Start(); err != nil {
			return err.Error(), 1, nil
		}
	}
	return "", 0, nil
}

func writeCert(t *testing.T, dir, host string, serial int64) {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tpl := &x509.Certificate{SerialNumber: big.NewInt(serial), Subject: pkix.Name{CommonName: host}, DNSNames: []string{host},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Duration(serial) * 24 * time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	k, _ := x509.MarshalECPrivateKey(key)
	p := filepath.Join(dir, "certificates", "acme-v02.api.letsencrypt.org-directory", host)
	if err := os.MkdirAll(p, 0o700); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(p, host+".crt"), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600)
	_ = os.WriteFile(filepath.Join(p, host+".key"), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: k}), 0o600)
}

// Two scrypt hashes, made by the panel's code: "First-pass-123" and "Second-pass-456".
const (
	hash1 = "$scrypt$ln=14,r=8,p=2$NYcSiYmO9yzHagfYrpc54g$yCqO7weuswQAjFhhvfetWT5N6GZ/XhWCsKLwq0vndPY"
	hash2 = "$scrypt$ln=14,r=8,p=2$9IcPq63zhph7gTXFKMQ4Fw$u2f1j5cU9obl6tv/+/RY+wWI3T/+GLux+qkpWfYjE24"
)

var insecure = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // the test's own server

func imapLogin(user, pass string) error {
	c, err := tls.Dial("tcp", "127.0.0.1:993", insecure)
	if err != nil {
		return err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(10 * time.Second))
	r := textproto.NewConn(c)
	if _, err := r.ReadLine(); err != nil {
		return err
	}
	fmt.Fprintf(c, "a LOGIN %q %q\r\n", user, pass)
	line, err := r.ReadLine()
	if err != nil {
		return err
	}
	if !strings.HasPrefix(line, "a OK") {
		return fmt.Errorf("%s", line)
	}
	return nil
}

func rcpt(to string) error {
	c, err := net.Dial("tcp", "127.0.0.1:25")
	if err != nil {
		return err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(10 * time.Second))
	s, err := smtp.NewClient(c, "x")
	if err != nil {
		return err
	}
	for _, step := range []func() error{
		func() error { return s.Hello("mx.example.com") },
		func() error { return s.Mail("someone@example.com") },
		func() error { return s.Rcpt(to) },
	} {
		if err := step(); err != nil {
			return err
		}
	}
	return nil
}

// TestRealEngine drives a real Stalwart. It needs root (port 25) and the
// release archive: ROOTADMIN_TEST_STALWART=/path/to/stalwart-….tar.gz
func TestRealEngine(t *testing.T) {
	archive := os.Getenv("ROOTADMIN_TEST_STALWART")
	if archive == "" {
		t.Skip("set ROOTADMIN_TEST_STALWART to the engine's release archive")
	}
	dir := t.TempDir()
	log, err := os.Create(filepath.Join(dir, "engine.log"))
	if err != nil {
		t.Fatal(err)
	}
	m := &Manager{
		BinDir: filepath.Join(dir, "bin"), DataDir: filepath.Join(dir, "mail"), StateDir: filepath.Join(dir, "agent"),
		UnitDir: filepath.Join(dir, "units"), CaddyDir: filepath.Join(dir, "caddy"), Arch: runtime.GOARCH,
		Chown: func(string) error { return nil }, Wait: 30 * time.Second,
		Download: func(_ context.Context, _ string, w io.Writer) (string, error) {
			f, err := os.Open(archive)
			if err != nil {
				return "", err
			}
			defer f.Close()
			_, err = io.Copy(w, f)
			return releases[runtime.GOARCH].sum, err
		},
	}
	_ = os.MkdirAll(m.UnitDir, 0o755)
	f := &fakeSystemd{t: t, m: m, log: log}
	m.Exec = f.exec
	defer func() {
		f.stop()
		if t.Failed() {
			b, _ := os.ReadFile(log.Name())
			t.Logf("%s", b[max(0, len(b)-4000):])
		}
	}()
	ctx := context.Background()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	refused := func(what string, err error) {
		t.Helper()
		if err == nil {
			t.Errorf("%s should be refused", what)
		}
	}

	writeCert(t, m.CaddyDir, "mail.host.example", 30)
	_, err = m.Install(ctx, testOptions("mail.host.example"), io.Discard)
	must(err)
	if _, err := os.Stat(m.dropIn()); err == nil {
		t.Error("the setup drop-in is still there")
	}
	if c, err := net.DialTimeout("tcp", "127.0.0.1:"+setupPort, time.Second); err == nil {
		c.Close()
		t.Error("the setup API still listens")
	}
	pid := f.cmd.Process.Pid
	_, err = m.Install(ctx, testOptions("mail.host.example"), io.Discard)
	must(err)
	if f.cmd.Process.Pid != pid {
		t.Error("installing again without changes restarted the engine")
	}
	serial := func() int64 {
		c, err := tls.Dial("tcp", "127.0.0.1:465", insecure)
		must(err)
		defer c.Close()
		return c.ConnectionState().PeerCertificates[0].SerialNumber.Int64()
	}
	if serial() != 30 {
		t.Error("the engine does not serve Caddy's certificate")
	}

	d := Domain{Name: "acme.example", Enabled: true, CatchAll: "", Mailboxes: []Mailbox{
		{ID: "id-anna-1", Name: "anna", DisplayName: "Anna", QuotaMB: 100, Enabled: true, PasswordHash: hash1, Aliases: []string{"sales", "info"}},
		{ID: "id-bert-1", Name: "bert", Enabled: true, PasswordHash: hash1},
	}}
	out, err := m.Apply(ctx, d, io.Discard)
	must(err)
	if len(out.DKIM) < 300 {
		t.Errorf("DKIM key: %q", out.DKIM)
	}
	must(imapLogin("anna@acme.example", "First-pass-123"))
	refused("a wrong password", imapLogin("anna@acme.example", "nope"))
	must(rcpt("sales@acme.example"))
	refused("an unknown address", rcpt("nobody@acme.example"))
	refused("relaying", rcpt("x@example.net"))

	// The same again writes nothing; without hashes the passwords stay.
	for i := range d.Mailboxes {
		d.Mailboxes[i].PasswordHash = ""
	}
	again, err := m.Apply(ctx, d, io.Discard)
	must(err)
	if again.Changed != 0 || again.DKIM != out.DKIM {
		t.Errorf("second apply: %+v", again)
	}

	// Move an alias, change a password, add a catch-all.
	d.Mailboxes[0].Aliases = []string{"info"}
	d.Mailboxes[1].Aliases = []string{"sales"}
	d.Mailboxes[1].PasswordHash = hash2
	d.CatchAll = "bert"
	_, err = m.Apply(ctx, d, io.Discard)
	must(err)
	d.Mailboxes[1].PasswordHash = ""
	refused("the old password", imapLogin("bert@acme.example", "First-pass-123"))
	must(imapLogin("bert@acme.example", "Second-pass-456"))
	must(rcpt("nobody@acme.example"))

	// A signed-in customer may not send as someone else.
	auth := smtp.PlainAuth("", "bert@acme.example", "Second-pass-456", "mail.host.example")
	send := func(from string) error {
		c, err := tls.Dial("tcp", "127.0.0.1:465", insecure)
		if err != nil {
			return err
		}
		s, err := smtp.NewClient(c, "mail.host.example")
		if err != nil {
			return err
		}
		defer s.Close()
		if err := s.Auth(auth); err != nil {
			return err
		}
		if err := s.Mail(from); err != nil {
			return err
		}
		return s.Rcpt("anna@acme.example")
	}
	must(send("bert@acme.example"))
	refused("sending as another mailbox", send("anna@acme.example"))

	// Disabled: no sign-in, but mail arrives. Then back, with the password kept.
	d.CatchAll = ""
	d.Mailboxes[1].Enabled = false
	_, err = m.Apply(ctx, d, io.Discard)
	must(err)
	refused("a disabled mailbox", imapLogin("bert@acme.example", "Second-pass-456"))
	must(rcpt("bert@acme.example"))
	d.Mailboxes[1].Enabled = true
	_, err = m.Apply(ctx, d, io.Discard)
	must(err)
	must(imapLogin("bert@acme.example", "Second-pass-456"))

	// Parked: out of reach under another name, which frees the old one.
	bert := d.Mailboxes[1]
	d.Mailboxes[1].Name, d.Mailboxes[1].Enabled, d.Mailboxes[1].Aliases = "deleted-1", false, nil
	d.Mailboxes = append(d.Mailboxes, Mailbox{ID: "id-bert-2", Name: "bert", Enabled: true, PasswordHash: hash1})
	_, err = m.Apply(ctx, d, io.Discard)
	must(err)
	must(imapLogin("bert@acme.example", "First-pass-123"))
	refused("a parked mailbox", imapLogin("deleted-1@acme.example", "Second-pass-456"))
	d.Mailboxes[2].PasswordHash = ""
	d.Mailboxes[1], d.Mailboxes[2] = d.Mailboxes[2], bert
	_, err = m.Apply(ctx, d, io.Discard)
	refused("two mailboxes with one name", err)
	d.Mailboxes, d.Remove = []Mailbox{d.Mailboxes[0], bert}, []string{"id-bert-2"}
	_, err = m.Apply(ctx, d, io.Discard)
	must(err)
	d.Remove = nil
	must(imapLogin("bert@acme.example", "Second-pass-456"))

	// A mailbox missing from the list stays; only a named one is deleted.
	d.Mailboxes = d.Mailboxes[:1]
	_, err = m.Apply(ctx, d, io.Discard)
	must(err)
	must(imapLogin("bert@acme.example", "Second-pass-456"))
	_, err = m.Remove(ctx, "acme.example", []string{"id-anna-1"}, io.Discard)
	refused("removing a domain with an unknown mailbox", err)
	d.Remove = []string{"id-bert-1"}
	_, err = m.Apply(ctx, d, io.Discard)
	must(err)
	refused("a deleted mailbox", imapLogin("bert@acme.example", "Second-pass-456"))
	d.Remove, d.Mailboxes = nil, append(d.Mailboxes, bert)
	_, err = m.Apply(ctx, d, io.Discard)
	refused("bringing back a deleted mailbox without a password", err)
	d.Mailboxes = d.Mailboxes[:1]

	// The domain off: nobody signs in, no mail.
	d.Enabled = false
	_, err = m.Apply(ctx, d, io.Discard)
	must(err)
	refused("a disabled domain", imapLogin("anna@acme.example", "First-pass-123"))
	refused("mail to a disabled domain", rcpt("anna@acme.example"))
	d.Enabled = true
	_, err = m.Apply(ctx, d, io.Discard)
	must(err)

	// Caddy renews; the engine follows without a restart.
	pid = f.cmd.Process.Pid
	writeCert(t, m.CaddyDir, "mail.host.example", 90)
	st, err := m.Status(ctx)
	must(err)
	if serial() != 90 || f.cmd.Process.Pid != pid {
		t.Error("the renewed certificate is not served, or the engine restarted")
	}
	if !st.Running || st.Certificate != "ok" || st.Version != Version {
		t.Errorf("status: %+v", st)
	}

	// The role the trial needed is in force for new mailboxes.
	a, _, err := m.open()
	must(err)
	authn, err := a.singleton(ctx, "Authentication")
	must(err)
	ids := authn["defaultUserRoleIds"].(object)
	for id := range ids {
		r, err := a.get(ctx, "Role", []string{id})
		must(err)
		if len(ids) != 1 || !same(r[0]["disabledPermissions"], hostedOff) {
			t.Errorf("default role: %v", r)
		}
	}

	// A new hostname; mailboxes keep working.
	_, err = m.Install(ctx, testOptions("mx.other.example"), io.Discard)
	must(err)
	must(imapLogin("anna@acme.example", "First-pass-123"))
	c, err := net.Dial("tcp", "127.0.0.1:25")
	must(err)
	line, _ := textproto.NewConn(c).ReadLine()
	c.Close()
	if !strings.Contains(line, "mx.other.example") {
		t.Errorf("greeting: %q", line)
	}

	// Off and on again keeps everything.
	_, err = m.Stop(ctx)
	must(err)
	refused("a stopped server", imapLogin("anna@acme.example", "First-pass-123"))
	if m.Installed() != "" {
		t.Error("a stopped mail server counts as installed")
	}
	_, err = m.Install(ctx, testOptions("mx.other.example"), io.Discard)
	must(err)
	must(imapLogin("anna@acme.example", "First-pass-123"))

	_, err = m.Remove(ctx, "acme.example", []string{"id-anna-1"}, io.Discard)
	must(err)
	_, err = m.Remove(ctx, "acme.example", nil, io.Discard)
	must(err)
	refused("a removed domain", imapLogin("anna@acme.example", "First-pass-123"))
}
