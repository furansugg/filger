package archive

import (
	"archive/tar"
	"archive/zip"
	"compress/bzip2"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/bodgit/sevenzip"
	"github.com/nwaples/rardecode/v2"
	"github.com/ulikunitz/xz"

	filgerfs "github.com/filger/filger/internal/fs"
)

const (
	MaxInspectEntries   = 5000
	MaxEntryStreamBytes = 256 * 1024 * 1024 // 256 MB cap for streaming a single file out of an archive
	MaxTextPreviewBytes = 2 * 1024 * 1024   // 2 MB cap for inline text preview
	maxRarDictBytes     = 256 << 20         // 256 MB dictionary cap against RAR memory bombs
)

var (
	ErrUnsupportedArchive = errors.New("unsupported archive format")
	ErrPasswordRequired   = errors.New("archive password required or incorrect")
	ErrEntryNotFound      = errors.New("entry not found inside archive")
	ErrEntryIsDir         = errors.New("cannot preview or download a directory entry")
	ErrEntryEncrypted     = errors.New("encrypted ZIP entries cannot be decrypted natively; download the archive to open locally")
)

type Entry struct {
	Path           string `json:"path"`
	Name           string `json:"name"`
	IsDir          bool   `json:"isDir"`
	Size           int64  `json:"size"`
	CompressedSize int64  `json:"compressedSize"` // -1 when unavailable per entry (e.g. tar / solid 7z)
	ModTime        string `json:"modTime,omitempty"`
	Encrypted      bool   `json:"encrypted,omitempty"`
	Ext            string `json:"ext"`
	Category       string `json:"category"`
}

type ArchiveInfo struct {
	Format            string  `json:"format"`
	ArchiveSize       int64   `json:"archiveSize"`
	FileCount         int     `json:"fileCount"`
	DirCount          int     `json:"dirCount"`
	TotalUncompressed int64   `json:"totalUncompressed"`
	TotalCompressed   int64   `json:"totalCompressed"`
	Truncated         bool    `json:"truncated"`
	PasswordProtected bool    `json:"passwordProtected"`
	Entries           []Entry `json:"entries"`
}

// DetectFormat identifies supported archive formats by filename extension.
func DetectFormat(fileName string) string {
	lower := strings.ToLower(strings.TrimSpace(fileName))
	switch {
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		return "tar.gz"
	case strings.HasSuffix(lower, ".tar.bz2"), strings.HasSuffix(lower, ".tbz2"):
		return "tar.bz2"
	case strings.HasSuffix(lower, ".tar.xz"), strings.HasSuffix(lower, ".txz"):
		return "tar.xz"
	case strings.HasSuffix(lower, ".zip"):
		return "zip"
	case strings.HasSuffix(lower, ".rar"):
		return "rar"
	case strings.HasSuffix(lower, ".7z"):
		return "7z"
	case strings.HasSuffix(lower, ".tar"):
		return "tar"
	default:
		return ""
	}
}

// TrimArchiveStem strips multi-part or single archive extensions for subfolder extraction names.
func TrimArchiveStem(fileName string) string {
	lower := strings.ToLower(fileName)
	for _, suf := range []string{".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".tbz2", ".txz", ".zip", ".rar", ".7z", ".tar"} {
		if strings.HasSuffix(lower, suf) && len(fileName) > len(suf) {
			return fileName[:len(fileName)-len(suf)]
		}
	}
	return strings.TrimSuffix(fileName, path.Ext(fileName))
}

func cleanArchivePath(raw string) (string, bool) {
	if strings.ContainsRune(raw, 0) {
		return "", false
	}
	norm := strings.ReplaceAll(raw, "\\", "/")
	norm = strings.Trim(norm, "/")
	if norm == "" {
		return "", false
	}
	if len(norm) >= 2 && norm[1] == ':' {
		return "", false
	}
	parts := strings.Split(norm, "/")
	clean := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" || seg == "." {
			continue
		}
		if seg == ".." {
			return "", false
		}
		clean = append(clean, seg)
	}
	if len(clean) == 0 {
		return "", false
	}
	return strings.Join(clean, "/"), true
}

