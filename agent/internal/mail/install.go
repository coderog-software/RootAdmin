package mail

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func (m *Manager) binary(version string) string {
	return filepath.Join(m.BinDir, "stalwart-"+version)
}
func (m *Manager) current() string  { return filepath.Join(m.BinDir, "stalwart") }
func (m *Manager) config() string   { return filepath.Join(m.DataDir, "config.json") }
func (m *Manager) store() string    { return filepath.Join(m.DataDir, "data") }
func (m *Manager) setupEnv() string { return filepath.Join(m.StateDir, "mail-setup.env") }
func (m *Manager) dropIn() string {
	return filepath.Join(m.UnitDir, Unit+".d", "setup.conf")
}

// unit runs the engine as its own user, able to write only its own data.
// The memory limit keeps mail from taking the whole server down.
func (m *Manager) unit() string {
	return `# Written by rootadmin-agent; changes are overwritten.
[Unit]
Description=RootAdmin mail server (Stalwart)
After=network-online.target
Wants=network-online.target

[Service]
User=` + User + `
Group=` + User + `
ExecStart=` + m.current() + ` --config ` + m.config() + `
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
SystemCallArchitectures=native
ReadWritePaths=` + m.store() + `
UMask=0077
MemoryHigh=40%
MemoryMax=50%
LimitNOFILE=65536
TimeoutStopSec=60
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
`
}

// setupConf is a drop-in for the first start only. The engine's setup API
// listens on every address, so the kernel drops all traffic that is not
// from this machine while it is there.
func (m *Manager) setupConf() string {
	return "[Service]\nEnvironmentFile=" + m.setupEnv() + "\nIPAddressDeny=any\nIPAddressAllow=localhost\n"
}

func (m *Manager) engineConfig() []byte {
	b, _ := json.MarshalIndent(object{
		"@type": "RocksDb", "path": m.store(), "blobSize": 4096, "bufferSize": 128 << 20,
		"poolWorkers": nil, "cacheSize": nil,
	}, "", "  ")
	return b
}

// Install sets the mail server up, or brings an existing one to this
// agent's engine version, settings and hostname.
func (m *Manager) Install(ctx context.Context, hostname string, log io.Writer) (*Status, error) {
	if !ValidHost(hostname) || strings.Count(hostname, ".") < 2 {
		return nil, fmt.Errorf("%q is not a mail server name; use one like mail.example.com", hostname)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s, err := m.load()
	if err != nil && !errors.Is(err, ErrNotInstalled) {
		return nil, err
	}
	fresh := s == nil || !s.Configured
	if fresh {
		if s == nil {
			// Only an unfinished setup of our own may be started over.
			if entries, _ := os.ReadDir(m.store()); len(entries) > 0 {
				return nil, fmt.Errorf("%s already holds mail data this agent did not set up; move it away first", m.store())
			}
		}
		_, _, _ = m.Exec(ctx, "systemctl", "stop", "--", Unit)
		if err := portsFree(); err != nil {
			return nil, err
		}
	}
	if err := m.fetch(ctx, log); err != nil {
		return nil, err
	}
	if err := m.files(ctx); err != nil {
		return nil, err
	}
	if fresh {
		if s, err = m.setup(ctx, hostname, log); err != nil {
			return nil, err
		}
	} else if err := m.upgrade(ctx, s, log); err != nil {
		return nil, err
	}
	a := newAPI(Addr, s.User, s.Secret)
	fmt.Fprintln(log, "Checking settings")
	restart, err := m.settings(ctx, a, hostname)
	if err != nil {
		return nil, err
	}
	if s.Hostname != hostname {
		s.Hostname, s.CertSum = hostname, ""
		if err := m.save(s); err != nil {
			return nil, err
		}
	}
	if restart {
		if err := m.run(ctx, "systemctl", "restart", "--", Unit); err != nil {
			return nil, err
		}
		if err := m.ready(ctx, a); err != nil {
			return nil, err
		}
	}
	if !s.Configured || s.Off {
		s.Configured, s.Off = true, false
		if err := m.save(s); err != nil {
			return nil, err
		}
	}
	if err := m.syncCertificate(ctx, a, s); err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "The mail server is running as %s\n", hostname)
	return &Status{Installed: true, Running: true, Hostname: hostname, Version: s.Version, Latest: Version}, nil
}

