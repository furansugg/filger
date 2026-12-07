package media

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
)

type SubtitleTrack struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Lang     string `json:"lang"`
	FileName string `json:"fileName"`
	RelPath  string `json:"relPath"`
	Format   string `json:"format"`
}

var (
	srtTimeRe      = regexp.MustCompile(`(\d{1,2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}),(\d{3})`)
	assOverrideRe  = regexp.MustCompile(`\{([^}]*)\}`)
	assDrawingRe   = regexp.MustCompile(`\\p([1-9]\d*)`)
	assTopAlignRe  = regexp.MustCompile(`\\an[789]\b`)
)

// IsSupportedSubtitleExt returns true for sidecar subtitle extensions Filger can serve/render.
func IsSupportedSubtitleExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".srt", ".vtt", ".ass", ".ssa":
		return true
	default:
		return false
	}
}

func isVideoExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".m2ts", ".mts", ".flv", ".wmv", ".ogv":
		return true
	default:
		return false
	}
}

func isSubtitleDirName(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "subs", "subtitles", "sub", "subtitle", "cc", "captions", "tracks",
		"subindo", "sub indo", "sub_indo", "sub-indo", "subtitle indo", "subtitles indo":
		return true
	default:
		return false
	}
}

var leadingTrackNumRe = regexp.MustCompile(`^\d+\s*[_\-. ]\s*`)

func isKnownLangToken(token string) bool {
	switch strings.ToLower(strings.TrimSpace(token)) {
	case "id", "ind", "ina", "indo", "subindo", "indonesian",
		"en", "eng", "english",
		"ja", "jp", "jpn", "japanese",
		"ko", "kor", "korean",
		"zh", "chi", "zho", "chs", "cht", "chinese",
		"ms", "msa", "may", "malay",
		"es", "spa", "spanish",
		"fr", "fra", "french",
		"de", "deu", "ger", "german",
		"pt", "por", "portuguese",
		"ru", "rus", "russian",
		"ar", "ara", "arabic",
		"th", "tha", "thai",
		"vi", "vie", "vietnamese",
		"forced", "sdh", "cc", "signs", "songs", "full":
		return true
	default:
		return false
	}
}

func matchSubtitleStem(fileName, videoStem string) (matched bool, lang string, label string) {
	ext := strings.ToLower(filepath.Ext(fileName))
	fmtTag := strings.TrimPrefix(ext, ".")
	stem := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	stemLower := strings.ToLower(stem)
	videoStemLower := strings.ToLower(videoStem)

	if stemLower == videoStemLower {
		return true, "und", "Default (" + strings.ToUpper(fmtTag) + ")"
	}
	if strings.HasPrefix(stemLower, videoStemLower+".") {
		suffix := strings.TrimSpace(stem[len(videoStem)+1:])
		if suffix != "" && !strings.Contains(suffix, "/") && len(suffix) <= 32 {
			langCode := strings.ToLower(suffix)
			lbl := friendlyLangLabel(langCode)
			if fmtTag == "ass" || fmtTag == "ssa" {
				lbl += " (" + strings.ToUpper(fmtTag) + ")"
			}
			return true, langCode, lbl
		}
	}
	// Also support common separators like Video_id.ass, Video-en.srt, Video [id].ass when suffix is a known language tag.
	if len(stem) > len(videoStem)+1 && strings.HasPrefix(stemLower, videoStemLower) {
		rest := stem[len(videoStem):]
		first := rest[0]
		if first == '_' || first == '-' || first == ' ' {
			token := strings.TrimSpace(rest[1:])
			token = strings.Trim(token, "[]()")
			if isKnownLangToken(token) {
				langCode := strings.ToLower(token)
				lbl := friendlyLangLabel(langCode)
				if fmtTag == "ass" || fmtTag == "ssa" {
					lbl += " (" + strings.ToUpper(fmtTag) + ")"
				}
				return true, langCode, lbl
			}
		}
	}
	return false, "", ""
}