func makeEntry(cleanPath string, isDir bool, size, compSize int64, mod time.Time, encrypted bool) Entry {
	name := path.Base(cleanPath)
	ext := ""
	if !isDir {
		ext = strings.ToLower(path.Ext(name))
	}
	mt := ""
	if !mod.IsZero() {
		mt = mod.UTC().Format(time.RFC3339)
	}
	mimeType := ""
	if !isDir {
		mimeType = filgerfs.DetectMime(name, false)
	}
	return Entry{
		Path:           cleanPath,
		Name:           name,
		IsDir:          isDir,
		Size:           size,
		CompressedSize: compSize,
		ModTime:        mt,
		Encrypted:      encrypted,
		Ext:            ext,
		Category:       filgerfs.DetectCategory(isDir, ext, mimeType),
	}
}

func finalizeArchiveInfo(format string, archiveSize int64, rawEntries []Entry, truncated, passwordProtected bool) *ArchiveInfo {
	byPath := make(map[string]Entry, len(rawEntries))
	for _, e := range rawEntries {
		if existing, ok := byPath[e.Path]; ok {
			if existing.IsDir && !e.IsDir {
				byPath[e.Path] = e
			}
			continue
		}
		byPath[e.Path] = e
	}

	// Synthesize missing ancestor folders so directory browsing inside the archive always works.
	for _, e := range rawEntries {
		dir := path.Dir(e.Path)
		for dir != "." && dir != "/" && dir != "" {
			if _, exists := byPath[dir]; !exists {
				byPath[dir] = makeEntry(dir, true, 0, 0, time.Time{}, false)
			}
			next := path.Dir(dir)
			if next == dir {
				break
			}
			dir = next
		}
	}

	entries := make([]Entry, 0, len(byPath))
	var fileCount, dirCount int
	var totalUncomp, totalComp int64
	hasPerEntryComp := false

	for _, e := range byPath {
		entries = append(entries, e)
		if e.IsDir {
			dirCount++
		} else {
			fileCount++
			if e.Size > 0 {
				totalUncomp += e.Size
			}
			if e.CompressedSize >= 0 {
				hasPerEntryComp = true
				totalComp += e.CompressedSize
			}
		}
	}

	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return strings.ToLower(entries[i].Path) < strings.ToLower(entries[j].Path)
	})

	if !hasPerEntryComp || totalComp == 0 {
		totalComp = archiveSize
	}

	return &ArchiveInfo{
		Format:            format,
		ArchiveSize:       archiveSize,
		FileCount:         fileCount,
		DirCount:          dirCount,
		TotalUncompressed: totalUncomp,
		TotalCompressed:   totalComp,
		Truncated:         truncated,
		PasswordProtected: passwordProtected,
		Entries:           entries,
	}
}

func isPasswordError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, rardecode.ErrBadPassword) || errors.Is(err, rardecode.ErrCorruptEncryptData) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "password") ||
		strings.Contains(msg, "encrypted") ||
		strings.Contains(msg, "decrypt")
}

// InspectArchive reads the entry listing & metadata of a supported archive without extracting it.
func InspectArchive(ctx context.Context, absPath, password string) (*ArchiveInfo, error) {
	st, err := os.Stat(absPath)
	if err != nil {
		return nil, err
	}
	if st.IsDir() {
		return nil, ErrUnsupportedArchive
	}

	format := DetectFormat(absPath)
	switch format {
	case "zip":
		return inspectZip(ctx, absPath, st.Size())
	case "rar":
		return inspectRar(ctx, absPath, st.Size(), password)
	case "7z":
		return inspectSevenZip(ctx, absPath, st.Size(), password)
	case "tar", "tar.gz", "tar.bz2", "tar.xz":
		return inspectTar(ctx, absPath, format, st.Size())
	default:
		return nil, ErrUnsupportedArchive
	}
}

