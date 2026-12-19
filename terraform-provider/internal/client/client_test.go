package client

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestNewRefusesUnsafeURLs(t *testing.T) {
	bad := []string{
		"http://panel.example.com",
		"ftp://panel.example.com",
		"https://user:pw@panel.example.com",
		"https://panel.example.com/?x=1",
		"panel.example.com",
	}
	for _, u := range bad {
		if _, err := New(u, "tok"); err == nil {
			t.Errorf("%s: want an error", u)
		}
	}
	for _, u := range []string{"https://panel.example.com/", "http://127.0.0.1:3333", "http://localhost:3333"} {
		if _, err := New(u, "tok"); err != nil {
			t.Errorf("%s: %v", u, err)
		}
	}
	if _, err := New("https://panel.example.com", " "); err == nil {
		t.Error("empty token: want an error")
	}
}

// fakePanel answers like the operations API: the first poll still runs, the second succeeds.
func fakePanel(t *testing.T, final string) (*httptest.Server, *atomic.Int32) {
	var polls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == "POST" && r.URL.Path == "/api/v1/operations":
			if r.URL.Query().Get("wait") == "" || !strings.HasPrefix(r.Header.Get("Idempotency-Key"), "tf-") {
				t.Errorf("missing wait or idempotency key")
			}
			var body struct {
				Name  string         `json:"name"`
				Input map[string]any `json:"input"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.Name != "project.create" || body.Input["name"] != "Shop" {
				t.Errorf("unexpected body %+v", body)
			}
			w.WriteHeader(202)
			_, _ = w.Write([]byte(`{"data":{"id":"op1","status":"running"}}`))
		case r.Method == "GET" && r.URL.Path == "/api/v1/operations/op1":
			if polls.Add(1) < 2 {
				_, _ = w.Write([]byte(`{"data":{"id":"op1","status":"running"}}`))
				return
			}
			if final == "succeeded" {
				_, _ = w.Write([]byte(`{"data":{"id":"op1","status":"succeeded","result":{"projectId":"p1"}}}`))
			} else {
				_, _ = w.Write([]byte(`{"data":{"id":"op1","status":"` + final + `","error":"Server not found"}}`))
			}
		case r.URL.Path == "/api/v1/projects/missing":
			w.WriteHeader(404)
			_, _ = w.Write([]byte(`{"error":"Project not found"}`))
		case r.URL.Path == "/api/v1/projects/bad":
			w.WriteHeader(403)
			_, _ = w.Write([]byte(`{"error":"Token is missing the \"projects:read\" scope."}`))
		default:
			w.WriteHeader(500)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &polls
}

func TestRunWaitsForTheResult(t *testing.T) {
	srv, polls := fakePanel(t, "succeeded")
	c, err := New(srv.URL, "tok")
	if err != nil {
		t.Fatal(err)
	}
	c.PollEvery = 5 * time.Millisecond
	var out struct {
		ProjectID string `json:"projectId"`
	}
	if err := c.Run(context.Background(), "project.create", map[string]any{"name": "Shop"}, &out); err != nil {
		t.Fatal(err)
	}
	if out.ProjectID != "p1" || polls.Load() != 2 {
		t.Fatalf("got %+v after %d polls", out, polls.Load())
	}
}

func TestRunReportsFailures(t *testing.T) {
	srv, _ := fakePanel(t, "failed")
	c, _ := New(srv.URL, "tok")
	c.PollEvery = 5 * time.Millisecond
	err := c.Run(context.Background(), "project.create", map[string]any{"name": "Shop"}, nil)
	if err == nil || !strings.Contains(err.Error(), "Server not found") {
		t.Fatalf("want the panel's error, got %v", err)
	}
}

func TestRunStopsWhenTheDeadlinePasses(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":{"id":"op9","status":"awaiting_approval","requiresApproval":true}}`))
	}))
	defer srv.Close()
	c, _ := New(srv.URL, "tok")
	c.PollEvery = 5 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Millisecond)
	defer cancel()
	err := c.Run(ctx, "project.delete", map[string]any{}, nil)
	if err == nil || !strings.Contains(err.Error(), "/approvals") {
		t.Fatalf("want an approval hint, got %v", err)
	}
}

func TestGetErrors(t *testing.T) {
	srv, _ := fakePanel(t, "succeeded")
	c, _ := New(srv.URL, "tok")
	var p Project
	if err := c.Get(context.Background(), "/projects/missing", &p); err != ErrNotFound {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
	err := c.Get(context.Background(), "/projects/bad", &p)
	if err == nil || !strings.Contains(err.Error(), "projects:read") {
		t.Fatalf("want the scope message, got %v", err)
	}
}
