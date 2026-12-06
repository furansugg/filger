package downloader

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/filger/filger/internal/db"
)

func setupTestDB(t *testing.T, mountRoot string) (*db.DB, string, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "filger-test.db")
	d, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("open test db: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })

	now := time.Now().UTC().Format(time.RFC3339)
	userID := "user-test-1"
	mountID := "mnt-test-1"

	if _, err := d.Exec(`
		INSERT INTO users (id, username, display_name, password_hash, role, is_active, created_at, updated_at)
		VALUES (?, 'tester', 'Tester', 'hash', 'admin', 1, ?, ?)
	`, userID, now, now); err != nil {
		t.Fatalf("seed user: %v", err)
	}

	if _, err := d.Exec(`
		INSERT INTO mounts (id, name, root_path, read_only, follow_symlinks, created_at)
		VALUES (?, 'TestMount', ?, 0, 0, ?)
	`, mountID, mountRoot, now); err != nil {
		t.Fatalf("seed mount: %v", err)
	}
	return d, userID, mountID
}

func waitForStatus(t *testing.T, ch <-chan Task, want Status, timeout time.Duration) Task {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case tk := <-ch:
			if tk.Status == want {
				return tk
			}
			if tk.Status == StatusFailed && want != StatusFailed {
				t.Fatalf("download failed unexpectedly: %s", tk.Error)
			}
		case <-deadline:
			t.Fatalf("timed out waiting for status %q", want)
		}
	}
}

func TestSSRFProtection(t *testing.T) {
	ctx := context.Background()

	blockedURLs := []string{
		"http://127.0.0.1:8080/api/v1/health",
		"http://[::1]:8080/secret",
		"http://10.0.0.1/internal.zip",
		"http://172.16.0.5/private",
		"http://192.168.1.1/router",
		"http://169.254.169.254/latest/meta-data/",
		"http://100.64.0.1/tailscale",
		"http://localhost/admin",
	}
	for _, raw := range blockedURLs {
		_, err := ValidateURL(ctx, raw, false)
		if !errors.Is(err, ErrBlockedAddress) {
			t.Errorf("ValidateURL(%q, allowPrivate=false) err = %v; want ErrBlockedAddress", raw, err)
		}
	}

	invalidURLs := []string{
		"",
		"file:///etc/passwd",
		"ftp://example.com/archive.zip",
		"gopher://127.0.0.1:6379/_INFO",
		"javascript:alert(1)",
		"http://user:pass@example.com/file.bin",
	}
	for _, raw := range invalidURLs {
		_, err := ValidateURL(ctx, raw, false)
		if !errors.Is(err, ErrInvalidURL) {
			t.Errorf("ValidateURL(%q) err = %v; want ErrInvalidURL", raw, err)
		}
	}

	// Verify SafeHTTPClient dialer blocks loopback even if ValidateURL wasn't called first.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("secret"))
	}))
	defer srv.Close()

	safeClient := NewSafeHTTPClient(false, 5*time.Second)
	resp, err := safeClient.Get(srv.URL)
	if resp != nil {
		_ = resp.Body.Close()
	}
	if err == nil || !errors.Is(err, ErrBlockedAddress) {
		t.Fatalf("SafeHTTPClient(false).Get(%s) err = %v; want ErrBlockedAddress", srv.URL, err)
	}

	// Verify SanitizeHeaders strips forbidden headers and CRLF injections.
	clean := SanitizeHeaders(map[string]string{
		"Referer":         "https://example.com/page",
		"User-Agent":      "CustomAgent/1.0",
		"Host":            "evil.internal",
		"X-Forwarded-For": "127.0.0.1",
		"Cookie":          "ok=1\r\nX-Injected: bad",
	})
	if clean["Referer"] != "https://example.com/page" {
		t.Errorf("expected Referer preserved, got %q", clean["Referer"])
	}
	if clean["User-Agent"] != "CustomAgent/1.0" {
		t.Errorf("expected User-Agent preserved, got %q", clean["User-Agent"])
	}
	if _, ok := clean["Host"]; ok {
		t.Error("expected Host header to be stripped")
	}
	if _, ok := clean["X-Forwarded-For"]; ok {
		t.Error("expected X-Forwarded-For header to be stripped")
	}
	if _, ok := clean["Cookie"]; ok {
		t.Error("expected Cookie with CRLF to be dropped")
	}
}

