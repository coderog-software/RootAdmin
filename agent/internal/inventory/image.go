package inventory

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"regexp"
	"strconv"
	"strings"
)

// Docker runs the docker CLI with fixed arguments, writing its output to w.
type Docker func(ctx context.Context, w io.Writer, args ...string) error

// Image is what is installed in an image's operating system.
type Image struct {
	// OS as written in os-release, e.g. "debian 12".
	OS       string    `json:"os"`
	Packages []Package `json:"packages"`
	// Note explains why no packages were listed, when that happens.
	Note string `json:"note,omitempty"`
}

const maxTar = 64 << 20

// FromImage reads the package database of an image without running it: it
// creates a stopped container (no network), copies the files out and removes it.
func FromImage(ctx context.Context, docker Docker, image string) (*Image, error) {
	suffix := make([]byte, 6)
	_, _ = rand.Read(suffix)
	name := "rootadmin-inventory-" + hex.EncodeToString(suffix)
	var out bytes.Buffer
	// The command is never run; it only has to exist for images without one.
	if err := docker(ctx, &out, "create", "--name", name, "--network", "none", "--", image, "/rootadmin-inventory"); err != nil {
		return nil, errors.New("could not open the image: " + strings.TrimSpace(out.String()))
	}
	defer func() { _ = docker(context.WithoutCancel(ctx), io.Discard, "rm", "--force", name) }()

	read := func(path string) map[string][]byte {
		var buf bytes.Buffer
		if err := docker(ctx, &limited{w: &buf, n: maxTar}, "cp", name+":"+path, "-"); err != nil {
			return nil
		}
		return untar(buf.Bytes())
	}
	first := func(files map[string][]byte) []byte {
		for _, b := range files {
			return b
		}
		return nil
	}

	release := first(read("/etc/os-release"))
	if release == nil {
		release = first(read("/usr/lib/os-release"))
	}
	id, version := osRelease(release)
	img := &Image{OS: strings.TrimSpace(id + " " + version)}
	eco := ecosystemFor(id, version)
	if eco == "" {
		if id == "" {
			img.Note = "No operating system found (for example a scratch image)."
		} else {
			img.Note = "Package checks are not supported for " + id + " yet."
		}
		return img, nil
	}
	var pkgs []Package
	switch id {
	case "alpine":
		for _, b := range read("/lib/apk/db/installed") {
			pkgs = append(pkgs, apkInstalled(b, eco)...)
		}
	default:
		for _, b := range read("/var/lib/dpkg/status") {
			pkgs = append(pkgs, dpkgStatus(b, eco, true)...)
		}
		// Distroless images keep one file per package instead.
		for _, b := range read("/var/lib/dpkg/status.d") {
			pkgs = append(pkgs, dpkgStatus(b, eco, false)...)
		}
	}
	img.Packages = Dedupe(pkgs)
	if len(img.Packages) == 0 {
		img.Note = "No package database found in the image."
	}
	return img, nil
}

// limited stops copying after n bytes, so a huge file cannot fill memory.
type limited struct {
	w io.Writer
	n int
}

func (l *limited) Write(p []byte) (int, error) {
	if l.n <= 0 {
		return 0, errors.New("too large")
	}
	if len(p) > l.n {
		p = p[:l.n]
	}
	l.n -= len(p)
	return l.w.Write(p)
}

func untar(raw []byte) map[string][]byte {
	files := map[string][]byte{}
	tr := tar.NewReader(bytes.NewReader(raw))
	for {
		h, err := tr.Next()
		if err != nil {
			break
		}
		if h.Typeflag != tar.TypeReg {
			continue
		}
		b, err := io.ReadAll(io.LimitReader(tr, maxTar))
		if err == nil {
			files[h.Name] = b
		}
	}
	return files
}

func osRelease(raw []byte) (id, version string) {
	for _, line := range strings.Split(string(raw), "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok {
			continue
		}
		v = strings.Trim(v, `"'`)
		switch k {
		case "ID":
			id = strings.ToLower(v)
		case "VERSION_ID":
			version = v
		}
	}
	return
}

var numbers = regexp.MustCompile(`^(\d+)(?:\.(\d+))?`)

// ecosystemFor gives OSV's ecosystem for a distribution release:
// Debian:12, Ubuntu:22.04:LTS, Alpine:v3.20.
func ecosystemFor(id, version string) string {
	m := numbers.FindStringSubmatch(version)
	if m == nil {
		return ""
	}
	switch id {
	case "debian":
		return "Debian:" + m[1]
	case "ubuntu":
		year, _ := strconv.Atoi(m[1])
		if m[2] == "04" && year%2 == 0 {
			return "Ubuntu:" + m[1] + ".04:LTS"
		}
		return "Ubuntu:" + m[1] + "." + m[2]
	case "alpine":
		if m[2] == "" {
			return ""
		}
		return "Alpine:v" + m[1] + "." + m[2]
	}
	return ""
}

// dpkgStatus reads dpkg's database. Advisories are per source package, so
// the source name (and its version, when it differs) is used.
func dpkgStatus(raw []byte, eco string, needStatus bool) []Package {
	var out []Package
	for _, para := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n\n") {
		f := map[string]string{}
		for _, line := range strings.Split(para, "\n") {
			if k, v, ok := strings.Cut(line, ":"); ok && !strings.HasPrefix(line, " ") {
				f[k] = strings.TrimSpace(v)
			}
		}
		if f["Package"] == "" || f["Version"] == "" {
			continue
		}
		if needStatus && !strings.HasSuffix(f["Status"], " installed") {
			continue
		}
		name, version := f["Package"], f["Version"]
		if src := f["Source"]; src != "" {
			n, v, hasVersion := strings.Cut(src, " (")
			name = n
			if hasVersion {
				version = strings.TrimSuffix(v, ")")
			}
		}
		out = append(out, Package{Ecosystem: eco, Name: name, Version: version, Source: "image"})
	}
	return out
}

// apkInstalled reads Alpine's database; advisories use the origin package.
func apkInstalled(raw []byte, eco string) []Package {
	var out []Package
	var name, origin, version string
	flush := func() {
		if origin != "" {
			name = origin
		}
		if name != "" && version != "" {
			out = append(out, Package{Ecosystem: eco, Name: name, Version: version, Source: "image"})
		}
		name, origin, version = "", "", ""
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if line == "" {
			flush()
			continue
		}
		switch {
		case strings.HasPrefix(line, "P:"):
			name = line[2:]
		case strings.HasPrefix(line, "V:"):
			version = line[2:]
		case strings.HasPrefix(line, "o:"):
			origin = line[2:]
		}
	}
	flush()
	return out
}
