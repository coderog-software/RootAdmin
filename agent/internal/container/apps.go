package container

import (
	"fmt"
	"regexp"
)

// AppSpec is an off-the-shelf app the catalogue can run (M18): an official
// image and the paths it keeps data in. The panel names an app, never an
// image, so it cannot make this server run anything else. Tags follow a
// major line, like add-ons, so security fixes arrive with each redeploy.
type AppSpec struct {
	Image string
	// Paths that may hold a named volume. Nothing else is mounted.
	Paths []string
}

// Apps is the allow-list. Keep it in step with the panel's app/catalogue/templates.ts (a test checks).
var Apps = map[string]AppSpec{
	"wordpress":   {Image: "docker.io/library/wordpress:6-php8.4-apache", Paths: []string{"/var/www/html"}},
	"ghost":       {Image: "docker.io/library/ghost:6-alpine", Paths: []string{"/var/lib/ghost/content"}},
	"n8n":         {Image: "docker.io/n8nio/n8n:2", Paths: []string{"/home/node/.n8n"}},
	"uptime-kuma": {Image: "docker.io/louislam/uptime-kuma:2", Paths: []string{"/app/data"}},
	"gitea":       {Image: "docker.io/gitea/gitea:1", Paths: []string{"/data"}},
}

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
