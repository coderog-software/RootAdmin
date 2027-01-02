package addon

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

const pw = "c2VjcmV0c2VjcmV0c2VjcmV0c2Vj"

func pg() Args {
	return Args{Name: "ra-addon-shop-db", Kind: "postgres", Version: "17", User: "app", Database: "shop", Password: pw}
}

func s3() Args {
	return Args{Name: "ra-addon-files", Kind: "s3", Version: "2.2", Database: "files",
		AccessKey: "GK0123456789abcdef01234567", SecretKey: strings.Repeat("ab", 32),
		AdminToken: pw, RPCSecret: strings.Repeat("cd", 32)}
}

func TestValidate(t *testing.T) {
	for _, a := range []Args{pg(), s3(),
		{Name: "ra-addon-cache", Kind: "valkey", Version: "8", Password: pw},
		{Name: "ra-addon-my", Kind: "mysql", Version: "8.4", User: "app", Database: "app", Password: pw, RootPassword: pw},
	} {
		if err := a.Validate(); err != nil {
			t.Errorf("%s: %v", a.Kind, err)
		}
	}
	bad := []func(*Args){
		func(a *Args) { a.Name = "ra-site-production" },
		func(a *Args) { a.Name = "ra-addon-x --privileged" },
		func(a *Args) { a.Kind = "mongodb" },
		func(a *Args) { a.Version = "9" },
		func(a *Args) { a.Version = "latest" },
		func(a *Args) { a.User = "App;drop" },
		func(a *Args) { a.Database = "a-b" },
		func(a *Args) { a.Password = "short" },
		func(a *Args) { a.Password = pw + "\nX=1" },
		func(a *Args) { a.Limits.MemoryMB = 16 },
	}
	for i, f := range bad {
		a := pg()
		f(&a)
		if err := a.Validate(); err == nil {
			t.Errorf("case %d should fail: %+v", i, a)
		}
	}
	my := Args{Name: "ra-addon-my", Kind: "mariadb", Version: "11.8", User: "root", Database: "app", Password: pw, RootPassword: pw}
	if my.Validate() == nil {
		t.Error("mariadb user root must be refused")
	}
	b := s3()
	b.AccessKey = "AKIA0000"
	if b.Validate() == nil {
		t.Error("bad access key must fail")
	}
}

type fake struct {
	mu      sync.Mutex
	calls   [][]string
	state   string
	ip      string
	envSeen string
}

func (f *fake) exec(_ context.Context, name string, args ...string) (string, int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, append([]string{name}, args...))
	switch {
	case args[0] == "run":
		for i, a := range args {
			if a == "--env-file" {
				b, _ := os.ReadFile(args[i+1])
				st, _ := os.Stat(args[i+1])
				f.envSeen = string(b) + "|" + st.Mode().Perm().String()
			}
		}
		f.state = "running"
		return "abc123\n", 0, nil
	case args[0] == "network" && args[1] == "inspect":
		return "Error: network rootadmin not found", 1, nil
	case args[0] == "inspect" && strings.Contains(args[2], "Config.Image"):
		if f.state == "" {
			return "Error: No such object", 1, nil
		}
		return f.state, 0, nil
	case args[0] == "inspect":
		return "true " + f.ip, 0, nil
	}
	return "", 0, nil
}

func (f *fake) has(want ...string) bool {
	for _, c := range f.calls {
		if strings.Contains(strings.Join(c, " "), strings.Join(want, " ")) {
			return true
		}
	}
	return false
}

func manager(t *testing.T, f *fake) *Manager {
	return &Manager{Exec: f.exec, Dir: t.TempDir(), Poll: 1,
		Dial: func(context.Context, string) error { return nil }}
}

