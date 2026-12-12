// Package client talks to the RootAdmin panel. All connections are outbound
// HTTPS (plain HTTP only for localhost during development).
package client

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/jobs"
	"github.com/coderog-software/rootadmin/agent/internal/sysinfo"
	"github.com/coderog-software/rootadmin/agent/internal/traffic"
)

const maxBody = 1 << 20

// ErrUnauthorized means the credential was revoked or never valid.
var ErrUnauthorized = errors.New("the panel rejected this agent's credential; enroll again")

// Client is a small JSON client for the agent API.
type Client struct {
	BaseURL   string
	Token     string
	UserAgent string
	HTTP      *http.Client
}

// New returns a client with safe defaults: TLS 1.2+, no proxies from the
// environment are trusted beyond Go's defaults, and bounded timeouts.
func New(baseURL, token, version string) *Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	return &Client{
		BaseURL:   strings.TrimRight(baseURL, "/"),
		Token:     token,
		UserAgent: "rootadmin-agent/" + version,
		// Long enough for the 25-second job long-poll.
		HTTP: &http.Client{Transport: tr, Timeout: 40 * time.Second},
	}
}

func (c *Client) do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", c.UserAgent)
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	res, err := c.HTTP.Do(req)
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
	if res.StatusCode >= 300 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(raw, &e)
		if e.Error == "" {
			e.Error = http.StatusText(res.StatusCode)
		}
		return fmt.Errorf("%s %s: %d %s", method, path, res.StatusCode, e.Error)
	}
	if out != nil {
		return json.Unmarshal(raw, out)
	}
	return nil
}

// EnrollResult is what the panel returns for a valid enrollment code.
type EnrollResult struct {
	ServerID         string `json:"serverId"`
	Name             string `json:"name"`
	Token            string `json:"token"`
	HeartbeatSeconds int    `json:"heartbeatSeconds"`
}

// Enroll trades a one-time code for this server's credential.
func (c *Client) Enroll(ctx context.Context, code string, facts sysinfo.Facts) (*EnrollResult, error) {
	var out EnrollResult
	err := c.do(ctx, http.MethodPost, "/agent/v1/enroll", map[string]any{"code": code, "facts": facts}, &out)
	if errors.Is(err, ErrUnauthorized) {
		return nil, errors.New("enrollment code is invalid or expired; create a new one in the panel")
	}
	if err == nil && (out.ServerID == "" || out.Token == "") {
		err = errors.New("panel returned an incomplete enrollment")
	}
	return &out, err
}

// Heartbeat reports facts and metrics. Returns the interval the panel asks for.
func (c *Client) Heartbeat(ctx context.Context, facts sysinfo.Facts, m sysinfo.Metrics) (int, error) {
	var out struct {
		HeartbeatSeconds int `json:"heartbeatSeconds"`
	}
	err := c.do(ctx, http.MethodPost, "/agent/v1/heartbeat", map[string]any{"facts": facts, "metrics": m}, &out)
	return out.HeartbeatSeconds, err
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
