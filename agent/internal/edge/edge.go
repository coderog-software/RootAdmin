// Package edge drives a local Caddy through its admin API. The panel sends
// the full set of domains for this server; the agent writes them as one
// Caddy HTTP server named "rootadmin" and leaves the rest of the Caddy
// config alone. Caddy obtains and renews the certificates itself.
package edge

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// ServerName is the Caddy HTTP server the agent owns. Nothing else is touched.
const ServerName = "rootadmin"

// MaxRoutes bounds one apply, to keep the config and the request small.
const MaxRoutes = 1000

// MaxUpstreams bounds the copies one route balances over.
const MaxUpstreams = 10

var healthPath = regexp.MustCompile(`^/[A-Za-z0-9._~/%-]{0,200}$`)

const maxBody = 8 << 20

// Route sends one hostname to one upstream, or balances over several.
type Route struct {
	Host     string `json:"host"`
	Upstream string `json:"upstream"`
	// Upstreams, when set, are copies of the same app (module M16). Caddy
	// spreads requests over them and skips copies that fail health checks.
	// Upstream is then the first of them.
	Upstreams []string `json:"upstreams,omitempty"`
	// HealthPath is checked on each copy every 10 seconds when set.
	HealthPath string `json:"health_path,omitempty"`
	// Protect adds request filtering in front of the upstream (module M15).
	Protect *Protection `json:"protect,omitempty"`
	// Sleeping sends the host to the agent's wake page instead of the app,
	// whose containers are stopped (scale to zero, module M16).
	Sleeping bool `json:"sleeping,omitempty"`
	// Suspended answers every request with a fixed "unavailable" page and
	// reaches no app: the hosting customer is suspended (module M17).
	Suspended bool `json:"suspended,omitempty"`
	// Mail is the mail server's name (M21): Caddy only gets its certificate
	// and answers with a fixed line. The mail server itself is not reachable
	// through it. Upstream is empty then.
	Mail bool `json:"mail,omitempty"`
	// Webmail serves the web client on the mail server's name and passes its
	// requests on to the mail server's API.
	Webmail bool `json:"webmail,omitempty"`
	// MailKey proves to the mail server that a request came through Caddy.
	// Set by the agent only, together with Root.
	MailKey string `json:"-"`
	// Root serves files from this folder instead of proxying: a native
	// static site (M19). Set by the agent only, never by the panel.
	Root string `json:"-"`
	// PHPRoot sends .php requests to the upstream over FastCGI with this
	// document root, and serves other files from Root: a native PHP site
	// (M19). Set by the agent only.
	PHPRoot string `json:"-"`
}

var hostname = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

// ValidHost matches lower-case DNS names with at least two labels. No
// wildcards and no IP addresses.
func ValidHost(h string) bool {
	return len(h) >= 4 && len(h) <= 253 && hostname.MatchString(h) && net.ParseIP(h) == nil
}

// ValidUpstream allows only this machine or a private network, so the edge
// can never be used as an open proxy to the internet. The panel checks the
// same rule; the agent checks again because it does not trust the panel.
func ValidUpstream(u string) bool {
	host, port, err := net.SplitHostPort(u)
	if err != nil {
		return false
	}
	p, err := strconv.Atoi(port)
	if err != nil || p < 1 || p > 65535 || strconv.Itoa(p) != port {
		return false
	}
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	if ip.IsLoopback() {
		return true
	}
	return ip.To4() != nil && ip.IsPrivate()
}

// Validate checks a route set before anything is sent to Caddy.
func Validate(routes []Route) error {
	if len(routes) > MaxRoutes {
		return fmt.Errorf("too many routes (%d, max %d)", len(routes), MaxRoutes)
	}
	seen := map[string]bool{}
	for _, r := range routes {
		if !ValidHost(r.Host) {
			return fmt.Errorf("invalid hostname %q", r.Host)
		}
		if r.Webmail && !r.Mail {
			return fmt.Errorf("%s: only a mail server name has webmail", r.Host)
		}
		if r.Mail {
			if r.Upstream != "" || len(r.Upstreams) > 0 {
				return fmt.Errorf("%s: a mail server name has no upstream", r.Host)
			}
		} else if !ValidUpstream(r.Upstream) {
			return fmt.Errorf("upstream %q for %s must be loopback or a private IPv4 address with a port", r.Upstream, r.Host)
		}
		if len(r.Upstreams) > MaxUpstreams {
			return fmt.Errorf("%s: too many upstreams (%d, max %d)", r.Host, len(r.Upstreams), MaxUpstreams)
		}
		for _, u := range r.Upstreams {
			if !ValidUpstream(u) {
				return fmt.Errorf("upstream %q for %s must be loopback or a private IPv4 address with a port", u, r.Host)
			}
		}
		if len(r.Upstreams) > 0 && r.Upstreams[0] != r.Upstream {
			return fmt.Errorf("%s: upstream must be the first of upstreams", r.Host)
		}
		if r.HealthPath != "" && !healthPath.MatchString(r.HealthPath) {
			return fmt.Errorf("%s: invalid health check path %q", r.Host, r.HealthPath)
		}
		if r.Protect != nil {
			if err := r.Protect.validate(); err != nil {
				return fmt.Errorf("%s: %w", r.Host, err)
			}
		}
		if seen[r.Host] {
			return fmt.Errorf("hostname %s is listed twice", r.Host)
		}
		seen[r.Host] = true
	}
	return nil
}

