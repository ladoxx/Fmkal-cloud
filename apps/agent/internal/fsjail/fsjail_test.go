package fsjail

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestResolveBlocksTraversalAndInvalidPaths(t *testing.T) {
	root := t.TempDir()
	subDir := filepath.Join(root, "photos", "2026")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	sampleFile := filepath.Join(subDir, "img.jpg")
	if err := os.WriteFile(sampleFile, []byte("hello"), 0o644); err != nil {
		t.Fatalf("write file: %v", err)
	}

	jail, err := New(root)
	if err != nil {
		t.Fatalf("New jail: %v", err)
	}

	// Valid paths
	resolvedRoot, err := jail.Resolve("")
	if err != nil {
		t.Fatalf("Resolve empty: %v", err)
	}
	if resolvedRoot != jail.Root() {
		t.Fatalf("Resolve empty got %q, want %q", resolvedRoot, jail.Root())
	}

	resolvedFile, err := jail.Resolve("photos/2026/img.jpg")
	if err != nil {
		t.Fatalf("Resolve valid nested file: %v", err)
	}
	if !strings.HasSuffix(filepath.ToSlash(resolvedFile), "photos/2026/img.jpg") {
		t.Fatalf("unexpected resolved file path: %q", resolvedFile)
	}

	// Non-existent path inside valid ancestor should resolve safely.
	resolvedNew, err := jail.Resolve("photos/2026/new-file.txt")
	if err != nil {
		t.Fatalf("Resolve non-existent inside root: %v", err)
	}
	if !strings.HasSuffix(filepath.ToSlash(resolvedNew), "photos/2026/new-file.txt") {
		t.Fatalf("unexpected resolved new path: %q", resolvedNew)
	}

	// Blocked paths
	blocked := []string{
		"..",
		"../secret.txt",
		"photos/../../etc/passwd",
		`photos\..\..\secret.txt`,
		"/etc/passwd",
		`\Windows\System32`,
		"C:/Windows/System32",
		"C:secret.txt",
		"photos/bad\x00name.txt",
		"photos/bad\nname.txt",
		"photos/bad\tname.txt",
	}
	for _, p := range blocked {
		if got, err := jail.Resolve(p); err == nil {
			t.Errorf("Resolve(%q) succeeded with %q, expected error", p, got)
		}
	}
}

func TestSymlinkEscapeBlocked(t *testing.T) {
	outsideDir := t.TempDir()
	secretFile := filepath.Join(outsideDir, "secret.txt")
	if err := os.WriteFile(secretFile, []byte("top-secret"), 0o600); err != nil {
		t.Fatalf("write outside file: %v", err)
	}

	jailDir := t.TempDir()
	safeFile := filepath.Join(jailDir, "public.txt")
	if err := os.WriteFile(safeFile, []byte("safe-content"), 0o644); err != nil {
		t.Fatalf("write safe file: %v", err)
	}

	// Symlink to outside file
	escapeFileLink := filepath.Join(jailDir, "escape.txt")
	if err := os.Symlink(secretFile, escapeFileLink); err != nil {
		t.Skipf("symlinks not permitted in this test environment: %v", err)
	}

	// Symlink to outside directory
	escapeDirLink := filepath.Join(jailDir, "escape-dir")
	if err := os.Symlink(outsideDir, escapeDirLink); err != nil {
		t.Skipf("directory symlinks not permitted in this test environment: %v", err)
	}

	jail, err := New(jailDir)
	if err != nil {
		t.Fatalf("New jail: %v", err)
	}

	if got, err := jail.Resolve("escape.txt"); err == nil {
		t.Fatalf("Resolve allowed file symlink escape: %q", got)
	}
	if got, err := jail.Resolve("escape-dir/secret.txt"); err == nil {
		t.Fatalf("Resolve allowed dir symlink escape: %q", got)
	}
	if got, err := jail.Resolve("escape-dir/nonexistent.txt"); err == nil {
		t.Fatalf("Resolve allowed ancestor dir symlink escape: %q", got)
	}

	entries, err := jail.Scan(1000)
	if err != nil {
		t.Fatalf("Scan failed: %v", err)
	}
	if len(entries) != 1 || entries[0].RelativePath != "public.txt" {
		t.Fatalf("Scan leaked escaped symlink entries: %+v", entries)
	}
}

