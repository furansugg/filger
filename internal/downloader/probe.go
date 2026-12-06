package downloader

import (
	"bufio"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os/exec"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type QualityPreset struct {
	ID         string  `json:"id"`
	Label      string  `json:"label"`
	Width      int     `json:"width,omitempty"`
	Height     int     `json:"height,omitempty"`
	FPS        float64 `json:"fps,omitempty"`
	BitrateBps int64   `json:"bitrateBps,omitempty"`
	Codec      string  `json:"codec,omitempty"`
	AudioCodec string  `json:"audioCodec,omitempty"`
	SizeBytes  int64   `json:"sizeBytes,omitempty"`
	URL        string  `json:"url,omitempty"`
}

type ProbeSubtitle struct {
	Lang    string   `json:"lang"`
	Label   string   `json:"label"`
	Formats []string `json:"formats,omitempty"`
	Auto    bool     `json:"auto,omitempty"`
	URL     string   `json:"url,omitempty"`
}

type ProbeResult struct {
	URL            string          `json:"url"`
	Kind           string          `json:"kind"`           // "direct" | "dash" | "hls" | "media"
	Engine         string          `json:"engine"`         // "http" | "ffmpeg" | "ytdlp"
	EngineReady    bool            `json:"engineReady"`
	EngineHint     string          `json:"engineHint,omitempty"`
	Title          string          `json:"title,omitempty"`
	Filename       string          `json:"filename"`
	TotalBytes     int64           `json:"totalBytes"`
	MimeType       string          `json:"mimeType,omitempty"`
	Resumable      bool            `json:"resumable"`
	DurationSec    float64         `json:"durationSec,omitempty"`
	Width          int             `json:"width,omitempty"`
	Height         int             `json:"height,omitempty"`
	FPS            float64         `json:"fps,omitempty"`
	BitrateBps     int64           `json:"bitrateBps,omitempty"`
	VideoCodec     string          `json:"videoCodec,omitempty"`
	AudioCodec     string          `json:"audioCodec,omitempty"`
	Thumbnail      string          `json:"thumbnail,omitempty"`
	Extractor      string          `json:"extractor,omitempty"`
	Qualities      []QualityPreset `json:"qualities,omitempty"`
	Subtitles      []ProbeSubtitle `json:"subtitles,omitempty"`
}

var mediaSiteHosts = []string{
	"youtube.com", "youtu.be", "tiktok.com", "instagram.com",
	"twitter.com", "x.com", "facebook.com", "fb.watch",
	"vimeo.com", "twitch.tv", "dailymotion.com", "reddit.com", "v.redd.it",
	"bilibili.com", "soundcloud.com", "rumble.com", "odysee.com", "streamable.com",
}

// ClassifyURL inspects URL structure and hostname to pick the initial download kind.
func ClassifyURL(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return "direct"
	}
	pLower := strings.ToLower(u.Path)
	qLower := strings.ToLower(u.RawQuery)
	if strings.HasSuffix(pLower, ".mpd") || strings.Contains(pLower, ".mpd/") || strings.Contains(qLower, ".mpd") {
		return "dash"
	}
	if strings.HasSuffix(pLower, ".m3u8") || strings.Contains(pLower, ".m3u8/") || strings.Contains(qLower, ".m3u8") {
		return "hls"
	}
	host := strings.ToLower(u.Hostname())
	for _, m := range mediaSiteHosts {
		if host == m || strings.HasSuffix(host, "."+m) {
			return "media"
		}
	}
	return "direct"
}

func defaultStreamQualities(maxHeight int) []QualityPreset {
	out := []QualityPreset{
		{ID: "best", Label: "Best Available (MP4)"},
	}
	tiers := []struct {
		id     string
		height int
		label  string
	}{
		{"2160p", 2160, "4K 2160p Ultra HD (MP4)"},
		{"1440p", 1440, "1440p QHD (MP4)"},
		{"1080p", 1080, "1080p Full HD (MP4)"},
		{"720p", 720, "720p HD (MP4)"},
		{"480p", 480, "480p SD (MP4)"},
		{"360p", 360, "360p Data Saver (MP4)"},
	}
	for _, t := range tiers {
		if (maxHeight == 0 && t.height <= 1080) || (maxHeight > 0 && t.height <= maxHeight) {
			out = append(out, QualityPreset{ID: t.id, Label: t.label, Height: t.height})
		}
	}
	out = append(out,
		QualityPreset{ID: "audio-m4a", Label: "Audio Only (M4A)"},
		QualityPreset{ID: "audio-mp3", Label: "Audio Only (MP3)"},
	)
	return out
}

// ProbeURL inspects a remote URL (direct HTTP, DASH .mpd, HLS .m3u8, or Media Site)
// without starting a full download.
func (m *Manager) ProbeURL(ctx context.Context, rawURL string, rawHeaders map[string]string) (*ProbeResult, error) {
	u, err := ValidateURL(ctx, rawURL, m.cfg.AllowPrivateIPs)
	if err != nil {
		return nil, err
	}
	headers := SanitizeHeaders(rawHeaders)
	kind := ClassifyURL(u.String())

	ytdlpPath, _, _ := m.getYtdlp()

	// Media sites -> yt-dlp
	if kind == "media" {
		if ytdlpPath == "" {
			return &ProbeResult{
				URL:         u.String(),
				Kind:        "media",
				Engine:      "ytdlp",
				EngineReady: false,
				EngineHint:  "Install yt-dlp (1-click in Downloads page) to download from YouTube, TikTok, Instagram, X, and speed up DASH/HLS.",
				Filename:    "video.mp4",
				Qualities:   defaultStreamQualities(0),
			}, nil
		}
		return m.probeWithYtdlp(ctx, ytdlpPath, u.String(), kind, headers)
	}

	// Explicit DASH (.mpd) or HLS (.m3u8) manifest
	if kind == "dash" || kind == "hls" {
		if ytdlpPath != "" {
			if res, err := m.probeWithYtdlp(ctx, ytdlpPath, u.String(), kind, headers); err == nil {
				return res, nil
			}
		}
		return m.probeStreamWithFFprobe(ctx, u.String(), kind, headers)
	}

	// Direct HTTP URL probe via HEAD (fallback Range: bytes=0-0 GET)
	return m.probeDirectHTTP(ctx, u, headers)
}

