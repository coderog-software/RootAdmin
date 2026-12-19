// Package inventory lists the third-party packages in a checkout (from its
// lockfiles) and in a built image (from the OS package database), so the
// panel can check them against a vulnerability database. It only reads
// files: nothing in the repository or the image is ever run.
package inventory

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// Package names one installed package. Ecosystem uses OSV's names.
type Package struct {
	Ecosystem string `json:"ecosystem"`
	Name      string `json:"name"`
	Version   string `json:"version"`
	// Source is the lockfile (relative path) or "image".
	Source string `json:"source"`
}

// Limits keep a huge or hostile repository from costing much.
const (
	MaxPackages  = 10000
	maxDepth     = 5
	maxLockfiles = 50
	maxFileBytes = 20 << 20
)

var skipDirs = map[string]bool{
	".git": true, "node_modules": true, "vendor": true, ".venv": true, "venv": true,
	"target": true, ".next": true, "dist": true, "__pycache__": true,
}

type parser func([]byte) []Package

var parsers = map[string]parser{
	"package-lock.json":   npmLock,
	"npm-shrinkwrap.json": npmLock,
	"yarn.lock":           yarnLock,
	"pnpm-lock.yaml":      pnpmLock,
	"composer.lock":       composerLock,
	"poetry.lock":         tomlPackages("PyPI", false),
	"uv.lock":             tomlPackages("PyPI", false),
	"Pipfile.lock":        pipfileLock,
	"Cargo.lock":          tomlPackages("crates.io", true),
	"go.mod":              goMod,
	"Gemfile.lock":        gemfileLock,
}

// FromDir walks a checkout and reads every lockfile it knows.
func FromDir(root string) ([]Package, []string) {
	var out []Package
	var files []string
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(root, p)
		if d.IsDir() {
			if p != root && (skipDirs[d.Name()] || strings.Count(rel, string(filepath.Separator)) >= maxDepth) {
				return filepath.SkipDir
			}
			return nil
		}
		// Regular files only: a symlink could point outside the checkout.
		if !d.Type().IsRegular() {
			return nil
		}
		name := d.Name()
		parse, ok := parsers[name]
		if !ok && !(strings.HasPrefix(name, "requirements") && strings.HasSuffix(name, ".txt")) {
			return nil
		}
		if !ok {
			parse = requirementsTxt
		}
		if len(files) >= maxLockfiles {
			return filepath.SkipAll
		}
		info, err := d.Info()
		if err != nil || info.Size() > maxFileBytes {
			return nil
		}
		raw, err := os.ReadFile(p)
		if err != nil {
			return nil
		}
		files = append(files, filepath.ToSlash(rel))
		for _, pkg := range parse(raw) {
			pkg.Source = filepath.ToSlash(rel)
			out = append(out, pkg)
		}
		return nil
	})
	return Dedupe(out), files
}

// Dedupe drops repeats (same ecosystem, name and version), sorts, and caps the list.
func Dedupe(list []Package) []Package {
	seen := map[string]bool{}
	out := list[:0:0]
	for _, p := range list {
		p.Name, p.Version = strings.TrimSpace(p.Name), strings.TrimSpace(p.Version)
		if p.Name == "" || p.Version == "" || len(p.Name) > 214 || len(p.Version) > 128 {
			continue
		}
		k := p.Ecosystem + "\x00" + p.Name + "\x00" + p.Version
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Ecosystem != out[j].Ecosystem {
			return out[i].Ecosystem < out[j].Ecosystem
		}
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].Version < out[j].Version
	})
	if len(out) > MaxPackages {
		out = out[:MaxPackages]
	}
	return out
}

