//go:build !windows

package disk

import (
	"fmt"
	"syscall"
)

// Usage returns the total and available (free for unprivileged users) disk
// capacity in bytes for the filesystem containing path.
func Usage(path string) (totalBytes uint64, freeBytes uint64, err error) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil {
		return 0, 0, fmt.Errorf("statfs %q: %w", path, err)
	}
	blockSize := uint64(stat.Bsize)
	totalBytes = uint64(stat.Blocks) * blockSize
	freeBytes = uint64(stat.Bavail) * blockSize
	return totalBytes, freeBytes, nil
}