// fetch downloads this version's binary once and checks it.
func (m *Manager) fetch(ctx context.Context, log io.Writer) error {
	bin := m.binary(Version)
	if _, err := os.Stat(bin); err == nil {
		return nil
	}
	rel, ok := releases[m.Arch]
	if !ok {
		return fmt.Errorf("the mail server is not available for %s", m.Arch)
	}
	if err := os.MkdirAll(m.BinDir, 0o755); err != nil {
		return err
	}
	base := m.Base
	if base == "" {
		base = officialBase
	}
	url := base + "/v" + Version + "/" + rel.file
	fmt.Fprintf(log, "Downloading Stalwart %s\n", Version)
	tmp, err := os.CreateTemp(m.BinDir, ".download-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	get := m.Download
	if get == nil {
		get = download
	}
	sum, err := get(ctx, url, tmp)
	if err != nil {
		return fmt.Errorf("download the mail server: %w", err)
	}
	if sum != rel.sum {
		return errors.New("the mail server download does not match its checksum")
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		return err
	}
	return unpack(tmp, bin)
}

// unpack writes the archive's one file, the binary, to dst.
func unpack(r io.Reader, dst string) error {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return errors.New("the mail server archive holds no binary")
		}
		if err != nil {
			return err
		}
		if h.Typeflag != tar.TypeReg || filepath.Base(h.Name) != "stalwart" {
			continue
		}
		out, err := os.CreateTemp(filepath.Dir(dst), ".unpack-*")
		if err != nil {
			return err
		}
		defer os.Remove(out.Name())
		_, err = io.Copy(out, io.LimitReader(tr, 1<<30))
		if err := errors.Join(err, out.Chmod(0o755), out.Close()); err != nil {
			return err
		}
		return os.Rename(out.Name(), dst)
	}
}

func download(ctx context.Context, url string, w io.Writer) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	res, err := (&http.Client{Timeout: 10 * time.Minute}).Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("HTTP %d", res.StatusCode)
	}
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(w, h), io.LimitReader(res.Body, 300<<20)); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// files makes the user, the folders, the engine's config and the unit.
func (m *Manager) files(ctx context.Context) error {
	if _, code, err := m.Exec(ctx, "id", "-u", User); err != nil || code != 0 {
		if err := m.run(ctx, "useradd", "--system", "--home-dir", "/nonexistent", "--no-create-home",
			"--shell", "/usr/sbin/nologin", "--user-group", User); err != nil {
			return err
		}
	}
	if err := errors.Join(os.MkdirAll(m.DataDir, 0o711), os.MkdirAll(m.store(), 0o700)); err != nil {
		return err
	}
	chown := m.Chown
	if chown == nil {
		chown = chownUser
	}
	if err := chown(m.store()); err != nil {
		return err
	}
	if err := writeFile(m.config(), m.engineConfig(), 0o644); err != nil {
		return err
	}
	return writeFile(filepath.Join(m.UnitDir, Unit), []byte(m.unit()), 0o644)
}

