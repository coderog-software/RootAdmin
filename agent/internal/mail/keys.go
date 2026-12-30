package mail

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// dkim returns the domain's public DKIM key, making the key pair the first
// time. The private key goes to the engine only: the panel never sees it.
// The engine's own rotation is off, because it would change DNS records
// that people publish by hand.
func (m *Manager) dkim(ctx context.Context, a *api, domain string) (string, error) {
	read := func() (string, error) {
		keys, err := a.find(ctx, "DkimSignature", object{"domainId": domain}, "selector", "publicKey")
		if err != nil {
			return "", err
		}
		for _, k := range keys {
			if str(k, "selector") == Selector {
				return strings.Join(strings.Fields(str(k, "publicKey")), ""), nil
			}
		}
		return "", nil
	}
	if pub, err := read(); err != nil || pub != "" {
		return pub, err
	}
	// RSA 2048: the one kind every receiver checks.
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return "", err
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return "", err
	}
	_, err = a.create(ctx, "DkimSignature", object{
		"@type": "Dkim1RsaSha256", "domainId": domain, "selector": Selector, "stage": "active",
		"privateKey": object{"@type": "Text", "secret": string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))},
	})
	if err != nil {
		return "", err
	}
	return read()
}

type certificate struct {
	cert, key string
	leaf      *x509.Certificate
	sum       string
}

const maxPEM = 256 << 10

// findCertificate looks for the hostname's certificate in Caddy's storage
// (certificates/<issuer>/<host>/<host>.crt and .key), newest first. Caddy
// gets and renews it; the mail engine only borrows it.
func (m *Manager) findCertificate(host string) *certificate {
	if !ValidHost(host) {
		return nil
	}
	paths, _ := filepath.Glob(filepath.Join(m.CaddyDir, "certificates", "*", host, host+".crt"))
	var best *certificate
	for _, p := range paths {
		crt, err1 := readSmall(p)
		key, err2 := readSmall(strings.TrimSuffix(p, ".crt") + ".key")
		if err1 != nil || err2 != nil {
			continue
		}
		block, _ := pem.Decode(crt)
		if block == nil {
			continue
		}
		leaf, err := x509.ParseCertificate(block.Bytes)
		if err != nil || leaf.VerifyHostname(host) != nil || time.Now().After(leaf.NotAfter) {
			continue
		}
		if best == nil || leaf.NotAfter.After(best.leaf.NotAfter) {
			sum := sha256.Sum256(append(append([]byte{}, crt...), key...))
			best = &certificate{string(crt), string(key), leaf, hex.EncodeToString(sum[:])}
		}
	}
	return best
}

// readSmall reads a regular file. Caddy's folder belongs to Caddy's user, so
// links in it are not followed.
func readSmall(path string) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, os.ErrInvalid
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, maxPEM))
}

// syncCertificate gives the engine Caddy's certificate when it changed.
// Open connections are kept.
func (m *Manager) syncCertificate(ctx context.Context, a *api, s *state) error {
	c := m.findCertificate(s.Hostname)
	if c == nil || c.sum == s.CertSum {
		return nil
	}
	o := object{
		"certificate": object{"@type": "Text", "value": c.cert},
		"privateKey":  object{"@type": "Text", "secret": c.key},
	}
	if s.CertID != "" {
		if a.update(ctx, "Certificate", s.CertID, o) != nil {
			s.CertID = "" // gone or unusable: add it as new
		}
	}
	if s.CertID == "" {
		id, err := a.create(ctx, "Certificate", o)
		if err != nil {
			return err
		}
		s.CertID = id
		if err := a.update(ctx, "SystemSettings", "singleton", object{"defaultCertificateId": id}); err != nil {
			return err
		}
	}
	if _, err := a.create(ctx, "Action", object{"@type": "ReloadTlsCertificates"}); err != nil {
		return err
	}
	s.CertSum = c.sum
	return m.save(s)
}

// Watch keeps the engine's certificate up to date with Caddy's.
func (m *Manager) Watch(ctx context.Context, every time.Duration, warn func(error)) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if m.Installed() != "" {
			func() {
				m.mu.Lock()
				defer m.mu.Unlock()
				a, s, err := m.open()
				if err == nil {
					err = m.syncCertificate(ctx, a, s)
				}
				if err != nil && ctx.Err() == nil {
					warn(err)
				}
			}()
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
