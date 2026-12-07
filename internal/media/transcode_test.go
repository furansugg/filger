package media

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestQualityLadderNoUpscaling(t *testing.T) {
	// 1080p MP4 -> Original (Direct Play) + 720p, 480p, 360p
	q1080 := ComputeQualityLadder(1080, 4800, true, false, true)
	if len(q1080) != 4 {
		t.Fatalf("expected 4 qualities for 1080p, got %d: %+v", len(q1080), q1080)
	}
	if q1080[0].ID != "original" || q1080[0].Mode != "direct" || q1080[1].ID != "720p" || q1080[2].ID != "480p" || q1080[3].ID != "360p" {
		t.Fatalf("unexpected 1080p ladder: %+v", q1080)
	}

	// 1080p MKV (H.264) -> Original (Direct Play) default + Original (Smart Remux) + 720p, 480p, 360p
	qMKV := ComputeQualityLadder(1080, 4800, false, true, true)
	if len(qMKV) != 5 {
		t.Fatalf("expected 5 qualities for 1080p H.264 MKV, got %d: %+v", len(qMKV), qMKV)
	}
	if qMKV[0].ID != "original" || qMKV[0].Mode != "direct" {
		t.Fatalf("expected Direct Play default for MKV, got %+v", qMKV[0])
	}
	if qMKV[1].ID != "remux" || qMKV[1].Mode != "remux" {
		t.Fatalf("expected Smart Remux second option for H.264 MKV, got %+v", qMKV[1])
	}

	// 1080p HEVC MKV -> Original (Direct Play) default + Original (HLS Transcode) + 720p, 480p, 360p
	qHEVC := ComputeQualityLadder(1080, 5200, false, false, true)
	if len(qHEVC) != 5 || qHEVC[0].Mode != "direct" || qHEVC[1].ID != "transcode" || qHEVC[1].Mode != "transcode" {
		t.Fatalf("expected Direct Play default + HLS Transcode fallback for HEVC, got %+v", qHEVC)
	}

	// 360p AVI -> Original (Direct Play) + Original (HLS Transcode) fallback even when <= 360p
	q360AVI := ComputeQualityLadder(360, 800, false, false, true)
	if len(q360AVI) != 2 || q360AVI[0].Mode != "direct" || q360AVI[1].ID != "transcode" {
		t.Fatalf("expected Direct Play + HLS Transcode for 360p AVI, got %+v", q360AVI)
	}

	// 480p -> Original + 360p only
	q480 := ComputeQualityLadder(480, 1200, true, false, true)
	if len(q480) != 2 || q480[1].ID != "360p" {
		t.Fatalf("expected 2 qualities for 480p, got %+v", q480)
	}

	// Graceful fallback without FFmpeg
	qNoFF := ComputeQualityLadder(1080, 4800, true, false, false)
	if len(qNoFF) != 1 || qNoFF[0].ID != "original" {
		t.Fatalf("expected single Original fallback without ffmpeg, got %+v", qNoFF)
	}
}

func TestSRTToWebVTT(t *testing.T) {
	srt := "\xef\xbb\xbf1\r\n00:00:01,250 --> 00:00:03,500\r\nHalo Filger!\r\n"
	vtt := ConvertSRTToWebVTT(srt)
	if !strings.HasPrefix(vtt, "WEBVTT\n\n") {
		t.Fatalf("missing WEBVTT header: %q", vtt)
	}
	if !strings.Contains(vtt, "00:00:01.250 --> 00:00:03.500") {
		t.Fatalf("timestamp comma not converted: %q", vtt)
	}
}

