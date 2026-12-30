// Package agent is the agent's main loop: heartbeats on a timer and a
// long-poll for jobs, both over outbound connections only.
package agent

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sync"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/client"
	"github.com/coderog-software/rootadmin/agent/internal/jobs"
	"github.com/coderog-software/rootadmin/agent/internal/sysinfo"
)

// Agent ties the client, the job runner and system info together.
type Agent struct {
	Client  *client.Client
	Runner  *jobs.Runner
	Log     *slog.Logger
	Version string
	// Backoff after a failed request; doubled up to MaxBackoff.
	MinBackoff, MaxBackoff time.Duration
	// MaxJobs bounds jobs running at once (a build should not block a ping).
	MaxJobs int
	// Stats samples managed containers for each heartbeat; nil sends none.
	Stats func(ctx context.Context) []sysinfo.ContainerStat
	// AfterHeartbeat sees each good heartbeat answer (switch to or renew
	// mutual TLS). Nil does nothing.
	AfterHeartbeat func(ctx context.Context, res client.HeartbeatResult)
	// AccessLog and Wake are reported as facts (scale to zero, M16).
	AccessLog, Wake bool
	// Docker and DockerInstall are reported as facts (M19).
	Docker, DockerInstall bool
	// Native is reported as a fact (M19).
	Native bool
	// Mail returns the mail server's version and the one that could be
	// installed (M21). Nil: mail is not allowed here.
	Mail func() (installed, latest string)
	// AgentUpdate and PanelHost are reported as facts (updates).
	AgentUpdate, PanelHost bool
}

// Run blocks until ctx is cancelled or the credential is revoked.
func (a *Agent) Run(ctx context.Context) error {
	if a.MinBackoff == 0 {
		a.MinBackoff = 2 * time.Second
	}
	if a.MaxBackoff == 0 {
		a.MaxBackoff = 60 * time.Second
	}
	if a.MaxJobs == 0 {
		a.MaxJobs = 4
	}
	if a.Runner.CPanel != nil && a.Runner.CPanel.Download == nil {
		a.Runner.CPanel.Download = a.Client.Download
	}
	if a.Runner.Logs == nil {
		a.Runner.Logs = func(id string) io.WriteCloser {
			return newLiveLog(id, a.Client.AppendLog, time.Second)
		}
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	errs := make(chan error, 2)
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); errs <- a.heartbeats(ctx) }()
	go func() { defer wg.Done(); errs <- a.work(ctx) }()

	err := <-errs
	cancel()
	wg.Wait()
	if errors.Is(err, context.Canceled) {
		return nil
	}
	return err
}

func (a *Agent) heartbeats(ctx context.Context) error {
	facts := sysinfo.CollectFacts(a.Version)
	facts.AccessLog, facts.Wake = a.AccessLog, a.Wake
	facts.Docker, facts.DockerInstall = a.Docker, a.DockerInstall
	facts.Native = a.Native
	facts.AgentUpdate, facts.PanelHost = a.AgentUpdate, a.PanelHost
	interval := 30 * time.Second
	backoff := a.MinBackoff
	var cpu sysinfo.CPU
	cpu.Percent() // first reading is the baseline
	for {
		if a.Mail != nil { // changes when mail is set up, without a restart
			facts.Mail, facts.MailLatest = a.Mail()
		}
		m := sysinfo.CollectMetrics()
		if p, ok := cpu.Percent(); ok {
			m.CPUPercent = &p
		}
		if a.Stats != nil {
			sctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			m.Containers = a.Stats(sctx)
			cancel()
		}
		res, err := a.Client.Heartbeat(ctx, facts, m)
		next := res.HeartbeatSeconds
		wait := interval
		switch {
		case errors.Is(err, client.ErrUnauthorized):
			return err
		case errors.Is(err, client.ErrForbidden) && a.AfterHeartbeat != nil:
			a.Log.Warn("heartbeat refused", "err", err)
			a.AfterHeartbeat(ctx, client.HeartbeatResult{Forbidden: true})
			wait, backoff = backoff, min(backoff*2, a.MaxBackoff)
		case err != nil && ctx.Err() == nil:
			a.Log.Warn("heartbeat failed", "err", err)
			wait, backoff = backoff, min(backoff*2, a.MaxBackoff)
		case err == nil:
			backoff = a.MinBackoff
			if next >= 5 && next <= 3600 {
				interval = time.Duration(next) * time.Second
			}
			if a.AfterHeartbeat != nil {
				a.AfterHeartbeat(ctx, res)
			}
		}
		if err := sleep(ctx, wait); err != nil {
			return err
		}
	}
}

func (a *Agent) work(ctx context.Context) error {
	backoff := a.MinBackoff
	slots := make(chan struct{}, a.MaxJobs)
	var running sync.WaitGroup
	defer running.Wait()
	for {
		list, err := a.Client.PollJobs(ctx)
		if errors.Is(err, client.ErrUnauthorized) {
			return err
		}
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			a.Log.Warn("job poll failed", "err", err)
			if err := sleep(ctx, backoff); err != nil {
				return err
			}
			backoff = min(backoff*2, a.MaxBackoff)
			continue
		}
		backoff = a.MinBackoff
		for _, j := range list {
			select {
			case slots <- struct{}{}:
			case <-ctx.Done():
				return ctx.Err()
			}
			running.Add(1)
			go func() {
				defer running.Done()
				defer func() { <-slots }()
				a.runJob(ctx, j)
			}()
		}
	}
}

func (a *Agent) runJob(ctx context.Context, j jobs.Job) {
	a.Log.Info("job started", "id", j.ID, "kind", j.Kind)
	out, jobErr := a.Runner.Run(ctx, j)
	if jobErr != nil {
		a.Log.Warn("job failed", "id", j.ID, "kind", j.Kind, "err", jobErr)
	}
	if err := a.Client.Report(ctx, j.ID, out, jobErr); err != nil {
		a.Log.Warn("job report failed", "id", j.ID, "err", err)
	}
}

func sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
