// Package config loads and validates the agent configuration.
package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Config is the agent's on-disk configuration (default /etc/rootadmin/agent.json).
type Config struct {
	// ControlPlaneURL is where the agent dials out to. The agent never
	// listens on a network port; all traffic is outbound.
	ControlPlaneURL string `json:"control_plane_url"`
	// FallbackURLs are other panels sharing the same database (M16). When the
	// current panel cannot be reached, the agent tries the next one.
	FallbackURLs []string `json:"fallback_urls,omitempty"`
	// DataDir holds the agent credential. Mode 0700.
	DataDir string `json:"data_dir"`
	// AllowedServices are the systemd units the control plane may restart.
	// Anything not listed is refused by the agent, whatever the panel asks.
	AllowedServices []string `json:"allowed_services,omitempty"`
	// Edge turns on domain routing through a local Caddy. Off when absent.
	Edge *Edge `json:"edge,omitempty"`
	// Builds lets the panel clone repos and run docker build here. Off when absent.
	Builds *Builds `json:"builds,omitempty"`
	// Firewall lets the panel manage ufw rules here (module M15). Off when absent.
	// SSH stays open whatever the panel asks.
	Firewall *Firewall `json:"firewall,omitempty"`
	// Fleet lets the panel join this server to the WireGuard mesh and the
	// private image registry (module M16). Off when absent.
	Fleet *Fleet `json:"fleet,omitempty"`
	// Docker lets the panel install Docker here on demand (module M19).
	// Off when absent; the native installer turns it on.
	Docker *Docker `json:"docker,omitempty"`
	// Native lets the panel build and run projects without Docker (M19):
	// static sites through Caddy, Node apps as systemd services. Off when absent.
	Native *Native `json:"native,omitempty"`
	// Mail lets the panel run a mail server here (module M21). Off when
	// absent; the installer allows it, and nothing is installed until asked.
	Mail *Mail `json:"mail,omitempty"`
	// Updates controls updates from the panel. On when absent: the panel can
	// only name a newer official release, which the agent fetches itself.
	Updates *Updates `json:"updates,omitempty"`
}

// releaseKey is one base64 word: it is also passed to rootadmin-update.
var releaseKey = regexp.MustCompile(`^[A-Za-z0-9+/]{100,200}={0,2}$`)

// Updates configures updates of this agent (and of the panel on its own server).
type Updates struct {
	// Disabled turns updates from the panel off.
	Disabled bool `json:"disabled,omitempty"`
	// DownloadBase is a mirror laid out as <base>/v<version>/<file>.
	DownloadBase string `json:"download_base,omitempty"`
	// ReleaseKeys replace the built-in keys that releases must be signed
	// with, for people who build and sign their own.
	ReleaseKeys []string `json:"release_keys,omitempty"`
}

// UpdatesEnabled reports whether the panel may start updates here.
func (c *Config) UpdatesEnabled() bool { return c.Updates == nil || !c.Updates.Disabled }

// UpdateBase is the release mirror, or "" for the official one.
func (c *Config) UpdateBase() string {
	if c.Updates == nil {
		return ""
	}
	return c.Updates.DownloadBase
}

// UpdateKeys are the keys releases must be signed with; empty means the built-in ones.
func (c *Config) UpdateKeys() []string {
	if c.Updates == nil {
		return nil
	}
	return c.Updates.ReleaseKeys
}

// Native configures native (Docker-free) projects.
type Native struct {
	Enabled bool `json:"enabled"`
	// SitesDir holds project releases and data. Default /var/lib/rootadmin/sites.
	SitesDir string `json:"sites_dir,omitempty"`
}

// NativeEnabled reports whether projects may build and run natively here.
func (c *Config) NativeEnabled() bool { return c.Native != nil && c.Native.Enabled }

// SitesDir is where native projects live.
func (c *Config) SitesDir() string {
	if c.Native != nil && c.Native.SitesDir != "" {
		return c.Native.SitesDir
	}
	return "/var/lib/rootadmin/sites"
}

// Docker configures Docker management.
type Docker struct {
	// Manage allows the docker.install job (the distribution's docker.io).
	Manage bool `json:"manage"`
}

