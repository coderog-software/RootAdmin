// Command rootadmin-agent runs on each managed server. It only makes
// outbound connections to the RootAdmin panel and never opens a port.
//
//	rootadmin-agent enroll --url https://panel.example.com --code rae_...
//	rootadmin-agent run
//	rootadmin-agent decrypt-backup --key-file key.txt < backup.rab > dump.gz
//	rootadmin-agent check
//	rootadmin-agent version
package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/agent"
	"github.com/coderog-software/rootadmin/agent/internal/backup"
	"github.com/coderog-software/rootadmin/agent/internal/client"
	"github.com/coderog-software/rootadmin/agent/internal/config"
	"github.com/coderog-software/rootadmin/agent/internal/edge"
	"github.com/coderog-software/rootadmin/agent/internal/jobs"
	"github.com/coderog-software/rootadmin/agent/internal/mail"
	"github.com/coderog-software/rootadmin/agent/internal/mtls"
	"github.com/coderog-software/rootadmin/agent/internal/portguard"
	"github.com/coderog-software/rootadmin/agent/internal/sysinfo"
	"github.com/coderog-software/rootadmin/agent/internal/traffic"
	"github.com/coderog-software/rootadmin/agent/internal/update"
	"github.com/coderog-software/rootadmin/agent/internal/wake"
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
	case "decrypt-backup":
		err = decryptBackup(args)
	case "check":
		err = check(args)
	case "port-guard": // units of native projects run it, see internal/portguard
		err = portGuard(args)
	case "version", "--version", "-version":
		fmt.Println("rootadmin-agent", version)
	default:
		err = fmt.Errorf("unknown command %q (use run, enroll, check, decrypt-backup or version)", cmd)
	}
	if err != nil {
		log.Error(err.Error())
		os.Exit(1)
	}
}

func portGuard(args []string) error {
	if len(args) != 1 {
		return errors.New("use: port-guard <the project's own port, or 0>")
	}
	port, err := strconv.Atoi(args[0])
	if err != nil {
		return fmt.Errorf("invalid port %q", args[0])
	}
	return portguard.Attach(port)
}

