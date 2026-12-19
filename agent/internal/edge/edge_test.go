package edge

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestValidation(t *testing.T) {
	hosts := map[string]bool{
		"app.example.com": true, "a.localhost": true, "example": false, "*.example.com": false,
		"Example.com": false, "10.0.0.1": false, "-a.example.com": false, "a..b": false, "": false,
	}
	for h, ok := range hosts {
		if ValidHost(h) != ok {
			t.Errorf("ValidHost(%q) want %v", h, ok)
		}
	}
	ups := map[string]bool{
		"127.0.0.1:3000": true, "localhost:8080": true, "[::1]:80": true, "10.1.2.3:80": true,
		"192.168.1.5:443": true, "172.20.0.2:9000": true,
		"8.8.8.8:80": false, "example.com:80": false, "127.0.0.1": false, "127.0.0.1:0": false,
		"127.0.0.1:70000": false, "169.254.169.254:80": false, "[2001:db8::1]:80": false, "127.0.0.1:080": false,
	}
	for u, ok := range ups {
		if ValidUpstream(u) != ok {
			t.Errorf("ValidUpstream(%q) want %v", u, ok)
		}
	}
	if err := Validate([]Route{{Host: "a.example.com", Upstream: "127.0.0.1:1"}, {Host: "a.example.com", Upstream: "127.0.0.1:2"}}); err == nil {
		t.Error("duplicate hosts must be rejected")
	}
}

// fakeCaddy keeps a config in memory and records loads.
type fakeCaddy struct {
	config  string
	loaded  []map[string]any
	ifMatch []string
}

func (f *fakeCaddy) server(t *testing.T) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/config/":
			w.Header().Set("Etag", `"/config/ abc"`)
			_, _ = io.WriteString(w, f.config)
		case r.Method == http.MethodPost && r.URL.Path == "/config/":
			var cfg map[string]any
			if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
				t.Errorf("load body: %v", err)
			}
			f.loaded = append(f.loaded, cfg)
			f.ifMatch = append(f.ifMatch, r.Header.Get("If-Match"))
			raw, _ := json.Marshal(cfg)
			f.config = string(raw)
		default:
			http.Error(w, "nope", http.StatusNotFound)
		}
	}))
}

