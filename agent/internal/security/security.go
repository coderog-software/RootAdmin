// Package security reads a server's security posture (module M15) and
// manages the firewall rules the panel owns. Every command is a fixed
// program with a fixed argument list; there is no shell.
package security

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Exec runs a program and returns its combined output and exit code.
type Exec func(ctx context.Context, name string, args ...string) (string, int, error)

// Scanner reads the system. Fields are replaceable in tests.
type Scanner struct {
	Exec Exec
	// Exists reports whether a file exists (for /var/run/reboot-required).
	Exists func(path string) bool
}

// FileExists is the real Exists.
func FileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// Report is what security.scan returns. Each section has its own error,
// so one missing tool does not hide the rest.
type Report struct {
	SSH       SSH      `json:"ssh"`
	Logins    Logins   `json:"logins"`
	Updates   Updates  `json:"updates"`
	Firewall  Firewall `json:"firewall"`
	ScannedAt string   `json:"scannedAt"`
}

type SSH struct {
	Error    string            `json:"error,omitempty"`
	Ports    []int             `json:"ports"`
	Settings map[string]string `json:"settings"`
}

type Login struct {
	Time   string `json:"time"`
	User   string `json:"user"`
	From   string `json:"from"`
	Method string `json:"method"`
}

type Source struct {
	IP    string `json:"ip"`
	Count int    `json:"count"`
}

type Logins struct {
	Error        string   `json:"error,omitempty"`
	Failed       int      `json:"failed"`
	InvalidUsers int      `json:"invalidUsers"`
	Accepted     []Login  `json:"accepted"`
	TopFailing   []Source `json:"topFailing"`
}

type Updates struct {
	Error          string   `json:"error,omitempty"`
	Pending        int      `json:"pending"`
	Security       int      `json:"security"`
	SecurityList   []string `json:"securityPackages"`
	RebootRequired bool     `json:"rebootRequired"`
}

type Firewall struct {
	Error           string   `json:"error,omitempty"`
	Available       bool     `json:"available"`
	Active          bool     `json:"active"`
	DefaultIncoming string   `json:"defaultIncoming"`
	Rules           []string `json:"rules"`
}

// Settings from `sshd -T` worth showing.
var sshKeys = []string{
	"permitrootlogin", "passwordauthentication", "kbdinteractiveauthentication",
	"pubkeyauthentication", "permitemptypasswords", "maxauthtries", "x11forwarding",
}

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n] + "…"
	}
	return s
}

// Scan reads everything. It never changes the system.
func (s *Scanner) Scan(ctx context.Context, now time.Time) Report {
	r := Report{ScannedAt: now.UTC().Format(time.RFC3339)}
	r.SSH = s.ssh(ctx)
	r.Logins = s.logins(ctx)
	r.Updates = s.updates(ctx)
	r.Firewall = s.firewall(ctx)
	return r
}

func (s *Scanner) run(ctx context.Context, d time.Duration, name string, args ...string) (string, int, error) {
	ctx, cancel := context.WithTimeout(ctx, d)
	defer cancel()
	return s.Exec(ctx, name, args...)
}

// SSHPorts lists the ports sshd listens on, from `sshd -T` output.
func SSHPorts(out string) []int {
	var ports []int
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) == 2 && f[0] == "port" {
			if p, err := strconv.Atoi(f[1]); err == nil && p > 0 && p < 65536 {
				ports = append(ports, p)
			}
		}
	}
	return ports
}

func (s *Scanner) ssh(ctx context.Context) SSH {
	out := SSH{Ports: []int{}, Settings: map[string]string{}}
	text, code, err := s.run(ctx, 15*time.Second, "sshd", "-T")
	if err != nil || code != 0 {
		out.Error = "could not read the sshd settings: " + clip(text, 200)
		return out
	}
	for _, line := range strings.Split(text, "\n") {
		f := strings.Fields(line)
		if len(f) < 2 {
			continue
		}
		for _, k := range sshKeys {
			if f[0] == k {
				out.Settings[k] = strings.Join(f[1:], " ")
			}
		}
	}
	out.Ports = SSHPorts(text)
	return out
}

var (
	reFailed   = regexp.MustCompile(`Failed (?:password|publickey|keyboard-interactive/pam) for (invalid user )?(\S+) from (\S+)`)
	reInvalid  = regexp.MustCompile(`Invalid user (\S*) from (\S+)`)
	reAccepted = regexp.MustCompile(`Accepted (\S+) for (\S+) from (\S+)`)
)