func (m *Manager) probeDirectHTTP(ctx context.Context, u *url.URL, headers map[string]string) (*ProbeResult, error) {
	client := NewSafeHTTPClient(m.cfg.AllowPrivateIPs, 20*time.Second)

	doReq := func(method string, rangeZero bool) (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, method, u.String(), nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; FilgerDownloader/1.0)")
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		if rangeZero {
			req.Header.Set("Range", "bytes=0-0")
		}
		return client.Do(req)
	}

	resp, err := doReq(http.MethodHead, false)
	if err != nil || resp.StatusCode == http.StatusMethodNotAllowed || resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusNotImplemented {
		if resp != nil {
			_ = resp.Body.Close()
		}
		resp, err = doReq(http.MethodGet, true)
		if err != nil {
			return nil, fmt.Errorf("probe request failed: %w", err)
		}
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("remote server returned HTTP %d", resp.StatusCode)
	}

	ct := strings.ToLower(strings.TrimSpace(strings.Split(resp.Header.Get("Content-Type"), ";")[0]))
	finalURL := resp.Request.URL.String()

	ytdlpPath, _, _ := m.getYtdlp()

	// Detect DASH or HLS dynamically by Content-Type even if the URL had no .mpd/.m3u8 suffix.
	if ct == "application/dash+xml" {
		if ytdlpPath != "" {
			if res, perr := m.probeWithYtdlp(ctx, ytdlpPath, finalURL, "dash", headers); perr == nil {
				return res, nil
			}
		}
		return m.probeStreamWithFFprobe(ctx, finalURL, "dash", headers)
	}
	if ct == "application/vnd.apple.mpegurl" || ct == "application/x-mpegurl" {
		if ytdlpPath != "" {
			if res, perr := m.probeWithYtdlp(ctx, ytdlpPath, finalURL, "hls", headers); perr == nil {
				return res, nil
			}
		}
		return m.probeStreamWithFFprobe(ctx, finalURL, "hls", headers)
	}

	// If an arbitrary webpage returned text/html and yt-dlp is installed, try media extraction automatically.
	if ct == "text/html" && ytdlpPath != "" {
		if res, perr := m.probeWithYtdlp(ctx, ytdlpPath, finalURL, "media", headers); perr == nil {
			return res, nil
		}
	}

	totalBytes := resp.ContentLength
	resumable := strings.Contains(strings.ToLower(resp.Header.Get("Accept-Ranges")), "bytes")
	if resp.StatusCode == http.StatusPartialContent {
		resumable = true
		if cr := resp.Header.Get("Content-Range"); cr != "" {
			if idx := strings.LastIndex(cr, "/"); idx != -1 {
				if sz, serr := strconv.ParseInt(strings.TrimSpace(cr[idx+1:]), 10, 64); serr == nil && sz > 0 {
					totalBytes = sz
				}
			}
		}
	}
	if totalBytes < 0 {
		totalBytes = 0
	}

	filename := inferFilenameFromResponse(resp, resp.Request.URL)
	res := &ProbeResult{
		URL:         finalURL,
		Kind:        "direct",
		Engine:      "http",
		EngineReady: true,
		Filename:    filename,
		TotalBytes:  totalBytes,
		MimeType:    ct,
		Resumable:   resumable,
	}
	if isVideoDirectResponse(filename, ct) {
		res.Subtitles = m.probeSiblingVideoSubtitles(ctx, resp.Request.URL, headers)
		if info := m.runFFprobeStreamInfo(ctx, finalURL, headers, 8*time.Second); info != nil {
			res.DurationSec = info.DurationSec
			res.Width = info.Width
			res.Height = info.Height
			res.FPS = info.FPS
			res.BitrateBps = info.BitrateBps
			res.VideoCodec = info.VideoCodec
			res.AudioCodec = info.AudioCodec
		}
	}
	return res, nil
}