func TestHTTPDownloadPauseResumeAndConflict(t *testing.T) {
	mountRoot := t.TempDir()
	stagingDir := t.TempDir()
	d, userID, mountID := setupTestDB(t, mountRoot)

	// 512 KB deterministic payload.
	payload := make([]byte, 512*1024)
	if _, err := rand.Read(payload); err != nil {
		t.Fatalf("rand.Read: %v", err)
	}

	var rangeRequests atomic.Int32
	var slowMode atomic.Bool
	slowMode.Store(true)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Accept-Ranges", "bytes")
		w.Header().Set("ETag", `"filger-test-etag"`)
		w.Header().Set("Content-Disposition", `attachment; filename="release-v1.bin"`)
		w.Header().Set("Content-Type", "application/octet-stream")

		if r.Method == http.MethodHead {
			w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
			w.WriteHeader(http.StatusOK)
			return
		}

		start := 0
		if rng := r.Header.Get("Range"); strings.HasPrefix(rng, "bytes=") {
			rangeRequests.Add(1)
			spec := strings.TrimPrefix(rng, "bytes=")
			parts := strings.SplitN(spec, "-", 2)
			if s, err := strconv.Atoi(parts[0]); err == nil && s >= 0 && s < len(payload) {
				start = s
			}
			end := len(payload) - 1
			if len(parts) == 2 && parts[1] != "" {
				if e, err := strconv.Atoi(parts[1]); err == nil && e >= start && e < len(payload) {
					end = e
				}
			}
			slice := payload[start : end+1]
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(payload)))
			w.Header().Set("Content-Length", strconv.Itoa(len(slice)))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(slice)
			return
		}

		w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
		w.WriteHeader(http.StatusOK)

		if !slowMode.Load() {
			_, _ = w.Write(payload)
			return
		}

		// Trickle chunks so the downloader writes partial bytes and emits a live progress update before Pause.
		flusher, _ := w.(http.Flusher)
		const chunk = 32 * 1024
		for off := 0; off < len(payload); off += chunk {
			end := off + chunk
			if end > len(payload) {
				end = len(payload)
			}
			if _, err := w.Write(payload[off:end]); err != nil {
				return
			}
			if flusher != nil {
				flusher.Flush()
			}
			select {
			case <-r.Context().Done():
				return
			case <-time.After(90 * time.Millisecond):
			}
		}
	}))
	defer srv.Close()

	mgr := NewManager(d.DB, ManagerConfig{
		Enabled:         true,
		StagingDir:      stagingDir,
		MaxConcurrent:   2,
		MaxFileSizeMB:   100,
		AllowPrivateIPs: true, // local httptest server
		ResolveMount: func(ctx context.Context, mID string) (string, bool, error) {
			return mountRoot, false, nil
		},
	})
	defer mgr.Close()

	// 1. Probe URL
	probeRes, err := mgr.ProbeURL(context.Background(), srv.URL+"/download/file", nil)
	if err != nil {
		t.Fatalf("ProbeURL: %v", err)
	}
	if probeRes.Filename != "release-v1.bin" {
		t.Errorf("ProbeURL filename = %q; want release-v1.bin", probeRes.Filename)
	}
	if probeRes.TotalBytes != int64(len(payload)) || !probeRes.Resumable {
		t.Errorf("ProbeURL total=%d resumable=%v; want %d, true", probeRes.TotalBytes, probeRes.Resumable, len(payload))
	}

	// 2. Start download, pause mid-stream, resume via HTTP 206 Range.
	sub := mgr.Subscribe(userID)
	defer mgr.Unsubscribe(userID, sub)

	task, err := mgr.Enqueue(context.Background(), EnqueueRequest{
		UserID:    userID,
		MountID:   mountID,
		MountRoot: mountRoot,
		MountName: "TestMount",
		TargetDir: "/downloads",
		URL:       srv.URL + "/download/file",
		Engine:    "auto",
	})
	if err != nil {
		t.Fatalf("Enqueue: %v", err)
	}

	// Wait until client actually writes partial bytes & broadcasts live progress.
	progDeadline := time.After(6 * time.Second)
	for {
		select {
		case ev := <-sub:
			if ev.Status == StatusRunning && ev.DownloadedBytes > 0 {
				goto readyToPause
			}
			if ev.Status == StatusFailed {
				t.Fatalf("download failed before pause: %s", ev.Error)
			}
		case <-progDeadline:
			t.Fatal("timed out waiting for partial download progress event")
		}
	}
