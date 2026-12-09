package fs

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	ErrConflict      = errors.New("target already exists")
	ErrSelfRecursion = errors.New("cannot move or copy a directory into itself")
	ErrBinaryFile    = errors.New("file appears to be binary and cannot be edited as text")
	ErrFileTooLarge  = errors.New("file exceeds maximum editable size")
	ErrETagMismatch  = errors.New("file was modified concurrently; refresh before saving")
)

type FileEntry struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	IsDir       bool   `json:"isDir"`
	Size        int64  `json:"size"`
	ModTime     string `json:"modTime"`
	MimeType    string `json:"mimeType"`
	Category    string `json:"category"`
	Ext         string `json:"ext"`
	IsHidden    bool   `json:"isHidden"`
	IsSymlink   bool   `json:"isSymlink"`
	HasSubtitle bool   `json:"hasSubtitle,omitempty"`
	ItemCount   int    `json:"itemCount,omitempty"`
}

type TreeNode struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	HasChildren bool   `json:"hasChildren"`
}

type TextFileContent struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	Content  string `json:"content"`
	Size     int64  `json:"size"`
	ModTime  string `json:"modTime"`
	ETag     string `json:"etag"`
	Language string `json:"language"`
}

type DiskStats struct {
	TotalBytes uint64  `json:"totalBytes"`
	FreeBytes  uint64  `json:"freeBytes"`
	UsedBytes  uint64  `json:"usedBytes"`
	UsedPct    float64 `json:"usedPct"`
}

func DetectCategory(isDir bool, ext, mimeType string) string {
	if isDir {
		return "folder"
	}
	ext = strings.ToLower(ext)
	switch ext {
	case ".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".m2ts", ".mts", ".flv", ".wmv":
		return "video"
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".ico", ".avif", ".svg":
		return "image"
	case ".mp3", ".flac", ".wav", ".ogg", ".m4a", ".aac", ".opus":
		return "audio"
	case ".pdf":
		return "pdf"
	case ".zip", ".tar", ".gz", ".tgz", ".tbz2", ".txz", ".rar", ".7z", ".bz2", ".xz":
		return "archive"
	case ".srt", ".vtt", ".ass", ".ssa":
		return "subtitle"
	case ".go", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".rs", ".java", ".c", ".cpp", ".h", ".cs", ".php", ".rb",
		".html", ".htm", ".css", ".scss", ".json", ".yaml", ".yml", ".toml", ".xml", ".sql", ".sh", ".ps1", ".bat", ".dockerfile", ".env", ".ini", ".conf":
		return "code"
	case ".md", ".markdown", ".txt", ".log", ".csv", ".tsv":
		return "text"
	}
	if strings.HasPrefix(mimeType, "video/") {
		return "video"
	}
	if strings.HasPrefix(mimeType, "image/") {
		return "image"
	}
	if strings.HasPrefix(mimeType, "audio/") {
		return "audio"
	}
	if strings.HasPrefix(mimeType, "text/") {
		return "text"
	}
	return "other"
}

func DetectLanguage(name string) string {
	lower := strings.ToLower(name)
	if lower == "dockerfile" || strings.HasPrefix(lower, "dockerfile.") {
		return "dockerfile"
	}
	if lower == "caddyfile" {
		return "caddyfile"
	}
	ext := strings.ToLower(filepath.Ext(lower))
	switch ext {
	case ".go":
		return "go"
	case ".ts", ".tsx":
		return "typescript"
	case ".js", ".jsx", ".mjs":
		return "javascript"
	case ".json":
		return "json"
	case ".yaml", ".yml":
		return "yaml"
	case ".md", ".markdown":
		return "markdown"
	case ".py":
		return "python"
	case ".html", ".htm", ".xml", ".svg":
		return "html"
	case ".css", ".scss":
		return "css"
	case ".sql":
		return "sql"
	case ".sh", ".bash", ".ps1":
		return "shell"
	default:
		return "plaintext"
	}
}

func IsDangerousInlineExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".html", ".htm", ".xhtml", ".svg", ".svgz", ".xml", ".js", ".mjs", ".swf", ".hta", ".mhtml":
		return true
	default:
		return false
	}
}