func TestScanProducesForwardSlashesAndRespectsMaxEntries(t *testing.T) {
	root := t.TempDir()
	nested := filepath.Join(root, "docs", "reports")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(nested, "q1.pdf"), []byte("1234567890"), 0o644); err != nil {
		t.Fatalf("write q1: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "readme.md"), []byte("hi"), 0o644); err != nil {
		t.Fatalf("write readme: %v", err)
	}

	jail, err := New(root)
	if err != nil {
		t.Fatalf("New jail: %v", err)
	}

	entries, err := jail.Scan(100)
	if err != nil {
		t.Fatalf("Scan failed: %v", err)
	}
	if len(entries) != 4 {
		t.Fatalf("expected 4 entries (docs, docs/reports, docs/reports/q1.pdf, readme.md), got %d: %+v", len(entries), entries)
	}

	foundPDF := false
	for _, e := range entries {
		if strings.Contains(e.RelativePath, `\`) {
			t.Errorf("entry path contains backslash: %q", e.RelativePath)
		}
		if e.RelativePath == "docs/reports/q1.pdf" {
			foundPDF = true
			if e.IsDir || e.SizeBytes != 10 || e.MtimeMs <= 0 {
				t.Errorf("unexpected PDF metadata: %+v", e)
			}
		}
	}
	if !foundPDF {
		t.Fatalf("did not find docs/reports/q1.pdf in %+v", entries)
	}

	limited, err := jail.Scan(2)
	if err != nil {
		t.Fatalf("Scan(2) failed: %v", err)
	}
	if len(limited) != 2 {
		t.Fatalf("expected 2 entries with maxEntries=2, got %d", len(limited))
	}
}

func TestListDir(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	secretFile := filepath.Join(outside, "secret.txt")
	if err := os.WriteFile(secretFile, []byte("secret"), 0o600); err != nil {
		t.Fatalf("write outside file: %v", err)
	}

	if err := os.MkdirAll(filepath.Join(root, "sub", "deep"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "top.txt"), []byte("abc"), 0o644); err != nil {
		t.Fatalf("write top.txt: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "sub", "child.txt"), []byte("12345"), 0o644); err != nil {
		t.Fatalf("write child.txt: %v", err)
	}
	// Best-effort symlink outside root (may be skipped on restricted Windows accounts).
	_ = os.Symlink(secretFile, filepath.Join(root, "escape-link.txt"))

	jail, err := New(root)
	if err != nil {
		t.Fatalf("New jail: %v", err)
	}

	rootEntries, err := jail.ListDir("")
	if err != nil {
		t.Fatalf("ListDir root: %v", err)
	}
	if len(rootEntries) != 2 {
		t.Fatalf("expected 2 direct children in root (sub, top.txt), got %d: %+v", len(rootEntries), rootEntries)
	}
	for _, e := range rootEntries {
		if e.RelativePath == "escape-link.txt" {
			t.Fatalf("ListDir leaked outside symlink: %+v", e)
		}
	}

	subEntries, err := jail.ListDir("sub")
	if err != nil {
		t.Fatalf("ListDir sub: %v", err)
	}
	if len(subEntries) != 2 {
		t.Fatalf("expected 2 direct children in sub (child.txt, deep), got %d: %+v", len(subEntries), subEntries)
	}
	foundChild := false
	for _, e := range subEntries {
		if e.RelativePath == "sub/child.txt" {
			foundChild = true
			if e.IsDir || e.SizeBytes != 5 {
				t.Errorf("unexpected child.txt metadata: %+v", e)
			}
		}
	}
	if !foundChild {
		t.Fatalf("did not find sub/child.txt in %+v", subEntries)
	}

	if _, err := jail.ListDir("top.txt"); !errors.Is(err, ErrInvalidPath) {
		t.Errorf("ListDir on file got err=%v, want ErrInvalidPath", err)
	}
	if _, err := jail.ListDir("../outside"); err == nil {
		t.Errorf("ListDir allowed traversal")
	}
}

func TestMkdirAllMoveRemove(t *testing.T) {
	root := t.TempDir()
	jail, err := New(root)
	if err != nil {
		t.Fatalf("New jail: %v", err)
	}

	// MkdirAll refuses root/empty/traversal.
	for _, bad := range []string{"", ".", "./", "../escape"} {
		if err := jail.MkdirAll(bad); err == nil {
			t.Errorf("MkdirAll(%q) succeeded, expected error", bad)
		}
	}

	if err := jail.MkdirAll("projects/2026/alpha"); err != nil {
		t.Fatalf("MkdirAll valid nested: %v", err)
	}
	filePath := filepath.Join(root, "projects", "2026", "alpha", "note.txt")
	if err := os.WriteFile(filePath, []byte("hello world"), 0o644); err != nil {
		t.Fatalf("write note.txt: %v", err)
	}

	// OpenRead succeeds on regular file, rejects directory.
	f, info, err := jail.OpenRead("projects/2026/alpha/note.txt")
	if err != nil {
		t.Fatalf("OpenRead valid file: %v", err)
	}
	data, err := io.ReadAll(f)
	_ = f.Close()
	if err != nil {
		t.Fatalf("ReadAll: %v", err)
	}
	if string(data) != "hello world" || info.Size() != 11 {
		t.Fatalf("unexpected OpenRead content=%q size=%d", string(data), info.Size())
	}
	if _, _, err := jail.OpenRead("projects/2026/alpha"); !errors.Is(err, ErrInvalidPath) {
		t.Errorf("OpenRead on directory got err=%v, want ErrInvalidPath", err)
	}

	// Move file into new nested folder (auto-creating destination parent).
	if err := jail.Move("projects/2026/alpha/note.txt", "archive/2026/note-moved.txt"); err != nil {
		t.Fatalf("Move file: %v", err)
	}
	if _, err := os.Stat(filePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected original file to be moved, stat err=%v", err)
	}
	movedContent, err := os.ReadFile(filepath.Join(root, "archive", "2026", "note-moved.txt"))
	if err != nil || string(movedContent) != "hello world" {
		t.Fatalf("unexpected moved file: content=%q err=%v", string(movedContent), err)
	}

	// Move refuses root, empty, traversal, and moving directory into itself.
	if err := jail.Move("", "archive/x"); err == nil {
		t.Errorf("Move allowed empty source")
	}
	if err := jail.Move("archive", ""); err == nil {
		t.Errorf("Move allowed empty destination")
	}
	if err := jail.Move("archive", "../escape"); err == nil {
		t.Errorf("Move allowed traversal destination")
	}
	if err := jail.Move("archive", "archive/sub/nested"); err == nil {
		t.Errorf("Move allowed moving directory into itself")
	}

	// Remove strictly refuses deleting jail root.
	for _, bad := range []string{"", ".", "./", "./.", "../outside"} {
		if err := jail.Remove(bad); err == nil {
			t.Errorf("Remove(%q) succeeded, expected error", bad)
		}
	}
	if _, err := os.Stat(root); err != nil {
		t.Fatalf("jail root was damaged: %v", err)
	}

	// Remove file and directory cleanly.
	if err := jail.Remove("archive/2026/note-moved.txt"); err != nil {
		t.Fatalf("Remove file: %v", err)
	}
	if err := jail.Remove("projects"); err != nil {
		t.Fatalf("Remove directory: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "projects")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected projects directory to be removed, err=%v", err)
	}
}

func TestCreateTempWriteAndAtomicRename(t *testing.T) {
	root := t.TempDir()
	jail, err := New(root)
	if err != nil {
		t.Fatalf("New jail: %v", err)
	}

	tmpPath, finalPath, f, err := jail.CreateTempWrite("uploads/2026/report.txt", "req-123/../../bad")
	if err != nil {
		t.Fatalf("CreateTempWrite: %v", err)
	}

	if filepath.Dir(tmpPath) != filepath.Dir(finalPath) {
		t.Fatalf("temp file %q is not a sibling of final path %q", tmpPath, finalPath)
	}
	if !strings.HasPrefix(filepath.Base(tmpPath), ".fmkal.tmp.") {
		t.Fatalf("unexpected temp filename: %q", filepath.Base(tmpPath))
	}

	payload := []byte("atomic upload content")
	if _, err := f.Write(payload); err != nil {
		_ = f.Close()
		t.Fatalf("write temp file: %v", err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		t.Fatalf("sync temp file: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatalf("close temp file: %v", err)
	}

	if err := os.Rename(tmpPath, finalPath); err != nil {
		t.Fatalf("atomic rename: %v", err)
	}

	got, err := os.ReadFile(finalPath)
	if err != nil {
		t.Fatalf("read committed file: %v", err)
	}
	if string(got) != string(payload) {
		t.Fatalf("committed file got %q, want %q", string(got), string(payload))
	}
	if _, err := os.Stat(tmpPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected temp file to be gone after rename, stat err=%v", err)
	}

	// Refuse empty, root, traversal, and existing directory targets.
	for _, bad := range []string{"", ".", "../escape.txt", "uploads/2026"} {
		if _, _, badF, err := jail.CreateTempWrite(bad, "req-bad"); err == nil {
			_ = badF.Close()
			t.Errorf("CreateTempWrite(%q) succeeded, expected error", bad)
		}
	}
}
