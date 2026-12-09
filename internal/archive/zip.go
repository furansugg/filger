package archive

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	filgerfs "github.com/filger/filger/internal/fs"
)

var (
	ErrZipSlip      = errors.New("archive entry attempts path traversal (Zip Slip blocked)")
	ErrZipBombSize  = errors.New("archive uncompressed size exceeds safety limit")
	ErrZipBombCount = errors.New("archive file count exceeds safety limit")
)

const (
	DefaultMaxExtractBytes int64 = 64 * 1024 * 1024 * 1024 // 64 GB
	DefaultMaxExtractFiles int   = 100000
)

type ExtractLimits struct {
	// MaxTotalBytes caps total uncompressed bytes written during extraction.
	// < 0 disables the size cap; 0 falls back to DefaultMaxExtractBytes (64 GB).
	MaxTotalBytes int64
	// MaxFiles caps total extracted files.
	// < 0 disables the file count cap; 0 falls back to DefaultMaxExtractFiles (100000).
	MaxFiles int
	// AllowArchiveSizeFloor scales the size limit up to at least 2x the archive's own
	// on-disk size so legitimate multi-tens-of-GB archives aren't blocked by default caps.
	AllowArchiveSizeFloor bool
}

func resolveExtractLimits(limits ExtractLimits, archiveSize int64) (maxBytes int64, maxFiles int) {
	maxBytes = limits.MaxTotalBytes
	if maxBytes == 0 {
		maxBytes = DefaultMaxExtractBytes
	}
	if maxBytes > 0 && limits.AllowArchiveSizeFloor && archiveSize > 0 {
		const maxSafeHalf = (1<<62 - 1)
		floor := archiveSize * 2
		if archiveSize > maxSafeHalf/2 {
			floor = maxSafeHalf
		}
		if floor > maxBytes {
			maxBytes = floor
		}
	}

	maxFiles = limits.MaxFiles
	if maxFiles == 0 {
		maxFiles = DefaultMaxExtractFiles
	}
	return maxBytes, maxFiles
}

func wrapZipBombSize(limitBytes int64) error {
	if limitBytes <= 0 {
		return ErrZipBombSize
	}
	var label string
	switch {
	case limitBytes >= 1024*1024*1024:
		label = fmt.Sprintf("%.1f GB", float64(limitBytes)/(1024*1024*1024))
	case limitBytes >= 1024*1024:
		label = fmt.Sprintf("%d MB", limitBytes/(1024*1024))
	default:
		label = fmt.Sprintf("%d B", limitBytes)
	}
	return fmt.Errorf("%w (limit: %s; increase storage.max_extract_size_mb or set FILGER_MAX_EXTRACT_SIZE_MB=-1)", ErrZipBombSize, label)
}

// StreamZip writes selected virtualPaths directly to dst as a ZIP stream (zero temp files).
func StreamZip(ctx context.Context, mountRoot string, virtualPaths []string, followSymlinks bool, dst io.Writer) error {
	zw := zip.NewWriter(dst)
	defer zw.Close()

	usedNames := make(map[string]int)
	for _, vp := range virtualPaths {
		absPath, cleanVirtual, err := filgerfs.ResolveSafePath(mountRoot, vp, followSymlinks)
		if err != nil {
			return err
		}
		info, err := os.Stat(absPath)
		if err != nil {
			return err
		}
		baseName := path.Base(cleanVirtual)
		if cleanVirtual == "/" {
			baseName = filepath.Base(mountRoot)
		}
		if cnt := usedNames[baseName]; cnt > 0 {
			ext := filepath.Ext(baseName)
			stem := strings.TrimSuffix(baseName, ext)
			baseName = fmt.Sprintf("%s_%d%s", stem, cnt+1, ext)
		}
		usedNames[baseName]++

		if err := addPathToZip(ctx, zw, absPath, baseName, info.IsDir(), nil); err != nil {
			return err
		}
	}
	return zw.Close()
}

