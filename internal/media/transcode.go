package media

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const HLSSegmentDurationSec = 2

type QualityOption struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Mode        string `json:"mode"` // "direct" | "remux" | "transcode"
	Height      int    `json:"height"`
	BitrateKbps int    `json:"bitrateKbps"`
	PlaylistURL string `json:"playlistUrl,omitempty"`
}

type VideoInfo struct {
	Key                string          `json:"key"`
	Width              int             `json:"width"`
	Height             int             `json:"height"`
	Duration           float64         `json:"duration"`
	VideoCodec         string          `json:"videoCodec"`
	AudioCodec         string          `json:"audioCodec"`
	Container          string          `json:"container"`
	BitrateKbps        int             `json:"bitrateKbps"`
	DirectPlayable     bool            `json:"directPlayable"`
	Remuxable          bool            `json:"remuxable"`
	TranscodeAvailable bool            `json:"transcodeAvailable"`
	ActiveEncoder      string          `json:"activeEncoder"`
	SegmentDurationSec int             `json:"segmentDurationSec"`
	Qualities          []QualityOption `json:"qualities"`
	Subtitles          []SubtitleTrack `json:"subtitles"`
	SubtitleFonts      []SubtitleFont  `json:"subtitleFonts"`
	TrickplayAvailable bool            `json:"trickplayAvailable"`
}

type qualityTier struct {
	id          string
	label       string
	height      int
	bitrateKbps int
	audioBit    string
}

var standardLadder = []qualityTier{
	{id: "1080p", label: "1080p (Full HD)", height: 1080, bitrateKbps: 4500, audioBit: "192k"},
	{id: "720p", label: "720p (HD)", height: 720, bitrateKbps: 2500, audioBit: "128k"},
	{id: "480p", label: "480p (SD)", height: 480, bitrateKbps: 1200, audioBit: "128k"},
	{id: "360p", label: "360p (Data Saver)", height: 360, bitrateKbps: 600, audioBit: "96k"},
}

type activeWorker struct {
	key        string
	quality    string
	startSeg   int
	cancel     context.CancelFunc
	done       chan struct{}
	lastAccess time.Time
	dir        string
}

type Engine struct {
	ffmpegPath     string
	ffprobePath    string
	ffmpegVersion  string
	enabled        bool
	activeEncoder  string
	probeCacheDir  string
	hlsCacheDir    string
	maxCacheBytes  int64
	idleTimeout    time.Duration
	maxConcurrent  int
	sem            chan struct{}
	sidecarSubs    bool
	trickplayOn    bool

	mu          sync.Mutex
	probeMem    map[string]*probeResult
	workers     map[string]*activeWorker
	keyLocks    map[string]*sync.Mutex
	stopReaper  chan struct{}
}

type probeResult struct {
	Width       int     `json:"width"`
	Height      int     `json:"height"`
	Duration    float64 `json:"duration"`
	VideoCodec  string  `json:"videoCodec"`
	AudioCodec  string  `json:"audioCodec"`
	Container   string  `json:"container"`
	BitrateKbps int     `json:"bitrateKbps"`
}

type EngineConfig struct {
	Enabled                 bool
	FFmpegPath              string
	FFprobePath             string
	HWAccel                 string
	ProbeCacheDir           string
	HLSCacheDir             string
	MaxConcurrentTranscodes int
	CacheMaxMB              int64
	IdleTimeoutSec          int
	SidecarSubtitles        bool
	TrickplayEnabled        bool
}

