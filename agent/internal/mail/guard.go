package mail

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Pause says why the agent stopped a mailbox.
type Pause struct {
	// Mailbox is the panel's id.
	Mailbox string `json:"mailbox"`
	Address string `json:"address"`
	// Reason is "limit" or "bounces".
	Reason string    `json:"reason"`
	Sent   int       `json:"sent"`
	Failed int       `json:"failed"`
	At     time.Time `json:"at"`
	// Told: the panel knows.
	Told bool `json:"told"`
}

// Failure is one message a receiver refused for good.
type Failure struct {
	At   time.Time `json:"at"`
	From string    `json:"from"`
	To   string    `json:"to"`
	// Detail is what the other server said.
	Detail string `json:"detail"`
}

const (
	// maxFailures bounds the list of refused messages the agent keeps.
	maxFailures = 200
	// Fewer bounces than this are never a reason to pause a mailbox. From
	// there on, a quarter of what it sent must bounce.
	minBounces = 20
	// maxOwn bounds the messages in flight whose bounces are counted.
	maxOwn = 50_000
)

// owner is the mailbox behind a sender address.
type owner struct {
	id, account, address string
}

// tally counts one mailbox's last hour, per minute.
type tally struct {
	minute [60]int64
	sent   [60]int
	failed [60]int
}

func (t *tally) add(now time.Time, sent, failed int) {
	min := now.Unix() / 60
	i := min % 60
	if t.minute[i] != min {
		t.minute[i], t.sent[i], t.failed[i] = min, 0, 0
	}
	t.sent[i] += sent
	t.failed[i] += failed
}

func (t *tally) hour(now time.Time) (sent, failed int) {
	min := now.Unix() / 60
	for i := range t.minute {
		if min-t.minute[i] < 60 {
			sent += t.sent[i]
			failed += t.failed[i]
		}
	}
	return sent, failed
}

// guard watches what mailboxes send. The zero value is ready.
type guard struct {
	mu      sync.Mutex
	tallies map[string]*tally
	owners  map[string]*owner
	// own maps the queue ids of messages people sent to their mailbox, so
	// bounces of forwarded mail do not count against it.
	own      map[string]sentBy
	failures []Failure
	loaded   bool
}

type sentBy struct {
	id string
	at time.Time
}

// forget drops what is known about addresses, after they may have changed.
func (g *guard) forget() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.owners = nil
}

func (g *guard) reset(id string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.tallies, id)
}

func (g *guard) tally(id string) *tally {
	if g.tallies == nil {
		g.tallies = map[string]*tally{}
	}
	t := g.tallies[id]
	if t == nil {
		t = &tally{}
		g.tallies[id] = t
	}
	return t
}

// event is one line of the engine's report.
type event struct {
	At   time.Time `json:"createdAt"`
	Type string    `json:"type"`
	Data struct {
		QueueID json.Number     `json:"queueId"`
		From    string          `json:"from"`
		To      json.RawMessage `json:"to"`
		Details string          `json:"details"`
	} `json:"data"`
}

func (e *event) recipients() int {
	var l []string
	if json.Unmarshal(e.Data.To, &l) == nil {
		return len(l)
	}
	return 1
}

func (m *Manager) failuresPath() string { return filepath.Join(m.StateDir, "mail-failures.json") }

// Failures are the latest messages receivers refused for good, newest first.
func (m *Manager) failures() []Failure {
	g := &m.guard
	g.mu.Lock()
	defer g.mu.Unlock()
	m.loadFailures()
	out := make([]Failure, 0, len(g.failures))
	for i := len(g.failures) - 1; i >= 0; i-- {
		out = append(out, g.failures[i])
	}
	return out
}

func (m *Manager) loadFailures() {
	g := &m.guard
	if g.loaded {
		return
	}
	g.loaded = true
	if raw, err := readSmall(m.failuresPath()); err == nil {
		_ = json.Unmarshal(raw, &g.failures)
	}
}

