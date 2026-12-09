package media

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

const (
	maxFontFileBytes     = 64 * 1024 * 1024 // 64 MiB (CJK TTC/OTF collections can be 20-40 MB)
	maxWOFFTableBytes    = 4 * 1024 * 1024
	maxDiscoveredFonts   = 400
	maxFontDirsToScan    = 80
	maxFontRecursiveDeep = 3
)

// SubtitleFont describes a discovered external font face usable by Styled ASS/SSA subtitles.
type SubtitleFont struct {
	ID              string   `json:"id"`
	FileName        string   `json:"fileName"`
	RelPath         string   `json:"relPath"`
	Format          string   `json:"format"`
	CollectionIndex int      `json:"collectionIndex,omitempty"`
	Families        []string `json:"families"`
	FullNames       []string `json:"fullNames,omitempty"`
	PostScriptNames []string `json:"postScriptNames,omitempty"`
	Weight          int      `json:"weight"`
	Italic          bool     `json:"italic"`
}

type parsedFontFace struct {
	CollectionIndex int
	Families        []string
	FullNames       []string
	PostScriptNames []string
	Weight          int
	Italic          bool
}

type fontMetaCacheEntry struct {
	size    int64
	modNano int64
	faces   []parsedFontFace
}

var (
	fontMetaCacheMu sync.RWMutex
	fontMetaCache   = make(map[string]fontMetaCacheEntry)
)

// IsSupportedFontExt returns true for font file extensions Filger can parse and serve to the video player.
func IsSupportedFontExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".ttf", ".otf", ".woff", ".woff2", ".ttc", ".otc":
		return true
	default:
		return false
	}
}

// FontMimeType returns the proper Content-Type header for a font extension (or extracted SFNT bytes).
func FontMimeType(ext string, extractedSFNT []byte) string {
	switch strings.ToLower(ext) {
	case ".ttf":
		return "font/ttf"
	case ".otf":
		return "font/otf"
	case ".woff":
		return "font/woff"
	case ".woff2":
		return "font/woff2"
	case ".ttc", ".otc":
		if len(extractedSFNT) >= 4 && string(extractedSFNT[:4]) == "OTTO" {
			return "font/otf"
		}
		return "font/ttf"
	default:
		return "application/octet-stream"
	}
}

// isFontDirName recognizes common folder names used to store subtitle font packs.
func isFontDirName(name string) bool {
	lower := strings.ToLower(strings.TrimSpace(name))
	if strings.Contains(lower, "font") {
		return true
	}
	switch lower {
	case "attachments", "attachment", "typefaces", "typeface":
		return true
	}
	tokens := strings.FieldsFunc(lower, func(r rune) bool {
		return !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'))
	})
	for _, tok := range tokens {
		if tok == "attachments" || tok == "attachment" || tok == "typefaces" {
			return true
		}
	}
	return false
}

