package fs

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
)

const TrashDirName = ".filger_trash"

var (
	ErrPathEscape     = errors.New("path escapes sandbox root")
	ErrInvalidName    = errors.New("invalid file or folder name")
	ErrSymlinkBlocked = errors.New("symlink access is disabled for this mount")
	ErrTrashReserved  = errors.New("access to internal trash directory is forbidden")
)

var windowsReservedNames = map[string]struct{}{
	"CON": {}, "PRN": {}, "AUX": {}, "NUL": {},
	"COM1": {}, "COM2": {}, "COM3": {}, "COM4": {}, "COM5": {}, "COM6": {}, "COM7": {}, "COM8": {}, "COM9": {},
	"LPT1": {}, "LPT2": {}, "LPT3": {}, "LPT4": {}, "LPT5": {}, "LPT6": {}, "LPT7": {}, "LPT8": {}, "LPT9": {},
}

// ValidateSegment validates a single filename or folder name component across OSes.
func ValidateSegment(seg string) error {
	if seg == "" || seg == "." || seg == ".." {
		return ErrInvalidName
	}
	if strings.EqualFold(seg, TrashDirName) {
		return ErrTrashReserved
	}
	// Reject trailing spaces or dots (Windows silently strips them, causing confusion/bypasses).
	if strings.HasSuffix(seg, " ") || strings.HasSuffix(seg, ".") {
		return ErrInvalidName
	}
	for _, r := range seg {
		if r < 0x20 || r == 0x7f {
			return ErrInvalidName
		}
		switch r {
		case '<', '>', ':', '"', '/', '\\', '|', '?', '*':
			return ErrInvalidName
		}
	}
	// Check Windows reserved device names (with or without extension, e.g. CON.txt).
	base := seg
	if idx := strings.IndexByte(base, '.'); idx >= 0 {
		base = base[:idx]
	}
	if _, reserved := windowsReservedNames[strings.ToUpper(base)]; reserved {
		return ErrInvalidName
	}
	return nil
}

// ResolveSafePath maps a client-supplied virtual path strictly inside mountRoot.
// Returns (canonicalAbsoluteHostPath, cleanPOSIXVirtualPath, error).
func ResolveSafePath(mountRoot string, virtualPath string, followSymlinks bool) (string, string, error) {
	if strings.ContainsRune(virtualPath, 0) {
		return "", "", ErrPathEscape
	}
	canonicalRoot, err := canonicalizeRoot(mountRoot)
	if err != nil {
		return "", "", err
	}

	// Normalize separators and split into raw segments before cleaning so we explicitly reject ".." and trailing spaces.
	raw := strings.ReplaceAll(virtualPath, "\\", "/")
	if raw == "" || raw == "/" {
		return canonicalRoot, "/", nil
	}

	// Reject explicit Windows drive letters or UNC prefixes in virtual paths.
	if len(raw) >= 2 && raw[1] == ':' {
		return "", "", ErrPathEscape
	}

	parts := strings.Split(raw, "/")
	cleanParts := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			return "", "", ErrPathEscape
		}
		if err := ValidateSegment(seg); err != nil {
			if errors.Is(err, ErrTrashReserved) {
				return "", "", ErrTrashReserved
			}
			return "", "", fmt.Errorf("%w: %q", ErrInvalidName, seg)
		}
		cleanParts = append(cleanParts, seg)
	}

	cleanVirtual := "/"
	if len(cleanParts) > 0 {
		cleanVirtual = "/" + path.Join(cleanParts...)
	}

	candidate := canonicalRoot
	if len(cleanParts) > 0 {
		elems := append([]string{canonicalRoot}, cleanParts...)
		candidate = filepath.Join(elems...)
	}

	// Verify candidate is syntactically within canonicalRoot.
	if !isWithinRoot(canonicalRoot, candidate) {
		return "", "", ErrPathEscape
	}

	// Walk down existing path components to enforce symlink rules and prevent symlink/junction escape.
	cur := canonicalRoot
	for _, seg := range cleanParts {
		next := filepath.Join(cur, seg)
		linfo, err := os.Lstat(next)
		if err != nil {
			if os.IsNotExist(err) {
				// Remaining path components do not exist yet; current ancestor is already verified inside root.
				break
			}
			return "", "", err
		}

		isSymlink := linfo.Mode()&os.ModeSymlink != 0
		if isSymlink && !followSymlinks {
			return "", "", ErrSymlinkBlocked
		}

		resolved, err := filepath.EvalSymlinks(next)
		if err != nil {
			return "", "", ErrPathEscape
		}
		if !isWithinRoot(canonicalRoot, resolved) {
			return "", "", ErrPathEscape
		}
		cur = next
	}

	// Final safety check on deepest existing ancestor.
	ancestor := candidate
	for {
		if _, err := os.Lstat(ancestor); err == nil {
			resolved, rerr := filepath.EvalSymlinks(ancestor)
			if rerr != nil {
				return "", "", ErrPathEscape
			}
			if !isWithinRoot(canonicalRoot, resolved) {
				return "", "", ErrPathEscape
			}
			break
		}
		parent := filepath.Dir(ancestor)
		if parent == ancestor {
			return "", "", ErrPathEscape
		}
		ancestor = parent
	}

	return candidate, cleanVirtual, nil
}

// ResolveSafeSubRoot resolves a virtual path inside a restricted share sub-root.
func ResolveSafeSubRoot(mountRoot, shareRelPath, childVirtualPath string, followSymlinks bool) (string, string, error) {
	shareAbs, _, err := ResolveSafePath(mountRoot, shareRelPath, followSymlinks)
	if err != nil {
		return "", "", err
	}
	return ResolveSafePath(shareAbs, childVirtualPath, followSymlinks)
}

func canonicalizeRoot(mountRoot string) (string, error) {
	if strings.TrimSpace(mountRoot) == "" {
		return "", ErrPathEscape
	}
	abs, err := filepath.Abs(mountRoot)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	return filepath.Clean(resolved), nil
}

func isWithinRoot(root, target string) bool {
	cleanRoot := filepath.Clean(root)
	cleanTarget := filepath.Clean(target)

	if runtime.GOOS == "windows" {
		if !strings.EqualFold(filepath.VolumeName(cleanRoot), filepath.VolumeName(cleanTarget)) {
			return false
		}
		rel, err := filepath.Rel(strings.ToLower(cleanRoot), strings.ToLower(cleanTarget))
		if err != nil {
			return false
		}
		if rel == "." {
			return true
		}
		return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
	}

	rel, err := filepath.Rel(cleanRoot, cleanTarget)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