func labelFromDedicatedSubFile(fileName string) (lang string, label string) {
	ext := strings.ToLower(filepath.Ext(fileName))
	fmtTag := strings.TrimPrefix(ext, ".")
	stem := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	cleaned := strings.TrimSpace(leadingTrackNumRe.ReplaceAllString(stem, ""))
	if cleaned == "" {
		cleaned = stem
	}
	lang = "und"
	lbl := cleaned
	lowerCleaned := strings.ToLower(cleaned)
	if isKnownLangToken(lowerCleaned) {
		lang = normalizeLangCode(lowerCleaned)
		lbl = friendlyLangLabel(lowerCleaned)
	} else {
		// Try first token (e.g. "Indonesian (Forced)" or "en-US")
		fields := strings.FieldsFunc(cleaned, func(r rune) bool {
			return r == ' ' || r == '_' || r == '.' || r == '-' || r == '(' || r == ')' || r == '[' || r == ']'
		})
		if len(fields) > 0 && isKnownLangToken(strings.ToLower(fields[0])) {
			lang = normalizeLangCode(strings.ToLower(fields[0]))
			if len(fields) == 1 {
				lbl = friendlyLangLabel(strings.ToLower(fields[0]))
			}
		}
	}
	if fmtTag == "ass" || fmtTag == "ssa" {
		lbl += " (" + strings.ToUpper(fmtTag) + ")"
	}
	return lang, lbl
}

func normalizeLangCode(token string) string {
	switch strings.ToLower(token) {
	case "id", "ind", "ina", "indo", "subindo", "indonesian":
		return "id"
	case "en", "eng", "english":
		return "en"
	case "ja", "jp", "jpn", "japanese":
		return "ja"
	case "ko", "kor", "korean":
		return "ko"
	case "zh", "chi", "zho", "chs", "cht", "chinese":
		return "zh"
	case "ms", "msa", "may", "malay":
		return "ms"
	case "es", "spa", "spanish":
		return "es"
	case "fr", "fra", "french":
		return "fr"
	case "de", "deu", "ger", "german":
		return "de"
	case "pt", "por", "portuguese":
		return "pt"
	case "ru", "rus", "russian":
		return "ru"
	case "ar", "ara", "arabic":
		return "ar"
	case "th", "tha", "thai":
		return "th"
	case "vi", "vie", "vietnamese":
		return "vi"
	default:
		return "und"
	}
}