func TestRunPostgres(t *testing.T) {
	f := &fake{ip: "172.18.0.5"}
	m := manager(t, f)
	res, err := m.Run(context.Background(), pg(), io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if res["host"] != "ra-addon-shop-db" || res["port"] != 5432 {
		t.Fatalf("result %v", res)
	}
	for _, want := range [][]string{
		{"network", "create", "--driver", "bridge"},
		{"--network", "rootadmin", "--network-alias", "ra-addon-shop-db"},
		{"--volume", "ra-addon-shop-db-data:/var/lib/postgresql/data"},
		{"--security-opt", "no-new-privileges"},
		{"--", "postgres:17-alpine"},
	} {
		if !f.has(want...) {
			t.Errorf("missing %v in %v", want, f.calls)
		}
	}
	if f.has("--publish") || f.has(pw) {
		t.Error("add-ons must not publish ports or pass secrets as arguments")
	}
	if !strings.Contains(f.envSeen, "POSTGRES_PASSWORD="+pw) || !strings.HasSuffix(f.envSeen, "|-rw-------") {
		t.Errorf("env file %q", f.envSeen)
	}
	if _, err := os.Stat(filepath.Join(m.Dir, "ra-addon-shop-db", "run.env")); !os.IsNotExist(err) {
		t.Error("env file must be removed after docker run")
	}
}

func TestRunKeepsHealthyContainer(t *testing.T) {
	f := &fake{ip: "172.18.0.5", state: "postgres:17-alpine true"}
	if _, err := manager(t, f).Run(context.Background(), pg(), io.Discard); err != nil {
		t.Fatal(err)
	}
	if f.has("run", "--detach") {
		t.Error("a running add-on with the same image must not be recreated")
	}
	a := pg()
	a.Recreate = true
	if _, err := manager(t, f).Run(context.Background(), a, io.Discard); err != nil {
		t.Fatal(err)
	}
	if !f.has("run", "--detach") {
		t.Error("recreate must start a new container")
	}
}

func TestPostgres18Mount(t *testing.T) {
	f := &fake{ip: "172.18.0.5"}
	a := pg()
	a.Version = "18"
	if _, err := manager(t, f).Run(context.Background(), a, io.Discard); err != nil {
		t.Fatal(err)
	}
	if !f.has("ra-addon-shop-db-data:/var/lib/postgresql", "--pids-limit") {
		t.Errorf("postgres 18 mounts /var/lib/postgresql: %v", f.calls)
	}
}

func TestRedisPasswordNotInArgs(t *testing.T) {
	f := &fake{ip: "172.18.0.5"}
	a := Args{Name: "ra-addon-cache", Kind: "redis", Version: "8", Password: pw}
	if _, err := manager(t, f).Run(context.Background(), a, io.Discard); err != nil {
		t.Fatal(err)
	}
	if f.has(pw) || !strings.Contains(f.envSeen, "ADDON_PASSWORD="+pw) {
		t.Error("the password must only travel in the env file")
	}
	if !f.has("redis:8-alpine", "sh", "-c") {
		t.Errorf("fixed command expected: %v", f.calls)
	}
}

func TestExitedDuringStartup(t *testing.T) {
	f := &fake{}
	m := manager(t, f)
	m.Exec = func(ctx context.Context, name string, args ...string) (string, int, error) {
		if args[0] == "inspect" && !strings.Contains(args[2], "Config.Image") {
			return "false ", 0, nil
		}
		return f.exec(ctx, name, args...)
	}
	if _, err := m.Run(context.Background(), pg(), io.Discard); err == nil || !strings.Contains(err.Error(), "exited") {
		t.Fatalf("want exited error, got %v", err)
	}
}

func TestGarageSetup(t *testing.T) {
	var mu sync.Mutex
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.Method+" "+r.URL.Path)
		mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer "+pw {
			w.WriteHeader(403)
			return
		}
		switch r.URL.Path {
		case "/v2/GetClusterStatus":
			_, _ = w.Write([]byte(`{"layoutVersion":0,"nodes":[{"id":"n1"}]}`))
		case "/v2/UpdateClusterLayout":
			var b struct {
				Roles []map[string]any `json:"roles"`
			}
			_ = json.NewDecoder(r.Body).Decode(&b)
			if len(b.Roles) != 1 || b.Roles[0]["id"] != "n1" {
				w.WriteHeader(400)
			}
		case "/v2/ImportKey":
			w.WriteHeader(409) // already imported on an earlier run
		case "/v2/GetBucketInfo":
			w.WriteHeader(404)
		case "/v2/CreateBucket":
			_, _ = w.Write([]byte(`{"id":"b1"}`))
		case "/v2/AllowBucketKey":
			var b map[string]any
			_ = json.NewDecoder(r.Body).Decode(&b)
			if b["bucketId"] != "b1" {
				w.WriteHeader(400)
			}
		}
	}))
	defer srv.Close()
	m := &Manager{Poll: 1, HTTP: &http.Client{Transport: rewrite{srv.URL}}}
	if err := m.setupGarage(context.Background(), "172.18.0.9", s3()); err != nil {
		t.Fatal(err)
	}
	want := "GET /v2/GetClusterStatus,POST /v2/UpdateClusterLayout,POST /v2/ApplyClusterLayout,POST /v2/ImportKey,GET /v2/GetBucketInfo,POST /v2/CreateBucket,POST /v2/AllowBucketKey"
	if strings.Join(seen, ",") != want {
		t.Fatalf("calls %v", seen)
	}
}

// rewrite sends every request to the test server.
type rewrite struct{ base string }

func (r rewrite) RoundTrip(req *http.Request) (*http.Response, error) {
	u := r.base + req.URL.RequestURI()
	out, _ := http.NewRequestWithContext(req.Context(), req.Method, u, req.Body)
	out.Header = req.Header
	return http.DefaultTransport.RoundTrip(out)
}

func TestRemove(t *testing.T) {
	f := &fake{}
	m := manager(t, f)
	if _, err := m.Remove(context.Background(), "ra-addon-shop-db", false); err != nil {
		t.Fatal(err)
	}
	if f.has("volume", "rm") {
		t.Error("data must be kept unless asked")
	}
	if _, err := m.Remove(context.Background(), "ra-addon-shop-db", true); err != nil {
		t.Fatal(err)
	}
	if !f.has("volume", "rm", "--", "ra-addon-shop-db-data") {
		t.Error("data volume must be removed when asked")
	}
	if _, err := m.Remove(context.Background(), "nginx", true); err == nil {
		t.Error("only add-on containers may be removed")
	}
}

func TestRunOnCustomerNetworkAndSlice(t *testing.T) {
	f := &fake{ip: "172.19.0.5"}
	m := manager(t, f)
	a := pg()
	a.Network, a.Slice = "ra-net-0123456789abcdef", "ra-tenant-0123456789abcdef.slice"
	if _, err := m.Run(context.Background(), a, io.Discard); err != nil {
		t.Fatal(err)
	}
	for _, want := range [][]string{
		{"network", "create", "--driver", "bridge", "--label", "rootadmin.managed=true", "--", "ra-net-0123456789abcdef"},
		{"--network", "ra-net-0123456789abcdef", "--network-alias", "ra-addon-shop-db"},
		{"--cgroup-parent", "ra-tenant-0123456789abcdef.slice"},
	} {
		if !f.has(want...) {
			t.Errorf("missing %v in %v", want, f.calls)
		}
	}
	if f.has("--network", "rootadmin") {
		t.Error("a customer's own add-on must not join the shared network")
	}
}
