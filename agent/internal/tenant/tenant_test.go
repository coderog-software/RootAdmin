package tenant

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidate(t *testing.T) {
	var none *Tenant
	if none.Validate() != nil || none.Slice() != "" {
		t.Fatal("no tenant is valid and has no slice")
	}
	for _, bad := range []Tenant{
		{ID: "ABCDEF0123456789"}, {ID: "abc"}, {ID: "0123456789abcdef/"},
		{ID: "0123456789abcdef", MemoryMB: -1}, {ID: "0123456789abcdef", CPUs: 2000},
	} {
		if bad.Validate() == nil {
			t.Errorf("%+v must be refused", bad)
		}
	}
}

func TestUnit(t *testing.T) {
	u := (&Tenant{ID: "0123456789abcdef", MemoryMB: 2048, CPUs: 1.5}).Unit()
	for _, want := range []string{"[Slice]", "MemoryMax=2048M", "MemorySwapMax=0", "CPUQuota=150%", "TasksMax=1536"} {
		if !strings.Contains(u, want) {
			t.Errorf("unit lacks %q:\n%s", want, u)
		}
	}
	u = (&Tenant{ID: "0123456789abcdef"}).Unit()
	if strings.Contains(u, "MemoryMax") || strings.Contains(u, "CPUQuota") || !strings.Contains(u, "TasksMax=8192") {
		t.Errorf("no limits:\n%s", u)
	}
}

func TestEnsureWritesOnceAndReloads(t *testing.T) {
	var calls []string
	m := &Manager{UnitDir: t.TempDir(), Exec: func(_ context.Context, name string, args ...string) (string, int, error) {
		calls = append(calls, name+" "+strings.Join(args, " "))
		return "", 0, nil
	}}
	ten := &Tenant{ID: "0123456789abcdef", MemoryMB: 512}
	for i := 0; i < 2; i++ {
		slice, err := m.Ensure(context.Background(), ten)
		if err != nil || slice != "ra-tenant-0123456789abcdef.slice" {
			t.Fatal(slice, err)
		}
	}
	if len(calls) != 2 || calls[0] != "systemctl daemon-reload" {
		t.Fatalf("calls %v", calls)
	}
	b, _ := os.ReadFile(filepath.Join(m.UnitDir, "ra-tenant-0123456789abcdef.slice"))
	if !strings.Contains(string(b), "MemoryMax=512M") {
		t.Fatal(string(b))
	}
	ten.MemoryMB = 1024
	if _, err := m.Ensure(context.Background(), ten); err != nil || len(calls) != 4 {
		t.Fatalf("a changed package must rewrite the slice: %v %v", calls, err)
	}
	if s, err := m.Ensure(context.Background(), nil); s != "" || err != nil {
		t.Fatal("nil tenant")
	}
}

func TestNetworkName(t *testing.T) {
	var none *Tenant
	if none.NetworkName() != "" || (&Tenant{ID: "0123456789abcdef"}).NetworkName() != "" {
		t.Fatal("only customers isolated in containers get their own network")
	}
	if n := (&Tenant{ID: "0123456789abcdef", Network: true}).NetworkName(); n != "ra-net-0123456789abcdef" {
		t.Fatal(n)
	}
}
