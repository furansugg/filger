package media

import (
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

type SubtitleTrack struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Lang     string `json:"lang"`
	FileName string `json:"fileName"`
	RelPath  string `json:"relPath"`
	Format   string `json:"format"`
}

var srtTimeRe = regexp.MustCompile(`(\d{1,2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}),(\d{3})`)

// DiscoverSidecarSubtitles locates .srt and .vtt files matching the video's basename in the same folder.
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
		if ext != ".srt" && ext != ".vtt" {
			continue
		}
		stem := strings.TrimSuffix(name, filepath.Ext(name))
		stemLower := strings.ToLower(stem)

		lang := "und"
		label := "Default"
		matched := false
		if stemLower == videoStemLower {
			matched = true
			label = "Default (" + strings.ToUpper(strings.TrimPrefix(ext, ".")) + ")"
		} else if strings.HasPrefix(stemLower, videoStemLower+".") {
			suffix := strings.TrimPrefix(stem, videoStem+".")
			if suffix != "" && !strings.Contains(suffix, "/") && len(suffix) <= 16 {
				matched = true
				lang = strings.ToLower(suffix)
				label = friendlyLangLabel(lang)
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
			Format:   strings.TrimPrefix(ext, "."),
		})
	}

	sort.Slice(tracks, func(i, j int) bool {
		return tracks[i].FileName < tracks[j].FileName
	})
	return tracks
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

func friendlyLangLabel(code string) string {
	switch strings.ToLower(code) {
	case "id", "ind", "ina":
		return "Indonesian"
	case "en", "eng":
		return "English"
	case "ja", "jpn":
		return "Japanese"
	case "ko", "kor":
		return "Korean"
	case "zh", "chi", "zho":
		return "Chinese"
	case "es", "spa":
		return "Spanish"
	case "fr", "fra":
		return "French"
	default:
		return strings.ToUpper(code)
	}
}
