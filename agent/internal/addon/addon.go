// Package addon runs managed services next to apps: PostgreSQL, MySQL,
// MariaDB, Redis, Valkey and S3-compatible storage (module M10).
//
// The panel only names a kind, a version and the credentials it generated.
// Images, ports, data paths and start commands come from the fixed table
// below, so the panel cannot ask for an arbitrary image or mount. Add-ons
// join the private "rootadmin" docker network and publish nothing on the
// host: only app containers on that network can reach them. Data lives in
// a named volume that survives restarts and is only deleted on request.
package addon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/coderog-software/rootadmin/agent/internal/tenant"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/container"
)

type spec struct {
	images map[string]string
	port   int
	// mount is where the data volume goes, per version.
	mount func(version string) string
}

var specs = map[string]spec{
	"postgres": {
		images: map[string]string{"18": "postgres:18-alpine", "17": "postgres:17-alpine", "16": "postgres:16-alpine"},
		port:   5432,
		mount: func(v string) string {
			// From 18 the image keeps versioned data under /var/lib/postgresql.
			if v == "16" || v == "17" {
				return "/var/lib/postgresql/data"
			}
			return "/var/lib/postgresql"
		},
	},
	"mysql":   {images: map[string]string{"8.4": "mysql:8.4"}, port: 3306, mount: fixed("/var/lib/mysql")},
	"mariadb": {images: map[string]string{"11.8": "mariadb:11.8"}, port: 3306, mount: fixed("/var/lib/mysql")},
	"redis":   {images: map[string]string{"8": "redis:8-alpine"}, port: 6379, mount: fixed("/data")},
	"valkey":  {images: map[string]string{"8": "valkey/valkey:8-alpine"}, port: 6379, mount: fixed("/data")},
	"s3":      {images: map[string]string{"2.2": "dxflrs/garage:v2.2.0"}, port: 3900, mount: fixed("/var/lib/garage")},
}

func fixed(p string) func(string) string { return func(string) string { return p } }

// Kinds lists what this agent can run, for the panel and docs.
func Kinds() map[string][]string {
	out := map[string][]string{}
	for k, s := range specs {
		for v := range s.images {
			out[k] = append(out[k], v)
		}
	}
	return out
}

const (
	garageAdminPort = 3903
	readyTimeout    = 3 * time.Minute
)

