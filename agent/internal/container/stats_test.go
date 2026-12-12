package container

import (
	"bytes"
	"context"
	"strings"
	"testing"
)

func TestParseStats(t *testing.T) {
	out := "ra-site-prod-1\t1.50%\t12.5MiB / 1.9GiB\t0.64%\n" +
		"ra-addon-db\t0.00%\t1.2GiB / 2GiB\t60.00%\n" +
		"evil name\t1%\t1MiB / 1GiB\t1%\nbroken line\n"
	s := parseStats(out)
	if len(s) != 2 {
		t.Fatalf("want 2 stats, got %+v", s)
	}
	if s[0].Name != "ra-site-prod-1" || s[0].CPUPercent != 1.5 || s[0].MemMB != 12.5 || s[0].MemPercent != 0.64 {
		t.Errorf("first %+v", s[0])
	}
	if s[1].MemMB != 1228.8 {
		t.Errorf("GiB conversion: %+v", s[1])
	}
	if sizeMB("900kB") <= 0 || sizeMB("12XB") != 0 {
		t.Error("size parsing")
	}
}

func TestLogs(t *testing.T) {
	var calls []string
	m := &Manager{Exec: func(_ context.Context, _ string, args ...string) (string, int, error) {
		calls = append(calls, strings.Join(args, " "))
		return "2026-12-12T10:00:00Z hello\n", 0, nil
	}}
	var buf bytes.Buffer
	if _, err := m.Logs(context.Background(), "ra-addon-db", 200, &buf); err != nil {
		t.Fatal(err)
	}
	if calls[0] != "logs --tail 200 --timestamps -- ra-addon-db" || !strings.Contains(buf.String(), "hello") {
		t.Fatalf("calls %v, log %q", calls, buf.String())
	}
	for _, bad := range []struct {
		name string
		tail int
	}{{"nginx", 10}, {"ra-x;rm", 10}, {"ra-ok", 0}, {"ra-ok", 99999}} {
		if _, err := m.Logs(context.Background(), bad.name, bad.tail, &buf); err == nil {
			t.Errorf("%+v should fail", bad)
		}
	}
}