readyToPause:

	paused, err := mgr.Pause(context.Background(), userID, true, task.ID)
	if err != nil {
		t.Fatalf("Pause: %v", err)
	}
	if paused.Status != StatusPaused {
		t.Fatalf("after Pause status = %q; want paused", paused.Status)
	}
	if paused.DownloadedBytes == 0 || paused.DownloadedBytes >= int64(len(payload)) {
		t.Fatalf("unexpected partial downloadedBytes = %d", paused.DownloadedBytes)
	}

	// Resume and wait for completion.
	if _, err := mgr.Resume(context.Background(), userID, true, task.ID); err != nil {
		t.Fatalf("Resume: %v", err)
	}
	doneTask := waitForStatus(t, sub, StatusDone, 10*time.Second)

	if rangeRequests.Load() < 1 {
		t.Errorf("expected HTTP Range 206 resume request, got %d", rangeRequests.Load())
	}
	if doneTask.ResultPath != "/downloads/release-v1.bin" {
		t.Errorf("ResultPath = %q; want /downloads/release-v1.bin", doneTask.ResultPath)
	}

	saved, err := os.ReadFile(filepath.Join(mountRoot, "downloads", "release-v1.bin"))
	if err != nil {
		t.Fatalf("read saved file: %v", err)
	}
	if !bytes.Equal(saved, payload) {
		t.Fatalf("saved file content mismatch (got %d bytes, want %d bytes)", len(saved), len(payload))
	}

	// 3. Second download into same folder should auto-rename without clobbering.
	slowMode.Store(false)
	_, err = mgr.Enqueue(context.Background(), EnqueueRequest{
		UserID:    userID,
		MountID:   mountID,
		MountRoot: mountRoot,
		MountName: "TestMount",
		TargetDir: "/downloads",
		URL:       srv.URL + "/download/file",
		Engine:    "http",
	})
	if err != nil {
		t.Fatalf("Enqueue #2: %v", err)
	}
	doneTask2 := waitForStatus(t, sub, StatusDone, 10*time.Second)
	if doneTask2.ResultPath != "/downloads/release-v1 (1).bin" {
		t.Errorf("conflict ResultPath = %q; want /downloads/release-v1 (1).bin", doneTask2.ResultPath)
	}
}

func TestFFmpegHLSStreamDownload(t *testing.T) {
	ffmpegPath, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg not found in PATH; skipping HLS stream remux test")
	}
	ffprobePath, _ := exec.LookPath("ffprobe")

	// Generate a tiny 2-second HLS stream (.m3u8 + .ts) using FFmpeg synthetic source.
	hlsDir := t.TempDir()
	playlistPath := filepath.Join(hlsDir, "sample.m3u8")
	genCmd := exec.Command(
		ffmpegPath,
		"-y", "-hide_banner", "-loglevel", "error",
		"-f", "lavfi", "-i", "testsrc=duration=2:size=320x180:rate=24",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=2",
		"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
		"-c:a", "aac", "-b:a", "64k",
		"-hls_time", "1", "-hls_list_size", "0",
		"-hls_segment_filename", filepath.Join(hlsDir, "seg_%03d.ts"),
		playlistPath,
	)
	if out, gerr := genCmd.CombinedOutput(); gerr != nil {
		t.Fatalf("generate synthetic HLS failed: %v\n%s", gerr, string(out))
	}

	hlsSrv := httptest.NewServer(http.FileServer(http.Dir(hlsDir)))
	defer hlsSrv.Close()

	mountRoot := t.TempDir()
	stagingDir := t.TempDir()
	d, userID, mountID := setupTestDB(t, mountRoot)

	// YtdlpPath intentionally empty to force FFmpeg DASH/HLS fallback engine.
	mgr := NewManager(d.DB, ManagerConfig{
		Enabled:         true,
		StagingDir:      stagingDir,
		FFmpegPath:      ffmpegPath,
		FFprobePath:     ffprobePath,
		YtdlpPath:       "",
		MaxConcurrent:   2,
		MaxFileSizeMB:   100,
		AllowPrivateIPs: true,
		ResolveMount: func(ctx context.Context, mID string) (string, bool, error) {
			return mountRoot, false, nil
		},
	})
	defer mgr.Close()

	sub := mgr.Subscribe(userID)
	defer mgr.Unsubscribe(userID, sub)

	_, err = mgr.Enqueue(context.Background(), EnqueueRequest{
		UserID:    userID,
		MountID:   mountID,
		MountRoot: mountRoot,
		MountName: "TestMount",
		TargetDir: "/streams",
		URL:       hlsSrv.URL + "/sample.m3u8",
		Engine:    "auto",
		Filename:  "hls-test.mp4",
	})
	if err != nil {
		t.Fatalf("Enqueue HLS: %v", err)
	}

	done := waitForStatus(t, sub, StatusDone, 20*time.Second)
	if done.ResolvedEngine != "ffmpeg" {
		t.Errorf("ResolvedEngine = %q; want ffmpeg", done.ResolvedEngine)
	}
	if done.ResultPath != "/streams/hls-test.mp4" {
		t.Errorf("ResultPath = %q; want /streams/hls-test.mp4", done.ResultPath)
	}

	data, err := os.ReadFile(filepath.Join(mountRoot, "streams", "hls-test.mp4"))
	if err != nil {
		t.Fatalf("read remuxed mp4: %v", err)
	}
	if len(data) < 1024 || !bytes.Contains(data[:64], []byte("ftyp")) {
		t.Fatalf("expected valid MP4 output with ftyp box, got %d bytes", len(data))
	}
}

