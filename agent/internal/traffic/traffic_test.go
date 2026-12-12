package traffic

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

var t0 = time.Date(2026, 12, 12, 10, 30, 15, 0, time.UTC)

func line(t *testing.T, host, method, uri string, status int, hdr map[string]string, ip string) []byte {
	t.Helper()
	h := map[string][]string{}
	for k, v := range hdr {
		h[k] = []string{v}
	}
	b, _ := json.Marshal(map[string]any{
		"ts": float64(t0.Unix()) + 0.5, "logger": "http.log.access.rootadmin_access", "duration": 0.025,
		"size": 1000, "status": status,
		"request": map[string]any{"remote_ip": ip, "client_ip": ip, "method": method, "host": host, "uri": uri, "headers": h},
	})
	return b
}

var browser = map[string]string{"Accept": "text/html,application/xhtml+xml", "User-Agent": "Mozilla/5.0 Firefox/140"}

func newC() *Collector {
	c := New()
	c.Now = func() time.Time { return t0.Add(time.Minute) }
	return c
}

func TestAddCountsAndPrivacy(t *testing.T) {
	c := newC()
	ref := map[string]string{"Accept": browser["Accept"], "User-Agent": browser["User-Agent"], "Referer": "https://news.example.org/x?id=1"}
	c.Add(line(t, "App.Example.com:443", "GET", "/pricing?email=a@b.c", 200, ref, "203.0.113.77"))
	c.Add(line(t, "app.example.com", "GET", "/pricing", 200, browser, "203.0.113.77"))
	c.Add(line(t, "app.example.com", "GET", "/", 200, browser, "2001:db8:1:2::9"))
	c.Add(line(t, "app.example.com", "GET", "/app.js", 200, browser, "203.0.113.77"))
	c.Add(line(t, "app.example.com", "GET", "/", 200, map[string]string{"Accept": "text/html", "User-Agent": "Googlebot/2.1"}, "198.51.100.1"))
	c.Add(line(t, "app.example.com", "POST", "/api", 502, browser, "203.0.113.77"))
	c.Add(line(t, "app.example.com", "GET", "/missing", 404, browser, "203.0.113.77"))
	c.Add([]byte(`not json`))
	c.Add([]byte(`{"msg":"other log"}`))

	bs := c.Take(false)
	if len(bs) != 1 {
		t.Fatalf("buckets = %d", len(bs))
	}
	b := bs[0]
	if b.Host != "app.example.com" || b.Minute != "2026-12-12T10:30:00Z" {
		t.Fatalf("bucket = %s %s", b.Host, b.Minute)
	}
	if b.Requests != 7 || b.S2xx != 5 || b.S4xx != 1 || b.S5xx != 1 || b.Bytes != 7000 || b.MaxMs != 25 || b.TotalMs != 175 {
		t.Fatalf("counts = %+v", b)
	}
	if b.Pageviews != 3 || b.Visitors != 2 {
		t.Fatalf("pageviews %d visitors %d", b.Pageviews, b.Visitors)
	}
	if b.Paths["/pricing"] != 2 || b.Paths["/"] != 1 || len(b.Paths) != 2 {
		t.Fatalf("paths = %v", b.Paths)
	}
	if b.Referrers["news.example.org"] != 1 || len(b.Referrers) != 1 {
		t.Fatalf("referrers = %v", b.Referrers)
	}
	out, _ := json.Marshal(bs)
	for _, leak := range []string{"203.0.113.77", "email", "id=1", "2001:db8:1:2::9"} {
		if strings.Contains(string(out), leak) {
			t.Fatalf("payload leaks %q: %s", leak, out)
		}
	}
	if !strings.Contains(string(out), "203.0.113.0/24") || !strings.Contains(string(out), "2001:db8:1::/48") {
		t.Fatalf("networks missing: %s", out)
	}
	if len(c.Take(true)) != 0 {
		t.Fatal("bucket not removed")
	}
}

func TestTakeKeepsCurrentMinute(t *testing.T) {
	c := newC()
	c.Now = func() time.Time { return t0 }
	c.Add(line(t, "a.test", "GET", "/", 200, browser, "192.0.2.1"))
	if got := c.Take(false); len(got) != 0 {
		t.Fatalf("took open minute: %v", got)
	}
	if got := c.Take(true); len(got) != 1 {
		t.Fatalf("take all = %d", len(got))
	}
}

func TestVisitorSaltRotatesDaily(t *testing.T) {
	c := newC()
	if !c.visitorSeen("h", "1.2.3.4", "ua", t0) || c.visitorSeen("h", "1.2.3.4", "ua", t0) {
		t.Fatal("same day should count once")
	}
	salt := c.salt
	if !c.visitorSeen("h", "1.2.3.4", "ua", t0.Add(24*time.Hour)) {
		t.Fatal("next day should count again")
	}
	if c.salt == salt {
		t.Fatal("salt not rotated")
	}
}

func TestLimits(t *testing.T) {
	c := newC()
	for i := range maxTops + 20 {
		c.Add(line(t, "a.test", "GET", fmt.Sprintf("/p%d", i), 200, browser, "192.0.2.1"))
	}
	for range 100 {
		c.Add(line(t, "a.test", "GET", "/x", 500, browser, "192.0.2.1"))
	}
	b := c.Take(true)[0]
	if len(b.Paths) != maxTops+1 || b.Paths["(other)"] != 20 {
		t.Fatalf("paths = %d other = %d", len(b.Paths), b.Paths["(other)"])
	}
	ok := 0
	for _, s := range b.Samples {
		if s.Status < 400 {
			ok++
		}
	}
	if len(b.Samples) != maxSamples || ok != maxOkSamples {
		t.Fatalf("samples = %d ok = %d", len(b.Samples), ok)
	}
}

func TestListenAndSend(t *testing.T) {
	c := newC()
	ctx, cancel := context.WithCancel(context.Background())
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	addr := ln.Addr().String()
	ln.Close()
	go func() { _ = c.Listen(ctx, addr, log) }()
	var conn net.Conn
	var err error
	for range 50 {
		if conn, err = net.Dial("tcp", addr); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err != nil {
		t.Fatal(err)
	}
	for range 3 {
		_, _ = conn.Write(append(line(t, "a.test", "GET", "/", 200, browser, "192.0.2.1"), '\n'))
	}
	conn.Close()

	var mu sync.Mutex
	var got []Bucket
	fails := 1
	post := func(_ context.Context, bs []Bucket) error {
		mu.Lock()
		defer mu.Unlock()
		if fails > 0 {
			fails--
			return errors.New("panel down")
		}
		got = append(got, bs...)
		return nil
	}
	done := make(chan struct{})
	go func() { c.Send(ctx, 30*time.Millisecond, post, log); close(done) }()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := len(got)
		mu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	cancel()
	<-done
	if len(got) != 1 || got[0].Requests != 3 {
		t.Fatalf("sent = %+v", got)
	}
}

func TestListenRefusesPublicAddress(t *testing.T) {
	err := New().Listen(context.Background(), "0.0.0.0:2021", slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err == nil {
		t.Fatal("expected refusal")
	}
}
