package sysinfo

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCollectFromFakeProc(t *testing.T) {
	dir := t.TempDir()
	write := func(p, s string) {
		full := filepath.Join(dir, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("proc/loadavg", "0.52 0.40 0.31 1/123 4567\n")
	write("proc/meminfo", "MemTotal:        2048000 kB\nMemFree: 1 kB\nMemAvailable:    1024000 kB\n")
	write("proc/uptime", "3600.55 100.00\n")
	write("proc/sys/kernel/osrelease", "6.8.0-test\n")
	write("etc/os-release", "NAME=\"Ubuntu\"\nPRETTY_NAME=\"Ubuntu 24.04 LTS\"\n")

	old := Root
	Root = dir + "/"
	defer func() { Root = old }()

	m := CollectMetrics()
	if len(m.Load) != 3 || m.Load[0] != 0.52 {
		t.Errorf("load = %v", m.Load)
	}
	if m.MemTotalMB != 2000 || m.MemAvailableMB != 1000 {
		t.Errorf("mem = %d/%d", m.MemAvailableMB, m.MemTotalMB)
	}
	if m.UptimeSeconds != 3600 {
		t.Errorf("uptime = %d", m.UptimeSeconds)
	}
	f := CollectFacts("v1")
	if f.OS != "Ubuntu 24.04 LTS" || f.Kernel != "6.8.0-test" || f.AgentVersion != "v1" {
		t.Errorf("facts = %+v", f)
	}
}
