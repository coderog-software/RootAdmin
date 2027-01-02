package fleet

import (
	"context"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type call []string

type fake struct {
	calls []call
	out   map[string]string
}

func (f *fake) exec(_ context.Context, name string, args ...string) (string, int, error) {
	c := append(call{name}, args...)
	f.calls = append(f.calls, c)
	key := strings.Join(c, " ")
	for prefix, out := range f.out {
		if strings.HasPrefix(key, prefix) {
			return out, 0, nil
		}
	}
	return "", 0, nil
}

func (f *fake) ran(prefix string) bool {
	for _, c := range f.calls {
		if strings.HasPrefix(strings.Join(c, " "), prefix) {
			return true
		}
	}
	return false
}

func newManager(t *testing.T) (*Manager, *fake) {
	f := &fake{out: map[string]string{}}
	dir := t.TempDir()
	return &Manager{
		Exec:     f.exec,
		Dir:      filepath.Join(dir, "fleet"),
		CertsDir: filepath.Join(dir, "certs.d"),
		Dial:     func(context.Context, string) error { return nil },
	}, f
}

func TestMeshInitKeepsKeyAndAddress(t *testing.T) {
	m, f := newManager(t)
	out, err := m.MeshInit(context.Background(), InitArgs{Address: "10.88.0.3/16", ListenPort: 51888})
	if err != nil {
		t.Fatal(err)
	}
	pub := out["publicKey"].(string)
	raw, _ := os.ReadFile(filepath.Join(m.Dir, "wg.key"))
	priv, _ := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	k, _ := ecdh.X25519().NewPrivateKey(priv)
	if base64.StdEncoding.EncodeToString(k.PublicKey().Bytes()) != pub {
		t.Fatal("public key does not match the stored private key")
	}
	if info, _ := os.Stat(filepath.Join(m.Dir, "wg.key")); info.Mode().Perm() != 0o600 {
		t.Fatalf("key mode %v", info.Mode().Perm())
	}
	for _, want := range []string{
		"ip link show dev ra-mesh",
		"wg set ra-mesh listen-port 51888 private-key " + filepath.Join(m.Dir, "wg.key"),
		"ip address replace 10.88.0.3/16 dev ra-mesh",
		"ip link set up dev ra-mesh",
	} {
		if !f.ran(want) {
			t.Fatalf("missing %q in %v", want, f.calls)
		}
	}
	if m.Address() != "10.88.0.3" {
		t.Fatalf("address %q", m.Address())
	}
	again, _ := m.MeshInit(context.Background(), InitArgs{Address: "10.88.0.3/16", ListenPort: 51888})
	if again["publicKey"] != pub {
		t.Fatal("the key must survive a second init")
	}
	for _, bad := range []string{"8.8.8.8/16", "10.88.0.3", "10.88.0.3/31", "10.88.0.3/4"} {
		if _, err := m.MeshInit(context.Background(), InitArgs{Address: bad, ListenPort: 51888}); err == nil {
			t.Fatalf("expected %q to be refused", bad)
		}
	}
}

func key(t *testing.T) string {
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(k.PublicKey().Bytes())
}

func TestMeshApplyMakesPeersExact(t *testing.T) {
	m, f := newManager(t)
	if _, err := m.MeshApply(context.Background(), nil); err == nil {
		t.Fatal("apply before join must fail")
	}
	if _, err := m.MeshInit(context.Background(), InitArgs{Address: "10.88.0.1/16", ListenPort: 51888}); err != nil {
		t.Fatal(err)
	}
	stale, keep := key(t), key(t)
	f.out["wg show ra-mesh peers"] = stale + "\n" + keep + "\n"
	out, err := m.MeshApply(context.Background(), []Peer{{PublicKey: keep, Endpoint: "203.0.113.7:51888", Address: "10.88.0.2"}})
	if err != nil {
		t.Fatal(err)
	}
	if out["removed"] != 1 || !f.ran("wg set ra-mesh peer "+stale+" remove") {
		t.Fatalf("stale peer not removed: %v", out)
	}
	if !f.ran("wg set ra-mesh peer " + keep + " endpoint 203.0.113.7:51888 allowed-ips 10.88.0.2/32 persistent-keepalive 25") {
		t.Fatalf("peer not set: %v", f.calls)
	}
	bad := []Peer{
		{PublicKey: "nope", Endpoint: "203.0.113.7:51888", Address: "10.88.0.2"},
		{PublicKey: keep, Endpoint: "example.com:51888", Address: "10.88.0.2"},
		{PublicKey: keep, Endpoint: "203.0.113.7:51888", Address: "8.8.8.8"},
		{PublicKey: keep, Endpoint: "203.0.113.7:0", Address: "10.88.0.2"},
	}
	for _, p := range bad {
		if _, err := m.MeshApply(context.Background(), []Peer{p}); err == nil {
			t.Fatalf("expected %+v to be refused", p)
		}
	}
}

func TestParseDump(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	out := "priv\tpub\t51888\toff\n" +
		"PEER1\t(none)\t203.0.113.7:51888\t10.88.0.2/32\t999990\t10\t20\t25\n" +
		"PEER2\t(none)\t(none)\t10.88.0.3/32\t0\t0\t0\t25\n"
	peers := parseDump(out, now)
	if len(peers) != 2 || peers[0]["lastHandshakeSeconds"] != 10 {
		t.Fatalf("parsed %v", peers)
	}
	if _, ok := peers[1]["lastHandshakeSeconds"]; ok {
		t.Fatal("a peer never heard from has no handshake")
	}
}

// signFor makes a certificate for a public key PEM, signed by a test CA.
func signFor(t *testing.T, pubPEM string, ca *ecdsa.PrivateKey, caCert *x509.Certificate) string {
	block, _ := pem.Decode([]byte(pubPEM))
	pub, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "x"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, caCert, pub, ca)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

func testCA(t *testing.T) (*ecdsa.PrivateKey, *x509.Certificate, string) {
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "ca"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	der, _ := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &k.PublicKey, k)
	c, _ := x509.ParseCertificate(der)
	return k, c, string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

func TestRegistryTrustAndRun(t *testing.T) {
	m, f := newManager(t)
	ca, caCert, caPEM := testCA(t)
	client, err := m.PublicKey("registry-client")
	if err != nil {
		t.Fatal(err)
	}
	again, _ := m.PublicKey("registry-client")
	if again["publicKey"] != client["publicKey"] {
		t.Fatal("the key must be made once")
	}
	if _, err := m.PublicKey("../etc/passwd"); err == nil {
		t.Fatal("unknown key names must be refused")
	}
	good := signFor(t, client["publicKey"].(string), ca, caCert)

	// A certificate for some other key is refused.
	other, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	spki, _ := x509.MarshalPKIXPublicKey(&other.PublicKey)
	wrong := signFor(t, string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: spki})), ca, caCert)
	if _, err := m.RegistryTrust(TrustArgs{Host: "10.88.0.1:5443", CA: caPEM, ClientCert: wrong}); err == nil {
		t.Fatal("a certificate for another key must be refused")
	}
	if _, err := m.RegistryTrust(TrustArgs{Host: "203.0.113.7:5443", CA: caPEM, ClientCert: good}); err == nil {
		t.Fatal("a public registry must be refused")
	}
	if _, err := m.RegistryTrust(TrustArgs{Host: "10.88.0.1:5443", CA: caPEM, ClientCert: good}); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"ca.crt", "client.cert", "client.key"} {
		info, err := os.Stat(filepath.Join(m.CertsDir, "10.88.0.1:5443", name))
		if err != nil || info.Mode().Perm() != 0o600 {
			t.Fatalf("%s: %v %v", name, err, info)
		}
	}

	server, _ := m.PublicKey("registry-server")
	serverCert := signFor(t, server["publicKey"].(string), ca, caCert)
	if _, err := m.RegistryRun(context.Background(), RunArgs{Port: 5443, CA: caPEM, ServerCert: serverCert}); err == nil {
		t.Fatal("the registry must not run before the server joined the mesh")
	}
	if _, err := m.MeshInit(context.Background(), InitArgs{Address: "10.88.0.1/16", ListenPort: 51888}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.RegistryRun(context.Background(), RunArgs{Port: 5443, CA: caPEM, ServerCert: good}); err == nil {
		t.Fatal("the client certificate is not a server certificate")
	}
	out, err := m.RegistryRun(context.Background(), RunArgs{Port: 5443, CA: caPEM, ServerCert: serverCert})
	if err != nil {
		t.Fatal(err)
	}
	if out["host"] != "10.88.0.1:5443" || !f.ran("docker run --detach --name ra-registry") {
		t.Fatalf("registry: %v %v", out, f.calls)
	}
	for _, c := range f.calls {
		joined := strings.Join(c, " ")
		if strings.HasPrefix(joined, "docker run") && !strings.Contains(joined, "--publish 10.88.0.1:5443:5000") {
			t.Fatalf("the registry must publish on the mesh address only: %s", joined)
		}
	}
	conf, err := os.ReadFile(filepath.Join(m.Dir, "registry", "config.yml"))
	if err != nil || !strings.Contains(string(conf), "clientcas:\n      - /certs/ca.crt") {
		t.Fatalf("the registry must require client certificates: %s %v", conf, err)
	}
}

