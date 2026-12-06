package downloader

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	filgerfs "github.com/filger/filger/internal/fs"
)

var errSwitchToStream = errors.New("switch to stream engine")

func (m *Manager) executeTask(ctx context.Context, t *Task, mountRoot string, followSymlinks bool) error {
	// Re-verify SSRF safety before starting any engine.
	if _, err := ValidateURL(ctx, t.URL, m.cfg.AllowPrivateIPs); err != nil {
		return err
	}

	kind := ClassifyURL(t.URL)
	ytdlpPath, _, _ := m.getYtdlp()
	chosen := t.Engine
	if chosen == "" || chosen == "auto" {
		switch kind {
		case "media":
			chosen = "ytdlp"
		case "dash", "hls":
			if ytdlpPath != "" {
				chosen = "ytdlp"
			} else {
				chosen = "ffmpeg"
			}
		default:
			chosen = "http"
		}
	} else if chosen == "stream" {
		if ytdlpPath != "" {
			chosen = "ytdlp"
		} else {
			chosen = "ffmpeg"
		}
	}

	var runErr error
	switch chosen {
	case "http":
		t.ResolvedEngine = "http"
		m.persistProgress(*t)
		m.broadcast(*t)
		err := m.runHTTPDownload(ctx, t, mountRoot, followSymlinks)
		if errors.Is(err, errSwitchToStream) && t.Engine == "auto" {
			// Server dynamically returned DASH/HLS manifest or HTML media page.
			ytNow, _, _ := m.getYtdlp()
			if ytNow != "" {
				t.ResolvedEngine = "ytdlp"
				m.persistProgress(*t)
				m.broadcast(*t)
				runErr = m.runYtdlpDownload(ctx, ytNow, t, mountRoot, followSymlinks)
			} else {
				t.ResolvedEngine = "ffmpeg"
				m.persistProgress(*t)
				m.broadcast(*t)
				runErr = m.runFFmpegStreamDownload(ctx, t, mountRoot, followSymlinks)
			}
		} else {
			runErr = err
		}
	case "ytdlp":
		if ytdlpPath == "" {
			if (kind == "dash" || kind == "hls") && m.cfg.FFmpegPath != "" {
				t.ResolvedEngine = "ffmpeg"
				m.persistProgress(*t)
				m.broadcast(*t)
				runErr = m.runFFmpegStreamDownload(ctx, t, mountRoot, followSymlinks)
			} else {
				return fmt.Errorf("%w: yt-dlp is not installed on the server (install yt-dlp in Downloads page or via CLI)", ErrEngineMissing)
			}
		} else {
			t.ResolvedEngine = "ytdlp"
			m.persistProgress(*t)
			m.broadcast(*t)
			runErr = m.runYtdlpDownload(ctx, ytdlpPath, t, mountRoot, followSymlinks)
			// On HLS/DASH streams, if yt-dlp fails before downloading any data (e.g. generic extractor 403/parse failure),
			// automatically fall back to FFmpeg stream copy when available.
			if runErr != nil && ctx.Err() == nil && (t.Engine == "auto" || t.Engine == "stream") &&
				(kind == "hls" || kind == "dash") && t.DownloadedBytes == 0 && m.cfg.FFmpegPath != "" {
				t.ResolvedEngine = "ffmpeg"
				t.Progress = 0
				t.SpeedBps = 0
				t.EtaSec = 0
				m.persistProgress(*t)
				m.broadcast(*t)
				if ffErr := m.runFFmpegStreamDownload(ctx, t, mountRoot, followSymlinks); ffErr == nil {
					runErr = nil
				} else {
					// Preserve original yt-dlp error alongside ffmpeg hint for clarity.
					runErr = fmt.Errorf("%w (FFmpeg fallback also failed: %v)", runErr, ffErr)
				}
			}
		}
	case "ffmpeg":
		if m.cfg.FFmpegPath == "" {
			return fmt.Errorf("%w: FFmpeg is not installed on the server (required for DASH/HLS stream downloads)", ErrEngineMissing)
		}
		t.ResolvedEngine = "ffmpeg"
		m.persistProgress(*t)
		m.broadcast(*t)
		runErr = m.runFFmpegStreamDownload(ctx, t, mountRoot, followSymlinks)
	default:
		return errors.New("unknown download engine")
	}

	if runErr != nil {
		return runErr
	}

	// Best-effort download of any selected direct/manifest/external sidecar subtitles matched to final video stem.
	if !t.AudioOnly && (t.SubtitleURL != "" || len(t.SubtitleTargets) > 0) {
		m.downloadSidecarSubtitles(ctx, t, mountRoot, followSymlinks)
	}
	return nil
}

