package edge

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// AdminSocket is where install.sh puts Caddy's admin API. The API has no
// password, and native apps and builds share the server's loopback, so on a
// TCP port any of them could rewrite every site. Only root and Caddy's own
// user can open the socket.
const AdminSocket = "/run/rootadmin-caddy/admin.sock"

const adminListen = "unix/" + AdminSocket + "|0600"

// ParseAdmin splits edge.caddy_admin_url into a base URL and, for
// unix:///path, the socket to dial.
func ParseAdmin(raw string) (base, socket string) {
	if u, err := url.Parse(raw); err == nil && u.Scheme == "unix" {
		return "http://localhost", u.Path
	}
	return strings.TrimRight(raw, "/"), ""
}

func socketTransport(socket string) *http.Transport {
	t := &http.Transport{Proxy: nil, DisableKeepAlives: true}
	if socket != "" {
		t.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socket)
		}
	}
	return t
}

// Lockdown moves the admin API of a Caddy that install.sh set up from its
// TCP port to AdminSocket. New installs start there; this is for servers
// installed before.
type Lockdown struct {
	// Exec runs systemctl; a non-zero exit is an error or a code.
	Exec func(ctx context.Context, name string, args ...string) (string, int, error)
	// Root is prefixed to every path (tests).
	Root string
	// Wait is how long Caddy may take to answer on the socket.
	Wait time.Duration
}

const caddyUnit = "rootadmin-caddy.service"

func (l *Lockdown) path(p string) string { return filepath.Join(l.Root, p) }

// Managed reports whether install.sh set up this server's Caddy.
func (l *Lockdown) Managed() bool {
	_, err := os.Stat(l.path("/etc/systemd/system/" + caddyUnit))
	return err == nil
}

// Run does the move if it is still needed. Caddy restarts once. If it does
// not come back on the socket, everything is put back as it was.
func (l *Lockdown) Run(ctx context.Context) (moved bool, err error) {
	if !l.Managed() {
		return false, nil
	}
	unit, err := os.ReadFile(l.path("/etc/systemd/system/" + caddyUnit))
	if err != nil {
		return false, err
	}
	type change struct {
		path     string
		old, new []byte
	}
	var changes []change
	// Caddy starts from its autosaved configuration, or else from the first.
	for _, p := range []string{"/etc/rootadmin/caddy-initial.json", "/var/lib/rootadmin/caddy/caddy/autosave.json"} {
		p = l.path(p)
		old, err := readRegular(p)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return false, err
		}
		fixed, err := withAdmin(old)
		if err != nil {
			return false, fmt.Errorf("%s: %w", p, err)
		}
		if fixed != nil {
			changes = append(changes, change{p, old, fixed})
		}
	}
	if len(changes) == 0 {
		return false, nil
	}
	dropIn := l.path("/etc/systemd/system/" + caddyUnit + ".d/admin-socket.conf")
	needsDropIn := !bytes.Contains(unit, []byte("RuntimeDirectory=rootadmin-caddy"))

	// From here on, whatever goes wrong is undone, also on shutdown.
	ctx = context.WithoutCancel(ctx)
	if err := l.systemctl(ctx, "stop", caddyUnit); err != nil {
		return false, err
	}
	defer func() {
		if err == nil {
			return
		}
		_, _, _ = l.Exec(ctx, "systemctl", "stop", caddyUnit)
		for _, c := range changes {
			err = errors.Join(err, writeRegular(c.path, c.old))
		}
		if needsDropIn {
			_ = os.Remove(dropIn)
		}
		_, _, _ = l.Exec(ctx, "systemctl", "daemon-reload")
		err = errors.Join(err, l.systemctl(ctx, "start", caddyUnit))
	}()
	for _, c := range changes {
		if err := writeRegular(c.path, c.new); err != nil {
			return false, err
		}
	}
	if needsDropIn {
		if err := os.MkdirAll(filepath.Dir(dropIn), 0o755); err != nil {
			return false, err
		}
		body := "# Written by rootadmin-agent: the folder of Caddy's admin socket.\n[Service]\n" +
			"RuntimeDirectory=rootadmin-caddy\nRuntimeDirectoryMode=0700\n"
		if err := os.WriteFile(dropIn, []byte(body), 0o644); err != nil {
			return false, err
		}
	}
	if err := l.systemctl(ctx, "daemon-reload"); err != nil {
		return false, err
	}
	if err := l.systemctl(ctx, "start", caddyUnit); err != nil {
		return false, err
	}
	if err := l.answers(ctx); err != nil {
		return false, fmt.Errorf("Caddy did not answer on its socket: %w", err)
	}
	return true, nil
}

func (l *Lockdown) systemctl(ctx context.Context, args ...string) error {
	out, code, err := l.Exec(ctx, "systemctl", args...)
	if err != nil || code != 0 {
		return fmt.Errorf("systemctl %s failed (%d): %s", strings.Join(args, " "), code, strings.TrimSpace(out))
	}
	return nil
}

func (l *Lockdown) answers(ctx context.Context) error {
	wait := l.Wait
	if wait == 0 {
		wait = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	c := &http.Client{Timeout: 5 * time.Second, Transport: socketTransport(l.path(AdminSocket))}
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://localhost/config/", nil)
		if err != nil {
			return err
		}
		res, err := c.Do(req)
		if err == nil {
			res.Body.Close()
			if res.StatusCode == http.StatusOK {
				return nil
			}
			err = fmt.Errorf("HTTP %d", res.StatusCode)
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(250 * time.Millisecond):
		}
	}
}

// withAdmin returns cfg with its admin API on the socket, or nil if it is
// there already.
func withAdmin(cfg []byte) ([]byte, error) {
	dec := json.NewDecoder(bytes.NewReader(cfg))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil || m == nil {
		return nil, errors.New("is not a Caddy configuration")
	}
	admin := child(m, "admin")
	if admin["listen"] == adminListen {
		return nil, nil
	}
	admin["listen"] = adminListen
	return json.Marshal(m)
}

// The autosave belongs to Caddy's user, so neither function follows a link.
func readRegular(p string) ([]byte, error) {
	st, err := os.Lstat(p)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file", p)
	}
	return os.ReadFile(p)
}

// writeRegular rewrites the file in place, keeping its owner and mode.
func writeRegular(p string, body []byte) error {
	f, err := os.OpenFile(p, os.O_WRONLY|os.O_TRUNC|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	if _, err := f.Write(body); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
