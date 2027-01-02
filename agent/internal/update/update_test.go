package update

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		a, b string
		want bool
	}{
		{"0.2.0", "0.1.9", true}, {"0.10.0", "0.9.0", true}, {"v0.2.0", "0.2.0-beta.9", true},
		{"0.2.0-beta.10", "0.2.0-beta.9", true}, {"0.2.0-beta.1", "0.2.0", false},
		{"0.2.0", "v0.2.0", false}, {"0.1.0", "0.2.0", false}, {"0.2.0", "dev", false}, {"latest", "0.1.0", false},
	} {
		if got := Newer(c.a, c.b); got != c.want {
			t.Errorf("Newer(%s, %s) = %v", c.a, c.b, got)
		}
	}
}

var testKey, _ = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)

func public(t *testing.T, k *ecdsa.PrivateKey) string {
	t.Helper()
	der, err := x509.MarshalPKIXPublicKey(&k.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(der)
}

// release serves one agent release; sum "" means the right checksum.
func release(t *testing.T, version, body, sum string) string {
	t.Helper()
	name := fmt.Sprintf("rootadmin-agent_%s_linux_%s", version, runtime.GOARCH)
	if sum == "" {
		sum = fmt.Sprintf("%x", sha256.Sum256([]byte(body)))
	}
	sums := fmt.Sprintf("%s  other-%s\n%s  %s\n", strings.Repeat("0", 64), name, sum, name)
	hash := sha256.Sum256([]byte(sums))
	sig, err := ecdsa.SignASN1(rand.Reader, testKey, hash[:])
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v" + version + "/SHA256SUMS":
			io.WriteString(w, sums)
		case "/v" + version + "/SHA256SUMS.sig":
			w.Write(sig)
		case "/v" + version + "/" + name:
			io.WriteString(w, body)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func updater(t *testing.T, base string) *Updater {
	t.Helper()
	exe := filepath.Join(t.TempDir(), "rootadmin-agent")
	if err := os.WriteFile(exe, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	return &Updater{Exe: exe, Version: "v0.1.0", Base: base, Keys: []string{public(t, testKey)},
		Check: func(context.Context, string) (string, error) { return "rootadmin-agent v0.2.0\n", nil }}
}

func content(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func files(t *testing.T, u *Updater) int {
	t.Helper()
	list, err := os.ReadDir(filepath.Dir(u.Exe))
	if err != nil {
		t.Fatal(err)
	}
	return len(list)
}

func TestInstallThenConfirm(t *testing.T) {
	u := updater(t, release(t, "0.2.0", "new", ""))
	if err := u.Install(context.Background(), "0.2.0", io.Discard); err != nil {
		t.Fatal(err)
	}
	if content(t, u.Exe) != "new" || content(t, u.previous()) != "old" {
		t.Fatal("binaries not swapped")
	}
	if info, _ := os.Stat(u.Exe); info.Mode().Perm() != 0o755 {
		t.Fatalf("mode %v", info.Mode())
	}
	u.Version = "v0.2.0"
	if pending, back, err := u.Boot(); !pending || back || err != nil {
		t.Fatalf("boot: %v %v %v", pending, back, err)
	}
	u.Confirm()
	if n := files(t, u); n != 1 {
		t.Fatalf("%d files left", n)
	}
	if pending, back, _ := u.Boot(); pending || back {
		t.Fatal("still pending after confirm")
	}
}

func TestInstallRefusals(t *testing.T) {
	good := release(t, "0.2.0", "new", "")
	for name, c := range map[string]struct {
		base, to string
		check    func(context.Context, string) (string, error)
		want     string
	}{
		"older":       {good, "0.0.9", nil, "does not go back"},
		"same":        {good, "0.1.0", nil, "does not go back"},
		"not version": {good, "../0.2.0", nil, "not a release version"},
		"checksum":    {release(t, "0.2.0", "new", strings.Repeat("a", 64)), "0.2.0", nil, "does not match"},
		"missing":     {good, "0.3.0", nil, "HTTP 404"},
		"broken": {good, "0.2.0", func(context.Context, string) (string, error) {
			return "", fmt.Errorf("exec format error")
		}, "does not work"},
		"mislabelled": {good, "0.2.0", func(context.Context, string) (string, error) {
			return "rootadmin-agent v0.1.5", nil
		}, "is not version"},
	} {
		t.Run(name, func(t *testing.T) {
			u := updater(t, c.base)
			if c.check != nil {
				u.Check = c.check
			}
			err := u.Install(context.Background(), c.to, io.Discard)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("err = %v", err)
			}
			if content(t, u.Exe) != "old" || files(t, u) != 1 {
				t.Fatal("a refused update must change nothing")
			}
		})
	}
}

func TestUnsignedReleasesAreRefused(t *testing.T) {
	other, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	good := release(t, "0.2.0", "new", "")
	unsigned := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".sig") {
			http.NotFound(w, r)
			return
		}
		http.Redirect(w, r, good+r.URL.Path, http.StatusFound)
	}))
	t.Cleanup(unsigned.Close)
	for name, c := range map[string]struct {
		base string
		keys []string
		want string
	}{
		"another key":    {good, []string{public(t, other)}, "not signed"},
		"not a key":      {good, []string{"", "AAAA", "%"}, "not signed"},
		"no signature":   {unsigned.URL, []string{public(t, testKey)}, "no signature"},
		"one of several": {good, []string{public(t, other), public(t, testKey)}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			u := updater(t, c.base)
			u.Keys = c.keys
			err := u.Install(context.Background(), "0.2.0", io.Discard)
			if c.want == "" {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), c.want) || content(t, u.Exe) != "old" || files(t, u) != 1 {
				t.Fatalf("err = %v", err)
			}
		})
	}
	if verify([]byte("x"), nil, nil) == nil {
		t.Fatal("without keys nothing verifies")
	}
}

