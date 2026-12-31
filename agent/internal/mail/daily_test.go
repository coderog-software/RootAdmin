package mail

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/smtp"
	"net/textproto"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeMX is the internet: it takes mail, but not for bad* (no such user) and
// not yet for later*.
type fakeMX struct {
	mu   sync.Mutex
	got  []string // "from to" per accepted message
	seen int      // RCPT commands
}

func (f *fakeMX) serve(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		go f.talk(c)
	}
}

func (f *fakeMX) talk(c net.Conn) {
	defer c.Close()
	r := bufio.NewReader(c)
	fmt.Fprint(c, "220 mx.example.net ESMTP\r\n")
	var from string
	var to []string
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimSpace(line)
		addr := line[strings.Index(line, "<")+1:]
		addr, _, _ = strings.Cut(addr, ">")
		switch verb, _, _ := strings.Cut(strings.ToUpper(line), " "); verb {
		case "EHLO", "HELO":
			fmt.Fprint(c, "250 mx.example.net\r\n")
		case "MAIL":
			from, to = addr, nil
			fmt.Fprint(c, "250 ok\r\n")
		case "RCPT":
			f.mu.Lock()
			f.seen++
			f.mu.Unlock()
			switch {
			case strings.HasPrefix(addr, "bad"):
				fmt.Fprint(c, "550 5.1.1 User unknown\r\n")
			case strings.HasPrefix(addr, "later"):
				fmt.Fprint(c, "451 4.7.1 Greylisted, try later\r\n")
			default:
				to = append(to, addr)
				fmt.Fprint(c, "250 ok\r\n")
			}
		case "DATA":
			fmt.Fprint(c, "354 go\r\n")
			for line != "." {
				if line, err = r.ReadString('\n'); err != nil {
					return
				}
				line = strings.TrimRight(line, "\r\n")
			}
			f.mu.Lock()
			for _, t := range to {
				f.got = append(f.got, from+" "+t)
			}
			f.mu.Unlock()
			fmt.Fprint(c, "250 ok\r\n")
		case "QUIT":
			fmt.Fprint(c, "221 bye\r\n")
			return
		default:
			fmt.Fprint(c, "250 ok\r\n")
		}
	}
}

func (f *fakeMX) count(want string) (n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, g := range f.got {
		if g == want {
			n++
		}
	}
	return n
}

func (f *fakeMX) to(addr string) (n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, g := range f.got {
		if strings.HasSuffix(g, " "+addr) {
			n++
		}
	}
	return n
}

// submit sends one message the way a mail app does.
func submit(user, pass string, to ...string) error {
	c, err := tls.Dial("tcp", "127.0.0.1:465", insecure)
	if err != nil {
		return err
	}
	s, err := smtp.NewClient(c, "mail.host.example")
	if err != nil {
		return err
	}
	defer s.Close()
	if err := s.Auth(smtp.PlainAuth("", user, pass, "mail.host.example")); err != nil {
		return err
	}
	return deliver(s, user, to, "Subject: hello\r\nFrom: "+user+"\r\n\r\nHi\r\n")
}

func deliver(s *smtp.Client, from string, to []string, msg string) error {
	if err := s.Mail(from); err != nil {
		return err
	}
	for _, t := range to {
		if err := s.Rcpt(t); err != nil {
			return err
		}
	}
	w, err := s.Data()
	if err != nil {
		return err
	}
	if _, err := io.WriteString(w, msg); err != nil {
		return err
	}
	return w.Close()
}

// arrive brings a message in from the internet.
func arrive(from, to, extra string) error {
	c, err := net.Dial("tcp", "127.0.0.1:25")
	if err != nil {
		return err
	}
	s, err := smtp.NewClient(c, "x")
	if err != nil {
		return err
	}
	defer s.Close()
	if err := s.Hello("mx.example.org"); err != nil {
		return err
	}
	return deliver(s, from, []string{to}, fmt.Sprintf("From: <%s>\r\nTo: <%s>\r\nSubject: note\r\nDate: %s\r\nMessage-ID: <%d@example.org>\r\nMIME-Version: 1.0\r\n%s",
		from, to, time.Now().Format(time.RFC1123Z), time.Now().UnixNano(), extra))
}

const plain = "Content-Type: text/plain\r\n\r\nSee you tomorrow at the office.\r\n"

func attached(name string) string {
	return "Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\n" + plain + "--b\r\nContent-Type: application/octet-stream; name=\"" +
		name + "\"\r\nContent-Disposition: attachment; filename=\"" + name + "\"\r\n\r\nMZabc\r\n--b--\r\n"
}

