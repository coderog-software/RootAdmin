package backup

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"io"
	"net/http/httptest"
	"strings"
	"testing"
)

func bucketArgs(k []byte, target Target) Args {
	return Args{ID: testID, Addon: "ra-addon-media", Kind: "s3", Target: target,
		Object: "media/20261212-1530-" + testID + ".rab", Key: base64.StdEncoding.EncodeToString(k),
		Source: &S3{Region: "garage", Bucket: "media", AccessKey: "AKIDTEST", SecretKey: "secret-key-123", PartSize: 64 * 1024}}
}

func TestBucketBackupAndRestore(t *testing.T) {
	f := &fakeS3{objects: map[string][]byte{}, parts: map[string][]byte{}, types: map[string]string{}, pageSize: 2}
	srv := httptest.NewServer(f)
	defer srv.Close()
	big := make([]byte, 200*1024) // larger than the part size: multipart on restore
	_, _ = rand.Read(big)
	f.objects["/media/a.txt"] = []byte("hello")
	f.types["/media/a.txt"] = "text/plain"
	f.objects["/media/img/cat & dog.png"] = []byte{0x89, 'P', 'N', 'G'}
	f.types["/media/img/cat & dog.png"] = "image/png"
	f.objects["/media/big.bin"] = big
	f.objects["/media/empty"] = []byte{}
	f.objects["/other/x"] = []byte("not this bucket")

	p := &fakePipe{}
	m := &Manager{Pipe: p.run, Dir: t.TempDir(), sourceURL: srv.URL}
	a := bucketArgs(key(t), Target{Kind: "local"})
	var log bytes.Buffer
	out, err := m.Create(context.Background(), a, &log)
	if err != nil {
		t.Fatalf("%v\n%s", err, log.String())
	}
	if !strings.Contains(log.String(), "Read 4 objects from media") || out["dumpBytes"].(int64) < int64(len(big)) {
		t.Fatalf("out = %v\n%s", out, log.String())
	}
	if strings.Join(p.calls[0][:2], " ") != "docker inspect" || p.calls[0][len(p.calls[0])-1] != "ra-addon-media" {
		t.Fatalf("inspect call = %v", p.calls[0])
	}

	// Change the bucket, then restore: it must match the backup exactly.
	f.objects["/media/a.txt"] = []byte("changed")
	f.objects["/media/new.txt"] = []byte("added later")
	delete(f.objects, "/media/big.bin")
	delete(f.parts, "/media/big.bin")
	log.Reset()
	if _, err := m.Restore(context.Background(), a, &log); err != nil {
		t.Fatalf("%v\n%s", err, log.String())
	}
	if string(f.objects["/media/a.txt"]) != "hello" || f.types["/media/a.txt"] != "text/plain" {
		t.Fatalf("a.txt = %q %q", f.objects["/media/a.txt"], f.types["/media/a.txt"])
	}
	if !bytes.Equal(f.objects["/media/big.bin"], big) {
		t.Fatal("big.bin not restored")
	}
	if f.types["/media/img/cat & dog.png"] != "image/png" || len(f.objects["/media/img/cat & dog.png"]) != 4 {
		t.Fatal("png not restored with its type")
	}
	if _, ok := f.objects["/media/empty"]; !ok {
		t.Fatal("empty object not restored")
	}
	if _, ok := f.objects["/media/new.txt"]; ok {
		t.Fatal("object added after the backup was kept")
	}
	if string(f.objects["/other/x"]) != "not this bucket" {
		t.Fatal("another bucket was touched")
	}
	if !strings.Contains(log.String(), "4 objects written, 1 removed") {
		t.Fatal(log.String())
	}
}

func TestBucketArgs(t *testing.T) {
	m := &Manager{Pipe: (&fakePipe{}).run, Dir: t.TempDir()}
	a := bucketArgs(key(t), Target{Kind: "local"})
	a.Source.Endpoint = "http://203.0.113.9:3900"
	if _, err := m.Create(context.Background(), a, io.Discard); err == nil || !strings.Contains(err.Error(), "set by the agent") {
		t.Fatalf("err = %v", err)
	}
	b := args(key(t), Target{Kind: "local"})
	b.Source = &S3{Bucket: "media"}
	if _, err := m.Create(context.Background(), b, io.Discard); err == nil {
		t.Fatal("credentials accepted for a database add-on")
	}
	c := bucketArgs(key(t), Target{Kind: "local"})
	c.Source = nil
	if _, err := m.Create(context.Background(), c, io.Discard); err == nil {
		t.Fatal("storage backup without credentials accepted")
	}
}

func TestBucketNotIntoItself(t *testing.T) {
	m := &Manager{Pipe: (&fakePipe{}).run, Dir: t.TempDir(), sourceURL: "http://127.0.0.1:3900"}
	target := s3Target("http://127.0.0.1:3900")
	target.S3.Bucket = "media"
	if _, err := m.Create(context.Background(), bucketArgs(key(t), target), io.Discard); err == nil || !strings.Contains(err.Error(), "into itself") {
		t.Fatalf("err = %v", err)
	}
}