func NewEngine(cfg EngineConfig) *Engine {
	_ = os.MkdirAll(cfg.ProbeCacheDir, 0o750)
	_ = os.MkdirAll(cfg.HLSCacheDir, 0o750)
	if cfg.MaxConcurrentTranscodes <= 0 {
		cfg.MaxConcurrentTranscodes = 2
	}
	if cfg.CacheMaxMB <= 0 {
		cfg.CacheMaxMB = 1024
	}
	if cfg.IdleTimeoutSec <= 0 {
		cfg.IdleTimeoutSec = 60
	}

	e := &Engine{
		ffmpegPath:    cfg.FFmpegPath,
		ffprobePath:   cfg.FFprobePath,
		enabled:       cfg.Enabled && cfg.FFmpegPath != "" && cfg.FFprobePath != "",
		probeCacheDir: cfg.ProbeCacheDir,
		hlsCacheDir:   cfg.HLSCacheDir,
		maxCacheBytes: cfg.CacheMaxMB * 1024 * 1024,
		idleTimeout:   time.Duration(cfg.IdleTimeoutSec) * time.Second,
		maxConcurrent: cfg.MaxConcurrentTranscodes,
		sem:           make(chan struct{}, cfg.MaxConcurrentTranscodes),
		sidecarSubs:   cfg.SidecarSubtitles,
		trickplayOn:   cfg.TrickplayEnabled && cfg.FFmpegPath != "",
		probeMem:      make(map[string]*probeResult),
		workers:       make(map[string]*activeWorker),
		keyLocks:      make(map[string]*sync.Mutex),
		stopReaper:    make(chan struct{}),
	}

	if e.enabled {
		e.ffmpegVersion = detectFFmpegVersion(e.ffmpegPath)
		e.activeEncoder = detectEncoder(e.ffmpegPath, cfg.HWAccel)
		go e.reaperLoop()
	} else {
		e.activeEncoder = "disabled"
	}

	return e
}

func (e *Engine) Close() {
	select {
	case <-e.stopReaper:
	default:
		close(e.stopReaper)
	}
	e.mu.Lock()
	for _, w := range e.workers {
		w.cancel()
	}
	e.workers = make(map[string]*activeWorker)
	e.mu.Unlock()
}

func (e *Engine) Status() (available bool, version string, encoder string) {
	return e.enabled, e.ffmpegVersion, e.activeEncoder
}

func (e *Engine) keyLock(k string) *sync.Mutex {
	e.mu.Lock()
	defer e.mu.Unlock()
	lk, ok := e.keyLocks[k]
	if !ok {
		lk = &sync.Mutex{}
		e.keyLocks[k] = lk
	}
	return lk
}

// ComputeQualityLadder always returns Original (Direct Play) first so every video defaults
// to zero-CPU HTTP Range streaming, followed by Smart Remux / Original HLS (when the format
// may need container/audio compatibility) and strictly lower resolution tiers (never upscaling).
func ComputeQualityLadder(srcHeight, srcBitrateKbps int, directPlayable, remuxable, transcodeAvailable bool) []QualityOption {
	origLabel := "Original (Direct Play)"
	if srcHeight > 0 {
		origLabel = fmt.Sprintf("Original (%dp • Direct Play)", srcHeight)
	}

	opts := []QualityOption{
		{
			ID:          "original",
			Label:       origLabel,
			Mode:        "direct",
			Height:      srcHeight,
			BitrateKbps: srcBitrateKbps,
		},
	}

	if !transcodeAvailable {
		return opts
	}

	if !directPlayable {
		fallbackID := "transcode"
		fallbackMode := "transcode"
		fallbackSuffix := "HLS Transcode"
		if remuxable {
			fallbackID = "remux"
			fallbackMode = "remux"
			fallbackSuffix = "Smart Remux"
		}
		fallbackLabel := fmt.Sprintf("Original (%s)", fallbackSuffix)
		if srcHeight > 0 {
			fallbackLabel = fmt.Sprintf("Original (%dp • %s)", srcHeight, fallbackSuffix)
		}
		opts = append(opts, QualityOption{
			ID:          fallbackID,
			Label:       fallbackLabel,
			Mode:        fallbackMode,
			Height:      srcHeight,
			BitrateKbps: srcBitrateKbps,
		})
	}

	if srcHeight <= 360 {
		return opts
	}

	for _, tier := range standardLadder {
		if tier.height < srcHeight {
			opts = append(opts, QualityOption{
				ID:          tier.id,
				Label:       tier.label,
				Mode:        "transcode",
				Height:      tier.height,
				BitrateKbps: tier.bitrateKbps,
			})
		}
	}
	return opts
}

