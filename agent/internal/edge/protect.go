package edge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// Protection filters requests to one site before they reach the app
// (module M15). Everything is plain Caddy configuration: no plugins.
type Protection struct {
	// AllowIPs, when set, is the only addresses (IPs or CIDRs) let in.
	AllowIPs []string `json:"allowIps,omitempty"`
	// DenyIPs are addresses that get 403.
	DenyIPs []string `json:"denyIps,omitempty"`
	// BlockPaths get 404, e.g. /.env or /.git/*. Caddy path patterns.
	BlockPaths []string `json:"blockPaths,omitempty"`
	// MaxBodyMB caps request bodies. 0 means no limit.
	MaxBodyMB int `json:"maxBodyMb,omitempty"`
	// SecurityHeaders adds HSTS, nosniff, frame and referrer headers.
	SecurityHeaders bool `json:"securityHeaders,omitempty"`
	// RateLimit is requests per minute from one address before it is
	// blocked for BanMinutes. 0 means off. Needs the access log.
	RateLimit  int `json:"rateLimit,omitempty"`
	BanMinutes int `json:"banMinutes,omitempty"`
}

const (
	maxIPs    = 200
	maxPaths  = 50
	maxBodyMB = 1024
	maxRate   = 100000
	maxBan    = 1440
)

var blockPath = regexp.MustCompile(`^/[A-Za-z0-9._~\-/*]{0,200}$`)

// validPrefix accepts an IP or a CIDR block.
func validPrefix(s string) bool {
	if _, err := netip.ParsePrefix(s); err == nil {
		return true
	}
	_, err := netip.ParseAddr(s)
	return err == nil
}

func (p *Protection) validate() error {
	if len(p.AllowIPs) > maxIPs || len(p.DenyIPs) > maxIPs {
		return fmt.Errorf("at most %d addresses per list", maxIPs)
	}
	for _, ip := range slices.Concat(p.AllowIPs, p.DenyIPs) {
		if !validPrefix(ip) {
			return fmt.Errorf("%q is not an IP address or CIDR block", ip)
		}
	}
	if len(p.BlockPaths) > maxPaths {
		return fmt.Errorf("at most %d blocked paths", maxPaths)
	}
	for _, path := range p.BlockPaths {
		if !blockPath.MatchString(path) {
			return fmt.Errorf("blocked path %q must start with / and use only letters, digits, . _ ~ - / and *", path)
		}
	}
	if p.MaxBodyMB < 0 || p.MaxBodyMB > maxBodyMB {
		return fmt.Errorf("max body must be 0 to %d MB", maxBodyMB)
	}
	if p.RateLimit < 0 || p.RateLimit > maxRate {
		return fmt.Errorf("rate limit must be 0 to %d requests a minute", maxRate)
	}
	if p.RateLimit > 0 && (p.BanMinutes < 1 || p.BanMinutes > maxBan) {
		return fmt.Errorf("block time must be 1 to %d minutes", maxBan)
	}
	return nil
}

func anyList(xs []string) []any {
	out := make([]any, len(xs))
	for i, x := range xs {
		out[i] = x
	}
	return out
}

func deny(status int, match map[string]any) map[string]any {
	return map[string]any{
		"match":    []any{match},
		"handle":   []any{map[string]any{"handler": "static_response", "status_code": status}},
		"terminal": true,
	}
}

