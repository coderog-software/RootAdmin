package jobs

import (
	"context"
	"strings"
	"testing"

	"github.com/coderog-software/rootadmin/agent/internal/config"
)

func TestPanelUpdateOnlyOnThePanelHost(t *testing.T) {
	r, calls := runner()
	r.Version = "v0.1.0"
	for _, j := range []Job{
		{Kind: "panel.update", Args: []byte(`{"version":"0.2.0"}`)},
		{Kind: "panel.channel", Args: []byte(`{"channel":"beta"}`)},
		{Kind: "agent.update", Args: []byte(`{"version":"0.2.0"}`)},
	} {
		if _, err := r.Run(context.Background(), j); err == nil {
			t.Fatalf("%s must be refused", j.Kind)
		}
	}
	r.PanelHost = true
	for _, args := range []string{`{"version":"0.0.9"}`, `{"version":"0.1.0"}`, `{"version":"0.2.0 --x"}`, `{"version":"--help"}`, `{"version":"0.2.0","url":"https://evil"}`} {
		if _, err := r.Run(context.Background(), Job{Kind: "panel.update", Args: []byte(args)}); err == nil {
			t.Fatalf("%s must be refused", args)
		}
	}
	if _, err := r.Run(context.Background(), Job{Kind: "panel.channel", Args: []byte(`{"channel":"--version"}`)}); err == nil {
		t.Fatal("unknown channel accepted")
	}
	if len(*calls) != 0 {
		t.Fatalf("nothing may run: %v", *calls)
	}
}

func TestPanelUpdateRunsOutsideTheAgent(t *testing.T) {
	r, calls := runner()
	r.Version, r.PanelHost = "v0.1.0", true
	r.Config.Updates = &config.Updates{DownloadBase: "https://mirror.example.com/ra", ReleaseKeys: []string{"a", "b"}}
	if _, err := r.Run(context.Background(), Job{Kind: "panel.update", Args: []byte(`{"version":"0.2.0-beta.1"}`)}); err != nil {
		t.Fatal(err)
	}
	c := (*calls)[0]
	got := c.name + " " + strings.Join(c.args, " ")
	if c.name != "systemd-run" || !strings.HasSuffix(got, "--setenv=ROOTADMIN_DOWNLOAD_BASE=https://mirror.example.com/ra --setenv=ROOTADMIN_RELEASE_KEYS=a b -- /usr/local/sbin/rootadmin-update --version 0.2.0-beta.1") {
		t.Fatalf("ran %s", got)
	}
	if _, err := r.Run(context.Background(), Job{Kind: "panel.channel", Args: []byte(`{"channel":"stable"}`)}); err != nil {
		t.Fatal(err)
	}
	if c := (*calls)[1]; c.name != "/usr/local/sbin/rootadmin-update" || strings.Join(c.args, " ") != "--set-channel stable" {
		t.Fatalf("ran %v", c)
	}
}
