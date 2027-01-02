// Package mail runs a mail server on this machine (module M21): Stalwart, an
// unmodified release binary, as one sandboxed systemd service. The panel
// says which domains, mailboxes and aliases there should be; the agent
// writes them through the engine's management API, which listens on
// loopback only.
//
// Nothing is ever deleted because it is missing from what the panel sent:
// mail is only deleted by a job that names the mailbox or the domain.
package mail

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Version is the engine release this agent installs.
const Version = "1.4.0"

// release is one pinned download: file name and sha256.
type release struct{ file, sum string }

var releases = map[string]release{
	"amd64": {"stalwart-x86_64-unknown-linux-gnu.tar.gz", "e58c4731a9825bb2e0d0a63108c055cc809d8130558592602ff8068750027f52"},
	"arm64": {"stalwart-aarch64-unknown-linux-gnu.tar.gz", "d8d558b280e809d80ceffa411dd0fa5317c6b26da389fdd42c9f82202b1b7ceb"},
}

const (
	// Unit is the engine's systemd service.
	Unit = "rootadmin-mail.service"
	// User runs the engine.
	User = "rootadmin-mail"
	// officialBase is where releases come from.
	officialBase = "https://github.com/stalwartlabs/stalwart/releases/download"
	// Addr is the engine's management API; SetupAddr is used while it is set up.
	Addr      = "127.0.0.1:2025"
	setupPort = "2026"
	// Selector names the DKIM key of every domain.
	Selector = "rootadmin"
)

// Exec runs a program and returns its output and exit code.
type Exec func(ctx context.Context, name string, args ...string) (string, int, error)

// Manager installs the engine and keeps its settings.
type Manager struct {
	Exec Exec
	// BinDir holds the engine's versions, DataDir its data.
	BinDir, DataDir string
	// StateDir is the agent's own folder: the engine's admin login lives here.
	StateDir string
	// UnitDir is where systemd units go.
	UnitDir string
	// CaddyDir is Caddy's data folder, where certificates are.
	CaddyDir string
	// Base is a download mirror, or "" for GitHub. WebBase is one for webmail.
	Base, WebBase string
	// WebDir holds the webmail's versions; Caddy serves the current one.
	WebDir string
	// HookAddr is where the engine reports deliveries (default HookAddr).
	HookAddr string
	// Notify tells the panel that a mailbox was paused.
	Notify func(ctx context.Context, p Pause) error
	Arch   string
	// Download writes url to w and returns the sha256 (hex). Nil: HTTPS.
	Download func(ctx context.Context, url string, w io.Writer) (string, error)
	// Chown gives a path to the engine's user. Nil: the real thing.
	Chown func(path string) error
	// Wait bounds how long a start may take (default 90 seconds).
	Wait time.Duration

	mu    sync.Mutex
	guard guard
}

// state is what the agent remembers about the engine. Mode 0600.
type state struct {
	Hostname string `json:"hostname"`
	Version  string `json:"version"`
	User     string `json:"user"`
	Secret   string `json:"secret"`
	// Configured: the first setup finished.
	Configured bool `json:"configured"`
	// Off: someone turned mail off. The data is kept.
	Off bool `json:"off,omitempty"`
	// CertID and CertSum are the certificate the engine serves.
	CertID  string `json:"cert_id,omitempty"`
	CertSum string `json:"cert_sum,omitempty"`
	// Options are the last settings from the panel.
	Options Options `json:"options"`
	// EdgeKey is what Caddy shows the engine, HookKey signs its events.
	EdgeKey string `json:"edge_key,omitempty"`
	HookKey string `json:"hook_key,omitempty"`
	// RelaySum is the hash of the relay password the engine has.
	RelaySum string `json:"relay_sum,omitempty"`
	// Paused holds mailboxes the agent stopped, by the panel's id. They stay
	// off until the panel says to resume them.
	Paused map[string]*Pause `json:"paused,omitempty"`
	// Forwards are mailboxes that have a forwarding rule of ours.
	Forwards map[string]bool `json:"forwards,omitempty"`
}