func chownUser(path string) error {
	u, err := user.Lookup(User)
	if err != nil {
		return err
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(u.Gid)
	return os.Lchown(path, uid, gid)
}

func (m *Manager) point(version string) error {
	tmp := m.current() + ".new"
	_ = os.Remove(tmp)
	if err := os.Symlink(m.binary(version), tmp); err != nil {
		return err
	}
	return os.Rename(tmp, m.current())
}

func (m *Manager) restart(ctx context.Context) error {
	if err := m.run(ctx, "systemctl", "daemon-reload"); err != nil {
		return err
	}
	if err := m.run(ctx, "systemctl", "enable", "--", Unit); err != nil {
		return err
	}
	return m.run(ctx, "systemctl", "restart", "--", Unit)
}

// setup starts the engine once in its recovery mode, closed to the network,
// and gives it an admin and its ports. Then it starts for real.
func (m *Manager) setup(ctx context.Context, hostname string, log io.Writer) (*state, error) {
	fmt.Fprintln(log, "Setting up")
	s := &state{Hostname: hostname, Version: Version, User: "ra-" + randomHex(6) + "@" + hostname, Secret: randomHex(32)}
	if err := m.save(s); err != nil {
		return nil, err
	}
	// An earlier try that did not finish leaves nothing worth keeping.
	entries, err := os.ReadDir(m.store())
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		if err := os.RemoveAll(filepath.Join(m.store(), e.Name())); err != nil {
			return nil, err
		}
	}
	if err := m.point(Version); err != nil {
		return nil, err
	}
	once := randomHex(32)
	env := "STALWART_RECOVERY_ADMIN=setup:" + once + "\nSTALWART_RECOVERY_MODE=1\nSTALWART_RECOVERY_MODE_PORT=" + setupPort + "\n"
	if err := errors.Join(
		os.MkdirAll(filepath.Dir(m.dropIn()), 0o755),
		writeFile(m.setupEnv(), []byte(env), 0o600)); err != nil {
		return nil, err
	}
	clean := func() {
		os.Remove(m.setupEnv())
		os.Remove(m.dropIn())
		os.Remove(filepath.Dir(m.dropIn()))
	}
	defer clean()
	if err := writeFile(m.dropIn(), []byte(m.setupConf()), 0o644); err != nil {
		return nil, err
	}
	if err := m.restart(ctx); err != nil {
		return nil, err
	}
	// From here on a failure must not leave the setup API running.
	fail := func(err error) (*state, error) {
		stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
		defer cancel()
		_, _, _ = m.Exec(stopCtx, "systemctl", "disable", "--now", "--", Unit)
		return nil, err
	}
	a := newAPI("127.0.0.1:"+setupPort, "setup", once)
	if err := m.ready(ctx, a); err != nil {
		return fail(err)
	}
	if err := m.first(ctx, a, s); err != nil {
		return fail(err)
	}
	clean()
	if err := m.restart(ctx); err != nil {
		return fail(err)
	}
	if err := m.ready(ctx, newAPI(Addr, s.User, s.Secret)); err != nil {
		return fail(err)
	}
	return s, nil
}

// first gives an empty engine what it needs to start by itself.
func (m *Manager) first(ctx context.Context, a *api, s *state) error {
	manual := object{"@type": "Manual"}
	// The server's own name is the domain bounces come from. It has no mailboxes.
	id, err := a.create(ctx, "Domain", object{"name": s.Hostname, "dkimManagement": manual,
		"dnsManagement": manual, "certificateManagement": manual})
	if err != nil {
		return err
	}
	if err := a.update(ctx, "SystemSettings", "singleton",
		object{"defaultHostname": s.Hostname, "defaultDomainId": id}); err != nil {
		return err
	}
	name, _, _ := strings.Cut(s.User, "@")
	if _, err := a.create(ctx, "Account", object{"@type": "User", "name": name, "domainId": id,
		"description": "RootAdmin agent", "roles": object{"@type": "Admin"},
		"credentials": object{"0": object{"@type": "Password", "secret": s.Secret}}}); err != nil {
		return err
	}
	for _, l := range listeners {
		if _, err := a.create(ctx, "NetworkListener", l); err != nil {
			return err
		}
	}
	// Logs go to the journal through standard output.
	if _, err := a.create(ctx, "Tracer", object{"@type": "Stdout", "enable": true, "level": "info",
		"ansi": false, "multiline": false, "lossy": false}); err != nil {
		return err
	}
	return m.webOff(ctx, a)
}

func listener(name string, port int, protocol string, implicit bool) object {
	return object{"name": name, "bind": object{"[::]:" + strconv.Itoa(port): true},
		"protocol": protocol, "useTls": true, "implicitTls": implicit}
}