// CompressToZip creates a .zip file inside targetDirVirtual from selected virtualPaths.
func CompressToZip(
	ctx context.Context,
	mountRoot string,
	virtualPaths []string,
	targetDirVirtual, archiveName string,
	followSymlinks bool,
	onProgress func(doneFiles, totalFiles int),
) (string, error) {
	archiveName = strings.TrimSpace(archiveName)
	if archiveName == "" {
		archiveName = "archive.zip"
	}
	if !strings.HasSuffix(strings.ToLower(archiveName), ".zip") {
		archiveName += ".zip"
	}
	if err := filgerfs.ValidateSegment(archiveName); err != nil {
		return "", err
	}

	targetVirtual := path.Join(targetDirVirtual, archiveName)
	absTarget, cleanTarget, err := filgerfs.ResolveSafePath(mountRoot, targetVirtual, followSymlinks)
	if err != nil {
		return "", err
	}

	// Count total files for progress reporting.
	totalFiles := 0
	resolvedSrcs := make([]struct {
		abs  string
		name string
		dir  bool
	}, 0, len(virtualPaths))
	for _, vp := range virtualPaths {
		absSrc, cleanSrc, err := filgerfs.ResolveSafePath(mountRoot, vp, followSymlinks)
		if err != nil {
			return "", err
		}
		info, err := os.Stat(absSrc)
		if err != nil {
			return "", err
		}
		name := path.Base(cleanSrc)
		if cleanSrc == "/" {
			name = filepath.Base(mountRoot)
		}
		resolvedSrcs = append(resolvedSrcs, struct {
			abs  string
			name string
			dir  bool
		}{abs: absSrc, name: name, dir: info.IsDir()})
		if info.IsDir() {
			_ = filepath.WalkDir(absSrc, func(_ string, d os.DirEntry, werr error) error {
				if werr == nil && !d.IsDir() && !strings.EqualFold(d.Name(), filgerfs.TrashDirName) {
					totalFiles++
				}
				return nil
			})
		} else {
			totalFiles++
		}
	}
	if totalFiles == 0 {
		totalFiles = 1
	}

	tmp, err := os.CreateTemp(filepath.Dir(absTarget), ".filger-zip-*")
	if err != nil {
		return "", err
	}
	tmpPath := tmp.Name()
	zw := zip.NewWriter(tmp)

	doneFiles := 0
	progressFn := func() {
		doneFiles++
		if onProgress != nil {
			onProgress(doneFiles, totalFiles)
		}
	}

	for _, s := range resolvedSrcs {
		if err := addPathToZip(ctx, zw, s.abs, s.name, s.dir, progressFn); err != nil {
			_ = zw.Close()
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
			return "", err
		}
	}

	if err := zw.Close(); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}

	// Avoid clobbering existing archive if name collides.
	finalAbs := absTarget
	finalVirtual := cleanTarget
	if _, err := os.Lstat(finalAbs); err == nil {
		stem := strings.TrimSuffix(archiveName, ".zip")
		for i := 1; i <= 999; i++ {
			alt := fmt.Sprintf("%s (%d).zip", stem, i)
			altAbs := filepath.Join(filepath.Dir(absTarget), alt)
			if _, serr := os.Lstat(altAbs); os.IsNotExist(serr) {
				finalAbs = altAbs
				finalVirtual = path.Join(path.Dir(cleanTarget), alt)
				break
			}
		}
	}

	if err := os.Rename(tmpPath, finalAbs); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	return finalVirtual, nil
}

