package backup

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
)

func key(t *testing.T) []byte {
	t.Helper()
	k := make([]byte, 32)
	_, _ = rand.Read(k)
	return k
}

func TestEncryptRoundTrip(t *testing.T) {
	k := key(t)
	for _, size := range []int{0, 1, chunkSize - 1, chunkSize, chunkSize + 1, 3*chunkSize + 17} {
		plain := make([]byte, size)
		_, _ = rand.Read(plain)
		var enc bytes.Buffer
		if err := Encrypt(&enc, bytes.NewReader(plain), k); err != nil {
			t.Fatal(err)
		}
		r, err := Decrypt(bytes.NewReader(enc.Bytes()), k)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(r)
		if err != nil || !bytes.Equal(got, plain) {
			t.Fatalf("size %d: round trip failed: %v", size, err)
		}
	}
}

func TestDecryptRejectsTampering(t *testing.T) {
	k := key(t)
	plain := bytes.Repeat([]byte("secret rows "), 20000) // several chunks
	var enc bytes.Buffer
	if err := Encrypt(&enc, bytes.NewReader(plain), k); err != nil {
		t.Fatal(err)
	}
	b := enc.Bytes()
	if bytes.Contains(b, []byte("secret rows")) {
		t.Fatal("plaintext visible in the backup file")
	}
	read := func(data, k []byte) error {
		r, err := Decrypt(bytes.NewReader(data), k)
		if err != nil {
			return err
		}
		_, err = io.ReadAll(r)
		return err
	}
	flipped := bytes.Clone(b)
	flipped[len(flipped)/2] ^= 1
	cases := map[string][]byte{
		"flipped bit":     flipped,
		"cut short":       b[:len(b)-chunkSize/2],
		"last chunk lost": b[:len(magic)+saltSize+4+chunkSize+16],
		"trailing data":   append(bytes.Clone(b), 'x'),
	}
	for name, data := range cases {
		if err := read(data, k); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	if err := read(b, key(t)); err == nil {
		t.Error("wrong key: expected an error")
	}
}

// fakeS3 stores objects and multipart uploads in memory.
type fakeS3 struct {
	mu      sync.Mutex
	objects map[string][]byte
	parts   map[string][]byte
	types   map[string]string
	calls   []string
	// pageSize for bucket listings (default 1000).
	pageSize int
}

func (f *fakeS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 Credential=AKIDTEST/") {
		http.Error(w, "<Error><Code>AccessDenied</Code></Error>", 403)
		return
	}
	body, _ := io.ReadAll(r.Body)
	q := r.URL.Query()
	f.calls = append(f.calls, r.Method+" "+r.URL.Path+" "+r.URL.RawQuery)
	switch {
	case r.Method == "POST" && q.Has("uploads"):
		_, _ = io.WriteString(w, `<InitiateMultipartUploadResult><UploadId>u1</UploadId></InitiateMultipartUploadResult>`)
	case r.Method == "PUT" && q.Get("uploadId") == "u1":
		f.parts[r.URL.Path] = append(f.parts[r.URL.Path], body...)
		w.Header().Set("ETag", `"etag"`)
	case r.Method == "POST" && q.Get("uploadId") == "u1":
		f.objects[r.URL.Path] = f.parts[r.URL.Path]
		_, _ = io.WriteString(w, `<CompleteMultipartUploadResult/>`)
	case r.Method == "PUT":
		f.objects[r.URL.Path] = body
		if f.types != nil {
			f.types[r.URL.Path] = r.Header.Get("Content-Type")
		}
	case r.Method == "GET" && q.Get("list-type") == "2":
		f.list(w, r.URL.Path+"/", q.Get("continuation-token"))
	case r.Method == "GET":
		b, ok := f.objects[r.URL.Path]
		if !ok {
			http.Error(w, "<Error><Code>NoSuchKey</Code></Error>", 404)
			return
		}
		if ct := f.types[r.URL.Path]; ct != "" {
			w.Header().Set("Content-Type", ct)
		}
		_, _ = w.Write(b)
	case r.Method == "DELETE":
		delete(f.objects, r.URL.Path)
		w.WriteHeader(204)
	}
}