func TestCrashingBinaryGoesBack(t *testing.T) {
	u := updater(t, release(t, "0.2.0", "new", ""))
	if err := u.Install(context.Background(), "v0.2.0", io.Discard); err != nil {
		t.Fatal(err)
	}
	u.Version = "0.2.0"
	for i := range maxStarts {
		if pending, back, err := u.Boot(); !pending || back || err != nil {
			t.Fatalf("start %d: %v %v %v", i, pending, back, err)
		}
	}
	if _, back, err := u.Boot(); !back || err != nil {
		t.Fatalf("no rollback: %v", err)
	}
	if content(t, u.Exe) != "old" || files(t, u) != 1 {
		t.Fatal("the previous binary must be back")
	}
}

func TestBinaryReplacedByHand(t *testing.T) {
	u := updater(t, release(t, "0.2.0", "new", ""))
	if err := u.Install(context.Background(), "0.2.0", io.Discard); err != nil {
		t.Fatal(err)
	}
	u.Version = "0.3.0"
	if pending, back, err := u.Boot(); pending || back || err != nil {
		t.Fatalf("%v %v %v", pending, back, err)
	}
	if files(t, u) != 1 {
		t.Fatal("leftovers of the old trial")
	}
}

func TestUnit(t *testing.T) {
	for in, want := range map[string]string{
		"0::/system.slice/rootadmin-agent.service":           "rootadmin-agent.service",
		"3:cpu:/x\n1:name=systemd:/system.slice/a.service\n": "a.service",
		"0::/user.slice/user-0.slice/session-3.scope":        "",
		"": "",
	} {
		if got := Unit(in); got != want {
			t.Errorf("Unit(%q) = %q", in, got)
		}
	}
}

func TestPanelHost(t *testing.T) {
	root := t.TempDir()
	if PanelHost(root) {
		t.Fatal("empty root")
	}
	for _, p := range []string{Script, ReleaseFile} {
		f := filepath.Join(root, p)
		if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if !PanelHost(root) {
		t.Fatal("not detected")
	}
}
