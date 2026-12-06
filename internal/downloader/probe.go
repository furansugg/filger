package downloader

import (
	"context"
	"encoding/json"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"os/exec"
	"path"
	"strconv"
	"strings"
	"time"
)

type QualityPreset struct {
	ID    string `json:"id"`
	Label string `json:"label"`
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
	return &ProbeResult{
		URL:         finalURL,
		Kind:        "direct",
		Engine:      "http",
		EngineReady: true,
		Filename:    filename,
		TotalBytes:  totalBytes,
		MimeType:    ct,
		Resumable:   resumable,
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
	for k, v := range headers {
		args = append(args, "--add-header", fmt.Sprintf("%s:%s", k, v))
	}
	args = append(args, rawURL)

	cmd := exec.CommandContext(pctx, ytdlpPath, args...)
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("yt-dlp probe failed: %w", err)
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

	return &ProbeResult{
		URL:         rawURL,
		Kind:        kind,
		Engine:      "ffmpeg",
		EngineReady: true,
		EngineHint:  "Using FFmpeg stream copy (-c copy, 0% video CPU). Install yt-dlp for multi-quality DASH/HLS selection.",
		Filename:    filename,
		DurationSec: dur,
		Qualities:   []QualityPreset{{ID: "best", Label: "Best Stream Copy (MP4)"}},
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

func formatFFmpegHeaders(headers map[string]string) string {
	if len(headers) == 0 {
		return ""
	}
	var b strings.Builder
	for k, v := range headers {
		b.WriteString(k)
		b.WriteString(": ")
		b.WriteString(v)
		b.WriteString("\r\n")
	}
	return b.String()
}
