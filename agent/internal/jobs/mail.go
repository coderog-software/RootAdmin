package jobs

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/mail"
)

var errMailOff = errors.New("mail is not allowed on this server; set mail.manage in agent.json (it also needs edge)")

// runMail runs the mail server's jobs (module M21).
func (r *Runner) runMail(ctx context.Context, j Job) (any, error) {
	if !r.Config.MailManaged() {
		return nil, errMailOff
	}
	log := r.openLog(j.ID)
	defer log.Close()
	failed := func(err error) error {
		if err != nil {
			fmt.Fprintf(log, "==> Failed: %v\n", err)
		}
		return err
	}
	switch j.Kind {
	case "mail.install":
		var a struct {
			Hostname string `json:"hostname"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
		defer cancel()
		res, err := r.Mail.Install(ctx, a.Hostname, log)
		return res, failed(err)
	case "mail.apply":
		var d mail.Domain
		if err := strictJSON(j.Args, &d); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		defer cancel()
		res, err := r.Mail.Apply(ctx, d, log)
		return res, failed(err)
	case "mail.remove":
		var a struct {
			Domain    string   `json:"domain"`
			Mailboxes []string `json:"mailboxes"`
		}
		if err := strictJSON(j.Args, &a); err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		defer cancel()
		res, err := r.Mail.Remove(ctx, a.Domain, a.Mailboxes, log)
		return res, failed(err)
	case "mail.stop":
		ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		return r.Mail.Stop(ctx)
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	return r.Mail.Status(ctx)
}