func (e *Engine) InspectVideo(ctx context.Context, absPath, virtualPath string) (*VideoInfo, error) {
	st, err := os.Stat(absPath)
	if err != nil {
		return nil, err
	}
	key := FileCacheKey(absPath, st)
	ext := strings.ToLower(filepath.Ext(absPath))

	var subs []SubtitleTrack
	if e.sidecarSubs {
		subs = DiscoverSidecarSubtitles(absPath, virtualPath)
	}
	if subs == nil {
		subs = []SubtitleTrack{}
	}

	if !e.enabled {
		direct := ext == ".mp4" || ext == ".webm" || ext == ".m4v"
		return &VideoInfo{
			Key:                key,
			Container:          strings.TrimPrefix(ext, "."),
			DirectPlayable:     direct,
			Remuxable:          false,
			TranscodeAvailable: false,
			ActiveEncoder:      "unavailable",
			SegmentDurationSec: HLSSegmentDurationSec,
			Qualities:          ComputeQualityLadder(0, 0, direct, false, false),
			Subtitles:          subs,
			SubtitleFonts:      []SubtitleFont{},
			TrickplayAvailable: false,
		}, nil
	}

	pr, err := e.probeVideo(ctx, absPath, key)
	if err != nil {
		// Graceful fallback if ffprobe fails on an unusual container.
		direct := ext == ".mp4" || ext == ".webm" || ext == ".m4v"
		return &VideoInfo{
			Key:                key,
			Container:          strings.TrimPrefix(ext, "."),
			DirectPlayable:     direct,
			TranscodeAvailable: false,
			ActiveEncoder:      e.activeEncoder,
			SegmentDurationSec: HLSSegmentDurationSec,
			Qualities:          ComputeQualityLadder(0, 0, direct, false, false),
			Subtitles:          subs,
			SubtitleFonts:      []SubtitleFont{},
			TrickplayAvailable: false,
		}, nil
	}

	direct := isBrowserDirectPlayable(ext, pr.VideoCodec, pr.AudioCodec)
	remuxable := !direct && isRemuxableH264(pr.VideoCodec)

	return &VideoInfo{
		Key:                key,
		Width:              pr.Width,
		Height:             pr.Height,
		Duration:           pr.Duration,
		VideoCodec:         pr.VideoCodec,
		AudioCodec:         pr.AudioCodec,
		Container:          pr.Container,
		BitrateKbps:        pr.BitrateKbps,
		DirectPlayable:     direct,
		Remuxable:          remuxable,
		TranscodeAvailable: true,
		ActiveEncoder:      e.activeEncoder,
		SegmentDurationSec: HLSSegmentDurationSec,
		Qualities:          ComputeQualityLadder(pr.Height, pr.BitrateKbps, direct, remuxable, true),
		Subtitles:          subs,
		SubtitleFonts:      []SubtitleFont{},
		TrickplayAvailable: e.trickplayOn && pr.Duration > 0,
	}, nil
}

// GenerateVODPlaylist generates a full virtual VOD HLS playlist based on probed duration.
// hls.js sees the full timeline immediately and requests seg_XXXXX.ts on demand when seeking.
func GenerateVODPlaylist(durationSec float64, segBaseQuery string) string {
	if durationSec <= 0 {
		durationSec = float64(HLSSegmentDurationSec)
	}
	segCount := int(math.Ceil(durationSec / float64(HLSSegmentDurationSec)))
	if segCount < 1 {
		segCount = 1
	}

	var b strings.Builder
	b.WriteString("#EXTM3U\n")
	b.WriteString("#EXT-X-VERSION:3\n")
	fmt.Fprintf(&b, "#EXT-X-TARGETDURATION:%d\n", HLSSegmentDurationSec+1)
	b.WriteString("#EXT-X-MEDIA-SEQUENCE:0\n")
	b.WriteString("#EXT-X-PLAYLIST-TYPE:VOD\n")

	for i := 0; i < segCount; i++ {
		segDur := float64(HLSSegmentDurationSec)
		rem := durationSec - float64(i*HLSSegmentDurationSec)
		if rem < segDur && rem > 0.1 {
			segDur = rem
		}
		fmt.Fprintf(&b, "#EXTINF:%.3f,\n", segDur)
		if segBaseQuery != "" {
			fmt.Fprintf(&b, "seg_%05d.ts?%s\n", i, segBaseQuery)
		} else {
			fmt.Fprintf(&b, "seg_%05d.ts\n", i)
		}
	}
	b.WriteString("#EXT-X-ENDLIST\n")
	return b.String()
}

