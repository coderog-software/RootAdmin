package mail

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// The webmail is Bulwark's static build (AGPL-3.0, unmodified): files that
// Caddy serves on the mail server's name. It adds no program to the server;
// the browser talks to the engine, through Caddy.
const (
	WebmailVersion = "1.26.1"
	webmailBase    = "https://github.com/bulwarkmail/webmail/releases/download"
	webmailSum     = "3442566ebd892517242a8ce0eb6308d4ea32f320abed12f72b8b8be618d65e07"

	maxWebFiles = 20_000
	maxWebBytes = 600 << 20
)

func (m *Manager) webRoot() string { return filepath.Join(m.WebDir, WebmailVersion) }

// Webmail returns the folder Caddy serves on this hostname and the key it
// shows the engine, or "" when webmail is off.
func (m *Manager) Webmail(hostname string) (root, key string) {
	s, err := m.load()
	if err != nil || !s.Options.Webmail || s.Hostname != hostname {
		return "", ""
	}
	if _, err := os.Stat(filepath.Join(m.webRoot(), "config.json")); err != nil {
		return "", ""
	}
	return m.webRoot(), s.EdgeKey
}

// webmail puts the web client in place, or takes it away.
func (m *Manager) webmail(ctx context.Context, s *state, log io.Writer) error {
	keep := ""
	if s.Options.Webmail {
		keep = WebmailVersion
		if err := m.fetchWebmail(ctx, log); err != nil {
			return err
		}
		conf, err := json.MarshalIndent(object{
			"appName":       "Webmail",
			"jmapServerUrl": "https://" + s.Hostname,
			// The page may only ever talk to this server.
			"allowCustomJmapEndpoint": false,
			"noThirdPartyTraffic":     true,
			"rememberMeEnabled":       true,
			"loginShowRememberMe":     true,
			"loginShowTotp":           true,
			"demoMode":                false,
		}, "", "  ")
		if err != nil {
			return err
		}
		path := filepath.Join(m.webRoot(), "config.json")
		if have, err := os.ReadFile(path); err != nil || !bytes.Equal(have, conf) {
			if err := writeFile(path, conf, 0o644); err != nil {
				return err
			}
		}
	}
	old, err := os.ReadDir(m.WebDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, e := range old {
		if e.Name() != keep {
			if err := os.RemoveAll(filepath.Join(m.WebDir, e.Name())); err != nil {
				return err
			}
		}
	}
	return nil
}

func (m *Manager) fetchWebmail(ctx context.Context, log io.Writer) error {
	if _, err := os.Stat(filepath.Join(m.webRoot(), "index.html")); err == nil {
		return nil
	}
	base := m.WebBase
	if base == "" {
		base = webmailBase
	}
	fmt.Fprintf(log, "Downloading Bulwark webmail %s\n", WebmailVersion)
	f, err := m.pinned(ctx, base+"/"+WebmailVersion+"/bulwark-lite-"+WebmailVersion+".zip", webmailSum)
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if err := os.MkdirAll(m.WebDir, 0o755); err != nil {
		return err
	}
	tmp, err := os.MkdirTemp(m.WebDir, ".new-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err := os.Chmod(tmp, 0o755); err != nil {
		return err
	}
	st, err := f.Stat()
	if err != nil {
		return err
	}
	if err := unzip(f, st.Size(), tmp); err != nil {
		return fmt.Errorf("unpack: %w", err)
	}
	if _, err := os.Stat(filepath.Join(tmp, "index.html")); err != nil {
		return errors.New("the archive holds no web page")
	}
	if err := os.RemoveAll(m.webRoot()); err != nil {
		return err
	}
	return os.Rename(tmp, m.webRoot())
}

// unzip writes plain files only, inside dir, up to a total size.
func unzip(r io.ReaderAt, size int64, dir string) error {
	z, err := zip.NewReader(r, size)
	if err != nil {
		return err
	}
	if len(z.File) > maxWebFiles {
		return errors.New("too many files")
	}
	left := int64(maxWebBytes)
	for _, e := range z.File {
		if strings.HasSuffix(e.Name, "/") {
			continue
		}
		if !filepath.IsLocal(e.Name) || strings.Contains(e.Name, "\\") || !e.Mode().IsRegular() {
			return fmt.Errorf("unsafe entry %q", e.Name)
		}
		path := filepath.Join(dir, e.Name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		n, err := unzipFile(e, path, left)
		if err != nil {
			return err
		}
		if left -= n; left <= 0 {
			return errors.New("too large")
		}
	}
	return nil
}

func unzipFile(e *zip.File, path string, limit int64) (int64, error) {
	in, err := e.Open()
	if err != nil {
		return 0, err
	}
	defer in.Close()
	out, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(out, io.LimitReader(in, limit))
	return n, errors.Join(err, out.Close())
}