// Caddy talks to the admin API on loopback.
type Caddy struct {
	AdminURL string
	Client   *http.Client
	// AccessLogAddr, when set, makes Caddy stream access logs for RootAdmin's
	// sites to this loopback TCP address (the agent's traffic collector).
	AccessLogAddr string
	// Bans are client IPs blocked per host by rate limiting (module M15).
	Bans map[string][]string
	// WakeAddr is the agent's loopback wake page, for sleeping routes (M16).
	WakeAddr string
}

// AccessLogger is the Caddy logger name used for RootAdmin's access logs.
const AccessLogger = "rootadmin_access"

// NewCaddy returns a client that never uses a proxy and times out. Where the
// admin API was moved to AdminSocket (Lockdown), an agent.json from before
// still names the old port; the socket is used instead.
func NewCaddy(adminURL string) *Caddy {
	base, socket := ParseAdmin(adminURL)
	if base == "http://127.0.0.1:2019" {
		if st, err := os.Stat(AdminSocket); err == nil && st.Mode()&os.ModeSocket != 0 {
			base, socket = "http://localhost", AdminSocket
		}
	}
	return &Caddy{
		AdminURL: base,
		Client: &http.Client{
			Timeout:   30 * time.Second,
			Transport: socketTransport(socket),
		},
	}
}

// Apply replaces the "rootadmin" server with the given routes. With no
// routes the server is removed. Writes with POST /config/ and the ETag
// from the read (If-Match), so a concurrent change by someone else makes
// this fail instead of being overwritten. (POST /load ignores If-Match.)
func (c *Caddy) Apply(ctx context.Context, routes []Route) (map[string]any, error) {
	if err := Validate(routes); err != nil {
		return nil, err
	}
	routes = c.awake(routes)
	for _, r := range routes {
		if r.Sleeping && !r.Suspended {
			return nil, errors.New("sleeping projects need the wake page; remove edge.wake_addr \"off\" from agent.json")
		}
	}
	cfg, etag, err := c.getConfig(ctx)
	if err != nil {
		return nil, err
	}
	if cfg == nil {
		cfg = map[string]any{}
	}
	apps := child(cfg, "apps")
	httpApp := child(apps, "http")
	servers := child(httpApp, "servers")
	for name, s := range servers {
		if name == ServerName {
			continue
		}
		if listensOn443(s) {
			return nil, fmt.Errorf("caddy server %q already listens on :443; move its sites into RootAdmin or change its port", name)
		}
	}
	if len(routes) == 0 {
		delete(servers, ServerName)
	} else {
		server := buildServer(routes, c.Bans)
		if c.AccessLogAddr != "" {
			server["logs"] = map[string]any{"default_logger_name": AccessLogger}
			addAccessLog(cfg, c.AccessLogAddr)
		}
		servers[ServerName] = server
	}
	body, err := json.Marshal(cfg)
	if err != nil {
		return nil, err
	}
	if err := c.postConfig(ctx, body, etag); err != nil {
		return nil, err
	}
	hosts := make([]string, 0, len(routes))
	for _, r := range routes {
		hosts = append(hosts, r.Host)
	}
	return map[string]any{"server": ServerName, "routes": len(routes), "hosts": hosts}, nil
}

// awake points sleeping routes at the wake page; filters still apply first.
func (c *Caddy) awake(routes []Route) []Route {
	if c.WakeAddr == "" {
		return routes
	}
	out := slices.Clone(routes)
	for i, r := range out {
		if r.Suspended {
			out[i].Sleeping = false
			continue
		}
		if r.Sleeping {
			out[i].Upstream, out[i].Upstreams, out[i].HealthPath, out[i].Sleeping = c.WakeAddr, nil, "", false
		}
	}
	return out
}