func (m *Manager) maxBytesLimit() int64 {
	if m.cfg.MaxFileSizeMB <= 0 {
		return 0
	}
	return m.cfg.MaxFileSizeMB * 1024 * 1024
}

func (m *Manager) runHTTPDownload(ctx context.Context, t *Task, mountRoot string, followSymlinks bool) error {
	partPath := m.stagingPartPath(t.ID)
	var existingBytes int64
	if st, err := os.Stat(partPath); err == nil && st.Size() > 0 {
		existingBytes = st.Size()
	}

	client := NewSafeHTTPClient(m.cfg.AllowPrivateIPs, 0) // no total timeout for multi-GB downloads; ctx controls cancel/pause
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, t.URL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; FilgerDownloader/1.0)")
	for k, v := range t.Headers {
		req.Header.Set(k, v)
	}
	if existingBytes > 0 {
		req.Header.Set("Range", fmt.Sprintf("bytes=%d-", existingBytes))
		if t.ETag != "" {
			req.Header.Set("If-Range", t.ETag)
		} else if t.LastModified != "" {
			req.Header.Set("If-Range", t.LastModified)
		}
	}

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("http download failed: %w", err)
	}
	defer resp.Body.Close()

	// If server rejected stale Range with 416, restart cleanly from byte 0.
	if resp.StatusCode == http.StatusRequestedRangeNotSatisfiable && existingBytes > 0 {
		_ = resp.Body.Close()
		_ = os.Remove(partPath)
		existingBytes = 0
		req2, err := http.NewRequestWithContext(ctx, http.MethodGet, t.URL, nil)
		if err != nil {
			return err
		}
		req2.Header.Set("User-Agent", "Mozilla/5.0 (compatible; FilgerDownloader/1.0)")
		for k, v := range t.Headers {
			req2.Header.Set(k, v)
		}
		resp, err = client.Do(req2)
		if err != nil {
			return fmt.Errorf("http retry failed: %w", err)
		}
		defer resp.Body.Close()
	}

	if resp.StatusCode >= 400 {
		return fmt.Errorf("remote server returned HTTP %d", resp.StatusCode)
	}

	ct := strings.ToLower(strings.TrimSpace(strings.Split(resp.Header.Get("Content-Type"), ";")[0]))
	if t.Engine == "auto" && (ct == "application/dash+xml" || ct == "application/vnd.apple.mpegurl" || ct == "application/x-mpegurl") {
		return errSwitchToStream
	}
	ytNow, _, _ := m.getYtdlp()
	if t.Engine == "auto" && ct == "text/html" && ytNow != "" {
		return errSwitchToStream
	}

	appending := resp.StatusCode == http.StatusPartialContent && existingBytes > 0
	if !appending {
		existingBytes = 0
	}

	totalBytes := resp.ContentLength
	if appending {
		if totalBytes > 0 {
			totalBytes = existingBytes + totalBytes
		}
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

	maxLimit := m.maxBytesLimit()
	if maxLimit > 0 && totalBytes > maxLimit {
		return fmt.Errorf("%w (%d MB limit)", ErrFileTooLarge, m.cfg.MaxFileSizeMB)
	}

	if t.Filename == "" {
		t.Filename = inferFilenameFromResponse(resp, resp.Request.URL)
	}
	t.TotalBytes = totalBytes
	t.DownloadedBytes = existingBytes
	t.Resumable = appending || strings.Contains(strings.ToLower(resp.Header.Get("Accept-Ranges")), "bytes")
	if et := resp.Header.Get("ETag"); et != "" {
		t.ETag = et
	}
	if lm := resp.Header.Get("Last-Modified"); lm != "" {
		t.LastModified = lm
	}
	if totalBytes > 0 {
		t.Progress = int((existingBytes * 100) / totalBytes)
	}
	t.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	m.persistProgress(*t)
	m.broadcast(*t)

	flags := os.O_CREATE | os.O_WRONLY
	if appending {
		flags |= os.O_APPEND
	} else {
		flags |= os.O_TRUNC
	}
	outFile, err := os.OpenFile(partPath, flags, 0o640)
	if err != nil {
		return fmt.Errorf("open staging file: %w", err)
	}

	buf := make([]byte, 64*1024)
	lastBroadcast := time.Now()
	lastPersist := time.Now()
	lastSampleTime := time.Now()
	lastSampleBytes := existingBytes
	var smoothedSpeed float64

	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if maxLimit > 0 && t.DownloadedBytes+int64(n) > maxLimit {
				_ = outFile.Close()
				return fmt.Errorf("%w (%d MB limit)", ErrFileTooLarge, m.cfg.MaxFileSizeMB)
			}
			if _, werr := outFile.Write(buf[:n]); werr != nil {
				_ = outFile.Close()
				return fmt.Errorf("write staging file: %w", werr)
			}
			t.DownloadedBytes += int64(n)

			now := time.Now()
			if now.Sub(lastBroadcast) >= 400*time.Millisecond {
				dt := now.Sub(lastSampleTime).Seconds()
				if dt > 0.05 {
					inst := float64(t.DownloadedBytes-lastSampleBytes) / dt
					if smoothedSpeed == 0 {
						smoothedSpeed = inst
					} else {
						smoothedSpeed = 0.35*inst + 0.65*smoothedSpeed
					}
					lastSampleTime = now
					lastSampleBytes = t.DownloadedBytes
				}
				t.SpeedBps = int64(smoothedSpeed)
				if t.TotalBytes > 0 {
					t.Progress = min(99, int((t.DownloadedBytes*100)/t.TotalBytes))
					if t.SpeedBps > 0 && t.TotalBytes > t.DownloadedBytes {
						t.EtaSec = (t.TotalBytes - t.DownloadedBytes) / t.SpeedBps
					}
				}
				t.UpdatedAt = now.UTC().Format(time.RFC3339)
				m.broadcast(*t)
				lastBroadcast = now

				if now.Sub(lastPersist) >= 2*time.Second {
					m.persistProgress(*t)
					lastPersist = now
				}
			}
		}

		if rerr != nil {
			if errors.Is(rerr, io.EOF) {
				break
			}
			_ = outFile.Close()
			return rerr
		}
	}

	if err := outFile.Close(); err != nil {
		return err
	}

	if t.TotalBytes == 0 {
		t.TotalBytes = t.DownloadedBytes
	}

	finalName, resultVirtual, err := placeFinishedFile(partPath, mountRoot, t.TargetDir, t.Filename, followSymlinks)
	if err != nil {
		return err
	}
	t.Filename = finalName
	t.ResultPath = resultVirtual
	return nil
}

