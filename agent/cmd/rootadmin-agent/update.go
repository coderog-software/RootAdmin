package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/client"
	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/update"
)

// bootUpdate prepares updates of this binary. The Updater is nil for a
// development build. trial means the binary was just installed by an update
// and has to reach the panel to stay.
func bootUpdate(log *slog.Logger, cfgPath string) (up *update.Updater, trial bool, err error) {
	if !update.Valid(version) {
		return nil, false, nil
	}
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil {
		log.Warn("updates are off: cannot find this binary", "err", err)
		return nil, false, nil
	}
	up = &update.Updater{Exe: exe, Version: version, Check: func(ctx context.Context, path string) (string, error) {
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, path, "check", "--config", cfgPath).CombinedOutput()
		if err != nil {
			return "", fmt.Errorf("%w: %.300s", err, out)
		}
		return string(out), nil
	}}
	trial, rolledBack, err := up.Boot()
	if rolledBack && err == nil {
		return nil, false, errors.New("this version kept failing before it reached the panel; went back to the previous agent")
	}
	if err != nil {
		log.Warn("could not track the last update", "err", err)
	}
	return up, trial, nil
}

// onTrial keeps the new binary after its first good heartbeat, and goes back
// to the previous one when none arrives in time.
func onTrial(log *slog.Logger, up *update.Updater, stop, confirmed func(), next func(context.Context, client.HeartbeatResult)) func(context.Context, client.HeartbeatResult) {
	var once sync.Once
	timer := time.AfterFunc(update.ConfirmWithin, func() {
		once.Do(func() {
			log.Error("the new version did not reach the panel; going back to the previous agent")
			if err := up.Rollback(); err != nil {
				log.Error(err.Error())
				return
			}
			stop()
		})
	})
	return func(ctx context.Context, res client.HeartbeatResult) {
		if !res.Forbidden {
			once.Do(func() {
				timer.Stop()
				up.Confirm()
				log.Info("update finished", "version", version)
				go confirmed()
			})
		}
		if next != nil {
			next(ctx, res)
		}
	}
}

// restartsAlways: systemd starts this service again after it exits.
func restartsAlways(ctx context.Context) bool {
	raw, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return false
	}
	unit := update.Unit(string(raw))
	if unit == "" {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "systemctl", "show", "-p", "Restart", "--value", "--", unit).Output()
	return err == nil && strings.TrimSpace(string(out)) == "always"
}

// check reads the configuration and credentials without starting, so an
// update can try a new binary before it replaces the running one.
func check(args []string) error {
	fs := flag.NewFlagSet("check", flag.ExitOnError)
	cfgPath := fs.String("config", defaultConfig, "path to the agent config file")
	_ = fs.Parse(args)
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		return fmt.Errorf("invalid configuration: %w", err)
	}
	if _, err := cfg.LoadCredentials(); err != nil {
		return err
	}
	fmt.Println("rootadmin-agent", version)
	return nil
}
