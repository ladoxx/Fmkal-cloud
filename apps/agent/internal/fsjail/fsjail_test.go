package fsjail

import (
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