func (m *Manager) runYtdlpDownload(ctx context.Context, ytdlpPath string, t *Task, mountRoot string, followSymlinks bool) error {
	stageDir := m.stagingTaskDir(t.ID)
	if err := os.MkdirAll(stageDir, 0o750); err != nil {
		return err
	}
	defer os.RemoveAll(stageDir)

	outTemplate := filepath.Join(stageDir, "%(title).140B.%(ext)s")
	if t.Filename != "" {
		stem := strings.TrimSuffix(t.Filename, path.Ext(t.Filename))
		if stem != "" {
			outTemplate = filepath.Join(stageDir, stem+".%(ext)s")
		}
	}

	args := []string{
		"--no-playlist",
		"--progress",
		"--newline",
		"--no-warnings",
		"--continue",
		"--fragment-retries", "10",
		"--concurrent-fragments", strconv.Itoa(m.cfg.ConcurrentFragments),
		"--progress-template", "download:FILGER_PROG|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s",
		"-o", outTemplate,
	}

	if m.cfg.FFmpegPath != "" {
		args = append(args, "--ffmpeg-location", filepath.Dir(m.cfg.FFmpegPath))
	}
	if m.cfg.MaxFileSizeMB > 0 {
		args = append(args, "--max-filesize", fmt.Sprintf("%dM", m.cfg.MaxFileSizeMB))
	}

	switch t.Quality {
	case "audio-mp3":
		args = append(args, "-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0")
	case "audio-m4a":
		args = append(args, "-f", "bestaudio[ext=m4a]/bestaudio/best", "-x", "--audio-format", "m4a")
	case "2160p", "4k":
		args = append(args, "-f", "bestvideo[height<=2160]+bestaudio/best[height<=2160]/best", "--merge-output-format", "mp4")
	case "1440p":
		args = append(args, "-f", "bestvideo[height<=1440]+bestaudio/best[height<=1440]/best", "--merge-output-format", "mp4")
	case "1080p":
		args = append(args, "-f", "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best", "--merge-output-format", "mp4")
	case "720p":
		args = append(args, "-f", "bestvideo[height<=720]+bestaudio/best[height<=720]/best", "--merge-output-format", "mp4")
	case "480p":
		args = append(args, "-f", "bestvideo[height<=480]+bestaudio/best[height<=480]/best", "--merge-output-format", "mp4")
	case "360p":
		args = append(args, "-f", "bestvideo[height<=360]+bestaudio/best[height<=360]/best", "--merge-output-format", "mp4")
	default:
		if t.AudioOnly {
			args = append(args, "-f", "bestaudio/best", "-x", "--audio-format", "mp3")
		} else {
			args = append(args, "-f", "bestvideo+bestaudio/best", "--merge-output-format", "mp4")
		}
	}

	// Ensure faststart moov atom on merged MP4 for instant Filger Direct Play!
	if !t.AudioOnly && t.Quality != "audio-mp3" && t.Quality != "audio-m4a" {
		args = append(args, "--postprocessor-args", "Merger:-movflags +faststart")
	}

	// Download selected sidecar subtitles alongside video (preferring .ass/.ssa/.srt/.vtt for Filger's styled player).
	if !t.AudioOnly && t.SubtitleLangs != "" {
		args = append(args,
			"--write-subs",
			"--sub-langs", t.SubtitleLangs,
			"--sub-format", "ass/ssa/srt/vtt/best",
		)
		if t.SubtitleAuto {
			args = append(args, "--write-auto-subs")
		}
	}

	args = appendYtdlpHeaderArgs(args, t.Headers)
	args = append(args, t.URL)

	cmd := exec.CommandContext(ctx, ytdlpPath, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start yt-dlp: %w", err)
	}

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 512*1024)
	var lastBroadcast time.Time
	lastPersist := time.Now()

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "FILGER_PROG|") {
			continue
		}
		parts := strings.Split(line, "|")
		if len(parts) < 6 {
			continue
		}
		dl := parseFloatInt64(parts[1])
		tot := parseFloatInt64(parts[2])
		if tot <= 0 {
			tot = parseFloatInt64(parts[3])
		}
		spd := parseFloatInt64(parts[4])
		eta := parseFloatInt64(parts[5])
		var fragIdx, fragCount int64
		if len(parts) >= 8 {
			fragIdx = parseFloatInt64(parts[6])
			fragCount = parseFloatInt64(parts[7])
		}

		if dl > 0 {
			t.DownloadedBytes = dl
		}
		if tot > 0 {
			t.TotalBytes = tot
			t.Progress = min(99, int((t.DownloadedBytes*100)/tot))
		} else if fragCount > 0 && fragIdx > 0 {
			t.Progress = min(99, int((fragIdx*100)/fragCount))
		}
		t.SpeedBps = spd
		t.EtaSec = eta

		now := time.Now()
		if lastBroadcast.IsZero() || now.Sub(lastBroadcast) >= 400*time.Millisecond {
			t.UpdatedAt = now.UTC().Format(time.RFC3339)
			m.broadcast(*t)
			lastBroadcast = now
			if now.Sub(lastPersist) >= 2*time.Second {
				m.persistProgress(*t)
				lastPersist = now
			}
		}
	}

	if err := cmd.Wait(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		errMsg := strings.TrimSpace(stderrBuf.String())
		if len(errMsg) > 260 {
			errMsg = errMsg[len(errMsg)-260:]
		}
		if errMsg == "" {
			errMsg = err.Error()
		}
		return fmt.Errorf("yt-dlp failed: %s", errMsg)
	}

	// Pick largest non-part media output file produced inside staging dir, plus collect any sidecar subtitles.
	entries, err := os.ReadDir(stageDir)
	if err != nil {
		return err
	}
	var bestFile string
	var bestSize int64 = -1
	var subFiles []string
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.HasSuffix(name, ".part") || strings.HasSuffix(name, ".ytdl") {
			continue
		}
		extLower := strings.ToLower(filepath.Ext(name))
		if extLower == ".ass" || extLower == ".ssa" || extLower == ".srt" || extLower == ".vtt" {
			subFiles = append(subFiles, filepath.Join(stageDir, name))
			continue
		}
		if st, serr := e.Info(); serr == nil && st.Size() > bestSize {
			bestSize = st.Size()
			bestFile = filepath.Join(stageDir, name)
		}
	}
	if bestFile == "" {
		return errors.New("yt-dlp finished without producing an output file")
	}

	desiredName := filepath.Base(bestFile)
	if t.Filename != "" {
		actualExt := filepath.Ext(bestFile)
		if filepath.Ext(t.Filename) == "" && actualExt != "" {
			desiredName = t.Filename + actualExt
		} else {
			desiredName = t.Filename
		}
	}

	t.DownloadedBytes = bestSize
	t.TotalBytes = bestSize

	finalName, resultVirtual, err := placeFinishedFile(bestFile, mountRoot, t.TargetDir, desiredName, followSymlinks)
	if err != nil {
		return err
	}
	t.Filename = finalName
	t.ResultPath = resultVirtual

	// Move any yt-dlp downloaded subtitle files next to the final video, renamed to match finalName's exact stem!
	videoBaseStem := strings.TrimSuffix(filepath.Base(bestFile), filepath.Ext(bestFile))
	finalStem := strings.TrimSuffix(finalName, path.Ext(finalName))
	for _, sf := range subFiles {
		subBase := filepath.Base(sf)
		subExt := strings.ToLower(filepath.Ext(subBase))
		subStem := strings.TrimSuffix(subBase, filepath.Ext(subBase))
		langSuffix := ""
		if strings.HasPrefix(strings.ToLower(subStem), strings.ToLower(videoBaseStem)+".") {
			langSuffix = subStem[len(videoBaseStem)+1:]
		} else if dot := strings.LastIndexByte(subStem, '.'); dot > 0 && len(subStem)-dot <= 16 {
			langSuffix = subStem[dot+1:]
		}
		targetSubName := finalStem + subExt
		if cleanLang := sanitizeSubLangCode(langSuffix); cleanLang != "" {
			targetSubName = finalStem + "." + cleanLang + subExt
		}
		_, _, _ = placeFinishedFile(sf, mountRoot, t.TargetDir, targetSubName, followSymlinks)
	}
	return nil
}