func (m *Manager) probeWithYtdlp(ctx context.Context, ytdlpPath, rawURL, kind string, headers map[string]string) (*ProbeResult, error) {
	pctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()

	args := []string{
		"--dump-single-json",
		"--no-playlist",
		"--no-warnings",
		"--skip-download",
	}
	args = appendYtdlpHeaderArgs(args, headers)
	args = append(args, rawURL)

	cmd := exec.CommandContext(pctx, ytdlpPath, args...)
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("yt-dlp probe failed: %w", err)
	}

	type ytdlpSubFormat struct {
		Ext  string `json:"ext"`
		Name string `json:"name"`
		URL  string `json:"url"`
	}
	var parsed struct {
		Title          string  `json:"title"`
		Duration       float64 `json:"duration"`
		Thumbnail      string  `json:"thumbnail"`
		Extractor      string  `json:"extractor_key"`
		Filesize       int64   `json:"filesize"`
		FilesizeApprox int64   `json:"filesize_approx"`
		Width          int     `json:"width"`
		Height         int     `json:"height"`
		FPS            float64 `json:"fps"`
		TBR            float64 `json:"tbr"`
		VCodec         string  `json:"vcodec"`
		ACodec         string  `json:"acodec"`
		Formats        []ytdlpFormatEntry             `json:"formats"`
		Subtitles      map[string][]ytdlpSubFormat    `json:"subtitles"`
		AutomaticCaptions map[string][]ytdlpSubFormat `json:"automatic_captions"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil {
		return nil, fmt.Errorf("parse yt-dlp metadata: %w", err)
	}

	qualities, bestMeta := buildYtdlpQualityPresets(parsed.Formats, parsed.Duration, parsed.Width, parsed.Height, parsed.FPS, parsed.TBR, parsed.VCodec, parsed.ACodec)
	sz := parsed.Filesize
	if sz <= 0 {
		sz = parsed.FilesizeApprox
	}
	if sz <= 0 && bestMeta.SizeBytes > 0 {
		sz = bestMeta.SizeBytes
	}

	name := sanitizeFilename(parsed.Title)
	if name == "" {
		name = "stream"
	}
	if !strings.HasSuffix(strings.ToLower(name), ".mp4") {
		name += ".mp4"
	}

	var subs []ProbeSubtitle
	addSubMap := func(m map[string][]ytdlpSubFormat, isAuto bool) {
		for lang, fmts := range m {
			cleanLang := strings.TrimSpace(lang)
			if cleanLang == "" || cleanLang == "live_chat" {
				continue
			}
			// Keep priority auto-captions so sites like YouTube don't flood 150 auto-translate rows.
			if isAuto && !isCommonAutoCaptionLang(cleanLang) {
				continue
			}
			seen := make(map[string]struct{})
			var extList []string
			bestURL := ""
			bestRank := 99
			label := ""
			for _, sf := range fmts {
				ext := strings.ToLower(strings.TrimSpace(sf.Ext))
				if sf.Name != "" && label == "" {
					label = sf.Name
				}
				if ext == "" {
					continue
				}
				if _, ok := seen[ext]; !ok {
					seen[ext] = struct{}{}
					extList = append(extList, ext)
				}
				r := subtitleExtRank(ext)
				if sf.URL != "" && r < bestRank {
					bestRank = r
					bestURL = sf.URL
				}
			}
			if len(extList) == 0 {
				continue
			}
			sort.Slice(extList, func(i, j int) bool {
				return subtitleExtRank(extList[i]) < subtitleExtRank(extList[j])
			})
			if label == "" {
				label = friendlySubLang(cleanLang)
			}
			subs = append(subs, ProbeSubtitle{
				Lang:    cleanLang,
				Label:   label,
				Formats: extList,
				Auto:    isAuto,
				URL:     bestURL,
			})
		}
	}
	addSubMap(parsed.Subtitles, false)
	addSubMap(parsed.AutomaticCaptions, true)

	// If yt-dlp didn't populate subtitles on a raw DASH/HLS manifest, also inspect the manifest directly.
	if len(subs) == 0 && (kind == "dash" || kind == "hls") {
		subs = m.probeManifestSubtitles(ctx, rawURL, kind, headers)
	}
	sortProbeSubtitles(subs)

	return &ProbeResult{
		URL:         rawURL,
		Kind:        kind,
		Engine:      "ytdlp",
		EngineReady: true,
		Title:       parsed.Title,
		Filename:    name,
		TotalBytes:  sz,
		DurationSec: parsed.Duration,
		Width:       bestMeta.Width,
		Height:      bestMeta.Height,
		FPS:         bestMeta.FPS,
		BitrateBps:  bestMeta.BitrateBps,
		VideoCodec:  bestMeta.Codec,
		AudioCodec:  bestMeta.AudioCodec,
		Thumbnail:   parsed.Thumbnail,
		Extractor:   parsed.Extractor,
		Qualities:   qualities,
		Subtitles:   subs,
	}, nil
}

func (m *Manager) probeStreamWithFFprobe(ctx context.Context, rawURL, kind string, headers map[string]string) (*ProbeResult, error) {
	u, _ := url.Parse(rawURL)
	base := "stream"
	if u != nil {
		b := path.Base(u.Path)
		if b != "" && b != "/" && b != "." {
			base = strings.TrimSuffix(strings.TrimSuffix(b, ".mpd"), ".m3u8")
			base = sanitizeFilename(base)
		}
	}
	if base == "" {
		base = "stream"
	}
	filename := base + ".mp4"

	if m.cfg.FFmpegPath == "" {
		return &ProbeResult{
			URL:         rawURL,
			Kind:        kind,
			Engine:      "ffmpeg",
			EngineReady: false,
			EngineHint:  "Install FFmpeg (or yt-dlp + FFmpeg) on the server to download DASH (.mpd) and HLS (.m3u8) streams.",
			Filename:    filename,
			Qualities:   []QualityPreset{{ID: "best", Label: "Stream Copy (MP4)"}},
		}, nil
	}

	var ffInfo *ffprobeStreamInfo
	if m.cfg.FFprobePath != "" {
		ffInfo = m.runFFprobeStreamInfo(ctx, rawURL, headers, 15*time.Second)
	}

	manifestSubs, manifestVariants := m.probeManifestDetails(ctx, rawURL, kind, headers)
	sortProbeSubtitles(manifestSubs)

	qualities := manifestVariants
	if len(qualities) == 0 {
		qualities = []QualityPreset{{ID: "best", Label: "Best Stream Copy (MP4)"}}
	}

	res := &ProbeResult{
		URL:         rawURL,
		Kind:        kind,
		Engine:      "ffmpeg",
		EngineReady: true,
		EngineHint:  "Using FFmpeg stream copy (-c copy, 0% video CPU). Install yt-dlp for multi-quality DASH/HLS selection.",
		Filename:    filename,
		Qualities:   qualities,
		Subtitles:   manifestSubs,
	}
	if ffInfo != nil {
		res.DurationSec = ffInfo.DurationSec
		res.Width = ffInfo.Width
		res.Height = ffInfo.Height
		res.FPS = ffInfo.FPS
		res.BitrateBps = ffInfo.BitrateBps
		res.VideoCodec = ffInfo.VideoCodec
		res.AudioCodec = ffInfo.AudioCodec
	}
	if res.Height == 0 && len(manifestVariants) > 0 {
		res.Width = manifestVariants[0].Width
		res.Height = manifestVariants[0].Height
		res.FPS = manifestVariants[0].FPS
		res.BitrateBps = manifestVariants[0].BitrateBps
		res.VideoCodec = manifestVariants[0].Codec
		res.AudioCodec = manifestVariants[0].AudioCodec
	}
	if res.DurationSec > 0 {
		for i := range res.Qualities {
			if res.Qualities[i].SizeBytes <= 0 && res.Qualities[i].BitrateBps > 0 {
				res.Qualities[i].SizeBytes = int64(res.DurationSec * float64(res.Qualities[i].BitrateBps) / 8.0)
			}
		}
	}
	return res, nil
}

func inferFilenameFromResponse(resp *http.Response, reqURL *url.URL) string {
	if cd := resp.Header.Get("Content-Disposition"); cd != "" {
		if _, params, err := mime.ParseMediaType(cd); err == nil {
			if fn := strings.TrimSpace(params["filename"]); fn != "" {
				if clean := sanitizeFilename(fn); clean != "" {
					return clean
				}
			}
		}
	}
	if reqURL != nil {
		if decoded, err := url.PathUnescape(path.Base(reqURL.Path)); err == nil {
			if clean := sanitizeFilename(decoded); clean != "" && clean != "." && clean != "/" {
				return clean
			}
		}
	}
	ct := strings.Split(resp.Header.Get("Content-Type"), ";")[0]
	ext := ""
	if exts, err := mime.ExtensionsByType(strings.TrimSpace(ct)); err == nil && len(exts) > 0 {
		ext = exts[0]
	}
	return "download" + ext
}

func sanitizeFilename(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	// Replace path separators and Windows-illegal filename characters.
	repl := strings.NewReplacer(
		"/", "_", "\\", "_", ":", "_", "*", "_", "?", "",
		"\"", "", "<", "", ">", "", "|", "_", "\r", " ", "\n", " ", "\t", " ",
	)
	s := strings.TrimSpace(repl.Replace(raw))
	s = strings.Trim(s, ". ")
	if len(s) > 180 {
		ext := path.Ext(s)
		if len(ext) < 16 {
			s = strings.TrimSpace(s[:180-len(ext)]) + ext
		} else {
			s = strings.TrimSpace(s[:180])
		}
	}
	return s
}

func appendYtdlpHeaderArgs(args []string, headers map[string]string) []string {
	if len(headers) == 0 {
		return args
	}
	// Deterministic order: use native --referer and --user-agent flags so yt-dlp
	// propagates them cleanly across extractors, child playlists, and HLS/DASH fragments.
	if ref := strings.TrimSpace(headers["Referer"]); ref != "" {
		args = append(args, "--referer", ref)
	}
	if ua := strings.TrimSpace(headers["User-Agent"]); ua != "" {
		args = append(args, "--user-agent", ua)
	}
	keys := make([]string, 0, len(headers))
	for k := range headers {
		if strings.EqualFold(k, "Referer") || strings.EqualFold(k, "User-Agent") {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if v := strings.TrimSpace(headers[k]); v != "" {
			args = append(args, "--add-header", fmt.Sprintf("%s: %s", k, v))
		}
	}
	return args
}

func formatFFmpegHeaders(headers map[string]string) string {
	if len(headers) == 0 {
		return ""
	}
	keys := make([]string, 0, len(headers))
	for k := range headers {
		if strings.EqualFold(k, "User-Agent") {
			continue
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		v := strings.TrimSpace(headers[k])
		if v == "" {
			continue
		}
		b.WriteString(k)
		b.WriteString(": ")
		b.WriteString(v)
		b.WriteString("\r\n")
	}
	return b.String()
}

func subtitleExtRank(ext string) int {
	switch strings.ToLower(ext) {
	case "ass":
		return 0
	case "ssa":
		return 1
	case "srt":
		return 2
	case "vtt":
		return 3
	default:
		return 10
	}
}

func isCommonAutoCaptionLang(lang string) bool {
	base := strings.ToLower(strings.SplitN(lang, "-", 2)[0])
	switch base {
	case "id", "en", "ja", "ko", "zh", "ms", "es", "fr", "de", "pt", "ar", "ru":
		return true
	default:
		return false
	}
}

func subLangPriority(lang string) int {
	base := strings.ToLower(strings.SplitN(lang, "-", 2)[0])
	switch base {
	case "id", "ind", "ina":
		return 0
	case "en", "eng":
		return 1
	case "ja", "jpn":
		return 2
	case "ms", "msa":
		return 3
	case "ko", "kor":
		return 4
	case "zh", "chi", "zho":
		return 5
	default:
		return 20
	}
}

func sortProbeSubtitles(subs []ProbeSubtitle) {
	sort.SliceStable(subs, func(i, j int) bool {
		if subs[i].Auto != subs[j].Auto {
			return !subs[i].Auto
		}
		pi, pj := subLangPriority(subs[i].Lang), subLangPriority(subs[j].Lang)
		if pi != pj {
			return pi < pj
		}
		return subs[i].Lang < subs[j].Lang
	})
}

func friendlySubLang(code string) string {
	base := strings.ToLower(strings.SplitN(strings.TrimSpace(code), "-", 2)[0])
	switch base {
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

func isVideoDirectResponse(filename, contentType string) bool {
	if strings.HasPrefix(strings.ToLower(contentType), "video/") {
		return true
	}
	switch strings.ToLower(path.Ext(filename)) {
	case ".mp4", ".mkv", ".webm", ".mov", ".m4v", ".avi", ".ts":
		return true
	default:
		return false
	}
}

// probeSiblingVideoSubtitles quickly checks (parallel HEAD, 1.5s budget) whether a direct HTTP
// video URL has adjacent sidecar subtitle files (.ass/.id.ass/.en.ass/.srt/.vtt) on the same server.
func (m *Manager) probeSiblingVideoSubtitles(ctx context.Context, videoURL *url.URL, headers map[string]string) []ProbeSubtitle {
	if videoURL == nil || videoURL.Path == "" {
		return nil
	}
	ext := path.Ext(videoURL.Path)
	if ext == "" {
		return nil
	}
	stemPath := strings.TrimSuffix(videoURL.Path, ext)
	if stemPath == "" || strings.HasSuffix(stemPath, "/") {
		return nil
	}

	type candidate struct {
		suffix string
		lang   string
		subExt string
	}
	candidates := []candidate{
		{".ass", "und", "ass"},
		{".id.ass", "id", "ass"},
		{".en.ass", "en", "ass"},
		{".srt", "und", "srt"},
		{".id.srt", "id", "srt"},
		{".vtt", "und", "vtt"},
	}

	pctx, cancel := context.WithTimeout(ctx, 1800*time.Millisecond)
	defer cancel()
	client := NewSafeHTTPClient(m.cfg.AllowPrivateIPs, 1800*time.Millisecond)

	var (
		mu   sync.Mutex
		wg   sync.WaitGroup
		subs []ProbeSubtitle
	)
	for _, cand := range candidates {
		wg.Add(1)
		go func(c candidate) {
			defer wg.Done()
			u2 := *videoURL
			u2.Path = stemPath + c.suffix
			u2.RawPath = ""
			req, err := http.NewRequestWithContext(pctx, http.MethodHead, u2.String(), nil)
			if err != nil {
				return
			}
			req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; FilgerDownloader/1.0)")
			for k, v := range headers {
				req.Header.Set(k, v)
			}
			resp, err := client.Do(req)
			if err != nil {
				return
			}
			_ = resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				return
			}
			ct := strings.ToLower(strings.TrimSpace(strings.Split(resp.Header.Get("Content-Type"), ";")[0]))
			if strings.Contains(ct, "text/html") || strings.HasPrefix(ct, "image/") || strings.HasPrefix(ct, "video/") {
				return
			}
			if resp.ContentLength > 15*1024*1024 {
				return
			}
			label := friendlySubLang(c.lang)
			if c.lang == "und" {
				label = "Default"
			}
			mu.Lock()
			subs = append(subs, ProbeSubtitle{
				Lang:    c.lang,
				Label:   label,
				Formats: []string{c.subExt},
				URL:     u2.String(),
			})
			mu.Unlock()
		}(cand)
	}
	wg.Wait()
	sortProbeSubtitles(subs)
	return subs
}

var hlsAttrRe = regexp.MustCompile(`([A-Z0-9-]+)=("([^"]*)"|([^,]*))`)