// DiscoverSubtitleFonts locates external font files (.ttf/.otf/.woff/.woff2/.ttc/.otc)
// near the video and its discovered subtitle tracks, strictly bounded within boundaryRootAbs.
func DiscoverSubtitleFonts(
	videoAbsPath string,
	videoVirtualPath string,
	boundaryRootAbs string,
	discoveredSubs []SubtitleTrack,
	canRead func(virtualPath string) bool,
) []SubtitleFont {
	videoDir := filepath.Clean(filepath.Dir(videoAbsPath))
	videoVirtualDir := normalizeVirtualDir(path.Dir(videoVirtualPath))
	if boundaryRootAbs == "" {
		boundaryRootAbs = videoDir
	}
	boundaryRootAbs = filepath.Clean(boundaryRootAbs)

	s := &fontScanner{
		boundaryRootAbs: boundaryRootAbs,
		canRead:         canRead,
		seenFiles:       make(map[string]struct{}),
		scannedDirs:     make(map[string]int),
		results:         make([]SubtitleFont, 0),
	}

	// 1. Same folder as the video (non-recursive).
	s.scanDir(videoDir, videoVirtualDir, 0)

	// 2. Subfolders of the video directory.
	if entries, err := os.ReadDir(videoDir); err == nil {
		// First pass: recognized font directories recursively (up to depth 3).
		for _, e := range entries {
			if !e.IsDir() || isHiddenOrTrashDir(e.Name()) {
				continue
			}
			if isFontDirName(e.Name()) {
				s.scanDir(filepath.Join(videoDir, e.Name()), joinVirtualPath(videoVirtualDir, e.Name()), maxFontRecursiveDeep)
			}
		}

		// Second pass: other immediate subfolders (1 level + any nested Fonts/ directory).
		for _, e := range entries {
			if !e.IsDir() || isHiddenOrTrashDir(e.Name()) || isFontDirName(e.Name()) {
				continue
			}
			subAbs := filepath.Join(videoDir, e.Name())
			subVirt := joinVirtualPath(videoVirtualDir, e.Name())
			s.scanDir(subAbs, subVirt, 0)
			s.scanChildFontDirs(subAbs, subVirt)
		}
	}

	// 3. Directories containing discovered subtitle tracks + their font subfolders.
	seenSubDirs := make(map[string]struct{})
	for _, tr := range discoveredSubs {
		subVirtDir := normalizeVirtualDir(path.Dir(tr.RelPath))
		if subVirtDir == videoVirtualDir {
			continue
		}
		if _, ok := seenSubDirs[subVirtDir]; ok {
			continue
		}
		seenSubDirs[subVirtDir] = struct{}{}

		relFromVideo, ok := relativeSubpathFromVirtual(videoVirtualDir, subVirtDir)
		if !ok {
			continue
		}
		subAbsDir := filepath.Join(videoDir, filepath.FromSlash(relFromVideo))
		s.scanDir(subAbsDir, subVirtDir, 0)
		s.scanChildFontDirs(subAbsDir, subVirtDir)
	}

	// 4. Parent directory's recognized font folder (e.g. /Anime/Season 1/Fonts/ when video is in /Anime/Season 1/Ep01/).
	if videoVirtualDir != "/" {
		parentAbs := filepath.Clean(filepath.Dir(videoDir))
		parentVirt := normalizeVirtualDir(path.Dir(videoVirtualDir))
		if parentAbs != videoDir && s.isWithinBoundary(parentAbs) {
			s.scanChildFontDirs(parentAbs, parentVirt)
		}
	}

	s.sortResults()
	return s.results
}

// DiscoverFontsAroundPath discovers fonts either recursively inside a chosen font directory (isDir=true)
// or around a manually chosen subtitle file (isDir=false: its directory, its Fonts/ subdirs, and parent Fonts/ inside boundary).
func DiscoverFontsAroundPath(
	absPath string,
	virtualPath string,
	boundaryRootAbs string,
	isDir bool,
	canRead func(virtualPath string) bool,
) []SubtitleFont {
	cleanAbs := filepath.Clean(absPath)
	if boundaryRootAbs == "" {
		if isDir {
			boundaryRootAbs = cleanAbs
		} else {
			boundaryRootAbs = filepath.Dir(cleanAbs)
		}
	}
	boundaryRootAbs = filepath.Clean(boundaryRootAbs)

	s := &fontScanner{
		boundaryRootAbs: boundaryRootAbs,
		canRead:         canRead,
		seenFiles:       make(map[string]struct{}),
		scannedDirs:     make(map[string]int),
		results:         make([]SubtitleFont, 0),
	}

	if isDir {
		virtDir := normalizeVirtualDir(virtualPath)
		s.scanDir(cleanAbs, virtDir, maxFontRecursiveDeep)
	} else {
		dirAbs := filepath.Clean(filepath.Dir(cleanAbs))
		dirVirt := normalizeVirtualDir(path.Dir(virtualPath))
		s.scanDir(dirAbs, dirVirt, 0)
		s.scanChildFontDirs(dirAbs, dirVirt)
		if dirVirt != "/" {
			parentAbs := filepath.Clean(filepath.Dir(dirAbs))
			parentVirt := normalizeVirtualDir(path.Dir(dirVirt))
			if parentAbs != dirAbs && s.isWithinBoundary(parentAbs) {
				s.scanChildFontDirs(parentAbs, parentVirt)
			}
		}
	}

	s.sortResults()
	return s.results
}