var (
	nameRe   = regexp.MustCompile(`^ra-addon-[a-z0-9][a-z0-9-]{0,40}$`)
	userRe   = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,31}$`)
	dbRe     = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)
	bucketRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)
	secretRe = regexp.MustCompile(`^[A-Za-z0-9]{24,128}$`)
	akRe     = regexp.MustCompile(`^GK[0-9a-f]{24}$`)
	hex64Re  = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// Args is what the panel sends for addon.run.
type Args struct {
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Version string `json:"version"`
	// User and Database (or bucket, for s3) the app connects with.
	User     string `json:"user"`
	Database string `json:"database"`
	Password string `json:"password"`
	// RootPassword is for MySQL and MariaDB only.
	RootPassword string `json:"rootPassword"`
	// S3 only: the app's key pair and the Garage admin and RPC secrets.
	AccessKey  string           `json:"accessKey"`
	SecretKey  string           `json:"secretKey"`
	AdminToken string           `json:"adminToken"`
	RPCSecret  string           `json:"rpcSecret"`
	Limits     container.Limits `json:"limits"`
	// Recreate replaces a running container (same data volume).
	Recreate bool `json:"recreate"`
	// Tenant is the hosting customer, if any (M19): its slice caps what
	// all of the customer's processes use together. Slice is set by the agent.
	Tenant *tenant.Tenant `json:"tenant,omitempty"`
	Slice  string         `json:"-"`
	// Network is the customer's own network, set by the agent; "" means
	// the shared one.
	Network string `json:"-"`
}

func (a *Args) network() string {
	if a.Network != "" {
		return a.Network
	}
	return container.Network
}

func need(ok bool, msg string) error {
	if !ok {
		return errors.New(msg)
	}
	return nil
}

// Validate re-checks everything before docker is called.
func (a *Args) Validate() error {
	if !nameRe.MatchString(a.Name) {
		return fmt.Errorf("invalid add-on name %q", a.Name)
	}
	s, ok := specs[a.Kind]
	if !ok {
		return fmt.Errorf("unknown add-on kind %q", a.Kind)
	}
	if _, ok := s.images[a.Version]; !ok {
		return fmt.Errorf("%s version %q is not supported", a.Kind, a.Version)
	}
	if a.Limits.MemoryMB != 0 && (a.Limits.MemoryMB < 64 || a.Limits.MemoryMB > 1024*1024) {
		return errors.New("memory limit must be 64 MB or more")
	}
	if a.Limits.CPUs < 0 || a.Limits.CPUs > 256 {
		return errors.New("invalid CPU limit")
	}
	var errs []error
	switch a.Kind {
	case "postgres":
		errs = append(errs, need(userRe.MatchString(a.User), "invalid user"),
			need(dbRe.MatchString(a.Database), "invalid database name"),
			need(secretRe.MatchString(a.Password), "invalid password"))
	case "mysql", "mariadb":
		errs = append(errs, need(userRe.MatchString(a.User) && a.User != "root", "invalid user"),
			need(dbRe.MatchString(a.Database), "invalid database name"),
			need(secretRe.MatchString(a.Password), "invalid password"),
			need(secretRe.MatchString(a.RootPassword), "invalid root password"))
	case "redis", "valkey":
		errs = append(errs, need(secretRe.MatchString(a.Password), "invalid password"))
	case "s3":
		errs = append(errs, need(bucketRe.MatchString(a.Database), "invalid bucket name"),
			need(akRe.MatchString(a.AccessKey), "invalid access key"),
			need(hex64Re.MatchString(a.SecretKey), "invalid secret key"),
			need(secretRe.MatchString(a.AdminToken), "invalid admin token"),
			need(hex64Re.MatchString(a.RPCSecret), "invalid RPC secret"))
	}
	return errors.Join(errs...)
}

func (a *Args) image() string { return specs[a.Kind].images[a.Version] }

// Volume is the named volume holding an add-on's data.
func Volume(name string) string { return name + "-data" }

// env is passed through a 0600 env file, never on the command line.
func (a *Args) env() map[string]string {
	switch a.Kind {
	case "postgres":
		return map[string]string{"POSTGRES_USER": a.User, "POSTGRES_PASSWORD": a.Password, "POSTGRES_DB": a.Database}
	case "mysql":
		return map[string]string{"MYSQL_ROOT_PASSWORD": a.RootPassword, "MYSQL_USER": a.User,
			"MYSQL_PASSWORD": a.Password, "MYSQL_DATABASE": a.Database}
	case "mariadb":
		return map[string]string{"MARIADB_ROOT_PASSWORD": a.RootPassword, "MARIADB_USER": a.User,
			"MARIADB_PASSWORD": a.Password, "MARIADB_DATABASE": a.Database}
	case "redis", "valkey":
		return map[string]string{"ADDON_PASSWORD": a.Password}
	case "s3":
		return map[string]string{"GARAGE_ADMIN_TOKEN": a.AdminToken, "GARAGE_RPC_SECRET": a.RPCSecret}
	}
	return nil
}

// command is the fixed start command; the shell only expands the password
// variable so it never appears in docker's own arguments.
func (a *Args) command() []string {
	switch a.Kind {
	case "redis":
		return []string{"sh", "-c", `exec redis-server --requirepass "$ADDON_PASSWORD" --appendonly yes`}
	case "valkey":
		return []string{"sh", "-c", `exec valkey-server --requirepass "$ADDON_PASSWORD" --appendonly yes`}
	}
	return nil
}

// garageConfig is a single-node Garage. RPC stays inside the container;
// the S3 and admin APIs need a key or the admin token.
const garageConfig = `metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "127.0.0.1:3901"
rpc_public_addr = "127.0.0.1:3901"

[s3_api]
s3_region = "garage"
api_bind_addr = "0.0.0.0:3900"
root_domain = ".s3.garage.localhost"