// listeners are all the engine's ports. Signing in always needs TLS. Its web
// API (JMAP, calendars, administration) stays on loopback.
var listeners = []object{
	{"name": "http", "bind": object{Addr: true}, "protocol": "http", "useTls": false, "implicitTls": false},
	listener("smtp", 25, "smtp", false),
	listener("submission", 587, "smtp", false),
	listener("submissions", 465, "smtp", true),
	listener("imaps", 993, "imap", true),
	listener("pop3s", 995, "pop3", true),
}

// webOff turns off the engine's own web interface, which it would download
// from the internet at start.
func (m *Manager) webOff(ctx context.Context, a *api) error {
	apps, err := a.get(ctx, "Application", nil)
	if err != nil {
		return err
	}
	for _, app := range apps {
		if app["enable"] == true {
			if err := a.update(ctx, "Application", str(app, "id"), object{"enable": false}); err != nil {
				return err
			}
		}
	}
	return nil
}

// upgrade moves a running engine to this agent's version, and back to the
// old one when the new one does not start.
func (m *Manager) upgrade(ctx context.Context, s *state, log io.Writer) error {
	a := newAPI(Addr, s.User, s.Secret)
	if s.Version == Version {
		if err := m.run(ctx, "systemctl", "daemon-reload"); err != nil {
			return err
		}
		if !m.active(ctx) {
			if err := m.restart(ctx); err != nil {
				return err
			}
		}
		return m.ready(ctx, a)
	}
	fmt.Fprintf(log, "Updating Stalwart %s to %s\n", s.Version, Version)
	if err := m.point(Version); err != nil {
		return err
	}
	err := m.restart(ctx)
	if err == nil {
		err = m.ready(ctx, a)
	}
	if err != nil {
		fmt.Fprintf(log, "The new version did not start; going back to %s\n", s.Version)
		back, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Minute)
		defer cancel()
		if berr := errors.Join(m.point(s.Version), m.restart(back), m.ready(back, a)); berr != nil {
			return fmt.Errorf("the update failed (%w), and so did going back: %v", err, berr)
		}
		return fmt.Errorf("the update failed and version %s runs again: %w", s.Version, err)
	}
	old := s.Version
	s.Version = Version
	if err := m.save(s); err != nil {
		return err
	}
	return os.Remove(m.binary(old))
}

const hostedRole = "RootAdmin hosted mailbox"

// Customers share one engine, so a hosted mailbox may not see when others
// are busy or give them access to its folders.
var hostedOff = object{"jmapPrincipalGetAvailability": true, "davCalFreeBusyQuery": true, "imapAclSet": true,
	"davPrincipalAcl": true, "davFileAcl": true, "davCardAcl": true, "davCalAcl": true}

func always(value string) object { return object{"match": object{}, "else": value} }

func rate(count int, per time.Duration) object {
	return object{"count": count, "period": per.Milliseconds()}
}

var throttles = []object{
	{"description": "Sender IP throttle", "enable": true, "key": object{"remoteIp": true},
		"match": always("true"), "rate": rate(30, time.Second)},
	// The engine's default of 25 an hour would refuse mail from large senders.
	{"description": "Sender address to recipient throttle", "enable": true,
		"key": object{"senderDomain": true, "rcpt": true}, "match": always("true"), "rate": rate(1000, time.Hour)},
	// A stolen password can send this much at most.
	{"description": "RootAdmin: sending per mailbox", "enable": true, "key": object{"authenticatedAs": true},
		"match": always("!is_empty(authenticated_as)"), "rate": rate(300, time.Hour)},
}