func npmLock(raw []byte) []Package {
	var lock struct {
		Packages map[string]struct {
			Version string `json:"version"`
			Link    bool   `json:"link"`
		} `json:"packages"`
		Dependencies map[string]json.RawMessage `json:"dependencies"`
	}
	if json.Unmarshal(raw, &lock) != nil {
		return nil
	}
	var out []Package
	if len(lock.Packages) > 0 {
		for key, p := range lock.Packages {
			i := strings.LastIndex(key, "node_modules/")
			if key == "" || i < 0 || p.Link {
				continue
			}
			out = append(out, Package{Ecosystem: "npm", Name: key[i+len("node_modules/"):], Version: p.Version})
		}
		return out
	}
	// Lockfile v1: nested dependencies.
	var walk func(map[string]json.RawMessage)
	walk = func(deps map[string]json.RawMessage) {
		for name, raw := range deps {
			var d struct {
				Version      string                     `json:"version"`
				Dependencies map[string]json.RawMessage `json:"dependencies"`
			}
			if json.Unmarshal(raw, &d) != nil {
				continue
			}
			if !strings.Contains(d.Version, ":") { // skip file:, git+ and similar
				out = append(out, Package{Ecosystem: "npm", Name: name, Version: d.Version})
			}
			walk(d.Dependencies)
		}
	}
	walk(lock.Dependencies)
	return out
}

// splitAt splits "name@version" at the last @ that is not the first character
// (scoped names start with @).
func splitAt(s string) (string, string) {
	i := strings.LastIndex(s, "@")
	if i <= 0 {
		return s, ""
	}
	return s[:i], s[i+1:]
}

var yarnVersion = regexp.MustCompile(`^\s+version:?\s+"?([^"\s]+)"?`)

func yarnLock(raw []byte) []Package {
	var out []Package
	name := ""
	sc := bufio.NewScanner(bytes.NewReader(raw))
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if line[0] != ' ' && strings.HasSuffix(line, ":") {
			// First spec of the header, e.g. "@babel/core@^7.0.0", lodash@^4:
			spec := strings.Trim(strings.SplitN(strings.TrimSuffix(line, ":"), ",", 2)[0], `" `)
			name, _ = splitAt(spec)
			continue
		}
		if m := yarnVersion.FindStringSubmatch(line); m != nil && name != "" {
			if !strings.HasPrefix(m[1], "0.0.0-use.local") {
				out = append(out, Package{Ecosystem: "npm", Name: name, Version: m[1]})
			}
			name = ""
		}
	}
	return out
}

func pnpmLock(raw []byte) []Package {
	var out []Package
	in := false
	sc := bufio.NewScanner(bytes.NewReader(raw))
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		if len(line) > 0 && line[0] != ' ' {
			in = line == "packages:"
			continue
		}
		if !in || !strings.HasPrefix(line, "  ") || strings.HasPrefix(line, "   ") {
			continue
		}
		key := strings.Trim(strings.TrimSuffix(strings.TrimSpace(line), ":"), `'"`)
		key = strings.TrimPrefix(key, "/")
		if i := strings.Index(key, "("); i > 0 { // peer suffix: name@1.0.0(react@18)
			key = key[:i]
		}
		name, version := splitAt(key)
		if version == "" { // lockfile v5: name/1.2.3
			if i := strings.LastIndex(key, "/"); i > 0 {
				name, version = key[:i], key[i+1:]
			}
		}
		if version != "" && !strings.Contains(version, ":") {
			out = append(out, Package{Ecosystem: "npm", Name: name, Version: version})
		}
	}
	return out
}

func composerLock(raw []byte) []Package {
	var lock struct {
		Packages    []struct{ Name, Version string } `json:"packages"`
		PackagesDev []struct{ Name, Version string } `json:"packages-dev"`
	}
	if json.Unmarshal(raw, &lock) != nil {
		return nil
	}
	var out []Package
	for _, p := range append(lock.Packages, lock.PackagesDev...) {
		v := strings.TrimPrefix(p.Version, "v")
		if strings.HasPrefix(v, "dev-") {
			continue
		}
		out = append(out, Package{Ecosystem: "Packagist", Name: p.Name, Version: v})
	}
	return out
}

var pipName = regexp.MustCompile(`^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*==\s*([A-Za-z0-9._+!-]+)`)