[admin]
api_bind_addr = "0.0.0.0:3903"
`

// Manager runs add-ons with docker.
type Manager struct {
	Exec container.Exec
	// Dir holds env files (briefly) and generated config. Mode 0700.
	Dir string
	// Dial checks a port accepts connections. Replaceable in tests.
	Dial func(ctx context.Context, addr string) error
	// HTTP talks to the Garage admin API. Replaceable in tests.
	HTTP *http.Client
	// Poll is the wait between readiness checks. Default 1s.
	Poll time.Duration
}

func (m *Manager) poll() time.Duration {
	if m.Poll > 0 {
		return m.Poll
	}
	return time.Second
}

func (m *Manager) docker(ctx context.Context, args ...string) (string, error) {
	out, code, err := m.Exec(ctx, "docker", args...)
	if err != nil || code != 0 {
		return out, fmt.Errorf("docker %s failed (exit %d): %s", args[0], code, clip(out))
	}
	return out, nil
}

// Run starts an add-on (or leaves a healthy one alone) and waits until it
// accepts connections. S3 also gets its layout, key and bucket set up.
func (m *Manager) Run(ctx context.Context, a Args, log io.Writer) (map[string]any, error) {
	if err := a.Validate(); err != nil {
		return nil, err
	}
	if err := container.EnsureNetwork(ctx, m.Exec, a.network()); err != nil {
		return nil, err
	}
	state, _, _ := m.Exec(ctx, "docker", "inspect", "--format", "{{.Config.Image}} {{.State.Running}}", "--", a.Name)
	reuse := !a.Recreate && strings.TrimSpace(state) == a.image()+" true"
	if reuse {
		fmt.Fprintf(log, "==> %s is already running %s\n", a.Name, a.image())
	} else if err := m.start(ctx, a, log); err != nil {
		return nil, err
	}

	spec := specs[a.Kind]
	fmt.Fprintf(log, "==> Waiting up to %s for %s to accept connections on port %d\n", readyTimeout, a.Kind, spec.port)
	ip, err := m.waitReady(ctx, a.Name, spec.port)
	if err != nil {
		logs, _, _ := m.Exec(ctx, "docker", "logs", "--tail", "40", "--", a.Name)
		fmt.Fprintf(log, "==> Container logs:\n%s\n", logs)
		return nil, fmt.Errorf("%w; last output: %s", err, clip(logs))
	}
	if a.Kind == "s3" {
		fmt.Fprintf(log, "==> Setting up storage layout, key and bucket %s\n", a.Database)
		if err := m.setupGarage(ctx, ip, a); err != nil {
			return nil, fmt.Errorf("storage setup failed: %w", err)
		}
	}
	fmt.Fprintf(log, "==> %s is ready at %s:%d on the %s network\n", a.Name, a.Name, spec.port, a.network())
	return map[string]any{"name": a.Name, "host": a.Name, "port": spec.port, "image": a.image(), "ready": true}, nil
}

func (m *Manager) start(ctx context.Context, a Args, log io.Writer) error {
	dir := filepath.Join(m.Dir, a.Name)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return err
	}
	envFile := filepath.Join(dir, "run.env")
	var b strings.Builder
	for k, v := range a.env() {
		b.WriteString(k + "=" + v + "\n")
	}
	if err := os.WriteFile(envFile, []byte(b.String()), 0o600); err != nil {
		return err
	}
	defer os.Remove(envFile)

	spec := specs[a.Kind]
	args := []string{"run", "--detach", "--name", a.Name,
		"--network", a.network(), "--network-alias", a.Name,
		"--restart", "unless-stopped",
		"--env-file", envFile,
		"--security-opt", "no-new-privileges",
		"--label", "rootadmin.managed=true",
		"--label", "rootadmin.addon=" + a.Kind,
		"--volume", Volume(a.Name) + ":" + spec.mount(a.Version),
	}
	if a.Kind == "s3" {
		conf := filepath.Join(dir, "garage.toml")
		if err := os.WriteFile(conf, []byte(garageConfig), 0o644); err != nil {
			return err
		}
		args = append(args, "--volume", conf+":/etc/garage.toml:ro")
	}
	args = append(args, a.Limits.DockerArgs()...)
	if a.Slice != "" {
		args = append(args, "--cgroup-parent", a.Slice)
	}
	args = append(args, "--", a.image())
	args = append(args, a.command()...)

	_, _, _ = m.Exec(ctx, "docker", "rm", "--force", "--", a.Name)
	fmt.Fprintf(log, "==> Starting %s %s as %s (data in volume %s)\n", a.Kind, a.Version, a.Name, Volume(a.Name))
	if out, err := m.docker(ctx, args...); err != nil {
		if strings.Contains(out, "pull") || strings.Contains(out, "Unable to find") {
			fmt.Fprintf(log, "%s\n", clip(out))
		}
		return err
	}
	return nil
}

// waitReady returns the container's address on the private network once
// the port accepts TCP. Database images only listen on TCP after their
// first-run setup is done, so this is a real readiness check.
func (m *Manager) waitReady(ctx context.Context, name string, port int) (string, error) {
	deadline := time.Now().Add(readyTimeout)
	// Add-ons join one network: the shared one or their customer's own.
	format := `{{.State.Running}} {{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}`
	for {
		out, _, _ := m.Exec(ctx, "docker", "inspect", "--format", format, "--", name)
		f := strings.Fields(out)
		if len(f) > 0 && f[0] == "false" {
			return "", errors.New("the add-on exited during start-up")
		}
		if len(f) == 2 && net.ParseIP(f[1]) != nil {
			if m.Dial(ctx, net.JoinHostPort(f[1], strconv.Itoa(port))) == nil {
				return f[1], nil
			}
		}
		if time.Now().After(deadline) {
			return "", fmt.Errorf("not accepting connections on port %d after %s", port, readyTimeout)
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(m.poll()):
		}
	}
}

// garage calls the Garage v2 admin API and decodes the JSON answer.
func (m *Manager) garage(ctx context.Context, ip, token, method, path string, body, out any) (int, error) {
	var r io.Reader
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		r = bytes.NewReader(buf)
	}
	url := "http://" + net.JoinHostPort(ip, strconv.Itoa(garageAdminPort)) + path
	req, err := http.NewRequestWithContext(ctx, method, url, r)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	client := m.HTTP
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{Proxy: nil}}
	}
	res, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		return res.StatusCode, fmt.Errorf("%s %s: HTTP %d: %s", method, path, res.StatusCode, clip(string(data)))
	}
	if out != nil {
		if err := json.Unmarshal(data, out); err != nil {
			return res.StatusCode, fmt.Errorf("%s: unexpected answer", path)
		}
	}
	return res.StatusCode, nil
}

// setupGarage makes a fresh node usable and is safe to repeat: it assigns
// the single-node layout once, imports the app key, creates the bucket and
// grants the key on it.
func (m *Manager) setupGarage(ctx context.Context, ip string, a Args) error {
	var status struct {
		LayoutVersion int `json:"layoutVersion"`
		Nodes         []struct {
			ID string `json:"id"`
		} `json:"nodes"`
	}
	// The admin API can start a moment after the S3 port.
	var err error
	for i := 0; i < 30; i++ {
		if _, err = m.garage(ctx, ip, a.AdminToken, "GET", "/v2/GetClusterStatus", nil, &status); err == nil {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(m.poll()):
		}
	}
	if err != nil {
		return err
	}
	if status.LayoutVersion == 0 {
		if len(status.Nodes) != 1 {
			return errors.New("expected exactly one storage node")
		}
		role := map[string]any{"id": status.Nodes[0].ID, "zone": "dc1", "capacity": int64(100) << 30, "tags": []string{}}
		if _, err := m.garage(ctx, ip, a.AdminToken, "POST", "/v2/UpdateClusterLayout",
			map[string]any{"roles": []any{role}}, nil); err != nil {
			return err
		}
		if _, err := m.garage(ctx, ip, a.AdminToken, "POST", "/v2/ApplyClusterLayout",
			map[string]any{"version": 1}, nil); err != nil {
			return err
		}
	}
	code, err := m.garage(ctx, ip, a.AdminToken, "POST", "/v2/ImportKey",
		map[string]any{"accessKeyId": a.AccessKey, "secretAccessKey": a.SecretKey, "name": "app"}, nil)
	if err != nil && code != http.StatusConflict {
		return err
	}
	var bucket struct {
		ID string `json:"id"`
	}
	code, err = m.garage(ctx, ip, a.AdminToken, "GET", "/v2/GetBucketInfo?globalAlias="+a.Database, nil, &bucket)
	if code == http.StatusNotFound {
		_, err = m.garage(ctx, ip, a.AdminToken, "POST", "/v2/CreateBucket",
			map[string]any{"globalAlias": a.Database}, &bucket)
	}
	if err != nil {
		return err
	}
	_, err = m.garage(ctx, ip, a.AdminToken, "POST", "/v2/AllowBucketKey", map[string]any{
		"bucketId": bucket.ID, "accessKeyId": a.AccessKey,
		"permissions": map[string]bool{"read": true, "write": true, "owner": true},
	}, nil)
	return err
}

// Remove deletes an add-on's container and, only when asked, its data.
func (m *Manager) Remove(ctx context.Context, name string, deleteData bool) (map[string]any, error) {
	if !nameRe.MatchString(name) {
		return nil, fmt.Errorf("invalid add-on name %q", name)
	}
	out, code, err := m.Exec(ctx, "docker", "rm", "--force", "--", name)
	if (err != nil || code != 0) && !strings.Contains(out, "No such container") {
		return nil, fmt.Errorf("docker rm failed (exit %d): %s", code, clip(out))
	}
	if deleteData {
		out, code, err := m.Exec(ctx, "docker", "volume", "rm", "--", Volume(name))
		if (err != nil || code != 0) && !strings.Contains(out, "no such volume") {
			return nil, fmt.Errorf("docker volume rm failed (exit %d): %s", code, clip(out))
		}
		if err := os.RemoveAll(filepath.Join(m.Dir, name)); err != nil {
			return nil, err
		}
	}
	return map[string]any{"name": name, "removed": true, "dataDeleted": deleteData}, nil
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 800 {
		return s[len(s)-800:]
	}
	return s
}

// ValidName reports whether name is an add-on container name.
func ValidName(name string) bool { return nameRe.MatchString(name) }

// KnownImage reports whether img is one of the images an add-on of kind runs.
func KnownImage(kind, img string) bool {
	for _, i := range specs[kind].images {
		if i == img {
			return true
		}
	}
	return false
}