func (f *fakeS3) list(w http.ResponseWriter, prefix, after string) {
	var keys []string
	for k := range f.objects {
		if strings.HasPrefix(k, prefix) && k[len(prefix):] > after {
			keys = append(keys, k[len(prefix):])
		}
	}
	sort.Strings(keys)
	size := f.pageSize
	if size == 0 {
		size = 1000
	}
	var b strings.Builder
	b.WriteString("<ListBucketResult>")
	truncated := len(keys) > size
	if truncated {
		keys = keys[:size]
	}
	for _, k := range keys {
		b.WriteString("<Contents><Key>")
		_ = xml.EscapeText(&b, []byte(k))
		fmt.Fprintf(&b, "</Key><Size>%d</Size></Contents>", len(f.objects[prefix+k]))
	}
	if truncated {
		b.WriteString("<IsTruncated>true</IsTruncated><NextContinuationToken>")
		_ = xml.EscapeText(&b, []byte(keys[len(keys)-1]))
		b.WriteString("</NextContinuationToken>")
	}
	b.WriteString("</ListBucketResult>")
	_, _ = io.WriteString(w, b.String())
}

func s3Target(url string) Target {
	return Target{Kind: "s3", Prefix: "rootadmin/", S3: &S3{
		Endpoint: url, Region: "auto", Bucket: "backups", AccessKey: "AKIDTEST", SecretKey: "secret-key-123",
		PartSize: 100 * 1024,
	}}
}

func TestS3MultipartPutGetDelete(t *testing.T) {
	f := &fakeS3{objects: map[string][]byte{}, parts: map[string][]byte{}}
	srv := httptest.NewServer(f)
	defer srv.Close()
	s := s3Target(srv.URL).S3
	data := make([]byte, 250*1024)
	_, _ = rand.Read(data)
	if err := s.Put(context.Background(), "a/b.rab", bytes.NewReader(data)); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(f.objects["/backups/a/b.rab"], data) {
		t.Fatal("object differs")
	}
	if n := strings.Count(strings.Join(f.calls, "\n"), "partNumber="); n != 3 {
		t.Fatalf("parts = %d, calls %v", n, f.calls)
	}
	r, err := s.Get(context.Background(), "a/b.rab")
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(r)
	r.Close()
	if !bytes.Equal(got, data) {
		t.Fatal("get differs")
	}
	if err := s.Delete(context.Background(), "a/b.rab"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(context.Background(), "a/b.rab"); err == nil || !strings.Contains(err.Error(), "NoSuchKey") {
		t.Fatalf("get after delete: %v", err)
	}
	// Small objects are a single PUT.
	f.calls = nil
	if err := s.Put(context.Background(), "small.rab", strings.NewReader("hi")); err != nil {
		t.Fatal(err)
	}
	if len(f.calls) != 1 || !strings.HasPrefix(f.calls[0], "PUT /backups/small.rab") {
		t.Fatalf("calls = %v", f.calls)
	}
}

func TestS3Validate(t *testing.T) {
	good := S3{Endpoint: "https://s3.eu.example.com", Region: "eu-west-1", Bucket: "my-backups", AccessKey: "AKID1234", SecretKey: "abcdefghij"}
	if err := good.Validate(); err != nil {
		t.Fatal(err)
	}
	for name, mut := range map[string]func(*S3){
		"http public":  func(s *S3) { s.Endpoint = "http://s3.example.com" },
		"userinfo":     func(s *S3) { s.Endpoint = "https://u:p@s3.example.com" },
		"path":         func(s *S3) { s.Endpoint = "https://s3.example.com/x" },
		"bucket":       func(s *S3) { s.Bucket = "Bad_Bucket" },
		"region":       func(s *S3) { s.Region = "eu west" },
		"short secret": func(s *S3) { s.SecretKey = "x" },
	} {
		s := good
		mut(&s)
		if s.Validate() == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	private := good
	private.Endpoint = "http://172.18.0.5:3900"
	if err := private.Validate(); err != nil {
		t.Errorf("http to a private IP should be allowed: %v", err)
	}
}

// fakePipe plays docker: "exec ... sh -c <dump>" writes dump data, "exec -i"
// records what it is fed.
type fakePipe struct {
	dump     []byte
	fail     bool
	restored []byte
	calls    [][]string
}

func (p *fakePipe) run(_ context.Context, stdin io.Reader, stdout io.Writer, name string, args ...string) (string, error) {
	p.calls = append(p.calls, append([]string{name}, args...))
	if args[0] == "inspect" {
		_, err := io.WriteString(stdout, "127.0.0.1\n")
		return "", err
	}
	if p.fail {
		return "pg_dump: error: connection refused", errors.New("exit status 1")
	}
	if args[1] == "-i" {
		p.restored, _ = io.ReadAll(stdin)
		return "", nil
	}
	_, err := stdout.Write(p.dump)
	return "", err
}

const testID = "0b8e4a8e-9d2f-4c1e-8a57-1f2b3c4d5e6f"

func args(k []byte, target Target) Args {
	return Args{ID: testID, Addon: "ra-addon-shop-db", Kind: "postgres", Target: target,
		Object: "shop-db/20261212-1530-" + testID + ".rab", Key: base64.StdEncoding.EncodeToString(k)}
}

func TestCreateAndRestoreLocal(t *testing.T) {
	dir := t.TempDir()
	p := &fakePipe{dump: bytes.Repeat([]byte("COPY public.orders FROM stdin;\n"), 5000)}
	m := &Manager{Pipe: p.run, Dir: dir}
	a := args(key(t), Target{Kind: "local"})
	var log bytes.Buffer
	out, err := m.Create(context.Background(), a, &log)
	if err != nil {
		t.Fatalf("%v\n%s", err, log.String())
	}
	if out["dumpBytes"].(int64) != int64(len(p.dump)) || out["sizeBytes"].(int64) >= int64(len(p.dump)) {
		t.Fatalf("out = %v (expected compression)", out)
	}
	if strings.Join(p.calls[0][:5], " ") != "docker exec -- ra-addon-shop-db sh" || !strings.Contains(p.calls[0][6], "pg_dump") {
		t.Fatalf("dump call = %v", p.calls[0])
	}
	file := filepath.Join(dir, "store", "shop-db", "20261212-1530-"+testID+".rab")
	st, err := os.Stat(file)
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("stored file: %v %v", st, err)
	}
	if _, err := m.Restore(context.Background(), a, &log); err != nil {
		t.Fatalf("%v\n%s", err, log.String())
	}
	if !bytes.Equal(p.restored, p.dump) {
		t.Fatal("restore was not fed the original dump")
	}
	if !strings.Contains(strings.Join(p.calls[1], " "), "pg_restore --clean") {
		t.Fatalf("restore call = %v", p.calls[1])
	}
	// A damaged file never reaches the database.
	b, _ := os.ReadFile(file)
	b[len(b)-20] ^= 1
	_ = os.WriteFile(file, b, 0o600)
	p.restored = nil
	if _, err := m.Restore(context.Background(), a, &log); err == nil || p.restored != nil {
		t.Fatalf("damaged restore: err=%v fed=%d bytes", err, len(p.restored))
	}
	if _, err := m.Delete(context.Background(), a); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("file not deleted")
	}
	entries, _ := os.ReadDir(filepath.Join(dir, "restore"))
	if len(entries) != 0 {
		t.Fatal("temporary restore file left behind")
	}
}