func inspectZip(ctx context.Context, absPath string, archiveSize int64) (*ArchiveInfo, error) {
	r, err := zip.OpenReader(absPath)
	if err != nil {
		return nil, fmt.Errorf("open zip: %w", err)
	}
	defer r.Close()

	entries := make([]Entry, 0, min(len(r.File), MaxInspectEntries))
	truncated := false
	pwProtected := false

	for _, f := range r.File {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		default:
		}
		if len(entries) >= MaxInspectEntries {
			truncated = true
			break
		}
		if f.Mode()&os.ModeSymlink != 0 {
			continue
		}
		cleanPath, ok := cleanArchivePath(f.Name)
		if !ok {
			continue
		}
		isDir := f.FileInfo().IsDir() || strings.HasSuffix(f.Name, "/")
		encrypted := f.Flags&0x1 != 0
		if encrypted {
			pwProtected = true
		}
		entries = append(entries, makeEntry(
			cleanPath,
			isDir,
			int64(f.UncompressedSize64),
			int64(f.CompressedSize64),
			f.Modified,
			encrypted,
		))
	}
	return finalizeArchiveInfo("zip", archiveSize, entries, truncated, pwProtected), nil
}

func inspectRar(ctx context.Context, absPath string, archiveSize int64, password string) (*ArchiveInfo, error) {
	opts := []rardecode.Option{rardecode.MaxDictionarySize(maxRarDictBytes)}
	if password != "" {
		opts = append(opts, rardecode.Password(password))
	}

	files, err := rardecode.List(absPath, opts...)
	if err != nil {
		if isPasswordError(err) {
			return nil, ErrPasswordRequired
		}
		return nil, fmt.Errorf("open rar: %w", err)
	}

	entries := make([]Entry, 0, min(len(files), MaxInspectEntries))
	truncated := false
	pwProtected := false

	for _, f := range files {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		default:
		}
		if len(entries) >= MaxInspectEntries {
			truncated = true
			break
		}
		if f.LinkType != 0 {
			continue
		}
		cleanPath, ok := cleanArchivePath(f.Name)
		if !ok {
			continue
		}
		if f.Encrypted || f.HeaderEncrypted {
			pwProtected = true
		}
		entries = append(entries, makeEntry(
			cleanPath,
			f.IsDir,
			f.UnPackedSize,
			f.PackedSize,
			f.ModificationTime,
			f.Encrypted || f.HeaderEncrypted,
		))
	}
	return finalizeArchiveInfo("rar", archiveSize, entries, truncated, pwProtected), nil
}

func inspectSevenZip(ctx context.Context, absPath string, archiveSize int64, password string) (*ArchiveInfo, error) {
	var (
		r   *sevenzip.ReadCloser
		err error
	)
	if password != "" {
		r, err = sevenzip.OpenReaderWithPassword(absPath, password)
	} else {
		r, err = sevenzip.OpenReader(absPath)
	}
	if err != nil {
		if isPasswordError(err) {
			return nil, ErrPasswordRequired
		}
		return nil, fmt.Errorf("open 7z: %w", err)
	}
	defer r.Close()

	entries := make([]Entry, 0, min(len(r.File), MaxInspectEntries))
	truncated := false
	for _, f := range r.File {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		default:
		}
		if len(entries) >= MaxInspectEntries {
			truncated = true
			break
		}
		if f.Mode()&os.ModeSymlink != 0 {
			continue
		}
		cleanPath, ok := cleanArchivePath(f.Name)
		if !ok {
			continue
		}
		isDir := f.FileInfo().IsDir()
		entries = append(entries, makeEntry(
			cleanPath,
			isDir,
			int64(f.UncompressedSize),
			-1,
			f.Modified,
			false,
		))
	}
	return finalizeArchiveInfo("7z", archiveSize, entries, truncated, password != ""), nil
}