// DiscoverSidecarSubtitles locates .srt, .vtt, .ass, and .ssa files matching the video in the same folder
// as well as in immediate subfolders (e.g. Subs/, Subtitles/, Subs/<videoStem>/, or custom subtitle folders).
func DiscoverSidecarSubtitles(videoAbsPath, videoVirtualPath string) []SubtitleTrack {
	dir := filepath.Dir(videoAbsPath)
	virtualDir := path.Dir(videoVirtualPath)
	videoName := filepath.Base(videoAbsPath)
	videoStem := strings.TrimSuffix(videoName, filepath.Ext(videoName))
	videoStemLower := strings.ToLower(videoStem)

	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}

	// Count video files in the same folder so single-movie folders can auto-load Subs/*.srt even when filenames differ.
	videoCount := 0
	for _, e := range entries {
		if !e.IsDir() && isVideoExt(filepath.Ext(e.Name())) {
			videoCount++
		}
	}
	singleVideoFolder := videoCount <= 1

	joinVirtual := func(relParts ...string) string {
		parts := make([]string, 0, len(relParts)+1)
		if virtualDir != "/" && virtualDir != "." && virtualDir != "" {
			parts = append(parts, virtualDir)
		} else {
			parts = append(parts, "/")
		}
		parts = append(parts, relParts...)
		return path.Join(parts...)
	}

	tracks := make([]SubtitleTrack, 0)
	seen := make(map[string]struct{})
	addTrack := func(id, label, lang, fileName, relPath, fmtTag string) {
		if _, dup := seen[relPath]; dup {
			return
		}
		seen[relPath] = struct{}{}
		tracks = append(tracks, SubtitleTrack{
			ID:       id,
			Label:    label,
			Lang:     lang,
			FileName: fileName,
			RelPath:  relPath,
			Format:   fmtTag,
		})
	}

	// 1. Same folder sidecar subtitles
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		ext := strings.ToLower(filepath.Ext(name))
		if !IsSupportedSubtitleExt(ext) {
			continue
		}
		matched, lang, label := matchSubtitleStem(name, videoStem)
		if !matched {
			continue
		}
		addTrack(name, label, lang, name, joinVirtual(name), strings.TrimPrefix(ext, "."))
	}

	// 2. Immediate subfolders (bounded to avoid slow scans on huge directories)
	const maxSubdirsToScan = 40
	const maxFilesPerSubdir = 200
	scannedDirs := 0
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		subDirName := e.Name()
		if strings.HasPrefix(subDirName, ".") || strings.EqualFold(subDirName, ".filger-trash") {
			continue
		}
		if scannedDirs >= maxSubdirsToScan {
			break
		}
		scannedDirs++

		subDirAbs := filepath.Join(dir, subDirName)
		subEntries, serr := os.ReadDir(subDirAbs)
		if serr != nil {
			continue
		}
		recognizedSubDir := isSubtitleDirName(subDirName)
		limit := len(subEntries)
		if limit > maxFilesPerSubdir {
			limit = maxFilesPerSubdir
		}

		for _, se := range subEntries[:limit] {
			seName := se.Name()
			if se.IsDir() {
				// Per-video nested folder inside Subs/ or Subtitles/, e.g. Subs/<videoStem>/2_Indonesian.ass
				if recognizedSubDir && strings.EqualFold(seName, videoStemLower) {
					nestedAbs := filepath.Join(subDirAbs, seName)
					nestedEntries, nerr := os.ReadDir(nestedAbs)
					if nerr != nil {
						continue
					}
					for _, ne := range nestedEntries {
						if ne.IsDir() {
							continue
						}
						neName := ne.Name()
						neExt := strings.ToLower(filepath.Ext(neName))
						if !IsSupportedSubtitleExt(neExt) {
							continue
						}
						matched, lang, label := matchSubtitleStem(neName, videoStem)
						if !matched {
							lang, label = labelFromDedicatedSubFile(neName)
						}
						id := path.Join(subDirName, seName, neName)
						addTrack(id, label, lang, neName, joinVirtual(subDirName, seName, neName), strings.TrimPrefix(neExt, "."))
					}
				}
				continue
			}

			ext := strings.ToLower(filepath.Ext(seName))
			if !IsSupportedSubtitleExt(ext) {
				continue
			}
			matched, lang, label := matchSubtitleStem(seName, videoStem)
			if matched {
				// If stem matched identically (Default) inside a descriptive subfolder like "Sub Indo", show subfolder hint.
				if lang == "und" && !recognizedSubDir {
					label = fmt.Sprintf("%s (%s)", subDirName, strings.ToUpper(strings.TrimPrefix(ext, ".")))
				}
				id := path.Join(subDirName, seName)
				addTrack(id, label, lang, seName, joinVirtual(subDirName, seName), strings.TrimPrefix(ext, "."))
				continue
			}
			// Single-video folder shortcut: e.g. /Movie/Movie.mp4 + /Movie/Subs/2_Indonesian.ass
			if recognizedSubDir && singleVideoFolder {
				lang, label = labelFromDedicatedSubFile(seName)
				id := path.Join(subDirName, seName)
				addTrack(id, label, lang, seName, joinVirtual(subDirName, seName), strings.TrimPrefix(ext, "."))
			}
		}
	}

	sort.Slice(tracks, func(i, j int) bool {
		iSub := strings.Contains(tracks[i].ID, "/")
		jSub := strings.Contains(tracks[j].ID, "/")
		if iSub != jSub {
			return !iSub // same-folder tracks first
		}
		return strings.ToLower(tracks[i].ID) < strings.ToLower(tracks[j].ID)
	})
	return tracks
}

// DecodeSubtitleText decodes UTF-8 (with optional BOM) or UTF-16LE/UTF-16BE subtitle bytes into UTF-8.
func DecodeSubtitleText(raw []byte) string {
	// UTF-8 BOM
	if bytes.HasPrefix(raw, []byte{0xEF, 0xBB, 0xBF}) {
		return string(raw[3:])
	}
	// UTF-16LE BOM (common in Windows/Aegisub .ass/.srt exports)
	if len(raw) >= 2 && raw[0] == 0xFF && raw[1] == 0xFE {
		return decodeUTF16(raw[2:], binary.LittleEndian)
	}
	// UTF-16BE BOM
	if len(raw) >= 2 && raw[0] == 0xFE && raw[1] == 0xFF {
		return decodeUTF16(raw[2:], binary.BigEndian)
	}
	return string(raw)
}

func decodeUTF16(b []byte, order binary.ByteOrder) string {
	n := len(b) / 2
	u16 := make([]uint16, n)
	for i := 0; i < n; i++ {
		u16[i] = order.Uint16(b[i*2 : i*2+2])
	}
	return string(utf16.Decode(u16))
}