func run(log *slog.Logger, args []string) error {
	fs := flag.NewFlagSet("run", flag.ExitOnError)
	cfgPath := fs.String("config", defaultConfig, "path to the agent config file")
	_ = fs.Parse(args)

	// Before anything that can fail: a new binary that keeps failing goes back.
	up, trial, err := bootUpdate(log, *cfgPath)
	if err != nil {
		return err
	}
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
	runner.ConfigPath = *cfgPath
	runner.Version = version
	// After docker.install: let the job result reach the panel, then exit;
	// systemd (Restart=always) starts the agent again with the new config.
	runner.Restart = func() { time.AfterFunc(3*time.Second, stop) }
	c := client.New(cfg.ControlPlaneURL, creds.Token, version).WithFallbacks(cfg.FallbackURLs)
	tlsm := &mtls.Manager{Config: cfg, Creds: creds, Client: c, Log: log}
	if err := tlsm.Start(); err != nil {
		return err
	}
	log.Info("connection", "mutual_tls", c.MutualTLS(), "url", c.BaseURL())
	a := &agent.Agent{
		Client:         c,
		Runner:         runner,
		Log:            log,
		Version:        version,
		AfterHeartbeat: tlsm.AfterHeartbeat,
	}
	if up != nil && cfg.UpdatesEnabled() {
		if update.PanelHost("/") {
			// Only for its own panel, not when another one manages this server.
			runner.PanelHost = cfg.PanelIsLocal()
		} else if restartsAlways(ctx) {
			up.Base = cfg.UpdateBase()
			up.Keys = cfg.UpdateKeys()
			runner.Updater = up
		}
	}
	a.PanelHost, a.AgentUpdate = runner.PanelHost, runner.Updater != nil
	if trial {
		a.AfterHeartbeat = onTrial(log, up, stop, func() { lockCaddy(ctx, cfg, log) }, a.AfterHeartbeat)
	}
	if cfg.BuildsEnabled() {
		a.Stats = runner.Containers.Stats
	}
	_, dockerErr := exec.LookPath("docker")
	a.Docker = cfg.BuildsEnabled() && dockerErr == nil
	a.DockerInstall = cfg.DockerManaged() && !a.Docker
	a.Native = cfg.NativeEnabled()
	if cfg.MailManaged() {
		a.Mail = func() (string, string) { return runner.Mail.Installed(), mail.Version }
		go runner.Mail.Watch(ctx, 10*time.Minute, func(err error) { log.Warn("mail certificate", "err", err) })
		runner.Mail.Notify = c.MailPaused
		go func() {
			if err := runner.Mail.Guard(ctx, log); err != nil {
				log.Warn("mail watch stopped", "err", err)
			}
		}()
	}
	if a.Native {
		if err := runner.Native.CleanPublished(); err != nil {
			log.Warn("could not check published sites for unsafe links", "err", err)
		}
	}
	if cfg.FleetEnabled() {
		if err := runner.Fleet.Restore(ctx); err != nil {
			log.Error("could not bring the mesh between servers back", "err", err)
		} else if dockerErr == nil {
			go func() {
				started, err := runner.Fleet.StartStranded(ctx)
				if len(started) > 0 {
					log.Info("started containers that waited for the mesh", "containers", started)
				}
				if err != nil {
					log.Error("could not start containers on the mesh address", "err", err)
				}
			}()
		}
	}
	if !trial {
		// While on trial the previous agent may come back, and it does not
		// know the socket: then this waits for the update to be confirmed.
		lockCaddy(ctx, cfg, log)
	}
	if cfg.Edge != nil {
		a.AccessLog = cfg.Edge.AccessLog() != ""
		if addr := cfg.Edge.Wake(); addr != "" {
			runner.Waker = wake.New(c.Wake)
			a.Wake = true
			go func() {
				if err := runner.Waker.Run(ctx, addr, log); err != nil {
					log.Warn("wake page stopped", "err", err)
				}
			}()
		}
	}
	if cfg.Edge != nil && cfg.Edge.AccessLog() != "" {
		col := traffic.New()
		col.OnRequest = runner.Shield.Seen
		if n, err := edge.NewCaddy(cfg.Edge.CaddyAdminURL).ClearBans(ctx); err != nil {
			log.Warn("could not clear old rate-limit blocks", "err", err)
		} else if n > 0 {
			log.Info("cleared rate-limit blocks from an earlier run", "sites", n)
		}
		go runner.Shield.Run(ctx, 15*time.Second, log)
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
	// A fresh key for mutual TLS; the panel pins it if its listener is on.
	certPEM, keyPEM, err := mtls.NewIdentity("rootadmin-agent", time.Now())
	if err != nil {
		return err
	}
	res, err := client.New(cfg.ControlPlaneURL, "", version).Enroll(ctx, *code, sysinfo.CollectFacts(version), string(certPEM))
	if err != nil {
		return err
	}
	if err := cfg.Save(*cfgPath); err != nil {
		return fmt.Errorf("save config: %w", err)
	}
	creds := &config.Credentials{ServerID: res.ServerID, Token: res.Token}
	if res.MTLS != nil {
		if err := mtls.Save(cfg.DataDir, certPEM, keyPEM); err != nil {
			return fmt.Errorf("save client certificate: %w", err)
		}
		creds.MTLSURL, creds.PanelPin = res.MTLS.Addr(), res.MTLS.Pin
	}
	if err := cfg.SaveCredentials(creds); err != nil {
		return fmt.Errorf("save credentials: %w", err)
	}
	log.Info("enrolled", "server", res.Name, "id", res.ServerID, "config", *cfgPath, "mutual_tls", res.MTLS != nil)
	fmt.Printf("Enrolled as %q. Start the agent with: rootadmin-agent run --config %s\n", res.Name, *cfgPath)
	return nil
}

// decryptBackup turns a backup file back into the compressed dump, for
// recovery without the panel. The key is the target's key from the panel.
func decryptBackup(args []string) error {
	fs := flag.NewFlagSet("decrypt-backup", flag.ExitOnError)
	keyFile := fs.String("key-file", "", "file holding the backup target's key (base64)")
	_ = fs.Parse(args)
	raw, err := os.ReadFile(*keyFile)
	if err != nil {
		return fmt.Errorf("--key-file: %w", err)
	}
	key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(key) != 32 {
		return errors.New("the key must be 32 bytes in base64")
	}
	plain, err := backup.Decrypt(bufio.NewReaderSize(os.Stdin, 1<<20), key)
	if err != nil {
		return err
	}
	out := bufio.NewWriterSize(os.Stdout, 1<<20)
	if _, err := io.Copy(out, plain); err != nil {
		return err
	}
	return out.Flush()
}

// lockCaddy takes Caddy's admin API off its TCP port, where every program on
// this server could use it (see edge.Lockdown).
func lockCaddy(ctx context.Context, cfg *config.Config, log *slog.Logger) {
	if cfg.Edge == nil {
		return
	}
	l := &edge.Lockdown{Exec: func(ctx context.Context, name string, args ...string) (string, int, error) {
		cmd := exec.CommandContext(ctx, name, args...)
		out, err := cmd.CombinedOutput()
		return string(out), cmd.ProcessState.ExitCode(), err
	}}
	if !l.Managed() {
		if _, socket := edge.ParseAdmin(cfg.Edge.CaddyAdminURL); socket == "" && cfg.NativeEnabled() {
			log.Warn("Caddy's admin API is on a port that apps on this server can reach; move it to a unix socket (see the agent's README)")
		}
		return
	}
	moved, err := l.Run(ctx)
	if err != nil {
		log.Error("could not move Caddy's admin API to a socket; apps on this server can reach it", "err", err)
	} else if moved {
		log.Info("Caddy's admin API moved to a socket only root can open")
	}
}