func openTarStream(absPath, format string) (*tar.Reader, func(), error) {
	f, err := os.Open(absPath)
	if err != nil {
		return nil, nil, err
	}
	closers := []io.Closer{f}
	cleanup := func() {
		for i := len(closers) - 1; i >= 0; i-- {
			_ = closers[i].Close()
		}
	}

	var r io.Reader = f
	switch format {
	case "tar.gz":
		gz, err := gzip.NewReader(f)
		if err != nil {
			cleanup()
			return nil, nil, fmt.Errorf("open gzip: %w", err)
		}
		closers = append(closers, gz)
		r = gz
	case "tar.bz2":
		r = bzip2.NewReader(f)
	case "tar.xz":
		xr, err := xz.NewReader(f)
		if err != nil {
			cleanup()
			return nil, nil, fmt.Errorf("open xz: %w", err)
		}
		r = xr
	}
	return tar.NewReader(r), cleanup, nil
}

func inspectTar(ctx context.Context, absPath, format string, archiveSize int64) (*ArchiveInfo, error) {
	tr, cleanup, err := openTarStream(absPath, format)
	if err != nil {
		return nil, err
	}
	defer cleanup()

	entries := make([]Entry, 0, 128)
	truncated := false

	for {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		default:
		}
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("read tar: %w", err)
		}
		if hdr.Typeflag == tar.TypeSymlink || hdr.Typeflag == tar.TypeLink || hdr.Typeflag == tar.TypeXGlobalHeader || hdr.Typeflag == tar.TypeXHeader {
			continue
		}
		if len(entries) >= MaxInspectEntries {
			truncated = true
			break
		}
		cleanPath, ok := cleanArchivePath(hdr.Name)
		if !ok {
			continue
		}
		isDir := hdr.Typeflag == tar.TypeDir || strings.HasSuffix(hdr.Name, "/")
		entries = append(entries, makeEntry(
			cleanPath,
			isDir,
			hdr.Size,
			-1,
			hdr.ModTime,
			false,
		))
	}
	return finalizeArchiveInfo(format, archiveSize, entries, truncated, false), nil
}

type compositeReadCloser struct {
	io.Reader
	closeFn func() error
}

func (c *compositeReadCloser) Close() error {
	if c.closeFn != nil {
		return c.closeFn()
	}
	return nil
}

// OpenEntry opens a single file inside a supported archive for streaming preview or download.
// Callers must close the returned io.ReadCloser.
func OpenEntry(ctx context.Context, absPath, entryPath, password string) (io.ReadCloser, *Entry, error) {
	target, ok := cleanArchivePath(entryPath)
	if !ok {
		return nil, nil, ErrEntryNotFound
	}
	format := DetectFormat(absPath)
	switch format {
	case "zip":
		return openZipEntry(absPath, target)
	case "rar":
		return openRarEntry(absPath, target, password)
	case "7z":
		return openSevenZipEntry(absPath, target, password)
	case "tar", "tar.gz", "tar.bz2", "tar.xz":
		return openTarEntry(ctx, absPath, format, target)
	default:
		return nil, nil, ErrUnsupportedArchive
	}
}

func openZipEntry(absPath, target string) (io.ReadCloser, *Entry, error) {
	r, err := zip.OpenReader(absPath)
	if err != nil {
		return nil, nil, err
	}
	for _, f := range r.File {
		if f.Mode()&os.ModeSymlink != 0 {
			continue
		}
		cp, ok := cleanArchivePath(f.Name)
		if !ok || cp != target {
			continue
		}
		if f.FileInfo().IsDir() || strings.HasSuffix(f.Name, "/") {
			_ = r.Close()
			return nil, nil, ErrEntryIsDir
		}
		if f.Flags&0x1 != 0 {
			_ = r.Close()
			return nil, nil, ErrEntryEncrypted
		}
		rc, err := f.Open()
		if err != nil {
			_ = r.Close()
			return nil, nil, err
		}
		entry := makeEntry(cp, false, int64(f.UncompressedSize64), int64(f.CompressedSize64), f.Modified, false)
		return &compositeReadCloser{
			Reader: rc,
			closeFn: func() error {
				_ = rc.Close()
				return r.Close()
			},
		}, &entry, nil
	}
	_ = r.Close()
	return nil, nil, ErrEntryNotFound
}