// GetSegment returns the on-disk path to a completed HLS segment, starting/seeking FFmpeg if needed.
func (e *Engine) GetSegment(ctx context.Context, absPath string, info *VideoInfo, quality string, segIndex int) (string, error) {
	if !e.enabled {
		return "", errors.New("ffmpeg transcoding is not available")
	}
	if segIndex < 0 {
		return "", errors.New("invalid segment index")
	}
	if !isValidQualityID(quality) {
		return "", errors.New("invalid quality tier")
	}

	dir := filepath.Join(e.hlsCacheDir, info.Key, quality)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", err
	}
	segFile := filepath.Join(dir, fmt.Sprintf("seg_%05d.ts", segIndex))

	// Fast path: segment already transcoded and cached on disk.
	if st, err := os.Stat(segFile); err == nil && st.Size() > 0 {
		now := time.Now()
		_ = os.Chtimes(segFile, now, now)
		e.touchWorker(info.Key + ":" + quality)
		return segFile, nil
	}

	workerKey := info.Key + ":" + quality
	lk := e.keyLock(workerKey)
	lk.Lock()

	// Double-check after lock acquisition (single-flight protection against seek thrashing).
	if st, err := os.Stat(segFile); err == nil && st.Size() > 0 {
		lk.Unlock()
		return segFile, nil
	}

	needStart := false
	var oldDone chan struct{}
	e.mu.Lock()
	w, exists := e.workers[workerKey]
	if !exists {
		needStart = true
	} else {
		w.lastAccess = time.Now()
		// Check if worker already exited or user jumped far from active transcode window.
		select {
		case <-w.done:
			needStart = true
		default:
			if segIndex < w.startSeg || segIndex > w.startSeg+12 {
				// User sought far outside active window: check latest written segment first.
				latest := highestSegmentInDir(dir)
				if segIndex < w.startSeg || segIndex > latest+6 {
					w.cancel()
					oldDone = w.done
					needStart = true
				}
			}
		}
	}
	e.mu.Unlock()

	if oldDone != nil {
		// Wait briefly for cancelled worker to exit and release its semaphore slot before restarting.
		select {
		case <-oldDone:
		case <-time.After(1500 * time.Millisecond):
		case <-ctx.Done():
			lk.Unlock()
			return "", ctx.Err()
		}
	}

	if needStart {
		if err := e.startWorker(absPath, info, quality, segIndex, dir); err != nil {
			lk.Unlock()
			return "", err
		}
	}
	lk.Unlock()

	// Wait for requested segment to be atomically written by FFmpeg (-hls_flags temp_file).
	deadline := time.NewTimer(30 * time.Second)
	defer deadline.Stop()
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()

	for {
		if st, err := os.Stat(segFile); err == nil && st.Size() > 0 {
			e.touchWorker(workerKey)
			return segFile, nil
		}

		// Also check if worker failed early.
		e.mu.Lock()
		curW := e.workers[workerKey]
		e.mu.Unlock()
		if curW != nil {
			select {
			case <-curW.done:
				if st, err := os.Stat(segFile); err == nil && st.Size() > 0 {
					return segFile, nil
				}
				return "", errors.New("transcoder exited before producing segment")
			default:
			}
		}

		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-deadline.C:
			return "", errors.New("timed out waiting for transcoded video segment")
		case <-ticker.C:
		}
	}
}

// Prewarm asynchronously kicks off FFmpeg at startSeg when a playlist is requested so
// encoding runs in parallel with the HTTP round-trip before hls.js fetches the first segment.
func (e *Engine) Prewarm(absPath string, info *VideoInfo, quality string, startSeg int) {
	if !e.enabled || info == nil || !isValidQualityID(quality) {
		return
	}
	if startSeg < 0 {
		startSeg = 0
	}
	go func() {
		dir := filepath.Join(e.hlsCacheDir, info.Key, quality)
		if err := os.MkdirAll(dir, 0o750); err != nil {
			return
		}
		segFile := filepath.Join(dir, fmt.Sprintf("seg_%05d.ts", startSeg))
		if st, err := os.Stat(segFile); err == nil && st.Size() > 0 {
			return
		}

		workerKey := info.Key + ":" + quality
		lk := e.keyLock(workerKey)
		lk.Lock()
		defer lk.Unlock()

		if st, err := os.Stat(segFile); err == nil && st.Size() > 0 {
			return
		}

		var oldDone chan struct{}
		e.mu.Lock()
		if w, ok := e.workers[workerKey]; ok {
			select {
			case <-w.done:
			default:
				latest := highestSegmentInDir(dir)
				if startSeg >= w.startSeg && startSeg <= max(w.startSeg+12, latest+6) {
					w.lastAccess = time.Now()
					e.mu.Unlock()
					return
				}
				w.cancel()
				oldDone = w.done
			}
		}
		e.mu.Unlock()

		if oldDone != nil {
			select {
			case <-oldDone:
			case <-time.After(1500 * time.Millisecond):
			}
		}
		_ = e.startWorker(absPath, info, quality, startSeg, dir)
	}()
}