type fontScanner struct {
	boundaryRootAbs string
	canRead         func(virtualPath string) bool
	seenFiles       map[string]struct{}
	scannedDirs     map[string]int
	dirsCount       int
	fileCount       int
	results         []SubtitleFont
}

func (s *fontScanner) isWithinBoundary(absPath string) bool {
	rel, err := filepath.Rel(s.boundaryRootAbs, filepath.Clean(absPath))
	if err != nil {
		return false
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return false
	}
	return true
}

func (s *fontScanner) scanChildFontDirs(parentAbs, parentVirt string) {
	if s.fileCount >= maxDiscoveredFonts || s.dirsCount >= maxFontDirsToScan {
		return
	}
	if !s.isWithinBoundary(parentAbs) {
		return
	}
	entries, err := os.ReadDir(parentAbs)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !e.IsDir() || isHiddenOrTrashDir(e.Name()) {
			continue
		}
		if isFontDirName(e.Name()) {
			s.scanDir(filepath.Join(parentAbs, e.Name()), joinVirtualPath(parentVirt, e.Name()), maxFontRecursiveDeep)
		}
	}
}

func (s *fontScanner) scanDir(absDir, virtDir string, maxDepth int) {
	if s.fileCount >= maxDiscoveredFonts || s.dirsCount >= maxFontDirsToScan {
		return
	}
	cleanDir := filepath.Clean(absDir)
	if !s.isWithinBoundary(cleanDir) {
		return
	}
	if prevDepth, ok := s.scannedDirs[cleanDir]; ok && prevDepth >= maxDepth {
		return
	}
	if s.canRead != nil && !s.canRead(virtDir) {
		return
	}
	s.scannedDirs[cleanDir] = maxDepth
	s.dirsCount++

	entries, err := os.ReadDir(cleanDir)
	if err != nil {
		return
	}

	for _, e := range entries {
		if s.fileCount >= maxDiscoveredFonts {
			return
		}
		name := e.Name()
		if e.IsDir() {
			if maxDepth > 0 && !isHiddenOrTrashDir(name) {
				s.scanDir(filepath.Join(cleanDir, name), joinVirtualPath(virtDir, name), maxDepth-1)
			}
			continue
		}
		ext := strings.ToLower(filepath.Ext(name))
		if !IsSupportedFontExt(ext) {
			continue
		}
		fileAbs := filepath.Clean(filepath.Join(cleanDir, name))
		if _, dup := s.seenFiles[fileAbs]; dup {
			continue
		}
		fileVirt := joinVirtualPath(virtDir, name)
		if s.canRead != nil && !s.canRead(fileVirt) {
			continue
		}
		s.seenFiles[fileAbs] = struct{}{}
		s.fileCount++

		faces := parseFontFileCached(fileAbs)
		fmtTag := strings.TrimPrefix(ext, ".")
		for _, face := range faces {
			id := fileVirt
			if len(faces) > 1 || face.CollectionIndex > 0 {
				id = fmt.Sprintf("%s#%d", fileVirt, face.CollectionIndex)
			}
			s.results = append(s.results, SubtitleFont{
				ID:              id,
				FileName:        name,
				RelPath:         fileVirt,
				Format:          fmtTag,
				CollectionIndex: face.CollectionIndex,
				Families:        face.Families,
				FullNames:       face.FullNames,
				PostScriptNames: face.PostScriptNames,
				Weight:          face.Weight,
				Italic:          face.Italic,
			})
		}
	}
}

