package backup

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// S3 is a minimal S3 client (AWS Signature Version 4, path-style URLs) for
// any S3-compatible service: AWS, Cloudflare R2, Backblaze B2, Wasabi,
// Garage, MinIO. It only puts, gets and deletes objects, so the agent needs
// no SDK.
type S3 struct {
	Endpoint  string `json:"endpoint"`
	Region    string `json:"region"`
	Bucket    string `json:"bucket"`
	AccessKey string `json:"accessKey"`
	SecretKey string `json:"secretKey"`

	Client *http.Client     `json:"-"`
	Now    func() time.Time `json:"-"`
	// PartSize for multipart uploads. Default 16 MiB (so up to 160 GB).
	PartSize int `json:"-"`
}

var (
	s3BucketRe = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)
	s3RegionRe = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)
	s3KeyIDRe  = regexp.MustCompile(`^[A-Za-z0-9+/=_-]{3,128}$`)
)

// Validate checks the target. Plain http is only allowed to a private or
// loopback address (for example a Garage add-on), never over the internet.
func (s *S3) Validate() error {
	u, err := url.Parse(s.Endpoint)
	if err != nil || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" {
		return errors.New("S3 endpoint must be a URL like https://s3.example.com")
	}
	switch u.Scheme {
	case "https":
	case "http":
		ip, err := netip.ParseAddr(u.Hostname())
		if err != nil || !(ip.IsLoopback() || ip.IsPrivate()) {
			return errors.New("S3 endpoint must use https (http only for a private IP address)")
		}
	default:
		return errors.New("S3 endpoint must use https")
	}
	if !s3BucketRe.MatchString(s.Bucket) {
		return errors.New("invalid bucket name")
	}
	if !s3RegionRe.MatchString(s.Region) {
		return errors.New("invalid region")
	}
	if !s3KeyIDRe.MatchString(s.AccessKey) || len(s.SecretKey) < 8 || len(s.SecretKey) > 256 {
		return errors.New("invalid access key or secret")
	}
	return nil
}