// StopWorker cancels a specific active transcode worker (e.g. when switching quality) and frees its CPU/slot.
func (e *Engine) StopWorker(videoKey, quality string) {
	if videoKey == "" {
		return
	}
	if quality == "" {
		e.StopVideoWorkers(videoKey, "")
		return
	}
	workerKey := videoKey + ":" + quality
	var done chan struct{}
	e.mu.Lock()
	if w, ok := e.workers[workerKey]; ok {
		w.cancel()
		done = w.done
		delete(e.workers, workerKey)
	}
	e.mu.Unlock()
	if done != nil {
		select {
		case <-done:
		case <-time.After(1500 * time.Millisecond):
		}
	}
}

// StopVideoWorkers cancels all active transcode workers for videoKey except keepQuality.
func (e *Engine) StopVideoWorkers(videoKey, keepQuality string) {
	if videoKey == "" {
		return
	}
	prefix := videoKey + ":"
	keepKey := ""
	if keepQuality != "" {
		keepKey = videoKey + ":" + keepQuality
	}
	var waitChans []chan struct{}
	e.mu.Lock()
	for k, w := range e.workers {
		if strings.HasPrefix(k, prefix) && k != keepKey {
			w.cancel()
			waitChans = append(waitChans, w.done)
			delete(e.workers, k)
		}
	}
	e.mu.Unlock()
	for _, ch := range waitChans {
		select {
		case <-ch:
		case <-time.After(1500 * time.Millisecond):
		}
	}
}

func (e *Engine) startWorker(absPath string, info *VideoInfo, quality string, startSeg int, dir string) error {
	workerKey := info.Key + ":" + quality

	// Cancel any lingering worker for the same key BEFORE acquiring a semaphore slot to avoid self-deadlock.
	var oldDone chan struct{}
	e.mu.Lock()
	if old, ok := e.workers[workerKey]; ok {
		old.cancel()
		oldDone = old.done
		delete(e.workers, workerKey)
	}
	e.mu.Unlock()
	if oldDone != nil {
		select {
		case <-oldDone:
		case <-time.After(1500 * time.Millisecond):
		}
	}

	// Acquire bounded concurrency slot (wait up to 10s).
	select {
	case e.sem <- struct{}{}:
	case <-time.After(10 * time.Second):
		return errors.New("transcoder busy: max concurrent streams reached")
	}

	wctx, cancel := context.WithCancel(context.Background())
	w := &activeWorker{
		key:        info.Key,
		quality:    quality,
		startSeg:   startSeg,
		cancel:     cancel,
		done:       make(chan struct{}),
		lastAccess: time.Now(),
		dir:        dir,
	}

	e.mu.Lock()
	e.workers[workerKey] = w
	e.mu.Unlock()

	args := e.buildFFmpegHLSArgs(absPath, info, quality, startSeg, dir)
	cmd := exec.CommandContext(wctx, e.ffmpegPath, args...)

	if err := cmd.Start(); err != nil {
		cancel()
		close(w.done)
		<-e.sem
		e.mu.Lock()
		if e.workers[workerKey] == w {
			delete(e.workers, workerKey)
		}
		e.mu.Unlock()
		return fmt.Errorf("start ffmpeg: %w", err)
	}

	go func() {
		defer close(w.done)
		defer func() { <-e.sem }()
		_ = cmd.Wait()
		e.mu.Lock()
		if e.workers[workerKey] == w {
			delete(e.workers, workerKey)
		}
		e.mu.Unlock()
		e.evictCacheIfNeeded()
	}()

	return nil
}

