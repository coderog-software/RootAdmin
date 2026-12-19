package native

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// Kinds of native plan.
const (
	KindStatic = "static" // files served by Caddy, no process
	KindNode   = "node"   // a Node.js process behind Caddy
)

// Plan is how a project builds and runs without Docker.
type Plan struct {
	Framework string
	Kind      string
	// Install and Build run in the release folder as the project's user.
	Install []string
	Build   []string
	// Out is the folder (relative to the release) Caddy serves for static
	// plans: "." for plain files.
	Out string
	// Start runs the app (node plans). Argv, no shell.
	Start []string
}

type pkgJSON struct {
	Scripts         map[string]string `json:"scripts"`
	Dependencies    map[string]string `json:"dependencies"`
	DevDependencies map[string]string `json:"devDependencies"`
}

// ErrNeedsDocker marks projects that cannot build natively (yet).
var ErrNeedsDocker = errors.New("this project needs Docker on this server")

// Detect picks a native plan from the files in dir.
func Detect(dir string) (*Plan, error) {
	has := func(name string) bool {
		_, err := os.Stat(filepath.Join(dir, name))
		return err == nil
	}
	if has("composer.json") || has("index.php") {
		return nil, fmt.Errorf("PHP apps run natively in a later release; %w (or set the project's runtime to Docker)", ErrNeedsDocker)
	}
	if raw, err := os.ReadFile(filepath.Join(dir, "package.json")); err == nil {
		return nodePlan(dir, raw)
	}
	if has("index.html") {
		return &Plan{Framework: "static", Kind: KindStatic, Out: "."}, nil
	}
	if has("Dockerfile") {
		return nil, fmt.Errorf("the repo builds with its Dockerfile: %w", ErrNeedsDocker)
	}
	return nil, errors.New("could not detect how to build this project: add a package.json or an index.html")
}

func nodePlan(dir string, raw []byte) (*Plan, error) {
	var p pkgJSON
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, fmt.Errorf("package.json is not valid JSON: %w", err)
	}
	dep := func(name string) bool {
		_, a := p.Dependencies[name]
		_, b := p.DevDependencies[name]
		return a || b
	}
	install := []string{"npm", "install", "--no-audit", "--no-fund"}
	if _, err := os.Stat(filepath.Join(dir, "package-lock.json")); err == nil {
		install = []string{"npm", "ci", "--no-audit", "--no-fund"}
	}
	var build []string
	if _, ok := p.Scripts["build"]; ok {
		build = []string{"npm", "run", "build"}
	}
	_, hasStart := p.Scripts["start"]
	node := func(fw string, start ...string) *Plan {
		return &Plan{Framework: fw, Kind: KindNode, Install: install, Build: build, Start: start}
	}
	switch {
	case dep("next"):
		return node("nextjs", "npm", "start"), nil
	case dep("nuxt"):
		return node("nuxt", "node", ".output/server/index.mjs"), nil
	case !hasStart && build != nil && (dep("vite") || dep("astro") || dep("@vue/cli-service") || dep("react-scripts")):
		out := "dist"
		if dep("react-scripts") {
			out = "build"
		}
		return &Plan{Framework: "static-build", Kind: KindStatic, Install: install, Build: build, Out: out}, nil
	case hasStart:
		return node("node", "npm", "start"), nil
	}
	return nil, errors.New("package.json has no start script and no known static build")
}
