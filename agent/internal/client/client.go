// Package client talks to the RootAdmin panel. All connections are outbound
// HTTPS (plain HTTP only for localhost during development).
package client

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/jobs"
	"github.com/coderog-software/rootadmin/agent/internal/mail"
	"github.com/coderog-software/rootadmin/agent/internal/sysinfo"
	"github.com/coderog-software/rootadmin/agent/internal/traffic"
)

const maxBody = 1 << 20

// ErrUnauthorized means the credential was revoked or never valid.
var ErrUnauthorized = errors.New("the panel rejected this agent's credential; enroll again")

// Client is a small JSON client for the agent API.
type Client struct {
	Token     string
	UserAgent string
	// conn is swapped as a whole when the agent switches to mutual TLS, so
	// requests already running keep the connection they started with.
	conn atomic.Pointer[conn]
}

type conn struct {
	// bases are the panels to try, in order; at is the one in use (M16).
	bases  []string
	at     atomic.Int32
	http   *http.Client
	mutual bool
}

func newConn(urls []string, hc *http.Client, mutual bool) *conn {
	bases := make([]string, 0, len(urls))
	for _, u := range urls {
		bases = append(bases, strings.TrimRight(u, "/"))
	}
	return &conn{bases: bases, http: hc, mutual: mutual}
}

func (cn *conn) base() string { return cn.bases[int(cn.at.Load())%len(cn.bases)] }

// New returns a client with safe defaults: TLS 1.2+, no proxies from the
// environment are trusted beyond Go's defaults, and bounded timeouts.
func New(baseURL, token, version string) *Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	c := &Client{Token: token, UserAgent: "rootadmin-agent/" + version}
	c.conn.Store(newConn([]string{baseURL}, httpClient(tr), false))
	return c
}

// WithFallbacks adds other panels to try when the current one cannot be
// reached (several panels sharing one database, M16).
func (c *Client) WithFallbacks(urls []string) *Client {
	cn := c.conn.Load()
	if cn.mutual || len(urls) == 0 {
		return c
	}
	c.conn.Store(newConn(append(slices.Clone(cn.bases), urls...), cn.http, false))
	return c
}

// Long enough for the 25-second job long-poll.
func httpClient(tr *http.Transport) *http.Client {
	return &http.Client{Transport: tr, Timeout: 40 * time.Second}
}

// BaseURL is where requests go now.
func (c *Client) BaseURL() string { return c.conn.Load().base() }

// MutualTLS reports whether requests go over mutual TLS.
func (c *Client) MutualTLS() bool { return c.conn.Load().mutual }

// UseMutualTLS sends every later request to urls (one, or several separated
// by spaces, tried in order), presenting cert and accepting only a panel
// whose public key matches pin (sha256 of SPKI, hex).
func (c *Client) UseMutualTLS(urls string, cert tls.Certificate, pin string) error {
	list := strings.Fields(urls)
	if len(list) == 0 || len(list) > 10 {
		return errors.New("mutual TLS needs one to ten addresses")
	}
	for _, u := range list {
		if !strings.HasPrefix(u, "https://") {
			return fmt.Errorf("mutual TLS address must be https: %q", u)
		}
	}
	if _, err := hex.DecodeString(pin); err != nil || len(pin) != 64 {
		return errors.New("the panel's key pin is malformed")
	}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.TLSClientConfig = PinnedTLS(cert, pin)
	tr.ForceAttemptHTTP2 = false
	c.conn.Store(newConn(list, httpClient(tr), true))
	return nil
}

// ErrPinMismatch means the panel presented a key other than the pinned one.
var ErrPinMismatch = errors.New("the panel's TLS key does not match the pinned key")

// PinnedTLS is TLS 1.3 with a client certificate, trusting exactly one panel
// key. The panel's certificate is self-signed, so the chain is not checked;
// the pin is, along with the certificate's dates.
func PinnedTLS(cert tls.Certificate, pin string) *tls.Config {
	return &tls.Config{
		MinVersion:         tls.VersionTLS13,
		Certificates:       []tls.Certificate{cert},
		InsecureSkipVerify: true, // replaced by VerifyConnection below
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) == 0 {
				return ErrPinMismatch
			}
			return checkPin(cs.PeerCertificates[0], pin, time.Now())
		},
	}
}