var (
	hostRe  = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$`)
	localRe = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$`)
	// scryptRe is the only password format taken: a hash made by the panel.
	scryptRe = regexp.MustCompile(`^\$scrypt\$ln=1[4-6],r=8,p=[1-5]\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$`)
)

// ValidHost matches lower-case DNS names with at least two labels.
func ValidHost(h string) bool { return len(h) <= 253 && hostRe.MatchString(h) }

// ValidLocal matches the part before the @.
func ValidLocal(s string) bool { return localRe.MatchString(s) && !strings.Contains(s, "..") }

// ErrNotInstalled: mail is not set up on this server.
var ErrNotInstalled = errors.New("the mail server is not installed here; turn on email for this server first")

func (m *Manager) statePath() string { return filepath.Join(m.StateDir, "mail.json") }

func (m *Manager) load() (*state, error) {
	raw, err := os.ReadFile(m.statePath())
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotInstalled
	}
	if err != nil {
		return nil, err
	}
	var s state
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, fmt.Errorf("parse %s: %w", m.statePath(), err)
	}
	return &s, nil
}

func (m *Manager) save(s *state) error {
	raw, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(m.StateDir, 0o700); err != nil {
		return err
	}
	return writeFile(m.statePath(), raw, 0o600)
}

// writeFile replaces a file in one step.
func writeFile(path string, data []byte, mode os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := errors.Join(tmp.Chmod(mode), func() error { _, err := tmp.Write(data); return err }(), tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// Installed returns the engine version that is set up here, or "".
func (m *Manager) Installed() string {
	s, err := m.load()
	if err != nil || !s.Configured || s.Off {
		return ""
	}
	return s.Version
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// open returns an API client for the running engine.
func (m *Manager) open() (*api, *state, error) {
	s, err := m.load()
	if err != nil {
		return nil, nil, err
	}
	if !s.Configured || s.Off {
		return nil, nil, ErrNotInstalled
	}
	return newAPI(Addr, s.User, s.Secret), s, nil
}

// Stop turns the mail server off and keeps its data for the next Install.
func (m *Manager) Stop(ctx context.Context) (map[string]any, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, err := m.load()
	if errors.Is(err, ErrNotInstalled) {
		return map[string]any{"stopped": true}, nil
	}
	if err != nil {
		return nil, err
	}
	if err := m.run(ctx, "systemctl", "disable", "--now", "--", Unit); err != nil {
		return nil, err
	}
	s.Off = true
	return map[string]any{"stopped": true}, m.save(s)
}

// PublicPorts are the ports the engine opens to everyone.
var PublicPorts = []int{25, 465, 587, 993, 995}

// portsFree fails with a clear message when another program has a mail port.
func portsFree() error {
	for _, p := range PublicPorts {
		l, err := net.Listen("tcp", ":"+strconv.Itoa(p))
		if errors.Is(err, syscall.EADDRINUSE) {
			return fmt.Errorf("port %d is already used by another program. Often that is postfix, exim4 or dovecot: stop and disable it, then try again. Nothing was installed", p)
		}
		if err != nil {
			return fmt.Errorf("port %d cannot be opened: %w", p, err)
		}
		l.Close()
	}
	return nil
}

func (m *Manager) run(ctx context.Context, name string, args ...string) error {
	out, code, err := m.Exec(ctx, name, args...)
	if err != nil || code != 0 {
		return fmt.Errorf("%s %s failed (exit %d): %s", name, strings.Join(args, " "), code, clip(out))
	}
	return nil
}

func (m *Manager) active(ctx context.Context) bool {
	out, _, _ := m.Exec(ctx, "systemctl", "is-active", "--", Unit)
	return strings.TrimSpace(out) == "active"
}

// ready waits until the API at addr answers this login.
func (m *Manager) ready(ctx context.Context, a *api) error {
	wait := m.Wait
	if wait == 0 {
		wait = 90 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	var last error
	for {
		if _, last = a.get(ctx, "SystemSettings", []string{"singleton"}); last == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("the mail server did not start; see: journalctl -u %s (%w)", Unit, last)
		case <-time.After(300 * time.Millisecond):
		}
	}
}

// Status is what the panel shows for a mail server.
type Status struct {
	Installed bool   `json:"installed"`
	Running   bool   `json:"running"`
	Hostname  string `json:"hostname,omitempty"`
	Version   string `json:"version,omitempty"`
	// Latest is the engine version this agent would install.
	Latest string `json:"latest"`
	// Queued counts messages waiting to be delivered.
	Queued int `json:"queued"`
	// Port25 is "open" when this server can reach other mail servers,
	// "blocked" when not: many hosting providers close outgoing port 25.
	Port25 string `json:"port25,omitempty"`
	// Certificate is "none" until Caddy has one for the hostname.
	Certificate string `json:"certificate,omitempty"`
	NotAfter    string `json:"notAfter,omitempty"`
	// Webmail is the version of the web client, or "" when it is off.
	Webmail string `json:"webmail,omitempty"`
}

// Status looks at the engine; it changes nothing but the certificate.
func (m *Manager) Status(ctx context.Context) (*Status, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := &Status{Latest: Version}
	a, s, err := m.open()
	if errors.Is(err, ErrNotInstalled) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	out.Installed, out.Hostname, out.Version = true, s.Hostname, s.Version
	if root, _ := m.Webmail(s.Hostname); root != "" {
		out.Webmail = WebmailVersion
	}
	out.Running = m.active(ctx)
	if !out.Running {
		return out, nil
	}
	if err := m.syncCertificate(ctx, a, s); err != nil {
		return nil, err
	}
	out.Certificate = "none"
	if c := m.findCertificate(s.Hostname); c != nil {
		out.Certificate, out.NotAfter = "ok", c.leaf.NotAfter.UTC().Format(time.RFC3339)
	}
	var q struct {
		Total int `json:"total"`
	}
	if err := a.call(ctx, "x:QueuedMessage/query", object{"calculateTotal": true, "limit": 1}, &q); err != nil {
		return nil, err
	}
	out.Queued = q.Total
	out.Port25 = m.port25(ctx)
	return out, nil
}

// probes are large public mail servers. Connecting to one shows whether the
// hosting provider lets this server send mail; nothing is sent to it.
var probes = []string{"gmail-smtp-in.l.google.com:25", "mx1.mail.icloud.com:25", "mta5.am0.yahoodns.net:25"}

func (m *Manager) port25(ctx context.Context) string {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	open := make(chan bool, len(probes))
	for _, p := range probes {
		go func() {
			c, err := (&net.Dialer{}).DialContext(ctx, "tcp4", p)
			if err == nil {
				c.Close()
			}
			open <- err == nil
		}()
	}
	for range probes {
		if <-open {
			return "open"
		}
	}
	return "blocked"
}

// Mailbox is one mailbox of a domain.
type Mailbox struct {
	// ID is the panel's id. The engine's account is found by it, so a mailbox
	// can get another name: a deleted one waits under a name of its own.
	ID          string `json:"id"`
	Name        string `json:"name"`
	DisplayName string `json:"display_name,omitempty"`
	QuotaMB     int64  `json:"quota_mb"`
	// Enabled is off when nobody may sign in or send. Mail still arrives:
	// refusing it here would bounce it to senders who may be forged.
	Enabled bool `json:"enabled"`
	// PasswordHash is only set when the password changes.
	PasswordHash string   `json:"password_hash,omitempty"`
	Aliases      []string `json:"aliases,omitempty"`
	// Forward sends arriving mail on to other addresses.
	Forward *Forward `json:"forward,omitempty"`
}

// Forward is a mailbox's forwarding.
type Forward struct {
	To []string `json:"to"`
	// Keep leaves a copy in the mailbox.
	Keep bool `json:"keep"`
}

// MaxForwards bounds where one mailbox forwards to.
const MaxForwards = 10

// Domain is everything the panel knows about one mail domain.
type Domain struct {
	Name    string `json:"name"`
	Enabled bool   `json:"enabled"`
	// CatchAll is the name of the mailbox that gets mail for unknown addresses.
	CatchAll string `json:"catch_all,omitempty"`
	// Mailboxes are created or changed to match. Others stay as they are.
	Mailboxes []Mailbox `json:"mailboxes"`
	// Resume lets mailboxes work again that the agent paused.
	Resume []string `json:"resume,omitempty"`
	// Remove deletes mailboxes by id, with all their mail.
	Remove []string `json:"remove,omitempty"`
}

// MaxMailboxes bounds one domain, to keep jobs and answers small.
const MaxMailboxes = 1000

var idRe = regexp.MustCompile(`^[a-z0-9-]{8,40}$`)

func (d *Domain) validate() error {
	if !ValidHost(d.Name) {
		return fmt.Errorf("invalid domain %q", d.Name)
	}
	if len(d.Mailboxes) > MaxMailboxes {
		return fmt.Errorf("too many mailboxes (%d, max %d)", len(d.Mailboxes), MaxMailboxes)
	}
	names, boxes, ids := map[string]bool{}, map[string]bool{}, map[string]bool{}
	take := func(n string) error {
		if !ValidLocal(n) {
			return fmt.Errorf("invalid address %q", n+"@"+d.Name)
		}
		if names[n] {
			return fmt.Errorf("%s@%s is listed twice", n, d.Name)
		}
		names[n] = true
		return nil
	}
	for _, b := range d.Mailboxes {
		if err := take(b.Name); err != nil {
			return err
		}
		if !idRe.MatchString(b.ID) || ids[b.ID] {
			return fmt.Errorf("%s@%s: invalid id", b.Name, d.Name)
		}
		boxes[b.Name], ids[b.ID] = true, true
		if b.QuotaMB < 0 || b.QuotaMB > 10<<20 {
			return fmt.Errorf("%s@%s: invalid quota", b.Name, d.Name)
		}
		if len(b.DisplayName) > 200 || strings.ContainsFunc(b.DisplayName, func(r rune) bool { return r < ' ' || r == 0x7f }) {
			return fmt.Errorf("%s@%s: invalid display name", b.Name, d.Name)
		}
		if b.PasswordHash != "" && !scryptRe.MatchString(b.PasswordHash) {
			return fmt.Errorf("%s@%s: the password must be a scrypt hash", b.Name, d.Name)
		}
		if f := b.Forward; f != nil {
			if len(f.To) == 0 || len(f.To) > MaxForwards {
				return fmt.Errorf("%s@%s: forward to 1 to %d addresses", b.Name, d.Name, MaxForwards)
			}
			for _, to := range f.To {
				if !strings.Contains(to, "@") || !validSender(to) {
					return fmt.Errorf("%s@%s: cannot forward to %q", b.Name, d.Name, to)
				}
			}
		}
		for _, al := range b.Aliases {
			if err := take(al); err != nil {
				return err
			}
		}
	}
	for _, id := range d.Remove {
		if !idRe.MatchString(id) || ids[id] {
			return errors.New("invalid list of mailboxes to delete")
		}
	}
	if d.CatchAll != "" && !boxes[d.CatchAll] {
		return fmt.Errorf("catch-all %q is not a mailbox of %s", d.CatchAll, d.Name)
	}
	return nil
}

// Applied is the answer to one domain's apply.
type Applied struct {
	Domain   string `json:"domain"`
	Selector string `json:"selector"`
	// DKIM is the public key for the domain's DNS record.
	DKIM string `json:"dkim"`
	// Usage is mail storage per mailbox id, in bytes.
	Usage   map[string]int64 `json:"usage"`
	Changed int              `json:"changed"`
	Removed int              `json:"removed"`
	// Paused are mailboxes the agent stopped and the panel has not resumed.
	Paused map[string]*Pause `json:"paused,omitempty"`
}

// disabled turns a mailbox off at once: open sessions end too.
var disabled = object{"@type": "Merge", "enabledPermissions": object{},
	"disabledPermissions": object{"authenticate": true, "emailSend": true}}

var inherit = object{"@type": "Inherit"}

// noRules is for mailboxes the panel forwards. The engine runs either the
// rules people write themselves or its own list, which holds the forwarding.
// With both allowed, one rule made in webmail would end the forwarding.
var noRules = object{"@type": "Merge", "enabledPermissions": object{},
	"disabledPermissions": object{"sieveAuthenticate": true, "sievePutScript": true, "sieveSetActive": true,
		"jmapSieveScriptGet": true, "jmapSieveScriptQuery": true, "jmapSieveScriptCreate": true,
		"jmapSieveScriptUpdate": true, "jmapSieveScriptDestroy": true}}

func (m *Manager) domain(ctx context.Context, a *api, name string) (object, error) {
	list, err := a.find(ctx, "Domain", object{"name": name})
	if err != nil {
		return nil, err
	}
	for _, d := range list {
		if str(d, "name") == name {
			return d, nil
		}
	}
	return nil, nil
}

// Apply creates or changes one domain with its mailboxes and aliases. It is
// safe to run again: only differences are written.
func (m *Manager) Apply(ctx context.Context, d Domain, log io.Writer) (*Applied, error) {
	if err := d.validate(); err != nil {
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	a, s, err := m.open()
	if err != nil {
		return nil, err
	}
	if d.Name == s.Hostname {
		return nil, fmt.Errorf("%s is the mail server's own name; use another domain for mailboxes", d.Name)
	}
	out := &Applied{Domain: d.Name, Selector: Selector, Usage: map[string]int64{}, Paused: map[string]*Pause{}}
	m.guard.forget()
	resumed := false
	for _, id := range d.Resume {
		if s.Paused[id] != nil {
			delete(s.Paused, id)
			m.guard.reset(id)
			resumed = true
		}
	}
	if resumed {
		if err := m.save(s); err != nil {
			return nil, err
		}
	}
	d.Mailboxes = slices.Clone(d.Mailboxes)
	for i, b := range d.Mailboxes {
		if p := s.Paused[b.ID]; p != nil {
			d.Mailboxes[i].Enabled = false
			out.Paused[b.ID] = p
		}
	}
	dom, err := m.domain(ctx, a, d.Name)
	if err != nil {
		return nil, err
	}
	manual := object{"@type": "Manual"}
	if dom == nil {
		id, err := a.create(ctx, "Domain", object{"name": d.Name, "enable": false,
			"dkimManagement": manual, "dnsManagement": manual, "certificateManagement": manual})
		if err != nil {
			return nil, err
		}
		dom = object{"id": id, "name": d.Name, "enable": false}
		out.Changed++
		fmt.Fprintf(log, "Added domain %s\n", d.Name)
	}
	domID := str(dom, "id")
	if out.DKIM, err = m.dkim(ctx, a, domID); err != nil {
		return nil, err
	}

	accounts, err := a.find(ctx, "Account", object{"domainId": domID},
		"externalId", "name", "description", "aliases", "quotas", "permissions", "usedDiskQuota")
	if err != nil {
		return nil, err
	}
	have := map[string]object{}
	for _, acc := range accounts {
		if id := str(acc, "externalId"); id != "" {
			have[id] = acc
		}
	}
	at := func(n string) string { return n + "@" + d.Name }

	// Mailboxes to delete go first, so their names are free again.
	for _, id := range d.Remove {
		acc := have[id]
		if acc == nil {
			continue
		}
		if str(dom, "catchAllAddress") == at(str(acc, "name")) {
			if err := a.update(ctx, "Domain", domID, object{"catchAllAddress": nil}); err != nil {
				return nil, err
			}
			dom["catchAllAddress"] = nil
		}
		if err := a.destroy(ctx, "Account", str(acc, "id")); err != nil {
			return nil, fmt.Errorf("%s: %w", at(str(acc, "name")), err)
		}
		delete(have, id)
		out.Removed++
		fmt.Fprintf(log, "Deleted mailbox %s and its mail\n", at(str(acc, "name")))
	}
	// Then take away names and aliases that move, before giving them out.
	wants := make([]object, len(d.Mailboxes))
	for i, b := range d.Mailboxes {
		wants[i] = b.want(domID)
		acc := have[b.ID]
		if acc == nil {
			continue
		}
		if kept := keptAliases(acc, wants[i]); kept != nil {
			if err := a.update(ctx, "Account", str(acc, "id"), object{"aliases": kept}); err != nil {
				return nil, fmt.Errorf("%s: %w", at(b.Name), err)
			}
			acc["aliases"] = kept
			out.Changed++
		}
	}
	if err := m.rename(ctx, a, d, have, out, log); err != nil {
		return nil, err
	}
	for i, b := range d.Mailboxes {
		want, acc := wants[i], have[b.ID]
		if b.PasswordHash != "" {
			want["credentials"] = object{"0": object{"@type": "Password", "secret": b.PasswordHash}}
		}
		if acc == nil {
			if b.PasswordHash == "" {
				return nil, fmt.Errorf("mailbox %s does not exist on this server; set a new password to create it again", at(b.Name))
			}
			want["@type"], want["name"], want["domainId"], want["externalId"] = "User", b.Name, domID, b.ID
			id, err := a.create(ctx, "Account", want)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", at(b.Name), err)
			}
			if err := m.forward(ctx, a, s, id, b, out); err != nil {
				return nil, fmt.Errorf("%s: %w", at(b.Name), err)
			}
			out.Usage[b.ID] = 0
			out.Changed++
			fmt.Fprintf(log, "Created mailbox %s\n", at(b.Name))
			continue
		}
		used, _ := acc["usedDiskQuota"].(float64)
		out.Usage[b.ID] = int64(used)
		if err := m.forward(ctx, a, s, str(acc, "id"), b, out); err != nil {
			return nil, fmt.Errorf("%s: %w", at(b.Name), err)
		}
		if b.PasswordHash == "" && sameAccount(acc, want) {
			continue
		}
		if err := a.update(ctx, "Account", str(acc, "id"), want); err != nil {
			return nil, fmt.Errorf("%s: %w", at(b.Name), err)
		}
		if b.PasswordHash != "" {
			if err := m.signOut(ctx, a, str(acc, "id")); err != nil {
				return nil, fmt.Errorf("%s: %w", at(b.Name), err)
			}
		}
		out.Changed++
		fmt.Fprintf(log, "Changed mailbox %s\n", at(b.Name))
	}

	// Last, so a domain only opens once everything in it is right.
	want := object{"enable": d.Enabled, "catchAllAddress": nil}
	if d.CatchAll != "" {
		want["catchAllAddress"] = d.CatchAll + "@" + d.Name
	}
	if !same(dom, want) {
		if err := a.update(ctx, "Domain", domID, want); err != nil {
			return nil, err
		}
		out.Changed++
	}
	return out, nil
}

// want is the mailbox as the engine's account, without name and password.
func (b *Mailbox) want(domID string) object {
	aliases := object{}
	for i, n := range b.Aliases {
		aliases[strconv.Itoa(i)] = object{"name": n, "domainId": domID, "enable": true}
	}
	quotas := object{}
	if b.QuotaMB > 0 {
		quotas["maxDiskQuota"] = b.QuotaMB << 20
	}
	perms := inherit
	switch {
	case !b.Enabled:
		perms = disabled
	case b.Forward != nil:
		perms = noRules
	}
	var desc any
	if b.DisplayName != "" {
		desc = b.DisplayName
	}
	return object{"aliases": aliases, "quotas": quotas, "permissions": perms, "description": desc}
}

// signOut ends webmail sessions and apps that signed in with an older
// password: they hold tokens that would go on working.
func (m *Manager) signOut(ctx context.Context, a *api, account string) error {
	grants, err := a.find(ctx, "OAuthGrant", object{"accountId": account}, "accountId")
	if err != nil {
		return err
	}
	for _, g := range grants {
		if str(g, "accountId") != account {
			continue
		}
		if err := a.destroy(ctx, "OAuthGrant", str(g, "id")); err != nil {
			return err
		}
	}
	return nil
}

const forwardRule = "Forwarding set in RootAdmin"

// useOwnList makes the engine run its own list of rules for a mailbox, which
// holds the forwarding and the away message, and not a script somebody wrote.
func (m *Manager) useOwnList(ctx context.Context, a *api) error {
	var g struct {
		List []object `json:"list"`
	}
	if err := a.call(ctx, "SieveScript/get", object{"ids": nil, "properties": []string{"id", "name", "isActive"}}, &g); err != nil {
		return err
	}
	own := ""
	for _, x := range g.List {
		if str(x, "name") == "managed" {
			if x["isActive"] == true {
				return nil
			}
			own = str(x, "id")
		}
	}
	if own == "" {
		return errors.New("the engine has no list of rules for this mailbox")
	}
	return a.call(ctx, "SieveScript/set", object{"onSuccessActivateScript": own}, nil)
}

// forward keeps the mailbox's forwarding rule as the panel has it.
func (m *Manager) forward(ctx context.Context, a *api, s *state, account string, b Mailbox, out *Applied) error {
	if b.Forward == nil && !s.Forwards[b.ID] {
		return nil
	}
	rules, err := a.of(account).get(ctx, "MailRule", nil)
	if err != nil {
		return err
	}
	var ours object
	for _, r := range rules {
		if str(r, "name") == forwardRule {
			ours = r
		}
	}
	if b.Forward == nil {
		if ours != nil {
			if err := a.of(account).destroy(ctx, "MailRule", str(ours, "id")); err != nil {
				return err
			}
			out.Changed++
		}
		delete(s.Forwards, b.ID)
		return m.save(s)
	}
	if !s.Forwards[b.ID] {
		if s.Forwards == nil {
			s.Forwards = map[string]bool{}
		}
		s.Forwards[b.ID] = true
		if err := m.save(s); err != nil {
			return err
		}
	}
	to := object{}
	for _, t := range b.Forward.To {
		to[t] = true
	}
	want := object{"name": forwardRule, "isEnabled": true, "position": 0,
		// Spam stays here, in Junk: passing it on makes others distrust the
		// server.
		"conditions": object{"matchAll": object{}, "matchAny": object{},
			"matchNone": object{"0": object{"@type": "SpamScore", "percent": 50}}},
		"actions": object{"redirect": object{"addresses": to, "keepCopy": b.Forward.Keep}}}
	if ours != nil {
		r, _ := ours["actions"].(object)
		red, _ := r["redirect"].(object)
		have, _ := red["addresses"].(object)
		if len(have) == len(to) && same(ours, want) {
			return m.useOwnList(ctx, a.of(account))
		}
		if err := a.of(account).destroy(ctx, "MailRule", str(ours, "id")); err != nil {
			return err
		}
	}
	out.Changed++
	if _, err = a.of(account).create(ctx, "MailRule", want); err != nil {
		return err
	}
	return m.useOwnList(ctx, a.of(account))
}

// rename gives accounts the names the panel has for them. A name another
// account still holds waits until that one has moved on.
func (m *Manager) rename(ctx context.Context, a *api, d Domain, have map[string]object, out *Applied, log io.Writer) error {
	left := []Mailbox{}
	for _, b := range d.Mailboxes {
		if acc := have[b.ID]; acc != nil && str(acc, "name") != b.Name {
			left = append(left, b)
		}
	}
	for len(left) > 0 {
		var stuck []Mailbox
		for _, b := range left {
			acc := have[b.ID]
			err := a.update(ctx, "Account", str(acc, "id"), object{"name": b.Name})
			if errors.Is(err, errTaken) {
				stuck = append(stuck, b)
				continue
			}
			if err != nil {
				return fmt.Errorf("%s@%s: %w", b.Name, d.Name, err)
			}
			acc["name"] = b.Name
			out.Changed++
			fmt.Fprintf(log, "Renamed a mailbox to %s@%s\n", b.Name, d.Name)
		}
		if len(stuck) == len(left) {
			return fmt.Errorf("%s@%s: %w", stuck[0].Name, d.Name, errTaken)
		}
		left = stuck
	}
	return nil
}

// aliasNames are an account's or a wish's aliases, sorted.
func aliasNames(o object) []string {
	m, _ := o["aliases"].(object)
	names := []string{}
	for _, v := range m {
		if al, ok := v.(object); ok {
			names = append(names, str(al, "name"))
		}
	}
	slices.Sort(names)
	return names
}

// keptAliases returns the account's aliases without those it should lose, or
// nil when it loses none.
func keptAliases(acc, want object) object {
	keep, lost := object{}, false
	names := aliasNames(want)
	m, _ := acc["aliases"].(object)
	for k, v := range m {
		al, _ := v.(object)
		if slices.Contains(names, str(al, "name")) {
			keep[k] = v
		} else {
			lost = true
		}
	}
	if !lost {
		return nil
	}
	return keep
}

func sameAccount(acc, want object) bool {
	quota := func(o object) string {
		q, _ := o["quotas"].(object)
		b, _ := json.Marshal(q["maxDiskQuota"])
		return string(b)
	}
	return slices.Equal(aliasNames(acc), aliasNames(want)) && quota(acc) == quota(want) &&
		same(acc["permissions"], want["permissions"]) && same(acc["description"], want["description"])
}

// Remove deletes a domain and its mailboxes, by id. Others in it stop it, so
// mail nobody asked to delete is never lost with it.
func (m *Manager) Remove(ctx context.Context, name string, mailboxes []string, log io.Writer) (map[string]any, error) {
	if !ValidHost(name) {
		return nil, fmt.Errorf("invalid domain %q", name)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	a, s, err := m.open()
	if err != nil {
		return nil, err
	}
	if name == s.Hostname {
		return nil, errors.New("the mail server's own name cannot be removed")
	}
	dom, err := m.domain(ctx, a, name)
	if err != nil {
		return nil, err
	}
	gone := map[string]any{"domain": name, "removed": true}
	if dom == nil {
		return gone, nil
	}
	id := str(dom, "id")
	accounts, err := a.find(ctx, "Account", object{"domainId": id}, "externalId", "name")
	if err != nil {
		return nil, err
	}
	for _, acc := range accounts {
		if !slices.Contains(mailboxes, str(acc, "externalId")) {
			return nil, fmt.Errorf("%s@%s exists on the server but not in the panel; nothing was deleted", str(acc, "name"), name)
		}
	}
	if err := a.update(ctx, "Domain", id, object{"enable": false, "catchAllAddress": nil}); err != nil {
		return nil, err
	}
	for _, acc := range accounts {
		if err := a.destroy(ctx, "Account", str(acc, "id")); err != nil {
			return nil, err
		}
		fmt.Fprintf(log, "Deleted mailbox %s@%s and its mail\n", str(acc, "name"), name)
	}
	keys, err := a.find(ctx, "DkimSignature", object{"domainId": id}, "selector")
	if err != nil {
		return nil, err
	}
	for _, k := range keys {
		if err := a.destroy(ctx, "DkimSignature", str(k, "id")); err != nil {
			return nil, err
		}
	}
	if err := a.destroy(ctx, "Domain", id); err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "Deleted domain %s\n", name)
	return gone, nil
}