func (e *Engine) buildFFmpegHLSArgs(absPath string, info *VideoInfo, quality string, startSeg int, dir string) []string {
	seekSec := startSeg * HLSSegmentDurationSec
	segPattern := filepath.Join(dir, "seg_%05d.ts")
	playlistOut := filepath.Join(dir, "worker.m3u8")

	args := []string{
		"-nostdin",
		"-hide_banner",
		"-loglevel", "error",
		"-y",
	}

	isRemux := (quality == "remux" || quality == "original") && info.Remuxable
	if !isRemux && e.activeEncoder == "h264_vaapi" {
		args = append(args, "-vaapi_device", "/dev/dri/renderD128")
	}

	// Fast input seek BEFORE -i for instant jump into long videos.
	if seekSec > 0 {
		args = append(args, "-ss", strconv.Itoa(seekSec))
	}

	args = append(args,
		"-fflags", "+genpts",
		"-i", absPath,
		"-map", "0:v:0",
		"-map", "0:a:0?",
	)

	// Determine video encoding vs Smart Remux (-c:v copy).
	if isRemux {
		args = append(args, "-c:v", "copy")
	} else {
		tier := findTier(quality)
		height := tier.height
		bitrate := tier.bitrateKbps
		if quality == "original" || quality == "transcode" || quality == "remux" {
			height = info.Height
			if height <= 0 {
				height = 1080
			}
			bitrate = info.BitrateKbps
			if bitrate <= 0 {
				bitrate = 4500
			}
		}

		if e.activeEncoder == "h264_vaapi" {
			scaleFilter := fmt.Sprintf("format=nv12,hwupload,scale_vaapi=w=-2:h=min(%d\\,ih)", height)
			args = append(args, "-vf", scaleFilter)
		} else {
			scaleFilter := fmt.Sprintf("scale=-2:min(%d\\,ih):flags=fast_bilinear,format=yuv420p", height)
			args = append(args, "-vf", scaleFilter)
		}
		args = append(args, encoderArgs(e.activeEncoder, bitrate)...)
		// Enforce keyframe alignment at segment boundaries for seamless seeking & quality switches.
		args = append(args,
			"-force_key_frames", fmt.Sprintf("expr:gte(t,n_forced*%d)", HLSSegmentDurationSec),
		)
		if e.activeEncoder == "libx264" {
			args = append(args, "-sc_threshold", "0")
		}
	}

	// Audio: universal stereo AAC for full browser compatibility (fixes AC3/DTS in MKV).
	audioBit := "128k"
	if t := findTier(quality); t.audioBit != "" {
		audioBit = t.audioBit
	}
	args = append(args,
		"-c:a", "aac",
		"-ac", "2",
		"-b:a", audioBit,
		"-ar", "48000",
	)

	// HLS segment muxer with atomic temp_file write & accurate PTS offset.
	args = append(args,
		"-f", "hls",
		"-hls_time", strconv.Itoa(HLSSegmentDurationSec),
		"-hls_list_size", "0",
		"-hls_segment_type", "mpegts",
		"-hls_flags", "temp_file+independent_segments",
		"-start_number", strconv.Itoa(startSeg),
		"-output_ts_offset", strconv.Itoa(seekSec),
		"-hls_segment_filename", segPattern,
		playlistOut,
	)
	return args
}

func encoderArgs(encoder string, bitrateKbps int) []string {
	br := fmt.Sprintf("%dk", bitrateKbps)
	maxr := fmt.Sprintf("%dk", int(float64(bitrateKbps)*1.25))
	buf := fmt.Sprintf("%dk", bitrateKbps*2)

	switch encoder {
	case "h264_nvenc":
		return []string{"-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ll", "-zerolatency", "1", "-b:v", br, "-maxrate", maxr, "-bufsize", buf}
	case "h264_qsv":
		return []string{"-c:v", "h264_qsv", "-preset", "veryfast", "-b:v", br, "-maxrate", maxr, "-bufsize", buf}
	case "h264_amf":
		return []string{"-c:v", "h264_amf", "-quality", "speed", "-b:v", br, "-maxrate", maxr, "-bufsize", buf}
	case "h264_vaapi":
		return []string{"-c:v", "h264_vaapi", "-b:v", br, "-maxrate", maxr, "-bufsize", buf}
	case "h264_videotoolbox":
		return []string{"-c:v", "h264_videotoolbox", "-realtime", "1", "-b:v", br, "-maxrate", maxr, "-bufsize", buf}
	default:
		// superfast + zerolatency removes x264 lookahead stalls and is 2-3x faster on CPU-only VPS hosts.
		return []string{"-c:v", "libx264", "-preset", "superfast", "-tune", "zerolatency", "-profile:v", "main", "-b:v", br, "-maxrate", maxr, "-bufsize", buf}
	}
}