// DockerManaged reports whether the panel may install Docker here.
func (c *Config) DockerManaged() bool { return c.Docker != nil && c.Docker.Manage }

// Mail configures the mail server (module M21).
type Mail struct {
	// Manage allows the mail.* jobs.
	Manage bool `json:"manage"`
	// DownloadBase is a mirror laid out as <base>/v<version>/<file>.
	DownloadBase string `json:"download_base,omitempty"`
	// WebmailBase is a mirror for the webmail, laid out as <base>/<version>/<file>.
	WebmailBase string `json:"webmail_base,omitempty"`
	// CaddyDir is Caddy's data folder, whose certificate for the mail
	// server's name is used. Default /var/lib/rootadmin/caddy/caddy.
	CaddyDir string `json:"caddy_dir,omitempty"`
}

// MailManaged reports whether the panel may run a mail server here. It needs
// the edge: Caddy gets the certificate.
func (c *Config) MailManaged() bool { return c.Mail != nil && c.Mail.Manage && c.Edge != nil }

// CaddyDir is where Caddy keeps its data.
func (c *Config) CaddyDir() string {
	if c.Mail != nil && c.Mail.CaddyDir != "" {
		return c.Mail.CaddyDir
	}
	return "/var/lib/rootadmin/caddy/caddy"
}

// Fleet configures multi-server projects.
type Fleet struct {
	Enabled bool `json:"enabled"`
}

// FleetEnabled reports whether this server may join the mesh.
func (c *Config) FleetEnabled() bool { return c.Fleet != nil && c.Fleet.Enabled }

// Firewall configures panel-managed ufw rules.
type Firewall struct {
	Enabled bool `json:"enabled"`
}

// FirewallEnabled reports whether the panel may change firewall rules here.
func (c *Config) FirewallEnabled() bool { return c.Firewall != nil && c.Firewall.Enabled }

// Builds configures Git and Docker builds on this server (module M7).
type Builds struct {
	Enabled bool `json:"enabled"`
	// WorkDir holds temporary checkouts. Default <data_dir>/builds.
	WorkDir string `json:"work_dir,omitempty"`
}

// BuildsEnabled reports whether this server accepts build jobs.
func (c *Config) BuildsEnabled() bool { return c.Builds != nil && c.Builds.Enabled }

// BuildDir is where checkouts go.
func (c *Config) BuildDir() string {
	if c.Builds != nil && c.Builds.WorkDir != "" {
		return c.Builds.WorkDir
	}
	return filepath.Join(c.DataDir, "builds")
}

// Edge configures the local Caddy that serves the server's domains.
type Edge struct {
	// CaddyAdminURL is Caddy's admin API: a unix:///path socket (best, as
	// other programs on this server cannot open it), or on loopback, so the
	// agent never sends configuration over the network.
	CaddyAdminURL string `json:"caddy_admin_url"`
	// TLSAddr is where the agent dials to inspect the certificate Caddy
	// serves for a domain. Default 127.0.0.1:443.
	TLSAddr string `json:"tls_addr,omitempty"`
	// AccessLogAddr is the loopback TCP address where the agent receives
	// Caddy's access log, for request stats and analytics (M11). Default
	// 127.0.0.1:2021; "off" disables request logging.
	AccessLogAddr string `json:"access_log_addr,omitempty"`
	// WakeAddr is the loopback address of the agent's wake page: requests to
	// a sleeping project land there and wake it (M16). Default
	// 127.0.0.1:2022; "off" disables scale to zero on this server.
	WakeAddr string `json:"wake_addr,omitempty"`
	// LocalRoutes are domains this server always serves, whatever the panel
	// sends, such as the panel's own address on the server it is installed
	// on (M19). Upstreams must be on loopback.
	LocalRoutes []LocalRoute `json:"local_routes,omitempty"`
}

// LocalRoute sends one domain to a loopback port.
type LocalRoute struct {
	Host     string `json:"host"`
	Upstream string `json:"upstream"`
}

// Wake returns where the wake page listens, or "" when off.
func (e *Edge) Wake() string {
	switch e.WakeAddr {
	case "off":
		return ""
	case "":
		return "127.0.0.1:2022"
	}
	return e.WakeAddr
}

