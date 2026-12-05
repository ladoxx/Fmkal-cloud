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

	// Reject dangling symlinks and Windows NTFS junctions (EvalSymlinks returns
	// ErrNotExist when the target does not exist, yet creating/opening the link
	// path would follow it outside root).
	if linfo, lerr := os.Lstat(candidate); lerr == nil && linfo.Mode()&(os.ModeSymlink|fs.ModeIrregular) != 0 {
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

// ListDir lists direct children of relPath (or the jail root when relPath is
// empty), returning forward-slash relative paths and skipping symlinks or
// junctions pointing outside the root.
func (j *Jail) ListDir(relPath string) ([]IndexEntry, error) {
	dirPath, err := j.Resolve(relPath)
	if err != nil {
		return nil, err
	}

	dirInfo, err := os.Stat(dirPath)
	if err != nil {
		return nil, fmt.Errorf("fsjail: stat dir %q: %w", relPath, err)
	}
	if !dirInfo.IsDir() {
		return nil, fmt.Errorf("%w: %q is not a directory", ErrInvalidPath, relPath)
	}

	dirEntries, err := os.ReadDir(dirPath)
	if err != nil {
		return nil, fmt.Errorf("fsjail: read dir %q: %w", relPath, err)
	}

	entries := make([]IndexEntry, 0, len(dirEntries))
	for _, d := range dirEntries {
		childPath := filepath.Join(dirPath, d.Name())
		if !isWithinRoot(j.root, childPath) {
			continue
		}

		var info fs.FileInfo
		if d.Type()&(os.ModeSymlink|fs.ModeIrregular) != 0 {
			resolved, evalErr := filepath.EvalSymlinks(childPath)
			if evalErr != nil {
				continue
			}
			resolved = filepath.Clean(resolved)
			if !isWithinRoot(j.root, resolved) {
				// Block symlink / Windows NTFS junction escape.
				continue
			}
			info, err = os.Stat(resolved)
			if err != nil {
				continue
			}
			if info.IsDir() {
				continue
			}
		} else {
			info, err = d.Info()
			if err != nil {
				continue
			}
		}

		rel, err := filepath.Rel(j.root, childPath)
		if err != nil {
			continue
		}
		if rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			continue
		}

		sizeBytes := info.Size()
		if info.IsDir() {
			sizeBytes = 0
		}

		entries = append(entries, IndexEntry{
			RelativePath: filepath.ToSlash(rel),
			IsDir:        info.IsDir(),
			SizeBytes:    sizeBytes,
			MtimeMs:      info.ModTime().UnixMilli(),
		})
	}

	return entries, nil
}

// MkdirAll creates relPath (and any missing parent directories) strictly inside
// the jail with 0755 permissions. Empty or root paths are refused.
func (j *Jail) MkdirAll(relPath string) error {
	target, err := j.resolveNonRoot(relPath)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(target, 0o755); err != nil {
		return fmt.Errorf("fsjail: mkdir %q: %w", relPath, err)
	}
	return nil
}

// Remove deletes the file or directory at relPath inside the jail. Deleting the
// jail root itself (empty path or ".") is strictly refused.
func (j *Jail) Remove(relPath string) error {
	target, err := j.resolveNonRoot(relPath)
	if err != nil {
		return err
	}
	if _, err := os.Lstat(target); err != nil {
		return fmt.Errorf("fsjail: remove %q: %w", relPath, err)
	}
	if err := os.RemoveAll(target); err != nil {
		return fmt.Errorf("fsjail: remove %q: %w", relPath, err)
	}
	return nil
}

// Move renames or moves fromRel to toRel strictly inside the jail, creating
// destination parent directories if needed. Empty or root paths are refused.
func (j *Jail) Move(fromRel, toRel string) error {
	fromPath, err := j.resolveNonRoot(fromRel)
	if err != nil {
		return err
	}
	toPath, err := j.resolveNonRoot(toRel)
	if err != nil {
		return err
	}
	if _, err := os.Lstat(fromPath); err != nil {
		return fmt.Errorf("fsjail: move source %q: %w", fromRel, err)
	}
	if isSamePath(fromPath, toPath) {
		return nil
	}
	if isWithinRoot(fromPath, toPath) {
		return fmt.Errorf("%w: cannot move directory into itself", ErrInvalidPath)
	}

	parentDir := filepath.Dir(toPath)
	if !isWithinRoot(j.root, parentDir) {
		return fmt.Errorf("%w: destination parent outside root", ErrPathEscape)
	}
	if err := os.MkdirAll(parentDir, 0o755); err != nil {
		return fmt.Errorf("fsjail: create destination parent: %w", err)
	}

	if err := os.Rename(fromPath, toPath); err != nil {
		return fmt.Errorf("fsjail: move %q to %q: %w", fromRel, toRel, err)
	}
	return nil
}