// addAccessLog sends RootAdmin's access logs to the agent over loopback TCP
// and keeps them out of Caddy's default log. soft_start lets Caddy start
// even when the agent is not listening yet.
func addAccessLog(cfg map[string]any, addr string) {
	logs := child(child(cfg, "logging"), "logs")
	name := "http.log.access." + AccessLogger
	logs[AccessLogger] = map[string]any{
		"writer":  map[string]any{"output": "net", "address": "tcp/" + addr, "soft_start": true},
		"encoder": map[string]any{"format": "json"},
		"include": []any{name},
	}
	def := child(logs, "default")
	exclude, _ := def["exclude"].([]any)
	for _, e := range exclude {
		if e == name {
			return
		}
	}
	def["exclude"] = append(exclude, name)
}

func buildServer(routes []Route, bans map[string][]string) map[string]any {
	sorted := slices.Clone(routes)
	slices.SortFunc(sorted, func(a, b Route) int { return strings.Compare(a.Host, b.Host) })
	out := make([]any, 0, len(sorted))
	for _, r := range sorted {
		out = append(out, map[string]any{
			"@id":      "rootadmin:" + r.Host,
			"match":    []any{map[string]any{"host": []any{r.Host}}},
			"handle":   handlers(r, bans[r.Host]),
			"terminal": true,
		})
	}
	return map[string]any{"listen": []any{":443"}, "routes": out}
}

func proxy(r Route) map[string]any {
	if r.Webmail && r.Root != "" && r.MailKey != "" {
		return webmail(r.Root, r.MailKey)
	}
	if r.Mail {
		return map[string]any{
			"handler":     "static_response",
			"status_code": 404,
			"headers":     map[string]any{"Content-Type": []any{"text/plain; charset=utf-8"}},
			"body":        "This is a mail server. There is no website here.\n",
		}
	}
	if r.PHPRoot != "" {
		return phpSite(r.Root, r.PHPRoot, r.Upstream)
	}
	if r.Root != "" {
		return fileServer(r.Root)
	}
	if len(r.Upstreams) < 2 {
		return map[string]any{
			"handler":   "reverse_proxy",
			"upstreams": []any{map[string]any{"dial": r.Upstream}},
		}
	}
	ups := make([]any, 0, len(r.Upstreams))
	for _, u := range r.Upstreams {
		ups = append(ups, map[string]any{"dial": u})
	}
	health := map[string]any{
		// A copy that fails a request is skipped for 30 seconds.
		"passive": map[string]any{"fail_duration": "30s", "max_fails": 1},
	}
	if r.HealthPath != "" {
		health["active"] = map[string]any{"uri": r.HealthPath, "interval": "10s", "timeout": "5s"}
	}
	return map[string]any{
		"handler":   "reverse_proxy",
		"upstreams": ups,
		"load_balancing": map[string]any{
			"selection_policy": map[string]any{"policy": "least_conn"},
			// Retry on another copy when one is down or being replaced.
			"retries":      2,
			"try_duration": "5s",
		},
		"health_checks": health,
	}
}

func listensOn443(server any) bool {
	s, ok := server.(map[string]any)
	if !ok {
		return false
	}
	list, _ := s["listen"].([]any)
	for _, l := range list {
		addr, _ := l.(string)
		if i := strings.LastIndex(addr, ":"); i >= 0 && strings.HasPrefix(addr[i+1:], "443") && len(addr[i+1:]) == 3 {
			return true
		}
	}
	return false
}

// child returns m[key] as an object, creating it when missing.
func child(m map[string]any, key string) map[string]any {
	if v, ok := m[key].(map[string]any); ok {
		return v
	}
	v := map[string]any{}
	m[key] = v
	return v
}

func (c *Caddy) getConfig(ctx context.Context) (map[string]any, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.AdminURL+"/config/", nil)
	if err != nil {
		return nil, "", err
	}
	res, err := c.Client.Do(req)
	if err != nil {
		return nil, "", fmt.Errorf("caddy admin API unreachable: %w", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxBody+1))
	if err != nil {
		return nil, "", err
	}
	if len(raw) > maxBody {
		return nil, "", errors.New("caddy config is too large")
	}
	if res.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("caddy GET /config/: %s %s", res.Status, clip(raw))
	}
	var cfg map[string]any
	if t := bytes.TrimSpace(raw); len(t) > 0 && !bytes.Equal(t, []byte("null")) {
		if err := json.Unmarshal(t, &cfg); err != nil {
			return nil, "", fmt.Errorf("caddy config is not a JSON object: %w", err)
		}
	}
	return cfg, res.Header.Get("Etag"), nil
}