func (e *Engine) touchWorker(workerKey string) {
	e.mu.Lock()
	if w, ok := e.workers[workerKey]; ok {
		w.lastAccess = time.Now()
	}
	e.mu.Unlock()
}

func (e *Engine) reaperLoop() {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-e.stopReaper:
			return
		case <-ticker.C:
			cutoff := time.Now().Add(-e.idleTimeout)
			e.mu.Lock()
			for k, w := range e.workers {
				if w.lastAccess.Before(cutoff) {
					w.cancel()
					delete(e.workers, k)
				}
			}
			e.mu.Unlock()
		}
	}
}

func (e *Engine) evictCacheIfNeeded() {
	type cachedFile struct {
		path  string
		size  int64
		mtime time.Time
	}
	var files []cachedFile
	var total int64
	_ = filepath.WalkDir(e.hlsCacheDir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			total += info.Size()
			files = append(files, cachedFile{path: p, size: info.Size(), mtime: info.ModTime()})
		}
		return nil
	})
	if total <= e.maxCacheBytes {
		return
	}
	// Evict oldest accessed files until below 80% of budget.
	target := (e.maxCacheBytes * 8) / 10
	sort.Slice(files, func(i, j int) bool {
		return files[i].mtime.Before(files[j].mtime)
	})
	for _, f := range files {
		if total <= target {
			break
		}
		if err := os.Remove(f.path); err == nil {
			total -= f.size
		}
	}
}