func (m *Manager) probeManifestSubtitles(ctx context.Context, rawURL, kind string, headers map[string]string) []ProbeSubtitle {
	subs, _ := m.probeManifestDetails(ctx, rawURL, kind, headers)
	return subs
}

func (m *Manager) probeManifestDetails(ctx context.Context, rawURL, kind string, headers map[string]string) ([]ProbeSubtitle, []QualityPreset) {
	pctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	client := NewSafeHTTPClient(m.cfg.AllowPrivateIPs, 8*time.Second)
	req, err := http.NewRequestWithContext(pctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, nil
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; FilgerDownloader/1.0)")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil || len(body) == 0 {
		return nil, nil
	}
	baseURL := resp.Request.URL

	if kind == "hls" || strings.Contains(string(body[:min(128, len(body))]), "#EXTM3U") {
		text := string(body)
		return parseHLSSubtitles(text, baseURL), parseHLSVariants(text, baseURL)
	}
	return parseDASHSubtitles(body, baseURL), parseDASHVariants(body)
}

type ytdlpFormatEntry struct {
	Width          int     `json:"width"`
	Height         int     `json:"height"`
	FPS            float64 `json:"fps"`
	TBR            float64 `json:"tbr"`
	VBR            float64 `json:"vbr"`
	ABR            float64 `json:"abr"`
	VCodec         string  `json:"vcodec"`
	ACodec         string  `json:"acodec"`
	Ext            string  `json:"ext"`
	Filesize       int64   `json:"filesize"`
	FilesizeApprox int64   `json:"filesize_approx"`
	URL            string  `json:"url"`
}