func TestYtdlpInstallerSHA256Verification(t *testing.T) {
	assetName, localName, err := ytdlpReleaseAsset(runtime.GOOS, runtime.GOARCH)
	if err != nil {
		t.Skipf("platform unsupported: %v", err)
	}

	fakeBin := []byte("filger-fake-ytdlp-binary-payload-v1")
	sum := sha256.Sum256(fakeBin)
	goodHash := hex.EncodeToString(sum[:])

	var serveCorrupt atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/SHA2-256SUMS":
			_, _ = fmt.Fprintf(w, "%s  %s\n", goodHash, assetName)
		case "/" + assetName:
			if serveCorrupt.Load() {
				_, _ = w.Write([]byte("tampered-binary-bytes"))
				return
			}
			_, _ = w.Write(fakeBin)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	mountRoot := t.TempDir()
	stagingDir := t.TempDir()
	binDir := t.TempDir()
	d, _, _ := setupTestDB(t, mountRoot)

	mgr := NewManager(d.DB, ManagerConfig{
		Enabled:         true,
		StagingDir:      stagingDir,
		ManagedBinDir:   binDir,
		AllowPrivateIPs: true,
	})
	defer mgr.Close()
	mgr.ytdlpReleaseBaseURL = srv.URL

	// 1. Corrupt payload must fail SHA-256 check and NOT leave a binary behind.
	serveCorrupt.Store(true)
	if _, err := mgr.InstallOrUpdateYtdlp(context.Background()); err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Fatalf("expected SHA-256 error on corrupt download, got: %v", err)
	}
	if _, err := os.Stat(filepath.Join(binDir, localName)); !os.IsNotExist(err) {
		t.Fatalf("expected no binary installed on checksum failure, stat err=%v", err)
	}

	// 2. Valid payload installs cleanly and hot-activates manager status.
	serveCorrupt.Store(false)
	st, err := mgr.InstallOrUpdateYtdlp(context.Background())
	if err != nil {
		t.Fatalf("InstallOrUpdateYtdlp valid failed: %v", err)
	}
	if !st.YtdlpReady || !st.YtdlpManaged {
		t.Fatalf("expected YtdlpReady=true & YtdlpManaged=true, got %+v", st)
	}
	got, err := os.ReadFile(filepath.Join(binDir, localName))
	if err != nil || !bytes.Equal(got, fakeBin) {
		t.Fatalf("installed binary mismatch: err=%v len=%d", err, len(got))
	}
}