// handlers is the handle list for one site: the proxy, behind filters
// when the site is protected or has blocked addresses.
func handlers(r Route, banned []string) []any {
	if r.Suspended {
		return []any{suspendedPage()}
	}
	p := r.Protect
	if p == nil && len(banned) == 0 {
		return []any{proxy(r)}
	}
	if p == nil {
		p = &Protection{}
	}
	var routes []any
	if len(p.AllowIPs) > 0 {
		routes = append(routes, deny(403, map[string]any{
			"not": []any{map[string]any{"client_ip": map[string]any{"ranges": anyList(p.AllowIPs)}}},
		}))
	}
	if len(p.DenyIPs) > 0 {
		routes = append(routes, deny(403, map[string]any{"client_ip": map[string]any{"ranges": anyList(p.DenyIPs)}}))
	}
	if len(banned) > 0 {
		// Its own route with an id, so a restarted agent can find and drop it.
		ban := deny(429, map[string]any{"client_ip": map[string]any{"ranges": anyList(banned)}})
		ban["@id"] = banPrefix + r.Host
		routes = append(routes, ban)
	}
	if len(p.BlockPaths) > 0 {
		routes = append(routes, deny(404, map[string]any{"path": anyList(p.BlockPaths)}))
	}
	var tail []any
	if p.MaxBodyMB > 0 {
		tail = append(tail, map[string]any{"handler": "request_body", "max_size": p.MaxBodyMB << 20})
	}
	if p.SecurityHeaders {
		tail = append(tail, map[string]any{
			"handler": "headers",
			"response": map[string]any{"set": map[string]any{
				"Strict-Transport-Security": []any{"max-age=31536000"},
				"X-Content-Type-Options":    []any{"nosniff"},
				"X-Frame-Options":           []any{"SAMEORIGIN"},
				"Referrer-Policy":           []any{"strict-origin-when-cross-origin"},
			}},
		})
	}
	tail = append(tail, proxy(r))
	routes = append(routes, map[string]any{"handle": tail})
	return []any{map[string]any{"handler": "subroute", "routes": routes}}
}

const banPrefix = "rootadmin-ban:"

const suspendedHTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Unavailable</title>
<style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#333}</style>
</head><body><main><h1>This site is unavailable</h1><p>Please contact the site owner.</p></main></body></html>`

// suspendedPage answers for a suspended customer's site without reaching it.
func suspendedPage() map[string]any {
	return map[string]any{
		"handler":     "static_response",
		"status_code": 503,
		"headers": map[string]any{
			"Content-Type":            []any{"text/html; charset=utf-8"},
			"Cache-Control":           []any{"no-store"},
			"X-Content-Type-Options":  []any{"nosniff"},
			"Content-Security-Policy": []any{"default-src 'none'; style-src 'unsafe-inline'"},
		},
		"body": suspendedHTML,
	}
}

// ClearBans removes rate-limit blocks left in Caddy by an earlier run of
// the agent, whose ban list (kept in memory) is gone.
func (c *Caddy) ClearBans(ctx context.Context) (int, error) {
	cfg, etag, err := c.getConfig(ctx)
	if err != nil || cfg == nil {
		return 0, err
	}
	server, _ := child(child(child(cfg, "apps"), "http"), "servers")[ServerName].(map[string]any)
	if server == nil {
		return 0, nil
	}
	removed := 0
	routes, _ := server["routes"].([]any)
	for _, rt := range routes {
		site, _ := rt.(map[string]any)
		handle, _ := site["handle"].([]any)
		for _, h := range handle {
			sub, _ := h.(map[string]any)
			if sub == nil || sub["handler"] != "subroute" {
				continue
			}
			inner, _ := sub["routes"].([]any)
			kept := inner[:0]
			for _, ir := range inner {
				m, _ := ir.(map[string]any)
				if id, _ := m["@id"].(string); strings.HasPrefix(id, banPrefix) {
					removed++
					continue
				}
				kept = append(kept, ir)
			}
			sub["routes"] = kept
		}
	}
	if removed == 0 {
		return 0, nil
	}
	body, err := json.Marshal(cfg)
	if err != nil {
		return 0, err
	}
	return removed, c.postConfig(ctx, body, etag)
}

// Shield rate-limits clients from the access log: an address that sends
// more than a site's limit in one minute is blocked for a while. Counts
// live only in memory and addresses never leave the server, except as the
// list of currently blocked ones the panel can ask for.
type Shield struct {
	Now func() time.Time

	mu     sync.Mutex
	caddy  *Caddy
	routes []Route
	limits map[string]*Protection
	minute int64
	counts map[string]int
	bans   map[string]map[string]time.Time
	dirty  bool
}

// NewShield returns an empty shield.
func NewShield() *Shield {
	return &Shield{Now: time.Now, counts: map[string]int{}, bans: map[string]map[string]time.Time{}, limits: map[string]*Protection{}}
}

// MaxBansPerSite bounds memory and config size under a flood.
const MaxBansPerSite = 1000

// Apply writes routes through Caddy with the current bans, and remembers
// them so bans can be applied later.
func (s *Shield) Apply(ctx context.Context, c *Caddy, routes []Route) (map[string]any, error) {
	for _, r := range routes {
		if r.Protect != nil && r.Protect.RateLimit > 0 && c.AccessLogAddr == "" {
			return nil, errors.New("rate limits need the access log; remove edge.access_log_addr \"off\" from agent.json")
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	limits := map[string]*Protection{}
	for _, r := range routes {
		if r.Protect != nil && r.Protect.RateLimit > 0 {
			limits[r.Host] = r.Protect
		}
	}
	for host := range s.bans {
		if limits[host] == nil {
			delete(s.bans, host)
		}
	}
	c.Bans = s.banList()
	out, err := c.Apply(ctx, routes)
	if err != nil {
		return nil, err
	}
	s.caddy, s.routes, s.limits, s.dirty = c, slices.Clone(routes), limits, false
	return out, nil
}

// banList returns current bans per host. Callers hold s.mu.
func (s *Shield) banList() map[string][]string {
	out := map[string][]string{}
	for host, ips := range s.bans {
		for ip := range ips {
			out[host] = append(out[host], ip)
		}
		sort.Strings(out[host])
	}
	return out
}

// Seen counts one request. It is called for every access log line.
func (s *Shield) Seen(host, ip string) {
	addr, err := netip.ParseAddr(ip)
	if err != nil || addr.IsLoopback() {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.limits[host]
	if p == nil {
		return
	}
	for _, allowed := range p.AllowIPs {
		if pre, err := netip.ParsePrefix(allowed); err == nil && pre.Contains(addr) {
			return
		}
		if a, err := netip.ParseAddr(allowed); err == nil && a == addr {
			return
		}
	}
	now := s.Now()
	if m := now.Unix() / 60; m != s.minute {
		s.minute = m
		s.counts = map[string]int{}
	}
	key := host + "|" + addr.String()
	s.counts[key]++
	if s.counts[key] != p.RateLimit+1 {
		return
	}
	set := s.bans[host]
	if set == nil {
		set = map[string]time.Time{}
		s.bans[host] = set
	}
	if _, ok := set[addr.String()]; !ok && len(set) >= MaxBansPerSite {
		return
	}
	set[addr.String()] = now.Add(time.Duration(p.BanMinutes) * time.Minute)
	s.dirty = true
}

// Tick drops expired bans and writes the config when bans changed.
func (s *Shield) Tick(ctx context.Context) error {
	s.mu.Lock()
	now := s.Now()
	for host, set := range s.bans {
		for ip, until := range set {
			if !now.Before(until) {
				delete(set, ip)
				s.dirty = true
			}
		}
		if len(set) == 0 {
			delete(s.bans, host)
		}
	}
	if !s.dirty || s.caddy == nil {
		s.mu.Unlock()
		return nil
	}
	c, routes := s.caddy, slices.Clone(s.routes)
	c.Bans = s.banList()
	s.dirty = false
	s.mu.Unlock()
	_, err := c.Apply(ctx, routes)
	if err != nil {
		s.mu.Lock()
		s.dirty = true
		s.mu.Unlock()
	}
	return err
}

// Run ticks until ctx ends.
func (s *Shield) Run(ctx context.Context, every time.Duration, log *slog.Logger) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if err := s.Tick(ctx); err != nil {
				log.Warn("could not update blocked addresses", "err", err)
			}
		}
	}
}

// Ban is one blocked address.
type Ban struct {
	Host  string `json:"host"`
	IP    string `json:"ip"`
	Until string `json:"until"`
}

// Bans lists blocked addresses, for the panel.
func (s *Shield) Bans() []Ban {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []Ban{}
	for host, set := range s.bans {
		for ip, until := range set {
			out = append(out, Ban{Host: host, IP: ip, Until: until.UTC().Format(time.RFC3339)})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Host != out[j].Host {
			return out[i].Host < out[j].Host
		}
		return out[i].IP < out[j].IP
	})
	return out
}
