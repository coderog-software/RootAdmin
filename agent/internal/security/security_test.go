package security

import (
	"context"
	"strings"
	"testing"
	"time"
)

const sshdT = `port 22
port 2222
permitrootlogin without-password
passwordauthentication yes
pubkeyauthentication yes
maxauthtries 6
`

const authLog = `2026-12-13T01:00:00+0000 web sshd[1]: Failed password for root from 203.0.113.5 port 5000 ssh2
2026-12-13T01:00:01+0000 web sshd[1]: Failed password for invalid user admin from 203.0.113.5 port 5001 ssh2
2026-12-13T01:00:02+0000 web sshd[1]: Invalid user oracle from 198.51.100.7 port 5002
2026-12-13T01:00:03+0000 web sshd[1]: Accepted publickey for deploy from 192.0.2.10 port 5003 ssh2: ED25519 SHA256:x
`

const aptOut = `NOTE: This is only a simulation!
Inst openssl [3.0.13-0ubuntu3.1] (3.0.13-0ubuntu3.4 Ubuntu:24.04/noble-security [amd64])
Inst curl [8.5.0-2ubuntu10.1] (8.5.0-2ubuntu10.6 Ubuntu:24.04/noble-updates [amd64])
Conf openssl (3.0.13-0ubuntu3.4 Ubuntu:24.04/noble-security [amd64])
`

const ufwVerbose = `Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), disabled (routed)
New profiles: skip

To                         Action      From
--                         ------      ----
22/tcp                     ALLOW IN    Anywhere                   # rootadmin-ssh
80/tcp                     ALLOW IN    Anywhere                   # rootadmin
`

const ufwNumbered = `Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22/tcp                     ALLOW IN    Anywhere                   # rootadmin-ssh
[ 2] 80/tcp                     ALLOW IN    Anywhere                   # rootadmin
[ 3] 5432/tcp                   ALLOW IN    10.0.0.0/8
[ 4] 443/tcp                    ALLOW IN    Anywhere                   # rootadmin
`

type call struct {
	name string
	args string
}

func fake(missing map[string]bool) (*Scanner, *[]call) {
	calls := &[]call{}
	return &Scanner{
		Exists: func(string) bool { return true },
		Exec: func(_ context.Context, name string, args ...string) (string, int, error) {
			*calls = append(*calls, call{name, strings.Join(args, " ")})
			if missing[name] {
				return "", -1, context.DeadlineExceeded
			}
			switch {
			case name == "sshd":
				return sshdT, 0, nil
			case name == "journalctl":
				return authLog, 0, nil
			case name == "apt-get":
				return aptOut, 0, nil
			case name == "ufw" && args[0] == "status" && len(args) > 1 && args[1] == "verbose":
				return ufwVerbose, 0, nil
			case name == "ufw" && args[0] == "status":
				return ufwNumbered, 0, nil
			}
			return "ok", 0, nil
		},
	}, calls
}

func TestScan(t *testing.T) {
	s, calls := fake(nil)
	r := s.Scan(context.Background(), time.Unix(0, 0))
	if r.SSH.Settings["passwordauthentication"] != "yes" || len(r.SSH.Ports) != 2 {
		t.Errorf("ssh = %+v", r.SSH)
	}
	if r.Logins.Failed != 2 || r.Logins.InvalidUsers != 1 || len(r.Logins.Accepted) != 1 {
		t.Errorf("logins = %+v", r.Logins)
	}
	if r.Logins.TopFailing[0].IP != "203.0.113.5" || r.Logins.TopFailing[0].Count != 2 {
		t.Errorf("top = %+v", r.Logins.TopFailing)
	}
	if r.Logins.Accepted[0].User != "deploy" || r.Logins.Accepted[0].Method != "publickey" {
		t.Errorf("accepted = %+v", r.Logins.Accepted)
	}
	if r.Updates.Pending != 2 || r.Updates.Security != 1 || r.Updates.SecurityList[0] != "openssl" || !r.Updates.RebootRequired {
		t.Errorf("updates = %+v", r.Updates)
	}
	if !r.Firewall.Active || r.Firewall.DefaultIncoming != "deny" || len(r.Firewall.Rules) != 2 {
		t.Errorf("firewall = %+v", r.Firewall)
	}
	for _, c := range *calls {
		if c.name == "apt-get" && !strings.Contains(c.args, "-s") {
			t.Errorf("apt-get must only simulate: %v", c)
		}
	}
}

func TestScanWithoutUFW(t *testing.T) {
	s, _ := fake(map[string]bool{"ufw": true})
	r := s.Scan(context.Background(), time.Now())
	if r.Firewall.Available || r.Firewall.Error == "" {
		t.Errorf("firewall = %+v", r.Firewall)
	}
	if r.SSH.Error != "" {
		t.Errorf("other sections must still work: %+v", r.SSH)
	}
}

func TestTaggedRuleNumbers(t *testing.T) {
	got := TaggedRuleNumbers(ufwNumbered)
	if len(got) != 2 || got[0] != 4 || got[1] != 2 {
		t.Errorf("got %v, want [4 2] (never the ssh rule or someone else's)", got)
	}
}

func TestApply(t *testing.T) {
	s, calls := fake(nil)
	out, err := s.Apply(context.Background(), []Rule{
		{Port: 443, Proto: "tcp", From: "any", Action: "allow"},
		{Port: 443, Proto: "tcp", From: "203.0.113.0/24", Action: "deny"},
	})
	if err != nil {
		t.Fatal(err)
	}
	var ufw []string
	for _, c := range *calls {
		if c.name == "ufw" {
			ufw = append(ufw, c.args)
		}
	}
	want := []string{
		"allow proto tcp from any to any port 22 comment rootadmin-ssh",
		"allow proto tcp from any to any port 2222 comment rootadmin-ssh",
		"status numbered",
		"--force delete 4",
		"--force delete 2",
		"deny proto tcp from 203.0.113.0/24 to any port 443 comment rootadmin",
		"allow proto tcp from any to any port 443 comment rootadmin",
		"default deny incoming",
		"default allow outgoing",
		"--force enable",
	}
	if strings.Join(ufw, "\n") != strings.Join(want, "\n") {
		t.Errorf("ufw calls:\n%s\nwant:\n%s", strings.Join(ufw, "\n"), strings.Join(want, "\n"))
	}
	if out["removed"] != 2 {
		t.Errorf("out = %v", out)
	}
}

func TestApplyRefusesBadRules(t *testing.T) {
	cases := []Rule{
		{Port: 22, Proto: "tcp", From: "any", Action: "deny"},
		{Port: 2222, Proto: "tcp", From: "any", Action: "deny"},
		{Port: 0, Proto: "tcp", From: "any", Action: "allow"},
		{Port: 80, Proto: "icmp", From: "any", Action: "allow"},
		{Port: 80, Proto: "tcp", From: "any; rm -rf /", Action: "allow"},
		{Port: 80, Proto: "tcp", From: "any", Action: "reject"},
	}
	for _, r := range cases {
		s, calls := fake(nil)
		if _, err := s.Apply(context.Background(), []Rule{r}); err == nil {
			t.Errorf("rule %+v should be refused", r)
		}
		for _, c := range *calls {
			if c.name == "ufw" {
				t.Errorf("no ufw call expected for a refused rule, got %v", c)
			}
		}
	}
}