func TestImagesStayPrivate(t *testing.T) {
	m, f := newManager(t)
	ctx := context.Background()
	if _, err := m.Push(ctx, "rootadmin/site:3", "10.88.0.1:5443/rootadmin/site:3", io.Discard); err != nil {
		t.Fatal(err)
	}
	if !f.ran("docker tag rootadmin/site:3 10.88.0.1:5443/rootadmin/site:3") || !f.ran("docker push --quiet 10.88.0.1:5443/rootadmin/site:3") {
		t.Fatalf("push: %v", f.calls)
	}
	bad := [][2]string{
		{"rootadmin/site:3", "203.0.113.7:5443/rootadmin/site:3"},
		{"rootadmin/site:3", "10.88.0.1:5443/rootadmin/other:3"},
		{"nginx:latest", "10.88.0.1:5443/nginx:latest"},
	}
	for _, b := range bad {
		if _, err := m.Push(ctx, b[0], b[1], io.Discard); err == nil {
			t.Fatalf("expected push %v to be refused", b)
		}
	}
	if _, err := m.Pull(ctx, "10.88.0.1:5443/rootadmin/site:3", io.Discard); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Pull(ctx, "docker.io/library/nginx:latest", io.Discard); err == nil {
		t.Fatal("pulls are only from the private registry")
	}
}