// AccessLog returns where Caddy should send access logs, or "" when off.
func (e *Edge) AccessLog() string {
	switch e.AccessLogAddr {
	case "off":
		return ""
	case "":
		return "127.0.0.1:2021"
	}
	return e.AccessLogAddr
}

// ServiceName matches systemd unit names: no paths, spaces or leading dashes.
var ServiceName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9@._-]{0,99}$`)

// Load reads and validates a config file. It refuses files that other
// users can write to, because the agent runs with elevated privileges.
func Load(path string) (*Config, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.Mode().Perm()&0o022 != 0 {
		return nil, fmt.Errorf("config %s is writable by group or others; run: chmod 600 %s", path, path)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var c Config
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}
	if c.DataDir == "" {
		c.DataDir = "/var/lib/rootadmin"
	}
	return &c, c.Validate()
}

// PanelIsLocal reports whether the agent's panel runs on this server.
func (c *Config) PanelIsLocal() bool {
	u, err := url.Parse(c.ControlPlaneURL)
	return err == nil && isLoopback(u.Hostname())
}

// Validate checks the config. HTTPS is required except for local development.
func (c *Config) Validate() error {
	if c.ControlPlaneURL == "" {
		return errors.New("control_plane_url is required")
	}
	if len(c.FallbackURLs) > 9 {
		return errors.New("fallback_urls: at most 9")
	}
	for i, raw := range append([]string{c.ControlPlaneURL}, c.FallbackURLs...) {
		name := "control_plane_url"
		if i > 0 {
			name = "fallback_urls"
		}
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" {
			return fmt.Errorf("%s %q is not a valid URL", name, raw)
		}
		local := u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"
		if u.Scheme != "https" && !(u.Scheme == "http" && local) {
			return fmt.Errorf("%s must use https (got %q)", name, u.Scheme)
		}
		if u.User != nil {
			return fmt.Errorf("%s must not contain credentials", name)
		}
	}
	if c.Edge != nil {
		if err := c.Edge.validate(); err != nil {
			return err
		}
	}
	if c.Native != nil && c.Native.SitesDir != "" && !filepath.IsAbs(c.Native.SitesDir) {
		return errors.New("native.sites_dir must be an absolute path")
	}
	if c.Builds != nil && c.Builds.WorkDir != "" && !filepath.IsAbs(c.Builds.WorkDir) {
		return errors.New("builds.work_dir must be an absolute path")
	}
	if base := c.UpdateBase(); base != "" && !validMirror(base) {
		return fmt.Errorf("updates.download_base %q must be an https URL", base)
	}
	if c.Mail != nil {
		if base := c.Mail.DownloadBase; base != "" && !validMirror(base) {
			return fmt.Errorf("mail.download_base %q must be an https URL", base)
		}
		if base := c.Mail.WebmailBase; base != "" && !validMirror(base) {
			return fmt.Errorf("mail.webmail_base %q must be an https URL", base)
		}
		if c.Mail.CaddyDir != "" && !filepath.IsAbs(c.Mail.CaddyDir) {
			return errors.New("mail.caddy_dir must be an absolute path")
		}
	}
	for _, k := range c.UpdateKeys() {
		if !releaseKey.MatchString(k) {
			return errors.New("updates.release_keys: each key is the base64 of a P-256 public key")
		}
	}
	for _, s := range c.AllowedServices {
		if !ServiceName.MatchString(s) {
			return fmt.Errorf("allowed_services: %q is not a valid systemd unit name", s)
		}
	}
	return nil
}

func validMirror(base string) bool {
	u, err := url.Parse(base)
	return err == nil && u.Host != "" && u.User == nil &&
		(u.Scheme == "https" || (u.Scheme == "http" && isLoopback(u.Hostname())))
}

func (e *Edge) validate() error {
	u, err := url.Parse(e.CaddyAdminURL)
	if err == nil && u.Scheme == "unix" {
		if u.Host != "" || !filepath.IsAbs(u.Path) || filepath.Clean(u.Path) != u.Path || u.RawQuery != "" {
			return fmt.Errorf("edge.caddy_admin_url %q must look like unix:///run/rootadmin-caddy/admin.sock", e.CaddyAdminURL)
		}
	} else if err != nil || u.Scheme != "http" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" {
		return fmt.Errorf("edge.caddy_admin_url %q must look like http://127.0.0.1:2019", e.CaddyAdminURL)
	} else if !isLoopback(u.Hostname()) {
		return errors.New("edge.caddy_admin_url must be on loopback (127.0.0.1, ::1 or localhost)")
	}
	if a := e.AccessLog(); a != "" {
		host, _, err := net.SplitHostPort(a)
		if err != nil || !isLoopback(host) {
			return fmt.Errorf("edge.access_log_addr %q must be a loopback host:port or \"off\"", a)
		}
	}
	if a := e.Wake(); a != "" {
		host, _, err := net.SplitHostPort(a)
		if err != nil || !isLoopback(host) {
			return fmt.Errorf("edge.wake_addr %q must be a loopback host:port or \"off\"", a)
		}
	}
	for _, r := range e.LocalRoutes {
		if !validHost(r.Host) {
			return fmt.Errorf("edge.local_routes: %q is not a domain name", r.Host)
		}
		host, port, err := net.SplitHostPort(r.Upstream)
		if err != nil || port == "" || !isLoopback(host) {
			return fmt.Errorf("edge.local_routes: upstream %q must be a loopback host:port", r.Upstream)
		}
	}
	if e.TLSAddr != "" {
		host, _, err := net.SplitHostPort(e.TLSAddr)
		if err != nil || !isLoopback(host) {
			return fmt.Errorf("edge.tls_addr %q must be a loopback host:port", e.TLSAddr)
		}
	}
	return nil
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// AllowsService reports whether the control plane may restart a unit.
func (c *Config) AllowsService(name string) bool {
	return slices.Contains(c.AllowedServices, name)
}

// Save writes the config with mode 0600, creating its directory if needed.
func (c *Config) Save(path string) error {
	if err := c.Validate(); err != nil {
		return err
	}
	return writePrivateJSON(path, c)
}

// Credentials is the agent's identity, issued at enrollment.
type Credentials struct {
	ServerID string `json:"server_id"`
	Token    string `json:"token"`
	// MTLSURL and PanelPin are set once the panel pinned this agent's client
	// certificate (M15). Then every request goes over mutual TLS to MTLSURL,
	// and only a panel presenting the key with this pin (sha256 of SPKI) is trusted.
	MTLSURL  string `json:"mtls_url,omitempty"`
	PanelPin string `json:"panel_pin,omitempty"`
}

// CredentialsPath is where the credential lives inside DataDir.
func (c *Config) CredentialsPath() string {
	return filepath.Join(c.DataDir, "credentials.json")
}

// LoadCredentials reads the credential, refusing files other users can read.
func (c *Config) LoadCredentials() (*Credentials, error) {
	p := c.CredentialsPath()
	info, err := os.Stat(p)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, errors.New("not enrolled yet: run rootadmin-agent enroll --url <panel> --code <code>")
		}
		return nil, err
	}
	if info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("%s must only be readable by its owner; run: chmod 600 %s", p, p)
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return nil, err
	}
	var cr Credentials
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cr); err != nil {
		return nil, fmt.Errorf("parse %s: %w", p, err)
	}
	if cr.ServerID == "" || cr.Token == "" {
		return nil, fmt.Errorf("%s is incomplete; enroll again", p)
	}
	return &cr, nil
}

// SaveCredentials stores the credential with mode 0600 in a 0700 directory.
func (c *Config) SaveCredentials(cr *Credentials) error {
	if err := os.MkdirAll(c.DataDir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(c.DataDir, 0o700); err != nil {
		return err
	}
	return writePrivateJSON(c.CredentialsPath(), cr)
}

// writePrivateJSON writes atomically (temp file + rename) with mode 0600.
func writePrivateJSON(path string, v any) error {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(append(raw, '\n')); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// validHost accepts lower-case DNS names such as panel.example.com.
func validHost(h string) bool {
	if len(h) == 0 || len(h) > 253 || !strings.Contains(h, ".") {
		return false
	}
	for _, label := range strings.Split(h, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return false
			}
		}
	}
	return true
}
