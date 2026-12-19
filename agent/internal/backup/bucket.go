package backup

import (
	"archive/tar"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/coderog-software/rootadmin/agent/internal/container"
)

// Storage add-ons (Garage) are backed up as a tar stream of every object in
// the bucket: one entry per object, named by its key, with the content type
// kept in a PAX record. The tar then goes through the same gzip and
// encryption as a database dump.

const paxContentType = "RAB.content_type"

// maxObjects caps a bucket backup, so a runaway bucket cannot fill the disk
// of the restore side with millions of tiny entries.
const maxObjects = 5_000_000

func validKey(k string) bool {
	return k != "" && len(k) <= 1024 && utf8.ValidString(k) && !strings.ContainsRune(k, 0)
}

func cleanType(ct string) string {
	if ct == "" || len(ct) > 200 {
		return ""
	}
	if _, _, err := mime.ParseMediaType(ct); err != nil {
		return ""
	}
	return ct
}

// dumpBucket writes every object of the bucket to w as a tar stream.
func dumpBucket(ctx context.Context, s *S3, w io.Writer, log io.Writer) (int, error) {
	tw := tar.NewWriter(w)
	count := 0
	err := s.List(ctx, func(o Object) error {
		if !validKey(o.Key) {
			return fmt.Errorf("object key %q cannot be backed up", clipText(o.Key, 80))
		}
		if count++; count > maxObjects {
			return fmt.Errorf("bucket has more than %d objects", maxObjects)
		}
		res, err := s.do(ctx, http.MethodGet, o.Key, nil, nil, nil)
		if err != nil {
			return err
		}
		if res.StatusCode == http.StatusNotFound {
			// Deleted since the listing: skip it.
			res.Body.Close()
			count--
			return nil
		}
		if res.StatusCode != http.StatusOK {
			return s3Error(res)
		}
		defer res.Body.Close()
		size := res.ContentLength
		if size < 0 {
			size = o.Size // chunked answer: trust the listing, tar checks it
		}
		hdr := &tar.Header{
			Name: o.Key, Mode: 0o600, Size: size, Typeflag: tar.TypeReg,
			ModTime: time.Unix(0, 0), Format: tar.FormatPAX,
		}
		if ct := cleanType(res.Header.Get("Content-Type")); ct != "" {
			hdr.PAXRecords = map[string]string{paxContentType: ct}
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return err
		}
		n, err := io.Copy(tw, io.LimitReader(res.Body, size+1))
		if err == nil && n != size {
			err = fmt.Errorf("got %d of %d bytes (changed while backing up?)", n, size)
		}
		if err != nil {
			return fmt.Errorf("reading %q: %w", clipText(o.Key, 80), err)
		}
		if count%1000 == 0 {
			fmt.Fprintf(log, "    %d objects\n", count)
		}
		return nil
	})
	if err != nil {
		return count, err
	}
	return count, tw.Close()
}

// restoreBucket makes the bucket hold exactly the objects in the tar stream:
// every object is written back, then objects that are not in the backup are
// deleted. Objects are written before anything is deleted.
func restoreBucket(ctx context.Context, s *S3, r io.Reader, log io.Writer) (int, error) {
	before := map[string]bool{}
	if err := s.List(ctx, func(o Object) error {
		if len(before) >= maxObjects {
			return fmt.Errorf("bucket has more than %d objects", maxObjects)
		}
		before[o.Key] = true
		return nil
	}); err != nil {
		return 0, err
	}
	tr := tar.NewReader(r)
	seen := map[string]bool{}
	small := s.partSize()
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return len(seen), fmt.Errorf("backup is damaged: %w", err)
		}
		if hdr.Typeflag != tar.TypeReg || !validKey(hdr.Name) || hdr.Size < 0 {
			return len(seen), fmt.Errorf("backup has an invalid entry %q", clipText(hdr.Name, 80))
		}
		if seen[hdr.Name] {
			return len(seen), fmt.Errorf("backup has %q twice", clipText(hdr.Name, 80))
		}
		ct := cleanType(hdr.PAXRecords[paxContentType])
		if hdr.Size <= int64(small) {
			body := make([]byte, hdr.Size)
			if _, err := io.ReadFull(tr, body); err != nil {
				return len(seen), fmt.Errorf("backup is damaged: %w", err)
			}
			err = s.PutBytes(ctx, hdr.Name, body, ct)
		} else {
			err = s.PutObject(ctx, hdr.Name, io.LimitReader(tr, hdr.Size), ct)
		}
		if err != nil {
			return len(seen), fmt.Errorf("writing %q: %w", clipText(hdr.Name, 80), err)
		}
		seen[hdr.Name] = true
		if len(seen)%1000 == 0 {
			fmt.Fprintf(log, "    %d objects written\n", len(seen))
		}
	}
	removed := 0
	for k := range before {
		if seen[k] {
			continue
		}
		if err := s.Delete(ctx, k); err != nil {
			return len(seen), fmt.Errorf("removing %q: %w", clipText(k, 80), err)
		}
		removed++
	}
	fmt.Fprintf(log, "    %d objects written, %d removed that were not in the backup\n", len(seen), removed)
	return len(seen), nil
}

// sourceS3 points the add-on's own credentials at its container address.
func (m *Manager) sourceS3(ctx context.Context, a Args) (*S3, error) {
	if a.Source == nil {
		return nil, errors.New("storage credentials are missing")
	}
	var out bytes.Buffer
	if a.Source.Endpoint != "" {
		return nil, errors.New("the storage endpoint is set by the agent")
	}
	format := `{{with index .NetworkSettings.Networks "` + container.Network + `"}}{{.IPAddress}}{{end}}`
	if stderr, err := m.Pipe(ctx, nil, &out, "docker", "inspect", "--format", format, "--", a.Addon); err != nil {
		return nil, fmt.Errorf("could not find %s: %s", a.Addon, clipText(stderr, 200))
	}
	ip := strings.TrimSpace(out.String())
	if ip == "" {
		return nil, fmt.Errorf("%s is not running", a.Addon)
	}
	endpoint := "http://" + ip + ":3900"
	if m.sourceURL != "" {
		endpoint = m.sourceURL
	}
	src := &S3{
		Endpoint: endpoint, Region: a.Source.Region, Bucket: a.Source.Bucket,
		AccessKey: a.Source.AccessKey, SecretKey: a.Source.SecretKey,
		Client: a.Source.Client, PartSize: a.Source.PartSize,
	}
	if err := src.Validate(); err != nil {
		return nil, err
	}
	if t := a.Target.S3; t != nil && strings.TrimRight(t.Endpoint, "/") == src.Endpoint && t.Bucket == src.Bucket {
		return nil, errors.New("a bucket cannot be backed up into itself")
	}
	return src, nil
}