func DetectMime(name string, isDir bool) string {
	if isDir {
		return "inode/directory"
	}
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".mkv":
		return "video/x-matroska"
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".mov":
		return "video/quicktime"
	case ".avi":
		return "video/x-msvideo"
	case ".flv":
		return "video/x-flv"
	case ".wmv":
		return "video/x-ms-wmv"
	case ".m2ts", ".mts":
		return "video/mp2t"
	case ".ogv":
		return "video/ogg"
	case ".srt":
		return "application/x-subrip"
	case ".vtt":
		return "text/vtt"
	case ".ass", ".ssa":
		return "text/plain"
	case ".ttf":
		return "font/ttf"
	case ".otf":
		return "font/otf"
	case ".woff":
		return "font/woff"
	case ".woff2":
		return "font/woff2"
	case ".ttc", ".otc":
		return "font/collection"
	case ".webp":
		return "image/webp"
	case ".yaml", ".yml":
		return "text/yaml"
	case ".ts", ".tsx":
		return "text/typescript"
	case ".go":
		return "text/x-go"
	case ".md":
		return "text/markdown"
	case ".flac":
		return "audio/flac"
	}
	if mt := mime.TypeByExtension(ext); mt != "" {
		if idx := strings.IndexByte(mt, ';'); idx > 0 {
			mt = strings.TrimSpace(mt[:idx])
		}
		return mt
	}
	return "application/octet-stream"
}

func ListDir(mountRoot, virtualPath string, followSymlinks, showHidden bool, sortBy, sortDir string) ([]FileEntry, string, error) {
	absDir, cleanVirtual, err := ResolveSafePath(mountRoot, virtualPath, followSymlinks)
	if err != nil {
		return nil, "", err
	}

	dirEntries, err := os.ReadDir(absDir)
	if err != nil {
		return nil, "", err
	}

	// Build lowercase lookup of sidecar subtitles (.srt/.vtt/.ass/.ssa) in this folder and immediate subfolders.
	subtitleBases := make(map[string]struct{})
	hasDedicatedSubfolderTrack := false
	videoCount := 0
	recordSubName := func(n string) {
		ext := strings.ToLower(filepath.Ext(n))
		if ext != ".srt" && ext != ".vtt" && ext != ".ass" && ext != ".ssa" {
			return
		}
		base := strings.ToLower(strings.TrimSuffix(n, filepath.Ext(n)))
		subtitleBases[base] = struct{}{}
		// Also support language suffix like Movie.id.ass, Movie.en.srt, or Movie.subindo.ass
		if dot := strings.LastIndexByte(base, '.'); dot > 0 && len(base)-dot <= 16 {
			subtitleBases[base[:dot]] = struct{}{}
		}
		if sep := strings.LastIndexAny(base, "_- "); sep > 0 && len(base)-sep <= 16 {
			subtitleBases[strings.TrimSpace(base[:sep])] = struct{}{}
		}
	}
	isSubDir := func(name string) bool {
		switch strings.ToLower(strings.TrimSpace(name)) {
		case "subs", "subtitles", "sub", "subtitle", "cc", "captions", "tracks",
			"subindo", "sub indo", "sub_indo", "sub-indo", "subtitle indo", "subtitles indo":
			return true
		default:
			return false
		}
	}
	scannedSubdirs := 0
	for _, de := range dirEntries {
		n := de.Name()
		if !de.IsDir() {
			ext := strings.ToLower(filepath.Ext(n))
			if DetectCategory(false, ext, DetectMime(n, false)) == "video" {
				videoCount++
			}
			recordSubName(n)
			continue
		}
		if strings.HasPrefix(n, ".") || strings.EqualFold(n, TrashDirName) || scannedSubdirs >= 24 {
			continue
		}
		scannedSubdirs++
		subEntries, serr := os.ReadDir(filepath.Join(absDir, n))
		if serr != nil {
			continue
		}
		recognized := isSubDir(n)
		for idx, se := range subEntries {
			if idx >= 150 {
				break
			}
			if se.IsDir() {
				if recognized {
					// Subs/<videoStem>/* -> mark videoStem as having subtitles if folder contains any subtitle file.
					if nested, nerr := os.ReadDir(filepath.Join(absDir, n, se.Name())); nerr == nil {
						for _, ne := range nested {
							if !ne.IsDir() {
								neExt := strings.ToLower(filepath.Ext(ne.Name()))
								if neExt == ".srt" || neExt == ".vtt" || neExt == ".ass" || neExt == ".ssa" {
									subtitleBases[strings.ToLower(se.Name())] = struct{}{}
									break
								}
							}
						}
					}
				}
				continue
			}
			recordSubName(se.Name())
			if recognized {
				seExt := strings.ToLower(filepath.Ext(se.Name()))
				if seExt == ".srt" || seExt == ".vtt" || seExt == ".ass" || seExt == ".ssa" {
					hasDedicatedSubfolderTrack = true
				}
			}
		}
	}

	entries := make([]FileEntry, 0, len(dirEntries))
	for _, de := range dirEntries {
		name := de.Name()
		if strings.EqualFold(name, TrashDirName) {
			continue
		}

		fullPath := filepath.Join(absDir, name)
		hidden := IsHidden(name, fullPath)
		if hidden && !showHidden {
			continue
		}

		linfo, err := os.Lstat(fullPath)
		if err != nil {
			continue
		}
		isSym := linfo.Mode()&os.ModeSymlink != 0
		info := linfo
		if isSym {
			if !followSymlinks {
				continue
			}
			// Verify symlink target stays inside sandbox root.
			if _, _, serr := ResolveSafePath(mountRoot, path.Join(cleanVirtual, name), true); serr != nil {
				continue
			}
			if sinfo, serr := os.Stat(fullPath); serr == nil {
				info = sinfo
			}
		}

		isDir := info.IsDir()
		ext := ""
		if !isDir {
			ext = strings.ToLower(filepath.Ext(name))
		}
		mt := DetectMime(name, isDir)
		cat := DetectCategory(isDir, ext, mt)

		var childVirtual string
		if cleanVirtual == "/" {
			childVirtual = "/" + name
		} else {
			childVirtual = cleanVirtual + "/" + name
		}

		fe := FileEntry{
			Name:      name,
			Path:      childVirtual,
			IsDir:     isDir,
			Size:      info.Size(),
			ModTime:   info.ModTime().UTC().Format(time.RFC3339),
			MimeType:  mt,
			Category:  cat,
			Ext:       ext,
			IsHidden:  hidden,
			IsSymlink: isSym,
		}
		if isDir {
			fe.Size = 0
		}
		if cat == "video" {
			base := strings.ToLower(strings.TrimSuffix(name, filepath.Ext(name)))
			if _, ok := subtitleBases[base]; ok || (videoCount == 1 && hasDedicatedSubfolderTrack) {
				fe.HasSubtitle = true
			}
		}
		entries = append(entries, fe)
	}

	sortEntries(entries, sortBy, sortDir)
	return entries, cleanVirtual, nil
}

