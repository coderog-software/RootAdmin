package container

import (
	"context"
	"io"
	"strings"
	"testing"
)

func app() RunArgs {
	return RunArgs{
		Name: "ra-blog-prod-1", App: "wordpress", Port: 20002, ContainerPort: 80,
		Volumes: []Volume{{Name: "ra-vol-blog-data", Path: "/var/www/html"}},
	}
}

func TestAppValidate(t *testing.T) {
	a := app()
	if err := a.Validate(); err != nil {
		t.Fatal(err)
	}
	if a.Image != Apps["wordpress"].Image {
		t.Fatalf("image %q not taken from the allow-list", a.Image)
	}
	bad := []func(*RunArgs){
		func(a *RunArgs) { a.App = "anything" },
		func(a *RunArgs) { a.Image = "docker.io/library/alpine:3" },
		func(a *RunArgs) { a.Volumes[0].Path = "/" },
		func(a *RunArgs) { a.Volumes[0].Path = "/etc" },
		func(a *RunArgs) { a.Volumes[0].Name = "/var/run/docker.sock" },
		func(a *RunArgs) { a.Volumes[0].Name = "ra-vol-x,target=/etc" },
		func(a *RunArgs) { a.Volumes = append(a.Volumes, a.Volumes[0]) },
		func(a *RunArgs) { a.Command = []string{"sh"} },
	}
	for i, f := range bad {
		a := app()
		f(&a)
		if err := a.Validate(); err == nil {
			t.Errorf("case %d should fail: %+v", i, a)
		}
	}
	// Volumes are only for catalogue apps.
	b := good()
	b.Volumes = []Volume{{Name: "ra-vol-x", Path: "/data"}}
	if err := b.Validate(); err == nil {
		t.Error("a built image must not get volumes")
	}
}

func TestAppRunPullsAndMountsNamedVolume(t *testing.T) {
	f := &fake{running: "true"}
	m := &Manager{Exec: f.exec, EnvDir: t.TempDir(), Dial: func(context.Context, string) error { return nil }}
	if _, err := m.Run(context.Background(), app(), io.Discard); err != nil {
		t.Fatal(err)
	}
	var pulled, ran bool
	for _, c := range f.calls {
		line := strings.Join(c, " ")
		if c[1] == "pull" {
			pulled = strings.HasSuffix(line, Apps["wordpress"].Image)
		}
		if c[1] == "run" {
			ran = true
			if !strings.Contains(line, "--mount type=volume,source=ra-vol-blog-data,target=/var/www/html") {
				t.Errorf("no volume mount: %s", line)
			}
			if !strings.HasSuffix(line, "-- "+Apps["wordpress"].Image) {
				t.Errorf("wrong image: %s", line)
			}
			if strings.Contains(line, "type=bind") || strings.Contains(line, " -v ") {
				t.Errorf("host paths must never be mounted: %s", line)
			}
		}
	}
	if !pulled || !ran {
		t.Fatalf("pulled=%v ran=%v calls=%v", pulled, ran, f.calls)
	}
}
