// Package tenant keeps a hosting customer's processes in one systemd slice
// (module M19). Every project of a customer still runs as its own Linux
// user; the slice caps what all of them use together, as the customer's
// package says: memory, CPU and processes. Native services, builds, cron
// jobs and Docker containers (through --cgroup-parent) all join it.
package tenant

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

// Tenant is what the panel sends with a customer's jobs.
type Tenant struct {
	// ID is the customer's id: 16 lowercase hex characters.
	ID       string  `json:"id"`
	MemoryMB int     `json:"memoryMb"`
	CPUs     float64 `json:"cpus"`
	// Network puts the customer's containers and add-ons on a private
	// Docker network of their own instead of the shared one (customers
	// isolated in containers, M19).
	Network bool `json:"network,omitempty"`
}

// NetworkName is the customer's own Docker network, or "" when the
// customer uses the shared one.
func (t *Tenant) NetworkName() string {
	if t == nil || !t.Network {
		return ""
	}
	return "ra-net-" + t.ID
}

var idRe = regexp.MustCompile(`^[a-f0-9]{16}$`)

// TasksPerCPU caps processes and threads per CPU of the package; without a
// CPU limit the slice allows MaxTasks.
const (
	TasksPerCPU = 1024
	MaxTasks    = 8192
)

// Validate checks a tenant from the panel. A nil tenant is valid (no customer).
func (t *Tenant) Validate() error {
	if t == nil {
		return nil
	}
	switch {
	case !idRe.MatchString(t.ID):
		return fmt.Errorf("invalid tenant id %q", t.ID)
	case t.MemoryMB < 0 || t.MemoryMB > 4<<20:
		return errors.New("tenant memoryMb must be 0-4194304")
	case t.CPUs < 0 || t.CPUs > 1024:
		return errors.New("tenant cpus must be 0-1024")
	}
	return nil
}

// Slice is the systemd slice name of a tenant: ra-tenant-<id>.slice, which
// systemd nests under ra-tenant.slice.
func (t *Tenant) Slice() string {
	if t == nil {
		return ""
	}
	return "ra-tenant-" + t.ID + ".slice"
}

// Unit is the slice file's content.
func (t *Tenant) Unit() string {
	var b strings.Builder
	b.WriteString("# Written by rootadmin-agent; changes are overwritten.\n")
	b.WriteString("[Unit]\nDescription=RootAdmin customer " + t.ID + "\n\n[Slice]\n")
	if t.MemoryMB > 0 {
		fmt.Fprintf(&b, "MemoryMax=%dM\n", t.MemoryMB)
		b.WriteString("MemorySwapMax=0\n")
	}
	tasks := MaxTasks
	if t.CPUs > 0 {
		fmt.Fprintf(&b, "CPUQuota=%d%%\n", int(t.CPUs*100))
		tasks = min(MaxTasks, max(256, int(t.CPUs*TasksPerCPU)))
	}
	fmt.Fprintf(&b, "TasksMax=%d\n", tasks)
	return b.String()
}

// Exec runs a program and returns its combined output.
type Exec func(ctx context.Context, name string, args ...string) (string, int, error)

// Manager writes slice files and reloads systemd when one changes.
type Manager struct {
	Exec Exec
	// UnitDir is where slice files go (default /etc/systemd/system).
	UnitDir string
	mu      sync.Mutex
}

// Ensure writes the tenant's slice (when it changed) and returns its name;
// "" for no tenant.
func (m *Manager) Ensure(ctx context.Context, t *Tenant) (string, error) {
	if t == nil {
		return "", nil
	}
	if err := t.Validate(); err != nil {
		return "", err
	}
	dir := m.UnitDir
	if dir == "" {
		dir = "/etc/systemd/system"
	}
	path := filepath.Join(dir, t.Slice())
	want := t.Unit()
	m.mu.Lock()
	defer m.mu.Unlock()
	if have, err := os.ReadFile(path); err == nil && string(have) == want {
		return t.Slice(), nil
	}
	if err := os.WriteFile(path, []byte(want), 0o644); err != nil {
		return "", err
	}
	if out, code, err := m.Exec(ctx, "systemctl", "daemon-reload"); err != nil || code != 0 {
		return "", fmt.Errorf("systemctl daemon-reload: %v %s", err, strings.TrimSpace(out))
	}
	// A running slice takes new limits at once.
	_, _, _ = m.Exec(ctx, "systemctl", "restart", "--no-block", t.Slice())
	return t.Slice(), nil
}
