// Package config loads and validates the agent configuration.
package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
)

// Config is the agent's on-disk configuration (default /etc/rootadmin/agent.json).
type Config struct {
	// ControlPlaneURL is where the agent dials out to. The agent never
	// listens on a network port; all traffic is outbound.
	ControlPlaneURL string `json:"control_plane_url"`
	// DataDir holds the agent identity (keys, certificates). Mode 0700.
	DataDir string `json:"data_dir"`
}

// Load reads and validates a config file. It refuses files that other
// users can write to, because the agent runs with elevated privileges.
func Load(path string) (*Config, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.Mode().Perm()&0o022 != 0 {
		return nil, fmt.Errorf("config %s is writable by group or others; run: chmod 600 %s", path, path)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var c Config
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}
	if c.DataDir == "" {
		c.DataDir = "/var/lib/rootadmin"
	}
	return &c, c.Validate()
}

// Validate checks the config. HTTPS is required except for local development.
func (c *Config) Validate() error {
	if c.ControlPlaneURL == "" {
		return errors.New("control_plane_url is required")
	}
	u, err := url.Parse(c.ControlPlaneURL)
	if err != nil || u.Host == "" {
		return fmt.Errorf("control_plane_url %q is not a valid URL", c.ControlPlaneURL)
	}
	local := u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1"
	if u.Scheme != "https" && !(u.Scheme == "http" && local) {
		return fmt.Errorf("control_plane_url must use https (got %q)", u.Scheme)
	}
	if u.User != nil {
		return errors.New("control_plane_url must not contain credentials")
	}
	return nil
}
