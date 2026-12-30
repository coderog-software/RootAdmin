package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/mail"
)

func TestMailJobs(t *testing.T) {
	cfg := &config.Config{ControlPlaneURL: "https://panel.example.com", DataDir: t.TempDir(),
		Edge: &config.Edge{CaddyAdminURL: "http://127.0.0.1:2019"}}
	r := NewRunner(cfg)
	run := func(kind, args string) error {
		_, err := r.Run(context.Background(), Job{ID: "1", Kind: kind, Args: json.RawMessage(args)})
		return err
	}
	for _, kind := range []string{"mail.install", "mail.apply", "mail.remove", "mail.stop", "mail.status"} {
		if err := run(kind, `{}`); !errors.Is(err, errMailOff) {
			t.Errorf("%s without permission: %v", kind, err)
		}
	}
	cfg.Mail = &config.Mail{Manage: true}
	if err := run("mail.apply", `{"name":"acme.example","enabled":true,"mailboxes":[],"extra":1}`); err == nil || errors.Is(err, mail.ErrNotInstalled) {
		t.Errorf("unknown argument: %v", err)
	}
	if err := run("mail.apply", `{"name":"acme.example","enabled":true,"mailboxes":[]}`); !errors.Is(err, mail.ErrNotInstalled) {
		t.Errorf("apply before install: %v", err)
	}
	if err := run("mail.status", `{}`); err != nil {
		t.Errorf("status before install: %v", err)
	}
}