func openRarEntry(absPath, target, password string) (io.ReadCloser, *Entry, error) {
	opts := []rardecode.Option{rardecode.MaxDictionarySize(maxRarDictBytes)}
	if password != "" {
		opts = append(opts, rardecode.Password(password))
	}
	files, err := rardecode.List(absPath, opts...)
	if err != nil {
		if isPasswordError(err) {
			return nil, nil, ErrPasswordRequired
		}
		return nil, nil, err
	}
	for _, f := range files {
		if f.LinkType != 0 {
			continue
		}
		cp, ok := cleanArchivePath(f.Name)
		if !ok || cp != target {
			continue
		}
		if f.IsDir {
			return nil, nil, ErrEntryIsDir
		}
		if (f.Encrypted || f.HeaderEncrypted) && password == "" {
			return nil, nil, ErrPasswordRequired
		}
		rc, err := f.Open()
		if err != nil {
			if isPasswordError(err) {
				return nil, nil, ErrPasswordRequired
			}
			return nil, nil, err
		}
		entry := makeEntry(cp, false, f.UnPackedSize, f.PackedSize, f.ModificationTime, f.Encrypted)
		return rc, &entry, nil
	}
	return nil, nil, ErrEntryNotFound
}

func openSevenZipEntry(absPath, target, password string) (io.ReadCloser, *Entry, error) {
	var (
		r   *sevenzip.ReadCloser
		err error
	)
	if password != "" {
		r, err = sevenzip.OpenReaderWithPassword(absPath, password)
	} else {
		r, err = sevenzip.OpenReader(absPath)
	}
	if err != nil {
		if isPasswordError(err) {
			return nil, nil, ErrPasswordRequired
		}
		return nil, nil, err
	}
	for _, f := range r.File {
		if f.Mode()&os.ModeSymlink != 0 {
			continue
		}
		cp, ok := cleanArchivePath(f.Name)
		if !ok || cp != target {
			continue
		}
		if f.FileInfo().IsDir() {
			_ = r.Close()
			return nil, nil, ErrEntryIsDir
		}
		rc, err := f.Open()
		if err != nil {
			_ = r.Close()
			if isPasswordError(err) {
				return nil, nil, ErrPasswordRequired
			}
			return nil, nil, err
		}
		entry := makeEntry(cp, false, int64(f.UncompressedSize), -1, f.Modified, false)
		return &compositeReadCloser{
			Reader: rc,
			closeFn: func() error {
				_ = rc.Close()
				return r.Close()
			},
		}, &entry, nil
	}
	_ = r.Close()
	return nil, nil, ErrEntryNotFound
}

func openTarEntry(ctx context.Context, absPath, format, target string) (io.ReadCloser, *Entry, error) {
	tr, cleanup, err := openTarStream(absPath, format)
	if err != nil {
		return nil, nil, err
	}
	for {
		select {
		case <-ctx.Done():
			cleanup()
			return nil, nil, ctx.Err()
		default:
		}
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			cleanup()
			return nil, nil, ErrEntryNotFound
		}
		if err != nil {
			cleanup()
			return nil, nil, err
		}
		if hdr.Typeflag == tar.TypeSymlink || hdr.Typeflag == tar.TypeLink {
			continue
		}
		cp, ok := cleanArchivePath(hdr.Name)
		if !ok || cp != target {
			continue
		}
		if hdr.Typeflag == tar.TypeDir || strings.HasSuffix(hdr.Name, "/") {
			cleanup()
			return nil, nil, ErrEntryIsDir
		}
		entry := makeEntry(cp, false, hdr.Size, -1, hdr.ModTime, false)
		return &compositeReadCloser{
			Reader: tr,
			closeFn: func() error {
				cleanup()
				return nil
			},
		}, &entry, nil
	}
}

