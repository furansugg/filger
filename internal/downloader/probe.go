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
	ID    string `json:"id"`
	Label string `json:"label"`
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
		{"1080p", 1080, "1080p Full HD (MP4)"},
		{"720p", 720, "720p HD (MP4)"},
		{"480p", 480, "480p SD (MP4)"},
		{"360p", 360, "360p Data Saver (MP4)"},
	}
	for _, t := range tiers {
		if maxHeight == 0 || t.height <= maxHeight {
			out = append(out, QualityPreset{ID: t.id, Label: t.label})
		}
	}
	out = append(out,
		QualityPreset{ID: "audio-mp3", Label: "Audio Only (MP3)"},
		QualityPreset{ID: "audio-m4a", Label: "Audio Only (M4A)"},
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
	var siblingSubs []ProbeSubtitle
	if isVideoDirectResponse(filename, ct) {
		siblingSubs = m.probeSiblingVideoSubtitles(ctx, resp.Request.URL, headers)
	}
	return &ProbeResult{
		URL:         finalURL,
		Kind:        "direct",
		Engine:      "http",
		EngineReady: true,
		Filename:    filename,
		TotalBytes:  totalBytes,
		MimeType:    ct,
		Resumable:   resumable,
		Subtitles:   siblingSubs,
	}, nil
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
		Height         int     `json:"height"`
		Formats        []struct {
			Height int `json:"height"`
		} `json:"formats"`
		Subtitles         map[string][]ytdlpSubFormat `json:"subtitles"`
		AutomaticCaptions map[string][]ytdlpSubFormat `json:"automatic_captions"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil {
		return nil, fmt.Errorf("parse yt-dlp metadata: %w", err)
	}

	maxH := parsed.Height
	for _, f := range parsed.Formats {
		if f.Height > maxH {
			maxH = f.Height
		}
	}
	sz := parsed.Filesize
	if sz <= 0 {
		sz = parsed.FilesizeApprox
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
		Thumbnail:   parsed.Thumbnail,
		Extractor:   parsed.Extractor,
		Qualities:   defaultStreamQualities(maxH),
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

	var dur float64
	if m.cfg.FFprobePath != "" {
		pctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		args := []string{
			"-v", "quiet",
			"-protocol_whitelist", "https,http,tcp,tls,crypto",
			"-print_format", "json",
			"-show_format",
		}
		if ua := strings.TrimSpace(headers["User-Agent"]); ua != "" {
			args = append(args, "-user_agent", ua)
		}
		if hdrStr := formatFFmpegHeaders(headers); hdrStr != "" {
			args = append(args, "-headers", hdrStr)
		}
		args = append(args, rawURL)
		if out, err := exec.CommandContext(pctx, m.cfg.FFprobePath, args...).Output(); err == nil {
			var parsed struct {
				Format struct {
					Duration string `json:"duration"`
				} `json:"format"`
			}
			if json.Unmarshal(out, &parsed) == nil {
				dur, _ = strconv.ParseFloat(parsed.Format.Duration, 64)
			}
		}
	}

	manifestSubs := m.probeManifestSubtitles(ctx, rawURL, kind, headers)
	sortProbeSubtitles(manifestSubs)

	return &ProbeResult{
		URL:         rawURL,
		Kind:        kind,
		Engine:      "ffmpeg",
		EngineReady: true,
		EngineHint:  "Using FFmpeg stream copy (-c copy, 0% video CPU). Install yt-dlp for multi-quality DASH/HLS selection.",
		Filename:    filename,
		DurationSec: dur,
		Qualities:   []QualityPreset{{ID: "best", Label: "Best Stream Copy (MP4)"}},
		Subtitles:   manifestSubs,
	}, nil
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

// probeManifestSubtitles inspects raw HLS (.m3u8) or DASH (.mpd) manifests for declared text/subtitle tracks.
func (m *Manager) probeManifestSubtitles(ctx context.Context, rawURL, kind string, headers map[string]string) []ProbeSubtitle {
	pctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	client := NewSafeHTTPClient(m.cfg.AllowPrivateIPs, 8*time.Second)
	req, err := http.NewRequestWithContext(pctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; FilgerDownloader/1.0)")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil || len(body) == 0 {
		return nil
	}
	baseURL := resp.Request.URL

	if kind == "hls" || strings.Contains(string(body[:min(128, len(body))]), "#EXTM3U") {
		return parseHLSSubtitles(string(body), baseURL)
	}
	return parseDASHSubtitles(body, baseURL)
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