func (s *fontScanner) sortResults() {
	sort.Slice(s.results, func(i, j int) bool {
		if strings.ToLower(s.results[i].RelPath) != strings.ToLower(s.results[j].RelPath) {
			return strings.ToLower(s.results[i].RelPath) < strings.ToLower(s.results[j].RelPath)
		}
		return s.results[i].CollectionIndex < s.results[j].CollectionIndex
	})
}

func isHiddenOrTrashDir(name string) bool {
	return strings.HasPrefix(name, ".") || strings.EqualFold(name, ".filger-trash")
}

func normalizeVirtualDir(p string) string {
	p = strings.TrimSpace(p)
	if p == "" || p == "." {
		return "/"
	}
	return path.Clean("/" + strings.TrimPrefix(p, "/"))
}

func joinVirtualPath(baseDir, name string) string {
	if baseDir == "" || baseDir == "/" || baseDir == "." {
		return path.Clean("/" + name)
	}
	return path.Clean(baseDir + "/" + name)
}

func relativeSubpathFromVirtual(baseVirtDir, targetVirtDir string) (string, bool) {
	base := normalizeVirtualDir(baseVirtDir)
	target := normalizeVirtualDir(targetVirtDir)
	if base == "/" {
		return strings.TrimPrefix(target, "/"), true
	}
	prefix := base + "/"
	if !strings.HasPrefix(target, prefix) {
		return "", false
	}
	return strings.TrimPrefix(target, prefix), true
}

func parseFontFileCached(absPath string) []parsedFontFace {
	st, err := os.Stat(absPath)
	if err != nil || st.IsDir() || st.Size() <= 0 || st.Size() > maxFontFileBytes {
		return []parsedFontFace{fallbackFaceFromFilename(filepath.Base(absPath))}
	}

	fontMetaCacheMu.RLock()
	if cached, ok := fontMetaCache[absPath]; ok && cached.size == st.Size() && cached.modNano == st.ModTime().UnixNano() {
		fontMetaCacheMu.RUnlock()
		return cached.faces
	}
	fontMetaCacheMu.RUnlock()

	faces := parseFontFile(absPath)
	if len(faces) == 0 {
		faces = []parsedFontFace{fallbackFaceFromFilename(filepath.Base(absPath))}
	}

	fontMetaCacheMu.Lock()
	if len(fontMetaCache) > 2048 {
		// Prevent unbounded growth on long-running servers.
		fontMetaCache = make(map[string]fontMetaCacheEntry)
	}
	fontMetaCache[absPath] = fontMetaCacheEntry{
		size:    st.Size(),
		modNano: st.ModTime().UnixNano(),
		faces:   faces,
	}
	fontMetaCacheMu.Unlock()
	return faces
}

func parseFontFile(absPath string) []parsedFontFace {
	fileName := filepath.Base(absPath)
	data, err := os.ReadFile(absPath)
	if err != nil || len(data) < 12 {
		return []parsedFontFace{fallbackFaceFromFilename(fileName)}
	}
	return ParseFontMetadata(data, fileName)
}