func sortEntries(entries []FileEntry, sortBy, sortDir string) {
	desc := strings.EqualFold(sortDir, "desc")
	sort.Slice(entries, func(i, j int) bool {
		// Folders always appear before files (desktop OS convention).
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		var less bool
		switch strings.ToLower(sortBy) {
		case "size":
			if entries[i].Size != entries[j].Size {
				less = entries[i].Size < entries[j].Size
			} else {
				less = strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
			}
		case "modified", "modtime", "date":
			if entries[i].ModTime != entries[j].ModTime {
				less = entries[i].ModTime < entries[j].ModTime
			} else {
				less = strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
			}
		case "type", "category":
			if entries[i].Category != entries[j].Category {
				less = entries[i].Category < entries[j].Category
			} else {
				less = strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
			}
		default:
			less = strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
		}
		if desc {
			return !less
		}
		return less
	})
}

func ListTree(mountRoot, virtualPath string, followSymlinks, showHidden bool) ([]TreeNode, error) {
	absDir, cleanVirtual, err := ResolveSafePath(mountRoot, virtualPath, followSymlinks)
	if err != nil {
		return nil, err
	}
	dirEntries, err := os.ReadDir(absDir)
	if err != nil {
		return nil, err
	}

	nodes := make([]TreeNode, 0)
	for _, de := range dirEntries {
		name := de.Name()
		if strings.EqualFold(name, TrashDirName) {
			continue
		}
		fullPath := filepath.Join(absDir, name)
		if !showHidden && IsHidden(name, fullPath) {
			continue
		}
		linfo, err := os.Lstat(fullPath)
		if err != nil {
			continue
		}
		isDir := linfo.IsDir()
		if linfo.Mode()&os.ModeSymlink != 0 {
			if !followSymlinks {
				continue
			}
			if sinfo, serr := os.Stat(fullPath); serr == nil {
				isDir = sinfo.IsDir()
			}
		}
		if !isDir {
			continue
		}
		childVirtual := "/" + name
		if cleanVirtual != "/" {
			childVirtual = cleanVirtual + "/" + name
		}
		hasChildren := false
		if sub, serr := os.ReadDir(fullPath); serr == nil {
			for _, sd := range sub {
				if sd.IsDir() && !strings.EqualFold(sd.Name(), TrashDirName) {
					hasChildren = true
					break
				}
			}
		}
		nodes = append(nodes, TreeNode{
			Name:        name,
			Path:        childVirtual,
			HasChildren: hasChildren,
		})
	}
	sort.Slice(nodes, func(i, j int) bool {
		return strings.ToLower(nodes[i].Name) < strings.ToLower(nodes[j].Name)
	})
	return nodes, nil
}

