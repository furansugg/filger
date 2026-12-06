//go:build !windows

package fs

import (
	"strings"
	"syscall"
)

func GetDiskStats(dirPath string) DiskStats {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dirPath, &st); err != nil {
		return DiskStats{}
	}
	total := st.Blocks * uint64(st.Bsize)
	free := st.Bavail * uint64(st.Bsize)
	if total == 0 {
		return DiskStats{}
	}
	used := total - free
	return DiskStats{
		TotalBytes: total,
		FreeBytes:  free,
		UsedBytes:  used,
		UsedPct:    (float64(used) / float64(total)) * 100,
	}
}

func IsHidden(name, _ string) bool {
	return strings.HasPrefix(name, ".")
}

func HidePath(_ string) {}