func TestApplyKeepsOtherConfig(t *testing.T) {
	f := &fakeCaddy{config: `{"admin":{"listen":"localhost:2019"},"apps":{"http":{"servers":{"other":{"listen":[":8080"]}}}}}`}
	srv := f.server(t)
	defer srv.Close()
	c := NewCaddy(srv.URL)

	out, err := c.Apply(context.Background(), []Route{{Host: "b.example.com", Upstream: "127.0.0.1:4000"}, {Host: "a.example.com", Upstream: "127.0.0.1:3000"}})
	if err != nil {
		t.Fatal(err)
	}
	if out["routes"] != 2 {
		t.Errorf("out = %v", out)
	}
	cfg := f.loaded[0]
	if cfg["admin"] == nil {
		t.Error("admin config must be preserved")
	}
	servers := cfg["apps"].(map[string]any)["http"].(map[string]any)["servers"].(map[string]any)
	if servers["other"] == nil {
		t.Error("other servers must be preserved")
	}
	ra := servers[ServerName].(map[string]any)
	routes := ra["routes"].([]any)
	first := routes[0].(map[string]any)
	if first["@id"] != "rootadmin:a.example.com" {
		t.Errorf("routes must be sorted, got %v", first["@id"])
	}
	dial := first["handle"].([]any)[0].(map[string]any)["upstreams"].([]any)[0].(map[string]any)["dial"]
	if dial != "127.0.0.1:3000" {
		t.Errorf("dial = %v", dial)
	}
	if f.ifMatch[0] != `"/config/ abc"` {
		t.Errorf("If-Match = %q", f.ifMatch[0])
	}

	// Removing every route removes the server, and nothing else.
	if _, err := c.Apply(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	servers = f.loaded[1]["apps"].(map[string]any)["http"].(map[string]any)["servers"].(map[string]any)
	if _, ok := servers[ServerName]; ok || servers["other"] == nil {
		t.Errorf("servers after empty apply = %v", servers)
	}
}

func TestApplyFromEmptyCaddy(t *testing.T) {
	f := &fakeCaddy{config: "null\n"}
	srv := f.server(t)
	defer srv.Close()
	if _, err := NewCaddy(srv.URL).Apply(context.Background(), []Route{{Host: "a.localhost", Upstream: "localhost:3000"}}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(mustJSON(f.loaded[0]), `"listen":[":443"]`) {
		t.Errorf("config = %s", mustJSON(f.loaded[0]))
	}
}

func TestApplyRefusesPortConflictAndBadRoutes(t *testing.T) {
	f := &fakeCaddy{config: `{"apps":{"http":{"servers":{"srv0":{"listen":[":443"]}}}}}`}
	srv := f.server(t)
	defer srv.Close()
	c := NewCaddy(srv.URL)
	if _, err := c.Apply(context.Background(), []Route{{Host: "a.example.com", Upstream: "127.0.0.1:3000"}}); err == nil || !strings.Contains(err.Error(), "srv0") {
		t.Fatalf("expected port conflict, got %v", err)
	}
	if _, err := c.Apply(context.Background(), []Route{{Host: "a.example.com", Upstream: "1.1.1.1:80"}}); err == nil {
		t.Fatal("public upstream must be refused")
	}
	if len(f.loaded) != 0 {
		t.Fatal("nothing may be loaded after a refusal")
	}
}

func TestStatusReportsCertificate(t *testing.T) {
	srv := httptest.NewTLSServer(http.NotFoundHandler())
	defer srv.Close()
	addr := strings.TrimPrefix(srv.URL, "https://")

	// httptest's certificate is for example.com; trust it to see "valid".
	roots := x509.NewCertPool()
	roots.AddCert(srv.Certificate())
	out, err := Status(context.Background(), addr, "example.com", roots)
	if err != nil {
		t.Fatal(err)
	}
	if out["serving"] != true || out["valid"] != true {
		t.Errorf("out = %v", out)
	}
	// Wrong name: still served, but not valid.
	out, _ = Status(context.Background(), addr, "other.example.org", roots)
	if out["serving"] != true || out["valid"] != false || out["error"] == nil {
		t.Errorf("out = %v", out)
	}
	// Nothing listening.
	out, _ = Status(context.Background(), "127.0.0.1:1", "example.com", roots)
	if out["serving"] != false {
		t.Errorf("out = %v", out)
	}
	if _, err := Status(context.Background(), addr, "bad host", roots); err == nil {
		t.Error("bad host must be rejected")
	}
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func TestApplyStreamsAccessLog(t *testing.T) {
	f := &fakeCaddy{config: `{"logging":{"logs":{"default":{"level":"INFO"}}}}`}
	srv := f.server(t)
	defer srv.Close()
	c := NewCaddy(srv.URL)
	c.AccessLogAddr = "127.0.0.1:2021"
	for range 2 { // applying twice must not add the exclusion twice
		if _, err := c.Apply(context.Background(), []Route{{Host: "a.example.com", Upstream: "127.0.0.1:3000"}}); err != nil {
			t.Fatal(err)
		}
	}
	got := mustJSON(f.loaded[1])
	for _, want := range []string{
		`"default_logger_name":"rootadmin_access"`,
		`"address":"tcp/127.0.0.1:2021"`,
		`"soft_start":true`,
		`"include":["http.log.access.rootadmin_access"]`,
		`"default":{"exclude":["http.log.access.rootadmin_access"],"level":"INFO"}`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("config lacks %s: %s", want, got)
		}
	}
}

func TestLoadBalancedRoutes(t *testing.T) {
	ok := Route{Host: "app.example.com", Upstream: "127.0.0.1:20000",
		Upstreams: []string{"127.0.0.1:20000", "127.0.0.1:20001"}, HealthPath: "/health"}
	if err := Validate([]Route{ok}); err != nil {
		t.Fatal(err)
	}
	bad := []Route{
		{Host: "a.example.com", Upstream: "127.0.0.1:1", Upstreams: []string{"127.0.0.1:1", "8.8.8.8:80"}},
		{Host: "b.example.com", Upstream: "127.0.0.1:1", Upstreams: []string{"127.0.0.1:2", "127.0.0.1:1"}},
		{Host: "c.example.com", Upstream: "127.0.0.1:1", Upstreams: []string{"127.0.0.1:1", "127.0.0.1:2"}, HealthPath: "health"},
	}
	for _, r := range bad {
		if err := Validate([]Route{r}); err == nil {
			t.Fatalf("expected %+v to be refused", r)
		}
	}
	p := proxy(ok)
	if len(p["upstreams"].([]any)) != 2 {
		t.Fatalf("want 2 upstreams: %v", p)
	}
	hc := p["health_checks"].(map[string]any)
	if hc["active"].(map[string]any)["uri"] != "/health" {
		t.Fatalf("active health check missing: %v", hc)
	}
	if _, ok := proxy(Route{Host: "x.example.com", Upstream: "127.0.0.1:1"})["load_balancing"]; ok {
		t.Fatal("a single upstream needs no load balancing")
	}
}

func TestSleepingRoutesGoToTheWakePage(t *testing.T) {
	r := Route{Host: "app.example.com", Upstream: "127.0.0.1:20000",
		Upstreams: []string{"127.0.0.1:20000", "10.88.0.2:20000"}, HealthPath: "/up", Sleeping: true,
		Protect: &Protection{SecurityHeaders: true}}
	c := &Caddy{WakeAddr: "127.0.0.1:2022"}
	got := c.awake([]Route{r, {Host: "b.example.com", Upstream: "127.0.0.1:1"}})
	if got[0].Upstream != "127.0.0.1:2022" || got[0].Upstreams != nil || got[0].HealthPath != "" || got[0].Protect == nil {
		t.Fatalf("sleeping route: %+v", got[0])
	}
	if got[1].Upstream != "127.0.0.1:1" || !r.Sleeping {
		t.Fatal("other routes, and the caller's routes, stay as they were")
	}
	if _, err := (&Caddy{}).Apply(context.Background(), []Route{r}); err == nil || !strings.Contains(err.Error(), "wake") {
		t.Fatalf("without a wake page a sleeping route is refused: %v", err)
	}
}

func TestSuspendedRoutesNeverReachTheApp(t *testing.T) {
	r := Route{Host: "shop.example.com", Upstream: "127.0.0.1:20000", Sleeping: true, Suspended: true,
		Protect: &Protection{AllowIPs: []string{"10.0.0.0/8"}}}
	got := (&Caddy{WakeAddr: "127.0.0.1:2022"}).awake([]Route{r})
	if got[0].Upstream != "127.0.0.1:20000" || got[0].Sleeping {
		t.Fatalf("a suspended route does not go to the wake page: %+v", got[0])
	}
	h := handlers(got[0], []string{"203.0.113.9/32"})
	if len(h) != 1 {
		t.Fatalf("one handler: %+v", h)
	}
	page := h[0].(map[string]any)
	if page["handler"] != "static_response" || page["status_code"] != 503 {
		t.Fatalf("suspended page: %+v", page)
	}
	raw, _ := json.Marshal(buildServer([]Route{r}, nil))
	if strings.Contains(string(raw), "reverse_proxy") || strings.Contains(string(raw), "20000") {
		t.Fatalf("nothing proxies to the app: %s", raw)
	}
	// Without a wake page a suspended route is still fine.
	if err := Validate([]Route{r}); err != nil {
		t.Fatal(err)
	}
}

func TestStaticRootServesFiles(t *testing.T) {
	h := handlers(Route{Host: "a.example.com", Upstream: "127.0.0.1:20001", Root: "/var/lib/rootadmin/sites/a/public/1"}, nil)
	raw, _ := json.Marshal(h)
	s := string(raw)
	if !strings.Contains(s, `"file_server"`) || !strings.Contains(s, `"root":"/var/lib/rootadmin/sites/a/public/1"`) || strings.Contains(s, "reverse_proxy") || !strings.Contains(s, `"hide":[".*"]`) {
		t.Fatal(s)
	}
	// The panel cannot set a root.
	var r Route
	_ = json.Unmarshal([]byte(`{"host":"a.example.com","upstream":"127.0.0.1:1","Root":"/etc"}`), &r)
	if r.Root != "" {
		t.Fatal("root must not come from JSON")
	}
}

func TestPHPSiteUsesFastCGI(t *testing.T) {
	h := handlers(Route{Host: "a.example.com", Upstream: "127.0.0.1:20010", Root: "/s/a/public/4", PHPRoot: "/s/a/releases/4/public"}, nil)
	raw, _ := json.Marshal(h)
	s := string(raw)
	for _, want := range []string{`"protocol":"fastcgi"`, `"root":"/s/a/releases/4/public"`, `"dial":"127.0.0.1:20010"`, `"*.php"`, `"file_server"`} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %s in %s", want, s)
		}
	}
}