func TestCreateToS3AndFailures(t *testing.T) {
	f := &fakeS3{objects: map[string][]byte{}, parts: map[string][]byte{}}
	srv := httptest.NewServer(f)
	defer srv.Close()
	p := &fakePipe{dump: make([]byte, 300*1024)}
	_, _ = rand.Read(p.dump) // incompressible, so it needs several parts
	m := &Manager{Pipe: p.run, Dir: t.TempDir()}
	a := args(key(t), s3Target(srv.URL))
	if _, err := m.Create(context.Background(), a, io.Discard); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.objects["/backups/rootadmin/shop-db/20261212-1530-"+testID+".rab"]; !ok {
		t.Fatalf("objects = %v", f.calls)
	}
	if _, err := m.Restore(context.Background(), a, io.Discard); err != nil || !bytes.Equal(p.restored, p.dump) {
		t.Fatalf("restore from S3: %v", err)
	}

	// A failing dump must not leave a backup behind.
	f.objects = map[string][]byte{}
	f.parts = map[string][]byte{}
	p.fail = true
	_, err := m.Create(context.Background(), a, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("err = %v", err)
	}
	if len(f.objects) != 0 {
		t.Fatal("a failed dump was stored")
	}
}

func TestArgsValidation(t *testing.T) {
	m := &Manager{Pipe: (&fakePipe{}).run, Dir: t.TempDir()}
	base := args(key(t), Target{Kind: "local"})
	for name, mut := range map[string]func(*Args){
		"traversal":    func(a *Args) { a.Object = "../../etc/passwd.rab" },
		"bad addon":    func(a *Args) { a.Addon = "postgres" },
		"s3 add-on":    func(a *Args) { a.Kind = "s3" },
		"short key":    func(a *Args) { a.Key = base64.StdEncoding.EncodeToString([]byte("short")) },
		"bad target":   func(a *Args) { a.Target = Target{Kind: "ftp"} },
		"bad prefix":   func(a *Args) { a.Target.Prefix = "../" },
		"bad id":       func(a *Args) { a.ID = "x" },
		"no extension": func(a *Args) { a.Object = "shop-db/x" },
	} {
		a := base
		mut(&a)
		if _, err := m.Create(context.Background(), a, io.Discard); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}
