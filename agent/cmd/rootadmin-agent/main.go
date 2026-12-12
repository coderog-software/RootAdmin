// Command rootadmin-agent runs on each managed server. It only makes
// outbound connections to the RootAdmin panel and never opens a port.
//
//	rootadmin-agent enroll --url https://panel.example.com --code rae_...
//	rootadmin-agent run
//	rootadmin-agent version
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/agent"
	"github.com/coderog-software/rootadmin/agent/internal/client"
	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/jobs"
	"github.com/coderog-software/rootadmin/agent/internal/sysinfo"
	"github.com/coderog-software/rootadmin/agent/internal/traffic"
)

// version is set at build time: -ldflags "-X main.version=v0.1.0"
var version = "dev"

const defaultConfig = "/etc/rootadmin/agent.json"

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	cmd, args := "run", os.Args[1:]
	if len(args) > 0 && args[0] != "" && args[0][0] != '-' {
		cmd, args = args[0], args[1:]
	}
	var err error
	switch cmd {
	case "run":
		err = run(log, args)
	case "enroll":
		err = enroll(log, args)
	case "version", "--version", "-version":
		fmt.Println("rootadmin-agent", version)
	default:
		err = fmt.Errorf("unknown command %q (use run, enroll or version)", cmd)
	}
	if err != nil {
		log.Error(err.Error())
		os.Exit(1)
	}
}

func run(log *slog.Logger, args []string) error {
	fs := flag.NewFlagSet("run", flag.ExitOnError)
	cfgPath := fs.String("config", defaultConfig, "path to the agent config file")
	_ = fs.Parse(args)

	cfg, err := config.Load(*cfgPath)
	if err != nil {
		return fmt.Errorf("invalid configuration: %w", err)
	}
	creds, err := cfg.LoadCredentials()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	log.Info("agent started", "version", version, "panel", cfg.ControlPlaneURL,
		"server", creds.ServerID, "allowed_services", cfg.AllowedServices)
	runner := jobs.NewRunner(cfg)
	a := &agent.Agent{
		Client:  client.New(cfg.ControlPlaneURL, creds.Token, version),
		Runner:  runner,
		Log:     log,
		Version: version,
	}
	if cfg.BuildsEnabled() {
		a.Stats = runner.Containers.Stats
	}
	if cfg.Edge != nil && cfg.Edge.AccessLog() != "" {
		col := traffic.New()
		go func() {
			if err := col.Listen(ctx, cfg.Edge.AccessLog(), log); err != nil {
				log.Warn("access log listener stopped", "err", err)
			}
		}()
		sent := make(chan struct{})
		defer func() { stop(); <-sent }() // flush unsent stats on shutdown
		go func() {
			defer close(sent)
			col.Send(ctx, 20*time.Second, a.Client.PostTraffic, log)
		}()
	}
	err = a.Run(ctx)
	if errors.Is(err, client.ErrUnauthorized) {
		return err
	}
	log.Info("agent stopped")
	return err
}

func enroll(log *slog.Logger, args []string) error {
	fs := flag.NewFlagSet("enroll", flag.ExitOnError)
	cfgPath := fs.String("config", defaultConfig, "path to the agent config file (created if missing)")
	url := fs.String("url", "", "RootAdmin panel URL, e.g. https://panel.example.com")
	code := fs.String("code", "", "one-time enrollment code from the panel")
	_ = fs.Parse(args)
	if *code == "" {
		return errors.New("--code is required")
	}

	cfg, err := config.Load(*cfgPath)
	switch {
	case errors.Is(err, os.ErrNotExist):
		cfg = &config.Config{DataDir: "/var/lib/rootadmin"}
	case err != nil:
		return err
	}
	if *url != "" {
		cfg.ControlPlaneURL = *url
	}
	if err := cfg.Validate(); err != nil {
		return err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	res, err := client.New(cfg.ControlPlaneURL, "", version).Enroll(ctx, *code, sysinfo.CollectFacts(version))
	if err != nil {
		return err
	}
	if err := cfg.Save(*cfgPath); err != nil {
		return fmt.Errorf("save config: %w", err)
	}
	if err := cfg.SaveCredentials(&config.Credentials{ServerID: res.ServerID, Token: res.Token}); err != nil {
		return fmt.Errorf("save credentials: %w", err)
	}
	log.Info("enrolled", "server", res.Name, "id", res.ServerID, "config", *cfgPath)
	fmt.Printf("Enrolled as %q. Start the agent with: rootadmin-agent run --config %s\n", res.Name, *cfgPath)
	return nil
}