// ConvertSubtitleToWebVTT converts .srt, .vtt, .ass, or .ssa subtitle text into valid WebVTT.
func ConvertSubtitleToWebVTT(filename, raw string) string {
	ext := strings.ToLower(filepath.Ext(filename))
	if ext == ".ass" || ext == ".ssa" {
		return ConvertASSToWebVTT(raw)
	}
	trimmed := strings.TrimSpace(strings.TrimPrefix(raw, "\xef\xbb\xbf"))
	if strings.HasPrefix(trimmed, "[Script Info]") || (strings.Contains(trimmed, "[Events]") && strings.Contains(trimmed, "Dialogue:")) {
		return ConvertASSToWebVTT(raw)
	}
	return ConvertSRTToWebVTT(raw)
}

// ConvertSRTToWebVTT converts SubRip (.srt) text into standard WebVTT for HTML5 <track>.
func ConvertSRTToWebVTT(raw string) string {
	// Strip UTF-8 BOM if present.
	raw = strings.TrimPrefix(raw, "\xef\xbb\xbf")
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	raw = strings.ReplaceAll(raw, "\r", "\n")

	if strings.HasPrefix(strings.TrimSpace(raw), "WEBVTT") {
		return raw
	}

	lines := strings.Split(raw, "\n")
	var b strings.Builder
	b.WriteString("WEBVTT\n\n")
	for _, line := range lines {
		if srtTimeRe.MatchString(line) {
			line = srtTimeRe.ReplaceAllString(line, "$1.$2 --> $3.$4")
		}
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return b.String()
}

type assCue struct {
	startMs  int
	endMs    int
	startVTT string
	endVTT   string
	settings string
	text     string
	order    int
}

// ConvertASSToWebVTT parses SubStation Alpha (.ass / .ssa) dialogue events into clean WebVTT
// as a universal fallback for native <track> players and mobile Safari.
func ConvertASSToWebVTT(raw string) string {
	raw = strings.TrimPrefix(raw, "\xef\xbb\xbf")
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	raw = strings.ReplaceAll(raw, "\r", "\n")

	lines := strings.Split(raw, "\n")
	inEvents := false
	startIdx := 1
	endIdx := 2
	textIdx := 9
	colCount := 10

	cues := make([]assCue, 0, 128)
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, ";") {
			continue
		}
		if strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]") {
			inEvents = strings.EqualFold(trimmed, "[Events]")
			continue
		}
		if !inEvents {
			continue
		}
		if strings.HasPrefix(trimmed, "Format:") {
			cols := strings.Split(strings.TrimSpace(trimmed[len("Format:"):]), ",")
			colCount = len(cols)
			for idx, col := range cols {
				switch strings.ToLower(strings.TrimSpace(col)) {
				case "start":
					startIdx = idx
				case "end":
					endIdx = idx
				case "text":
					textIdx = idx
				}
			}
			continue
		}
		if !strings.HasPrefix(trimmed, "Dialogue:") {
			continue
		}
		payload := strings.TrimSpace(trimmed[len("Dialogue:"):])
		fields := strings.SplitN(payload, ",", colCount)
		if len(fields) <= textIdx || len(fields) <= startIdx || len(fields) <= endIdx {
			continue
		}
		startMs, startVTT, ok1 := parseASSTime(fields[startIdx])
		endMs, endVTT, ok2 := parseASSTime(fields[endIdx])
		if !ok1 || !ok2 || endMs <= startMs {
			continue
		}
		rawText := fields[textIdx]
		cleaned, isTop := cleanASSTextToVTT(rawText)
		if cleaned == "" {
			continue
		}
		settings := ""
		if isTop {
			settings = " line:8%"
		}
		cues = append(cues, assCue{
			startMs:  startMs,
			endMs:    endMs,
			startVTT: startVTT,
			endVTT:   endVTT,
			settings: settings,
			text:     cleaned,
			order:    i,
		})
	}

	sort.SliceStable(cues, func(i, j int) bool {
		if cues[i].startMs != cues[j].startMs {
			return cues[i].startMs < cues[j].startMs
		}
		return cues[i].order < cues[j].order
	})

	var b strings.Builder
	b.WriteString("WEBVTT\n\n")
	for _, c := range cues {
		b.WriteString(c.startVTT)
		b.WriteString(" --> ")
		b.WriteString(c.endVTT)
		b.WriteString(c.settings)
		b.WriteByte('\n')
		b.WriteString(c.text)
		b.WriteString("\n\n")
	}
	return b.String()
}

