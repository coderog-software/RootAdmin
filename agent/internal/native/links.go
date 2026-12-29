package native

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// dropOutsideLinks removes every symlink under root that does not lead to
// something inside root. Caddy follows links, and it can read more than a
// project may (its certificates' keys, for one). Links whose target is
// missing go too: the target could appear later.
func dropOutsideLinks(root string) error {
	real, err := filepath.EvalSymlinks(root)
	if err != nil {
		return err
	}
	return filepath.WalkDir(real, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Type()&fs.ModeSymlink == 0 {
			return nil
		}
		target, err := filepath.EvalSymlinks(p)
		if err == nil && (target == real || strings.HasPrefix(target, real+string(os.PathSeparator))) {
			return nil
		}
		return os.Remove(p)
	})
}

// CleanPublished drops such links from copies published by agents that
// still kept them. It runs when the agent starts.
func (m *Manager) CleanPublished() error {
	roots, err := filepath.Glob(filepath.Join(m.SitesDir, "*", "public", "*"))
	if err != nil {
		return err
	}
	var first error
	for _, r := range roots {
		if st, err := os.Lstat(r); err != nil || !st.IsDir() {
			continue
		}
		if err := dropOutsideLinks(r); err != nil && first == nil {
			first = err
		}
	}
	return first
}