func (c *Caddy) postConfig(ctx context.Context, body []byte, etag string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.AdminURL+"/config/", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if etag != "" {
		req.Header.Set("If-Match", etag)
	}
	res, err := c.Client.Do(req)
	if err != nil {
		return fmt.Errorf("caddy admin API unreachable: %w", err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	if res.StatusCode == http.StatusPreconditionFailed {
		return errors.New("caddy config changed while applying; try again")
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("caddy rejected the config: %s %s", res.Status, clip(raw))
	}
	return nil
}

func clip(b []byte) string {
	s := strings.TrimSpace(string(b))
	if len(s) > 500 {
		return s[:500] + "…"
	}
	return s
}

// Status dials the local TLS listener with the hostname as SNI and reports
// the certificate Caddy serves. "valid" means it chains to a public root
// for this hostname right now.
func Status(ctx context.Context, addr, host string, roots *x509.CertPool) (map[string]any, error) {
	if !ValidHost(host) {
		return nil, fmt.Errorf("invalid hostname %q", host)
	}
	d := &tls.Dialer{
		NetDialer: &net.Dialer{Timeout: 10 * time.Second},
		// Verification happens below, so a bad certificate can be reported
		// instead of just failing the handshake.
		Config: &tls.Config{ServerName: host, InsecureSkipVerify: true, MinVersion: tls.VersionTLS12}, //nolint:gosec
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return map[string]any{"host": host, "serving": false, "valid": false, "error": err.Error()}, nil
	}
	defer conn.Close()
	state := conn.(*tls.Conn).ConnectionState()
	if len(state.PeerCertificates) == 0 {
		return map[string]any{"host": host, "serving": false, "valid": false, "error": "no certificate"}, nil
	}
	leaf := state.PeerCertificates[0]
	inter := x509.NewCertPool()
	for _, c := range state.PeerCertificates[1:] {
		inter.AddCert(c)
	}
	_, verr := leaf.Verify(x509.VerifyOptions{DNSName: host, Roots: roots, Intermediates: inter})
	out := map[string]any{
		"host":      host,
		"serving":   true,
		"valid":     verr == nil,
		"issuer":    issuerName(leaf),
		"notBefore": leaf.NotBefore.UTC().Format(time.RFC3339),
		"notAfter":  leaf.NotAfter.UTC().Format(time.RFC3339),
		"daysLeft":  int(time.Until(leaf.NotAfter).Hours() / 24),
		"dnsNames":  leaf.DNSNames,
	}
	if verr != nil {
		out["error"] = verr.Error()
	}
	return out, nil
}

func issuerName(c *x509.Certificate) string {
	if len(c.Issuer.Organization) > 0 && c.Issuer.CommonName != "" {
		return c.Issuer.Organization[0] + " " + c.Issuer.CommonName
	}
	if c.Issuer.CommonName != "" {
		return c.Issuer.CommonName
	}
	return c.Issuer.String()
}

// fileServer serves a native static site. Hidden files are never served,
// and the published copy has no links out of the root (Caddy would follow them).
func fileServer(root string) map[string]any {
	return map[string]any{
		"handler": "subroute",
		"routes": []any{
			map[string]any{
				"handle": []any{map[string]any{
					"handler":   "encode",
					"encodings": map[string]any{"gzip": map[string]any{}, "zstd": map[string]any{}},
					"prefer":    []any{"zstd", "gzip"},
				}},
			},
			map[string]any{
				"handle": []any{map[string]any{
					"handler":     "file_server",
					"root":        root,
					"hide":        []any{".*"},
					"index_names": []any{"index.html"},
				}},
			},
		},
	}
}

// phpSite is Caddy's php_fastcgi, written out: directories get index.php,
// requests for files that do not exist go to index.php (front controller),
// .php requests go to PHP-FPM, and everything else is a static file. Caddy
// reads only the public copy (root); PHP-FPM reads the release (phpRoot).
func phpSite(root, phpRoot, upstream string) map[string]any {
	file := func(try ...any) map[string]any {
		return map[string]any{"file": map[string]any{"root": root, "try_files": try, "split_path": []any{".php"}}}
	}
	return map[string]any{
		"handler": "subroute",
		"routes": []any{
			map[string]any{"handle": []any{map[string]any{"handler": "vars", "root": root}}},
			map[string]any{
				"match": []any{file("{http.request.uri.path}", "{http.request.uri.path}/index.php", "index.php")},
				"handle": []any{map[string]any{
					"handler": "rewrite",
					"uri":     "{http.matchers.file.relative}",
				}},
			},
			map[string]any{
				"match": []any{map[string]any{"path": []any{"*.php"}}},
				"handle": []any{map[string]any{
					"handler": "reverse_proxy",
					"transport": map[string]any{
						"protocol":   "fastcgi",
						"root":       phpRoot,
						"split_path": []any{".php"},
					},
					"upstreams": []any{map[string]any{"dial": upstream}},
				}},
			},
			map[string]any{
				"handle": []any{map[string]any{
					"handler":     "file_server",
					"root":        root,
					"hide":        []any{".*", "*.php"},
					"index_names": []any{"index.html"},
				}},
			},
		},
	}
}