func inFolder(t *testing.T, user, pass, folder string) int {
	t.Helper()
	c, err := tls.Dial("tcp", "127.0.0.1:993", insecure)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(10 * time.Second))
	r := textproto.NewConn(c)
	_, _ = r.ReadLine()
	fmt.Fprintf(c, "a LOGIN %q %q\r\n", user, pass)
	n := -1
	for {
		line, err := r.ReadLine()
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasSuffix(line, " EXISTS") {
			_, _ = fmt.Sscanf(line, "* %d EXISTS", &n)
		}
		if strings.HasPrefix(line, "a ") {
			fmt.Fprintf(c, "b EXAMINE %q\r\n", folder)
		}
		if strings.HasPrefix(line, "b ") {
			return n
		}
	}
}

// webUser talks to the engine the way webmail does, through Caddy's key.
type webUser struct {
	t               *testing.T
	user, pass, key string
}

func (u webUser) ask(method, path, kind, body string) (object, error) {
	req, _ := http.NewRequest(method, "http://"+Addr+path, strings.NewReader(body))
	req.SetBasicAuth(u.user, u.pass)
	req.Header.Set("X-Forwarded-For", "203.0.113.5")
	req.Header.Set("X-Rootadmin-Key", u.key)
	req.Header.Set("Content-Type", kind)
	r, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer r.Body.Close()
	raw, _ := io.ReadAll(r.Body)
	var out object
	if json.Unmarshal(raw, &out) != nil || r.StatusCode > 299 {
		return nil, fmt.Errorf("%s %s: %d %s", method, path, r.StatusCode, raw)
	}
	return out, nil
}

func (u webUser) account() string {
	u.t.Helper()
	out, err := u.ask("GET", "/jmap/session", "", "")
	if err != nil {
		u.t.Fatal(err)
	}
	all, _ := out["primaryAccounts"].(object)
	return str(all, "urn:ietf:params:jmap:mail")
}

func (u webUser) call(method string, args object) error {
	args["accountId"] = u.account()
	body, _ := json.Marshal(object{"using": []string{"urn:ietf:params:jmap:core", "urn:ietf:params:jmap:sieve", "urn:ietf:params:jmap:vacationresponse"},
		"methodCalls": []any{[]any{method, args, "0"}}})
	res, err := u.ask("POST", "/jmap", "application/json", string(body))
	if err != nil {
		return err
	}
	out, _ := json.Marshal(res)
	for _, bad := range []string{`"error"`, `"notUpdated":{"`, `"notCreated":{"`} {
		if strings.Contains(string(out), bad) {
			return fmt.Errorf("%s: %s", method, out)
		}
	}
	return nil
}

func (u webUser) rule(name, script string) error {
	up, err := u.ask("POST", "/jmap/upload/"+u.account()+"/", "application/sieve", script)
	if err != nil {
		return err
	}
	return u.call("SieveScript/set", object{"create": object{"a": object{"name": name, "blobId": up["blobId"]}}, "onSuccessActivateScript": "#a"})
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for range 30 {
		if ok() {
			return
		}
		time.Sleep(250 * time.Millisecond)
	}
	t.Fatalf("never happened: %s", what)
}

