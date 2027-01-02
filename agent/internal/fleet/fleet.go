// Package fleet links servers for projects that run on more than one of
// them (module M16 part 2, ADR 0027):
//
//   - a WireGuard mesh ("ra-mesh") so servers reach each other privately,
//     with keys made here that never leave this server;
//   - a private image registry on one server, reachable only over the mesh,
//     with TLS both ways (servers prove themselves with client certificates);
//   - pushing a built image to it and pulling it on the other servers.
//
// Every action is a fixed program with validated arguments; no shell.
package fleet

import (
	"context"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	// Interface is the WireGuard interface the agent owns. Nothing else is touched.
	Interface = "ra-mesh"
	// RegistryContainer runs the image registry on the registry server.
	RegistryContainer = "ra-registry"
	// RegistryImage is pinned to the official Distribution registry, major 3.
	RegistryImage = "registry:3"
	// MaxPeers bounds one mesh.
	MaxPeers = 250
)

// Exec runs a program and returns its combined output. Replaceable in tests.
type Exec func(ctx context.Context, name string, args ...string) (output string, exitCode int, err error)

// Manager keeps the mesh and registry state of this server.
type Manager struct {
	Exec Exec
	// Dir holds keys and state, mode 0700 (<data_dir>/fleet).
	Dir string
	// CertsDir is Docker's per-registry trust directory (/etc/docker/certs.d).
	CertsDir string
	// Dial checks a TCP address answers. Replaceable in tests.
	Dial func(ctx context.Context, addr string) error
}

// state is what Restore needs after a reboot: the kernel forgets the
// interface. Port is 0 in a file from before it was kept here.
type state struct {
	Address string `json:"address"`
	Bits    int    `json:"bits,omitempty"`
	Port    int    `json:"port,omitempty"`
	Peers   []Peer `json:"peers,omitempty"`
}

func (m *Manager) run(ctx context.Context, name string, args ...string) (string, error) {
	out, code, err := m.Exec(ctx, name, args...)
	if err != nil || code != 0 {
		if err == nil {
			err = fmt.Errorf("exit %d", code)
		}
		return out, fmt.Errorf("%s %s: %v: %s", name, strings.Join(args, " "), err, clip(out))
	}
	return out, nil
}

// Address is this server's mesh address, or "" before it joined.
func (m *Manager) Address() string { return m.load().Address }

func (m *Manager) load() state {
	var s state
	raw, err := os.ReadFile(filepath.Join(m.Dir, "state.json"))
	if err != nil || json.Unmarshal(raw, &s) != nil {
		return state{}
	}
	return s
}

func (m *Manager) save(s state) error {
	raw, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return writePrivate(filepath.Join(m.Dir, "state.json"), raw)
}

// ---- WireGuard mesh ----

// InitArgs joins this server to the mesh.
type InitArgs struct {
	// Address is this server's mesh address with prefix, e.g. 10.88.0.3/16.
	Address    string `json:"address"`
	ListenPort int    `json:"listenPort"`
}

// Peer is another server in the mesh.
type Peer struct {
	PublicKey string `json:"publicKey"`
	// Endpoint is where its WireGuard listens (public IP:port).
	Endpoint string `json:"endpoint"`
	// Address is its mesh address (no prefix).
	Address string `json:"address"`
}

func meshPrefix(s string) (net.IP, *net.IPNet, error) {
	ip, n, err := net.ParseCIDR(s)
	if err != nil || ip.To4() == nil || !ip.IsPrivate() {
		return nil, nil, fmt.Errorf("mesh address %q must be a private IPv4 address with a prefix", s)
	}
	if ones, _ := n.Mask.Size(); ones < 8 || ones > 30 {
		return nil, nil, fmt.Errorf("mesh prefix /%d is out of range", ones)
	}
	return ip, n, nil
}

var wgKey = regexp.MustCompile(`^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$`)

// ValidPeer checks one peer before it reaches wg.
func ValidPeer(p Peer) error {
	if !wgKey.MatchString(p.PublicKey) {
		return errors.New("invalid WireGuard public key")
	}
	host, port, err := net.SplitHostPort(p.Endpoint)
	if err != nil {
		return fmt.Errorf("invalid endpoint %q", p.Endpoint)
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return fmt.Errorf("invalid endpoint port in %q", p.Endpoint)
	}
	if ip := net.ParseIP(host); ip == nil || ip.To4() == nil || ip.IsUnspecified() || ip.IsMulticast() {
		return fmt.Errorf("endpoint %q must be an IPv4 address", p.Endpoint)
	}
	if ip := net.ParseIP(p.Address); ip == nil || ip.To4() == nil || !ip.IsPrivate() {
		return fmt.Errorf("peer mesh address %q must be private IPv4", p.Address)
	}
	return nil
}