func TestSubtitleAutoDetectionAndSidecarDownload(t *testing.T) {
	// 1. Verify HLS & DASH manifest subtitle parsers
	baseU, _ := url.Parse("https://cdn.example.com/anime/master.m3u8")
	hlsManifest := `#EXTM3U
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="Indonesian",LANGUAGE="id",URI="subs/ep01.id.ass"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subs/ep01.en.vtt"
`
	hlsSubs := parseHLSSubtitles(hlsManifest, baseU)
	if len(hlsSubs) != 2 || hlsSubs[0].URL != "https://cdn.example.com/anime/subs/ep01.id.ass" || hlsSubs[0].Formats[0] != "ass" {
		t.Fatalf("unexpected HLS parsed subtitles: %+v", hlsSubs)
	}

	mpdBase, _ := url.Parse("https://cdn.example.com/dash/stream.mpd")
	mpdXML := []byte(`<?xml version="1.0"?>
<MPD><Period><AdaptationSet contentType="text" mimeType="text/vtt" lang="id"><Label>Indonesian</Label><Representation><BaseURL>sub/ep01.id.ass</BaseURL></Representation></AdaptationSet></Period></MPD>`)
	dashSubs := parseDASHSubtitles(mpdXML, mpdBase)
	if len(dashSubs) != 1 || dashSubs[0].URL != "https://cdn.example.com/dash/sub/ep01.id.ass" || dashSubs[0].Lang != "id" {
		t.Fatalf("unexpected DASH parsed subtitles: %+v", dashSubs)
	}

	// 2. Verify Direct HTTP video probe auto-detects sibling .id.ass and Enqueue saves it matched to custom filename
	assPayload := "[Script Info]\nTitle: Auto Sub\n[Events]\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Halo!\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/videos/ep01.mp4":
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Length", "16")
			w.WriteHeader(http.StatusOK)
			if r.Method != http.MethodHead {
				_, _ = w.Write([]byte("0123456789abcdef"))
			}
		case "/videos/ep01.id.ass":
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.Header().Set("Content-Length", strconv.Itoa(len(assPayload)))
			w.WriteHeader(http.StatusOK)
			if r.Method != http.MethodHead {
				_, _ = w.Write([]byte(assPayload))
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	mountRoot := t.TempDir()
	stagingDir := t.TempDir()
	d, userID, mountID := setupTestDB(t, mountRoot)

	mgr := NewManager(d.DB, ManagerConfig{
		Enabled:         true,
		StagingDir:      stagingDir,
		AllowPrivateIPs: true,
		ResolveMount: func(ctx context.Context, mID string) (string, bool, error) {
			return mountRoot, false, nil
		},
	})
	defer mgr.Close()

	probe, err := mgr.ProbeURL(context.Background(), srv.URL+"/videos/ep01.mp4", nil)
	if err != nil {
		t.Fatalf("ProbeURL: %v", err)
	}
	if len(probe.Subtitles) != 1 || probe.Subtitles[0].Lang != "id" || probe.Subtitles[0].Formats[0] != "ass" {
		t.Fatalf("expected auto-detected sibling .id.ass, got: %+v", probe.Subtitles)
	}

	subCh := mgr.Subscribe(userID)
	defer mgr.Unsubscribe(userID, subCh)

	_, err = mgr.Enqueue(context.Background(), EnqueueRequest{
		UserID:    userID,
		MountID:   mountID,
		MountRoot: mountRoot,
		MountName: "TestMount",
		TargetDir: "/Anime",
		URL:       srv.URL + "/videos/ep01.mp4",
		Filename:  "Custom Title.mp4",
		SubtitleTargets: []SubtitleTarget{
			{Lang: probe.Subtitles[0].Lang, URL: probe.Subtitles[0].URL, Ext: probe.Subtitles[0].Formats[0]},
		},
	})
	if err != nil {
		t.Fatalf("Enqueue with sibling subtitle: %v", err)
	}

	done := waitForStatus(t, subCh, StatusDone, 10*time.Second)
	if done.ResultPath != "/Anime/Custom Title.mp4" {
		t.Fatalf("unexpected ResultPath: %q", done.ResultPath)
	}

	savedSub, err := os.ReadFile(filepath.Join(mountRoot, "Anime", "Custom Title.id.ass"))
	if err != nil {
		t.Fatalf("expected auto-matched sidecar Custom Title.id.ass beside video: %v", err)
	}
	if string(savedSub) != assPayload {
		t.Fatalf("sidecar subtitle content mismatch")
	}
}

func TestHeaderFormattingForYtdlpAndFFmpeg(t *testing.T) {
	hdrs := map[string]string{
		"Referer":    "https://embed.example.com/",
		"Origin":     "https://embed.example.com",
		"User-Agent": "Mozilla/5.0 TestAgent",
		"Cookie":     "sid=abc123",
	}

	ytArgs := appendYtdlpHeaderArgs(nil, hdrs)
	joined := strings.Join(ytArgs, "|")
	for _, want := range []string{
		"--referer|https://embed.example.com/",
		"--user-agent|Mozilla/5.0 TestAgent",
		"--add-header|Origin: https://embed.example.com",
		"--add-header|Cookie: sid=abc123",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("yt-dlp args missing %q in %q", want, joined)
		}
	}

	ffHdrs := formatFFmpegHeaders(hdrs)
	if strings.Contains(ffHdrs, "User-Agent:") {
		t.Fatalf("expected User-Agent to be passed via -user_agent, not -headers: %q", ffHdrs)
	}
	if !strings.Contains(ffHdrs, "Referer: https://embed.example.com/\r\n") || !strings.Contains(ffHdrs, "Origin: https://embed.example.com\r\n") {
		t.Fatalf("unexpected ffmpeg headers: %q", ffHdrs)
	}
}

