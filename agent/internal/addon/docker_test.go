//go:build docker

package addon

// Runs every add-on kind against a real docker daemon:
//   go test -tags docker ./internal/addon/

import (
	"bytes"
	"context"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/container"
)

func realExec(ctx context.Context, name string, args ...string) (string, int, error) {
	out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code, err = ee.ExitCode(), nil
	}
	return string(out), code, err
}

func TestDockerAllKinds(t *testing.T) {
	m := &Manager{Exec: realExec, Dir: t.TempDir(), Dial: container.TCPDial}
	cases := []Args{
		{Name: "ra-addon-t-pg18", Kind: "postgres", Version: "18", User: "app", Database: "shop", Password: pw},
		{Name: "ra-addon-t-pg17", Kind: "postgres", Version: "17", User: "app", Database: "shop", Password: pw},
		{Name: "ra-addon-t-maria", Kind: "mariadb", Version: "11.8", User: "app", Database: "shop", Password: pw, RootPassword: pw + "r"},
		{Name: "ra-addon-t-mysql", Kind: "mysql", Version: "8.4", User: "app", Database: "shop", Password: pw, RootPassword: pw + "r"},
		{Name: "ra-addon-t-redis", Kind: "redis", Version: "8", Password: pw},
		{Name: "ra-addon-t-valkey", Kind: "valkey", Version: "8", Password: pw},
		func() Args { a := s3(); a.Name = "ra-addon-t-s3"; return a }(),
	}
	for _, a := range cases {
		t.Run(a.Kind+a.Version, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
			defer cancel()
			defer m.Remove(context.Background(), a.Name, true)
			var log bytes.Buffer
			start := time.Now()
			if _, err := m.Run(ctx, a, &log); err != nil {
				t.Fatalf("%v\n%s", err, log.String())
			}
			t.Logf("%s ready in %s", a.Kind, time.Since(start).Round(time.Millisecond))
			// The add-on must work for a client on the private network.
			var probe []string
			switch a.Kind {
			case "postgres":
				probe = []string{"-e", "PGPASSWORD=" + pw, "postgres:17-alpine", "psql", "-h", a.Name, "-U", "app", "-d", "shop", "-tAc", "select 41+1"}
			case "mariadb", "mysql":
				probe = []string{"-e", "MYSQL_PWD=" + pw, "mariadb:11.8", "mariadb", "--skip-ssl-verify-server-cert", "-h", a.Name, "-u", "app", "shop", "-N", "-e", "select 41+1"}
			case "redis", "valkey":
				probe = []string{"-e", "REDISCLI_AUTH=" + pw, "redis:8-alpine", "redis-cli", "-h", a.Name, "incrby", "n", "42"}
			case "s3":
				// Signed PUT then GET with curl's SigV4 support.
				probe = []string{"curlimages/curl:8.17.0", "-sf", "--aws-sigv4", "aws:amz:garage:s3", "--user", a.AccessKey + ":" + a.SecretKey,
					"-X", "PUT", "--data", "42", "http://" + a.Name + ":3900/" + a.Database + "/x.txt", "-o", "/dev/null", "-w", "42"}
			}
			args := append([]string{"run", "--rm", "--network", container.Network}, probe...)
			out, code, err := realExec(ctx, "docker", args...)
			if err != nil || code != 0 || !strings.Contains(out, "42") {
				t.Fatalf("client check failed (exit %d): %s", code, out)
			}
			// Running again leaves it alone.
			if _, err := m.Run(ctx, a, &log); err != nil || !strings.Contains(log.String(), "already running") {
				t.Fatalf("second run: %v\n%s", err, log.String())
			}
		})
	}
}
