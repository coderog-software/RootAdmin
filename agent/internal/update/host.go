package update

import (
	"os"
	"path/filepath"
	"strings"
)

// Script is the panel's own updater, installed by scripts/install.sh.
const Script = "/usr/local/sbin/rootadmin-update"

// ReleaseFile names the installed panel release.
const ReleaseFile = "/etc/rootadmin/release"

// PanelHost reports whether the panel is installed on this server, so
// rootadmin-update moves the panel and this agent together.
func PanelHost(root string) bool {
	for _, p := range []string{Script, ReleaseFile} {
		if info, err := os.Stat(filepath.Join(root, p)); err != nil || !info.Mode().IsRegular() {
			return false
		}
	}
	return true
}

// Unit returns the systemd service this process runs in, or "". Updating
// ends the process, so it needs a service that brings it back.
func Unit(cgroup string) string {
	for _, line := range strings.Split(cgroup, "\n") {
		parts := strings.SplitN(line, ":", 3)
		if len(parts) != 3 || (parts[0] != "0" && parts[1] != "name=systemd") {
			continue
		}
		if u := filepath.Base(parts[2]); strings.HasSuffix(u, ".service") {
			return u
		}
	}
	return ""
}