// ParseFontMetadata extracts font family/full/PostScript names, weight, and italic metadata
// from TTF, OTF, TTC/OTC, WOFF1, or WOFF2 bytes in pure Go.
func ParseFontMetadata(data []byte, fileName string) []parsedFontFace {
	if len(data) < 12 {
		return []parsedFontFace{fallbackFaceFromFilename(fileName)}
	}

	tag := string(data[:4])
	switch tag {
	case "ttcf":
		numFonts := binary.BigEndian.Uint32(data[8:12])
		if numFonts == 0 {
			return []parsedFontFace{fallbackFaceFromFilename(fileName)}
		}
		if numFonts > 64 {
			numFonts = 64
		}
		if uint64(12)+uint64(numFonts)*4 > uint64(len(data)) {
			return []parsedFontFace{fallbackFaceFromFilename(fileName)}
		}
		faces := make([]parsedFontFace, 0, numFonts)
		for i := uint32(0); i < numFonts; i++ {
			off := binary.BigEndian.Uint32(data[12+i*4 : 16+i*4])
			face, ok := parseSFNTAt(data, off)
			if !ok {
				continue
			}
			face.CollectionIndex = int(i)
			ensureFaceFamily(&face, fileName)
			faces = append(faces, face)
		}
		if len(faces) == 0 {
			return []parsedFontFace{fallbackFaceFromFilename(fileName)}
		}
		return faces

	case "wOFF":
		face, ok := parseWOFF1(data)
		if !ok {
			return []parsedFontFace{fallbackFaceFromFilename(fileName)}
		}
		ensureFaceFamily(&face, fileName)
		return []parsedFontFace{face}

	case "wOF2":
		// WOFF2 uses Brotli-compressed transformed tables; fall back cleanly to filename metadata.
		return []parsedFontFace{fallbackFaceFromFilename(fileName)}

	default:
		if isSFNTSignature(data[:4]) {
			if face, ok := parseSFNTAt(data, 0); ok {
				ensureFaceFamily(&face, fileName)
				return []parsedFontFace{face}
			}
		}
		return []parsedFontFace{fallbackFaceFromFilename(fileName)}
	}
}

func isSFNTSignature(sig []byte) bool {
	if len(sig) < 4 {
		return false
	}
	if sig[0] == 0x00 && sig[1] == 0x01 && sig[2] == 0x00 && sig[3] == 0x00 {
		return true
	}
	s := string(sig[:4])
	return s == "OTTO" || s == "true" || s == "typ1"
}

func parseSFNTAt(data []byte, headerOffset uint32) (parsedFontFace, bool) {
	if uint64(headerOffset)+12 > uint64(len(data)) {
		return parsedFontFace{}, false
	}
	if !isSFNTSignature(data[headerOffset : headerOffset+4]) {
		return parsedFontFace{}, false
	}
	numTables := int(binary.BigEndian.Uint16(data[headerOffset+4 : headerOffset+6]))
	if numTables <= 0 || numTables > 512 {
		return parsedFontFace{}, false
	}
	dirEnd := uint64(headerOffset) + 12 + uint64(numTables)*16
	if dirEnd > uint64(len(data)) {
		return parsedFontFace{}, false
	}

	var nameData, os2Data, headData []byte
	for i := 0; i < numTables; i++ {
		recOff := int(headerOffset) + 12 + i*16
		tblTag := string(data[recOff : recOff+4])
		tblOffset := binary.BigEndian.Uint32(data[recOff+8 : recOff+12])
		tblLength := binary.BigEndian.Uint32(data[recOff+12 : recOff+16])
		if uint64(tblOffset)+uint64(tblLength) > uint64(len(data)) {
			continue
		}
		switch tblTag {
		case "name":
			nameData = data[tblOffset : tblOffset+tblLength]
		case "OS/2":
			os2Data = data[tblOffset : tblOffset+tblLength]
		case "head":
			headData = data[tblOffset : tblOffset+tblLength]
		}
	}
	return parseSFNTTables(nameData, os2Data, headData), true
}

