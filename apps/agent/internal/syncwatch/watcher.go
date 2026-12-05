package syncwatch

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"sort"
	"sync"

	"github.com/fmkal/fmkal-agent/internal/fsjail"
)

// Fingerprint computes a deterministic, order-independent SHA-256 hex digest
// over the sorted (RelativePath, IsDir, SizeBytes, MtimeMs) tuples of entries.
// The input slice is never mutated.
func Fingerprint(entries []fsjail.IndexEntry) string {
	sorted := make([]fsjail.IndexEntry, len(entries))
	copy(sorted, entries)

	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].RelativePath != sorted[j].RelativePath {
			return sorted[i].RelativePath < sorted[j].RelativePath
		}
		if sorted[i].IsDir != sorted[j].IsDir {
			return !sorted[i].IsDir && sorted[j].IsDir
		}
		if sorted[i].SizeBytes != sorted[j].SizeBytes {
			return sorted[i].SizeBytes < sorted[j].SizeBytes
		}
		return sorted[i].MtimeMs < sorted[j].MtimeMs
	})

	h := sha256.New()
	var numBuf [8]byte
	for _, e := range sorted {
		binary.BigEndian.PutUint64(numBuf[:], uint64(len(e.RelativePath)))
		_, _ = h.Write(numBuf[:])
		_, _ = h.Write([]byte(e.RelativePath))

		if e.IsDir {
			_, _ = h.Write([]byte{1})
		} else {
			_, _ = h.Write([]byte{0})
		}

		binary.BigEndian.PutUint64(numBuf[:], uint64(e.SizeBytes))
		_, _ = h.Write(numBuf[:])

		binary.BigEndian.PutUint64(numBuf[:], uint64(e.MtimeMs))
		_, _ = h.Write(numBuf[:])
	}

	return hex.EncodeToString(h.Sum(nil))
}

// Tracker stores the last-synced directory fingerprint per rootID so periodic
// scans only publish snapshots when local files actually change.
// Tracker is safe for concurrent use by multiple goroutines.
type Tracker struct {
	mu           sync.RWMutex
	fingerprints map[string]string
}

// NewTracker creates an initialized Tracker.
func NewTracker() *Tracker {
	return &Tracker{
		fingerprints: make(map[string]string),
	}
}

// HasChanged reports whether entries differ from the last-synced fingerprint
// recorded for rootID. Unseen roots always return true.
func (t *Tracker) HasChanged(rootID string, entries []fsjail.IndexEntry) bool {
	fp := Fingerprint(entries)

	t.mu.RLock()
	last, ok := t.fingerprints[rootID]
	t.mu.RUnlock()

	if !ok {
		return true
	}
	return last != fp
}

// MarkSynced records the fingerprint of entries as the last-synced state for rootID.
func (t *Tracker) MarkSynced(rootID string, entries []fsjail.IndexEntry) {
	fp := Fingerprint(entries)

	t.mu.Lock()
	if t.fingerprints == nil {
		t.fingerprints = make(map[string]string)
	}
	t.fingerprints[rootID] = fp
	t.mu.Unlock()
}
