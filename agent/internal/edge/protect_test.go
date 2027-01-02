package edge

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestProtectionValidation(t *testing.T) {
	bad := []Protection{
		{DenyIPs: []string{"not-an-ip"}},
		{AllowIPs: []string{"10.0.0.0/33"}},
		{BlockPaths: []string{"no-slash"}},
		{BlockPaths: []string{"/a b"}},
		{BlockPaths: []string{`/"x"`}},
		{MaxBodyMB: -1},
		{MaxBodyMB: 5000},
		{RateLimit: 100},
		{RateLimit: 100, BanMinutes: 5000},
	}
	for _, p := range bad {
		p := p
		if err := Validate([]Route{{Host: "a.example.com", Upstream: "127.0.0.1:3000", Protect: &p}}); err == nil {
			t.Errorf("%+v should be refused", p)
		}
	}
	ok := Protection{AllowIPs: []string{"10.0.0.0/8", "2001:db8::1"}, DenyIPs: []string{"203.0.113.5"},
		BlockPaths: []string{"/.env", "/.git/*", "/wp-login.php"}, MaxBodyMB: 10, SecurityHeaders: true, RateLimit: 300, BanMinutes: 10}
	if err := Validate([]Route{{Host: "a.example.com", Upstream: "127.0.0.1:3000", Protect: &ok}}); err != nil {
		t.Error(err)
	}
}

func TestProtectedHandlers(t *testing.T) {
	r := Route{Host: "a.example.com", Upstream: "127.0.0.1:3000", Protect: &Protection{
		AllowIPs: []string{"10.0.0.0/8"}, DenyIPs: []string{"10.0.0.5"}, BlockPaths: []string{"/.env"},
		MaxBodyMB: 2, SecurityHeaders: true,
	}}
	raw, _ := json.Marshal(handlers(r, []string{"10.0.0.9"}))
	got := string(raw)
	for _, want := range []string{
		`"handler":"subroute"`,
		`{"not":[{"client_ip":{"ranges":["10.0.0.0/8"]}}]}`,
		`{"client_ip":{"ranges":["10.0.0.5"]}}`,
		`"@id":"rootadmin-ban:a.example.com"`,
		`{"client_ip":{"ranges":["10.0.0.9"]}}`,
		`"status_code":429`,
		`{"path":["/.env"]}`,
		`"status_code":404`,
		`"max_size":2097152`,
		`"Strict-Transport-Security":["max-age=31536000"]`,
		`"dial":"127.0.0.1:3000"`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("handlers missing %s\n%s", want, got)
		}
	}
	plain, _ := json.Marshal(handlers(Route{Host: "b.example.com", Upstream: "127.0.0.1:1"}, nil))
	if strings.Contains(string(plain), "subroute") {
		t.Errorf("an unprotected site must be a plain proxy: %s", plain)
	}
}

func TestShieldBansAndUnbans(t *testing.T) {
	f := &fakeCaddy{config: `{}`}
	srv := f.server(t)
	defer srv.Close()
	now := time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)
	s := NewShield()
	s.Now = func() time.Time { return now }
	c := NewCaddy(srv.URL)
	c.AccessLogAddr = "127.0.0.1:2021"
	routes := []Route{
		{Host: "a.example.com", Upstream: "127.0.0.1:3000", Protect: &Protection{RateLimit: 3, BanMinutes: 10}},
		{Host: "b.example.com", Upstream: "127.0.0.1:4000"},
	}
	if _, err := s.Apply(context.Background(), c, routes); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 4; i++ {
		s.Seen("a.example.com", "203.0.113.7")
		s.Seen("b.example.com", "203.0.113.8") // no limit there
		s.Seen("a.example.com", "127.0.0.1")   // never limited
	}
	s.Seen("a.example.com", "203.0.113.9")
	if err := s.Tick(context.Background()); err != nil {
		t.Fatal(err)
	}
	bans := s.Bans()
	if len(bans) != 1 || bans[0].IP != "203.0.113.7" || bans[0].Host != "a.example.com" {
		t.Fatalf("bans = %+v", bans)
	}
	if !strings.Contains(f.config, `"client_ip":{"ranges":["203.0.113.7"]}`) {
		t.Errorf("ban not written to caddy: %s", f.config)
	}
	loads := len(f.loaded)
	if err := s.Tick(context.Background()); err != nil || len(f.loaded) != loads {
		t.Errorf("an unchanged ban list must not rewrite the config")
	}
	now = now.Add(11 * time.Minute)
	if err := s.Tick(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(s.Bans()) != 0 || strings.Contains(f.config, "203.0.113.7") {
		t.Errorf("ban should have expired: %+v %s", s.Bans(), f.config)
	}
}

func TestShieldAllowListIsExempt(t *testing.T) {
	f := &fakeCaddy{config: `{}`}
	srv := f.server(t)
	defer srv.Close()
	s := NewShield()
	c := NewCaddy(srv.URL)
	c.AccessLogAddr = "127.0.0.1:2021"
	routes := []Route{{Host: "a.example.com", Upstream: "127.0.0.1:3000", Protect: &Protection{RateLimit: 1, BanMinutes: 5, AllowIPs: []string{"198.51.100.0/24"}}}}
	if _, err := s.Apply(context.Background(), c, routes); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		s.Seen("a.example.com", "198.51.100.20")
	}
	if len(s.Bans()) != 0 {
		t.Errorf("allowed addresses must never be blocked: %+v", s.Bans())
	}
}

func TestRateLimitNeedsAccessLog(t *testing.T) {
	s := NewShield()
	c := NewCaddy("http://127.0.0.1:1")
	routes := []Route{{Host: "a.example.com", Upstream: "127.0.0.1:3000", Protect: &Protection{RateLimit: 5, BanMinutes: 5}}}
	if _, err := s.Apply(context.Background(), c, routes); err == nil || !strings.Contains(err.Error(), "access log") {
		t.Errorf("err = %v", err)
	}
}

func TestClearBans(t *testing.T) {
	f := &fakeCaddy{config: `{}`}
	srv := f.server(t)
	defer srv.Close()
	c := NewCaddy(srv.URL)
	c.Bans = map[string][]string{"a.example.com": {"203.0.113.7"}}
	routes := []Route{{Host: "a.example.com", Upstream: "127.0.0.1:3000", Protect: &Protection{DenyIPs: []string{"198.51.100.1"}}}}
	if _, err := c.Apply(context.Background(), routes); err != nil {
		t.Fatal(err)
	}
	n, err := NewCaddy(srv.URL).ClearBans(context.Background())
	if err != nil || n != 1 {
		t.Fatalf("cleared %d, %v", n, err)
	}
	if strings.Contains(f.config, "203.0.113.7") || !strings.Contains(f.config, "198.51.100.1") {
		t.Errorf("only the ban must go: %s", f.config)
	}
	if n, _ := NewCaddy(srv.URL).ClearBans(context.Background()); n != 0 {
		t.Errorf("second clear removed %d", n)
	}
}
