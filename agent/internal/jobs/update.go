package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/update"
)

var errUpdatesOff = errors.New("updates from the panel are not available on this agent (see updates in agent.json, and run it as a systemd service with Restart=always)")

var errNotPanelHost = errors.New("the panel is not installed on this server")

type versionArgs struct {
	Version string `json:"version"`
}

// updateAgent installs another release of this agent and restarts it.
func (r *Runner) updateAgent(ctx context.Context, j Job) (any, error) {
	if r.Updater == nil {
		return nil, errUpdatesOff
	}
	var a versionArgs
	if err := strictJSON(j.Args, &a); err != nil {
		return nil, err
	}
	log := r.openLog(j.ID)
	defer log.Close()
	ctx, cancel := context.WithTimeout(ctx, 9*time.Minute)
	defer cancel()
	if err := r.Updater.Install(ctx, a.Version, log); err != nil {
		return nil, err
	}
	if r.Restart != nil {
		r.Restart()
	}
	return map[string]any{"from": r.Updater.Version, "to": a.Version, "restarting": r.Restart != nil}, nil
}

// updatePanel starts rootadmin-update in its own transient unit: it stops
// both the panel and this agent, so it cannot be their child. The panel
// reads the outcome from /etc/rootadmin/update-status.
func (r *Runner) updatePanel(ctx context.Context, raw json.RawMessage) (any, error) {
	if !r.PanelHost {
		return nil, errNotPanelHost
	}
	var a versionArgs
	if err := strictJSON(raw, &a); err != nil {
		return nil, err
	}
	if !update.Valid(a.Version) || !update.Newer(a.Version, r.Version) {
		return nil, fmt.Errorf("%q is not newer than %s; go back on the server itself with rootadmin-update --version", clip(a.Version, 40), r.Version)
	}
	args := []string{"--unit=rootadmin-update", "--collect", "--no-block", "--quiet",
		"--description=RootAdmin update"}
	if base := r.Config.UpdateBase(); base != "" {
		args = append(args, "--setenv=ROOTADMIN_DOWNLOAD_BASE="+base)
	}
	if keys := r.Config.UpdateKeys(); len(keys) > 0 {
		args = append(args, "--setenv=ROOTADMIN_RELEASE_KEYS="+strings.Join(keys, " "))
	}
	args = append(args, "--", update.Script, "--version", strings.TrimPrefix(a.Version, "v"))
	return r.updateScript(ctx, "systemd-run", args, map[string]any{"started": true})
}

// setChannel changes which releases the panel's server follows.
func (r *Runner) setChannel(ctx context.Context, raw json.RawMessage) (any, error) {
	if !r.PanelHost {
		return nil, errNotPanelHost
	}
	var a struct {
		Channel string `json:"channel"`
	}
	if err := strictJSON(raw, &a); err != nil {
		return nil, err
	}
	if a.Channel != "stable" && a.Channel != "beta" {
		return nil, errors.New("the channel must be stable or beta")
	}
	return r.updateScript(ctx, update.Script, []string{"--set-channel", a.Channel}, map[string]any{"channel": a.Channel})
}

func (r *Runner) updateScript(ctx context.Context, name string, args []string, ok map[string]any) (any, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	out, code, err := r.Exec(ctx, name, args...)
	if code > 0 {
		return nil, fmt.Errorf("%s: %s", name, clip(strings.TrimSpace(out), 500))
	}
	if err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return ok, nil
}
