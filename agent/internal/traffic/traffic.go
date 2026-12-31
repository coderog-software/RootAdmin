// Package traffic turns Caddy's access log into per-minute request stats
// and privacy-first analytics (module M11).
//
// Caddy streams one JSON line per request to a loopback TCP listener. The
// agent keeps only counts: requests by status class, bytes, latency, page
// views, unique visitors, top pages and referrer sites. Raw IP addresses
// never leave the server. A visitor is a salted hash of IP and user agent,
// and the salt is random and replaced every UTC day, so visitors cannot be
// followed from one day to the next. Request samples drop query strings and
// shorten IPs to their network (/24 or /48).
package traffic

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/netip"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"
)

const (
	maxTops      = 100    // distinct pages or referrers kept per bucket
	maxSamples   = 60     // request samples kept per bucket
	maxOkSamples = 10     // of which successful requests
	maxVisitors  = 200000 // visitor hashes remembered per host per day
	maxBuckets   = 20000  // unsent buckets kept while the panel is unreachable
	maxLine      = 64 * 1024
	// batchSize keeps one POST under the panel's 1 MB JSON body limit.
	batchSize         = 25
	maxBatchesPerTick = 20
)

// Sample is one request, with privacy-reducing changes applied.
type Sample struct {
	At         string `json:"at"`
	Method     string `json:"method"`
	Path       string `json:"path"`
	Status     int    `json:"status"`
	DurationMs int    `json:"durationMs"`
	Bytes      int64  `json:"bytes"`
	Network    string `json:"network"`
	UserAgent  string `json:"userAgent"`
}

// Bucket is one host's traffic for one minute.
type Bucket struct {
	Host      string         `json:"host"`
	Minute    string         `json:"minute"`
	Requests  int            `json:"requests"`
	S2xx      int            `json:"s2xx"`
	S3xx      int            `json:"s3xx"`
	S4xx      int            `json:"s4xx"`
	S5xx      int            `json:"s5xx"`
	Bytes     int64          `json:"bytes"`
	TotalMs   int64          `json:"totalMs"`
	MaxMs     int            `json:"maxMs"`
	Pageviews int            `json:"pageviews"`
	Visitors  int            `json:"visitors"`
	Paths     map[string]int `json:"paths"`
	Referrers map[string]int `json:"referrers"`
	Samples   []Sample       `json:"samples"`
	okSamples int
}

// entry is the part of a Caddy access log line we read.
type entry struct {
	TS       float64 `json:"ts"`
	Logger   string  `json:"logger"`
	Duration float64 `json:"duration"`
	Size     int64   `json:"size"`
	Status   int     `json:"status"`
	Request  struct {
		RemoteIP string              `json:"remote_ip"`
		ClientIP string              `json:"client_ip"`
		Method   string              `json:"method"`
		Host     string              `json:"host"`
		URI      string              `json:"uri"`
		Headers  map[string][]string `json:"headers"`
	} `json:"request"`
}

// Collector aggregates access log lines into buckets.
type Collector struct {
	Now func() time.Time
	// OnRequest sees each request's host and client address, for rate
	// limiting (module M15). Addresses go no further than this call.
	OnRequest func(host, ip string)

	mu       sync.Mutex
	buckets  map[string]*Bucket // host|minute
	day      string
	salt     [32]byte
	visitors map[string]map[uint64]struct{}
}

func New() *Collector {
	return &Collector{Now: time.Now, buckets: map[string]*Bucket{}, visitors: map[string]map[uint64]struct{}{}}
}

func header(h map[string][]string, name string) string {
	if v := h[name]; len(v) > 0 {
		return v[0]
	}
	return ""
}

var botWords = []string{"bot", "crawl", "spider", "slurp", "preview", "monitor", "curl", "wget", "python", "go-http", "headless"}

func isBot(ua string) bool {
	ua = strings.ToLower(ua)
	if ua == "" {
		return true
	}
	for _, w := range botWords {
		if strings.Contains(ua, w) {
			return true
		}
	}
	return false
}

// isPage reports whether a request is a page view: a successful GET for an
// HTML document by a browser.
func isPage(e *entry, p string) bool {
	if e.Request.Method != "GET" || !(e.Status >= 200 && e.Status < 300 || e.Status == 304) {
		return false
	}
	if ext := path.Ext(p); ext != "" && ext != ".html" && ext != ".htm" {
		return false
	}
	if !strings.Contains(header(e.Request.Headers, "Accept"), "text/html") {
		return false
	}
	return !isBot(header(e.Request.Headers, "User-Agent"))
}

// network shortens an IP to its /24 (IPv4) or /48 (IPv6).
func network(ip string) string {
	a, err := netip.ParseAddr(ip)
	if err != nil {
		return ""
	}
	a = a.Unmap()
	bits := 48
	if a.Is4() {
		bits = 24
	}
	p, err := a.Prefix(bits)
	if err != nil {
		return ""
	}
	return p.String()
}

