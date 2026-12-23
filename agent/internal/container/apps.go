package container

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// AppSpec is an off-the-shelf app the catalogue can run (M18): an official
// image and the paths it keeps data in. The panel names an app, never an
// image, so it cannot make this server run anything else. Tags follow a
// major line, like add-ons, so security fixes arrive with each redeploy.
type AppSpec struct {
	Image string
	// Paths that may hold a named volume. Nothing else is mounted.
	Paths []string
	// Dockerfile, when set, builds Image on this server instead of pulling
	// it (a runtime with extensions no official image ships). It is part of
	// the agent, never sent by the panel.
	Dockerfile string
}

// Apps is the allow-list. Keep it in step with the panel's app/catalogue/templates.ts (a test checks).
var Apps = map[string]AppSpec{
	"wordpress":   {Image: "docker.io/library/wordpress:6-php8.4-apache", Paths: []string{"/var/www/html"}},
	"ghost":       {Image: "docker.io/library/ghost:6-alpine", Paths: []string{"/var/lib/ghost/content"}},
	"n8n":         {Image: "docker.io/n8nio/n8n:2", Paths: []string{"/home/node/.n8n"}},
	"uptime-kuma": {Image: "docker.io/louislam/uptime-kuma:2", Paths: []string{"/app/data"}},
	"gitea":       {Image: "docker.io/gitea/gitea:1", Paths: []string{"/data"}},
	// Sites imported from cPanel (M18): Apache with .htaccess, like cPanel.
	"php-apache": {Image: "rootadmin/php-apache:8.4", Paths: []string{"/var/www/html"}, Dockerfile: phpApacheDockerfile},
}

// phpApacheDockerfile is PHP 8.4 with Apache and the extensions shared hosts
// usually offer. .htaccess files work (AllowOverride All), and the client
// address and HTTPS come from the edge's X-Forwarded-* headers.
const phpApacheDockerfile = `FROM docker.io/library/php:8.4-apache
RUN set -eux; \
  apt-get update; \
  apt-get install -y --no-install-recommends libfreetype6-dev libjpeg62-turbo-dev libpng-dev libwebp-dev libzip-dev libicu-dev; \
  docker-php-ext-configure gd --with-freetype --with-jpeg --with-webp; \
  docker-php-ext-install -j"$(nproc)" bcmath exif gd intl mysqli opcache pdo_mysql zip; \
  rm -rf /var/lib/apt/lists/*; \
  a2enmod rewrite headers expires remoteip; \
  sed -ri 's/AllowOverride None/AllowOverride All/' /etc/apache2/apache2.conf; \
  printf '%s\n' 'RemoteIPHeader X-Forwarded-For' 'RemoteIPInternalProxy 127.0.0.1 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16' 'SetEnvIf X-Forwarded-Proto "^https$" HTTPS=on' 'ServerTokens Prod' 'ServerSignature Off' > /etc/apache2/conf-enabled/rootadmin.conf; \
  printf '%s\n' 'expose_php = Off' 'upload_max_filesize = 64M' 'post_max_size = 64M' 'memory_limit = 256M' > /usr/local/etc/php/conf.d/rootadmin.ini
`

// Volume is a docker named volume (never a host path) mounted into an app.
type Volume struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

var volumeName = regexp.MustCompile(`^ra-vol-[a-z0-9][a-z0-9-]{0,62}$`)

func (a *RunArgs) validateApp() error {
	if a.App == "" {
		if len(a.Volumes) > 0 {
			return fmt.Errorf("volumes are only for catalogue apps")
		}
		return nil
	}
	spec, ok := Apps[a.App]
	if !ok {
		return fmt.Errorf("unknown app %q", a.App)
	}
	if a.Image != "" && a.Image != spec.Image {
		return fmt.Errorf("app %s runs %s, not %q", a.App, spec.Image, a.Image)
	}
	if len(a.Command) > 0 || a.Worker {
		return fmt.Errorf("apps run their image's own command")
	}
	seen := map[string]bool{}
	for _, v := range a.Volumes {
		if !volumeName.MatchString(v.Name) {
			return fmt.Errorf("invalid volume name %q", v.Name)
		}
		allowed := false
		for _, p := range spec.Paths {
			allowed = allowed || p == v.Path
		}
		if !allowed {
			return fmt.Errorf("app %s cannot mount a volume at %q", a.App, v.Path)
		}
		if seen[v.Path] {
			return fmt.Errorf("two volumes at %s", v.Path)
		}
		seen[v.Path] = true
	}
	return nil
}

// AppImageMaxAge is how old a locally built app image may get before a
// deploy rebuilds it (with --pull), so security fixes in its base arrive.
const AppImageMaxAge = 7 * 24 * time.Hour

// EnsureAppImage makes an allow-listed app's image available: official
// images are pulled (they follow a major tag), built ones are built when
// missing or older than AppImageMaxAge.
func (m *Manager) EnsureAppImage(ctx context.Context, app string, log io.Writer) (string, error) {
	spec, ok := Apps[app]
	if !ok {
		return "", fmt.Errorf("unknown app %q", app)
	}
	if spec.Dockerfile == "" {
		fmt.Fprintf(log, "==> Pulling %s\n", spec.Image)
		if out, code, err := m.Exec(ctx, "docker", "pull", "--quiet", "--", spec.Image); err != nil || code != 0 {
			return "", fmt.Errorf("docker pull failed (exit %d): %s", code, clip(out))
		}
		return spec.Image, nil
	}
	out, code, err := m.Exec(ctx, "docker", "image", "inspect", "--format", "{{.Created}}", "--", spec.Image)
	if err == nil && code == 0 {
		if created, perr := time.Parse(time.RFC3339Nano, strings.TrimSpace(out)); perr == nil && time.Since(created) < AppImageMaxAge {
			return spec.Image, nil
		}
	}
	dir, err := os.MkdirTemp("", "rootadmin-app-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	if err := os.WriteFile(filepath.Join(dir, "Dockerfile"), []byte(spec.Dockerfile), 0o600); err != nil {
		return "", err
	}
	fmt.Fprintf(log, "==> Building %s (a few minutes the first time)\n", spec.Image)
	if out, code, err := m.Exec(ctx, "docker", "build", "--pull", "--quiet", "-t", spec.Image, dir); err != nil || code != 0 {
		return "", fmt.Errorf("building %s failed (exit %d): %s", spec.Image, code, clip(out))
	}
	return spec.Image, nil
}