func (s *S3) client() *http.Client {
	if s.Client != nil {
		return s.Client
	}
	return &http.Client{
		Timeout: 0, // uploads can be long; requests carry their own context
		Transport: &http.Transport{
			Proxy:                 nil,
			DialContext:           (&net.Dialer{Timeout: 15 * time.Second}).DialContext,
			TLSHandshakeTimeout:   15 * time.Second,
			ResponseHeaderTimeout: 2 * time.Minute,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func (s *S3) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

func (s *S3) partSize() int {
	if s.PartSize > 0 {
		return s.PartSize
	}
	return 16 << 20
}

// escape is S3's URI encoding (RFC 3986 unreserved characters kept).
func escape(v string, keepSlash bool) string {
	var b strings.Builder
	for _, c := range []byte(v) {
		switch {
		case c >= 'A' && c <= 'Z', c >= 'a' && c <= 'z', c >= '0' && c <= '9', c == '-', c == '_', c == '.', c == '~':
			b.WriteByte(c)
		case c == '/' && keepSlash:
			b.WriteByte(c)
		default:
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func hmacSHA(key []byte, data string) []byte {
	h := hmac.New(sha256.New, key)
	h.Write([]byte(data))
	return h.Sum(nil)
}

func sha256Hex(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// do sends one signed request. body may be nil.
func (s *S3) do(ctx context.Context, method, key string, query url.Values, body []byte, headers map[string]string) (*http.Response, error) {
	u, _ := url.Parse(strings.TrimRight(s.Endpoint, "/"))
	path := "/" + escape(s.Bucket, false)
	if key != "" {
		path += "/" + escape(key, true)
	}
	keys := make([]string, 0, len(query))
	for k := range query {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var qs []string
	for _, k := range keys {
		qs = append(qs, escape(k, false)+"="+escape(query.Get(k), false))
	}
	rawQuery := strings.Join(qs, "&")

	t := s.now()
	amzDate := t.Format("20060102T150405Z")
	day := t.Format("20060102")
	payload := sha256Hex(body)
	hdr := map[string]string{"host": u.Host, "x-amz-content-sha256": payload, "x-amz-date": amzDate}
	for k, v := range headers {
		hdr[strings.ToLower(k)] = v
	}
	names := make([]string, 0, len(hdr))
	for k := range hdr {
		names = append(names, k)
	}
	sort.Strings(names)
	var canonHdr strings.Builder
	for _, k := range names {
		canonHdr.WriteString(k + ":" + strings.TrimSpace(hdr[k]) + "\n")
	}
	signed := strings.Join(names, ";")
	canon := strings.Join([]string{method, path, rawQuery, canonHdr.String(), signed, payload}, "\n")
	scope := day + "/" + s.Region + "/s3/aws4_request"
	toSign := "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + sha256Hex([]byte(canon))
	k := hmacSHA([]byte("AWS4"+s.SecretKey), day)
	k = hmacSHA(k, s.Region)
	k = hmacSHA(k, "s3")
	k = hmacSHA(k, "aws4_request")
	sig := hex.EncodeToString(hmacSHA(k, toSign))

	full := u.Scheme + "://" + u.Host + path
	if rawQuery != "" {
		full += "?" + rawQuery
	}
	req, err := http.NewRequestWithContext(ctx, method, full, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.ContentLength = int64(len(body))
	for _, k := range names {
		if k != "host" {
			req.Header.Set(k, hdr[k])
		}
	}
	req.Header.Set("Authorization", fmt.Sprintf("AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		s.AccessKey, scope, signed, sig))
	return s.client().Do(req)
}

func s3Error(res *http.Response) error {
	b, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	res.Body.Close()
	var e struct {
		Code    string `xml:"Code"`
		Message string `xml:"Message"`
	}
	if xml.Unmarshal(b, &e) == nil && e.Code != "" {
		return fmt.Errorf("S3 %d %s: %s", res.StatusCode, e.Code, clipText(e.Message, 200))
	}
	return fmt.Errorf("S3 returned HTTP %d", res.StatusCode)
}

func clipText(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func (s *S3) ok(res *http.Response, err error) error {
	if err != nil {
		return err
	}
	if res.StatusCode/100 != 2 {
		return s3Error(res)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 1<<20))
	return res.Body.Close()
}

// Put uploads everything read from r as one object, in parts.
func (s *S3) Put(ctx context.Context, key string, r io.Reader) error {
	return s.PutObject(ctx, key, r, "")
}

func typeHeader(contentType string) map[string]string {
	if contentType == "" {
		return nil
	}
	return map[string]string{"content-type": contentType}
}

// PutBytes uploads a small object in one request.
func (s *S3) PutBytes(ctx context.Context, key string, body []byte, contentType string) error {
	return s.ok(s.do(ctx, http.MethodPut, key, nil, body, typeHeader(contentType)))
}

// PutObject uploads everything read from r as one object, in parts when it
// is larger than the part size.
func (s *S3) PutObject(ctx context.Context, key string, r io.Reader, contentType string) error {
	size := s.partSize()
	first := make([]byte, size)
	n, err := io.ReadFull(r, first)
	if err == io.EOF || err == io.ErrUnexpectedEOF {
		return s.PutBytes(ctx, key, first[:n], contentType)
	}
	if err != nil {
		return err
	}
	res, err := s.do(ctx, http.MethodPost, key, url.Values{"uploads": {""}}, nil, typeHeader(contentType))
	if err != nil {
		return err
	}
	if res.StatusCode/100 != 2 {
		return s3Error(res)
	}
	var init struct {
		UploadID string `xml:"UploadId"`
	}
	err = xml.NewDecoder(io.LimitReader(res.Body, 1<<16)).Decode(&init)
	res.Body.Close()
	if err != nil || init.UploadID == "" {
		return errors.New("S3 did not start a multipart upload")
	}
	abort := func(cause error) error {
		actx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		_ = s.ok(s.do(actx, http.MethodDelete, key, url.Values{"uploadId": {init.UploadID}}, nil, nil))
		return cause
	}
	type part struct {
		Number int    `xml:"PartNumber"`
		ETag   string `xml:"ETag"`
	}
	var parts []part
	buf := first
	for num := 1; ; num++ {
		if num > 10000 {
			return abort(errors.New("backup is too large for S3 (10,000 parts)"))
		}
		q := url.Values{"partNumber": {strconv.Itoa(num)}, "uploadId": {init.UploadID}}
		res, err := s.do(ctx, http.MethodPut, key, q, buf[:n], nil)
		if err != nil {
			return abort(err)
		}
		if res.StatusCode/100 != 2 {
			return abort(s3Error(res))
		}
		parts = append(parts, part{num, res.Header.Get("ETag")})
		res.Body.Close()
		if n < size {
			break
		}
		n, err = io.ReadFull(r, buf)
		if err == io.EOF {
			break
		}
		if err != nil && err != io.ErrUnexpectedEOF {
			return abort(err)
		}
		if n == 0 {
			break
		}
	}
	body, _ := xml.Marshal(struct {
		XMLName xml.Name `xml:"CompleteMultipartUpload"`
		Parts   []part   `xml:"Part"`
	}{Parts: parts})
	res, err = s.do(ctx, http.MethodPost, key, url.Values{"uploadId": {init.UploadID}}, body, nil)
	if err != nil {
		return abort(err)
	}
	// S3 can answer 200 with an error document for CompleteMultipartUpload.
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<16))
	res.Body.Close()
	if res.StatusCode/100 != 2 || bytes.Contains(b, []byte("<Error>")) {
		return abort(fmt.Errorf("S3 could not complete the upload (HTTP %d)", res.StatusCode))
	}
	return nil
}

// Object is one entry of a bucket listing.
type Object struct {
	Key  string `xml:"Key"`
	Size int64  `xml:"Size"`
}

// List calls fn for every object in the bucket, in key order.
func (s *S3) List(ctx context.Context, fn func(Object) error) error {
	token := ""
	for page := 0; ; page++ {
		if page > 100000 {
			return errors.New("bucket listing did not end")
		}
		q := url.Values{"list-type": {"2"}, "max-keys": {"1000"}}
		if token != "" {
			q.Set("continuation-token", token)
		}
		res, err := s.do(ctx, http.MethodGet, "", q, nil, nil)
		if err != nil {
			return err
		}
		if res.StatusCode != http.StatusOK {
			return s3Error(res)
		}
		var out struct {
			Contents    []Object `xml:"Contents"`
			IsTruncated bool     `xml:"IsTruncated"`
			Next        string   `xml:"NextContinuationToken"`
		}
		err = xml.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(&out)
		res.Body.Close()
		if err != nil {
			return fmt.Errorf("could not read the bucket listing: %w", err)
		}
		for _, o := range out.Contents {
			if err := fn(o); err != nil {
				return err
			}
		}
		if !out.IsTruncated {
			return nil
		}
		if out.Next == "" || out.Next == token {
			return errors.New("bucket listing has no continuation token")
		}
		token = out.Next
	}
}

// Get opens an object for reading.
func (s *S3) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	res, err := s.do(ctx, http.MethodGet, key, nil, nil, nil)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		return nil, s3Error(res)
	}
	return res.Body, nil
}

// Delete removes an object. A missing object is not an error.
func (s *S3) Delete(ctx context.Context, key string) error {
	res, err := s.do(ctx, http.MethodDelete, key, nil, nil, nil)
	if err == nil && res.StatusCode == http.StatusNotFound {
		res.Body.Close()
		return nil
	}
	return s.ok(res, err)
}