func parseWOFF1(data []byte) (parsedFontFace, bool) {
	if len(data) < 44 || string(data[:4]) != "wOFF" {
		return parsedFontFace{}, false
	}
	numTables := int(binary.BigEndian.Uint16(data[12:14]))
	if numTables <= 0 || numTables > 512 {
		return parsedFontFace{}, false
	}
	if uint64(44)+uint64(numTables)*20 > uint64(len(data)) {
		return parsedFontFace{}, false
	}

	readWOFFTable := func(offset, compLen, origLen uint32) []byte {
		if uint64(offset)+uint64(compLen) > uint64(len(data)) || origLen > maxWOFFTableBytes {
			return nil
		}
		raw := data[offset : offset+compLen]
		if compLen == origLen {
			return raw
		}
		zr, err := zlib.NewReader(bytes.NewReader(raw))
		if err != nil {
			return nil
		}
		defer zr.Close()
		out, err := io.ReadAll(io.LimitReader(zr, int64(maxWOFFTableBytes)))
		if err != nil {
			return nil
		}
		return out
	}

	var nameData, os2Data, headData []byte
	for i := 0; i < numTables; i++ {
		recOff := 44 + i*20
		tblTag := string(data[recOff : recOff+4])
		if tblTag != "name" && tblTag != "OS/2" && tblTag != "head" {
			continue
		}
		tblOff := binary.BigEndian.Uint32(data[recOff+4 : recOff+8])
		compLen := binary.BigEndian.Uint32(data[recOff+8 : recOff+12])
		origLen := binary.BigEndian.Uint32(data[recOff+12 : recOff+16])
		decoded := readWOFFTable(tblOff, compLen, origLen)
		switch tblTag {
		case "name":
			nameData = decoded
		case "OS/2":
			os2Data = decoded
		case "head":
			headData = decoded
		}
	}

	return parseSFNTTables(nameData, os2Data, headData), true
}

func parseSFNTTables(nameData, os2Data, headData []byte) parsedFontFace {
	face := parsedFontFace{
		Weight: 400,
	}

	var subfamilies []string
	if len(nameData) >= 6 {
		count := int(binary.BigEndian.Uint16(nameData[2:4]))
		stringOffset := int(binary.BigEndian.Uint16(nameData[4:6]))
		if 6+count*12 <= len(nameData) && stringOffset <= len(nameData) {
			seenFamily := make(map[string]struct{})
			seenFull := make(map[string]struct{})
			seenPS := make(map[string]struct{})
			seenSub := make(map[string]struct{})

			addUnique := func(dst *[]string, seen map[string]struct{}, val string) {
				val = cleanFontName(val)
				if val == "" {
					return
				}
				key := strings.ToLower(val)
				if _, ok := seen[key]; ok {
					return
				}
				seen[key] = struct{}{}
				*dst = append(*dst, val)
			}

			for i := 0; i < count; i++ {
				recOff := 6 + i*12
				platformID := binary.BigEndian.Uint16(nameData[recOff : recOff+2])
				encodingID := binary.BigEndian.Uint16(nameData[recOff+2 : recOff+4])
				nameID := binary.BigEndian.Uint16(nameData[recOff+6 : recOff+8])
				length := int(binary.BigEndian.Uint16(nameData[recOff+8 : recOff+10]))
				strRelOff := int(binary.BigEndian.Uint16(nameData[recOff+10 : recOff+12]))

				if nameID != 1 && nameID != 2 && nameID != 4 && nameID != 6 && nameID != 16 && nameID != 17 {
					continue
				}
				start := stringOffset + strRelOff
				end := start + length
				if start < 0 || end > len(nameData) || start >= end {
					continue
				}

				val, ok := decodeNameRecord(platformID, encodingID, nameData[start:end])
				if !ok {
					continue
				}
				switch nameID {
				case 1, 16:
					addUnique(&face.Families, seenFamily, val)
				case 4:
					addUnique(&face.FullNames, seenFull, val)
				case 6:
					addUnique(&face.PostScriptNames, seenPS, val)
				case 2, 17:
					addUnique(&subfamilies, seenSub, val)
				}
			}

			// Synthesize "<Family> <Subfamily>" into FullNames for subsetted fonts that omit NameID 4.
			for _, fam := range face.Families {
				for _, sub := range subfamilies {
					if strings.EqualFold(sub, "regular") || strings.EqualFold(sub, "normal") {
						continue
					}
					if !strings.Contains(strings.ToLower(fam), strings.ToLower(sub)) {
						addUnique(&face.FullNames, seenFull, fam+" "+sub)
					}
				}
			}
		}
	}

	hasOS2Weight := false
	if len(os2Data) >= 64 {
		w := int(binary.BigEndian.Uint16(os2Data[4:6]))
		if w >= 1 && w <= 10 {
			w *= 100
		}
		if w >= 100 && w <= 1000 {
			face.Weight = w
			hasOS2Weight = true
		}
		fsSelection := binary.BigEndian.Uint16(os2Data[62:64])
		if fsSelection&0x0001 != 0 || fsSelection&0x0200 != 0 {
			face.Italic = true
		}
		if !hasOS2Weight && fsSelection&0x0020 != 0 {
			face.Weight = 700
			hasOS2Weight = true
		}
	}

	if len(headData) >= 46 {
		macStyle := binary.BigEndian.Uint16(headData[44:46])
		if macStyle&0x0002 != 0 {
			face.Italic = true
		}
		if !hasOS2Weight && macStyle&0x0001 != 0 {
			face.Weight = 700
			hasOS2Weight = true
		}
	}

	if !hasOS2Weight || !face.Italic {
		for _, sub := range subfamilies {
			w, it := inferStyleFromText(sub)
			if !hasOS2Weight && w != 400 {
				face.Weight = w
				hasOS2Weight = true
			}
			if it {
				face.Italic = true
			}
		}
	}

	return face
}