func requirementsTxt(raw []byte) []Package {
	var out []Package
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(strings.SplitN(line, "#", 2)[0])
		line = strings.TrimSpace(strings.SplitN(line, ";", 2)[0])
		if m := pipName.FindStringSubmatch(line); m != nil {
			out = append(out, Package{Ecosystem: "PyPI", Name: pyName(m[1]), Version: m[3]})
		}
	}
	return out
}

var pySep = regexp.MustCompile(`[-_.]+`)

// pyName normalises a Python package name (PEP 503).
func pyName(n string) string {
	return strings.ToLower(pySep.ReplaceAllString(n, "-"))
}

func pipfileLock(raw []byte) []Package {
	var lock map[string]json.RawMessage
	if json.Unmarshal(raw, &lock) != nil {
		return nil
	}
	var out []Package
	for _, section := range []string{"default", "develop"} {
		var deps map[string]struct {
			Version string `json:"version"`
		}
		if json.Unmarshal(lock[section], &deps) != nil {
			continue
		}
		for name, d := range deps {
			if v := strings.TrimPrefix(d.Version, "=="); v != "" && v != d.Version {
				out = append(out, Package{Ecosystem: "PyPI", Name: pyName(name), Version: v})
			}
		}
	}
	return out
}

var tomlKV = regexp.MustCompile(`^(name|version|source)\s*=\s*"([^"]*)"`)

// tomlPackages reads [[package]] tables with name and version (poetry.lock,
// uv.lock, Cargo.lock). With registryOnly, packages without a registry
// source (local crates of the workspace) are skipped.
func tomlPackages(ecosystem string, registryOnly bool) parser {
	return func(raw []byte) []Package {
		var out []Package
		var cur map[string]string
		flush := func() {
			if cur == nil {
				return
			}
			if !registryOnly || strings.HasPrefix(cur["source"], "registry+") {
				name := cur["name"]
				if ecosystem == "PyPI" {
					name = pyName(name)
				}
				out = append(out, Package{Ecosystem: ecosystem, Name: name, Version: cur["version"]})
			}
			cur = nil
		}
		for _, line := range strings.Split(string(raw), "\n") {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "[") {
				flush()
				if line == "[[package]]" {
					cur = map[string]string{}
				}
				continue
			}
			if cur != nil {
				if m := tomlKV.FindStringSubmatch(line); m != nil {
					if _, set := cur[m[1]]; !set {
						cur[m[1]] = m[2]
					}
				}
			}
		}
		flush()
		return out
	}
}

var goRequire = regexp.MustCompile(`^(?:require\s+)?([A-Za-z0-9._~/-]+\.[A-Za-z0-9._~/-]+)\s+(v[0-9][A-Za-z0-9.+-]*)`)

func goMod(raw []byte) []Package {
	var out []Package
	block := false
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(line, "require ("):
			block = true
			continue
		case block && line == ")":
			block = false
			continue
		case !block && !strings.HasPrefix(line, "require "):
			continue
		}
		if m := goRequire.FindStringSubmatch(line); m != nil {
			out = append(out, Package{Ecosystem: "Go", Name: m[1], Version: m[2]})
		}
	}
	return out
}

var (
	gemSpec     = regexp.MustCompile(`^    ([A-Za-z0-9._-]+) \(([^)]+)\)$`)
	gemPlatform = regexp.MustCompile(`-(x86|x64|arm|aarch|universal|java|mingw|mswin)[A-Za-z0-9_-]*$`)
)

func gemfileLock(raw []byte) []Package {
	var out []Package
	inGem := false
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimRight(line, "\r")
		if line != "" && line[0] != ' ' {
			inGem = line == "GEM"
			continue
		}
		if !inGem {
			continue
		}
		if m := gemSpec.FindStringSubmatch(line); m != nil {
			out = append(out, Package{Ecosystem: "RubyGems", Name: m[1], Version: gemPlatform.ReplaceAllString(m[2], "")})
		}
	}
	return out
}