func (m *Manager) runFFmpegStreamDownload(ctx context.Context, t *Task, mountRoot string, followSymlinks bool) error {
	stageDir := m.stagingTaskDir(t.ID)
	if err := os.MkdirAll(stageDir, 0o750); err != nil {
		return err
	}
	defer os.RemoveAll(stageDir)

	outPath := filepath.Join(stageDir, "stream.mp4")

	// Try to inspect stream duration first for accurate % progress.
	var totalDurationUs int64
	if m.cfg.FFprobePath != "" {
		pctx, cancel := context.WithTimeout(ctx, 12*time.Second)
		pArgs := []string{
			"-v", "quiet",
			"-protocol_whitelist", "https,http,tcp,tls,crypto",
			"-show_entries", "format=duration",
			"-of", "default=noprint_wrappers=1:nokey=1",
		}
		if ua := strings.TrimSpace(t.Headers["User-Agent"]); ua != "" {
			pArgs = append(pArgs, "-user_agent", ua)
		}
		if hdrStr := formatFFmpegHeaders(t.Headers); hdrStr != "" {
			pArgs = append(pArgs, "-headers", hdrStr)
		}
		pArgs = append(pArgs, t.URL)
		if out, err := exec.CommandContext(pctx, m.cfg.FFprobePath, pArgs...).Output(); err == nil {
			if sec, perr := strconv.ParseFloat(strings.TrimSpace(string(out)), 64); perr == nil && sec > 0 {
				totalDurationUs = int64(sec * 1_000_000)
			}
		}
		cancel()
	}

	args := []string{
		"-nostdin",
		"-hide_banner",
		"-loglevel", "error",
		"-y",
		// Strict protocol whitelist blocks local file LFI inside malicious .m3u8/.mpd manifests.
		"-protocol_whitelist", "https,http,tcp,tls,crypto",
	}
	if ua := strings.TrimSpace(t.Headers["User-Agent"]); ua != "" {
		args = append(args, "-user_agent", ua)
	}
	if hdrStr := formatFFmpegHeaders(t.Headers); hdrStr != "" {
		args = append(args, "-headers", hdrStr)
	}
	args = append(args,
		"-i", t.URL,
		"-c", "copy",
		"-movflags", "+faststart",
		"-progress", "pipe:1",
		outPath,
	)

	cmd := exec.CommandContext(ctx, m.cfg.FFmpegPath, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	var stderrBuf bytes.Buffer
	cmd.Stderr = &stderrBuf

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start ffmpeg stream download: %w", err)
	}

	scanner := bufio.NewScanner(stdout)
	lastBroadcast := time.Now()
	lastPersist := time.Now()
	lastSampleTime := time.Now()
	var lastSampleBytes int64
	maxLimit := m.maxBytesLimit()

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch k {
		case "total_size":
			if sz, serr := strconv.ParseInt(strings.TrimSpace(v), 10, 64); serr == nil && sz > 0 {
				t.DownloadedBytes = sz
				if maxLimit > 0 && sz > maxLimit {
					_ = cmd.Process.Kill()
					return fmt.Errorf("%w (%d MB limit)", ErrFileTooLarge, m.cfg.MaxFileSizeMB)
				}
			}
		case "out_time_us":
			if us, uerr := strconv.ParseInt(strings.TrimSpace(v), 10, 64); uerr == nil && us > 0 && totalDurationUs > 0 {
				pct := int((us * 100) / totalDurationUs)
				if pct > 99 {
					pct = 99
				}
				t.Progress = pct
			}
		case "progress":
			now := time.Now()
			if now.Sub(lastBroadcast) >= 400*time.Millisecond {
				dt := now.Sub(lastSampleTime).Seconds()
				if dt > 0.1 && t.DownloadedBytes >= lastSampleBytes {
					t.SpeedBps = int64(float64(t.DownloadedBytes-lastSampleBytes) / dt)
					lastSampleTime = now
					lastSampleBytes = t.DownloadedBytes
				}
				t.UpdatedAt = now.UTC().Format(time.RFC3339)
				m.broadcast(*t)
				lastBroadcast = now
				if now.Sub(lastPersist) >= 2*time.Second {
					m.persistProgress(*t)
					lastPersist = now
				}
			}
		}
	}

	if err := cmd.Wait(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		errMsg := strings.TrimSpace(stderrBuf.String())
		if len(errMsg) > 260 {
			errMsg = errMsg[len(errMsg)-260:]
		}
		if errMsg == "" {
			errMsg = err.Error()
		}
		return fmt.Errorf("ffmpeg stream download failed: %s", errMsg)
	}

	st, err := os.Stat(outPath)
	if err != nil || st.Size() == 0 {
		return errors.New("ffmpeg stream download produced empty output")
	}

	desiredName := t.Filename
	if desiredName == "" {
		desiredName = fmt.Sprintf("stream-%s.mp4", t.ID[:8])
	} else if !strings.HasSuffix(strings.ToLower(desiredName), ".mp4") && !strings.HasSuffix(strings.ToLower(desiredName), ".mkv") {
		desiredName += ".mp4"
	}

	t.DownloadedBytes = st.Size()
	t.TotalBytes = st.Size()

	finalName, resultVirtual, err := placeFinishedFile(outPath, mountRoot, t.TargetDir, desiredName, followSymlinks)
	if err != nil {
		return err
	}
	t.Filename = finalName
	t.ResultPath = resultVirtual
	return nil
}