func decodeNameRecord(platformID, encodingID uint16, raw []byte) (string, bool) {
	switch platformID {
	case 0, 3:
		// Unicode & Windows platforms store strings as UTF-16BE.
		if len(raw) < 2 {
			return "", false
		}
		return decodeUTF16(raw, binary.BigEndian), true
	case 1:
		// Macintosh Roman (ASCII subset is safe without a full MacRoman table).
		if encodingID != 0 {
			return "", false
		}
		var b strings.Builder
		b.Grow(len(raw))
		for _, c := range raw {
			if c >= 0x20 && c < 0x7F {
				b.WriteByte(c)
			}
		}
		return b.String(), b.Len() > 0
	default:
		return "", false
	}
}

func cleanFontName(s string) string {
	s = strings.ReplaceAll(s, "\x00", "")
	return strings.TrimSpace(s)
}

func ensureFaceFamily(face *parsedFontFace, fileName string) {
	if len(face.Families) > 0 {
		return
	}
	if len(face.FullNames) > 0 {
		face.Families = []string{face.FullNames[0]}
		return
	}
	if len(face.PostScriptNames) > 0 {
		face.Families = []string{face.PostScriptNames[0]}
		return
	}
	fb := fallbackFaceFromFilename(fileName)
	face.Families = fb.Families
	if face.Weight == 400 && fb.Weight != 400 {
		face.Weight = fb.Weight
	}
	if !face.Italic && fb.Italic {
		face.Italic = fb.Italic
	}
}

func fallbackFaceFromFilename(fileName string) parsedFontFace {
	stem := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	weight, italic := inferStyleFromText(stem)
	// Strip common trailing weight/style suffixes to get a cleaner base family hint, while keeping full stem too.
	cleaned := strings.TrimSpace(strings.NewReplacer("_", " ", "-", " ").Replace(stem))
	families := []string{}
	if cleaned != "" {
		families = append(families, cleaned)
	}
	if stem != "" && !strings.EqualFold(stem, cleaned) {
		families = append(families, stem)
	}
	return parsedFontFace{
		Families:  families,
		FullNames: families,
		Weight:    weight,
		Italic:    italic,
	}
}

func inferStyleFromText(s string) (weight int, italic bool) {
	lower := strings.ToLower(s)
	weight = 400
	if strings.Contains(lower, "italic") || strings.Contains(lower, "oblique") {
		italic = true
	}
	switch {
	case strings.Contains(lower, "extrabold") || strings.Contains(lower, "extra bold") || strings.Contains(lower, "ultrabold"):
		weight = 800
	case strings.Contains(lower, "semibold") || strings.Contains(lower, "semi bold") || strings.Contains(lower, "demibold") || strings.Contains(lower, "demi bold"):
		weight = 600
	case strings.Contains(lower, "black") || strings.Contains(lower, "heavy"):
		weight = 900
	case strings.Contains(lower, "bold"):
		weight = 700
	case strings.Contains(lower, "medium"):
		weight = 500
	case strings.Contains(lower, "extralight") || strings.Contains(lower, "ultralight"):
		weight = 200
	case strings.Contains(lower, "light"):
		weight = 300
	case strings.Contains(lower, "thin") || strings.Contains(lower, "hairline"):
		weight = 100
	}
	return weight, italic
}

