package wake

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestOnlySleepingHostsAndThrottled(t *testing.T) {
	now := time.Unix(1000, 0)
	w := New(func(context.Context, string) error { return nil })
	w.Now = func() time.Time { return now }
	w.SetSleeping([]string{"shop.example.com"})

	get := func(host, accept string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Host = host
		r.Header.Set("Accept", accept)
		rec := httptest.NewRecorder()
		w.ServeHTTP(rec, r)
		return rec
	}
	if rec := get("other.example.com", "text/html"); rec.Code != 404 {
		t.Fatalf("a host that does not sleep: %d", rec.Code)
	}
	if len(w.queue) != 0 {
		t.Fatal("no wake for a host that does not sleep")
	}
	rec := get("Shop.Example.com:443", "text/html")
	if rec.Code != 503 || rec.Header().Get("Retry-After") != "3" || !strings.Contains(rec.Body.String(), "Starting") {
		t.Fatalf("wake page: %d %v", rec.Code, rec.Header())
	}
	get("shop.example.com", "application/json")
	if len(w.queue) != 1 {
		t.Fatalf("the panel is asked once per %s, got %d", Every, len(w.queue))
	}
	now = now.Add(Every + time.Second)
	if rec := get("shop.example.com", "*/*"); rec.Code != 503 || rec.Header().Get("Content-Type") == "text/html; charset=utf-8" {
		t.Fatalf("non-HTML clients get a plain 503: %v", rec.Header())
	}
	if len(w.queue) != 2 {
		t.Fatal("asked again after the throttle window")
	}
	w.SetSleeping(nil)
	if rec := get("shop.example.com", "text/html"); rec.Code != 404 {
		t.Fatal("an awake host is no longer served here")
	}
}

func TestRunRefusesPublicAddress(t *testing.T) {
	w := New(func(context.Context, string) error { return nil })
	if err := w.Run(context.Background(), "0.0.0.0:2022", nil); err == nil {
		t.Fatal("the wake page must listen on loopback only")
	}
}
