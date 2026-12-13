package mtls

import (
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"context"

	"github.com/coderog-software/rootadmin/agent/internal/client"
	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/sysinfo"
)

func pinOf(der []byte) string {
	c, err := x509.ParseCertificate(der)
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(c.RawSubjectPublicKeyInfo)
	return hex.EncodeToString(sum[:])
}

func TestIdentityRoundTrip(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	certPEM, keyPEM, err := NewIdentity("rootadmin-agent test", now)
	if err != nil {
		t.Fatal(err)
	}
	if err := Save(dir, certPEM, keyPEM); err != nil {
		t.Fatal(err)
	}
	cert, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	if cert.Leaf.NotAfter.Sub(now) > 400*24*time.Hour {
		t.Fatalf("certificate lives too long: %v", cert.Leaf.NotAfter)
	}
	if cert.Leaf.PublicKeyAlgorithm != x509.ECDSA {
		t.Fatalf("want ECDSA, got %v", cert.Leaf.PublicKeyAlgorithm)
	}
	block, _ := pem.Decode(certPEM)
	if block == nil || cert.Leaf.CheckSignature(cert.Leaf.SignatureAlgorithm, cert.Leaf.RawTBSCertificate, cert.Leaf.Signature) != nil {
		t.Fatal("certificate is not self-signed")
	}
	// A key other users can read is refused.
	if err := os.Chmod(filepath.Join(dir, keyFile), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir); err == nil {
		t.Fatal("expected a readable key to be refused")
	}
}

// fakePanel has a plain endpoint (token only) and a mutual TLS endpoint that
// requires the pinned client certificate, like the real panel.
type fakePanel struct {
	mu     sync.Mutex
	pinned string
	plain  *httptest.Server
	mutual *httptest.Server
	hits   map[string]int
}

func newFakePanel(t *testing.T) *fakePanel {
	p := &fakePanel{hits: map[string]int{}}
	offer := func() map[string]string {
		return map[string]string{"url": p.mutual.URL, "pin": pinOf(p.mutual.Certificate().Raw)}
	}
	handler := func(mutual bool) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			p.mu.Lock()
			defer p.mu.Unlock()
			var peer string
			if r.TLS != nil && len(r.TLS.PeerCertificates) > 0 {
				peer = pinOf(r.TLS.PeerCertificates[0].Raw)
			}
			if p.pinned != "" && peer != p.pinned {
				w.WriteHeader(http.StatusForbidden)
				_, _ = io.WriteString(w, `{"error":"use mutual TLS"}`)
				return
			}
			key := r.URL.Path
			if mutual {
				key = "mutual " + key
			}
			p.hits[key]++
			switch r.URL.Path {
			case "/agent/v1/heartbeat":
				_ = json.NewEncoder(w).Encode(map[string]any{"heartbeatSeconds": 30, "mtls": offer()})
			case "/agent/v1/mtls":
				var in struct{ ClientCert string }
				_ = json.NewDecoder(r.Body).Decode(&in)
				block, _ := pem.Decode([]byte(in.ClientCert))
				p.pinned = pinOf(block.Bytes)
				_ = json.NewEncoder(w).Encode(map[string]any{"mtls": offer()})
			}
		}
	}
	p.plain = httptest.NewServer(handler(false))
	p.mutual = httptest.NewUnstartedServer(handler(true))
	p.mutual.TLS = &tls.Config{ClientAuth: tls.RequireAnyClientCert, MinVersion: tls.VersionTLS13}
	p.mutual.StartTLS()
	t.Cleanup(func() { p.plain.Close(); p.mutual.Close() })
	return p
}

func TestManagerSwitchesAndRenews(t *testing.T) {
	p := newFakePanel(t)
	dir := t.TempDir()
	cfg := &config.Config{ControlPlaneURL: p.plain.URL, DataDir: dir}
	creds := &config.Credentials{ServerID: "s1", Token: "ras_x"}
	c := client.New(p.plain.URL, creds.Token, "test")
	now := time.Now()
	m := &Manager{Config: cfg, Creds: creds, Client: c, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Now: func() time.Time { return now }}
	if err := m.Start(); err != nil || c.MutualTLS() {
		t.Fatalf("start without identity: mutual=%v err=%v", c.MutualTLS(), err)
	}
	ctx := context.Background()
	res, err := c.Heartbeat(ctx, sysinfo.Facts{}, sysinfo.Metrics{})
	if err != nil || res.MTLS == nil {
		t.Fatalf("heartbeat: %+v %v", res, err)
	}
	m.AfterHeartbeat(ctx, res)
	if !c.MutualTLS() || creds.MTLSURL != p.mutual.URL {
		t.Fatalf("did not switch: %+v", creds)
	}
	if _, err := c.Heartbeat(ctx, sysinfo.Facts{}, sysinfo.Metrics{}); err != nil {
		t.Fatal(err)
	}
	if p.hits["mutual /agent/v1/heartbeat"] != 1 {
		t.Fatalf("heartbeat did not use mutual TLS: %v", p.hits)
	}
	// The saved identity is used after a restart.
	saved, err := cfg.LoadCredentials()
	if err != nil || saved.PanelPin == "" {
		t.Fatalf("credentials not saved: %+v %v", saved, err)
	}
	c2 := client.New(p.plain.URL, creds.Token, "test")
	if err := (&Manager{Config: cfg, Creds: saved, Client: c2, Log: m.Log}).Start(); err != nil || !c2.MutualTLS() {
		t.Fatalf("restart: %v", err)
	}
	if _, err := c2.Heartbeat(ctx, sysinfo.Facts{}, sysinfo.Metrics{}); err != nil {
		t.Fatal(err)
	}

	// Close to expiry the certificate is replaced over mutual TLS.
	old := p.pinned
	now = now.Add(Lifetime - RenewBefore + time.Hour)
	m.AfterHeartbeat(ctx, client.HeartbeatResult{})
	if p.pinned == old || p.hits["mutual /agent/v1/mtls"] != 1 {
		t.Fatalf("not renewed: hits=%v", p.hits)
	}
	if _, err := c.Heartbeat(ctx, sysinfo.Facts{}, sysinfo.Metrics{}); err != nil {
		t.Fatalf("heartbeat after renewal: %v", err)
	}
}

func TestPinnedPanelOnly(t *testing.T) {
	p := newFakePanel(t)
	certPEM, keyPEM, err := NewIdentity("x", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	cert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		t.Fatal(err)
	}
	c := client.New(p.plain.URL, "ras_x", "test")
	wrong := hex.EncodeToString(make([]byte, 32))
	if err := c.UseMutualTLS(p.mutual.URL, cert, wrong); err != nil {
		t.Fatal(err)
	}
	_, err = c.Heartbeat(context.Background(), sysinfo.Facts{}, sysinfo.Metrics{})
	if !errors.Is(err, client.ErrPinMismatch) {
		t.Fatalf("want pin mismatch, got %v", err)
	}
	if err := c.UseMutualTLS("http://plain.example", cert, wrong); err == nil {
		t.Fatal("plain http must be refused for mutual TLS")
	}
}

func TestForbiddenTriggersRegistration(t *testing.T) {
	p := newFakePanel(t)
	c := client.New(p.plain.URL, "ras_x", "test")
	creds := &config.Credentials{ServerID: "s1", Token: "ras_x"}
	m := &Manager{Config: &config.Config{DataDir: t.TempDir()}, Creds: creds, Client: c, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	m.AfterHeartbeat(context.Background(), client.HeartbeatResult{Forbidden: true})
	if !c.MutualTLS() {
		t.Fatal("a refused token-only agent should register its certificate")
	}
}