func placeFinishedFile(stagingPath, mountRoot, targetDir, desiredName string, followSymlinks bool) (string, string, error) {
	desiredName = sanitizeFilename(desiredName)
	if desiredName == "" {
		desiredName = "download.bin"
	}
	if err := filgerfs.ValidateSegment(desiredName); err != nil {
		desiredName = "download" + path.Ext(desiredName)
	}

	absDir, cleanDir, err := filgerfs.ResolveSafePath(mountRoot, targetDir, followSymlinks)
	if err != nil {
		return "", "", err
	}
	if err := os.MkdirAll(absDir, 0o755); err != nil {
		return "", "", err
	}

	finalName := desiredName
	ext := path.Ext(desiredName)
	stem := strings.TrimSuffix(desiredName, ext)

	var absTarget string
	var cleanTarget string
	for i := 0; i < 1000; i++ {
		cand := finalName
		if i > 0 {
			cand = fmt.Sprintf("%s (%d)%s", stem, i, ext)
		}
		candVirtual := path.Join(cleanDir, cand)
		absCand, cleanCand, serr := filgerfs.ResolveSafePath(mountRoot, candVirtual, followSymlinks)
		if serr != nil {
			return "", "", serr
		}
		if _, statErr := os.Stat(absCand); os.IsNotExist(statErr) {
			finalName = cand
			absTarget = absCand
			cleanTarget = cleanCand
			break
		}
	}
	if absTarget == "" {
		return "", "", errors.New("could not find unique destination filename")
	}

	if err := os.Rename(stagingPath, absTarget); err != nil {
		// Cross-device move fallback (e.g. data_dir on /var and mount on /mnt/storage).
		if cerr := copyFileAtomic(stagingPath, absTarget); cerr != nil {
			return "", "", cerr
		}
		_ = os.Remove(stagingPath)
	}
	return finalName, cleanTarget, nil
}