func StatEntry(mountRoot, virtualPath string, followSymlinks bool) (*FileEntry, error) {
	absPath, cleanVirtual, err := ResolveSafePath(mountRoot, virtualPath, followSymlinks)
	if err != nil {
		return nil, err
	}
	linfo, err := os.Lstat(absPath)
	if err != nil {
		return nil, err
	}
	isSym := linfo.Mode()&os.ModeSymlink != 0
	info := linfo
	if isSym {
		if !followSymlinks {
			return nil, ErrSymlinkBlocked
		}
		if sinfo, serr := os.Stat(absPath); serr == nil {
			info = sinfo
		}
	}
	name := path.Base(cleanVirtual)
	if cleanVirtual == "/" {
		name = "/"
	}
	isDir := info.IsDir()
	ext := ""
	if !isDir {
		ext = strings.ToLower(filepath.Ext(name))
	}
	mt := DetectMime(name, isDir)
	fe := &FileEntry{
		Name:      name,
		Path:      cleanVirtual,
		IsDir:     isDir,
		Size:      info.Size(),
		ModTime:   info.ModTime().UTC().Format(time.RFC3339),
		MimeType:  mt,
		Category:  DetectCategory(isDir, ext, mt),
		Ext:       ext,
		IsHidden:  IsHidden(name, absPath),
		IsSymlink: isSym,
	}
	if isDir {
		fe.Size = 0
		if sub, err := os.ReadDir(absPath); err == nil {
			count := 0
			for _, s := range sub {
				if !strings.EqualFold(s.Name(), TrashDirName) {
					count++
				}
			}
			fe.ItemCount = count
		}
	}
	return fe, nil
}

func Mkdir(mountRoot, parentVirtual, name string, followSymlinks bool) (*FileEntry, error) {
	if err := ValidateSegment(name); err != nil {
		return nil, err
	}
	targetVirtual := path.Join(parentVirtual, name)
	absTarget, cleanVirtual, err := ResolveSafePath(mountRoot, targetVirtual, followSymlinks)
	if err != nil {
		return nil, err
	}
	if _, err := os.Lstat(absTarget); err == nil {
		return nil, ErrConflict
	}
	if err := os.Mkdir(absTarget, 0o755); err != nil {
		return nil, err
	}
	return StatEntry(mountRoot, cleanVirtual, followSymlinks)
}

func Touch(mountRoot, parentVirtual, name string, followSymlinks bool) (*FileEntry, error) {
	if err := ValidateSegment(name); err != nil {
		return nil, err
	}
	targetVirtual := path.Join(parentVirtual, name)
	absTarget, cleanVirtual, err := ResolveSafePath(mountRoot, targetVirtual, followSymlinks)
	if err != nil {
		return nil, err
	}
	if _, err := os.Lstat(absTarget); err == nil {
		return nil, ErrConflict
	}
	f, err := os.OpenFile(absTarget, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, err
	}
	_ = f.Close()
	return StatEntry(mountRoot, cleanVirtual, followSymlinks)
}

