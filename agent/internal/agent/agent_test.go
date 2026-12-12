package agent

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/client"
	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/jobs"
)

const jobID = "11111111-2222-3333-4444-555555555555"

func TestHeartbeatJobAndReport(t *testing.T) {
	var mu sync.Mutex
	var heartbeats int
	var report map[string]any
	served := false
	reported := make(chan struct{})
	beat := make(chan struct{}, 10)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer ras_test" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/agent/v1/heartbeat":
			heartbeats++
			beat <- struct{}{}
			io.WriteString(w, `{"heartbeatSeconds":30}`)
		case r.Method == http.MethodGet && r.URL.Path == "/agent/v1/jobs":
			if served {
				io.WriteString(w, `{"jobs":[]}`)
				return
			}
			served = true
			io.WriteString(w, `{"jobs":[{"id":"`+jobID+`","kind":"ping","args":{}}]}`)
		case r.Method == http.MethodPost && r.URL.Path == "/agent/v1/jobs/"+jobID:
			json.NewDecoder(r.Body).Decode(&report)
			io.WriteString(w, `{"ok":true}`)
			close(reported)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	a := &Agent{
		Client:  client.New(srv.URL, "ras_test", "test"),
		Runner:  jobs.NewRunner(&config.Config{}),
		Log:     slog.New(slog.NewTextHandler(io.Discard, nil)),
		Version: "test",
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	done := make(chan error)
	go func() { done <- a.Run(ctx) }()

	// The heartbeat and job loops run side by side; wait for both.
	for _, ch := range []chan struct{}{reported, beat} {
		select {
		case <-ch:
		case <-ctx.Done():
			t.Fatal("agent did not heartbeat and report the job")
		}
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("Run: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if heartbeats < 1 {
		t.Error("no heartbeat sent")
	}
	if report["ok"] != true {
		t.Errorf("report = %v", report)
	}
}

func TestStopsWhenCredentialRevoked(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	a := &Agent{
		Client: client.New(srv.URL, "ras_revoked", "test"),
		Runner: jobs.NewRunner(&config.Config{}),
		Log:    slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := a.Run(ctx); err != client.ErrUnauthorized {
		t.Fatalf("err = %v, want ErrUnauthorized", err)
	}
}
