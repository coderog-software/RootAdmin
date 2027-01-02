package mail

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Options are the settings of a mail server, as the panel holds them.
type Options struct {
	Hostname string `json:"hostname"`
	// Webmail serves the web client on the hostname.
	Webmail bool `json:"webmail"`
	// MailboxHour and DomainHour bound sending: recipients an hour for one
	// mailbox, messages an hour for one domain.
	MailboxHour int `json:"mailbox_hour"`
	DomainHour  int `json:"domain_hour"`
	// Pause stops a mailbox that reaches the limit or gets many bounces.
	Pause bool `json:"pause"`
	// Allow and Block hold addresses and domains of senders.
	Allow []string `json:"allow"`
	Block []string `json:"block"`
	// Relay sends all outgoing mail through another server, or is nil.
	Relay *Relay `json:"relay,omitempty"`
}

// Relay is an SMTP service that delivers our mail.
type Relay struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
}

// MaxSenders bounds the allow and the block list.
const MaxSenders = 500

var senderRe = regexp.MustCompile(`^[a-z0-9.!#$%&*+/=?^_{|}~-]{1,64}$`)

func validSender(s string) bool {
	local, domain, ok := strings.Cut(s, "@")
	if !ok {
		return ValidHost(s)
	}
	return senderRe.MatchString(local) && ValidHost(domain)
}

func (o *Options) validate() error {
	if !ValidHost(o.Hostname) || strings.Count(o.Hostname, ".") < 2 {
		return fmt.Errorf("%q is not a mail server name; use one like mail.example.com", o.Hostname)
	}
	if o.MailboxHour < 1 || o.MailboxHour > 100_000 || o.DomainHour < 1 || o.DomainHour > 1_000_000 {
		return errors.New("invalid sending limits")
	}
	for _, l := range [][]string{o.Allow, o.Block} {
		if len(l) > MaxSenders {
			return fmt.Errorf("too many senders in a list (%d, max %d)", len(l), MaxSenders)
		}
		for _, s := range l {
			if !validSender(s) {
				return fmt.Errorf("%q is not an address or a domain", s)
			}
		}
	}
	if r := o.Relay; r != nil {
		// The engine keeps the password, so it must never go out in the clear:
		// ports other than 465 start with STARTTLS, which the route requires.
		if !ValidHost(r.Host) || net.ParseIP(r.Host) != nil || r.Port < 1 || r.Port > 65535 {
			return errors.New("invalid relay server")
		}
		if (r.Username == "") != (r.Password == "") || len(r.Username) > 254 || len(r.Password) > 1024 {
			return errors.New("the relay needs a user name and a password, or neither")
		}
	}
	return nil
}

func when(cond, value, otherwise string) object {
	return object{"match": object{"0": object{"if": cond, "then": value}}, "else": otherwise}
}

const (
	allowList = "rootadmin-allow"
	blockList = "rootadmin-block"
	relayName = "rootadmin-relay"
	// keyHeader proves to the engine that a request came through Caddy: only
	// then may it say which address the visitor has.
	keyHeader = "x-rootadmin-key"
	// HookAddr is where the agent listens for the engine's delivery events.
	HookAddr = "127.0.0.1:2023"
)

// inList: is the sender, or its domain, in one of our lists?
func inList(list, address, domain string) string {
	return fmt.Sprintf("(key_exists('%s', %s) || key_exists('%s', %s))", list, address, list, domain)
}

// singles are the engine's one-of-a-kind settings.
func (s *state) singles() []single {
	route := "'mx'"
	if s.Options.Relay != nil {
		route = "'" + relayName + "'"
	}
	tls := when("retry_num > 0 && last_error == 'tls'", "'invalid-tls'", "'default'")
	if s.Options.Relay != nil {
		tls = always("'" + relayName + "'")
	}
	return []single{
		{"Sharing", object{"allowDirectoryQueries": false, "maxShares": 1, "listMailingLists": false}, false},
		// Tables of who owns which address, tens of MB from GitHub every day.
		{"Asn", object{"@type": "Disabled"}, true},
		// Do not tell signed-in people which addresses other customers have.
		{"MtaExtensions", object{"vrfy": always("false"), "expn": always("false")}, true},
		// The engine blocks addresses that guess passwords, for good by
		// default: an office with one wrong password would stay locked out.
		{"Security", object{"authBanPeriod": time.Hour.Milliseconds(), "abuseBanPeriod": (24 * time.Hour).Milliseconds(),
			"loiterBanPeriod": time.Hour.Milliseconds(), "scanBanPeriod": (24 * time.Hour).Milliseconds()}, true},
		// Caddy says who the visitor is. Other programs on this server could
		// claim any address, and get others banned: they lack the key.
		{"Http", object{"clientIpSource": "xForwardedFor", "forwardedHops": 1, "usePermissiveCors": false,
			"allowedEndpoints": when("contains(headers, '"+keyHeader+": "+s.EdgeKey+"')", "200", "403")}, true},
		{"MtaStageMail", object{"isSenderAllowed": always("!is_empty(authenticated_as) || !(key_exists('spam-block', sender_domain) || " +
			inList(blockList, "sender", "sender_domain") + ")")}, true},
		{"MtaOutboundStrategy", object{"route": when("is_local_domain(rcpt_domain)", "'local'", route), "tls": tls}, true},
	}
}

