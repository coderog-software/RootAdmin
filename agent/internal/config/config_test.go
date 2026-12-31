package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestValidate(t *testing.T) {
	cases := []struct {
		url string
		ok  bool
	}{
		{"https://panel.example.com", true},
		{"http://localhost:3333", true},
		{"http://panel.example.com", false},
		{"https://user:pass@panel.example.com", false},
		{"", false},
		{"not a url", false},
	}
	for _, tc := range cases {
		err := (&Config{ControlPlaneURL: tc.url}).Validate()
		if (err == nil) != tc.ok {
			t.Errorf("Validate(%q) err=%v, want ok=%v", tc.url, err, tc.ok)
		}
	}
}

func TestLoadRejectsWorldWritable(t *testing.T) {
	p := filepath.Join(t.TempDir(), "agent.json")
	if err := os.WriteFile(p, []byte(`{"control_plane_url":"https://x.example"}`), 0o666); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(p, 0o666); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(p); err == nil {
		t.Fatal("expected error for world-writable config")
	}
	if err := os.Chmod(p, 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	if c.DataDir != "/var/lib/rootadmin" {
		t.Errorf("default DataDir = %q", c.DataDir)
	}
}

func TestLoadRejectsUnknownFields(t *testing.T) {
	p := filepath.Join(t.TempDir(), "agent.json")
	_ = os.WriteFile(p, []byte(`{"control_plane_url":"https://x.example","shell":"yes"}`), 0o600)
	if _, err := Load(p); err == nil {
		t.Fatal("expected error for unknown field")
	}
}

func TestAllowedServicesAndCredentials(t *testing.T) {
	bad := &Config{ControlPlaneURL: "https://x.example", AllowedServices: []string{"nginx", "-rf"}}
	if bad.Validate() == nil {
		t.Fatal("invalid unit names must be rejected")
	}
	dir := t.TempDir()
	c := &Config{ControlPlaneURL: "https://x.example", DataDir: filepath.Join(dir, "data"), AllowedServices: []string{"nginx"}}
	if !c.AllowsService("nginx") || c.AllowsService("sshd") {
		t.Fatal("AllowsService")
	}
	cfgPath := filepath.Join(dir, "etc", "agent.json")
	if err := c.Save(cfgPath); err != nil {
		t.Fatal(err)
	}
	if err := c.SaveCredentials(&Credentials{ServerID: "id", Token: "ras_x"}); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(c.CredentialsPath())
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("credentials mode = %v", info.Mode().Perm())
	}
	loaded, err := Load(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	cr, err := loaded.LoadCredentials()
	if err != nil || cr.Token != "ras_x" {
		t.Fatalf("LoadCredentials = %v, %v", cr, err)
	}
	if err := os.Chmod(c.CredentialsPath(), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := loaded.LoadCredentials(); err == nil {
		t.Fatal("readable credentials must be refused")
	}
}

func TestEdgeMustBeLoopback(t *testing.T) {
	cases := []struct {
		admin, tls string
		ok         bool
	}{
		{"http://127.0.0.1:2019", "", true},
		{"http://localhost:2019", "127.0.0.1:8443", true},
		{"http://[::1]:2019", "", true},
		{"unix:///run/rootadmin-caddy/admin.sock", "", true},
		{"unix://run/admin.sock", "", false},
		{"unix:///run/../etc/x", "", false},
		{"http://10.0.0.5:2019", "", false},
		{"https://127.0.0.1:2019", "", false},
		{"http://127.0.0.1:2019/config", "", false},
		{"http://127.0.0.1:2019", "203.0.113.9:443", false},
		{"", "", false},
	}
	for _, tc := range cases {
		c := &Config{ControlPlaneURL: "https://x.example", Edge: &Edge{CaddyAdminURL: tc.admin, TLSAddr: tc.tls}}
		if err := c.Validate(); (err == nil) != tc.ok {
			t.Errorf("edge %q/%q err=%v, want ok=%v", tc.admin, tc.tls, err, tc.ok)
		}
	}
}

func TestLocalRoutesStayOnLoopback(t *testing.T) {
	cases := []struct {
		host, upstream string
		ok             bool
	}{
		{"panel.example.com", "127.0.0.1:3333", true},
		{"panel.example.com", "[::1]:3333", true},
		{"panel.example.com", "10.0.0.5:3333", false},
		{"panel.example.com", "127.0.0.1", false},
		{"Panel.Example.com", "127.0.0.1:3333", false},
		{"localhost", "127.0.0.1:3333", false},
		{"-bad.example.com", "127.0.0.1:3333", false},
	}
	for _, tc := range cases {
		c := &Config{ControlPlaneURL: "https://x.example", Edge: &Edge{
			CaddyAdminURL: "http://127.0.0.1:2019",
			LocalRoutes:   []LocalRoute{{Host: tc.host, Upstream: tc.upstream}},
		}}
		if err := c.Validate(); (err == nil) != tc.ok {
			t.Errorf("%s -> %s: err=%v, want ok=%v", tc.host, tc.upstream, err, tc.ok)
		}
	}
}
