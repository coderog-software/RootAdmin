package native

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/coderog-software/rootadmin/agent/internal/container"
)

func writeTree(t *testing.T, files map[string]string) string {
	dir := t.TempDir()
	for p, body := range files {
		full := filepath.Join(dir, p)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestDetectPython(t *testing.T) {
	cases := []struct {
		files     map[string]string
		framework string
		start     string
		extra     string
	}{
		{map[string]string{"requirements.txt": "Django==5.2\ngunicorn\n", "manage.py": "", "shop/wsgi.py": "", "shop/settings.py": ""},
			"django", "gunicorn --bind 127.0.0.1:{port} --workers 2 --access-logfile - --forwarded-allow-ips 127.0.0.1 shop.wsgi:application", ""},
		{map[string]string{"requirements.txt": "fastapi\n", "main.py": "from fastapi import FastAPI\napi = FastAPI()\n"},
			"fastapi", "uvicorn --host 127.0.0.1 --port {port} --proxy-headers --forwarded-allow-ips 127.0.0.1 main:api", "uvicorn==" + UvicornVersion},
		{map[string]string{"pyproject.toml": "[project]\ndependencies = [\"flask\"]\n", "app.py": "app = Flask(__name__)\n"},
			"flask", "gunicorn --bind 127.0.0.1:{port} --workers 2 --access-logfile - --forwarded-allow-ips 127.0.0.1 app:app", "gunicorn==" + GunicornVersion},
		{map[string]string{"requirements.txt": "x", "Procfile": "release: x\nweb: gunicorn -b 127.0.0.1:$PORT web:app\n"},
			"procfile", "gunicorn -b 127.0.0.1:{port} web:app", ""},
	}
	for _, c := range cases {
		p, err := Detect(writeTree(t, c.files))
		if err != nil {
			t.Fatalf("%s: %v", c.framework, err)
		}
		if p.Kind != KindPython || p.Framework != c.framework || strings.Join(p.Start, " ") != c.start ||
			strings.Join(p.PipExtra, " ") != c.extra {
			t.Errorf("%s: %+v", c.framework, p)
		}
	}
	for _, files := range []map[string]string{
		{"requirements.txt": "x", "Procfile": "web: cd src && gunicorn app:app"},
		{"requirements.txt": "x", "Procfile": "web: gunicorn $(cat x)"},
		{"requirements.txt": "x"},
		{"requirements.txt": "x", "manage.py": ""},
	} {
		if _, err := Detect(writeTree(t, files)); err == nil {
			t.Errorf("%v must be refused", files)
		}
	}
}

func TestPythonBuildAndRun(t *testing.T) {
	f := &fake{t: t, active: true, repo: map[string]string{
		"requirements.txt": "fastapi==0.120\n",
		"main.py":          "from fastapi import FastAPI\napp = FastAPI()\n",
	}}
	m := manager(t, f)
	m.BinDir = t.TempDir()
	res, err := m.Build(context.Background(), args("rootadmin/py:2"), io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	if res.Framework != "fastapi" {
		t.Fatal(res.Framework)
	}
	rec, _ := m.Lookup("rootadmin/py:2")
	py := filepath.Join(m.BinDir, "python3")
	pip := filepath.Join(rec.Release, ".venv", "bin", "pip")
	var steps []string
	for _, c := range f.calls {
		if strings.HasPrefix(c, "systemd-run ") {
			if !strings.Contains(c, "PIP_CACHE_DIR=") || !strings.Contains(c, "--uid=ra-py") {
				t.Errorf("not sandboxed: %s", c)
			}
			steps = append(steps, c[strings.Index(c, " -- ")+4:])
		}
	}
	want := []string{
		py + " -m venv " + filepath.Join(rec.Release, ".venv"),
		pip + " install --no-input --disable-pip-version-check --progress-bar off -r requirements.txt",
		pip + " install --no-input --disable-pip-version-check --progress-bar off uvicorn==" + UvicornVersion,
	}
	if strings.Join(steps, "\n") != strings.Join(want, "\n") {
		t.Fatalf("steps:\n%s\nwant:\n%s", strings.Join(steps, "\n"), strings.Join(want, "\n"))
	}
	// The venv's programs exist after the build.
	bin := filepath.Join(rec.Release, ".venv", "bin")
	_ = os.MkdirAll(bin, 0o755)
	_ = os.WriteFile(filepath.Join(bin, "uvicorn"), nil, 0o755)
	_ = os.WriteFile(filepath.Join(bin, "python"), nil, 0o755)

	run := container.RunArgs{Name: "ra-py-prod-2", Image: rec.Image, Port: 20020, Env: map[string]string{"SECRET": "x"}}
	if _, err := m.Run(context.Background(), run, rec, io.Discard); err != nil {
		t.Fatal(err)
	}
	unit, _ := os.ReadFile(filepath.Join(m.UnitDir, "ra-py-prod-2.service"))
	if !strings.Contains(string(unit), `ExecStart="`+filepath.Join(bin, "uvicorn")+`" "--host" "127.0.0.1" "--port" "20020"`) {
		t.Errorf("unit:\n%s", unit)
	}
	env, _ := os.ReadFile(m.envPath("ra-py-prod-2"))
	for _, want := range []string{`PATH="` + bin + `:/usr/bin:/bin"`, `PYTHONDONTWRITEBYTECODE="1"`, `PORT="20020"`} {
		if !strings.Contains(string(env), want) {
			t.Errorf("env lacks %s:\n%s", want, env)
		}
	}
	// Workers and cron jobs find the venv's programs.
	argv, err := m.resolve([]string{"python", "manage.py", "migrate"}, rec, "")
	if err != nil || argv[0] != filepath.Join(bin, "python") {
		t.Fatalf("resolve: %v %v", argv, err)
	}
}