func checkPin(leaf *x509.Certificate, pin string, now time.Time) error {
	sum := sha256.Sum256(leaf.RawSubjectPublicKeyInfo)
	if hex.EncodeToString(sum[:]) != pin {
		return ErrPinMismatch
	}
	if now.Before(leaf.NotBefore.Add(-5*time.Minute)) || now.After(leaf.NotAfter) {
		return errors.New("the panel's TLS certificate is not valid now")
	}
	return nil
}

// ErrForbidden means the panel knows this agent but refused this connection,
// for example because mutual TLS is required.
var ErrForbidden = errors.New("the panel refused this connection")

// do sends one request. When a panel cannot be reached, or answers that it
// is unavailable, the next one is tried (M16); the one that answers is kept.
func (c *Client) do(ctx context.Context, method, path string, in, out any) error {
	var payload []byte
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		payload = raw
	}
	cn := c.conn.Load()
	var err error
	for range cn.bases {
		start := cn.at.Load()
		base := cn.base()
		err = c.once(ctx, cn, base, method, path, payload, in != nil, out)
		if !failover(err) || ctx.Err() != nil || len(cn.bases) == 1 {
			return err
		}
		if cn.at.CompareAndSwap(start, start+1) {
			slog.Warn("panel unreachable, trying the next one", "url", base, "error", err.Error())
		}
	}
	return err
}

// errUnavailable is a panel answering 502, 503 or 504.
var errUnavailable = errors.New("panel unavailable")

func failover(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, errUnavailable) {
		return true
	}
	var ue *url.Error
	return errors.As(err, &ue)
}

func (c *Client) once(ctx context.Context, cn *conn, base, method, path string, payload []byte, hasBody bool, out any) error {
	var body io.Reader
	if hasBody {
		body = bytes.NewReader(payload)
	}
	in := hasBody
	req, err := http.NewRequestWithContext(ctx, method, base+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", c.UserAgent)
	if in {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	res, err := cn.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxBody))
	if err != nil {
		return err
	}
	if res.StatusCode == http.StatusUnauthorized {
		return ErrUnauthorized
	}
	if res.StatusCode == http.StatusBadGateway || res.StatusCode == http.StatusServiceUnavailable || res.StatusCode == http.StatusGatewayTimeout {
		return fmt.Errorf("%w: %s %s: %d", errUnavailable, method, path, res.StatusCode)
	}
	if res.StatusCode >= 300 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(raw, &e)
		if e.Error == "" {
			e.Error = http.StatusText(res.StatusCode)
		}
		if res.StatusCode == http.StatusForbidden {
			return fmt.Errorf("%w: %s", ErrForbidden, e.Error)
		}
		return fmt.Errorf("%s %s: %d %s", method, path, res.StatusCode, e.Error)
	}
	if out != nil {
		return json.Unmarshal(raw, out)
	}
	return nil
}

// Offer is where and how to reach the panel over mutual TLS.
type Offer struct {
	URL string `json:"url"`
	// URLs lists every panel's mutual TLS address when there are several (M16).
	URLs []string `json:"urls,omitempty"`
	Pin  string   `json:"pin"`
}

// Addr is the address list to store and pass to UseMutualTLS.
func (o *Offer) Addr() string {
	if len(o.URLs) > 0 {
		return strings.Join(o.URLs, " ")
	}
	return o.URL
}

// EnrollResult is what the panel returns for a valid enrollment code.
type EnrollResult struct {
	ServerID         string `json:"serverId"`
	Name             string `json:"name"`
	Token            string `json:"token"`
	HeartbeatSeconds int    `json:"heartbeatSeconds"`
	// MTLS is set when the panel pinned the certificate sent with the code.
	MTLS *Offer `json:"mtls,omitempty"`
}

// Enroll trades a one-time code for this server's credential. certPEM is
// the agent's client certificate; the panel pins it when mutual TLS is on.
func (c *Client) Enroll(ctx context.Context, code string, facts sysinfo.Facts, certPEM string) (*EnrollResult, error) {
	var out EnrollResult
	in := map[string]any{"code": code, "facts": facts}
	if certPEM != "" {
		in["clientCert"] = certPEM
	}
	err := c.do(ctx, http.MethodPost, "/agent/v1/enroll", in, &out)
	if errors.Is(err, ErrUnauthorized) {
		return nil, errors.New("enrollment code is invalid or expired; create a new one in the panel")
	}
	if err == nil && (out.ServerID == "" || out.Token == "") {
		err = errors.New("panel returned an incomplete enrollment")
	}
	return &out, err
}

