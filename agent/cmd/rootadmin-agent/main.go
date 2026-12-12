// Command rootadmin-agent runs on each managed server. It only makes
// outbound connections to the control plane and never opens a port.
//
// M0 ships the skeleton: config loading, logging and clean shutdown.
// Enrollment (mTLS), heartbeats and typed operations arrive in module M4.
package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/config"
)

// version is set at build time: -ldflags "-X main.version=v0.1.0"
var version = "dev"

func main() {
	cfgPath := flag.String("config", "/etc/rootadmin/agent.json", "path to the agent config file")
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Println("rootadmin-agent", version)
		return
	}

	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		log.Error("invalid configuration", "err", err)
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	log.Info("agent started", "version", version, "control_plane", cfg.ControlPlaneURL)
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			log.Info("agent stopped")
			return
		case <-tick.C:
			// M4: send an authenticated heartbeat over the outbound channel.
			log.Debug("heartbeat placeholder")
		}
	}
}