type single struct {
	kind    string
	want    object
	restart bool
}

func (s *state) throttles() []object {
	return []object{
		{"description": "Sender IP throttle", "enable": true, "key": object{"remoteIp": true},
			"match": always("true"), "rate": rate(30, time.Second)},
		// The engine's default of 25 an hour would refuse mail from large senders.
		{"description": "Sender address to recipient throttle", "enable": true,
			"key": object{"senderDomain": true, "rcpt": true}, "match": always("true"), "rate": rate(1000, time.Hour)},
		// A stolen password can send this much at most, also when the agent
		// is not there to pause the mailbox.
		{"description": "RootAdmin: sending per mailbox", "enable": true, "key": object{"authenticatedAs": true},
			"match": always("!is_empty(authenticated_as)"), "rate": rate(s.Options.MailboxHour, time.Hour)},
		{"description": "RootAdmin: sending per domain", "enable": true, "key": object{"senderDomain": true},
			"match": always("!is_empty(authenticated_as)"), "rate": rate(s.Options.DomainHour, time.Hour)},
	}
}

// ensure creates or changes the object of a kind whose key field has the
// wanted value. It reports whether anything changed.
func (a *api) ensure(ctx context.Context, kind, key string, have []object, want object) (bool, error) {
	for _, o := range have {
		if str(o, key) != str(want, key) {
			continue
		}
		if same(o, want) {
			return false, nil
		}
		patch := object{}
		for k, v := range want {
			if k != key && k != "@type" {
				patch[k] = v
			}
		}
		return true, a.update(ctx, kind, str(o, "id"), patch)
	}
	_, err := a.create(ctx, kind, want)
	return true, err
}

// hookEvents are what the agent counts: who sent how much, and what failed.
// They hold addresses and results, never subjects or text.
var hookEvents = object{"queue.authenticated-message-queued": true, "delivery.dsn-perm-fail": true}

// hook makes the engine report deliveries to the agent, signed.
func (m *Manager) hook(ctx context.Context, a *api, s *state) (bool, error) {
	hooks, err := a.get(ctx, "WebHook", nil)
	if err != nil {
		return false, err
	}
	want := object{"url": "http://" + m.hookAddr() + "/", "enable": true, "eventsPolicy": "include", "events": hookEvents,
		"lossy": false, "throttle": 1000, "level": "info"}
	for _, h := range hooks {
		if str(h, "url") == want["url"] && same(h, want) {
			return false, nil
		}
	}
	want["signatureKey"] = object{"@type": "Value", "secret": s.HookKey}
	return a.ensure(ctx, "WebHook", "url", hooks, want)
}

