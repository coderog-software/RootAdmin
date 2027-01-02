package native

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/coderog-software/rootadmin/agent/internal/build"
	"github.com/coderog-software/rootadmin/agent/internal/container"
)

// Python apps (M19): the distribution's Python, a virtual environment in
// each release, and a WSGI or ASGI server on a loopback port.

// Servers added to a project's environment when its requirements name
// none. Pinned so a build is repeatable.
const (
	GunicornVersion = "27.0.1"
	UvicornVersion  = "0.58.0"
)

// pythonPackages come from the server's distribution, installed the first
// time a Python project builds.
var pythonPackages = []string{"python3", "python3-venv"}

// portArg stands for the copy's port in a start command; the agent fills
// it in when the copy starts.
const portArg = "{port}"

var (
	pyAppVar = regexp.MustCompile(`(?m)^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(FastAPI|Flask|Starlette|Quart)\(`)
	pyIdent  = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
	shellish = regexp.MustCompile("[;&|<>`\\\\\"'()*?~!{}]|\\$\\(")
)

func pythonPlan(dir string, has func(string) bool) (*Plan, error) {
	p := &Plan{Framework: "python", Kind: KindPython}
	reqs := readLower(dir, "requirements.txt") + readLower(dir, "pyproject.toml")
	hasDep := func(name string) bool {
		return regexp.MustCompile(`(?m)(^|["'\s])` + regexp.QuoteMeta(name) + `\b`).MatchString(reqs)
	}
	switch {
	case has("requirements.txt"):
		p.PipInstall = []string{"-r", "requirements.txt"}
	case has("pyproject.toml"):
		p.PipInstall = []string{"."}
	}
	gunicorn := func(target string) []string {
		if !hasDep("gunicorn") {
			p.PipExtra = append(p.PipExtra, "gunicorn=="+GunicornVersion)
		}
		return []string{"gunicorn", "--bind", "127.0.0.1:" + portArg, "--workers", "2",
			"--access-logfile", "-", "--forwarded-allow-ips", "127.0.0.1", target}
	}
	if web, ok, err := procfileWeb(dir); err != nil {
		return nil, err
	} else if ok {
		p.Framework = "procfile"
		p.Start = web
		return p, nil
	}
	if has("manage.py") {
		mod := djangoWSGI(dir)
		if mod == "" {
			return nil, errors.New("manage.py found but no <project>/wsgi.py next to it")
		}
		p.Framework = "django"
		p.Start = gunicorn(mod + ".wsgi:application")
		return p, nil
	}
	for _, f := range []string{"main.py", "app.py", "application.py", "wsgi.py", "asgi.py", "server.py"} {
		src, err := build.ReadIn(dir, f)
		if err != nil {
			continue
		}
		m := pyAppVar.FindStringSubmatch(string(src))
		if m == nil {
			continue
		}
		target := strings.TrimSuffix(f, ".py") + ":" + m[1]
		if m[2] == "Flask" {
			p.Framework = "flask"
			p.Start = gunicorn(target)
			return p, nil
		}
		p.Framework = strings.ToLower(m[2])
		if !hasDep("uvicorn") {
			p.PipExtra = append(p.PipExtra, "uvicorn=="+UvicornVersion)
		}
		p.Start = []string{"uvicorn", "--host", "127.0.0.1", "--port", portArg,
			"--proxy-headers", "--forwarded-allow-ips", "127.0.0.1", target}
		return p, nil
	}
	return nil, errors.New("could not find how to start this Python app: add a Procfile with a web: line, " +
		"or an app = FastAPI() / Flask() in main.py or app.py")
}

func readLower(dir, name string) string {
	b, err := build.ReadIn(dir, name)
	if err != nil {
		return ""
	}
	return strings.ToLower(string(b))
}