func friendlyCodecName(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" || s == "none" {
		return ""
	}
	switch {
	case strings.HasPrefix(s, "avc1"), strings.HasPrefix(s, "h264"), strings.Contains(s, "avc"):
		return "H.264"
	case strings.HasPrefix(s, "hev1"), strings.HasPrefix(s, "hvc1"), strings.HasPrefix(s, "hevc"), strings.Contains(s, "h265"):
		return "HEVC"
	case strings.HasPrefix(s, "vp09"), strings.HasPrefix(s, "vp9"):
		return "VP9"
	case strings.HasPrefix(s, "vp08"), strings.HasPrefix(s, "vp8"):
		return "VP8"
	case strings.HasPrefix(s, "av01"), strings.HasPrefix(s, "av1"):
		return "AV1"
	case strings.HasPrefix(s, "mp4a"), strings.HasPrefix(s, "aac"):
		return "AAC"
	case strings.HasPrefix(s, "opus"):
		return "Opus"
	case strings.HasPrefix(s, "vorbis"):
		return "Vorbis"
	case strings.HasPrefix(s, "mp3"), strings.HasPrefix(s, "mp4a.6b"):
		return "MP3"
	case strings.HasPrefix(s, "ac-3"), strings.HasPrefix(s, "ec-3"), strings.HasPrefix(s, "ac3"):
		return "AC3"
	default:
		if dot := strings.IndexByte(s, '.'); dot > 0 {
			s = s[:dot]
		}
		return strings.ToUpper(s)
	}
}

func parseCodecPair(codecsAttr string) (string, string) {
	var video, audio string
	for _, part := range strings.Split(codecsAttr, ",") {
		p := strings.TrimSpace(part)
		if p == "" {
			continue
		}
		name := friendlyCodecName(p)
		switch name {
		case "H.264", "HEVC", "VP9", "VP8", "AV1":
			if video == "" {
				video = name
			}
		case "AAC", "Opus", "Vorbis", "MP3", "AC3":
			if audio == "" {
				audio = name
			}
		}
	}
	return video, audio
}

