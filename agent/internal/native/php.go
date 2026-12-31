package native

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/coderog-software/rootadmin/agent/internal/container"
)

// phpPackages come from the server's own distribution (signed by its
// package repository), installed the first time a PHP project builds.
var phpPackages = []string{
	"php-fpm", "php-cli", "php-mbstring", "php-xml", "php-curl", "php-zip", "php-intl",
	"php-bcmath", "php-gd", "php-sqlite3", "php-mysql", "php-pgsql", "composer", "unzip",
}

var fpmName = regexp.MustCompile(`^php-fpm(\d+\.\d+)$`)

// findFPM returns the php-fpm binary and its PHP version, or "" if none.
func (m *Manager) findFPM() (string, string) {
	dir := m.SbinDir
	if dir == "" {
		dir = "/usr/sbin"
	}
	matches, _ := filepath.Glob(filepath.Join(dir, "php-fpm*"))
	sort.Strings(matches)
	for i := len(matches) - 1; i >= 0; i-- {
		if p := fpmName.FindStringSubmatch(filepath.Base(matches[i])); p != nil {
			return matches[i], p[1]
		}
	}
	return "", ""
}

// EnsurePHP installs PHP-FPM, the usual extensions and Composer from the
// distribution once. The distribution's own php-fpm service is turned off:
// each project runs its own pool as its own user.
func (m *Manager) EnsurePHP(ctx context.Context, log io.Writer) (fpm, version string, err error) {
	if fpm, version = m.findFPM(); fpm != "" {
		return fpm, version, nil
	}
	fmt.Fprintf(log, "==> Installing PHP from the system's packages\n")
	if err := m.run(ctx, "env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "update", "-q"); err != nil {
		return "", "", err
	}
	args := append([]string{"DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y", "-q", "--no-install-recommends"}, phpPackages...)
	if err := m.run(ctx, "env", args...); err != nil {
		return "", "", err
	}
	if fpm, version = m.findFPM(); fpm == "" {
		return "", "", fmt.Errorf("php-fpm was not found after installing PHP")
	}
	_, _, _ = m.Exec(ctx, "systemctl", "disable", "--now", "php"+version+"-fpm.service")
	fmt.Fprintf(log, "==> PHP %s installed\n", version)
	return fpm, version, nil
}

// laravelDirs are the writable folders Laravel expects under storage/.
var laravelDirs = []string{
	"app/public", "framework/cache/data", "framework/sessions", "framework/views", "logs",
}

// shareStorage points a Laravel release's storage/ at the project's data
// folder, so uploads, sessions and logs survive deploys (the release itself
// is read-only for the running app). The first release seeds it.
//
// The project controls both folders, so everything inside them is done as
// the project's user: a link planted there leads no further than that user
// could go anyway.
func (m *Manager) shareStorage(ctx context.Context, user, base, release string) error {
	as := func(argv ...string) error {
		return m.run(ctx, "runuser", append([]string{"-u", user, "--"}, argv...)...)
	}
	data := filepath.Join(base, "data", "storage")
	inRelease := filepath.Join(release, "storage")
	if _, err := os.Lstat(data); err != nil {
		if st, err := os.Lstat(inRelease); err == nil && st.IsDir() {
			if err := as("cp", "-a", "--", inRelease, data); err != nil {
				return err
			}
		}
	}
	mkdir := []string{"mkdir", "-p", "-m", "0700", "--"}
	for _, d := range laravelDirs {
		mkdir = append(mkdir, filepath.Join(data, d))
	}
	if err := as(mkdir...); err != nil {
		return err
	}
	cache := filepath.Join(release, "bootstrap", "cache")
	if err := as("mkdir", "-p", "--", cache); err != nil {
		return err
	}
	// The app may write here, so it has to be the release's own folder.
	real, err := filepath.EvalSymlinks(cache)
	top, err2 := filepath.EvalSymlinks(release)
	if err != nil || err2 != nil || real != filepath.Join(top, "bootstrap", "cache") {
		return errors.New("bootstrap/cache must be a real folder in the project, not a link")
	}
	if err := os.RemoveAll(inRelease); err != nil {
		return err
	}
	if err := os.Symlink(data, inRelease); err != nil {
		return err
	}
	return m.run(ctx, "chown", "-h", user+":"+user, "--", inRelease)
}

func (m *Manager) phpConfDir() string {
	if m.PHPConfDir == "" {
		return "/etc/rootadmin/php"
	}
	return m.PHPConfDir
}

// fpmConfig is one copy's PHP-FPM settings: one pool on its loopback port,
// workers started on demand. The environment comes from systemd
// (clear_env = no), so secrets are not written here.
// PHP-FPM logs to syslog, which journald files under the copy's service.
func fpmConfig(a container.RunArgs) string {
	children := 8
	if a.Limits.MemoryMB > 0 {
		children = max(2, min(32, a.Limits.MemoryMB/64))
	}
	return strings.Join([]string{
		"; Written by rootadmin-agent; changes are overwritten.",
		"[global]",
		"error_log = syslog",
		"syslog.ident = " + a.Name,
		"daemonize = no",
		"",
		"[app]",
		"listen = 127.0.0.1:" + strconv.Itoa(a.Port),
		"listen.allowed_clients = 127.0.0.1",
		"pm = ondemand",
		"pm.max_children = " + strconv.Itoa(children),
		"pm.process_idle_timeout = 30s",
		"pm.max_requests = 1000",
		"clear_env = no",
		"catch_workers_output = yes",
		"decorate_workers_output = no",
		"php_admin_value[expose_php] = Off",
		"php_admin_value[upload_tmp_dir] = /tmp",
		"php_admin_value[session.save_path] = /tmp",
		"",
	}, "\n")
}

func (m *Manager) runPHP(ctx context.Context, a container.RunArgs, rec *Record, log io.Writer) (map[string]any, error) {
	if _, err := os.Stat(rec.Release); err != nil {
		return nil, fmt.Errorf("the files of this build are gone; build again")
	}
	fpm, version, err := m.EnsurePHP(ctx, log)
	if err != nil {
		return nil, err
	}
	conf := filepath.Join(m.phpConfDir(), a.Name+".conf")
	if err := os.MkdirAll(m.phpConfDir(), 0o755); err != nil {
		return nil, err
	}
	if err := os.WriteFile(conf, []byte(fpmConfig(a)), 0o644); err != nil {
		return nil, err
	}
	base := filepath.Dir(filepath.Dir(rec.Release))
	writable := []string{filepath.Join(base, "data")}
	if rec.Framework == "laravel" {
		writable = append(writable, filepath.Join(rec.Release, "bootstrap", "cache"))
	}
	svc := service{
		start:    []string{fpm, "--nodaemonize", "--fpm-config", conf},
		env:      map[string]string{"HOME": filepath.Join(base, "data"), "PATH": "/usr/bin:/bin"},
		writable: writable,
	}
	if a.HealthPath != "" {
		// PHP-FPM speaks FastCGI, not HTTP: the health check is the port.
		fmt.Fprintf(log, "==> The health path is checked through Caddy after the deploy; checking the PHP-FPM port now\n")
		a.HealthPath = ""
	}
	fmt.Fprintf(log, "==> PHP %s, web root %s\n", version, rec.DocRoot)
	res, err := m.startService(ctx, a, rec, svc, log)
	if err != nil {
		_ = os.Remove(conf)
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	all := m.statics()
	all[a.Name] = static{Port: a.Port, Root: rec.Root, PHPRoot: rec.DocRoot}
	if err := writeJSON(m.staticsPath(), all); err != nil {
		return nil, err
	}
	res["php"] = version
	return res, nil
}
