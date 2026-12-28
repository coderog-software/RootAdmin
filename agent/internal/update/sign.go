package update

import (
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"errors"
)

// ReleaseKeys are the public keys that sign releases (ADR 0050), as base64
// PKIX: the same list as RELEASE_KEYS in scripts/install.sh and
// scripts/rootadmin-update. The private key is not on GitHub.
var ReleaseKeys = []string{
	"MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEDA+da8ThQedY5ign1v7UTujCN16XGHbPykw8yS2R8HpAKNJhSPlpBVoFCSWQJA9yiG+p9miPocsHDwQRfB2lfA==",
}

// verify checks an ECDSA P-256 signature over the SHA-256 of sums, as made by
// "openssl dgst -sha256 -sign". One matching key is enough. Without keys
// nothing verifies.
func verify(sums, sig []byte, keys []string) error {
	hash := sha256.Sum256(sums)
	for _, k := range keys {
		der, err := base64.StdEncoding.DecodeString(k)
		if err != nil {
			continue
		}
		pub, err := x509.ParsePKIXPublicKey(der)
		if err != nil {
			continue
		}
		if ec, ok := pub.(*ecdsa.PublicKey); ok && ecdsa.VerifyASN1(ec, hash[:], sig) {
			return nil
		}
	}
	return errors.New("not signed with a RootAdmin release key")
}
