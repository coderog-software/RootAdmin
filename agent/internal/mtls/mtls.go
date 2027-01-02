// Package mtls gives the agent its own TLS identity for mutual TLS with the
// panel (M15 part 6, ADR 0025): an ECDSA P-256 key that never leaves this
// server and a self-signed certificate the panel pins. No certificate
// authority is involved, so there is nothing to issue, revoke or distribute.
package mtls

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"log/slog"
	"math/big"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/client"
	"github.com/coderog-software/rootadmin/agent/internal/config"
)

const (
	// Lifetime of a client certificate. The panel refuses more than 400 days.
	Lifetime = 365 * 24 * time.Hour
	// RenewBefore is how long before expiry the agent replaces its certificate.
	RenewBefore = 60 * 24 * time.Hour
	certFile    = "client.crt"
	keyFile     = "client.key"
)

// NewIdentity makes a fresh key pair and a self-signed client certificate.
func NewIdentity(commonName string, now time.Time) (certPEM, keyPEM []byte, err error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 127))
	if err != nil {
		return nil, nil, err
	}
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: commonName},
		NotBefore:    now.Add(-5 * time.Minute),
		NotAfter:     now.Add(Lifetime),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, nil, err
	}
	pk, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, nil, err
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
		pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pk}), nil
}

// Save writes the key (0600) and certificate into dir, each atomically.
func Save(dir string, certPEM, keyPEM []byte) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := writeFile(filepath.Join(dir, keyFile), keyPEM); err != nil {
		return err
	}
	return writeFile(filepath.Join(dir, certFile), certPEM)
}

func writeFile(path string, data []byte) error {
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

// Load reads the identity from dir. The key file must be private.
func Load(dir string) (tls.Certificate, error) {
	kp := filepath.Join(dir, keyFile)
	info, err := os.Stat(kp)
	if err != nil {
		return tls.Certificate{}, err
	}
	if info.Mode().Perm()&0o077 != 0 {
		return tls.Certificate{}, fmt.Errorf("%s must only be readable by its owner; run: chmod 600 %s", kp, kp)
	}
	cert, err := tls.LoadX509KeyPair(filepath.Join(dir, certFile), kp)
	if err != nil {
		return tls.Certificate{}, err
	}
	if cert.Leaf == nil {
		if cert.Leaf, err = x509.ParseCertificate(cert.Certificate[0]); err != nil {
			return tls.Certificate{}, err
		}
	}
	return cert, nil
}

// Manager moves an agent onto mutual TLS and keeps its certificate fresh.
type Manager struct {
	Config *config.Config
	Creds  *config.Credentials
	Client *client.Client
	Log    *slog.Logger
	Now    func() time.Time

	mu       sync.Mutex
	notAfter time.Time
	retryAt  time.Time
}

func (m *Manager) now() time.Time {
	if m.Now != nil {
		return m.Now()
	}
	return time.Now()
}

// Start switches the client to mutual TLS when this agent already has a
// pinned identity. Without one it does nothing (token only until offered).
func (m *Manager) Start() error {
	if m.Creds.MTLSURL == "" {
		return nil
	}
	cert, err := Load(m.Config.DataDir)
	if err != nil {
		return fmt.Errorf("mutual TLS identity: %w (enroll again to make a new one)", err)
	}
	if err := m.Client.UseMutualTLS(m.Creds.MTLSURL, cert, m.Creds.PanelPin); err != nil {
		return err
	}
	m.notAfter = cert.Leaf.NotAfter
	return nil
}

// AfterHeartbeat switches to mutual TLS when the panel offers it, and renews
// the certificate before it expires. Failures are logged and retried later.
func (m *Manager) AfterHeartbeat(ctx context.Context, res client.HeartbeatResult) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	if now.Before(m.retryAt) {
		return
	}
	var why string
	switch {
	case !m.Client.MutualTLS() && (res.MTLS != nil || res.Forbidden):
		why = "switching to mutual TLS"
	case m.Client.MutualTLS() && now.Add(RenewBefore).After(m.notAfter):
		why = "renewing the client certificate"
	case m.Client.MutualTLS() && res.MTLS != nil && res.MTLS.Pin == m.Creds.PanelPin && res.MTLS.Addr() != m.Creds.MTLSURL:
		// The panels' addresses changed (one added or removed, M16): same key, new list.
		if err := m.readdress(res.MTLS.Addr()); err != nil {
			m.Log.Warn("updating the panel addresses failed", "err", err)
		} else {
			m.Log.Info("panel addresses updated", "panels", m.Creds.MTLSURL)
		}
		return
	default:
		return
	}
	if err := m.rotate(ctx, now); err != nil {
		m.retryAt = now.Add(15 * time.Minute)
		m.Log.Warn(why+" failed; will retry", "err", err)
		return
	}
	m.Log.Info(why+": done", "panel", m.Creds.MTLSURL, "expires", m.notAfter.Format(time.DateOnly))
}

// readdress keeps the pinned identity and switches to a new address list.
func (m *Manager) readdress(addr string) error {
	cert, err := Load(m.Config.DataDir)
	if err != nil {
		return err
	}
	next := *m.Creds
	next.MTLSURL = addr
	if err := m.Client.UseMutualTLS(addr, cert, next.PanelPin); err != nil {
		return err
	}
	if err := m.Config.SaveCredentials(&next); err != nil {
		return err
	}
	*m.Creds = next
	return nil
}

// rotate makes a new identity, has the panel pin it (over the current
// connection), saves it, and only then switches over.
func (m *Manager) rotate(ctx context.Context, now time.Time) error {
	certPEM, keyPEM, err := NewIdentity("rootadmin-agent "+m.Creds.ServerID, now)
	if err != nil {
		return err
	}
	offer, err := m.Client.RegisterCert(ctx, string(certPEM))
	if err != nil {
		return err
	}
	if err := Save(m.Config.DataDir, certPEM, keyPEM); err != nil {
		return err
	}
	next := *m.Creds
	next.MTLSURL, next.PanelPin = offer.Addr(), offer.Pin
	if err := m.Config.SaveCredentials(&next); err != nil {
		return err
	}
	*m.Creds = next
	cert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return err
	}
	if cert.Leaf, err = x509.ParseCertificate(cert.Certificate[0]); err != nil {
		return err
	}
	if err := m.Client.UseMutualTLS(offer.Addr(), cert, offer.Pin); err != nil {
		return err
	}
	m.notAfter = cert.Leaf.NotAfter
	return nil
}
