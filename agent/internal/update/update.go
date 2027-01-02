// Package update keeps the agent on the panel's version (ADR 0049). The
// panel only ever names a version: the agent downloads that release itself,
// checks it against the release's signed SHA256SUMS, refuses to go back to an older
// one, and returns to the binary it had when the new one cannot reach the
// panel.
package update

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// DefaultBase is where releases are published.
const DefaultBase = "https://github.com/coderog-software/RootAdmin/releases/download"

const (
	maxSums   = 1 << 20
	maxSig    = 1 << 10
	maxBinary = 200 << 20
	// maxStarts of a new binary that never reached the panel.
	maxStarts = 3
	// ConfirmWithin is how long a new binary has to reach the panel.
	ConfirmWithin = 5 * time.Minute
)

var versionRE = regexp.MustCompile(`^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-beta\.(\d{1,6}))?$`)

// parse returns major, minor, patch and beta; a release without a beta
// number sorts after all of its betas.
func parse(v string) ([4]int, bool) {
	m := versionRE.FindStringSubmatch(v)
	if m == nil {
		return [4]int{}, false
	}
	var out [4]int
	for i := range out {
		if m[i+1] == "" {
			out[i] = 1 << 30
			continue
		}
		out[i], _ = strconv.Atoi(m[i+1])
	}
	return out, true
}

// Valid reports whether v is a release version such as 0.2.0 or 0.2.0-beta.1.
func Valid(v string) bool { _, ok := parse(v); return ok }

// Newer reports whether a is a later release than b.
func Newer(a, b string) bool {
	x, ok1 := parse(a)
	y, ok2 := parse(b)
	if !ok1 || !ok2 {
		return false
	}
	for i := range x {
		if x[i] != y[i] {
			return x[i] > y[i]
		}
	}
	return false
}

// Updater replaces the running binary.
type Updater struct {
	// Exe is the agent's binary; Version the one running now.
	Exe, Version string
	// Base overrides DefaultBase (a mirror).
	Base string
	// Keys override ReleaseKeys (someone's own releases).
	Keys []string
	HTTP *http.Client
	// Check runs the downloaded binary against this server's configuration
	// and returns its output ("rootadmin-agent v0.2.0").
	Check func(ctx context.Context, path string) (string, error)
}

func (u *Updater) previous() string { return u.Exe + ".previous" }
func (u *Updater) marker() string   { return u.Exe + ".update.json" }

// pending is on disk from the swap until the new binary reached the panel.
type pending struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Starts int    `json:"starts"`
}

// Install downloads and checks release `to`, then puts it in place of the
// running binary. The caller restarts the agent.
func (u *Updater) Install(ctx context.Context, to string, log io.Writer) error {
	to = strings.TrimPrefix(to, "v")
	if !Valid(to) {
		return fmt.Errorf("%q is not a release version", to)
	}
	if !Newer(to, u.Version) {
		return fmt.Errorf("the agent runs %s and does not go back to %s", u.Version, to)
	}
	base := u.Base
	if base == "" {
		base = DefaultBase
	}
	base = strings.TrimRight(base, "/") + "/v" + to + "/"
	name := fmt.Sprintf("rootadmin-agent_%s_linux_%s", to, runtime.GOARCH)

	fmt.Fprintf(log, "Downloading %s\n", base+name)
	var sums bytes.Buffer
	if err := u.get(ctx, base+"SHA256SUMS", &sums, maxSums); err != nil {
		return err
	}
	var sig bytes.Buffer
	if err := u.get(ctx, base+"SHA256SUMS.sig", &sig, maxSig); err != nil {
		return fmt.Errorf("release %s has no signature: %w", to, err)
	}
	keys := u.Keys
	if len(keys) == 0 {
		keys = ReleaseKeys
	}
	if err := verify(sums.Bytes(), sig.Bytes(), keys); err != nil {
		return fmt.Errorf("release %s: %w", to, err)
	}
	want, err := sumFor(&sums, name)
	if err != nil {
		return err
	}
	// Next to the running binary, so the final rename is atomic.
	tmp, err := os.CreateTemp(filepath.Dir(u.Exe), ".rootadmin-agent-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	hash := sha256.New()
	if err := u.get(ctx, base+name, io.MultiWriter(tmp, hash), maxBinary); err != nil {
		return err
	}
	if got := hex.EncodeToString(hash.Sum(nil)); got != want {
		return fmt.Errorf("%s does not match SHA256SUMS", name)
	}
	if err := errors.Join(tmp.Chmod(0o755), tmp.Sync(), tmp.Close()); err != nil {
		return err
	}
	out, err := u.Check(ctx, tmp.Name())
	if err != nil {
		return fmt.Errorf("the new agent does not work on this server: %w", err)
	}
	if f := strings.Fields(out); len(f) < 2 || strings.TrimPrefix(f[1], "v") != to {
		return fmt.Errorf("the downloaded agent is not version %s", to)
	}

	// Keep the running binary under a second name, then swap.
	_ = os.Remove(u.previous())
	if err := os.Link(u.Exe, u.previous()); err != nil {
		return fmt.Errorf("keep the current agent: %w", err)
	}
	if err := u.save(pending{From: strings.TrimPrefix(u.Version, "v"), To: to}); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), u.Exe); err != nil {
		u.clean()
		return err
	}
	fmt.Fprintf(log, "Installed %s. The agent restarts now.\n", to)
	return nil
}

