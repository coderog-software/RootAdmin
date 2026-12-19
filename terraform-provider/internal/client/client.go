// Package client talks to the RootAdmin REST API (/api/v1).
//
// Reads use the read-only views; every change is an operation, so the
// panel applies the same roles, AI-agent policies, approvals and audit
// trail as it does for the UI, CLI and MCP.
package client

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Client is safe for concurrent use.
type Client struct {
	base  string // https://panel.example.com
	token string
	http  *http.Client
	// PollEvery is how often an unfinished operation is checked.
	PollEvery time.Duration
}

// ErrNotFound is returned by reads when the object is gone.
var ErrNotFound = errors.New("not found")

const maxBody = 4 << 20

// New checks the panel URL and returns a client. Plain http is accepted only
// for loopback addresses, so a token never crosses a network in clear text.
func New(panelURL, token string) (*Client, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(panelURL), "/"))
	if err != nil || u.Host == "" {
		return nil, fmt.Errorf("url must look like https://panel.example.com")
	}
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, fmt.Errorf("url must not contain credentials, a query or a fragment")
	}
	switch u.Scheme {
	case "https":
	case "http":
		if !loopback(u.Hostname()) {
			return nil, fmt.Errorf("url must use https (http is only allowed for localhost)")
		}
	default:
		return nil, fmt.Errorf("url must use https")
	}
	if strings.TrimSpace(token) == "" {
		return nil, fmt.Errorf("token is empty")
	}
	return &Client{
		base:      u.String(),
		token:     strings.TrimSpace(token),
		http:      &http.Client{Timeout: 60 * time.Second},
		PollEvery: 2 * time.Second,
	}, nil
}

func loopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// apiError is the panel's error envelope.
type apiError struct {
	Error  string `json:"error"`
	Errors []struct {
		Message string `json:"message"`
		Field   string `json:"field"`
	} `json:"errors"`
}

func (c *Client) do(ctx context.Context, method, path string, body any, headers map[string]string, out any) (int, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+"/api/v1"+path, rd)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("User-Agent", "terraform-provider-rootadmin")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := c.http.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxBody))
	if err != nil {
		return res.StatusCode, err
	}
	if res.StatusCode == http.StatusNotFound {
		return res.StatusCode, ErrNotFound
	}
	if res.StatusCode >= 300 {
		var e apiError
		_ = json.Unmarshal(raw, &e)
		msg := e.Error
		for _, item := range e.Errors {
			part := item.Message
			if item.Field != "" {
				part = item.Field + ": " + part
			}
			msg = strings.TrimPrefix(msg+"; "+part, "; ")
		}
		if msg == "" {
			msg = http.StatusText(res.StatusCode)
		}
		return res.StatusCode, fmt.Errorf("RootAdmin API %s %s: %d %s", method, path, res.StatusCode, msg)
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return res.StatusCode, fmt.Errorf("RootAdmin API %s %s: bad JSON: %w", method, path, err)
		}
	}
	return res.StatusCode, nil
}

// Get reads a view such as /projects/<id> into out (the "data" field).
func (c *Client) Get(ctx context.Context, path string, out any) error {
	var env struct {
		Data json.RawMessage `json:"data"`
	}
	if _, err := c.do(ctx, http.MethodGet, path, nil, nil, &env); err != nil {
		return err
	}
	return json.Unmarshal(env.Data, out)
}

// Operation is the part of an operation the provider needs.
type Operation struct {
	ID     string          `json:"id"`
	Name   string          `json:"name"`
	Status string          `json:"status"`
	Result json.RawMessage `json:"result"`
	Error  *string         `json:"error"`
}

func (o *Operation) final() bool {
	switch o.Status {
	case "succeeded", "failed", "rejected", "cancelled":
		return true
	}
	return false
}

func newKey() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return "tf-" + hex.EncodeToString(b)
}

// Run requests an operation and waits until it finishes, then decodes its
// result into out (may be nil). An operation that needs a person's approval
// is waited for until ctx ends; the error then says where to approve it.
func (c *Client) Run(ctx context.Context, name string, input map[string]any, out any) error {
	var env struct {
		Data Operation `json:"data"`
	}
	// One key per call: a retried POST after a lost answer cannot run twice.
	headers := map[string]string{"Idempotency-Key": newKey()}
	body := map[string]any{"name": name, "input": input}
	if _, err := c.do(ctx, http.MethodPost, "/operations?wait=25", body, headers, &env); err != nil {
		return err
	}
	op := env.Data
	for !op.final() {
		select {
		case <-ctx.Done():
			if op.Status == "awaiting_approval" {
				return fmt.Errorf("%s (operation %s) is waiting for approval at %s/approvals", name, op.ID, c.base)
			}
			return fmt.Errorf("%s (operation %s) did not finish in time: %s", name, op.ID, op.Status)
		case <-time.After(c.PollEvery):
		}
		var next struct {
			Data Operation `json:"data"`
		}
		if _, err := c.do(ctx, http.MethodGet, "/operations/"+url.PathEscape(op.ID), nil, nil, &next); err != nil {
			if ctx.Err() != nil {
				continue // reported by the select above
			}
			return err
		}
		op = next.Data
	}
	if op.Status != "succeeded" {
		msg := op.Status
		if op.Error != nil && *op.Error != "" {
			msg = *op.Error
		}
		return fmt.Errorf("%s (operation %s) %s: %s", name, op.ID, op.Status, msg)
	}
	if out != nil && len(op.Result) > 0 && string(op.Result) != "null" {
		if err := json.Unmarshal(op.Result, out); err != nil {
			return fmt.Errorf("%s: unexpected result: %w", name, err)
		}
	}
	return nil
}