// settings brings the engine's settings to ours. It reports whether the
// engine must restart for them.
func (m *Manager) settings(ctx context.Context, a *api, hostname string) (restart bool, err error) {
	singles := []struct {
		kind    string
		want    object
		restart bool
	}{
		{"Sharing", object{"allowDirectoryQueries": false, "maxShares": 1, "listMailingLists": false}, false},
		// Tables of who owns which address, tens of MB from GitHub every day.
		{"Asn", object{"@type": "Disabled"}, true},
		// Do not tell signed-in people which addresses other customers have.
		{"MtaExtensions", object{"vrfy": always("false"), "expn": always("false")}, true},
		// The engine blocks addresses that guess passwords, for good by
		// default: an office with one wrong password would stay locked out.
		{"Security", object{"authBanPeriod": time.Hour.Milliseconds(), "abuseBanPeriod": (24 * time.Hour).Milliseconds(),
			"loiterBanPeriod": time.Hour.Milliseconds(), "scanBanPeriod": (24 * time.Hour).Milliseconds()}, true},
	}
	for _, x := range singles {
		have, err := a.singleton(ctx, x.kind)
		if err != nil {
			return false, err
		}
		if !same(have, x.want) {
			if err := a.update(ctx, x.kind, "singleton", x.want); err != nil {
				return false, err
			}
			restart = restart || x.restart
		}
	}
	if err := m.webOff(ctx, a); err != nil {
		return false, err
	}

	have, err := a.get(ctx, "MtaInboundThrottle", nil)
	if err != nil {
		return false, err
	}
	for _, want := range throttles {
		var cur object
		for _, t := range have {
			if str(t, "description") == str(want, "description") {
				cur = t
			}
		}
		if cur == nil {
			_, err = a.create(ctx, "MtaInboundThrottle", want)
		} else if !same(cur, want) {
			err = a.update(ctx, "MtaInboundThrottle", str(cur, "id"), want)
		} else {
			continue
		}
		if err != nil {
			return false, err
		}
		restart = true
	}

	changed, err := m.role(ctx, a)
	if err != nil {
		return false, err
	}
	restart = restart || changed

	sys, err := a.singleton(ctx, "SystemSettings")
	if err != nil {
		return false, err
	}
	if str(sys, "defaultHostname") != hostname {
		dom, err := m.domain(ctx, a, hostname)
		if err != nil {
			return false, err
		}
		id := str(dom, "id")
		if dom == nil {
			manual := object{"@type": "Manual"}
			if id, err = a.create(ctx, "Domain", object{"name": hostname, "dkimManagement": manual,
				"dnsManagement": manual, "certificateManagement": manual}); err != nil {
				return false, err
			}
		} else if n, err := a.find(ctx, "Account", object{"domainId": id}, "name"); err != nil {
			return false, err
		} else if hasMailbox(n) {
			return false, fmt.Errorf("%s has mailboxes, so it cannot be the mail server's name", hostname)
		}
		if err := a.update(ctx, "SystemSettings", "singleton",
			object{"defaultHostname": hostname, "defaultDomainId": id}); err != nil {
			return false, err
		}
		restart = true
	}
	return restart, nil
}

// hasMailbox: is there an account that is not the agent's own?
func hasMailbox(accounts []object) bool {
	for _, a := range accounts {
		if !strings.HasPrefix(str(a, "name"), "ra-") {
			return true
		}
	}
	return false
}

// role makes the restricted role the default for mailboxes.
func (m *Manager) role(ctx context.Context, a *api) (bool, error) {
	roles, err := a.get(ctx, "Role", nil)
	if err != nil {
		return false, err
	}
	base, hosted := "", object(nil)
	for _, r := range roles {
		switch str(r, "description") {
		case "User":
			base = str(r, "id")
		case hostedRole:
			hosted = r
		}
	}
	if base == "" {
		return false, errors.New("the mail server has no User role")
	}
	want := object{"description": hostedRole, "roleIds": object{base: true},
		"enabledPermissions": object{}, "disabledPermissions": hostedOff}
	changed := false
	id := str(hosted, "id")
	if hosted == nil {
		if id, err = a.create(ctx, "Role", want); err != nil {
			return false, err
		}
		changed = true
	} else if !same(hosted, want) {
		if err := a.update(ctx, "Role", id, want); err != nil {
			return false, err
		}
		changed = true
	}
	auth, err := a.singleton(ctx, "Authentication")
	if err != nil {
		return false, err
	}
	def, _ := auth["defaultUserRoleIds"].(object)
	if len(def) != 1 || def[id] != true {
		if err := a.update(ctx, "Authentication", "singleton", object{"defaultUserRoleIds": object{id: true}}); err != nil {
			return false, err
		}
		changed = true
	}
	return changed, nil
}