func Rename(mountRoot, srcVirtual, newName string, followSymlinks bool) (*FileEntry, error) {
	if err := ValidateSegment(newName); err != nil {
		return nil, err
	}
	absSrc, cleanSrc, err := ResolveSafePath(mountRoot, srcVirtual, followSymlinks)
	if err != nil {
		return nil, err
	}
	if cleanSrc == "/" {
		return nil, ErrInvalidName
	}
	parentVirtual := path.Dir(cleanSrc)
	dstVirtual := path.Join(parentVirtual, newName)
	absDst, cleanDst, err := ResolveSafePath(mountRoot, dstVirtual, followSymlinks)
	if err != nil {
		return nil, err
	}
	if absSrc == absDst {
		return StatEntry(mountRoot, cleanDst, followSymlinks)
	}
	if _, err := os.Lstat(absDst); err == nil && !strings.EqualFold(absSrc, absDst) {
		return nil, ErrConflict
	}
	if err := os.Rename(absSrc, absDst); err != nil {
		return nil, err
	}
	return StatEntry(mountRoot, cleanDst, followSymlinks)
}

func CopyPath(srcMountRoot, srcVirtual, dstMountRoot, dstDirVirtual string, followSymlinks bool, conflict string) (string, error) {
	absSrc, cleanSrc, err := ResolveSafePath(srcMountRoot, srcVirtual, followSymlinks)
	if err != nil {
		return "", err
	}
	if cleanSrc == "/" {
		return "", ErrInvalidName
	}
	absDstDir, cleanDstDir, err := ResolveSafePath(dstMountRoot, dstDirVirtual, followSymlinks)
	if err != nil {
		return "", err
	}
	dstInfo, err := os.Stat(absDstDir)
	if err != nil || !dstInfo.IsDir() {
		return "", errors.New("destination must be an existing directory")
	}

	baseName := filepath.Base(absSrc)
	targetAbs, targetName, err := resolveConflictTarget(absDstDir, baseName, conflict)
	if err != nil {
		return "", err
	}
	if targetAbs == "" {
		// skipped
		return "", nil
	}

	// Prevent copying directory into itself.
	if isWithinRoot(absSrc, absDstDir) {
		return "", ErrSelfRecursion
	}

	if err := copyRecursive(absSrc, targetAbs); err != nil {
		return "", err
	}
	return path.Join(cleanDstDir, targetName), nil
}

func MovePath(srcMountRoot, srcVirtual, dstMountRoot, dstDirVirtual string, followSymlinks bool, conflict string) (string, error) {
	absSrc, cleanSrc, err := ResolveSafePath(srcMountRoot, srcVirtual, followSymlinks)
	if err != nil {
		return "", err
	}
	if cleanSrc == "/" {
		return "", ErrInvalidName
	}
	absDstDir, cleanDstDir, err := ResolveSafePath(dstMountRoot, dstDirVirtual, followSymlinks)
	if err != nil {
		return "", err
	}
	dstInfo, err := os.Stat(absDstDir)
	if err != nil || !dstInfo.IsDir() {
		return "", errors.New("destination must be an existing directory")
	}

	if isWithinRoot(absSrc, absDstDir) {
		return "", ErrSelfRecursion
	}

	baseName := filepath.Base(absSrc)
	targetAbs, targetName, err := resolveConflictTarget(absDstDir, baseName, conflict)
	if err != nil {
		return "", err
	}
	if targetAbs == "" {
		return "", nil
	}
	if filepath.Clean(absSrc) == filepath.Clean(targetAbs) {
		return path.Join(cleanDstDir, targetName), nil
	}

	if conflict == "overwrite" {
		_ = os.RemoveAll(targetAbs)
	}

	if err := os.Rename(absSrc, targetAbs); err != nil {
		// Cross-device/cross-drive fallback: copy then remove original.
		if cerr := copyRecursive(absSrc, targetAbs); cerr != nil {
			return "", cerr
		}
		if rerr := os.RemoveAll(absSrc); rerr != nil {
			return "", rerr
		}
	}
	return path.Join(cleanDstDir, targetName), nil
}

func resolveConflictTarget(dstDirAbs, baseName, conflict string) (string, string, error) {
	if conflict == "" {
		conflict = "rename"
	}
	candidate := filepath.Join(dstDirAbs, baseName)
	if _, err := os.Lstat(candidate); os.IsNotExist(err) {
		return candidate, baseName, nil
	}
	switch conflict {
	case "overwrite":
		return candidate, baseName, nil
	case "skip":
		return "", "", nil
	case "rename":
		ext := filepath.Ext(baseName)
		stem := strings.TrimSuffix(baseName, ext)
		for i := 1; i <= 9999; i++ {
			altName := fmt.Sprintf("%s (%d)%s", stem, i, ext)
			alt := filepath.Join(dstDirAbs, altName)
			if _, err := os.Lstat(alt); os.IsNotExist(err) {
				return alt, altName, nil
			}
		}
		return "", "", ErrConflict
	default:
		return "", "", ErrConflict
	}
}

