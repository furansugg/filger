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

// DiscoverSidecarSubtitles locates .srt, .vtt, .ass, and .ssa files matching the video's basename in the same folder.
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

	tracks := make([]SubtitleTrack, 0)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		ext := strings.ToLower(filepath.Ext(name))
		if !IsSupportedSubtitleExt(ext) {
			continue
		}
		stem := strings.TrimSuffix(name, filepath.Ext(name))
		stemLower := strings.ToLower(stem)
		fmtTag := strings.TrimPrefix(ext, ".")

		lang := "und"
		label := "Default"
		matched := false
		if stemLower == videoStemLower {
			matched = true
			label = "Default (" + strings.ToUpper(fmtTag) + ")"
		} else if strings.HasPrefix(stemLower, videoStemLower+".") {
			suffix := stem[len(videoStem)+1:]
			if suffix != "" && !strings.Contains(suffix, "/") && len(suffix) <= 24 {
				matched = true
				lang = strings.ToLower(suffix)
				label = friendlyLangLabel(lang)
				if fmtTag == "ass" || fmtTag == "ssa" {
					label += " (" + strings.ToUpper(fmtTag) + ")"
				}
			}
		}

		if !matched {
			continue
		}
		rel := "/" + name
		if virtualDir != "/" && virtualDir != "." {
			rel = path.Join(virtualDir, name)
		}
		tracks = append(tracks, SubtitleTrack{
			ID:       name,
			Label:    label,
			Lang:     lang,
			FileName: name,
			RelPath:  rel,
			Format:   fmtTag,
		})
	}

	sort.Slice(tracks, func(i, j int) bool {
		return tracks[i].FileName < tracks[j].FileName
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
	case "id", "ind", "ina", "indo", "subindo":
		return "Indonesian"
	case "en", "eng":
		return "English"
	case "ja", "jpn":
		return "Japanese"
	case "ko", "kor":
		return "Korean"
	case "zh", "chi", "zho":
		return "Chinese"
	case "ms", "msa", "may":
		return "Malay"
	case "es", "spa":
		return "Spanish"
	case "fr", "fra":
		return "French"
	case "de", "deu", "ger":
		return "German"
	case "pt", "por":
		return "Portuguese"
	case "ru", "rus":
		return "Russian"
	case "ar", "ara":
		return "Arabic"
	case "th", "tha":
		return "Thai"
	case "vi", "vie":
		return "Vietnamese"
	default:
		return strings.ToUpper(code)
	}
}
