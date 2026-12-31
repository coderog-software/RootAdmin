package mail

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func batch(t *testing.T, lines ...string) []event {
	t.Helper()
	var out []event
	if err := json.Unmarshal([]byte("["+strings.Join(lines, ",")+"]"), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func sentEvent(queue int, from string, n int) string {
	to := make([]string, n)
	for i := range to {
		to[i] = fmt.Sprintf("u%d@example.net", i)
	}
	b, _ := json.Marshal(to)
	return fmt.Sprintf(`{"type":"queue.authenticated-message-queued","data":{"queueId":3489978815558492%02d,"from":%q,"to":%s}}`, queue, from, b)
}

func failedEvent(queue int, from string) string {
	return fmt.Sprintf(`{"type":"delivery.dsn-perm-fail","createdAt":"2026-12-31T05:00:00Z","data":{"queueId":3489978815558492%02d,"from":%q,"to":"x@example.net","details":"User unknown"}}`, queue, from)
}

func TestRecord(t *testing.T) {
	m := testManager(t)
	_ = os.MkdirAll(m.StateDir, 0o700)
	asked := 0
	find := func(_ context.Context, a string) (*owner, error) {
		asked++
		if strings.HasPrefix(a, "anna@") || strings.HasPrefix(a, "sales@") {
			return &owner{"id-anna-1", "b", "anna@acme.example"}, nil
		}
		return nil, nil
	}
	o := Options{MailboxHour: 100, Pause: true}
	run := func(lines ...string) []Pause {
		t.Helper()
		p, err := m.record(context.Background(), batch(t, lines...), o, find)
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	// An alias and the name count together; strangers do not count.
	if p := run(sentEvent(1, "anna@acme.example", 50), sentEvent(2, "Sales@acme.example", 49), sentEvent(3, "x@other.example", 500)); len(p) != 0 {
		t.Errorf("paused below the limit: %+v", p)
	}
	if asked != 3 {
		t.Errorf("looked up %d addresses", asked)
	}
	p := run(sentEvent(4, "anna@acme.example", 1))
	if len(p) != 1 || p[0].Reason != "limit" || p[0].Sent != 100 || asked != 3 {
		t.Errorf("at the limit: %+v (%d lookups)", p, asked)
	}

	// Bounces: only of messages the person sent, and only in quantity.
	m.guard.reset("id-anna-1")
	var lines []string
	lines = append(lines, sentEvent(5, "anna@acme.example", 60))
	for range minBounces - 1 {
		lines = append(lines, failedEvent(5, "anna@acme.example"), failedEvent(99, "anna@acme.example"))
	}
	if p := run(lines...); len(p) != 0 {
		t.Errorf("paused for few bounces: %+v", p)
	}
	if p := run(failedEvent(5, "anna@acme.example")); len(p) != 1 || p[0].Reason != "bounces" || p[0].Failed != minBounces {
		t.Errorf("many bounces: %+v", p)
	}
	m.guard.reset("id-anna-1")
	if p := run(append(lines, sentEvent(6, "anna@acme.example", 30), failedEvent(5, "anna@acme.example"))...); len(p) != 0 {
		t.Errorf("paused although most mail arrives: %+v", p)
	}

	// Refused messages survive a restart of the agent, the newest ones.
	for range 6 {
		run(lines...)
	}
	again := testManager(t)
	again.StateDir = m.StateDir
	if f := again.failures(); len(f) != maxFailures || f[0].Detail != "User unknown" {
		t.Errorf("%d failures", len(f))
	}
}

func TestTallyForgets(t *testing.T) {
	var c tally
	start := time.Unix(1_800_000_000, 0)
	c.add(start, 10, 1)
	c.add(start.Add(30*time.Minute), 5, 0)
	for _, x := range []struct {
		after        time.Duration
		sent, failed int
	}{{31 * time.Minute, 15, 1}, {61 * time.Minute, 5, 0}, {2 * time.Hour, 0, 0}} {
		if s, f := c.hour(start.Add(x.after)); s != x.sent || f != x.failed {
			t.Errorf("after %v: %d %d", x.after, s, f)
		}
	}
	// The same minute of the next hour starts at nothing.
	c.add(start.Add(time.Hour), 1, 0)
	if s, _ := c.hour(start.Add(time.Hour)); s != 6 {
		t.Errorf("an hour later: %d", s)
	}
}

func TestEventsNeedSignature(t *testing.T) {
	m := testManager(t)
	_ = os.MkdirAll(m.StateDir, 0o700)
	if err := m.save(&state{User: "u", Secret: "s", HookKey: "key"}); err != nil {
		t.Fatal(err)
	}
	got := make(chan []event, 1)
	h := m.events(got)
	body := `{"events":[` + sentEvent(1, "a@acme.example", 1) + `]}`
	sign := func(key string) string {
		mac := hmac.New(sha256.New, []byte(key))
		mac.Write([]byte(body))
		return base64.StdEncoding.EncodeToString(mac.Sum(nil))
	}
	post := func(sig string) int {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		r.Header.Set("X-Signature", sig)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	for _, sig := range []string{"", "x", sign("other"), sign("")} {
		if c := post(sig); c != http.StatusForbidden {
			t.Errorf("signature %q: %d", sig, c)
		}
	}
	if len(got) != 0 {
		t.Error("an unsigned batch was used")
	}
	if c := post(sign("key")); c != 200 || len(got) != 1 {
		t.Errorf("signed: %d", c)
	}
	// Full: the engine keeps the batch and tries again.
	if c := post(sign("key")); c != http.StatusServiceUnavailable {
		t.Errorf("busy: %d", c)
	}
}

func TestOptionsValidate(t *testing.T) {
	ok := func() Options {
		o := testOptions("mail.acme.example")
		o.Allow, o.Block = []string{"a.b+c@some.example"}, []string{"evil.example"}
		o.Relay = &Relay{Host: "smtp.relay.example", Port: 587, Username: "u", Password: "p"}
		return o
	}
	o := ok()
	if err := o.validate(); err != nil {
		t.Fatal(err)
	}
	for name, change := range map[string]func(*Options){
		"no limit":         func(o *Options) { o.MailboxHour = 0 },
		"quote in list":    func(o *Options) { o.Block = []string{"a'b@some.example"} },
		"no domain":        func(o *Options) { o.Allow = []string{"someone"} },
		"relay address":    func(o *Options) { o.Relay.Host = "10.0.0.1" },
		"relay port":       func(o *Options) { o.Relay.Port = 0 },
		"half a login":     func(o *Options) { o.Relay.Password = "" },
		"too many senders": func(o *Options) { o.Block = make([]string, MaxSenders+1) },
	} {
		o := ok()
		change(&o)
		if o.validate() == nil {
			t.Errorf("%s is accepted", name)
		}
	}
}

func TestQueued(t *testing.T) {
	var o object
	raw := `{"id":"q1","returnPath":"a@acme.example","size":47,"recipients":{
		"z@x.example":{"retryCount":3,"status":{"@type":"TemporaryFailure","responseHostname":"mx.x.example","responseCode":451,"responseEnhanced":"4.7.1","responseMessage":"Later"}},
		"b@x.example":{"status":{"@type":"Completed"}},"c@x.example":{"status":{"@type":"Scheduled"}},
		"d@x.example":{"status":{"@type":"PermanentFailure","errorType":"dnsError"}},
		"e@x.example":{"status":{"@type":"Completed"}},"f@x.example":{"status":{"@type":"Completed"}}}}`
	if err := json.Unmarshal([]byte(raw), &o); err != nil {
		t.Fatal(err)
	}
	q := queued(o)
	if q.More != 1 || len(q.To) != shownReceivers || q.To[0].Address != "z@x.example" || q.To[0].Tries != 3 ||
		q.To[0].Detail != "mx.x.example: 451 4.7.1 Later" || q.To[2].Detail != "dnsError" {
		t.Errorf("%+v", q)
	}
	m := testManager(t)
	for _, c := range []QueueChange{{Action: "send", IDs: []string{"a"}}, {Action: "retry"}, {Action: "retry", IDs: []string{"a b"}},
		{Action: "delete", Sender: "everyone"}, {Action: "delete", Sender: "a@b.example", IDs: []string{"a"}}} {
		if _, err := m.ChangeQueue(context.Background(), c, &bytes.Buffer{}); err == nil || strings.Contains(err.Error(), "installed") {
			t.Errorf("%+v: %v", c, err)
		}
	}
}

func TestUnzipStaysInside(t *testing.T) {
	pack := func(name string, mode os.FileMode) []byte {
		var b bytes.Buffer
		z := zip.NewWriter(&b)
		h := &zip.FileHeader{Name: name}
		h.SetMode(mode)
		w, err := z.CreateHeader(h)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write([]byte("/etc/passwd"))
		_ = z.Close()
		return b.Bytes()
	}
	for name, mode := range map[string]os.FileMode{"../out.html": 0o644, "/abs.html": 0o644, "a/../../out.html": 0o644, "link": os.ModeSymlink | 0o777} {
		dir := filepath.Join(t.TempDir(), "in")
		_ = os.Mkdir(dir, 0o755)
		raw := pack(name, mode)
		if err := unzip(bytes.NewReader(raw), int64(len(raw)), dir); err == nil {
			t.Errorf("%s was unpacked", name)
		}
	}
	dir := t.TempDir()
	raw := pack("en/mail/index.html", 0o777)
	if err := unzip(bytes.NewReader(raw), int64(len(raw)), dir); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(filepath.Join(dir, "en/mail/index.html")); err != nil || st.Mode().Perm()&0o111 != 0 {
		t.Errorf("%v %v", st, err)
	}
}
