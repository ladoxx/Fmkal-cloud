package syncwatch

import (
	"sync"
	"testing"

	"github.com/fmkal/fmkal-agent/internal/fsjail"
)

func TestFingerprintOrderIndependence(t *testing.T) {
	a := []fsjail.IndexEntry{
		{RelativePath: "docs/readme.md", IsDir: false, SizeBytes: 120, MtimeMs: 1700000001000},
		{RelativePath: "docs", IsDir: true, SizeBytes: 0, MtimeMs: 1700000000000},
		{RelativePath: "photos/cat.jpg", IsDir: false, SizeBytes: 4096, MtimeMs: 1700000002000},
	}
	b := []fsjail.IndexEntry{
		{RelativePath: "photos/cat.jpg", IsDir: false, SizeBytes: 4096, MtimeMs: 1700000002000},
		{RelativePath: "docs/readme.md", IsDir: false, SizeBytes: 120, MtimeMs: 1700000001000},
		{RelativePath: "docs", IsDir: true, SizeBytes: 0, MtimeMs: 1700000000000},
	}

	fpA := Fingerprint(a)
	fpB := Fingerprint(b)

	if len(fpA) != 64 {
		t.Fatalf("expected 64-char hex sha256 fingerprint, got len=%d (%q)", len(fpA), fpA)
	}
	if fpA != fpB {
		t.Fatalf("expected identical fingerprints regardless of order, got %q != %q", fpA, fpB)
	}
	// Ensure caller's slice was not mutated.
	if a[0].RelativePath != "docs/readme.md" || b[0].RelativePath != "photos/cat.jpg" {
		t.Fatalf("Fingerprint mutated input slice order")
	}
}

func TestTrackerIdenticalScanReturnsFalse(t *testing.T) {
	tracker := NewTracker()

	initial := []fsjail.IndexEntry{
		{RelativePath: "notes.txt", IsDir: false, SizeBytes: 42, MtimeMs: 1700000000000},
		{RelativePath: "sub", IsDir: true, SizeBytes: 0, MtimeMs: 1700000000000},
	}

	if !tracker.HasChanged("root-1", initial) {
		t.Fatalf("expected HasChanged=true for unseen root")
	}

	tracker.MarkSynced("root-1", initial)

	if tracker.HasChanged("root-1", initial) {
		t.Fatalf("expected HasChanged=false for identical scan")
	}

	// Reordered identical entries must also report unchanged.
	reordered := []fsjail.IndexEntry{initial[1], initial[0]}
	if tracker.HasChanged("root-1", reordered) {
		t.Fatalf("expected HasChanged=false for reordered identical scan")
	}

	// Empty root behavior: unseen -> true, after MarkSynced -> false.
	if !tracker.HasChanged("empty-root", nil) {
		t.Fatalf("expected HasChanged=true for unseen empty root")
	}
	tracker.MarkSynced("empty-root", nil)
	if tracker.HasChanged("empty-root", []fsjail.IndexEntry{}) {
		t.Fatalf("expected HasChanged=false for identical empty root")
	}
}

func TestTrackerDetectsAddDeleteModify(t *testing.T) {
	tracker := NewTracker()

	base := []fsjail.IndexEntry{
		{RelativePath: "a.txt", IsDir: false, SizeBytes: 10, MtimeMs: 1000},
		{RelativePath: "b.txt", IsDir: false, SizeBytes: 20, MtimeMs: 2000},
	}
	tracker.MarkSynced("root-1", base)

	// Added file.
	added := append(append([]fsjail.IndexEntry{}, base...), fsjail.IndexEntry{
		RelativePath: "c.txt", IsDir: false, SizeBytes: 30, MtimeMs: 3000,
	})
	if !tracker.HasChanged("root-1", added) {
		t.Fatalf("expected HasChanged=true when a file is added")
	}

	// Deleted file.
	deleted := []fsjail.IndexEntry{base[0]}
	if !tracker.HasChanged("root-1", deleted) {
		t.Fatalf("expected HasChanged=true when a file is deleted")
	}

	// Modified sizeBytes.
	modSize := []fsjail.IndexEntry{
		{RelativePath: "a.txt", IsDir: false, SizeBytes: 11, MtimeMs: 1000},
		base[1],
	}
	if !tracker.HasChanged("root-1", modSize) {
		t.Fatalf("expected HasChanged=true when file size changes")
	}

	// Modified mtimeMs.
	modMtime := []fsjail.IndexEntry{
		{RelativePath: "a.txt", IsDir: false, SizeBytes: 10, MtimeMs: 1001},
		base[1],
	}
	if !tracker.HasChanged("root-1", modMtime) {
		t.Fatalf("expected HasChanged=true when file mtime changes")
	}

	// Modified isDir.
	modDir := []fsjail.IndexEntry{
		{RelativePath: "a.txt", IsDir: true, SizeBytes: 10, MtimeMs: 1000},
		base[1],
	}
	if !tracker.HasChanged("root-1", modDir) {
		t.Fatalf("expected HasChanged=true when isDir changes")
	}

	// After marking updated state synced, subsequent identical scan returns false.
	tracker.MarkSynced("root-1", added)
	if tracker.HasChanged("root-1", added) {
		t.Fatalf("expected HasChanged=false after MarkSynced with updated entries")
	}
}

func TestTrackerIsolatedPerRootAndConcurrent(t *testing.T) {
	tracker := NewTracker()

	entriesA := []fsjail.IndexEntry{
		{RelativePath: "file.txt", IsDir: false, SizeBytes: 100, MtimeMs: 5000},
	}
	entriesB := []fsjail.IndexEntry{
		{RelativePath: "other.txt", IsDir: false, SizeBytes: 200, MtimeMs: 6000},
	}

	tracker.MarkSynced("root-a", entriesA)
	if !tracker.HasChanged("root-b", entriesA) {
		t.Fatalf("expected root-b to be tracked independently from root-a")
	}

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			for j := 0; j < 25; j++ {
				if idx%2 == 0 {
					tracker.MarkSynced("root-a", entriesA)
					_ = tracker.HasChanged("root-a", entriesA)
				} else {
					tracker.MarkSynced("root-b", entriesB)
					_ = tracker.HasChanged("root-b", entriesB)
				}
			}
		}(i)
	}
	wg.Wait()

	if tracker.HasChanged("root-a", entriesA) {
		t.Fatalf("expected root-a unchanged after concurrent sync")
	}
	if tracker.HasChanged("root-b", entriesB) {
		t.Fatalf("expected root-b unchanged after concurrent sync")
	}
}