// ParseAuthLog counts sshd events in journalctl -o short-iso lines.
func ParseAuthLog(text string) Logins {
	l := Logins{Accepted: []Login{}, TopFailing: []Source{}}
	byIP := map[string]int{}
	for _, line := range strings.Split(text, "\n") {
		if m := reAccepted.FindStringSubmatch(line); m != nil {
			ts := ""
			if f := strings.Fields(line); len(f) > 0 {
				ts = f[0]
			}
			l.Accepted = append(l.Accepted, Login{Time: ts, User: clip(m[2], 64), From: clip(m[3], 64), Method: clip(m[1], 32)})
			continue
		}
		if m := reFailed.FindStringSubmatch(line); m != nil {
			l.Failed++
			byIP[m[3]]++
			continue
		}
		if m := reInvalid.FindStringSubmatch(line); m != nil {
			l.InvalidUsers++
			byIP[m[2]]++
		}
	}
	if len(l.Accepted) > 20 {
		l.Accepted = l.Accepted[len(l.Accepted)-20:]
	}
	for ip, n := range byIP {
		if net.ParseIP(ip) != nil {
			l.TopFailing = append(l.TopFailing, Source{IP: ip, Count: n})
		}
	}
	sort.Slice(l.TopFailing, func(i, j int) bool {
		if l.TopFailing[i].Count != l.TopFailing[j].Count {
			return l.TopFailing[i].Count > l.TopFailing[j].Count
		}
		return l.TopFailing[i].IP < l.TopFailing[j].IP
	})
	if len(l.TopFailing) > 10 {
		l.TopFailing = l.TopFailing[:10]
	}
	return l
}

func (s *Scanner) logins(ctx context.Context) Logins {
	text, code, err := s.run(ctx, 30*time.Second, "journalctl",
		"--since=24 hours ago", "--no-pager", "-o", "short-iso", "-q", "_COMM=sshd")
	if err != nil || code != 0 {
		l := ParseAuthLog("")
		l.Error = "could not read the SSH log: " + clip(text, 200)
		return l
	}
	return ParseAuthLog(text)
}

var reInst = regexp.MustCompile(`^Inst (\S+) .*\((\S+) (\S+)`)

// ParseUpgrade reads `apt-get -s upgrade` output.
func ParseUpgrade(text string) Updates {
	u := Updates{SecurityList: []string{}}
	for _, line := range strings.Split(text, "\n") {
		m := reInst.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		u.Pending++
		if strings.Contains(m[3], "-security") {
			u.Security++
			if len(u.SecurityList) < 50 {
				u.SecurityList = append(u.SecurityList, m[1])
			}
		}
	}
	return u
}

func (s *Scanner) updates(ctx context.Context) Updates {
	text, code, err := s.run(ctx, 2*time.Minute, "apt-get", "-s", "-o", "Debug::NoLocking=true", "upgrade")
	var u Updates
	if err != nil || code != 0 {
		u = ParseUpgrade("")
		u.Error = "could not list package updates (apt-get): " + clip(text, 200)
	} else {
		u = ParseUpgrade(text)
	}
	if s.Exists != nil {
		u.RebootRequired = s.Exists("/var/run/reboot-required")
	}
	return u
}

// ParseUFW reads `ufw status verbose`.
func ParseUFW(text string) Firewall {
	f := Firewall{Available: true, Rules: []string{}}
	inRules := false
	for _, line := range strings.Split(text, "\n") {
		t := strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(t, "Status:"):
			f.Active = strings.TrimSpace(strings.TrimPrefix(t, "Status:")) == "active"
		case strings.HasPrefix(t, "Default:"):
			// Default: deny (incoming), allow (outgoing), disabled (routed)
			for _, part := range strings.Split(strings.TrimPrefix(t, "Default:"), ",") {
				p := strings.TrimSpace(part)
				if strings.HasSuffix(p, "(incoming)") {
					f.DefaultIncoming = strings.TrimSpace(strings.TrimSuffix(p, "(incoming)"))
				}
			}
		case strings.HasPrefix(t, "--"):
			inRules = true
		case inRules && t != "":
			if len(f.Rules) < 200 {
				f.Rules = append(f.Rules, clip(t, 200))
			}
		}
	}
	return f
}

func (s *Scanner) firewall(ctx context.Context) Firewall {
	text, code, err := s.run(ctx, 15*time.Second, "ufw", "status", "verbose")
	if err != nil && code < 0 {
		return Firewall{Available: false, Rules: []string{}, Error: "ufw is not installed"}
	}
	if code != 0 {
		return Firewall{Available: true, Rules: []string{}, Error: "could not read ufw: " + clip(text, 200)}
	}
	return ParseUFW(text)
}

// Rule is one firewall rule the panel manages.
type Rule struct {
	Port   int    `json:"port"`
	Proto  string `json:"proto"`
	From   string `json:"from"`
	Action string `json:"action"`
}

