package sysinfo

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCPUPercent(t *testing.T) {
	dir := t.TempDir()
	old := Root
	Root = dir + "/"
	defer func() { Root = old }()
	if err := os.MkdirAll(filepath.Join(dir, "proc"), 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(s string) {
		if err := os.WriteFile(filepath.Join(dir, "proc", "stat"), []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	var c CPU
	write("cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3 4\n")
	if _, ok := c.Percent(); ok {
		t.Fatal("first call is only a baseline")
	}
	// +200 busy, +200 idle/iowait => 50%
	write("cpu  200 0 200 850 150 0 0 0 0 0\n")
	if p, ok := c.Percent(); !ok || p != 50 {
		t.Fatalf("want 50%%, got %v %v", p, ok)
	}
	write("garbage")
	if _, ok := c.Percent(); ok {
		t.Fatal("bad input must not give a reading")
	}
}
