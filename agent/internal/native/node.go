package native

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

// NodeVersion is the Node.js release native apps run on. It moves with
// RootAdmin releases; the checksums come from nodejs.org's SHASUMS256.txt.
const NodeVersion = "24.24.0"

var nodeSHA256 = map[string]string{
	"amd64": "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
	"arm64": "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
}

var nodeArch = map[string]string{"amd64": "x64", "arm64": "arm64"}

// NodeBase is where Node.js tarballs come from. A mirror may replace it.
const NodeBase = "https://nodejs.org/dist"

// NodeDir is the folder of the pinned Node.js under the runtimes folder.
func (m *Manager) NodeDir() string {
	return filepath.Join(m.RuntimesDir, "node-"+NodeVersion)
}

// EnsureNode installs the pinned Node.js once, checked against its sha256.
func (m *Manager) EnsureNode(ctx context.Context, log io.Writer) (string, error) {
	dir := m.NodeDir()
	if _, err := os.Stat(filepath.Join(dir, "bin", "node")); err == nil {
		return dir, nil
	}
	arch := runtime.GOARCH
	want, ok := nodeSHA256[arch]
	if !ok {
		return "", fmt.Errorf("no Node.js build for %s", arch)
	}
	name := fmt.Sprintf("node-v%s-linux-%s", NodeVersion, nodeArch[arch])
	base := m.NodeBase
	if base == "" {
		base = NodeBase
	}
	url := fmt.Sprintf("%s/v%s/%s.tar.gz", base, NodeVersion, name)
	fmt.Fprintf(log, "==> Installing Node.js %s\n", NodeVersion)
	if err := os.MkdirAll(m.RuntimesDir, 0o755); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(m.RuntimesDir, ".node-*.tar.gz")
	if err != nil {
		return "", err
	}
	defer os.Remove(tmp.Name())
	get := m.Download
	if get == nil {
		get = download
	}
	sum, err := get(ctx, url, tmp)
	tmp.Close()
	if err != nil {
		return "", fmt.Errorf("download Node.js: %w", err)
	}
	if sum != want {
		return "", fmt.Errorf("Node.js download does not match its checksum")
	}
	stage := dir + ".new"
	_ = os.RemoveAll(stage)
	if err := os.MkdirAll(stage, 0o755); err != nil {
		return "", err
	}
	if out, code, err := m.Exec(ctx, "tar", "-xzf", tmp.Name(), "-C", stage, "--strip-components=1", "--no-same-owner"); err != nil || code != 0 {
		os.RemoveAll(stage)
		return "", fmt.Errorf("unpack Node.js (exit %d): %s", code, clip(out))
	}
	if out, code, err := m.Exec(ctx, "chmod", "-R", "go-w", stage); err != nil || code != 0 {
		os.RemoveAll(stage)
		return "", fmt.Errorf("chmod Node.js: %s", clip(out))
	}
	if err := os.Rename(stage, dir); err != nil {
		return "", err
	}
	return dir, nil
}

// download writes url to w and returns the body's sha256 (hex).
func download(ctx context.Context, url string, w io.Writer) (string, error) {
	client := &http.Client{Timeout: 10 * time.Minute}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return "", fmt.Errorf("HTTP %d", res.StatusCode)
	}
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(w, h), io.LimitReader(res.Body, 200<<20)); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