// relay writes the route to the relay. The engine does not give the
// password back, so the agent remembers what it wrote.
func (m *Manager) relay(ctx context.Context, a *api, s *state) (bool, error) {
	r := s.Options.Relay
	routes, err := a.find(ctx, "MtaRoute", nil)
	if err != nil {
		return false, err
	}
	if r == nil {
		// The strategy no longer names the route, so it can go.
		for _, o := range routes {
			if str(o, "name") == relayName {
				return true, a.destroy(ctx, "MtaRoute", str(o, "id"))
			}
		}
		return false, nil
	}
	strategies, err := a.find(ctx, "MtaTlsStrategy", nil)
	if err != nil {
		return false, err
	}
	changed, err := a.ensure(ctx, "MtaTlsStrategy", "name", strategies, object{"name": relayName, "allowInvalidCerts": false,
		"startTls": "require", "dane": "disable", "mtaSts": "disable"})
	if err != nil {
		return false, err
	}
	auth := object{"@type": "None"}
	if r.Username != "" {
		auth = object{"@type": "Basic", "username": r.Username}
	}
	want := object{"@type": "Relay", "name": relayName, "description": "RootAdmin relay", "host": r.Host, "port": r.Port,
		"protocol": "smtp", "implicitTls": r.Port == 465, "allowInvalidCerts": false, "auth": auth}
	h := sha256.Sum256([]byte(r.Password))
	sum := hex.EncodeToString(h[:])
	if s.RelaySum == sum {
		for _, o := range routes {
			if str(o, "name") == relayName && same(o, want) {
				return changed, nil
			}
		}
	}
	if r.Username != "" {
		auth["secret"] = object{"@type": "Value", "secret": r.Password}
	}
	if _, err := a.ensure(ctx, "MtaRoute", "name", routes, want); err != nil {
		return false, err
	}
	s.RelaySum = sum
	return true, m.save(s)
}

// spam writes the senders lists and the rules that use them.
func (m *Manager) spam(ctx context.Context, a *api, o Options) (bool, error) {
	changed := false
	rules, err := a.find(ctx, "SpamRule", nil)
	if err != nil {
		return false, err
	}
	tags, err := a.find(ctx, "SpamTag", nil)
	if err != nil {
		return false, err
	}
	for i, r := range []struct {
		tag, cond string
		score     float64
	}{
		// An allowed sender must prove who it is, or anyone could use its name.
		{"RA_ALLOWED", "$DMARC_POLICY_ALLOW && " + inList(allowList, "from", "from.domain"), -100},
		{"RA_BLOCKED", inList(blockList, "from", "from.domain"), 100},
		// Programs and scripts end up in Junk, whatever else the message has.
		{"RA_RISKY_FILE", "$MIME_BAD_EXTENSION", 10},
	} {
		c, err := a.ensure(ctx, "SpamRule", "name", rules, object{"@type": "Any", "name": r.tag, "enable": true,
			"priority": 2000 + i, "condition": when(r.cond, "'"+r.tag+"'", "false")})
		if err != nil {
			return false, err
		}
		t, err := a.ensure(ctx, "SpamTag", "tag", tags, object{"@type": "Score", "tag": r.tag, "score": r.score})
		if err != nil {
			return false, err
		}
		changed = changed || c || t
	}
	// Web pages are on the engine's list of dangerous files. Invoices and
	// encrypted mail often come as one, so they do not count as programs.
	files, err := a.find(ctx, "SpamFileExtension", nil)
	// After its very first start the engine still loads its spam rules.
	for i := 0; err == nil && len(files) == 0 && i < 20; i++ {
		select {
		case <-ctx.Done():
			return false, ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
		files, err = a.find(ctx, "SpamFileExtension", nil)
	}
	if err != nil {
		return false, err
	}
	for ext, bad := range map[string]bool{"htm": false, "html": false, "wsf": true} {
		for _, f := range files {
			if str(f, "extension") != ext || same(f["isBad"], bad) {
				continue
			}
			if err := a.update(ctx, "SpamFileExtension", str(f, "id"), object{"isBad": bad}); err != nil {
				return false, err
			}
			changed = true
		}
	}
	for name, want := range map[string][]string{allowList: o.Allow, blockList: o.Block} {
		keys, err := a.find(ctx, "MemoryLookupKey", object{"namespace": name}, "namespace", "key")
		if err != nil {
			return false, err
		}
		have := map[string]bool{}
		for _, k := range keys {
			v := str(k, "key")
			if str(k, "namespace") != name {
				continue
			}
			if !slices.Contains(want, v) {
				if err := a.destroy(ctx, "MemoryLookupKey", str(k, "id")); err != nil {
					return false, err
				}
				changed = true
			}
			have[v] = true
		}
		for _, v := range want {
			if have[v] {
				continue
			}
			have[v] = true
			if _, err := a.create(ctx, "MemoryLookupKey", object{"namespace": name, "key": v, "isGlobPattern": false}); err != nil {
				return false, err
			}
			changed = true
		}
	}
	return changed, nil
}

func (m *Manager) hookAddr() string {
	if m.HookAddr != "" {
		return m.HookAddr
	}
	return HookAddr
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return strconv.Itoa(n) + " " + word + "s"
}
