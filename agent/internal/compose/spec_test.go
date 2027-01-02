package compose

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func spec(t *testing.T, raw string) Spec {
	t.Helper()
	var s Spec
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestCheckRaw(t *testing.T) {
	for _, bad := range []string{
		"services:\n  web:\n    env_file: /etc/shadow\n",
		"include:\n  - ../other.yaml\n",
		"services:\n  web:\n    extends:\n      file: x.yml\n",
		"secrets:\n  s:\n    file: /root/.ssh/id_rsa\n",
		`{"configs": {}}`,
	} {
		if CheckRaw([]byte(bad)) == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	if err := CheckRaw([]byte("services:\n  web:\n    image: nginx\n    environment:\n      SECRET_KEY: x\n")); err != nil {
		t.Fatal(err)
	}
}

func TestCheckAllowsAStack(t *testing.T) {
	dir := t.TempDir()
	_ = os.Mkdir(filepath.Join(dir, "app"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "app", "Dockerfile"), []byte("FROM scratch\n"), 0o644)
	s := spec(t, `{"name":"x","services":{
		"web":{"build":{"context":"`+dir+`/app","dockerfile":"Dockerfile"},"ports":[{"target":8080,"published":"80"}],
			"depends_on":{"db":{"condition":"service_started"}},"x-note":1},
		"db":{"image":"postgres:18","volumes":[{"type":"volume","source":"data","target":"/var/lib/postgresql"}],
			"deploy":{"resources":{"limits":{"memory":"256M"}}},"healthcheck":{"test":["CMD","pg_isready"]}},
		"cache":{"image":"redis:8","tmpfs":["/tmp"],"volumes":[{"type":"tmpfs","target":"/data"}]}},
		"volumes":{"data":{"name":"x_data"}},"networks":{"default":{"name":"x_default","ipam":{}}},"x-common":{}}`)
	if err := s.Check(dir, "web"); err != nil {
		t.Fatal(err)
	}
	if s.WebPort("web") != 8080 {
		t.Fatalf("web port %d", s.WebPort("web"))
	}
}

func TestCheckRefuses(t *testing.T) {
	dir := t.TempDir()
	_ = os.Symlink("/etc", filepath.Join(dir, "etc"))
	cases := map[string]string{
		"privileged":   `{"web":{"image":"a","privileged":true}}`,
		"host network": `{"web":{"image":"a","network_mode":"host"}}`,
		"pid":          `{"web":{"image":"a","pid":"host"}}`,
		"cap_add":      `{"web":{"image":"a","cap_add":["SYS_ADMIN"]}}`,
		"devices":      `{"web":{"image":"a","devices":["/dev/sda"]}}`,
		"security_opt": `{"web":{"image":"a","security_opt":["seccomp=unconfined"]}}`,
		"bind mount":   `{"web":{"image":"a","volumes":[{"type":"bind","source":"/","target":"/host"}]}}`,
		"docker sock":  `{"web":{"image":"a","volumes":[{"type":"bind","source":"/var/run/docker.sock","target":"/s"}]}}`,
		"volumes_from": `{"web":{"image":"a","volumes_from":["db"]}}`,
		"sysctls":      `{"web":{"image":"a","sysctls":{"net.ipv4.ip_forward":"1"}}}`,
		"git context":  `{"web":{"build":{"context":"https://github.com/a/b.git"}}}`,
		"outside":      `{"web":{"build":{"context":"/etc"}}}`,
		"link out":     `{"web":{"build":{"context":"` + dir + `/etc"}}}`,
		"build secret": `{"web":{"build":{"context":"` + dir + `","secrets":["s"]}}}`,
		"extra ctx":    `{"web":{"build":{"context":"` + dir + `","additional_contexts":{"h":"/"}}}}`,
		"scale":        `{"web":{"image":"a","scale":3}}`,
		"placement":    `{"web":{"image":"a","deploy":{"placement":{}}}}`,
		"syslog":       `{"web":{"image":"a","logging":{"driver":"syslog"}}}`,
		"no image":     `{"web":{"command":["x"]}}`,
		"no web":       `{"api":{"image":"a"}}`,
	}
	for what, services := range cases {
		s := spec(t, `{"services":`+services+`}`)
		if err := s.Check(dir, "web"); err == nil {
			t.Errorf("%s: accepted", what)
		}
	}
	vol := spec(t, `{"services":{"web":{"image":"a"}},"volumes":{"d":{"driver_opts":{"device":"/"}}}}`)
	if vol.Check(dir, "web") == nil {
		t.Error("volume driver options accepted")
	}
	ext := spec(t, `{"services":{"web":{"image":"a"}},"volumes":{"d":{"external":true,"name":"ra-vol-other-data"}}}`)
	if ext.Check(dir, "web") == nil {
		t.Error("external volume accepted")
	}
	top := spec(t, `{"services":{"web":{"image":"a"}},"secrets":{}}`)
	if top.Check(dir, "web") == nil {
		t.Error("top-level secrets accepted")
	}
}

func TestRewrite(t *testing.T) {
	s := spec(t, `{"name":"x","services":{
		"web":{"image":"rootadmin/shop-web:5","ports":[{"target":3000,"published":"80"}],"container_name":"fixed",
			"build":{"context":"/tmp"},"networks":{"back":null},"environment":{"A":"1"}},
		"db":{"image":"postgres@sha256:abc","restart":"always","deploy":{"resources":{"limits":{"memory":"8G"}}},
			"volumes":[{"type":"volume","source":"pg_data","target":"/var/lib/postgresql"}]}},
		"volumes":{"pg_data":{"name":"x_pg_data"}},"networks":{"back":{}}}`)
	out := s.Rewrite(Options{Project: "ra-shop-ab12", Slug: "shop", Web: "web", Port: 21000, ContainerPort: 3000,
		Network: "ra-net-0123456789abcdef", Slice: "ra-tenant-0123456789abcdef.slice",
		Env: map[string]string{"PRICE": "$5", "A": "2"}, MemoryMB: 512, CPUs: 1})
	raw, _ := json.Marshal(out)
	var got struct {
		Name     string
		Services map[string]map[string]any
		Networks map[string]map[string]any
		Volumes  map[string]map[string]any
	}
	_ = json.Unmarshal(raw, &got)
	web, db := got.Services["web"], got.Services["db"]
	if got.Name != "ra-shop-ab12" || web["container_name"] != nil || web["build"] != nil || db["deploy"] != nil {
		t.Fatalf("not cleaned: %s", raw)
	}
	ports := web["ports"].([]any)
	if len(ports) != 1 || ports[0].(map[string]any)["host_ip"] != "127.0.0.1" || ports[0].(map[string]any)["published"] != "21000" {
		t.Fatalf("ports: %v", ports)
	}
	if db["ports"] != nil {
		t.Fatal("db published a port")
	}
	if _, ok := web["networks"].(map[string]any)["edge"]; !ok {
		t.Fatal("web not on the customer network")
	}
	if _, ok := db["networks"].(map[string]any)["edge"]; ok {
		t.Fatal("db joined the customer network")
	}
	if _, ok := web["networks"].(map[string]any)["back"]; ok {
		t.Fatal("kept the stack's own network")
	}
	for _, svc := range []map[string]any{web, db} {
		if svc["cgroup_parent"] != "ra-tenant-0123456789abcdef.slice" || svc["mem_limit"] != "512m" ||
			svc["security_opt"].([]any)[0] != "no-new-privileges:true" || svc["pids_limit"] != float64(512) {
			t.Fatalf("limits: %v", svc)
		}
		env := svc["environment"].(map[string]any)
		if env["PRICE"] != "$$5" || env["A"] != "2" {
			t.Fatalf("env: %v", env)
		}
	}
	if db["restart"] != "always" || web["restart"] != "unless-stopped" {
		t.Fatal("restart")
	}
	if got.Networks["edge"]["name"] != "ra-net-0123456789abcdef" || got.Networks["edge"]["external"] != true {
		t.Fatalf("networks: %v", got.Networks)
	}
	if v := got.Volumes["pg_data"]; v["name"] != "ra-vol-shop-pg-data" || v["external"] != true {
		t.Fatalf("volumes: %v", got.Volumes)
	}
	if strings.Join(s.Volumes("shop"), ",") != "ra-vol-shop-pg-data" {
		t.Fatal(s.Volumes("shop"))
	}
}