func TestRestoreAfterReboot(t *testing.T) {
	ctx := context.Background()
	m, f := newManager(t)
	if err := m.Restore(ctx); err != nil || len(f.calls) != 0 {
		t.Fatalf("a server that never joined: %v %v", err, f.calls)
	}
	if _, err := m.MeshInit(ctx, InitArgs{Address: "10.88.0.1/16", ListenPort: 51900}); err != nil {
		t.Fatal(err)
	}
	peer := key(t)
	if _, err := m.MeshApply(ctx, []Peer{{PublicKey: peer, Endpoint: "203.0.113.7:51888", Address: "10.88.0.2"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.MeshInit(ctx, InitArgs{Address: "10.88.0.1/16", ListenPort: 51900}); err != nil {
		t.Fatal(err) // joining again keeps the peers
	}
	restored := func() {
		t.Helper()
		f.calls = nil
		if err := m.Restore(ctx); err != nil {
			t.Fatal(err)
		}
		for _, want := range []string{
			"wg set ra-mesh listen-port 51900 private-key",
			"ip address replace 10.88.0.1/16 dev ra-mesh",
			"ip link set up dev ra-mesh",
			"wg set ra-mesh peer " + peer + " endpoint 203.0.113.7:51888 allowed-ips 10.88.0.2/32",
		} {
			if !f.ran(want) {
				t.Fatalf("missing %q in %v", want, f.calls)
			}
		}
	}
	restored()

	// Joined with an older agent, which kept only the address.
	if err := os.WriteFile(filepath.Join(m.Dir, "state.json"), []byte(`{"address":"10.88.0.1"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := m.Restore(ctx); err == nil {
		t.Fatal("without an interface there is nothing to restore from")
	}
	f.out["wg show ra-mesh dump"] = "priv\tpub\t51900\toff\n" + peer + "\t(none)\t203.0.113.7:51888\t10.88.0.2/32\t0\t0\t0\t25\n"
	restored()
	delete(f.out, "wg show ra-mesh dump")
	restored()
}

func TestStartStrandedLeavesStoppedContainers(t *testing.T) {
	ctx := context.Background()
	m, f := newManager(t)
	if _, err := m.MeshInit(ctx, InitArgs{Address: "10.88.0.1/16", ListenPort: 51888}); err != nil {
		t.Fatal(err)
	}
	f.out["docker ps"] = "a\nb\nc\n"
	f.out["docker inspect"] = `{"name":"/ra-registry","error":"failed to bind host port 10.88.0.1:5443/tcp","ports":{"5000/tcp":[{"HostIp":"10.88.0.1","HostPort":"5443"}]}}
{"name":"/stopped","error":"","ports":{"80/tcp":[{"HostIp":"10.88.0.1","HostPort":"20001"}]}}
{"name":"/local","error":"port is already allocated","ports":{"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"20002"}]}}
`
	started, err := m.StartStranded(ctx)
	if err != nil || strings.Join(started, " ") != "ra-registry" || f.ran("docker start -- stopped") || f.ran("docker start -- local") {
		t.Fatalf("%v %v %v", started, err, f.calls)
	}
}