// ExtractZip safely extracts a .zip archive inside targetDirVirtual with Zip Slip & Zip Bomb guards.
func ExtractZip(
	ctx context.Context,
	mountRoot, zipVirtual, targetDirVirtual string,
	followSymlinks bool,
	limits ExtractLimits,
	onProgress func(doneFiles, totalFiles int),
) (int, error) {
	absZip, _, err := filgerfs.ResolveSafePath(mountRoot, zipVirtual, followSymlinks)
	if err != nil {
		return 0, err
	}
	var archiveSize int64
	if st, serr := os.Stat(absZip); serr == nil {
		archiveSize = st.Size()
	}
	maxBytes, maxFiles := resolveExtractLimits(limits, archiveSize)
	unlimitedBytes := maxBytes < 0

	absDest, cleanDest, err := filgerfs.ResolveSafePath(mountRoot, targetDirVirtual, followSymlinks)
	if err != nil {
		return 0, err
	}
	if err := os.MkdirAll(absDest, 0o755); err != nil {
		return 0, err
	}

	r, err := zip.OpenReader(absZip)
	if err != nil {
		return 0, fmt.Errorf("open zip: %w", err)
	}
	defer r.Close()

	if maxFiles > 0 && len(r.File) > maxFiles {
		return 0, ErrZipBombCount
	}

	// Pre-validate every entry before extracting anything (fail-fast Zip Slip & declared size guard).
	var declaredTotal uint64
	for _, f := range r.File {
		if _, err := validateZipEntryVirtual(cleanDest, f.Name); err != nil {
			return 0, err
		}
		if !unlimitedBytes {
			limitU64 := uint64(maxBytes)
			if f.UncompressedSize64 > limitU64 || declaredTotal > limitU64-f.UncompressedSize64 {
				return 0, wrapZipBombSize(maxBytes)
			}
			declaredTotal += f.UncompressedSize64
		}
	}

	total := len(r.File)
	if total == 0 {
		return 0, nil
	}

	var writtenTotal int64
	extractedCount := 0

	for idx, f := range r.File {
		select {
		case <-ctx.Done():
			return extractedCount, ctx.Err()
		default:
		}

		entryVirtual, err := validateZipEntryVirtual(cleanDest, f.Name)
		if err != nil {
			return extractedCount, err
		}
		absEntry, _, err := filgerfs.ResolveSafePath(mountRoot, entryVirtual, false)
		if err != nil {
			return extractedCount, ErrZipSlip
		}

		if f.FileInfo().IsDir() || strings.HasSuffix(f.Name, "/") {
			if err := os.MkdirAll(absEntry, 0o755); err != nil {
				return extractedCount, err
			}
			continue
		}

		// Reject symlinks inside untrusted archives.
		if f.Mode()&os.ModeSymlink != 0 {
			return extractedCount, ErrZipSlip
		}

		if err := os.MkdirAll(filepath.Dir(absEntry), 0o755); err != nil {
			return extractedCount, err
		}

		rc, err := f.Open()
		if err != nil {
			return extractedCount, err
		}
		out, err := os.OpenFile(absEntry, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			_ = rc.Close()
			return extractedCount, err
		}

		var (
			n       int64
			copyErr error
		)
		if unlimitedBytes {
			n, copyErr = io.Copy(out, rc)
		} else {
			remaining := maxBytes - writtenTotal
			n, copyErr = io.Copy(out, io.LimitReader(rc, remaining+1))
		}
		_ = rc.Close()
		closeErr := out.Close()

		if copyErr != nil {
			_ = os.Remove(absEntry)
			return extractedCount, copyErr
		}
		if closeErr != nil {
			return extractedCount, closeErr
		}
		writtenTotal += n
		if !unlimitedBytes && writtenTotal > maxBytes {
			_ = os.Remove(absEntry)
			return extractedCount, wrapZipBombSize(maxBytes)
		}

		extractedCount++
		if onProgress != nil {
			onProgress(idx+1, total)
		}
	}

	return extractedCount, nil
}

func validateZipEntryVirtual(cleanDestDir, rawName string) (string, error) {
	if strings.ContainsRune(rawName, 0) {
		return "", ErrZipSlip
	}
	norm := strings.ReplaceAll(rawName, "\\", "/")
	if strings.HasPrefix(norm, "/") || (len(norm) >= 2 && norm[1] == ':') {
		return "", ErrZipSlip
	}
	parts := strings.Split(norm, "/")
	cleanParts := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			return "", ErrZipSlip
		}
		if err := filgerfs.ValidateSegment(seg); err != nil {
			return "", ErrZipSlip
		}
		cleanParts = append(cleanParts, seg)
	}
	if len(cleanParts) == 0 {
		return cleanDestDir, nil
	}
	return path.Join(cleanDestDir, path.Join(cleanParts...)), nil
}

func addPathToZip(ctx context.Context, zw *zip.Writer, absPath, zipPrefix string, isDir bool, onFile func()) error {
	if !isDir {
		return writeZipFile(ctx, zw, absPath, zipPrefix, onFile)
	}
	return filepath.WalkDir(absPath, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		if strings.EqualFold(d.Name(), filgerfs.TrashDirName) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		rel, rerr := filepath.Rel(absPath, p)
		if rerr != nil {
			return nil
		}
		if rel == "." {
			_, _ = zw.Create(strings.TrimSuffix(zipPrefix, "/") + "/")
			return nil
		}
		entryName := path.Join(zipPrefix, filepath.ToSlash(rel))
		if d.IsDir() {
			_, _ = zw.Create(strings.TrimSuffix(entryName, "/") + "/")
			return nil
		}
		return writeZipFile(ctx, zw, p, entryName, onFile)
	})
}

func writeZipFile(ctx context.Context, zw *zip.Writer, absPath, entryName string, onFile func()) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	default:
	}
	info, err := os.Stat(absPath)
	if err != nil {
		return err
	}
	hdr, err := zip.FileInfoHeader(info)
	if err != nil {
		return err
	}
	hdr.Name = entryName
	hdr.Method = zip.Deflate

	w, err := zw.CreateHeader(hdr)
	if err != nil {
		return err
	}
	f, err := os.Open(absPath)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := io.Copy(w, f); err != nil {
		return err
	}
	if onFile != nil {
		onFile()
	}
	return nil
}