// procfileWeb reads a Procfile's web: command as plain words. $PORT
// becomes the copy's port; shell syntax is refused (there is no shell).
func procfileWeb(dir string) ([]string, bool, error) {
	raw, err := build.ReadIn(dir, "Procfile")
	if err != nil {
		return nil, false, nil
	}
	for _, line := range strings.Split(string(raw), "\n") {
		cmd, ok := strings.CutPrefix(strings.TrimSpace(line), "web:")
		if !ok {
			continue
		}
		cmd = strings.NewReplacer("${PORT}", portArg, "$PORT", portArg).Replace(strings.TrimSpace(cmd))
		if shellish.MatchString(strings.ReplaceAll(cmd, portArg, "")) || strings.Contains(cmd, "$") {
			return nil, false, errors.New("the Procfile's web: line uses shell syntax; RootAdmin runs it without a shell")
		}
		words := strings.Fields(cmd)
		if len(words) == 0 {
			return nil, false, errors.New("the Procfile's web: line is empty")
		}
		return words, true, nil
	}
	return nil, false, nil
}

// djangoWSGI finds the Django project package: the folder next to
// manage.py with a wsgi.py.
func djangoWSGI(dir string) string {
	matches, _ := filepath.Glob(filepath.Join(dir, "*", "wsgi.py"))
	slices.Sort(matches)
	for _, m := range matches {
		name := filepath.Base(filepath.Dir(m))
		if pyIdent.MatchString(name) && name != "venv" && !strings.HasPrefix(name, ".") {
			return name
		}
	}
	return ""
}

// EnsurePython installs Python and venv support from the distribution
// once, and returns the python3 path.
func (m *Manager) EnsurePython(ctx context.Context, log io.Writer) (string, error) {
	py := filepath.Join(m.binDir(), "python3")
	check := func() bool {
		_, code, err := m.Exec(ctx, py, "-c", "import ensurepip, venv")
		return err == nil && code == 0
	}
	if check() {
		return py, nil
	}
	fmt.Fprintf(log, "==> Installing Python from the system's packages\n")
	if err := m.run(ctx, "env", "DEBIAN_FRONTEND=noninteractive", "apt-get", "update", "-q"); err != nil {
		return "", err
	}
	args := append([]string{"DEBIAN_FRONTEND=noninteractive", "apt-get", "install", "-y", "-q", "--no-install-recommends"}, pythonPackages...)
	if err := m.run(ctx, "env", args...); err != nil {
		return "", err
	}
	if !check() {
		return "", errors.New("python3 with venv support was not found after installing it")
	}
	return py, nil
}

// pythonSteps are a Python build's commands: a virtual environment in the
// release, the project's requirements and, if needed, the app server.
func pythonSteps(py, release string, plan *Plan) [][]string {
	pip := []string{filepath.Join(release, ".venv", "bin", "pip"), "install", "--no-input",
		"--disable-pip-version-check", "--progress-bar", "off"}
	steps := [][]string{{py, "-m", "venv", filepath.Join(release, ".venv")}}
	if len(plan.PipInstall) > 0 {
		steps = append(steps, append(slices.Clone(pip), plan.PipInstall...))
	}
	if len(plan.PipExtra) > 0 {
		steps = append(steps, append(slices.Clone(pip), plan.PipExtra...))
	}
	return steps
}

func venvBin(release string) string { return filepath.Join(release, ".venv", "bin") }

func (m *Manager) runPython(ctx context.Context, a container.RunArgs, rec *Record, log io.Writer) (map[string]any, error) {
	if len(rec.Start) == 0 {
		return nil, errors.New("this build has no start command")
	}
	if _, err := os.Stat(rec.Release); err != nil {
		return nil, fmt.Errorf("the files of this build are gone; build again")
	}
	if _, err := m.EnsurePython(ctx, log); err != nil {
		return nil, err
	}
	start, err := m.resolve(rec.Start, rec, "")
	if err != nil {
		return nil, err
	}
	port := strconv.Itoa(a.Port)
	for i := range start {
		start[i] = strings.ReplaceAll(start[i], portArg, port)
	}
	base := filepath.Dir(filepath.Dir(rec.Release))
	env := processEnv(rec, base, "")
	env["PORT"] = port
	env["HOST"] = "127.0.0.1"
	return m.startService(ctx, a, rec, service{
		start:    start,
		env:      env,
		writable: processWritable(rec, base),
	}, log)
}
