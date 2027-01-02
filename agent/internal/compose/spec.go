// Package compose runs a project's own Docker Compose file (module M19).
//
// The file comes from the project's repository. Docker Compose itself
// parses it (`docker compose config --format json`, with an empty
// environment), and this package checks the normalized result against an
// allow-list before anything runs: no privileged containers, host
// namespaces, devices, capabilities, host folders or published ports. It
// then rewrites the stack: every service in the customer's slice with
// no-new-privileges, named volumes kept per project across deploys, and
// only the web service published, on its loopback port.
package compose

import (
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// Files that are looked for, in order, when the project names none.
var DefaultFiles = []string{"compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"}

// fileKeys read other files on the server while Compose parses; they are
// refused in the raw file, before Compose sees it.
var fileKeys = regexp.MustCompile(`(?i)\b(env_file|include|extends|secrets|configs|label_file)["']?\s*:`)

// CheckRaw refuses a compose file that would make Compose read other files.
func CheckRaw(raw []byte) error {
	if m := fileKeys.FindSubmatch(raw); m != nil {
		return fmt.Errorf("the compose file uses %q, which RootAdmin does not allow (it reads files outside the stack); "+
			"put the values in the project's environment variables instead", string(m[1]))
	}
	return nil
}

// serviceKeys a service may use. Everything else is refused by name.
var serviceKeys = map[string]bool{
	"image": true, "build": true, "command": true, "entrypoint": true, "environment": true,
	"working_dir": true, "user": true, "healthcheck": true, "depends_on": true, "restart": true,
	"labels": true, "expose": true, "ports": true, "volumes": true, "tmpfs": true, "read_only": true,
	"init": true, "stop_signal": true, "stop_grace_period": true, "networks": true, "hostname": true,
	"stdin_open": true, "tty": true, "pull_policy": true, "cap_drop": true, "mem_limit": true,
	"cpus": true, "shm_size": true, "extra_hosts": true, "deploy": true, "platform": true,
	"logging": true, "scale": true,
	// Ignored: RootAdmin names the containers of each deploy itself.
	"container_name": true,
}

var buildKeys = map[string]bool{"context": true, "dockerfile": true, "args": true, "target": true, "labels": true}

var (
	serviceName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)
	volumeKey   = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{0,62}$`)
)

// Spec is a stack after Compose normalized it: name, services, networks
// and volumes as JSON objects.
type Spec map[string]any

func asMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// Check validates a normalized stack whose files are in dir, and that it
// has the web service.
func (s Spec) Check(dir, web string) error {
	for _, k := range sortedKeys(s) {
		switch {
		case k == "name", k == "services", k == "networks", k == "volumes", strings.HasPrefix(k, "x-"):
		default:
			return fmt.Errorf("top-level %q is not allowed", k)
		}
	}
	services := asMap(s["services"])
	if len(services) == 0 {
		return errors.New("the compose file has no services")
	}
	if len(services) > 20 {
		return errors.New("a stack may have at most 20 services")
	}
	if _, ok := services[web]; !ok {
		return fmt.Errorf("the compose file has no service %q to send web traffic to", web)
	}
	for _, name := range sortedKeys(services) {
		if !serviceName.MatchString(name) {
			return fmt.Errorf("invalid service name %q", name)
		}
		svc := asMap(services[name])
		if svc == nil {
			return fmt.Errorf("service %s is not an object", name)
		}
		if err := checkService(dir, name, svc); err != nil {
			return fmt.Errorf("service %s: %w", name, err)
		}
	}
	for _, name := range sortedKeys(asMap(s["volumes"])) {
		v := asMap(asMap(s["volumes"])[name])
		if !volumeKey.MatchString(name) {
			return fmt.Errorf("invalid volume name %q", name)
		}
		for _, k := range sortedKeys(v) {
			// A driver or its options can mount host folders; external
			// volumes belong to someone else.
			if k != "name" && k != "labels" {
				return fmt.Errorf("volume %s: %q is not allowed", name, k)
			}
		}
	}
	for _, name := range sortedKeys(asMap(s["networks"])) {
		n := asMap(asMap(s["networks"])[name])
		for _, k := range sortedKeys(n) {
			if k != "name" && k != "ipam" && k != "labels" {
				return fmt.Errorf("network %s: %q is not allowed", name, k)
			}
		}
	}
	return nil
}

func checkService(dir, name string, svc map[string]any) error {
	for _, k := range sortedKeys(svc) {
		if !serviceKeys[k] && !strings.HasPrefix(k, "x-") {
			return fmt.Errorf("%q is not allowed", k)
		}
	}
	if svc["image"] == nil && svc["build"] == nil {
		return errors.New("needs an image or a build")
	}
	if n, ok := svc["scale"].(float64); ok && n != 1 {
		return errors.New("scale must be 1")
	}
	if b := asMap(svc["build"]); b != nil {
		for _, k := range sortedKeys(b) {
			if !buildKeys[k] {
				return fmt.Errorf("build: %q is not allowed", k)
			}
		}
		// Compose makes the context absolute; a URL (a remote Git context)
		// stays relative and is refused, and so is a link out of the repo.
		ctxDir, _ := b["context"].(string)
		if !filepath.IsAbs(ctxDir) || !insideReal(dir, ctxDir) {
			return errors.New("build: the context must be a folder inside the repository")
		}
		if f, _ := b["dockerfile"].(string); f != "" {
			if !filepath.IsAbs(f) {
				f = filepath.Join(ctxDir, f)
			}
			if !insideReal(dir, f) {
				return errors.New("build: the Dockerfile must be inside the repository")
			}
		}
	}
	vols, _ := svc["volumes"].([]any)
	for _, raw := range vols {
		v := asMap(raw)
		switch v["type"] {
		case "volume":
			src, _ := v["source"].(string)
			if src == "" {
				continue // an anonymous volume
			}
			if !volumeKey.MatchString(src) {
				return fmt.Errorf("volume %q is not a named volume of this stack", src)
			}
		case "tmpfs":
		default:
			return fmt.Errorf("volume of type %v is not allowed (only named volumes and tmpfs, no host folders)", v["type"])
		}
	}
	if d := asMap(svc["deploy"]); d != nil {
		for _, k := range sortedKeys(d) {
			if k != "resources" && k != "restart_policy" {
				return fmt.Errorf("deploy: %q is not allowed", k)
			}
		}
		for _, k := range sortedKeys(asMap(d["resources"])) {
			if k != "limits" {
				return fmt.Errorf("deploy.resources: %q is not allowed", k)
			}
		}
		for _, k := range sortedKeys(asMap(asMap(d["resources"])["limits"])) {
			if k != "cpus" && k != "memory" && k != "pids" {
				return fmt.Errorf("deploy.resources.limits: %q is not allowed", k)
			}
		}
	}
	if l := asMap(svc["logging"]); l != nil {
		if drv, _ := l["driver"].(string); drv != "" && drv != "json-file" && drv != "local" {
			return fmt.Errorf("logging driver %q is not allowed", drv)
		}
	}
	return nil
}

func inside(dir, p string) bool {
	if dir == "" || p == "" {
		return false
	}
	if !filepath.IsAbs(p) {
		p = filepath.Join(dir, p)
	}
	rel, err := filepath.Rel(dir, filepath.Clean(p))
	return err == nil && rel != ".." && !strings.HasPrefix(rel, "../")
}

// insideReal is inside after following links, so a link in the repository
// cannot point a build at the server's own files. p must exist.
func insideReal(dir, p string) bool {
	rd, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return false
	}
	rp, err := filepath.EvalSymlinks(p)
	if err != nil {
		return false
	}
	return inside(rd, rp)
}

// Options are what the agent adds to a stack when it runs.
type Options struct {
	// Project is the copy's name (the Compose project name).
	Project string
	// Slug names the project's volumes: ra-vol-<slug>-<volume>.
	Slug string
	// Web is the service that gets web traffic, on 127.0.0.1:Port, from
	// its ContainerPort.
	Web           string
	Port          int
	ContainerPort int
	// Network is the shared or customer network the web service also
	// joins, to reach add-ons. "" for none.
	Network string
	// Slice is the customer's systemd slice ("" for none).
	Slice string
	// Env is the project's environment, given to every service. It is
	// written into the root-only stack file, never on a command line.
	Env map[string]string
	// MemoryMB and CPUs cap each service.
	MemoryMB int
	CPUs     float64
}

// VolumeName is the Docker volume that keeps a stack volume's data
// across deploys of the project.
func VolumeName(slug, vol string) string {
	return "ra-vol-" + slug + "-" + strings.ReplaceAll(strings.ReplaceAll(vol, "_", "-"), ".", "-")
}

// Rewrite returns the stack as RootAdmin runs it.
func (s Spec) Rewrite(o Options) Spec {
	out := Spec{"name": o.Project}
	services := map[string]any{}
	for _, name := range sortedKeys(asMap(s["services"])) {
		svc := map[string]any{}
		for k, v := range asMap(asMap(s["services"])[name]) {
			svc[k] = v
		}
		delete(svc, "ports")
		delete(svc, "build") // built at build time; never at run time
		delete(svc, "deploy")
		delete(svc, "container_name")
		svc["networks"] = map[string]any{"default": nil}
		svc["security_opt"] = []any{"no-new-privileges:true"}
		svc["pids_limit"] = 512
		if o.Slice != "" {
			svc["cgroup_parent"] = o.Slice
		}
		if o.MemoryMB > 0 {
			svc["mem_limit"] = fmt.Sprintf("%dm", o.MemoryMB)
		}
		if o.CPUs > 0 {
			svc["cpus"] = o.CPUs
		}
		if svc["restart"] == nil {
			svc["restart"] = "unless-stopped"
		}
		labels := map[string]any{}
		for k, v := range asMap(svc["labels"]) {
			labels[k] = v
		}
		labels["rootadmin.managed"] = "true"
		labels["rootadmin.stack"] = o.Project
		svc["labels"] = labels
		if len(o.Env) > 0 {
			env := map[string]any{}
			for k, v := range asMap(svc["environment"]) {
				env[k] = v
			}
			for k, v := range o.Env {
				// Compose expands $ in the file: $$ keeps it literal.
				env[k] = strings.ReplaceAll(v, "$", "$$")
			}
			svc["environment"] = env
		}
		if name == o.Web {
			svc["ports"] = []any{map[string]any{
				"target": o.ContainerPort, "published": fmt.Sprint(o.Port),
				"host_ip": "127.0.0.1", "protocol": "tcp", "mode": "ingress",
			}}
			if o.Network != "" {
				svc["networks"] = map[string]any{"default": nil, "edge": nil}
			}
		}
		services[name] = svc
	}
	out["services"] = services
	nets := map[string]any{"default": map[string]any{"name": o.Project + "_default"}}
	if o.Network != "" {
		nets["edge"] = map[string]any{"name": o.Network, "external": true}
	}
	out["networks"] = nets
	vols := map[string]any{}
	for _, name := range sortedKeys(asMap(s["volumes"])) {
		vols[name] = map[string]any{"name": VolumeName(o.Slug, name), "external": true}
	}
	if len(vols) > 0 {
		out["volumes"] = vols
	}
	return out
}

// Volumes lists the Docker volumes a stack needs.
func (s Spec) Volumes(slug string) []string {
	var out []string
	for _, name := range sortedKeys(asMap(s["volumes"])) {
		out = append(out, VolumeName(slug, name))
	}
	return out
}

// WebPort is the web service's container port when the panel sends none:
// its first published or exposed port.
func (s Spec) WebPort(web string) int {
	svc := asMap(asMap(s["services"])[web])
	if ports, ok := svc["ports"].([]any); ok && len(ports) > 0 {
		if t, ok := asMap(ports[0])["target"].(float64); ok {
			return int(t)
		}
	}
	if exp, ok := svc["expose"].([]any); ok && len(exp) > 0 {
		var n int
		if _, err := fmt.Sscanf(fmt.Sprint(exp[0]), "%d", &n); err == nil {
			return n
		}
	}
	return 0
}