// ExtractTTCFont extracts a single standalone SFNT (.ttf or .otf) binary from a .ttc/.otc collection
// so browsers (whose FontFace API rejects raw TTC collections) can load the face natively.
func ExtractTTCFont(data []byte, index int) ([]byte, error) {
	if len(data) < 12 || string(data[:4]) != "ttcf" {
		return nil, errors.New("not a TTC/OTC font collection")
	}
	numFonts := binary.BigEndian.Uint32(data[8:12])
	if index < 0 || uint32(index) >= numFonts || numFonts > 64 {
		return nil, errors.New("font collection index out of range")
	}
	if uint64(12)+uint64(numFonts)*4 > uint64(len(data)) {
		return nil, errors.New("truncated TTC header")
	}

	headerOffset := binary.BigEndian.Uint32(data[12+index*4 : 16+index*4])
	if uint64(headerOffset)+12 > uint64(len(data)) {
		return nil, errors.New("invalid SFNT header offset inside TTC")
	}
	if !isSFNTSignature(data[headerOffset : headerOffset+4]) {
		return nil, errors.New("unsupported SFNT signature inside TTC")
	}

	numTables := int(binary.BigEndian.Uint16(data[headerOffset+4 : headerOffset+6]))
	if numTables <= 0 || numTables > 512 {
		return nil, errors.New("invalid SFNT table count inside TTC")
	}
	if uint64(headerOffset)+12+uint64(numTables)*16 > uint64(len(data)) {
		return nil, errors.New("truncated SFNT table directory inside TTC")
	}

	type tableRef struct {
		tag      [4]byte
		checksum uint32
		offset   uint32
		length   uint32
	}
	tables := make([]tableRef, numTables)
	totalPayload := 0
	for i := 0; i < numTables; i++ {
		recOff := int(headerOffset) + 12 + i*16
		var ref tableRef
		copy(ref.tag[:], data[recOff:recOff+4])
		ref.checksum = binary.BigEndian.Uint32(data[recOff+4 : recOff+8])
		ref.offset = binary.BigEndian.Uint32(data[recOff+8 : recOff+12])
		ref.length = binary.BigEndian.Uint32(data[recOff+12 : recOff+16])
		if uint64(ref.offset)+uint64(ref.length) > uint64(len(data)) {
			return nil, errors.New("truncated SFNT table payload inside TTC")
		}
		tables[i] = ref
		paddedLen := (int(ref.length) + 3) &^ 3
		totalPayload += paddedLen
	}

	outSize := 12 + numTables*16 + totalPayload
	if outSize > maxFontFileBytes {
		return nil, errors.New("extracted font exceeds size limit")
	}
	out := make([]byte, outSize)
	// Copy 12-byte SFNT offset table header verbatim.
	copy(out[:12], data[headerOffset:headerOffset+12])

	curOffset := 12 + numTables*16
	for i, ref := range tables {
		recOut := 12 + i*16
		copy(out[recOut:recOut+4], ref.tag[:])
		binary.BigEndian.PutUint32(out[recOut+4:recOut+8], ref.checksum)
		binary.BigEndian.PutUint32(out[recOut+8:recOut+12], uint32(curOffset))
		binary.BigEndian.PutUint32(out[recOut+12:recOut+16], ref.length)

		copy(out[curOffset:curOffset+int(ref.length)], data[ref.offset:ref.offset+ref.length])
		curOffset += (int(ref.length) + 3) &^ 3
	}
	return out, nil
}
