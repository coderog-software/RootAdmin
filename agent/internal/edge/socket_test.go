package edge

import (
	"context"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const oldConfig = `{"admin":{"listen":"127.0.0.1:2019"},"apps":{"http":{"servers":{"rootadmin":{"listen":[":443"]}}}}}`

func lockdownRoot(t *testing.T) (string, func(string) string) {
	t.Helper()
	// Short: socket paths have a length limit.
	root, err := os.MkdirTemp("", "ld")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(root) })
	for p, body := range map[string]string{
		"etc/systemd/system/rootadmin-caddy.service":  "[Service]\nUser=rootadmin-caddy\n",
		"etc/rootadmin/caddy-initial.json":            oldConfig,
		"var/lib/rootadmin/caddy/caddy/autosave.json": oldConfig,
	} {
		full := filepath.Join(root, p)
		_ = os.MkdirAll(filepath.Dir(full), 0o755)
		if err := os.WriteFile(full, []byte(body), 0o640); err != nil {
			t.Fatal(err)
		}
	}
	return root, func(p string) string { b, _ := os.ReadFile(filepath.Join(root, p)); return string(b) }
}

func TestLockdownMovesAdminToSocket(t *testing.T) {
	root, read := lockdownRoot(t)
	var calls []string
	l := &Lockdown{Root: root, Wait: 5 * time.Second}
	l.Exec = func(_ context.Context, name string, args ...string) (string, int, error) {
		calls = append(calls, strings.Join(args, " "))
		if args[0] == "start" { // Caddy with the new configuration
			sock := filepath.Join(root, AdminSocket)
			_ = os.MkdirAll(filepath.Dir(sock), 0o700)
			ln, err := net.Listen("unix", sock)
			if err != nil {
				return err.Error(), 1, err
			}
			srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) })}
			go srv.Serve(ln)
			t.Cleanup(func() { srv.Close() })
		}
		return "", 0, nil
	}
	moved, err := l.Run(context.Background())
	if err != nil || !moved {
		t.Fatal(moved, err)
	}
	for _, p := range []string{"etc/rootadmin/caddy-initial.json", "var/lib/rootadmin/caddy/caddy/autosave.json"} {
		if got := read(p); !strings.Contains(got, `"listen":"unix//run/rootadmin-caddy/admin.sock|0600"`) || !strings.Contains(got, `":443"`) {
			t.Errorf("%s = %s", p, got)
		}
	}
	if !strings.Contains(read("etc/systemd/system/rootadmin-caddy.service.d/admin-socket.conf"), "RuntimeDirectoryMode=0700") {
		t.Error("no runtime folder for the socket")
	}
	n := len(calls)
	if moved, err := l.Run(context.Background()); moved || err != nil || len(calls) != n {
		t.Errorf("a second run must do nothing: %v %v %v", moved, err, calls[n:])
	}
}

func TestLockdownPutsEverythingBack(t *testing.T) {
	root, read := lockdownRoot(t)
	var last string
	l := &Lockdown{Root: root, Wait: 50 * time.Millisecond}
	l.Exec = func(_ context.Context, _ string, args ...string) (string, int, error) {
		last = args[0]
		return "", 0, nil // Caddy never answers on the socket
	}
	if moved, err := l.Run(context.Background()); moved || err == nil {
		t.Fatal("must fail when Caddy does not come back")
	}
	if read("etc/rootadmin/caddy-initial.json") != oldConfig || read("var/lib/rootadmin/caddy/caddy/autosave.json") != oldConfig {
		t.Error("the old configuration was not put back")
	}
	if _, err := os.Stat(filepath.Join(root, "etc/systemd/system/rootadmin-caddy.service.d/admin-socket.conf")); err == nil {
		t.Error("the drop-in was left behind")
	}
	if last != "start" {
		t.Errorf("Caddy must be started again, last call was %q", last)
	}
}