func parseASSTime(raw string) (int, string, bool) {
	s := strings.TrimSpace(raw)
	parts := strings.Split(s, ":")
	if len(parts) != 3 {
		return 0, "", false
	}
	h, err1 := strconv.Atoi(strings.TrimSpace(parts[0]))
	m, err2 := strconv.Atoi(strings.TrimSpace(parts[1]))
	secParts := strings.Split(strings.TrimSpace(parts[2]), ".")
	if err1 != nil || err2 != nil || len(secParts) == 0 {
		return 0, "", false
	}
	sec, err3 := strconv.Atoi(secParts[0])
	if err3 != nil {
		return 0, "", false
	}
	ms := 0
	if len(secParts) > 1 {
		frac := secParts[1]
		switch len(frac) {
		case 1:
			frac += "00"
		case 2:
			frac += "0"
		default:
			frac = frac[:3]
		}
		if v, err := strconv.Atoi(frac); err == nil {
			ms = v
		}
	}
	totalMs := ((h*60+m)*60+sec)*1000 + ms
	return totalMs, fmt.Sprintf("%02d:%02d:%02d.%03d", h, m, sec, ms), true
}

func cleanASSTextToVTT(raw string) (string, bool) {
	// Skip pure vector drawing cues (\p1, \p2, ...).
	if assDrawingRe.MatchString(raw) {
		return "", false
	}
	isTop := assTopAlignRe.MatchString(raw)

	var out strings.Builder
	italicOpen := false
	boldOpen := false
	underOpen := false

	writeEscaped := func(s string) {
		s = strings.ReplaceAll(s, "&", "&amp;")
		s = strings.ReplaceAll(s, "<", "&lt;")
		s = strings.ReplaceAll(s, ">", "&gt;")
		s = strings.ReplaceAll(s, `\N`, "\n")
		s = strings.ReplaceAll(s, `\n`, "\n")
		s = strings.ReplaceAll(s, `\h`, "\u00A0")
		out.WriteString(s)
	}

	locs := assOverrideRe.FindAllStringSubmatchIndex(raw, -1)
	cursor := 0
	for _, loc := range locs {
		if loc[0] > cursor {
			writeEscaped(raw[cursor:loc[0]])
		}
		tags := raw[loc[2]:loc[3]]
		if strings.Contains(tags, `\i1`) && !italicOpen {
			out.WriteString("<i>")
			italicOpen = true
		} else if strings.Contains(tags, `\i0`) && italicOpen {
			out.WriteString("</i>")
			italicOpen = false
		}
		if (strings.Contains(tags, `\b1`) || strings.Contains(tags, `\b700`)) && !boldOpen {
			out.WriteString("<b>")
			boldOpen = true
		} else if strings.Contains(tags, `\b0`) && boldOpen {
			out.WriteString("</b>")
			boldOpen = false
		}
		if strings.Contains(tags, `\u1`) && !underOpen {
			out.WriteString("<u>")
			underOpen = true
		} else if strings.Contains(tags, `\u0`) && underOpen {
			out.WriteString("</u>")
			underOpen = false
		}
		cursor = loc[1]
	}
	if cursor < len(raw) {
		writeEscaped(raw[cursor:])
	}

	if underOpen {
		out.WriteString("</u>")
	}
	if boldOpen {
		out.WriteString("</b>")
	}
	if italicOpen {
		out.WriteString("</i>")
	}

	return strings.TrimSpace(out.String()), isTop
}

func friendlyLangLabel(code string) string {
	switch strings.ToLower(code) {
	case "id", "ind", "ina", "indo", "subindo", "indonesian":
		return "Indonesian"
	case "en", "eng", "english":
		return "English"
	case "ja", "jp", "jpn", "japanese":
		return "Japanese"
	case "ko", "kor", "korean":
		return "Korean"
	case "zh", "chi", "zho", "chs", "cht", "chinese":
		return "Chinese"
	case "ms", "msa", "may", "malay":
		return "Malay"
	case "es", "spa", "spanish":
		return "Spanish"
	case "fr", "fra", "french":
		return "French"
	case "de", "deu", "ger", "german":
		return "German"
	case "pt", "por", "portuguese":
		return "Portuguese"
	case "ru", "rus", "russian":
		return "Russian"
	case "ar", "ara", "arabic":
		return "Arabic"
	case "th", "tha", "thai":
		return "Thai"
	case "vi", "vie", "vietnamese":
		return "Vietnamese"
	default:
		return strings.ToUpper(code)
	}
}