// ExtractArchive safely extracts .zip, .rar, .7z, .tar, .tar.gz, .tar.bz2, or .tar.xz
// with strict Zip Slip, symlink, and Archive Bomb limits.
func ExtractArchive(
	ctx context.Context,
	mountRoot, archiveVirtual, destDirVirtual, password string,
	followSymlinks bool,
	limits ExtractLimits,
	onProgress func(doneFiles, totalFiles int),
) (int, error) {
	format := DetectFormat(archiveVirtual)
	if format == "zip" {
		return ExtractZip(ctx, mountRoot, archiveVirtual, destDirVirtual, followSymlinks, limits, onProgress)
	}

	absArchive, _, err := filgerfs.ResolveSafePath(mountRoot, archiveVirtual, followSymlinks)
	if err != nil {
		return 0, err
	}
	var archiveSize int64
	if st, serr := os.Stat(absArchive); serr == nil {
		archiveSize = st.Size()
	}
	maxBytes, maxFiles := resolveExtractLimits(limits, archiveSize)
	resolved := ExtractLimits{
		MaxTotalBytes: maxBytes,
		MaxFiles:      maxFiles,
	}

	absDest, cleanDest, err := filgerfs.ResolveSafePath(mountRoot, destDirVirtual, followSymlinks)
	if err != nil {
		return 0, err
	}
	if err := os.MkdirAll(absDest, 0o755); err != nil {
		return 0, err
	}

	switch format {
	case "rar":
		return extractRar(ctx, mountRoot, absArchive, cleanDest, password, resolved, onProgress)
	case "7z":
		return extractSevenZip(ctx, mountRoot, absArchive, cleanDest, password, resolved, onProgress)
	case "tar", "tar.gz", "tar.bz2", "tar.xz":
		return extractTar(ctx, mountRoot, absArchive, format, cleanDest, resolved, onProgress)
	default:
		return 0, ErrUnsupportedArchive
	}
}

func writeExtractedFile(absEntry string, rc io.Reader, remaining, limitBytes int64) (int64, error) {
	if err := os.MkdirAll(filepath.Dir(absEntry), 0o755); err != nil {
		return 0, err
	}
	out, err := os.OpenFile(absEntry, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return 0, err
	}
	var (
		n       int64
		copyErr error
	)
	if limitBytes < 0 {
		n, copyErr = io.Copy(out, rc)
	} else {
		n, copyErr = io.Copy(out, io.LimitReader(rc, remaining+1))
	}
	closeErr := out.Close()
	if copyErr != nil {
		_ = os.Remove(absEntry)
		return 0, copyErr
	}
	if closeErr != nil {
		_ = os.Remove(absEntry)
		return 0, closeErr
	}
	if limitBytes >= 0 && n > remaining {
		_ = os.Remove(absEntry)
		return n, wrapZipBombSize(limitBytes)
	}
	return n, nil
}

func extractRar(ctx context.Context, mountRoot, absArchive, cleanDest, password string, limits ExtractLimits, onProgress func(int, int)) (int, error) {
	opts := []rardecode.Option{rardecode.MaxDictionarySize(maxRarDictBytes)}
	if password != "" {
		opts = append(opts, rardecode.Password(password))
	}
	rc, err := rardecode.OpenReader(absArchive, opts...)
	if err != nil {
		if isPasswordError(err) {
			return 0, ErrPasswordRequired
		}
		return 0, err
	}
	defer rc.Close()

	var writtenTotal int64
	extracted := 0
	for {
		select {
		case <-ctx.Done():
			return extracted, ctx.Err()
		default:
		}
		hdr, err := rc.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			if isPasswordError(err) {
				return extracted, ErrPasswordRequired
			}
			return extracted, err
		}
		if hdr.LinkType != 0 {
			return extracted, ErrZipSlip
		}
		entryVirtual, err := validateZipEntryVirtual(cleanDest, hdr.Name)
		if err != nil {
			return extracted, err
		}
		absEntry, _, err := filgerfs.ResolveSafePath(mountRoot, entryVirtual, false)
		if err != nil {
			return extracted, ErrZipSlip
		}
		if hdr.IsDir {
			if err := os.MkdirAll(absEntry, 0o755); err != nil {
				return extracted, err
			}
			continue
		}
		if limits.MaxFiles > 0 && extracted+1 > limits.MaxFiles {
			return extracted, ErrZipBombCount
		}
		n, err := writeExtractedFile(absEntry, rc, limits.MaxTotalBytes-writtenTotal, limits.MaxTotalBytes)
		if err != nil {
			if isPasswordError(err) {
				return extracted, ErrPasswordRequired
			}
			return extracted, err
		}
		writtenTotal += n
		extracted++
		if onProgress != nil {
			onProgress(extracted, extracted+1)
		}
	}
	return extracted, nil
}

