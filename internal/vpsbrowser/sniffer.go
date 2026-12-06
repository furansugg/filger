package vpsbrowser

import (
	"mime"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
)

type CapturedMedia struct {
	ID            string            `json:"id"`
	Key           string            `json:"-"`
	URL           string            `json:"url"`
	Category      string            `json:"category"` // "stream" | "video" | "audio" | "subtitle"
	Format        string            `json:"format"`   // "HLS" | "DASH" | "MP4" | "ASS" | "VTT" | ...
	Ext           string            `json:"ext"`
	MimeType      string            `json:"mimeType,omitempty"`
	Size          int64             `json:"size"`
	Filename      string            `json:"filename"`
	SuggestedName string            `json:"suggestedName"`
	Lang          string            `json:"lang,omitempty"`
	Quality       string            `json:"quality,omitempty"`
	Engine        string            `json:"engine"` // "auto" | "http"
	Host          string            `json:"host"`
	HasReferer    bool              `json:"hasReferer"`
	HasOrigin     bool              `json:"hasOrigin"`
	HasCookie     bool              `json:"hasCookie"`
	RefererPreview string           `json:"refererPreview,omitempty"`
	CapturedAt    int64             `json:"capturedAt"`
	Headers       map[string]string `json:"-"`
}

var (
	videoExts   = map[string]bool{"mp4": true, "mkv": true, "webm": true, "mov": true, "m4v": true, "flv": true, "avi": true, "ogv": true, "ts": true}
	audioExts   = map[string]bool{"mp3": true, "m4a": true, "flac": true, "ogg": true, "opus": true, "aac": true, "wav": true}
	subExts     = map[string]bool{"ass": true, "ssa": true, "vtt": true, "srt": true}
	segmentExts = map[string]bool{"m4s": true, "m4f": true, "cmfv": true, "cmfa": true, "f4f": true, "chk": true, "key": true}

	genericStems = map[string]bool{
		"master": true, "index": true, "playlist": true, "manifest": true, "stream": true,
		"video": true, "media": true, "play": true, "chunklist": true, "prog_index": true,
		"dash": true, "hls": true, "main": true, "source": true, "file": true,
		"download": true, "get": true, "watch": true, "embed": true, "player": true,
	}

	qualityRe    = regexp.MustCompile(`(?i)(?:^|[^0-9a-z])(2160p|1440p|1080p|720p|540p|480p|360p|240p|4k|uhd|fhd|hd)(?:[^0-9a-z]|$)`)
	dimRe        = regexp.MustCompile(`(?i)(?:^|[^0-9])(3840x2160|2560x1440|1920x1080|1280x720|854x480|640x360)(?:[^0-9]|$)`)
	segPathRe    = regexp.MustCompile(`(?i)(^|[\/_\-.])(init|seg|segment|chunk|frag|fragment|part)[_\-.]?\d*\.(mp4|m4v|m4a|webm)$`)
	storyboardRe = regexp.MustCompile(`(?i)(thumb|thumbnail|storyboard|sprite|trickplay|preview|bif|seek|chapters?)`)
	hexStemRe    = regexp.MustCompile(`(?i)^[0-9a-f]{16,}$`)
	badFileChars = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1F]`)
	multiSpaceRe = regexp.MustCompile(`\s+`)

	knownLangTokens = []struct {
		token string
		code  string
	}{
		{"indonesian", "id"}, {"bahasa", "id"}, {"indo", "id"}, {"ind", "id"}, {"id", "id"},
		{"english", "en"}, {"eng", "en"}, {"en", "en"},
		{"japanese", "ja"}, {"jpn", "ja"}, {"jap", "ja"}, {"ja", "ja"},
		{"chinese", "zh"}, {"zho", "zh"}, {"chi", "zh"}, {"zh", "zh"},
		{"korean", "ko"}, {"kor", "ko"}, {"ko", "ko"},
		{"malay", "ms"}, {"msa", "ms"}, {"may", "ms"}, {"ms", "ms"},
		{"spanish", "es"}, {"spa", "es"}, {"es", "es"},
		{"french", "fr"}, {"fra", "fr"}, {"fre", "fr"}, {"fr", "fr"},
		{"german", "de"}, {"deu", "de"}, {"ger", "de"}, {"de", "de"},
		{"arabic", "ar"}, {"ara", "ar"}, {"ar", "ar"},
		{"portuguese", "pt"}, {"por", "pt"}, {"pt", "pt"},
		{"russian", "ru"}, {"rus", "ru"}, {"ru", "ru"},
		{"vietnamese", "vi"}, {"vie", "vi"}, {"vi", "vi"},
		{"thai", "th"}, {"tha", "th"}, {"th", "th"},
	}
)

func classifyNetworkResponse(rawURL string, status int, mimeType string, respHeaders map[string]string, pageTitle string) *CapturedMedia {
	if status != 0 && (status < 200 || status >= 300) {
		return nil
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil
	}

	ct := strings.ToLower(strings.TrimSpace(strings.Split(headerCI(respHeaders, "content-type"), ";")[0]))
	if ct == "" {
		ct = strings.ToLower(strings.TrimSpace(strings.Split(mimeType, ";")[0]))
	}
	contentRange := headerCI(respHeaders, "content-range")
	contentDisp := headerCI(respHeaders, "content-disposition")

	var size int64
	if cl := strings.TrimSpace(headerCI(respHeaders, "content-length")); cl != "" {
		if n, err := strconv.ParseInt(cl, 10, 64); err == nil && n > 0 {
			size = n
		}
	}
	if idx := strings.LastIndex(contentRange, "/"); idx > 0 {
		if tot, err := strconv.ParseInt(strings.TrimSpace(contentRange[idx+1:]), 10, 64); err == nil && tot > size {
			size = tot
		}
	}

	extStr, filename := extractURLExtension(u)
	if contentDisp != "" {
		if _, params, err := mime.ParseMediaType(contentDisp); err == nil {
			if fn := strings.TrimSpace(params["filename"]); fn != "" {
				filename = fn
				if e := strings.TrimPrefix(strings.ToLower(path.Ext(fn)), "."); e != "" {
					extStr = e
				}
			}
		}
	}

	// 1. Subtitles
	isSubExt := subExts[extStr]
	isSubMime := ct == "text/vtt" || ct == "text/x-ssa" || ct == "text/x-ass" || ct == "application/x-subrip" || ct == "text/srt" || ct == "application/x-ass"
	if isSubExt || isSubMime {
		resolvedExt := extStr
		if !isSubExt {
			switch {
			case strings.Contains(ct, "ssa"):
				resolvedExt = "ssa"
			case strings.Contains(ct, "ass"):
				resolvedExt = "ass"
			case strings.Contains(ct, "subrip") || strings.Contains(ct, "srt"):
				resolvedExt = "srt"
			default:
				resolvedExt = "vtt"
			}
		}
		if resolvedExt == "vtt" && storyboardRe.MatchString(filename+" "+rawURL) {
			return nil
		}
		if filename == "" {
			filename = "subtitle." + resolvedExt
		}
		return &CapturedMedia{
			Key:           dedupeMediaURL(rawURL),
			URL:           rawURL,
			Category:      "subtitle",
			Format:        strings.ToUpper(resolvedExt),
			Ext:           resolvedExt,
			MimeType:      ct,
			Size:          size,
			Filename:      filename,
			SuggestedName: filename,
			Lang:          detectSubLang(rawURL, filename),
			Engine:        "http",
			Host:          u.Hostname(),
		}
	}

	// 2. Streams (HLS .m3u8 & DASH .mpd)
	isHLS := extStr == "m3u8" || ct == "application/vnd.apple.mpegurl" || ct == "application/x-mpegurl" || ct == "audio/mpegurl" || ct == "audio/x-mpegurl"
	isDASH := extStr == "mpd" || ct == "application/dash+xml"
	if isHLS || isDASH {
		fmtName := "HLS"
		resolvedExt := "m3u8"
		if isDASH {
			fmtName = "DASH"
			resolvedExt = "mpd"
		}
		if filename == "" {
			if isHLS {
				filename = "master.m3u8"
			} else {
				filename = "manifest.mpd"
			}
		}
		quality := detectQualityHint(rawURL)
		if quality == "" && isLikelyMasterPath(u.Path) {
			quality = "Master"
		}
		return &CapturedMedia{
			Key:           dedupeMediaURL(rawURL),
			URL:           rawURL,
			Category:      "stream",
			Format:        fmtName,
			Ext:           resolvedExt,
			MimeType:      ct,
			Size:          size,
			Filename:      filename,
			SuggestedName: suggestMediaFilename(filename, resolvedExt, "stream", pageTitle),
			Quality:       quality,
			Engine:        "auto",
			Host:          u.Hostname(),
		}
	}

	// 3. Direct Videos
	isVideoMime := strings.HasPrefix(ct, "video/")
	isVideoExt := videoExts[extStr]
	if isVideoMime || isVideoExt {
		if isLikelySegment(u, extStr, ct, size, contentRange) {
			return nil
		}
		if size > 0 && size < 200*1024 && !isVideoExt {
			return nil
		}
		resolvedExt := extStr
		if !isVideoExt {
			switch {
			case strings.Contains(ct, "webm"):
				resolvedExt = "webm"
			case strings.Contains(ct, "matroska"):
				resolvedExt = "mkv"
			case strings.Contains(ct, "quicktime"):
				resolvedExt = "mov"
			default:
				resolvedExt = "mp4"
			}
		}
		if filename == "" {
			filename = "video." + resolvedExt
		}
		return &CapturedMedia{
			Key:           dedupeMediaURL(rawURL),
			URL:           rawURL,
			Category:      "video",
			Format:        strings.ToUpper(resolvedExt),
			Ext:           resolvedExt,
			MimeType:      ct,
			Size:          size,
			Filename:      filename,
			SuggestedName: suggestMediaFilename(filename, resolvedExt, "video", pageTitle),
			Quality:       detectQualityHint(rawURL),
			Engine:        "http",
			Host:          u.Hostname(),
		}
	}

	// 4. Direct Audio
	isAudioMime := strings.HasPrefix(ct, "audio/")
	isAudioExt := audioExts[extStr]
	if isAudioMime || isAudioExt {
		if isLikelySegment(u, extStr, ct, size, contentRange) {
			return nil
		}
		if size > 0 && size < 100*1024 {
			return nil
		}
		resolvedExt := extStr
		if !isAudioExt {
			switch {
			case strings.Contains(ct, "mpeg"):
				resolvedExt = "mp3"
			case strings.Contains(ct, "ogg"):
				resolvedExt = "ogg"
			case strings.Contains(ct, "flac"):
				resolvedExt = "flac"
			case strings.Contains(ct, "wav"):
				resolvedExt = "wav"
			default:
				resolvedExt = "m4a"
			}
		}
		if filename == "" {
			filename = "audio." + resolvedExt
		}
		return &CapturedMedia{
			Key:           dedupeMediaURL(rawURL),
			URL:           rawURL,
			Category:      "audio",
			Format:        strings.ToUpper(resolvedExt),
			Ext:           resolvedExt,
			MimeType:      ct,
			Size:          size,
			Filename:      filename,
			SuggestedName: suggestMediaFilename(filename, resolvedExt, "audio", pageTitle),
			Engine:        "http",
			Host:          u.Hostname(),
		}
	}

	return nil
}

func headerCI(m map[string]string, name string) string {
	for k, v := range m {
		if strings.EqualFold(k, name) {
			return v
		}
	}
	return ""
}

func extractURLExtension(u *url.URL) (string, string) {
	base := path.Base(u.Path)
	if decoded, err := url.PathUnescape(base); err == nil {
		base = decoded
	}
	if base == "/" || base == "." {
		base = ""
	}
	if dot := strings.LastIndexByte(base, '.'); dot > 0 && dot < len(base)-1 {
		e := cleanExt(base[dot+1:])
		if len(e) >= 2 && len(e) <= 5 {
			return e, base
		}
	}
	q := u.Query()
	for _, k := range []string{"filename", "file", "name", "title", "f", "sub", "subtitle"} {
		if v := strings.TrimSpace(q.Get(k)); v != "" {
			if dot := strings.LastIndexByte(v, '.'); dot > 0 && dot < len(v)-1 {
				e := cleanExt(v[dot+1:])
				if len(e) >= 2 && len(e) <= 5 {
					return e, v
				}
			}
		}
	}
	return "", base
}

func cleanExt(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func isLikelyMasterPath(p string) bool {
	low := strings.ToLower(p)
	for _, tok := range []string{"master", "index", "manifest", "main", "playlist"} {
		if strings.Contains(low, tok) {
			return true
		}
	}
	return false
}

func isLikelySegment(u *url.URL, extStr, ct string, size int64, contentRange string) bool {
	host := strings.ToLower(u.Hostname())
	lowPath := strings.ToLower(u.Path)

	if strings.HasSuffix(host, "googlevideo.com") && strings.Contains(lowPath, "videoplayback") {
		return true
	}
	if segmentExts[extStr] || ct == "video/iso.segment" {
		return true
	}
	if extStr == "ts" || ct == "video/mp2t" {
		if size == 0 || size < 15*1024*1024 {
			return true
		}
	}
	if segPathRe.MatchString(lowPath) {
		return true
	}
	q := u.Query()
	if (q.Has("range") || q.Has("bytestart") || q.Has("sq")) && size > 0 && size < 2*1024*1024 {
		return true
	}
	if idx := strings.LastIndex(contentRange, "/"); idx > 0 {
		if tot, err := strconv.ParseInt(strings.TrimSpace(contentRange[idx+1:]), 10, 64); err == nil && tot > 0 && tot < 256*1024 {
			return true
		}
	}
	return false
}

func detectQualityHint(rawURL string) string {
	if m := qualityRe.FindStringSubmatch(rawURL); len(m) > 1 {
		q := strings.ToUpper(m[1])
		return strings.ReplaceAll(q, "P", "p")
	}
	if m := dimRe.FindStringSubmatch(rawURL); len(m) > 1 {
		parts := strings.Split(strings.ToLower(m[1]), "x")
		if len(parts) == 2 {
			return parts[1] + "p"
		}
	}
	return ""
}

func detectSubLang(rawURL, filename string) string {
	if u, err := url.Parse(rawURL); err == nil {
		q := u.Query()
		for _, k := range []string{"lang", "language", "srclang", "locale", "l"} {
			v := strings.ToLower(strings.TrimSpace(q.Get(k)))
			if v != "" && len(v) <= 16 {
				for _, kl := range knownLangTokens {
					if v == kl.token || strings.HasPrefix(v, kl.token+"-") || strings.HasPrefix(v, kl.token+"_") {
						return kl.code
					}
				}
				return v
			}
		}
	}
	combined := strings.ToLower(filename + " " + rawURL)
	tokens := regexp.MustCompile(`[^a-z0-9]+`).Split(combined, -1)
	for i := len(tokens) - 1; i >= 0; i-- {
		tok := tokens[i]
		if tok == "" || subExts[tok] {
			continue
		}
		for _, kl := range knownLangTokens {
			if tok == kl.token {
				return kl.code
			}
		}
	}
	return "und"
}

func dedupeMediaURL(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	u.Fragment = ""
	q := u.Query()
	if q.Has("range") {
		q.Del("range")
		u.RawQuery = q.Encode()
	}
	return u.String()
}

func sanitizeBase(s string) string {
	s = badFileChars.ReplaceAllString(s, " ")
	s = multiSpaceRe.ReplaceAllString(s, " ")
	s = strings.TrimSpace(s)
	if len(s) > 120 {
		s = strings.TrimSpace(s[:120])
	}
	return s
}

func suggestMediaFilename(urlFilename, extStr, category, pageTitle string) string {
	cleanName := sanitizeBase(urlFilename)
	dot := strings.LastIndexByte(cleanName, '.')
	stem := cleanName
	if dot > 0 {
		stem = cleanName[:dot]
	}
	stemLow := strings.ToLower(stem)

	isGeneric := stem == "" || len(stem) < 3 || genericStems[stemLow] || hexStemRe.MatchString(stem) || (len(stem) >= 24 && !strings.Contains(stem, " "))

	targetExt := extStr
	if category == "stream" || targetExt == "" {
		if category == "audio" {
			targetExt = "m4a"
		} else if category == "subtitle" {
			targetExt = "vtt"
		} else {
			targetExt = "mp4"
		}
	}

	if !isGeneric && cleanName != "" {
		if category == "stream" {
			return stem + ".mp4"
		}
		if dot > 0 {
			return cleanName
		}
		return cleanName + "." + targetExt
	}

	if cleanTitle := sanitizeBase(pageTitle); len(cleanTitle) >= 2 {
		return cleanTitle + "." + targetExt
	}
	if cleanName != "" {
		return cleanName
	}
	return "media." + targetExt
}