// HeartbeatResult is the panel's answer to a heartbeat.
type HeartbeatResult struct {
	HeartbeatSeconds int `json:"heartbeatSeconds"`
	// MTLS is set when the panel runs a mutual TLS listener.
	MTLS *Offer `json:"mtls,omitempty"`
	// Forbidden is set (by the agent loop) when the panel refused the
	// heartbeat, as it does for token-only agents once mutual TLS is required.
	Forbidden bool `json:"-"`
}

// Heartbeat reports facts and metrics.
func (c *Client) Heartbeat(ctx context.Context, facts sysinfo.Facts, m sysinfo.Metrics) (HeartbeatResult, error) {
	var out HeartbeatResult
	err := c.do(ctx, http.MethodPost, "/agent/v1/heartbeat", map[string]any{"facts": facts, "metrics": m}, &out)
	return out, err
}

// RegisterCert asks the panel to pin a new client certificate. The first time
// it goes over the bearer credential; after that only over mutual TLS.
func (c *Client) RegisterCert(ctx context.Context, certPEM string) (*Offer, error) {
	var out struct {
		MTLS *Offer `json:"mtls"`
	}
	if err := c.do(ctx, http.MethodPost, "/agent/v1/mtls", map[string]string{"clientCert": certPEM}, &out); err != nil {
		return nil, err
	}
	if out.MTLS == nil || out.MTLS.URL == "" || out.MTLS.Pin == "" {
		return nil, errors.New("panel returned an incomplete mutual TLS answer")
	}
	return out.MTLS, nil
}

// PollJobs waits (long-poll) for work.
func (c *Client) PollJobs(ctx context.Context) ([]jobs.Job, error) {
	var out struct {
		Jobs []jobs.Job `json:"jobs"`
	}
	err := c.do(ctx, http.MethodGet, "/agent/v1/jobs", nil, &out)
	return out.Jobs, err
}

// PostTraffic sends finished per-minute request stats from the edge.
func (c *Client) PostTraffic(ctx context.Context, buckets []traffic.Bucket) error {
	return c.do(ctx, http.MethodPost, "/agent/v1/traffic", map[string]any{"buckets": buckets}, nil)
}

var jobID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// Wake asks the panel to start a sleeping project that got a request (M16).
func (c *Client) Wake(ctx context.Context, host string) error {
	return c.do(ctx, http.MethodPost, "/agent/v1/wake", map[string]any{"host": host}, nil)
}

// MailPaused tells the panel that the agent stopped a mailbox (M21).
func (c *Client) MailPaused(ctx context.Context, p mail.Pause) error {
	return c.do(ctx, http.MethodPost, "/agent/v1/mail", map[string]any{"mailbox": p.Mailbox, "reason": p.Reason,
		"sent": p.Sent, "failed": p.Failed, "at": p.At}, nil)
}

// Report sends a job's outcome.
func (c *Client) Report(ctx context.Context, id string, output any, jobErr error) error {
	if !jobID.MatchString(id) {
		return fmt.Errorf("refusing to report job with malformed id %q", id)
	}
	payload := map[string]any{"ok": jobErr == nil, "output": output}
	if jobErr != nil {
		msg := jobErr.Error()
		if len(msg) > 1000 {
			msg = msg[:1000]
		}
		payload["error"] = msg
	}
	return c.do(ctx, http.MethodPost, "/agent/v1/jobs/"+id, payload, nil)
}

// AppendLog sends a chunk of live output for a running job.
func (c *Client) AppendLog(ctx context.Context, id, text string) error {
	if !jobID.MatchString(id) {
		return fmt.Errorf("refusing to send log for malformed job id %q", id)
	}
	return c.do(ctx, http.MethodPost, "/agent/v1/jobs/"+id+"/log", map[string]string{"text": text}, nil)
}

// Download streams a panel path (a cPanel backup for an import, M18) into w.
func (c *Client) Download(ctx context.Context, path string, w io.Writer) error {
	cn := c.conn.Load()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, cn.base()+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", c.UserAgent)
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	// The shared client has a short timeout; a large backup needs longer.
	hc := *cn.http
	hc.Timeout = 0
	res, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s: %d", path, res.StatusCode)
	}
	_, err = io.Copy(w, res.Body)
	return err
}