func extractSevenZip(ctx context.Context, mountRoot, absArchive, cleanDest, password string, limits ExtractLimits, onProgress func(int, int)) (int, error) {
	var (
		r   *sevenzip.ReadCloser
		err error
	)
	if password != "" {
		r, err = sevenzip.OpenReaderWithPassword(absArchive, password)
	} else {
		r, err = sevenzip.OpenReader(absArchive)
	}
	if err != nil {
		if isPasswordError(err) {
			return 0, ErrPasswordRequired
		}
		return 0, err
	}
	defer r.Close()

	if limits.MaxFiles > 0 && len(r.File) > limits.MaxFiles {
		return 0, ErrZipBombCount
	}
	var writtenTotal int64
	extracted := 0
	total := len(r.File)
	for idx, f := range r.File {
		select {
		case <-ctx.Done():
			return extracted, ctx.Err()
		default:
		}
		if f.Mode()&os.ModeSymlink != 0 {
			return extracted, ErrZipSlip
		}
		entryVirtual, err := validateZipEntryVirtual(cleanDest, f.Name)
		if err != nil {
			return extracted, err
		}
		absEntry, _, err := filgerfs.ResolveSafePath(mountRoot, entryVirtual, false)
		if err != nil {
			return extracted, ErrZipSlip
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(absEntry, 0o755); err != nil {
				return extracted, err
			}
			continue
		}
		rc, err := f.Open()
		if err != nil {
			if isPasswordError(err) {
				return extracted, ErrPasswordRequired
			}
			return extracted, err
		}
		n, werr := writeExtractedFile(absEntry, rc, limits.MaxTotalBytes-writtenTotal, limits.MaxTotalBytes)
		_ = rc.Close()
		if werr != nil {
			if isPasswordError(werr) {
				return extracted, ErrPasswordRequired
			}
			return extracted, werr
		}
		writtenTotal += n
		extracted++
		if onProgress != nil {
			onProgress(idx+1, total)
		}
	}
	return extracted, nil
}

func extractTar(ctx context.Context, mountRoot, absArchive, format, cleanDest string, limits ExtractLimits, onProgress func(int, int)) (int, error) {
	tr, cleanup, err := openTarStream(absArchive, format)
	if err != nil {
		return 0, err
	}
	defer cleanup()

	var writtenTotal int64
	extracted := 0
	for {
		select {
		case <-ctx.Done():
			return extracted, ctx.Err()
		default:
		}
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return extracted, err
		}
		if hdr.Typeflag == tar.TypeXGlobalHeader || hdr.Typeflag == tar.TypeXHeader {
			continue
		}
		if hdr.Typeflag == tar.TypeSymlink || hdr.Typeflag == tar.TypeLink {
			return extracted, ErrZipSlip
		}
		entryVirtual, err := validateZipEntryVirtual(cleanDest, hdr.Name)
		if err != nil {
			return extracted, err
		}
		absEntry, _, err := filgerfs.ResolveSafePath(mountRoot, entryVirtual, false)
		if err != nil {
			return extracted, ErrZipSlip
		}
		if hdr.Typeflag == tar.TypeDir || strings.HasSuffix(hdr.Name, "/") {
			if err := os.MkdirAll(absEntry, 0o755); err != nil {
				return extracted, err
			}
			continue
		}
		if limits.MaxFiles > 0 && extracted+1 > limits.MaxFiles {
			return extracted, ErrZipBombCount
		}
		n, err := writeExtractedFile(absEntry, tr, limits.MaxTotalBytes-writtenTotal, limits.MaxTotalBytes)
		if err != nil {
			return extracted, err
		}
		writtenTotal += n
		extracted++
		if onProgress != nil {
			onProgress(extracted, extracted+1)
		}
	}
	return extracted, nil
}