func clipText(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// visitorSeen records a visitor for today and reports whether it is new.
// Callers hold c.mu.
func (c *Collector) visitorSeen(host, ip, ua string, now time.Time) bool {
	day := now.UTC().Format("2006-01-02")
	if day != c.day {
		c.day = day
		_, _ = rand.Read(c.salt[:])
		c.visitors = map[string]map[uint64]struct{}{}
	}
	h := sha256.New()
	h.Write(c.salt[:])
	h.Write([]byte(host + "\x00" + ip + "\x00" + ua))
	id := binary.BigEndian.Uint64(h.Sum(nil))
	set := c.visitors[host]
	if set == nil {
		set = map[uint64]struct{}{}
		c.visitors[host] = set
	}
	if _, ok := set[id]; ok {
		return false
	}
	if len(set) < maxVisitors {
		set[id] = struct{}{}
	}
	return true
}

func bump(m map[string]int, k string) {
	if _, ok := m[k]; ok || len(m) < maxTops {
		m[k]++
		return
	}
	m["(other)"]++
}

// Add reads one access log line. Lines that are not RootAdmin access logs
// are ignored.
func (c *Collector) Add(line []byte) {
	var e entry
	if json.Unmarshal(line, &e) != nil || e.Status == 0 || e.Request.Host == "" {
		return
	}
	host := strings.ToLower(e.Request.Host)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	at := time.Unix(int64(e.TS), int64((e.TS-float64(int64(e.TS)))*1e9)).UTC()
	if e.TS == 0 {
		at = c.Now().UTC()
	}
	minute := at.Truncate(time.Minute).Format(time.RFC3339)
	p := e.Request.URI
	if u, err := url.ParseRequestURI(p); err == nil {
		p = u.Path
	} else if i := strings.IndexAny(p, "?#"); i >= 0 {
		p = p[:i]
	}
	p = clipText(p, 300)
	ip := e.Request.ClientIP
	if ip == "" {
		ip = e.Request.RemoteIP
	}
	ua := header(e.Request.Headers, "User-Agent")
	ms := int(e.Duration * 1000)
	if c.OnRequest != nil {
		c.OnRequest(host, ip)
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	key := host + "|" + minute
	b := c.buckets[key]
	if b == nil {
		if len(c.buckets) >= maxBuckets {
			return
		}
		b = &Bucket{Host: host, Minute: minute, Paths: map[string]int{}, Referrers: map[string]int{}}
		c.buckets[key] = b
	}
	b.Requests++
	switch e.Status / 100 {
	case 2:
		b.S2xx++
	case 3:
		b.S3xx++
	case 4:
		b.S4xx++
	case 5:
		b.S5xx++
	}
	b.Bytes += e.Size
	b.TotalMs += int64(ms)
	b.MaxMs = max(b.MaxMs, ms)
	if isPage(&e, p) {
		b.Pageviews++
		bump(b.Paths, p)
		if c.visitorSeen(host, ip, ua, at) {
			b.Visitors++
		}
		if ref, err := url.Parse(header(e.Request.Headers, "Referer")); err == nil && ref.Hostname() != "" &&
			!strings.EqualFold(ref.Hostname(), host) {
			bump(b.Referrers, clipText(strings.ToLower(ref.Hostname()), 200))
		}
	}
	ok := e.Status < 400
	if len(b.Samples) < maxSamples && (!ok || b.okSamples < maxOkSamples) {
		if ok {
			b.okSamples++
		}
		b.Samples = append(b.Samples, Sample{
			At: at.Format(time.RFC3339Nano), Method: clipText(e.Request.Method, 10), Path: p,
			Status: e.Status, DurationMs: ms, Bytes: e.Size, Network: network(ip), UserAgent: clipText(ua, 200),
		})
	}
}

// Take removes and returns finished buckets (minutes before now), or all
// buckets when all is true.
func (c *Collector) Take(all bool) []Bucket {
	cut := c.Now().UTC().Truncate(time.Minute).Format(time.RFC3339)
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []Bucket
	for k, b := range c.buckets {
		if all || b.Minute < cut {
			out = append(out, *b)
			delete(c.buckets, k)
		}
	}
	return out
}

// Return puts buckets back after a failed send, so they go next time.
func (c *Collector) Return(bs []Bucket) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range bs {
		k := bs[i].Host + "|" + bs[i].Minute
		if _, exists := c.buckets[k]; !exists && len(c.buckets) < maxBuckets {
			b := bs[i]
			c.buckets[k] = &b
		}
	}
}

// Listen accepts Caddy's log stream on a loopback address until ctx ends.
func (c *Collector) Listen(ctx context.Context, addr string, log *slog.Logger) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
		return errors.New("access log listener must be on loopback")
	}
	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	go func() { <-ctx.Done(); ln.Close() }()
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			log.Warn("access log accept failed", "err", err)
			time.Sleep(time.Second)
			continue
		}
		go func() {
			defer conn.Close()
			// Projects share the loopback: one could invent visits, or get
			// visitors of another site blocked by its rate limit.
			if name, ok := sender(conn); !ok || strings.HasPrefix(name, "ra-") {
				log.Warn("refused an access log connection", "user", name)
				return
			}
			go func() { <-ctx.Done(); conn.Close() }()
			sc := bufio.NewScanner(conn)
			sc.Buffer(make([]byte, 0, 4096), maxLine)
			for sc.Scan() {
				c.Add(sc.Bytes())
			}
		}()
	}
}

// Send posts finished buckets every interval in batches; failed batches are retried.
func (c *Collector) Send(ctx context.Context, every time.Duration, post func(context.Context, []Bucket) error, log *slog.Logger) {
	t := time.NewTicker(every)
	defer t.Stop()
	flush := func(all bool) {
		bs := c.Take(all)
		// A few batches per tick, so catching up after an outage stays
		// well inside the panel's rate limit for this server.
		for sent := 0; len(bs) > 0; sent++ {
			if sent == maxBatchesPerTick {
				c.Return(bs)
				return
			}
			n := min(len(bs), batchSize)
			sctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			err := post(sctx, bs[:n])
			cancel()
			if err != nil {
				log.Warn("could not send traffic stats", "err", err)
				c.Return(bs)
				return
			}
			bs = bs[n:]
		}
	}
	for {
		select {
		case <-ctx.Done():
			flush(true)
			return
		case <-t.C:
			flush(false)
		}
	}
}
