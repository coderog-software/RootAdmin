package client

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func panel(t *testing.T, status int, hits *atomic.Int32) *httptest.Server {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(status)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	t.Cleanup(s.Close)
	return s
}

func TestFailsOverToTheNextPanelAndStays(t *testing.T) {
	var downHits, upHits atomic.Int32
	down := panel(t, 200, &downHits)
	down.Close() // this panel's server failed
	unavailable := panel(t, http.StatusServiceUnavailable, &downHits)
	up := panel(t, 200, &upHits)

	c := New(down.URL, "ras_x", "test").WithFallbacks([]string{unavailable.URL, up.URL})
	if err := c.do(context.Background(), http.MethodGet, "/agent/v1/jobs", nil, nil); err != nil {
		t.Fatal(err)
	}
	if c.BaseURL() != up.URL || upHits.Load() != 1 {
		t.Fatalf("now on %s, %d hits", c.BaseURL(), upHits.Load())
	}
	before := downHits.Load()
	if err := c.do(context.Background(), http.MethodPost, "/agent/v1/heartbeat", map[string]int{"a": 1}, nil); err != nil {
		t.Fatal(err)
	}
	if upHits.Load() != 2 || downHits.Load() != before {
		t.Fatal("the panel that answered is kept for later requests")
	}
}

func TestOtherErrorsDoNotFailOver(t *testing.T) {
	var a, b atomic.Int32
	bad := panel(t, http.StatusBadRequest, &a)
	other := panel(t, 200, &b)
	c := New(bad.URL, "ras_x", "test").WithFallbacks([]string{other.URL})
	if err := c.do(context.Background(), http.MethodGet, "/x", nil, nil); err == nil {
		t.Fatal("a 400 is the answer, not an outage")
	}
	if b.Load() != 0 || c.BaseURL() != bad.URL {
		t.Fatal("no failover on a real answer")
	}
	var u atomic.Int32
	unauth := panel(t, http.StatusUnauthorized, &u)
	c2 := New(unauth.URL, "ras_x", "test").WithFallbacks([]string{other.URL})
	if err := c2.do(context.Background(), http.MethodGet, "/x", nil, nil); err != ErrUnauthorized || b.Load() != 0 {
		t.Fatalf("a revoked credential is not retried elsewhere: %v", err)
	}
}