// Boot runs first thing after a start. pending means this binary is new and
// must Confirm; rolledBack means the previous binary is in place again and
// the agent has to restart.
func (u *Updater) Boot() (isPending, rolledBack bool, err error) {
	raw, err := os.ReadFile(u.marker())
	if errors.Is(err, os.ErrNotExist) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	var p pending
	if json.Unmarshal(raw, &p) != nil || p.To != strings.TrimPrefix(u.Version, "v") {
		// Another binary was put in place by hand: nothing to go back to.
		u.clean()
		return false, false, nil
	}
	p.Starts++
	if p.Starts > maxStarts {
		return false, true, u.Rollback()
	}
	return true, false, u.save(p)
}

// Confirm ends the trial: the new binary reached the panel.
func (u *Updater) Confirm() { u.clean() }

// Rollback puts the previous binary back.
func (u *Updater) Rollback() error {
	if err := os.Rename(u.previous(), u.Exe); err != nil {
		return fmt.Errorf("go back to the previous agent: %w", err)
	}
	u.clean()
	return nil
}

func (u *Updater) clean() {
	_ = os.Remove(u.marker())
	_ = os.Remove(u.previous())
}

func (u *Updater) save(p pending) error {
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	tmp := u.marker() + ".new"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, u.marker())
}

func (u *Updater) get(ctx context.Context, url string, out io.Writer, limit int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "rootadmin-agent")
	hc := u.HTTP
	if hc == nil {
		hc = &http.Client{CheckRedirect: safeRedirect}
	}
	res, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	name := url[strings.LastIndex(url, "/")+1:]
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("download %s: HTTP %d", name, res.StatusCode)
	}
	n, err := io.Copy(out, io.LimitReader(res.Body, limit+1))
	if err != nil {
		return fmt.Errorf("download %s: %w", name, err)
	}
	if n > limit {
		return fmt.Errorf("download %s: larger than expected", name)
	}
	return nil
}

// safeRedirect keeps an https download on https.
func safeRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 {
		return errors.New("too many redirects")
	}
	if via[0].URL.Scheme == "https" && req.URL.Scheme != "https" {
		return errors.New("refusing a redirect away from https")
	}
	return nil
}

func sumFor(sums io.Reader, name string) (string, error) {
	sc := bufio.NewScanner(sums)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 && strings.TrimPrefix(f[1], "*") == name && len(f[0]) == 64 {
			return strings.ToLower(f[0]), nil
		}
	}
	return "", fmt.Errorf("SHA256SUMS does not list %s", name)
}