func copyFileAtomic(srcPath, dstPath string) error {
	src, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer src.Close()

	tmpDst := dstPath + ".filger-tmp"
	dst, err := os.OpenFile(tmpDst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		_ = dst.Close()
		_ = os.Remove(tmpDst)
		return err
	}
	if err := dst.Close(); err != nil {
		_ = os.Remove(tmpDst)
		return err
	}
	return os.Rename(tmpDst, dstPath)
}

func parseFloatInt64(raw string) int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "NA" || raw == "None" || raw == "N/A" {
		return 0
	}
	f, err := strconv.ParseFloat(raw, 64)
	if err != nil || f < 0 {
		return 0
	}
	return int64(f)
}

// downloadSidecarSubtitles fetches any explicit external SubtitleURL or detected direct/manifest
// SubtitleTargets via SSRF-safe HTTP and places them beside the saved video with matching basenames.
func (m *Manager) downloadSidecarSubtitles(ctx context.Context, t *Task, mountRoot string, followSymlinks bool) {
	finalStem := strings.TrimSuffix(t.Filename, path.Ext(t.Filename))
	if finalStem == "" {
		return
	}

	// Build unified target list (avoiding duplicating targets yt-dlp already fetched natively).
	targets := make([]SubtitleTarget, 0, len(t.SubtitleTargets)+1)
	if t.ResolvedEngine != "ytdlp" || t.SubtitleLangs == "" {
		targets = append(targets, t.SubtitleTargets...)
	}
	if t.SubtitleURL != "" {
		targets = append(targets, SubtitleTarget{
			Lang: "",
			URL:  t.SubtitleURL,
			Ext:  inferSubExtFromURL(t.SubtitleURL, "ass"),
		})
	}
	if len(targets) == 0 {
		return
	}

	sctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	client := NewSafeHTTPClient(m.cfg.AllowPrivateIPs, 30*time.Second)

	absDir, _, err := filgerfs.ResolveSafePath(mountRoot, t.TargetDir, followSymlinks)
	if err != nil {
		return
	}

	for idx, st := range targets {
		if sctx.Err() != nil {
			return
		}
		req, err := http.NewRequestWithContext(sctx, http.MethodGet, st.URL, nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; FilgerDownloader/1.0)")
		for k, v := range t.Headers {
			req.Header.Set(k, v)
		}
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		if resp.StatusCode != http.StatusOK {
			_ = resp.Body.Close()
			continue
		}
		data, rerr := io.ReadAll(io.LimitReader(resp.Body, 15*1024*1024))
		_ = resp.Body.Close()
		if rerr != nil || len(data) == 0 {
			continue
		}

		// Determine subtitle extension from target hint, Content-Disposition, or content signature.
		ext := strings.TrimPrefix(strings.ToLower(st.Ext), ".")
		if ext != "ass" && ext != "ssa" && ext != "srt" && ext != "vtt" {
			fn := inferFilenameFromResponse(resp, resp.Request.URL)
			ext = strings.TrimPrefix(strings.ToLower(path.Ext(fn)), ".")
		}
		if ext != "ass" && ext != "ssa" && ext != "srt" && ext != "vtt" {
			head := string(data[:min(256, len(data))])
			switch {
			case strings.Contains(head, "[Script Info]") || strings.Contains(head, "[V4+ Styles]"):
				ext = "ass"
			case strings.Contains(head, "WEBVTT"):
				ext = "vtt"
			default:
				ext = "srt"
			}
		}

		subName := finalStem + "." + ext
		if cleanLang := sanitizeSubLangCode(st.Lang); cleanLang != "" && !strings.EqualFold(cleanLang, "und") {
			subName = finalStem + "." + cleanLang + "." + ext
		}
		// Skip if yt-dlp already wrote an identical sidecar file.
		if _, statErr := os.Stat(filepath.Join(absDir, subName)); statErr == nil && st.URL != t.SubtitleURL {
			continue
		}

		tmpSub := filepath.Join(m.cfg.StagingDir, fmt.Sprintf("%s-sub-%d.%s", t.ID, idx, ext))
		if werr := os.WriteFile(tmpSub, data, 0o640); werr != nil {
			continue
		}
		if _, _, perr := placeFinishedFile(tmpSub, mountRoot, t.TargetDir, subName, followSymlinks); perr != nil {
			_ = os.Remove(tmpSub)
		}
	}
}