// OpenRead opens a regular file inside the jail for reading, rejecting
// directories and symlinks pointing outside the root.
func (j *Jail) OpenRead(relPath string) (*os.File, fs.FileInfo, error) {
	target, err := j.resolveNonRoot(relPath)
	if err != nil {
		return nil, nil, err
	}

	f, err := os.Open(target)
	if err != nil {
		return nil, nil, fmt.Errorf("fsjail: open %q: %w", relPath, err)
	}

	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, nil, fmt.Errorf("fsjail: stat %q: %w", relPath, err)
	}
	if info.IsDir() {
		_ = f.Close()
		return nil, nil, fmt.Errorf("%w: %q is a directory", ErrInvalidPath, relPath)
	}
	if !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, nil, fmt.Errorf("%w: %q is not a regular file", ErrInvalidPath, relPath)
	}

	return f, info, nil
}

// CreateTempWrite resolves relPath inside the jail, ensures its parent
// directory exists, and creates a sibling temp file (.fmkal.tmp.<sanitizedReqID>)
// in the same directory so the caller can commit atomically via os.Rename.
func (j *Jail) CreateTempWrite(relPath string, reqID string) (tmpPath string, finalPath string, f *os.File, err error) {
	finalPath, err = j.resolveNonRoot(relPath)
	if err != nil {
		return "", "", nil, err
	}

	if info, statErr := os.Stat(finalPath); statErr == nil && info.IsDir() {
		return "", "", nil, fmt.Errorf("%w: %q is a directory", ErrInvalidPath, relPath)
	}

	parentDir := filepath.Dir(finalPath)
	if !isWithinRoot(j.root, parentDir) {
		return "", "", nil, fmt.Errorf("%w: parent directory outside root", ErrPathEscape)
	}
	if err := os.MkdirAll(parentDir, 0o755); err != nil {
		return "", "", nil, fmt.Errorf("fsjail: create parent directory: %w", err)
	}

	resolvedParent, err := filepath.EvalSymlinks(parentDir)
	if err != nil {
		return "", "", nil, fmt.Errorf("fsjail: evaluate parent symlinks: %w", err)
	}
	resolvedParent = filepath.Clean(resolvedParent)
	if !isWithinRoot(j.root, resolvedParent) {
		return "", "", nil, fmt.Errorf("%w: parent symlink points outside root", ErrPathEscape)
	}

	finalPath = filepath.Join(resolvedParent, filepath.Base(finalPath))
	if !isWithinRoot(j.root, finalPath) {
		return "", "", nil, fmt.Errorf("%w: target path outside root", ErrPathEscape)
	}

	tmpName := ".fmkal.tmp." + sanitizeReqID(reqID)
	tmpPath = filepath.Join(resolvedParent, tmpName)
	if !isWithinRoot(j.root, tmpPath) {
		return "", "", nil, fmt.Errorf("%w: temp path outside root", ErrPathEscape)
	}

	f, err = os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return "", "", nil, fmt.Errorf("fsjail: create temp file: %w", err)
	}

	return tmpPath, finalPath, f, nil
}

func (j *Jail) resolveNonRoot(relPath string) (string, error) {
	if strings.TrimSpace(relPath) == "" {
		return "", fmt.Errorf("%w: path must not be empty", ErrInvalidPath)
	}
	resolved, err := j.Resolve(relPath)
	if err != nil {
		return "", err
	}
	if isSamePath(j.root, resolved) {
		return "", fmt.Errorf("%w: operation on jail root is not allowed", ErrInvalidPath)
	}
	return resolved, nil
}

func sanitizeReqID(reqID string) string {
	var b strings.Builder
	b.Grow(len(reqID))
	for _, r := range reqID {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
			if b.Len() >= 64 {
				break
			}
		}
	}
	if b.Len() == 0 {
		return "upload"
	}
	return b.String()
}

func isSamePath(a, b string) bool {
	ca := filepath.Clean(a)
	cb := filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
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