func buildYtdlpQualityPresets(
	formats []ytdlpFormatEntry,
	durationSec float64,
	fallbackW, fallbackH int,
	fallbackFPS, fallbackTBR float64,
	fallbackVCodec, fallbackACodec string,
) ([]QualityPreset, QualityPreset) {
	// Find best audio-only stream so video-only adaptive streams get accurate combined size & audio codec.
	var bestAudio ytdlpFormatEntry
	var bestAudioScore float64
	for _, f := range formats {
		isAudioOnly := (f.VCodec == "none" || f.Height == 0) && f.ACodec != "" && f.ACodec != "none"
		if !isAudioOnly {
			continue
		}
		br := f.ABR
		if br <= 0 {
			br = f.TBR
		}
		if br >= bestAudioScore {
			bestAudioScore = br
			bestAudio = f
		}
	}
	bestAudioSize := bestAudio.Filesize
	if bestAudioSize <= 0 {
		bestAudioSize = bestAudio.FilesizeApprox
	}
	bestAudioBps := int64(bestAudioScore * 1000)
	if bestAudioSize <= 0 && durationSec > 0 && bestAudioBps > 0 {
		bestAudioSize = int64(durationSec * float64(bestAudioBps) / 8.0)
	}
	bestAudioCodec := friendlyCodecName(bestAudio.ACodec)
	if bestAudioCodec == "" {
		bestAudioCodec = friendlyCodecName(fallbackACodec)
	}

	tiers := []struct {
		id     string
		minH   int
		maxH   int
		label  string
	}{
		{"2160p", 1800, 2600, "4K 2160p"},
		{"1440p", 1200, 1799, "1440p QHD"},
		{"1080p", 900, 1199, "1080p Full HD"},
		{"720p", 600, 899, "720p HD"},
		{"480p", 400, 599, "480p SD"},
		{"360p", 200, 399, "360p"},
	}

	pickBestInRange := func(minH, maxH int) (QualityPreset, bool) {
		var best *ytdlpFormatEntry
		var bestScore float64
		for i := range formats {
			f := &formats[i]
			if f.Height < minH || f.Height > maxH {
				continue
			}
			if f.VCodec == "none" {
				continue
			}
			br := f.TBR
			if br <= 0 {
				br = f.VBR
			}
			// Slightly prefer H.264/MP4 for direct-play compatibility when bitrate is comparable.
			codecBonus := 0.0
			vc := friendlyCodecName(f.VCodec)
			if vc == "H.264" {
				codecBonus = 50.0
			}
			score := float64(f.Height)*10 + f.FPS*2 + br/50 + codecBonus
			if best == nil || score > bestScore {
				best = f
				bestScore = score
			}
		}
		if best == nil {
			return QualityPreset{}, false
		}
		vBps := int64(best.TBR * 1000)
		if vBps <= 0 {
			vBps = int64(best.VBR * 1000)
		}
		hasAudio := best.ACodec != "" && best.ACodec != "none"
		totalBps := vBps
		if !hasAudio && bestAudioBps > 0 {
			totalBps += bestAudioBps
		}
		sz := best.Filesize
		if sz <= 0 {
			sz = best.FilesizeApprox
		}
		if sz > 0 && !hasAudio && bestAudioSize > 0 {
			sz += bestAudioSize
		}
		if sz <= 0 && durationSec > 0 && totalBps > 0 {
			sz = int64(durationSec * float64(totalBps) / 8.0)
		}
		ac := friendlyCodecName(best.ACodec)
		if ac == "" {
			ac = bestAudioCodec
		}
		return QualityPreset{
			Width:      best.Width,
			Height:     best.Height,
			FPS:        best.FPS,
			BitrateBps: totalBps,
			Codec:      friendlyCodecName(best.VCodec),
			AudioCodec: ac,
			SizeBytes:  sz,
		}, true
	}

	var tierPresets []QualityPreset
	var highestMeta QualityPreset
	for _, t := range tiers {
		if q, ok := pickBestInRange(t.minH, t.maxH); ok {
			q.ID = t.id
			if q.FPS >= 50 {
				q.Label = fmt.Sprintf("%s · %.0ffps", t.label, q.FPS)
			} else {
				q.Label = t.label
			}
			if highestMeta.Height == 0 {
				highestMeta = q
			}
			tierPresets = append(tierPresets, q)
		}
	}

	if highestMeta.Height == 0 && fallbackH > 0 {
		bps := int64(fallbackTBR * 1000)
		var est int64
		if durationSec > 0 && bps > 0 {
			est = int64(durationSec * float64(bps) / 8.0)
		}
		highestMeta = QualityPreset{
			ID:         "best",
			Label:      fmt.Sprintf("%dp", fallbackH),
			Width:      fallbackW,
			Height:     fallbackH,
			FPS:        fallbackFPS,
			BitrateBps: bps,
			Codec:      friendlyCodecName(fallbackVCodec),
			AudioCodec: friendlyCodecName(fallbackACodec),
			SizeBytes:  est,
		}
	}

	if len(tierPresets) == 0 {
		return defaultStreamQualities(highestMeta.Height), highestMeta
	}

	bestEntry := highestMeta
	bestEntry.ID = "best"
	if highestMeta.Height > 0 {
		bestEntry.Label = fmt.Sprintf("Best (%dp)", highestMeta.Height)
	} else {
		bestEntry.Label = "Best Available (MP4)"
	}

	out := make([]QualityPreset, 0, len(tierPresets)+3)
	out = append(out, bestEntry)
	out = append(out, tierPresets...)
	out = append(out,
		QualityPreset{
			ID:         "audio-m4a",
			Label:      "Audio Only (M4A)",
			BitrateBps: bestAudioBps,
			AudioCodec: "AAC",
			SizeBytes:  bestAudioSize,
		},
		QualityPreset{
			ID:         "audio-mp3",
			Label:      "Audio Only (MP3)",
			BitrateBps: bestAudioBps,
			AudioCodec: "MP3",
			SizeBytes:  bestAudioSize,
		},
	)
	return out, highestMeta
}

type ffprobeStreamInfo struct {
	DurationSec float64
	Width       int
	Height      int
	FPS         float64
	BitrateBps  int64
	VideoCodec  string
	AudioCodec  string
}

