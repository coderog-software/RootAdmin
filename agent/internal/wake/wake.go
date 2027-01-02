// Package wake serves the page a visitor sees while a sleeping project
// starts (scale to zero, module M16). Caddy sends sleeping hosts here on
// loopback; the first request asks the panel to start the project again,
// and the page reloads itself until the app answers.
package wake

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Every is how often one host may ask the panel to wake it.
const Every = 15 * time.Second

// Waker knows which hosts sleep and asks the panel to wake them.
type Waker struct {
	// Notify tells the panel a sleeping host got a request.
	Notify func(ctx context.Context, host string) error
	Now    func() time.Time

	mu       sync.Mutex
	sleeping map[string]bool
	asked    map[string]time.Time
	queue    chan string
}

func New(notify func(context.Context, string) error) *Waker {
	return &Waker{Notify: notify, Now: time.Now, sleeping: map[string]bool{}, asked: map[string]time.Time{}, queue: make(chan string, 64)}
}

// SetSleeping replaces the set of sleeping hosts (after every edge apply).
func (w *Waker) SetSleeping(hosts []string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.sleeping = map[string]bool{}
	for _, h := range hosts {
		w.sleeping[h] = true
	}
	for h := range w.asked {
		if !w.sleeping[h] {
			delete(w.asked, h)
		}
	}
}

// want reports whether host sleeps, and whether the panel should be asked now.
func (w *Waker) want(host string) (sleeping, ask bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.sleeping[host] {
		return false, false
	}
	now := w.Now()
	if t, ok := w.asked[host]; ok && now.Sub(t) < Every {
		return true, false
	}
	w.asked[host] = now
	return true, true
}

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="3"><title>Starting…</title>
<style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#333}</style>
</head><body><main><h1>Starting…</h1><p>This site was asleep. It will be ready in a few seconds.</p></main></body></html>`

func (w *Waker) ServeHTTP(rw http.ResponseWriter, r *http.Request) {
	host := strings.ToLower(r.Host)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	sleeping, ask := w.want(host)
	if !sleeping {
		http.Error(rw, "not found", http.StatusNotFound)
		return
	}
	if ask {
		select {
		case w.queue <- host:
		default: // the panel is already being asked about plenty
		}
	}
	h := rw.Header()
	h.Set("Retry-After", "3")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	if r.Method == http.MethodGet && strings.Contains(r.Header.Get("Accept"), "text/html") {
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
		rw.WriteHeader(http.StatusServiceUnavailable)
		_, _ = rw.Write([]byte(page))
		return
	}
	http.Error(rw, "starting, retry shortly", http.StatusServiceUnavailable)
}

// Run serves the wake page on a loopback address and passes wake requests
// to the panel until ctx ends.
func (w *Waker) Run(ctx context.Context, addr string, log *slog.Logger) error {
	host, _, err := net.SplitHostPort(addr)
	if ip := net.ParseIP(host); err != nil || (host != "localhost" && (ip == nil || !ip.IsLoopback())) {
		return fmt.Errorf("wake page address %q must be loopback", addr)
	}
	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	srv := &http.Server{Handler: w, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, MaxHeaderBytes: 16 << 10}
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case h := <-w.queue:
				nctx, cancel := context.WithTimeout(ctx, 15*time.Second)
				if err := w.Notify(nctx, h); err != nil {
					log.Warn("could not ask the panel to wake a project", "host", h, "err", err)
				} else {
					log.Info("asked the panel to wake a project", "host", h)
				}
				cancel()
			}
		}
	}()
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = srv.Shutdown(sctx)
	}()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