// privateKey makes (once) and reads this server's WireGuard key.
func (m *Manager) privateKey() (path, public string, err error) {
	path = filepath.Join(m.Dir, "wg.key")
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		k, gerr := ecdh.X25519().GenerateKey(rand.Reader)
		if gerr != nil {
			return "", "", gerr
		}
		raw = []byte(base64.StdEncoding.EncodeToString(k.Bytes()) + "\n")
		if err := writePrivate(path, raw); err != nil {
			return "", "", err
		}
	} else if err != nil {
		return "", "", err
	}
	b, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(b) != 32 {
		return "", "", fmt.Errorf("%s is not a WireGuard key", path)
	}
	k, err := ecdh.X25519().NewPrivateKey(b)
	if err != nil {
		return "", "", err
	}
	return path, base64.StdEncoding.EncodeToString(k.PublicKey().Bytes()), nil
}

// MeshInit creates the interface with this server's key and address.
// Returns the public key; the private key stays in Dir.
func (m *Manager) MeshInit(ctx context.Context, a InitArgs) (map[string]any, error) {
	ip, n, err := meshPrefix(a.Address)
	if err != nil {
		return nil, err
	}
	if a.ListenPort < 1024 || a.ListenPort > 65535 {
		return nil, errors.New("listen port must be 1024-65535")
	}
	if err := os.MkdirAll(m.Dir, 0o700); err != nil {
		return nil, err
	}
	s := m.load() // joining again keeps the peers
	s.Address, s.Port = ip.String(), a.ListenPort
	s.Bits, _ = n.Mask.Size()
	pub, err := m.up(ctx, s)
	if err != nil {
		return nil, err
	}
	if err := m.save(s); err != nil {
		return nil, err
	}
	return map[string]any{"publicKey": pub, "address": s.Address, "listenPort": s.Port}, nil
}

// up makes the interface if it is missing and gives it its key and address.
func (m *Manager) up(ctx context.Context, s state) (public string, err error) {
	keyPath, pub, err := m.privateKey()
	if err != nil {
		return "", err
	}
	if _, err := m.run(ctx, "ip", "link", "show", "dev", Interface); err != nil {
		if _, err := m.run(ctx, "ip", "link", "add", "dev", Interface, "type", "wireguard"); err != nil {
			return "", fmt.Errorf("cannot create the WireGuard interface (is wireguard-tools installed and the kernel module available?): %w", err)
		}
	}
	for _, args := range [][]string{
		{"wg", "set", Interface, "listen-port", strconv.Itoa(s.Port), "private-key", keyPath},
		{"ip", "address", "replace", fmt.Sprintf("%s/%d", s.Address, s.Bits), "dev", Interface},
		{"ip", "link", "set", "up", "dev", Interface},
	} {
		if _, err := m.run(ctx, args[0], args[1:]...); err != nil {
			return "", err
		}
	}
	return pub, nil
}

// Restore brings the mesh back when the agent starts: after a reboot the
// interface is gone. Does nothing on a server that never joined.
func (m *Manager) Restore(ctx context.Context) error {
	s := m.load()
	if s.Address == "" {
		return nil
	}
	if s.Port == 0 {
		// Joined with an older agent: keep what the running interface has.
		out, err := m.run(ctx, "wg", "show", Interface, "dump")
		if err != nil {
			return fmt.Errorf("the mesh has to be joined again from the panel: %w", err)
		}
		lines := strings.Split(strings.TrimSpace(out), "\n")
		own := strings.Split(lines[0], "\t")
		if len(own) < 3 {
			return errors.New("the mesh has to be joined again from the panel")
		}
		s.Bits = 16
		if s.Port, err = strconv.Atoi(own[2]); err != nil {
			return err
		}
		for _, line := range lines[1:] {
			if f := strings.Split(line, "\t"); len(f) >= 4 {
				p := Peer{PublicKey: f[0], Endpoint: f[2], Address: strings.TrimSuffix(f[3], "/32")}
				if ValidPeer(p) == nil {
					s.Peers = append(s.Peers, p)
				}
			}
		}
		if err := m.save(s); err != nil {
			return err
		}
	}
	if _, err := m.up(ctx, s); err != nil {
		return err
	}
	_, err := m.MeshApply(ctx, s.Peers)
	return err
}