// TestRealDaily drives a real Stalwart through what people and attackers do.
// Webmail is part of it when ROOTADMIN_TEST_WEBMAIL names its archive.
func TestRealDaily(t *testing.T) {
	archive, web := os.Getenv("ROOTADMIN_TEST_STALWART"), os.Getenv("ROOTADMIN_TEST_WEBMAIL")
	if archive == "" {
		t.Skip("set ROOTADMIN_TEST_STALWART to the engine's release archive")
	}
	dir := t.TempDir()
	elog, err := os.Create(filepath.Join(dir, "engine.log"))
	if err != nil {
		t.Fatal(err)
	}
	told := make(chan Pause, 10)
	m := &Manager{
		BinDir: filepath.Join(dir, "bin"), DataDir: filepath.Join(dir, "mail"), StateDir: filepath.Join(dir, "agent"),
		UnitDir: filepath.Join(dir, "units"), CaddyDir: filepath.Join(dir, "caddy"), WebDir: filepath.Join(dir, "web"), Arch: runtime.GOARCH,
		Chown: func(string) error { return nil }, Wait: 30 * time.Second,
		Notify: func(_ context.Context, p Pause) error { told <- p; return nil },
		Download: func(_ context.Context, url string, w io.Writer) (string, error) {
			path, sum := archive, releases[runtime.GOARCH].sum
			if strings.HasSuffix(url, ".zip") {
				path, sum = web, webmailSum
			}
			f, err := os.Open(path)
			if err != nil {
				return "", err
			}
			defer f.Close()
			_, err = io.Copy(w, f)
			return sum, err
		},
	}
	_ = os.MkdirAll(m.UnitDir, 0o755)
	f := &fakeSystemd{t: t, m: m, log: elog}
	m.Exec = f.exec
	defer func() {
		f.stop()
		if t.Failed() {
			b, _ := os.ReadFile(elog.Name())
			for l := range strings.Lines(string(b)) {
				if strings.Contains(l, "(message-ingest.") || strings.Contains(l, " ERROR ") {
					t.Log(strings.TrimSpace(l))
				}
			}
		}
	}()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	refused := func(what string, err error) {
		t.Helper()
		if err == nil {
			t.Errorf("%s should be refused", what)
		}
	}
	go func() { _ = m.Guard(ctx, slog.New(slog.DiscardHandler)) }()

	mx := &fakeMX{}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	must(err)
	defer ln.Close()
	go mx.serve(ln)

	o := testOptions("mail.host.example")
	o.MailboxHour, o.Webmail = 60, web != ""
	o.Block = []string{"evil.example", "one@example.org"}
	o.Relay = &Relay{Host: "relay.host.example", Port: 587, Username: "u", Password: "p"}
	_, err = m.Install(ctx, o, io.Discard)
	must(err)
	pid := f.cmd.Process.Pid
	_, err = m.Install(ctx, o, io.Discard)
	must(err)
	if f.cmd.Process.Pid != pid {
		t.Error("installing again without changes restarted the engine")
	}

	// The relay is the fake one from here on, which speaks no TLS.
	a, s, err := m.open()
	must(err)
	routes, err := a.find(ctx, "MtaRoute", nil)
	must(err)
	for _, r := range routes {
		if str(r, "name") == relayName {
			must(a.update(ctx, "MtaRoute", str(r, "id"), object{"host": "127.0.0.1", "port": ln.Addr().(*net.TCPAddr).Port, "auth": object{"@type": "None"}}))
		}
	}
	tlss, err := a.find(ctx, "MtaTlsStrategy", nil)
	must(err)
	for _, r := range tlss {
		if str(r, "name") == relayName {
			must(a.update(ctx, "MtaTlsStrategy", str(r, "id"), object{"startTls": "disable"}))
		}
	}
	// Without DNS every sender looks odd: leave room for that.
	must(a.update(ctx, "SpamSettings", "singleton", object{"scoreSpam": 12}))
	must(m.restart(ctx))
	must(m.ready(ctx, a))

	const p1 = "First-pass-123"
	d := Domain{Name: "acme.example", Enabled: true, Mailboxes: []Mailbox{
		{ID: "id-anna-1", Name: "anna", Enabled: true, PasswordHash: hash1, Aliases: []string{"info"}},
		{ID: "id-bert-1", Name: "bert", Enabled: true, PasswordHash: hash1},
		{ID: "id-cleo-1", Name: "cleo", Enabled: true, PasswordHash: hash1, Forward: &Forward{To: []string{"cleo@home.example"}, Keep: true}},
	}}
	apply := func() *Applied {
		t.Helper()
		out, err := m.Apply(ctx, d, io.Discard)
		must(err)
		for i := range d.Mailboxes {
			d.Mailboxes[i].PasswordHash = ""
		}
		return out
	}
	apply()
	if out := apply(); out.Changed != 0 {
		t.Errorf("applying the same again changed %d", out.Changed)
	}

	// Ordinary mail goes out.
	must(submit("anna@acme.example", p1, "ok@example.net"))
	eventually(t, "delivery through the relay", func() bool { return mx.count("anna@acme.example ok@example.net") == 1 })

	// Forwarding, with a copy kept.
	must(arrive("ok@example.org", "cleo@acme.example", plain))
	eventually(t, "forwarded mail", func() bool { return mx.count("cleo@acme.example cleo@home.example") == 1 })
	if n := inFolder(t, "cleo@acme.example", p1, "INBOX"); n != 1 {
		t.Errorf("cleo has %d messages, not 1", n)
	}
	d.Mailboxes[2].Forward.Keep = false
	if out := apply(); out.Changed != 1 {
		t.Errorf("changing a forward: %+v", out)
	}
	must(arrive("ok@example.org", "cleo@acme.example", plain))
	eventually(t, "forwarded mail", func() bool { return mx.count("cleo@acme.example cleo@home.example") == 2 })
	d.Mailboxes[2].Forward = nil
	apply()
	must(arrive("ok@example.org", "cleo@acme.example", plain))
	eventually(t, "mail without forwarding", func() bool { return inFolder(t, "cleo@acme.example", p1, "INBOX") == 2 })
	if n := mx.count("cleo@acme.example cleo@home.example"); n != 2 {
		t.Errorf("forwarded %d times", n)
	}

	// Spam is not passed on.
	d.Mailboxes[2].Forward = &Forward{To: []string{"cleo@home.example"}}
	apply()
	must(arrive("spam@nowhere.invalid", "cleo@acme.example", attached("invoice.exe")))
	eventually(t, "spam in Junk", func() bool { return inFolder(t, "cleo@acme.example", p1, "Junk Mail") == 1 })
	if n := mx.count("cleo@acme.example cleo@home.example"); n != 2 {
		t.Errorf("spam was forwarded (%d)", n)
	}

	// People make rules and away messages in webmail. A rule of their own
	// would switch the panel's forwarding off, so it is one or the other.
	cleo := webUser{t: t, user: "cleo@acme.example", pass: p1, key: s.EdgeKey}
	filed := "require [\"fileinto\", \"mailbox\"];\nif header :contains \"Subject\" \"note\" { fileinto :create \"Work\"; }\n"
	d.Mailboxes[2].Forward = nil
	apply()
	must(cleo.rule("rules", filed))
	must(arrive("ok@example.org", "cleo@acme.example", plain))
	eventually(t, "mail filed by a rule", func() bool { return inFolder(t, "cleo@acme.example", p1, "Work") == 1 })
	d.Mailboxes[2].Forward = &Forward{To: []string{"cleo@home.example"}, Keep: true}
	apply()
	must(arrive("ok@example.org", "cleo@acme.example", plain))
	eventually(t, "forwarding instead of the rule", func() bool { return mx.count("cleo@acme.example cleo@home.example") == 3 })
	refused("a rule in a forwarded mailbox", cleo.rule("more", filed))
	must(cleo.call("VacationResponse/set", object{"update": object{"singleton": object{"isEnabled": true, "subject": "Away", "textBody": "Back on Monday."}}}))
	must(arrive("friend@example.org", "cleo@acme.example", plain))
	eventually(t, "an away message", func() bool { return mx.to("friend@example.org") == 1 })
	eventually(t, "forwarding next to an away message", func() bool { return mx.count("cleo@acme.example cleo@home.example") == 4 })
	if out := apply(); out.Changed != 0 {
		t.Errorf("an away message counts as a difference: %+v", out)
	}
	must(cleo.call("VacationResponse/set", object{"update": object{"singleton": object{"isEnabled": false}}}))

	// Blocked senders are refused; a risky file lands in Junk.
	refused("a blocked address", arrive("one@example.org", "anna@acme.example", plain))
	refused("a blocked domain", arrive("x@evil.example", "anna@acme.example", plain))
	must(arrive("two@example.org", "anna@acme.example", plain))
	must(arrive("two@example.org", "anna@acme.example", attached("invoice.exe")))
	eventually(t, "a program in Junk", func() bool { return inFolder(t, "anna@acme.example", p1, "Junk Mail") == 1 })
	eventually(t, "a normal message in the inbox", func() bool { return inFolder(t, "anna@acme.example", p1, "INBOX") == 1 })

	// The queue: who waits and why, again now, away with it.
	must(submit("anna@acme.example", p1, "later@example.net", "bad@example.net"))
	var q *Queue
	eventually(t, "a waiting message", func() bool {
		q, err = m.Queue(ctx)
		must(err)
		return q.Total == 1 && len(q.Failures) == 1 && len(q.Messages[0].To) == 2 && q.Messages[0].To[0].Status == "retrying"
	})
	if t.Failed() {
		t.Fatalf("queue: %+v", q)
	}
	if w := q.Messages[0].To[0]; w.Address != "later@example.net" || !strings.Contains(w.Detail, "Greylisted") {
		t.Errorf("waiting: %+v", w)
	}
	if x := q.Failures[0]; x.To != "bad@example.net" || !strings.Contains(x.Detail, "User unknown") {
		t.Errorf("failure: %+v", x)
	}
	mx.mu.Lock()
	seen := mx.seen
	mx.mu.Unlock()
	res, err := m.ChangeQueue(ctx, QueueChange{Action: "retry", IDs: []string{q.Messages[0].ID}}, io.Discard)
	must(err)
	if res["changed"] != 1 {
		t.Errorf("retry: %v", res)
	}
	eventually(t, "another try", func() bool { mx.mu.Lock(); defer mx.mu.Unlock(); return mx.seen > seen })
	res, err = m.ChangeQueue(ctx, QueueChange{Action: "delete", Sender: "anna@acme.example"}, io.Discard)
	must(err)
	if res["changed"] != 1 {
		t.Errorf("delete: %v", res)
	}
	if q, err = m.Queue(ctx); err != nil || q.Total != 0 {
		t.Errorf("after delete: %+v %v", q, err)
	}

	// A stolen password: many receivers in a short time.
	stolen := 0
	for i := range 30 {
		var to []string
		for j := range 5 {
			to = append(to, fmt.Sprintf("v%d-%d@example.net", i, j))
		}
		if submit("bert@acme.example", p1, to...) != nil {
			break
		}
		stolen++
	}
	var p Pause
	select {
	case p = <-told:
	case <-time.After(15 * time.Second):
		t.Fatalf("the hacked mailbox was not paused (sent %d)", stolen)
	}
	if p.Mailbox != "id-bert-1" || p.Reason != "limit" || p.Sent < 60 {
		t.Errorf("pause: %+v", p)
	}
	t.Logf("paused after %d messages, %d receivers", stolen, p.Sent)
	refused("sending from a paused mailbox", submit("bert@acme.example", p1, "x@example.net"))
	refused("signing in to a paused mailbox", imapLogin("bert@acme.example", p1))
	must(arrive("two@example.org", "bert@acme.example", plain))
	must(submit("anna@acme.example", p1, "ok@example.net"))
	// It stays off until someone says otherwise, also after a new apply.
	if out := apply(); out.Paused["id-bert-1"] == nil {
		t.Errorf("paused: %+v", out)
	}
	refused("a paused mailbox after apply", imapLogin("bert@acme.example", p1))
	d.Resume = []string{"id-bert-1"}
	if out := apply(); len(out.Paused) != 0 {
		t.Errorf("paused after resume: %+v", out)
	}
	d.Resume = nil
	must(imapLogin("bert@acme.example", p1))

	// A bought list: a mailbox under the limit, but the addresses are wrong.
	for i := range 6 {
		var to []string
		for j := range 5 {
			to = append(to, fmt.Sprintf("bad%d-%d@example.net", i, j))
		}
		if submit("cleo@acme.example", p1, to...) != nil {
			break
		}
	}
	select {
	case p = <-told:
		if p.Mailbox != "id-cleo-1" || p.Reason != "bounces" {
			t.Errorf("pause: %+v", p)
		}
	case <-time.After(20 * time.Second):
		t.Error("the mailbox with bounces was not paused")
	}

	// The API is open to Caddy only, and there never to the engine's admin.
	ask := func(user, pass string, h map[string]string) int {
		req, _ := http.NewRequest(http.MethodGet, "http://"+Addr+"/jmap/session", nil)
		req.SetBasicAuth(user, pass)
		for k, v := range h {
			req.Header.Set(k, v)
		}
		r, err := http.DefaultClient.Do(req)
		must(err)
		r.Body.Close()
		return r.StatusCode
	}
	far := map[string]string{"X-Forwarded-For": "203.0.113.5"}
	near := map[string]string{"X-Forwarded-For": "203.0.113.5", "X-Rootadmin-Key": s.EdgeKey}
	if c := ask("anna@acme.example", p1, near); c != 200 {
		t.Errorf("webmail: %d", c)
	}
	if c := ask("anna@acme.example", p1, far); c != 403 {
		t.Errorf("a made-up visitor: %d", c)
	}
	if c := ask(s.User, s.Secret, near); c == 200 {
		t.Error("the engine's admin can sign in from the web")
	}
	if c := ask(s.User, s.Secret, nil); c != 200 {
		t.Errorf("the agent: %d", c)
	}

	if web != "" {
		root, key := m.Webmail("mail.host.example")
		if root == "" || key != s.EdgeKey {
			t.Errorf("webmail: %q %q", root, key)
		}
		if st, err := os.Stat(filepath.Join(root, "en", "mail", "index.html")); err != nil || st.Mode().Perm() != 0o644 {
			t.Errorf("webmail files: %v %v", st, err)
		}
	}
	// Relay and webmail off again.
	o.Relay, o.Webmail, o.Block = nil, false, nil
	_, err = m.Install(ctx, o, io.Discard)
	must(err)
	if root, _ := m.Webmail("mail.host.example"); root != "" {
		t.Error("webmail is still there")
	}
	must(arrive("x@evil.example", "anna@acme.example", plain))
	out, err := a.singleton(ctx, "MtaOutboundStrategy")
	must(err)
	if !same(out["route"], when("is_local_domain(rcpt_domain)", "'local'", "'mx'")) {
		t.Errorf("route: %v", out["route"])
	}
}
