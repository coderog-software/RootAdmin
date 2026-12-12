//go:build docker

package backup

// Backs up and restores every supported add-on kind against a real docker
// daemon, storing the backups in a real Garage (S3) add-on:
//   go test -tags docker ./internal/backup/

import (
	"bytes"
	"context"
	"encoding/base64"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/coderog-software/rootadmin/agent/internal/addon"
	"github.com/coderog-software/rootadmin/agent/internal/container"
)

const pw = "c2VjcmV0c2VjcmV0c2VjcmV0c2Vj"

func realExec(ctx context.Context, name string, args ...string) (string, int, error) {
	out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
	code := 0
	if ee, ok := err.(*exec.ExitError); ok {
		code, err = ee.ExitCode(), nil
	}
	return string(out), code, err
}

func sh(t *testing.T, name, script string) string {
	t.Helper()
	out, code, err := realExec(context.Background(), "docker", "exec", name, "sh", "-c", script)
	if err != nil || code != 0 {
		t.Fatalf("%s: %s (exit %d): %s", name, script, code, out)
	}
	return strings.TrimSpace(out)
}

func TestDockerBackupRestore(t *testing.T) {
	ctx := context.Background()
	am := &addon.Manager{Exec: realExec, Dir: t.TempDir(), Dial: container.TCPDial}
	garage := addon.Args{Name: "ra-addon-t-bk-s3", Kind: "s3", Version: "2.2", Database: "backups",
		AccessKey: "GK0123456789abcdef01234567", SecretKey: strings.Repeat("ab", 32),
		AdminToken: pw, RPCSecret: strings.Repeat("cd", 32)}
	if _, err := am.Run(ctx, garage, &bytes.Buffer{}); err != nil {
		t.Fatal(err)
	}
	defer am.Remove(ctx, garage.Name, true)
	ip, _, _ := realExec(ctx, "docker", "inspect", "--format", `{{with index .NetworkSettings.Networks "rootadmin"}}{{.IPAddress}}{{end}}`, garage.Name)
	target := Target{Kind: "s3", Prefix: "rootadmin/", S3: &S3{Endpoint: "http://" + strings.TrimSpace(ip) + ":3900",
		Region: "garage", Bucket: "backups", AccessKey: garage.AccessKey, SecretKey: garage.SecretKey, PartSize: 5 << 20}}
	bm := &Manager{Pipe: SystemPipe, Exec: realExec, Dir: t.TempDir()}
	k := make([]byte, 32)
	k[0] = 7
	key := base64.StdEncoding.EncodeToString(k)

	if out, err := bm.Test(ctx, Args{ID: testID, Target: target, Object: "probe/test.rab"}); err != nil {
		t.Fatalf("target test: %v", err)
	} else {
		t.Logf("target test: %v", out)
	}

	type kind struct {
		args                addon.Args
		seed, check, mutate string
	}
	my := `MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N shop -e`
	maria := `MYSQL_PWD="$MARIADB_ROOT_PASSWORD" mariadb -uroot -N shop -e`
	cases := []kind{
		{addon.Args{Name: "ra-addon-t-bk-pg", Kind: "postgres", Version: "18", User: "app", Database: "shop", Password: pw},
			`psql -U app -d shop -c "create table t(v int); insert into t select generate_series(1,50000)"`,
			`psql -U app -d shop -tAc "select sum(v) from t"`, `psql -U app -d shop -c "drop table t"`},
		{addon.Args{Name: "ra-addon-t-bk-my", Kind: "mysql", Version: "8.4", User: "app", Database: "shop", Password: pw, RootPassword: pw + "r"},
			my + ` "create table t(v int); insert into t values (20),(22)"`, my + ` "select sum(v) from t"`, my + ` "drop table t"`},
		{addon.Args{Name: "ra-addon-t-bk-ma", Kind: "mariadb", Version: "11.8", User: "app", Database: "shop", Password: pw, RootPassword: pw + "r"},
			maria + ` "create table t(v int); insert into t values (20),(22)"`, maria + ` "select sum(v) from t"`, maria + ` "drop table t"`},
		{addon.Args{Name: "ra-addon-t-bk-redis", Kind: "redis", Version: "8", Password: pw},
			`REDISCLI_AUTH="$ADDON_PASSWORD" redis-cli set k 42`, `REDISCLI_AUTH="$ADDON_PASSWORD" redis-cli get k`, `REDISCLI_AUTH="$ADDON_PASSWORD" redis-cli flushall`},
		{addon.Args{Name: "ra-addon-t-bk-valkey", Kind: "valkey", Version: "8", Password: pw},
			`REDISCLI_AUTH="$ADDON_PASSWORD" valkey-cli set k 42`, `REDISCLI_AUTH="$ADDON_PASSWORD" valkey-cli get k`, `REDISCLI_AUTH="$ADDON_PASSWORD" valkey-cli flushall`},
	}
	for _, c := range cases {
		t.Run(c.args.Kind, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
			defer cancel()
			if _, err := am.Run(ctx, c.args, &bytes.Buffer{}); err != nil {
				t.Fatal(err)
			}
			defer am.Remove(context.Background(), c.args.Name, true)
			sh(t, c.args.Name, c.seed)
			want := sh(t, c.args.Name, c.check)
			a := Args{ID: testID, Addon: c.args.Name, Kind: c.args.Kind, Target: target, Key: key,
				Object: c.args.Kind + "/backup-" + testID + ".rab"}
			var log bytes.Buffer
			out, err := bm.Create(ctx, a, &log)
			if err != nil {
				t.Fatalf("backup: %v\n%s", err, log.String())
			}
			t.Logf("backup: %v", out)
			sh(t, c.args.Name, c.mutate)
			if _, err := bm.Restore(ctx, a, &log); err != nil {
				t.Fatalf("restore: %v\n%s", err, log.String())
			}
			// Redis and Valkey restart; wait for them to answer.
			var got string
			for i := 0; i < 60; i++ {
				o, code, _ := realExec(ctx, "docker", "exec", c.args.Name, "sh", "-c", c.check)
				got = strings.TrimSpace(o)
				if code == 0 && got == want {
					break
				}
				time.Sleep(time.Second)
			}
			if got != want {
				t.Fatalf("after restore got %q, want %q\n%s", got, want, log.String())
			}
			if _, err := bm.Delete(ctx, a); err != nil {
				t.Fatal(err)
			}
		})
	}
}
