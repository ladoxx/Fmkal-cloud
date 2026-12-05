package fsjail

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const defaultMaxEntries = 100_000

var (
	// ErrInvalidPath indicates a malformed or disallowed relative path.
	ErrInvalidPath = errors.New("fsjail: invalid path")
	// ErrPathEscape indicates an attempt to escape the sandboxed root directory.
	ErrPathEscape = errors.New("fsjail: path escapes sandbox root")
)

// IndexEntry represents a single file or directory discovered inside a Jail.
type IndexEntry struct {
	RelativePath string `json:"relativePath"`
	IsDir        bool   `json:"isDir"`
	SizeBytes    int64  `json:"sizeBytes"`
	MtimeMs      int64  `json:"mtimeMs"`
}

// Jail enforces strict filesystem isolation within a single canonicalized root
// directory, blocking directory traversal and symlink escapes.
type Jail struct {
	root string
}

// New creates a Jail rooted at rootPath. The root directory must already exist.
func New(rootPath string) (*Jail, error) {
	if strings.TrimSpace(rootPath) == "" || hasControlChars(rootPath) {
		return nil, fmt.Errorf("%w: invalid root path", ErrInvalidPath)
	}
	abs, err := filepath.Abs(rootPath)
	if err != nil {
		return nil, fmt.Errorf("fsjail: abs root: %w", err)
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return nil, fmt.Errorf("fsjail: eval symlinks root: %w", err)
	}
	resolved = filepath.Clean(resolved)

	info, err := os.Stat(resolved)
	if err != nil {
		return nil, fmt.Errorf("fsjail: stat root: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("%w: root %q is not a directory", ErrInvalidPath, resolved)
	}
	return &Jail{root: resolved}, nil
}

// Root returns the canonical, symlink-resolved absolute root path of the jail.
func (j *Jail) Root() string {
	return j.root
}

// Resolve validates relPath and returns an absolute path guaranteed to stay
// strictly within the jail root, including after symlink resolution.
func (j *Jail) Resolve(relPath string) (string, error) {
	if hasControlChars(relPath) {
		return "", fmt.Errorf("%w: control characters not allowed", ErrInvalidPath)
	}

	if relPath == "" || relPath == "." {
		return j.root, nil
	}

	// Reject absolute paths, leading separators, or Windows volume prefixes.
	if filepath.IsAbs(relPath) ||
		strings.HasPrefix(relPath, "/") ||
		strings.HasPrefix(relPath, `\`) ||
		filepath.VolumeName(relPath) != "" ||
		hasDrivePrefix(relPath) {
		return "", fmt.Errorf("%w: absolute paths are not allowed", ErrPathEscape)
	}

	// Normalize both POSIX and Windows separators and reject any ".." segment.
	normalized := strings.ReplaceAll(relPath, `\`, "/")
	segments := strings.Split(normalized, "/")
	cleanSegs := make([]string, 0, len(segments))
	for _, seg := range segments {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			return "", fmt.Errorf("%w: parent directory traversal", ErrPathEscape)
		}
		cleanSegs = append(cleanSegs, seg)
	}

	if len(cleanSegs) == 0 {
		return j.root, nil
	}

	candidate := filepath.Join(append([]string{j.root}, cleanSegs...)...)
	candidate = filepath.Clean(candidate)
	if !isWithinRoot(j.root, candidate) {
		return "", fmt.Errorf("%w: cleaned path outside root", ErrPathEscape)
	}

	// Resolve symlinks for existing paths; for non-existent paths, resolve the
	// deepest existing ancestor to prevent symlink escapes via parent folders.
	resolved, err := filepath.EvalSymlinks(candidate)
	if err == nil {
		resolved = filepath.Clean(resolved)
		if !isWithinRoot(j.root, resolved) {
			return "", fmt.Errorf("%w: symlink points outside root", ErrPathEscape)
		}
		return resolved, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("fsjail: evaluate symlinks: %w", err)
	}

	// Reject dangling symlinks (EvalSymlinks returns ErrNotExist when the target
	// does not exist, yet creating/opening the link path would follow it outside root).
	if linfo, lerr := os.Lstat(candidate); lerr == nil && linfo.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("%w: dangling symlink blocked", ErrPathEscape)
	}

	// Walk upward to the deepest existing ancestor.
	cur := candidate
	var tail []string
	for {
		parent := filepath.Dir(cur)
		base := filepath.Base(cur)
		tail = append([]string{base}, tail...)
		if parent == cur {
			return "", fmt.Errorf("%w: no existing ancestor within root", ErrPathEscape)
		}
		cur = parent
		if _, statErr := os.Lstat(cur); statErr == nil {
			resolvedAncestor, evalErr := filepath.EvalSymlinks(cur)
			if evalErr != nil {
				return "", fmt.Errorf("fsjail: evaluate ancestor symlinks: %w", evalErr)
			}
			resolvedAncestor = filepath.Clean(resolvedAncestor)
			if !isWithinRoot(j.root, resolvedAncestor) {
				return "", fmt.Errorf("%w: ancestor symlink points outside root", ErrPathEscape)
			}
			finalPath := filepath.Clean(filepath.Join(append([]string{resolvedAncestor}, tail...)...))
			if !isWithinRoot(j.root, finalPath) {
				return "", fmt.Errorf("%w: resolved path outside root", ErrPathEscape)
			}
			return finalPath, nil
		}
	}
}

// Scan safely walks the jail root and returns metadata entries with
// forward-slash relative paths. Symlinks pointing outside the root are skipped.
func (j *Jail) Scan(maxEntries int) ([]IndexEntry, error) {
	if maxEntries <= 0 {
		maxEntries = defaultMaxEntries
	}

	entries := make([]IndexEntry, 0, 256)

	err := filepath.WalkDir(j.root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			// If the root itself cannot be read, abort; otherwise skip unreadable entries.
			if path == j.root {
				return walkErr
			}
			return nil
		}

		if path == j.root {
			return nil
		}

		if len(entries) >= maxEntries {
			return filepath.SkipAll
		}

		if !isWithinRoot(j.root, path) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}

		var info fs.FileInfo
		var err error

		if d.Type()&(os.ModeSymlink|fs.ModeIrregular) != 0 {
			resolved, evalErr := filepath.EvalSymlinks(path)
			if evalErr != nil {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			resolved = filepath.Clean(resolved)
			if !isWithinRoot(j.root, resolved) {
				// Block symlink / Windows NTFS junction escape!
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			info, err = os.Stat(resolved)
			if err != nil {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			// Do not follow or emit symlinked/junction directories to prevent cycles.
			if info.IsDir() {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
		} else {
			info, err = d.Info()
			if err != nil {
				return nil
			}
		}

		rel, err := filepath.Rel(j.root, path)
		if err != nil {
			return nil
		}
		if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return nil
		}

		slashRel := filepath.ToSlash(rel)
		sizeBytes := info.Size()
		if info.IsDir() {
			sizeBytes = 0
		}

		entries = append(entries, IndexEntry{
			RelativePath: slashRel,
			IsDir:        info.IsDir(),
			SizeBytes:    sizeBytes,
			MtimeMs:      info.ModTime().UnixMilli(),
		})
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("fsjail: scan %q: %w", j.root, err)
	}

	return entries, nil
}

func hasControlChars(s string) bool {
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

func hasDrivePrefix(s string) bool {
	if len(s) < 2 || s[1] != ':' {
		return false
	}
	c := s[0]
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}

func isWithinRoot(root, target string) bool {
	cleanRoot := filepath.Clean(root)
	cleanTarget := filepath.Clean(target)

	if runtime.GOOS == "windows" {
		if strings.EqualFold(cleanRoot, cleanTarget) {
			return true
		}
		// Compare using lowercase on Windows to avoid case-mismatch false negatives
		// while still preserving volume and separator checks.
		rel, err := filepath.Rel(strings.ToLower(cleanRoot), strings.ToLower(cleanTarget))
		if err != nil {
			return false
		}
		return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel))
	}

	rel, err := filepath.Rel(cleanRoot, cleanTarget)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel))
}