func (e *Engine) probeVideo(ctx context.Context, absPath, key string) (*probeResult, error) {
	e.mu.Lock()
	if pr, ok := e.probeMem[key]; ok {
		e.mu.Unlock()
		return pr, nil
	}
	e.mu.Unlock()

	cacheFile := filepath.Join(e.probeCacheDir, key+".json")
	if raw, err := os.ReadFile(cacheFile); err == nil {
		var pr probeResult
		if json.Unmarshal(raw, &pr) == nil && pr.Duration >= 0 {
			e.mu.Lock()
			e.probeMem[key] = &pr
			e.mu.Unlock()
			return &pr, nil
		}
	}

	pctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()

	cmd := exec.CommandContext(pctx, e.ffprobePath,
		"-v", "quiet",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
		absPath,
	)
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}

	var parsed struct {
		Streams []struct {
			CodecType string `json:"codec_type"`
			CodecName string `json:"codec_name"`
			Width     int    `json:"width"`
			Height    int    `json:"height"`
			BitRate   string `json:"bit_rate"`
		} `json:"streams"`
		Format struct {
			FormatName string `json:"format_name"`
			Duration   string `json:"duration"`
			BitRate    string `json:"bit_rate"`
		} `json:"format"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil {
		return nil, err
	}

	pr := &probeResult{
		Container: strings.Split(parsed.Format.FormatName, ",")[0],
	}
	if d, err := strconv.ParseFloat(parsed.Format.Duration, 64); err == nil {
		pr.Duration = d
	}
	if br, err := strconv.ParseInt(parsed.Format.BitRate, 10, 64); err == nil && br > 0 {
		pr.BitrateKbps = int(br / 1000)
	}
	for _, st := range parsed.Streams {
		if st.CodecType == "video" && pr.VideoCodec == "" {
			pr.VideoCodec = strings.ToLower(st.CodecName)
			pr.Width = st.Width
			pr.Height = st.Height
			if pr.BitrateKbps == 0 {
				if br, err := strconv.ParseInt(st.BitRate, 10, 64); err == nil && br > 0 {
					pr.BitrateKbps = int(br / 1000)
				}
			}
		} else if st.CodecType == "audio" && pr.AudioCodec == "" {
			pr.AudioCodec = strings.ToLower(st.CodecName)
		}
	}

	if raw, err := json.Marshal(pr); err == nil {
		_ = os.WriteFile(cacheFile, raw, 0o640)
	}
	e.mu.Lock()
	e.probeMem[key] = pr
	e.mu.Unlock()
	return pr, nil
}

func isBrowserDirectPlayable(ext, vcodec, acodec string) bool {
	if ext != ".mp4" && ext != ".m4v" && ext != ".webm" {
		return false
	}
	vOK := vcodec == "h264" || vcodec == "vp8" || vcodec == "vp9" || vcodec == "av1"
	aOK := acodec == "" || acodec == "aac" || acodec == "mp3" || acodec == "opus" || acodec == "vorbis"
	return vOK && aOK
}

func isRemuxableH264(vcodec string) bool {
	return vcodec == "h264"
}

func isValidQualityID(q string) bool {
	switch q {
	case "original", "remux", "transcode", "1080p", "720p", "480p", "360p":
		return true
	default:
		return false
	}
}

func findTier(id string) qualityTier {
	for _, t := range standardLadder {
		if t.id == id {
			return t
		}
	}
	return standardLadder[1] // 720p default
}

func highestSegmentInDir(dir string) int {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return -1
	}
	highest := -1
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, "seg_") && strings.HasSuffix(name, ".ts") {
			numStr := strings.TrimSuffix(strings.TrimPrefix(name, "seg_"), ".ts")
			if n, err := strconv.Atoi(numStr); err == nil && n > highest {
				highest = n
			}
		}
	}
	return highest
}

func detectFFmpegVersion(ffmpegPath string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, ffmpegPath, "-version").Output()
	if err != nil {
		return "installed"
	}
	line := strings.SplitN(string(out), "\n", 2)[0]
	fields := strings.Fields(line)
	if len(fields) >= 3 {
		return fields[2]
	}
	return strings.TrimSpace(line)
}

func detectEncoder(ffmpegPath, hwaccel string) string {
	hwaccel = strings.ToLower(strings.TrimSpace(hwaccel))
	switch hwaccel {
	case "none", "cpu", "libx264":
		return "libx264"
	case "nvenc":
		if testEncoder(ffmpegPath, "h264_nvenc") {
			return "h264_nvenc"
		}
		return "libx264"
	case "qsv":
		if testEncoder(ffmpegPath, "h264_qsv") {
			return "h264_qsv"
		}
		return "libx264"
	case "amf":
		if testEncoder(ffmpegPath, "h264_amf") {
			return "h264_amf"
		}
		return "libx264"
	case "vaapi":
		if testEncoder(ffmpegPath, "h264_vaapi") {
			return "h264_vaapi"
		}
		return "libx264"
	case "videotoolbox":
		if testEncoder(ffmpegPath, "h264_videotoolbox") {
			return "h264_videotoolbox"
		}
		return "libx264"
	default: // "auto"
		for _, enc := range []string{"h264_nvenc", "h264_qsv", "h264_amf", "h264_vaapi", "h264_videotoolbox"} {
			if testEncoder(ffmpegPath, enc) {
				return enc
			}
		}
		return "libx264"
	}
}

func testEncoder(ffmpegPath, enc string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	var stderr bytes.Buffer
	var args []string
	if enc == "h264_vaapi" {
		if _, err := os.Stat("/dev/dri/renderD128"); err != nil {
			return false
		}
		args = []string{
			"-hide_banner", "-loglevel", "error",
			"-vaapi_device", "/dev/dri/renderD128",
			"-f", "lavfi", "-i", "color=c=black:s=128x128:d=0.1",
			"-vf", "format=nv12,hwupload",
			"-frames:v", "1",
			"-c:v", "h264_vaapi",
			"-f", "null", "-",
		}
	} else {
		args = []string{
			"-hide_banner", "-loglevel", "error",
			"-f", "lavfi", "-i", "color=c=black:s=128x128:d=0.1",
			"-frames:v", "1",
			"-c:v", enc,
			"-f", "null", "-",
		}
	}
	cmd := exec.CommandContext(ctx, ffmpegPath, args...)
	cmd.Stderr = &stderr
	return cmd.Run() == nil
}
