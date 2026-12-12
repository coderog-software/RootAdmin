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