// Tag marks the rules RootAdmin owns, so it never touches anyone else's.
const Tag = "rootadmin"

// MaxRules caps how many rules one apply may set.
const MaxRules = 100

func (r Rule) validate(sshPorts []int) error {
	if r.Port < 1 || r.Port > 65535 {
		return fmt.Errorf("port %d is out of range", r.Port)
	}
	if r.Proto != "tcp" && r.Proto != "udp" {
		return fmt.Errorf("proto must be tcp or udp, not %q", r.Proto)
	}
	if r.Action != "allow" && r.Action != "deny" {
		return fmt.Errorf("action must be allow or deny, not %q", r.Action)
	}
	if r.From != "any" {
		if _, _, err := net.ParseCIDR(r.From); err != nil && net.ParseIP(r.From) == nil {
			return fmt.Errorf("from must be any, an IP or a CIDR, not %q", r.From)
		}
	}
	if r.Action == "deny" && r.From == "any" && r.Proto == "tcp" {
		for _, p := range sshPorts {
			if p == r.Port {
				return fmt.Errorf("refusing to deny SSH (port %d) from everywhere: that would lock you out", p)
			}
		}
	}
	return nil
}

func (r Rule) args(tag string) []string {
	return []string{r.Action, "proto", r.Proto, "from", r.From, "to", "any", "port", strconv.Itoa(r.Port), "comment", tag}
}

// SSHTag marks the SSH rules. They are added first and never removed, so
// SSH is never closed, not even for a moment while rules are replaced.
const SSHTag = "rootadmin-ssh"

var reNumbered = regexp.MustCompile(`^\[\s*(\d+)\]`)

// TaggedRuleNumbers lists, highest first, the rules in `ufw status numbered` that we own.
func TaggedRuleNumbers(text string) []int {
	var nums []int
	for _, line := range strings.Split(text, "\n") {
		t := strings.TrimSpace(line)
		m := reNumbered.FindStringSubmatch(t)
		if m == nil || !strings.HasSuffix(t, "# "+Tag) {
			continue
		}
		if n, err := strconv.Atoi(m[1]); err == nil {
			nums = append(nums, n)
		}
	}
	sort.Sort(sort.Reverse(sort.IntSlice(nums)))
	return nums
}

// Apply replaces RootAdmin's rules with `rules` and turns the firewall on
// with incoming traffic denied by default. SSH always stays open.
func (s *Scanner) Apply(ctx context.Context, rules []Rule) (map[string]any, error) {
	if len(rules) > MaxRules {
		return nil, fmt.Errorf("at most %d rules", MaxRules)
	}
	sshText, code, err := s.run(ctx, 15*time.Second, "sshd", "-T")
	ports := []int{}
	if err == nil && code == 0 {
		ports = SSHPorts(sshText)
	}
	if len(ports) == 0 {
		ports = []int{22}
	}
	for _, r := range rules {
		if err := r.validate(ports); err != nil {
			return nil, err
		}
	}
	step := func(args ...string) error {
		out, code, err := s.run(ctx, 30*time.Second, "ufw", args...)
		if err != nil && code < 0 {
			return errors.New("ufw is not installed on this server")
		}
		if code != 0 {
			return fmt.Errorf("ufw %s failed: %s", args[0], clip(out, 300))
		}
		return nil
	}
	// SSH first, so the firewall is never on without it. ufw skips rules it already has.
	for _, p := range ports {
		if err := step(Rule{Port: p, Proto: "tcp", From: "any", Action: "allow"}.args(SSHTag)...); err != nil {
			return nil, err
		}
	}
	numbered, code, err := s.run(ctx, 15*time.Second, "ufw", "status", "numbered")
	if err != nil || code != 0 {
		return nil, fmt.Errorf("could not list ufw rules: %s", clip(numbered, 300))
	}
	removed := 0
	for _, n := range TaggedRuleNumbers(numbered) {
		if err := step("--force", "delete", strconv.Itoa(n)); err != nil {
			return nil, err
		}
		removed++
	}
	// Denies before allows: ufw stops at the first match.
	ordered := append([]Rule{}, rules...)
	sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].Action == "deny" && ordered[j].Action != "deny" })
	for _, r := range ordered {
		if err := step(r.args(Tag)...); err != nil {
			return nil, err
		}
	}
	if err := step("default", "deny", "incoming"); err != nil {
		return nil, err
	}
	if err := step("default", "allow", "outgoing"); err != nil {
		return nil, err
	}
	if err := step("--force", "enable"); err != nil {
		return nil, err
	}
	return map[string]any{"applied": len(rules), "removed": removed, "sshPorts": ports, "active": true}, nil
}