func (m *Manager) runFFprobeStreamInfo(ctx context.Context, rawURL string, headers map[string]string, timeout time.Duration) *ffprobeStreamInfo {
	if m.cfg.FFprobePath == "" {
		return nil
	}
	pctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	args := []string{
		"-v", "quiet",
		"-protocol_whitelist", "https,http,tcp,tls,crypto",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
	}
	if ua := strings.TrimSpace(headers["User-Agent"]); ua != "" {
		args = append(args, "-user_agent", ua)
	}
	if hdrStr := formatFFmpegHeaders(headers); hdrStr != "" {
		args = append(args, "-headers", hdrStr)
	}
	args = append(args, rawURL)
	out, err := exec.CommandContext(pctx, m.cfg.FFprobePath, args...).Output()
	if err != nil {
		return nil
	}
	var parsed struct {
		Format struct {
			Duration string `json:"duration"`
			BitRate  string `json:"bit_rate"`
		} `json:"format"`
		Streams []struct {
			CodecType  string `json:"codec_type"`
			CodecName  string `json:"codec_name"`
			Width      int    `json:"width"`
			Height     int    `json:"height"`
			AvgFPS     string `json:"avg_frame_rate"`
			RFrameRate string `json:"r_frame_rate"`
			BitRate    string `json:"bit_rate"`
		} `json:"streams"`
	}
	if json.Unmarshal(out, &parsed) != nil {
		return nil
	}
	info := &ffprobeStreamInfo{}
	info.DurationSec, _ = strconv.ParseFloat(parsed.Format.Duration, 64)
	info.BitrateBps, _ = strconv.ParseInt(parsed.Format.BitRate, 10, 64)
	for _, s := range parsed.Streams {
		if s.CodecType == "video" && s.Height > info.Height {
			info.Width = s.Width
			info.Height = s.Height
			info.VideoCodec = friendlyCodecName(s.CodecName)
			info.FPS = parseFFprobeFPS(s.AvgFPS)
			if info.FPS <= 0 {
				info.FPS = parseFFprobeFPS(s.RFrameRate)
			}
			if info.BitrateBps <= 0 {
				info.BitrateBps, _ = strconv.ParseInt(s.BitRate, 10, 64)
			}
		} else if s.CodecType == "audio" && info.AudioCodec == "" {
			info.AudioCodec = friendlyCodecName(s.CodecName)
		}
	}
	return info
}

func parseFFprobeFPS(raw string) float64 {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "0/0" {
		return 0
	}
	if numStr, denStr, ok := strings.Cut(raw, "/"); ok {
		num, err1 := strconv.ParseFloat(numStr, 64)
		den, err2 := strconv.ParseFloat(denStr, 64)
		if err1 == nil && err2 == nil && den > 0 && num/den <= 240 {
			return num / den
		}
		return 0
	}
	v, _ := strconv.ParseFloat(raw, 64)
	if v > 240 {
		return 0
	}
	return v
}

func parseHLSVariants(manifest string, baseURL *url.URL) []QualityPreset {
	var out []QualityPreset
	scanner := bufio.NewScanner(strings.NewReader(manifest))
	var pending *QualityPreset
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "#EXT-X-STREAM-INF:") {
			attrs := make(map[string]string)
			for _, match := range hlsAttrRe.FindAllStringSubmatch(line[len("#EXT-X-STREAM-INF:"):], -1) {
				val := match[3]
				if val == "" {
					val = match[4]
				}
				attrs[match[1]] = val
			}
			var w, h int
			if resStr := attrs["RESOLUTION"]; resStr != "" {
				if ws, hs, ok := strings.Cut(strings.ToLower(resStr), "x"); ok {
					w, _ = strconv.Atoi(ws)
					h, _ = strconv.Atoi(hs)
				}
			}
			bw, _ := strconv.ParseInt(attrs["AVERAGE-BANDWIDTH"], 10, 64)
			if bw <= 0 {
				bw, _ = strconv.ParseInt(attrs["BANDWIDTH"], 10, 64)
			}
			fps, _ := strconv.ParseFloat(attrs["FRAME-RATE"], 64)
			vc, ac := parseCodecPair(attrs["CODECS"])
			id := "best"
			label := "Stream"
			if h > 0 {
				id = fmt.Sprintf("%dp", h)
				label = fmt.Sprintf("%dp", h)
				if h >= 2160 {
					label = "4K 2160p"
				}
				if fps >= 50 {
					label = fmt.Sprintf("%s · %.0ffps", label, fps)
				}
			} else if bw > 0 {
				label = fmt.Sprintf("%.1f Mbps", float64(bw)/1_000_000.0)
			}
			pending = &QualityPreset{
				ID:         id,
				Label:      label,
				Width:      w,
				Height:     h,
				FPS:        fps,
				BitrateBps: bw,
				Codec:      vc,
				AudioCodec: ac,
			}
			continue
		}
		if strings.HasPrefix(line, "#") {
			continue
		}
		if pending != nil {
			pending.URL = resolveRelativeURL(baseURL, line)
			out = append(out, *pending)
			pending = nil
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Height != out[j].Height {
			return out[i].Height > out[j].Height
		}
		return out[i].BitrateBps > out[j].BitrateBps
	})
	return out
}

