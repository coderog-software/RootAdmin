package build

import (
	"errors"
	"io"
	"os"
	"path/filepath"
)

// maxConfigFile is far above any real package.json or Procfile.
const maxConfigFile = 4 << 20

// ReadIn reads a small file of a checkout. A repository is untrusted and
// the agent runs as root, so links that leave dir, devices and very large
// files are refused.
func ReadIn(dir, name string) ([]byte, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	st, err := root.Stat(name)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() || st.Size() > maxConfigFile {
		return nil, errors.New(name + " is not a regular file of a normal size")
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, maxConfigFile))
}

// inRepo reports whether name is a regular file that does not leave dir
// through a link.
func inRepo(dir, name string) bool {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return false
	}
	defer root.Close()
	st, err := root.Stat(name)
	return err == nil && st.Mode().IsRegular()
}

// ScratchDir makes a private folder for files the agent writes during a
// build. They must never go into the checkout: the repository could hold a
// link of the same name, and writing would follow it.
func ScratchDir(workDir string) (string, error) {
	return os.MkdirTemp(workDir, "scratch-")
}

// writeIgnore adds a .dockerignore to a checkout that has none, without
// following a link of that name.
func writeIgnore(ctxDir, body string) error {
	p := filepath.Join(ctxDir, ".dockerignore")
	if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
		return err
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.WriteString(body); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