// record takes a batch of events and returns the mailboxes to pause.
func (m *Manager) record(ctx context.Context, events []event, o Options, find func(ctx context.Context, address string) (*owner, error)) ([]Pause, error) {
	g := &m.guard
	now := time.Now()
	touched := map[string]*owner{}
	var firstErr error
	who := func(address string) *owner {
		g.mu.Lock()
		w, known := g.owners[address]
		g.mu.Unlock()
		if known {
			return w
		}
		w, err := find(ctx, address)
		if err != nil {
			firstErr = errors.Join(firstErr, err)
			return nil
		}
		g.mu.Lock()
		if g.owners == nil || len(g.owners) > 10_000 {
			g.owners = map[string]*owner{}
		}
		g.owners[address] = w
		g.mu.Unlock()
		return w
	}
	failed := false
	for _, e := range events {
		from := strings.ToLower(e.Data.From)
		switch e.Type {
		case "queue.authenticated-message-queued":
			w := who(from)
			if w == nil {
				continue
			}
			g.mu.Lock()
			g.tally(w.id).add(now, e.recipients(), 0)
			if g.own == nil {
				g.own = map[string]sentBy{}
			}
			if len(g.own) >= maxOwn {
				for q, s := range g.own {
					if now.Sub(s.at) > time.Hour {
						delete(g.own, q)
					}
				}
			}
			if len(g.own) < maxOwn {
				g.own[e.Data.QueueID.String()] = sentBy{w.id, now}
			}
			g.mu.Unlock()
			touched[w.id] = w
		case "delivery.dsn-perm-fail":
			var to string
			_ = json.Unmarshal(e.Data.To, &to)
			g.mu.Lock()
			m.loadFailures()
			g.failures = append(g.failures, Failure{At: e.At, From: from, To: to, Detail: clip(e.Data.Details)})
			if n := len(g.failures) - maxFailures; n > 0 {
				g.failures = append([]Failure(nil), g.failures[n:]...)
			}
			failed = true
			s, ours := g.own[e.Data.QueueID.String()]
			g.mu.Unlock()
			if !ours {
				continue
			}
			w := who(from)
			if w == nil || w.id != s.id {
				continue
			}
			g.mu.Lock()
			g.tally(w.id).add(now, 0, 1)
			g.mu.Unlock()
			touched[w.id] = w
		}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if failed {
		if raw, err := json.Marshal(g.failures); err == nil {
			firstErr = errors.Join(firstErr, writeFile(m.failuresPath(), raw, 0o600))
		}
	}
	var pause []Pause
	for id, w := range touched {
		sent, bounced := g.tally(id).hour(now)
		p := Pause{Mailbox: id, Address: w.address, Sent: sent, Failed: bounced, At: now.UTC()}
		switch {
		case sent >= o.MailboxHour:
			p.Reason = "limit"
		case bounced >= minBounces && bounced*4 >= sent:
			p.Reason = "bounces"
		default:
			continue
		}
		pause = append(pause, p)
	}
	return pause, firstErr
}

// find looks up whose address this is: a mailbox of the panel, or nil.
func (m *Manager) find(a *api) func(ctx context.Context, address string) (*owner, error) {
	return func(ctx context.Context, address string) (*owner, error) {
		local, domain, ok := strings.Cut(address, "@")
		if !ok {
			return nil, nil
		}
		dom, err := m.domain(ctx, a, domain)
		if err != nil || dom == nil {
			return nil, err
		}
		accounts, err := a.find(ctx, "Account", object{"domainId": str(dom, "id")}, "externalId", "name", "aliases")
		if err != nil {
			return nil, err
		}
		for _, acc := range accounts {
			mine := str(acc, "name") == local
			for _, n := range aliasNames(acc) {
				mine = mine || n == local
			}
			if id := str(acc, "externalId"); mine && id != "" {
				return &owner{id, str(acc, "id"), str(acc, "name") + "@" + domain}, nil
			}
		}
		return nil, nil
	}
}

// watch handles one batch: count, and pause who went too far.
func (m *Manager) watch(ctx context.Context, events []event, log *slog.Logger) error {
	a, s, err := m.open()
	if err != nil {
		return err
	}
	pause, err := m.record(ctx, events, s.Options, m.find(a))
	if err != nil {
		log.Warn("mail events", "err", err)
	}
	if !s.Options.Pause || len(pause) == 0 {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if a, s, err = m.open(); err != nil {
		return err
	}
	for _, p := range pause {
		if s.Paused[p.Mailbox] != nil {
			continue
		}
		w, err := m.find(a)(ctx, p.Address)
		if err != nil {
			return err
		}
		if w == nil || w.id != p.Mailbox {
			continue
		}
		if err := a.update(ctx, "Account", w.account, object{"permissions": disabled}); err != nil {
			return fmt.Errorf("pause %s: %w", p.Address, err)
		}
		if s.Paused == nil {
			s.Paused = map[string]*Pause{}
		}
		s.Paused[p.Mailbox] = &p
		log.Warn("paused a mailbox", "address", p.Address, "reason", p.Reason, "sent", p.Sent, "failed", p.Failed)
		if err := m.save(s); err != nil {
			return err
		}
	}
	return nil
}

// tell passes pauses to the panel, until it has heard of each.
func (m *Manager) tell(ctx context.Context) error {
	if m.Notify == nil {
		return nil
	}
	s, err := m.load()
	if err != nil {
		return nil
	}
	for id, p := range s.Paused {
		if p.Told {
			continue
		}
		if err := m.Notify(ctx, *p); err != nil {
			return err
		}
		m.mu.Lock()
		if s, err := m.load(); err == nil && s.Paused[id] != nil {
			s.Paused[id].Told = true
			err = m.save(s)
			if err != nil {
				m.mu.Unlock()
				return err
			}
		}
		m.mu.Unlock()
	}
	return nil
}

const maxEvents = 8 << 20

// events is the web hook: the engine posts signed batches here.
func (m *Manager) events(batches chan<- []event) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxEvents))
		if err != nil {
			http.Error(w, "too large", http.StatusRequestEntityTooLarge)
			return
		}
		s, err := m.load()
		sig, serr := base64.StdEncoding.DecodeString(r.Header.Get("X-Signature"))
		if err != nil || serr != nil || s.HookKey == "" {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		mac := hmac.New(sha256.New, []byte(s.HookKey))
		mac.Write(body)
		if !hmac.Equal(mac.Sum(nil), sig) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		var in struct {
			Events []event `json:"events"`
		}
		if err := json.Unmarshal(body, &in); err != nil {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		select {
		case batches <- in.Events:
		default: // the engine tries again
			http.Error(w, "busy", http.StatusServiceUnavailable)
		}
	})
}

// Guard listens for delivery events until ctx ends.
func (m *Manager) Guard(ctx context.Context, log *slog.Logger) error {
	ln, err := (&net.ListenConfig{}).Listen(ctx, "tcp", m.hookAddr())
	if err != nil {
		return err
	}
	batches := make(chan []event, 32)
	srv := &http.Server{Handler: m.events(batches), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 20 * time.Second,
		WriteTimeout: 20 * time.Second, MaxHeaderBytes: 16 << 10}
	go func() {
		retry := time.NewTicker(time.Minute)
		defer retry.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case b := <-batches:
				wctx, cancel := context.WithTimeout(ctx, time.Minute)
				if err := m.watch(wctx, b, log); err != nil {
					log.Warn("mail events", "err", err)
				}
				cancel()
			case <-retry.C:
			}
			tctx, cancel := context.WithTimeout(ctx, 20*time.Second)
			if err := m.tell(tctx); err != nil {
				log.Warn("could not tell the panel about a paused mailbox", "err", err)
			}
			cancel()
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