func parseDASHVariants(raw []byte) []QualityPreset {
	type dashRep struct {
		ID        string `xml:"id,attr"`
		MimeType  string `xml:"mimeType,attr"`
		Codecs    string `xml:"codecs,attr"`
		Width     int    `xml:"width,attr"`
		Height    int    `xml:"height,attr"`
		Bandwidth int64  `xml:"bandwidth,attr"`
		FrameRate string `xml:"frameRate,attr"`
	}
	type dashAdapt struct {
		ContentType    string    `xml:"contentType,attr"`
		MimeType       string    `xml:"mimeType,attr"`
		Representation []dashRep `xml:"Representation"`
	}
	type dashPeriod struct {
		AdaptationSet []dashAdapt `xml:"AdaptationSet"`
	}
	type dashMPD struct {
		Period []dashPeriod `xml:"Period"`
	}
	var mpd dashMPD
	if xml.Unmarshal(raw, &mpd) != nil {
		return nil
	}
	var out []QualityPreset
	seen := make(map[string]struct{})
	for _, p := range mpd.Period {
		for _, a := range p.AdaptationSet {
			ct := strings.ToLower(a.ContentType)
			mt := strings.ToLower(a.MimeType)
			for _, r := range a.Representation {
				rmt := strings.ToLower(r.MimeType)
				isVideo := ct == "video" || strings.HasPrefix(mt, "video/") || strings.HasPrefix(rmt, "video/") || r.Height > 0
				if !isVideo || r.Height <= 0 {
					continue
				}
				fps := parseFFprobeFPS(r.FrameRate)
				vc, ac := parseCodecPair(r.Codecs)
				key := fmt.Sprintf("%d-%d-%s", r.Height, r.Bandwidth/100000, vc)
				if _, ok := seen[key]; ok {
					continue
				}
				seen[key] = struct{}{}
				label := fmt.Sprintf("%dp", r.Height)
				if r.Height >= 2160 {
					label = "4K 2160p"
				}
				if fps >= 50 {
					label = fmt.Sprintf("%s · %.0ffps", label, fps)
				}
				out = append(out, QualityPreset{
					ID:         fmt.Sprintf("%dp", r.Height),
					Label:      label,
					Width:      r.Width,
					Height:     r.Height,
					FPS:        fps,
					BitrateBps: r.Bandwidth,
					Codec:      vc,
					AudioCodec: ac,
				})
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Height != out[j].Height {
			return out[i].Height > out[j].Height
		}
		return out[i].BitrateBps > out[j].BitrateBps
	})
	return out
}

func parseHLSSubtitles(manifest string, baseURL *url.URL) []ProbeSubtitle {
	var out []ProbeSubtitle
	scanner := bufio.NewScanner(strings.NewReader(manifest))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "#EXT-X-MEDIA:") {
			continue
		}
		attrs := make(map[string]string)
		for _, match := range hlsAttrRe.FindAllStringSubmatch(line[len("#EXT-X-MEDIA:"):], -1) {
			val := match[3]
			if val == "" {
				val = match[4]
			}
			attrs[match[1]] = val
		}
		if !strings.EqualFold(attrs["TYPE"], "SUBTITLES") {
			continue
		}
		uri := strings.TrimSpace(attrs["URI"])
		if uri == "" {
			continue
		}
		resolved := resolveRelativeURL(baseURL, uri)
		lang := strings.ToLower(strings.TrimSpace(attrs["LANGUAGE"]))
		if lang == "" {
			lang = "und"
		}
		label := strings.TrimSpace(attrs["NAME"])
		if label == "" {
			label = friendlySubLang(lang)
		}
		ext := inferSubExtFromURL(resolved, "vtt")
		out = append(out, ProbeSubtitle{
			Lang:    lang,
			Label:   label,
			Formats: []string{ext},
			URL:     resolved,
		})
	}
	return out
}

func parseDASHSubtitles(raw []byte, baseURL *url.URL) []ProbeSubtitle {
	type dashRep struct {
		MimeType string `xml:"mimeType,attr"`
		BaseURL  string `xml:"BaseURL"`
	}
	type dashAdapt struct {
		ContentType    string    `xml:"contentType,attr"`
		MimeType       string    `xml:"mimeType,attr"`
		Lang           string    `xml:"lang,attr"`
		Label          string    `xml:"Label"`
		BaseURL        string    `xml:"BaseURL"`
		Representation []dashRep `xml:"Representation"`
	}
	type dashPeriod struct {
		BaseURL       string      `xml:"BaseURL"`
		AdaptationSet []dashAdapt `xml:"AdaptationSet"`
	}
	type dashMPD struct {
		BaseURL string       `xml:"BaseURL"`
		Period  []dashPeriod `xml:"Period"`
	}

	var mpd dashMPD
	if err := xml.Unmarshal(raw, &mpd); err != nil {
		return nil
	}

	var out []ProbeSubtitle
	rootBase := baseURL
	if strings.TrimSpace(mpd.BaseURL) != "" {
		if u, err := url.Parse(resolveRelativeURL(baseURL, strings.TrimSpace(mpd.BaseURL))); err == nil {
			rootBase = u
		}
	}

	for _, period := range mpd.Period {
		pBase := rootBase
		if strings.TrimSpace(period.BaseURL) != "" {
			if u, err := url.Parse(resolveRelativeURL(rootBase, strings.TrimSpace(period.BaseURL))); err == nil {
				pBase = u
			}
		}
		for _, adapt := range period.AdaptationSet {
			ct := strings.ToLower(adapt.ContentType)
			mt := strings.ToLower(adapt.MimeType)
			isText := ct == "text" || strings.HasPrefix(mt, "text/") || strings.Contains(mt, "ttml") || strings.Contains(mt, "vtt")
			if !isText {
				for _, rep := range adapt.Representation {
					rmt := strings.ToLower(rep.MimeType)
					if strings.HasPrefix(rmt, "text/") || strings.Contains(rmt, "vtt") || strings.Contains(rmt, "ass") || strings.Contains(rmt, "srt") {
						isText = true
						break
					}
				}
			}
			if !isText {
				continue
			}

			subRel := strings.TrimSpace(adapt.BaseURL)
			for _, rep := range adapt.Representation {
				if strings.TrimSpace(rep.BaseURL) != "" {
					subRel = strings.TrimSpace(rep.BaseURL)
					break
				}
			}
			if subRel == "" {
				continue
			}
			resolved := resolveRelativeURL(pBase, subRel)
			lang := strings.ToLower(strings.TrimSpace(adapt.Lang))
			if lang == "" {
				lang = "und"
			}
			label := strings.TrimSpace(adapt.Label)
			if label == "" {
				label = friendlySubLang(lang)
			}
			ext := inferSubExtFromURL(resolved, "vtt")
			out = append(out, ProbeSubtitle{
				Lang:    lang,
				Label:   label,
				Formats: []string{ext},
				URL:     resolved,
			})
		}
	}
	return out
}

func resolveRelativeURL(base *url.URL, ref string) string {
	ref = strings.TrimSpace(ref)
	if base == nil || ref == "" {
		return ref
	}
	ru, err := url.Parse(ref)
	if err != nil {
		return ref
	}
	return base.ResolveReference(ru).String()
}

func inferSubExtFromURL(rawURL, fallback string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return fallback
	}
	ext := strings.TrimPrefix(strings.ToLower(path.Ext(u.Path)), ".")
	switch ext {
	case "ass", "ssa", "srt", "vtt":
		return ext
	default:
		return fallback
	}
}