// StartStranded starts the containers Docker could not start at boot because
// the mesh address they publish on did not exist yet; Docker does not try
// again. Containers that were stopped on purpose stay stopped. It waits for
// Docker, and returns the names of the ones it started.
func (m *Manager) StartStranded(ctx context.Context) ([]string, error) {
	addr := m.Address()
	if addr == "" {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	var out string
	for {
		var err error
		if out, err = m.run(ctx, "docker", "ps", "--all", "--quiet", "--filter", "label=rootadmin.managed=true",
			"--filter", "status=exited", "--filter", "status=created"); err == nil {
			break
		}
		select {
		case <-ctx.Done():
			return nil, err
		case <-time.After(5 * time.Second):
		}
	}
	ids := strings.Fields(out)
	if len(ids) == 0 {
		return nil, nil
	}
	out, err := m.run(ctx, "docker", append([]string{"inspect", "--format",
		`{"name":{{json .Name}},"error":{{json .State.Error}},"ports":{{json .HostConfig.PortBindings}}}`, "--"}, ids...)...)
	if err != nil {
		return nil, err
	}
	var started []string
	var failed error
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		var c struct {
			Name  string
			Error string
			Ports map[string][]struct{ HostIp string }
		}
		if json.Unmarshal([]byte(line), &c) != nil || c.Error == "" {
			continue
		}
		onMesh := false
		for _, bindings := range c.Ports {
			for _, b := range bindings {
				onMesh = onMesh || b.HostIp == addr
			}
		}
		if !onMesh {
			continue
		}
		name := strings.TrimPrefix(c.Name, "/")
		if _, err := m.run(ctx, "docker", "start", "--", name); err != nil {
			failed = errors.Join(failed, err)
			continue
		}
		started = append(started, name)
	}
	return started, failed
}

// MeshApply makes the peer list exactly the one given.
func (m *Manager) MeshApply(ctx context.Context, peers []Peer) (map[string]any, error) {
	s := m.load()
	if s.Address == "" {
		return nil, errors.New("this server has not joined the mesh yet")
	}
	if len(peers) > MaxPeers {
		return nil, fmt.Errorf("too many peers (%d, max %d)", len(peers), MaxPeers)
	}
	want := map[string]bool{}
	for _, p := range peers {
		if err := ValidPeer(p); err != nil {
			return nil, err
		}
		want[p.PublicKey] = true
	}
	out, err := m.run(ctx, "wg", "show", Interface, "peers")
	if err != nil {
		return nil, err
	}
	removed := 0
	for _, pk := range strings.Fields(out) {
		if !want[pk] && wgKey.MatchString(pk) {
			if _, err := m.run(ctx, "wg", "set", Interface, "peer", pk, "remove"); err != nil {
				return nil, err
			}
			removed++
		}
	}
	for _, p := range peers {
		if _, err := m.run(ctx, "wg", "set", Interface, "peer", p.PublicKey,
			"endpoint", p.Endpoint, "allowed-ips", p.Address+"/32", "persistent-keepalive", "25"); err != nil {
			return nil, err
		}
	}
	s.Peers = peers
	if err := m.save(s); err != nil {
		return nil, err
	}
	return map[string]any{"peers": len(peers), "removed": removed}, nil
}

// MeshStatus lists peers and when each was last heard from.
func (m *Manager) MeshStatus(ctx context.Context, now time.Time) (map[string]any, error) {
	addr := m.Address()
	if addr == "" {
		return map[string]any{"joined": false}, nil
	}
	out, err := m.run(ctx, "wg", "show", Interface, "dump")
	if err != nil {
		return nil, err
	}
	return map[string]any{"joined": true, "address": addr, "peers": parseDump(out, now)}, nil
}

// parseDump reads `wg show <if> dump`: the first line is the interface,
// then one tab-separated line per peer.
func parseDump(out string, now time.Time) []map[string]any {
	peers := []map[string]any{}
	for i, line := range strings.Split(strings.TrimSpace(out), "\n") {
		f := strings.Split(line, "\t")
		if i == 0 || len(f) < 8 {
			continue
		}
		hs, _ := strconv.ParseInt(f[4], 10, 64)
		p := map[string]any{"publicKey": f[0], "endpoint": f[2], "allowedIps": f[3]}
		if hs > 0 {
			p["lastHandshakeSeconds"] = int(now.Sub(time.Unix(hs, 0)).Seconds())
		}
		peers = append(peers, p)
	}
	return peers
}

// ---- Registry and its certificates ----

var keyName = regexp.MustCompile(`^(registry-client|registry-server)$`)

