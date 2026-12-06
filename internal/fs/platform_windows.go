//go:build windows

package fs

import (
	"strings"
	"syscall"
	"unsafe"
)

var (
	kernel32               = syscall.NewLazyDLL("kernel32.dll")
	procGetDiskFreeSpaceEx = kernel32.NewProc("GetDiskFreeSpaceExW")
)

func GetDiskStats(dirPath string) DiskStats {
	ptr, err := syscall.UTF16PtrFromString(dirPath)
	if err != nil {
		return DiskStats{}
	}
	var freeBytesAvail, totalBytes, totalFree uint64
	r1, _, _ := procGetDiskFreeSpaceEx.Call(
		uintptr(unsafe.Pointer(ptr)),
		uintptr(unsafe.Pointer(&freeBytesAvail)),
		uintptr(unsafe.Pointer(&totalBytes)),
		uintptr(unsafe.Pointer(&totalFree)),
	)
	if r1 == 0 || totalBytes == 0 {
		return DiskStats{}
	}
	used := totalBytes - freeBytesAvail
	pct := (float64(used) / float64(totalBytes)) * 100
	return DiskStats{
		TotalBytes: totalBytes,
		FreeBytes:  freeBytesAvail,
		UsedBytes:  used,
		UsedPct:    pct,
	}
}

func IsHidden(name, fullPath string) bool {
	if strings.HasPrefix(name, ".") {
		return true
	}
	ptr, err := syscall.UTF16PtrFromString(fullPath)
	if err != nil {
		return false
	}
	attrs, err := syscall.GetFileAttributes(ptr)
	if err != nil {
		return false
	}
	return attrs&syscall.FILE_ATTRIBUTE_HIDDEN != 0
}

func HidePath(fullPath string) {
	ptr, err := syscall.UTF16PtrFromString(fullPath)
	if err != nil {
		return
	}
	attrs, err := syscall.GetFileAttributes(ptr)
	if err != nil {
		return
	}
	_ = syscall.SetFileAttributes(ptr, attrs|syscall.FILE_ATTRIBUTE_HIDDEN)
}