func copyRecursive(src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if info.IsDir() {
		if err := os.MkdirAll(dst, info.Mode().Perm()); err != nil {
			return err
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, e := range entries {
			if strings.EqualFold(e.Name(), TrashDirName) {
				continue
			}
			if err := copyRecursive(filepath.Join(src, e.Name()), filepath.Join(dst, e.Name())); err != nil {
				return err
			}
		}
		return nil
	}
	return copyFile(src, dst, info.Mode().Perm())
}

func copyFile(src, dst string, perm os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

func ComputeETag(info os.FileInfo) string {
	return fmt.Sprintf(`"%d-%d"`, info.ModTime().UTC().UnixNano(), info.Size())
}

func ReadTextFile(mountRoot, virtualPath string, followSymlinks bool, maxBytes int64) (*TextFileContent, error) {
	absPath, cleanVirtual, err := ResolveSafePath(mountRoot, virtualPath, followSymlinks)
	if err != nil {
		return nil, err
	}
	info, err := os.Stat(absPath)
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, errors.New("cannot read directory as text")
	}
	if maxBytes > 0 && info.Size() > maxBytes {
		return nil, ErrFileTooLarge
	}

	raw, err := os.ReadFile(absPath)
	if err != nil {
		return nil, err
	}
	if len(raw) > 0 {
		sample := raw
		if len(sample) > 4096 {
			sample = sample[:4096]
		}
		if bytes.IndexByte(sample, 0) >= 0 {
			return nil, ErrBinaryFile
		}
		if !utf8.Valid(raw) {
			ct := http.DetectContentType(sample)
			if !strings.HasPrefix(ct, "text/") && !strings.Contains(ct, "json") && !strings.Contains(ct, "xml") {
				return nil, ErrBinaryFile
			}
		}
	}

	name := filepath.Base(absPath)
	return &TextFileContent{
		Path:     cleanVirtual,
		Name:     name,
		Content:  string(raw),
		Size:     info.Size(),
		ModTime:  info.ModTime().UTC().Format(time.RFC3339),
		ETag:     ComputeETag(info),
		Language: DetectLanguage(name),
	}, nil
}

func WriteTextFile(mountRoot, virtualPath, content, expectedETag string, followSymlinks bool, maxBytes int64) (*TextFileContent, error) {
	if maxBytes > 0 && int64(len(content)) > maxBytes {
		return nil, ErrFileTooLarge
	}
	absPath, cleanVirtual, err := ResolveSafePath(mountRoot, virtualPath, followSymlinks)
	if err != nil {
		return nil, err
	}
	if info, err := os.Stat(absPath); err == nil {
		if info.IsDir() {
			return nil, errors.New("cannot write text to a directory")
		}
		if expectedETag != "" && ComputeETag(info) != expectedETag {
			return nil, ErrETagMismatch
		}
	}

	// Atomic write via temp file in same directory.
	tmpFile, err := os.CreateTemp(filepath.Dir(absPath), ".filger-edit-*")
	if err != nil {
		return nil, err
	}
	tmpPath := tmpFile.Name()
	if _, err := tmpFile.WriteString(content); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return nil, err
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return nil, err
	}
	if err := os.Rename(tmpPath, absPath); err != nil {
		// Windows fallback if rename over existing fails.
		_ = os.Remove(tmpPath)
		if werr := os.WriteFile(absPath, []byte(content), 0o644); werr != nil {
			return nil, werr
		}
	}

	info, err := os.Stat(absPath)
	if err != nil {
		return nil, err
	}
	name := filepath.Base(absPath)
	return &TextFileContent{
		Path:     cleanVirtual,
		Name:     name,
		Content:  content,
		Size:     info.Size(),
		ModTime:  info.ModTime().UTC().Format(time.RFC3339),
		ETag:     ComputeETag(info),
		Language: DetectLanguage(name),
	}, nil
}