// PublicKey makes (once) an ECDSA P-256 key for name and returns its public
// key as PEM, for the panel to put in a certificate. The key stays here.
func (m *Manager) PublicKey(name string) (map[string]any, error) {
	if !keyName.MatchString(name) {
		return nil, fmt.Errorf("unknown key %q", name)
	}
	if err := os.MkdirAll(m.Dir, 0o700); err != nil {
		return nil, err
	}
	path := filepath.Join(m.Dir, name+".key")
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		k, gerr := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if gerr != nil {
			return nil, gerr
		}
		der, merr := x509.MarshalPKCS8PrivateKey(k)
		if merr != nil {
			return nil, merr
		}
		raw = pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
		if err := writePrivate(path, raw); err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, fmt.Errorf("%s is not a PEM key", path)
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	signer, ok := k.(*ecdsa.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("%s is not an ECDSA key", path)
	}
	spki, err := x509.MarshalPKIXPublicKey(&signer.PublicKey)
	if err != nil {
		return nil, err
	}
	return map[string]any{"publicKey": string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: spki}))}, nil
}

// RegistryHost is ip:port on a private network.
var registryHost = regexp.MustCompile(`^(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$`)

func validHost(h string) error {
	m := registryHost.FindStringSubmatch(h)
	if m == nil {
		return fmt.Errorf("registry %q must be a private IPv4 address and port", h)
	}
	ip := net.ParseIP(m[1])
	if ip == nil || !ip.IsPrivate() {
		return fmt.Errorf("registry %q must be on a private network", h)
	}
	if p, _ := strconv.Atoi(m[2]); p < 1024 || p > 65535 {
		return fmt.Errorf("registry port in %q must be 1024-65535", h)
	}
	return nil
}

// checkCert makes sure a PEM certificate parses and, when key is set, that it
// carries the public key of this server's key file of that name.
func (m *Manager) checkCert(pemText, key string) error {
	block, _ := pem.Decode([]byte(pemText))
	if block == nil || block.Type != "CERTIFICATE" {
		return errors.New("not a PEM certificate")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return err
	}
	if key == "" {
		return nil
	}
	pub, err := m.PublicKey(key)
	if err != nil {
		return err
	}
	pb, _ := pem.Decode([]byte(pub["publicKey"].(string)))
	if pb == nil || string(pb.Bytes) != string(cert.RawSubjectPublicKeyInfo) {
		return fmt.Errorf("the certificate is not for this server's %s key", key)
	}
	return nil
}

// TrustArgs tells Docker here how to reach the registry.
type TrustArgs struct {
	Host       string `json:"host"`
	CA         string `json:"ca"`
	ClientCert string `json:"clientCert"`
}

// RegistryTrust writes Docker's per-registry files: the CA that signed the
// registry's certificate, and this server's client certificate and key.
// Docker reads them on each pull and push; no restart is needed.
func (m *Manager) RegistryTrust(a TrustArgs) (map[string]any, error) {
	if err := validHost(a.Host); err != nil {
		return nil, err
	}
	if err := m.checkCert(a.CA, ""); err != nil {
		return nil, fmt.Errorf("CA: %w", err)
	}
	if err := m.checkCert(a.ClientCert, "registry-client"); err != nil {
		return nil, fmt.Errorf("client certificate: %w", err)
	}
	key, err := os.ReadFile(filepath.Join(m.Dir, "registry-client.key"))
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(m.CertsDir, a.Host)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	for name, data := range map[string][]byte{
		"ca.crt": []byte(a.CA), "client.cert": []byte(a.ClientCert), "client.key": key,
	} {
		if err := writePrivate(filepath.Join(dir, name), data); err != nil {
			return nil, err
		}
	}
	return map[string]any{"host": a.Host, "trusted": true}, nil
}

// registryConfig: TLS 1.3 only, and a client certificate from the panel's
// CA is required for every request (pull and push alike). A file, because
// list settings such as clientcas cannot be set from the environment.
const registryConfig = `version: 0.1
log:
  level: info
storage:
  filesystem:
    rootdirectory: /var/lib/registry
  delete:
    enabled: true
http:
  addr: :5000
  tls:
    certificate: /certs/server.crt
    key: /certs/server.key
    clientcas:
      - /certs/ca.crt
    minimumtls: tls1.3
`

// RunArgs starts the registry on this server's mesh address.
type RunArgs struct {
	Port       int    `json:"port"`
	CA         string `json:"ca"`
	ServerCert string `json:"serverCert"`
}