func TestFFmpegMultiResHLSAndTrickplay(t *testing.T) {
	ffmpegPath, err1 := exec.LookPath("ffmpeg")
	ffprobePath, err2 := exec.LookPath("ffprobe")
	if err1 != nil || err2 != nil {
		t.Skip("ffmpeg/ffprobe not in PATH; skipping live transcode test")
	}

	tmp := t.TempDir()
	videoPath := filepath.Join(tmp, "sample_1080p.mp4")
	// Generate a real 6-second 1080p synthetic H.264/AAC MP4 video
	genCmd := exec.Command(ffmpegPath,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=24:duration=6",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=6",
		"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
		"-c:a", "aac", "-shortest", videoPath,
	)
	if out, err := genCmd.CombinedOutput(); err != nil {
		t.Fatalf("generate synthetic 1080p video failed: %v (%s)", err, string(out))
	}
	_ = os.WriteFile(filepath.Join(tmp, "sample_1080p.id.srt"), []byte("1\n00:00:00,500 --> 00:00:04,000\nTes subtitle Indonesia\n"), 0o644)

	eng := NewEngine(EngineConfig{
		Enabled:                 true,
		FFmpegPath:              ffmpegPath,
		FFprobePath:             ffprobePath,
		HWAccel:                 "none",
		ProbeCacheDir:           filepath.Join(tmp, "probe"),
		HLSCacheDir:             filepath.Join(tmp, "hls"),
		MaxConcurrentTranscodes: 2,
		CacheMaxMB:              256,
		IdleTimeoutSec:          15,
		SidecarSubtitles:        true,
		TrickplayEnabled:        true,
	})
	defer eng.Close()

	ctx := context.Background()
	info, err := eng.InspectVideo(ctx, videoPath, "/sample_1080p.mp4")
	if err != nil {
		t.Fatalf("InspectVideo failed: %v", err)
	}
	if info.Width != 1920 || info.Height != 1080 {
		t.Fatalf("expected 1920x1080, got %dx%d", info.Width, info.Height)
	}
	if len(info.Qualities) != 4 {
		t.Fatalf("expected 4 qualities (Original/720p/480p/360p), got %+v", info.Qualities)
	}
	if len(info.Subtitles) != 1 || info.Subtitles[0].Lang != "id" {
		t.Fatalf("expected Indonesian sidecar subtitle, got %+v", info.Subtitles)
	}

	pl := GenerateVODPlaylist(info.Duration, "mount=demo&path=/sample_1080p.mp4")
	if !strings.Contains(pl, "#EXT-X-ENDLIST") || !strings.Contains(pl, "seg_00000.ts") {
		t.Fatalf("invalid playlist: %s", pl)
	}

	seg0, err := eng.GetSegment(ctx, videoPath, info, "480p", 0)
	if err != nil {
		t.Fatalf("GetSegment 480p seg 0 failed: %v", err)
	}
	if st, err := os.Stat(seg0); err != nil || st.Size() == 0 {
		t.Fatalf("expected non-empty segment file, got err=%v", err)
	}

	// Trickplay sprite sheet generation
	tpSvc := NewTrickplayService(filepath.Join(tmp, "tp"), ffmpegPath, true)
	meta := tpSvc.GetOrTrigger(videoPath, info.Key, info.Duration, "/sprite.jpg")
	if !meta.Available {
		t.Fatalf("expected trickplay available")
	}
	deadline := time.Now().Add(20 * time.Second)
	for !meta.Ready && time.Now().Before(deadline) {
		time.Sleep(250 * time.Millisecond)
		meta = tpSvc.GetOrTrigger(videoPath, info.Key, info.Duration, "/sprite.jpg")
	}
	if !meta.Ready {
		t.Fatalf("trickplay sprite did not finish in time")
	}
	if st, err := os.Stat(tpSvc.SpriteFilePath(info.Key)); err != nil || st.Size() == 0 {
		t.Fatalf("trickplay sprite missing on disk")
	}

	// Verify StopWorker immediately frees semaphore slot even when MaxConcurrentTranscodes=1.
	eng1 := NewEngine(EngineConfig{
		Enabled:                 true,
		FFmpegPath:              ffmpegPath,
		FFprobePath:             ffprobePath,
		HWAccel:                 "none",
		ProbeCacheDir:           filepath.Join(tmp, "probe1"),
		HLSCacheDir:             filepath.Join(tmp, "hls1"),
		MaxConcurrentTranscodes: 1,
		CacheMaxMB:              256,
		IdleTimeoutSec:          15,
	})
	defer eng1.Close()

	eng1.Prewarm(videoPath, info, "720p", 0)
	if _, err := eng1.GetSegment(ctx, videoPath, info, "720p", 0); err != nil {
		t.Fatalf("GetSegment 720p failed: %v", err)
	}
	eng1.StopWorker(info.Key, "720p")
	if _, err := eng1.GetSegment(ctx, videoPath, info, "360p", 0); err != nil {
		t.Fatalf("GetSegment 360p after StopWorker failed: %v", err)
	}
}