func TestProbeQualityVariantsAndYtdlpBuilder(t *testing.T) {
	base, _ := url.Parse("https://cdn.example.com/vod/master.m3u8")
	hls := `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=4800000,RESOLUTION=1920x1080,FRAME-RATE=60.000,CODECS="avc1.64002a,mp4a.40.2"
1080p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,FRAME-RATE=30.000,CODECS="avc1.64001f,mp4a.40.2"
720p/index.m3u8
`
	hlsVars := parseHLSVariants(hls, base)
	if len(hlsVars) != 2 {
		t.Fatalf("expected 2 HLS variants, got %d", len(hlsVars))
	}
	if hlsVars[0].Height != 1080 || hlsVars[0].Width != 1920 || hlsVars[0].Codec != "H.264" || hlsVars[0].AudioCodec != "AAC" {
		t.Fatalf("unexpected top HLS variant: %+v", hlsVars[0])
	}
	if hlsVars[0].URL != "https://cdn.example.com/vod/1080p/index.m3u8" {
		t.Fatalf("unexpected resolved HLS variant URL: %q", hlsVars[0].URL)
	}

	mpd := []byte(`<?xml version="1.0"?>
<MPD><Period><AdaptationSet contentType="video">
  <Representation id="1" width="3840" height="2160" bandwidth="14200000" frameRate="60" codecs="vp09.00.51.08"/>
  <Representation id="2" width="1920" height="1080" bandwidth="4600000" frameRate="60000/1001" codecs="avc1.64002a"/>
</AdaptationSet></Period></MPD>`)
	dashVars := parseDASHVariants(mpd)
	if len(dashVars) != 2 || dashVars[0].Height != 2160 || dashVars[0].Codec != "VP9" || dashVars[1].Height != 1080 {
		t.Fatalf("unexpected DASH variants: %+v", dashVars)
	}

	presets, best := buildYtdlpQualityPresets([]ytdlpFormatEntry{
		{Width: 3840, Height: 2160, FPS: 60, TBR: 14000, VCodec: "vp09.00.51", ACodec: "none", Filesize: 600_000_000},
		{Width: 1920, Height: 1080, FPS: 60, TBR: 4500, VCodec: "avc1.64002a", ACodec: "none", Filesize: 250_000_000},
		{Width: 1280, Height: 720, FPS: 30, TBR: 2000, VCodec: "avc1.4d401f", ACodec: "mp4a.40.2", Filesize: 130_000_000},
		{VCodec: "none", ACodec: "mp4a.40.2", ABR: 192, Filesize: 18_000_000},
	}, 600, 0, 0, 0, 0, "", "")

	if best.Height != 2160 || best.Codec != "VP9" || best.SizeBytes != 618_000_000 {
		t.Fatalf("unexpected best yt-dlp meta: %+v", best)
	}
	if len(presets) < 5 || presets[0].ID != "best" || presets[1].ID != "2160p" || presets[2].ID != "1080p" {
		t.Fatalf("unexpected yt-dlp presets: %+v", presets)
	}
}