// RegistryRun starts (or replaces) the registry container, listening only on
// the mesh address, with TLS and client certificates required.
func (m *Manager) RegistryRun(ctx context.Context, a RunArgs) (map[string]any, error) {
	addr := m.Address()
	if addr == "" {
		return nil, errors.New("join the mesh before running the registry: it listens only there")
	}
	if a.Port < 1024 || a.Port > 65535 {
		return nil, errors.New("registry port must be 1024-65535")
	}
	if err := m.checkCert(a.CA, ""); err != nil {
		return nil, fmt.Errorf("CA: %w", err)
	}
	if err := m.checkCert(a.ServerCert, "registry-server"); err != nil {
		return nil, fmt.Errorf("server certificate: %w", err)
	}
	certs := filepath.Join(m.Dir, "registry")
	if err := os.MkdirAll(certs, 0o700); err != nil {
		return nil, err
	}
	key, err := os.ReadFile(filepath.Join(m.Dir, "registry-server.key"))
	if err != nil {
		return nil, err
	}
	for name, data := range map[string][]byte{
		"ca.crt": []byte(a.CA), "server.crt": []byte(a.ServerCert), "server.key": key,
		"config.yml": []byte(registryConfig),
	} {
		if err := writePrivate(filepath.Join(certs, name), data); err != nil {
			return nil, err
		}
	}
	_, _, _ = m.Exec(ctx, "docker", "rm", "--force", "--", RegistryContainer)
	host := net.JoinHostPort(addr, strconv.Itoa(a.Port))
	if _, err := m.run(ctx, "docker", "run", "--detach", "--name", RegistryContainer,
		"--restart", "unless-stopped",
		"--security-opt", "no-new-privileges",
		"--label", "rootadmin.managed=true",
		"--publish", host+":5000",
		"--volume", "ra-registry:/var/lib/registry",
		"--volume", certs+":/certs:ro",
		"--", RegistryImage, "serve", "/certs/config.yml"); err != nil {
		return nil, err
	}
	deadline := time.Now().Add(30 * time.Second)
	for {
		if err := m.Dial(ctx, host); err == nil {
			break
		} else if time.Now().After(deadline) {
			logs, _, _ := m.Exec(ctx, "docker", "logs", "--tail", "30", "--", RegistryContainer)
			return nil, fmt.Errorf("the registry did not start: %v; %s", err, clip(logs))
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}
	return map[string]any{"host": host, "running": true}, nil
}

// ---- Images ----

var localImage = regexp.MustCompile(`^rootadmin/[a-z0-9][a-z0-9-]{0,39}:[A-Za-z0-9_.-]{1,64}$`)

// RemoteImage is a RootAdmin image in a private registry: host:port/rootadmin/name:tag.
var remoteImage = regexp.MustCompile(`^(\d{1,3}(?:\.\d{1,3}){3}:\d{2,5})/(rootadmin/[a-z0-9][a-z0-9-]{0,39}:[A-Za-z0-9_.-]{1,64})$`)

// ValidRemoteImage checks a registry image name, and that the registry is private.
func ValidRemoteImage(s string) error {
	m := remoteImage.FindStringSubmatch(s)
	if m == nil {
		return fmt.Errorf("invalid registry image %q", s)
	}
	return validHost(m[1])
}

// Push tags a local build and pushes it to the registry.
func (m *Manager) Push(ctx context.Context, image, target string, log io.Writer) (map[string]any, error) {
	if !localImage.MatchString(image) {
		return nil, fmt.Errorf("invalid image %q", image)
	}
	if err := ValidRemoteImage(target); err != nil {
		return nil, err
	}
	if !strings.HasSuffix(target, "/"+image) {
		return nil, errors.New("the target must be the same image in the registry")
	}
	fmt.Fprintf(log, "==> Pushing %s\n", target)
	if _, err := m.run(ctx, "docker", "tag", image, target); err != nil {
		return nil, err
	}
	if out, err := m.run(ctx, "docker", "push", "--quiet", target); err != nil {
		return nil, err
	} else {
		fmt.Fprintln(log, strings.TrimSpace(clip(out)))
	}
	return map[string]any{"image": target, "pushed": true}, nil
}

// Pull fetches an image from the registry.
func (m *Manager) Pull(ctx context.Context, image string, log io.Writer) (map[string]any, error) {
	if err := ValidRemoteImage(image); err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "==> Pulling %s\n", image)
	if _, err := m.run(ctx, "docker", "pull", "--quiet", image); err != nil {
		return nil, err
	}
	return map[string]any{"image": image, "pulled": true}, nil
}

// ---- helpers ----

func writePrivate(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 600 {
		return s[len(s)-600:]
	}
	return s
}
