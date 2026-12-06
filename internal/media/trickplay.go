package media

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"
)

const (
	TrickplayTileWidth  = 160
	TrickplayTileHeight = 90
	TrickplayGridCols   = 10
	TrickplayGridRows   = 10
)

type TrickplayMeta struct {
	Ready       bool    `json:"ready"`
	Generating  bool    `json:"generating"`
	Available   bool    `json:"available"`
	Key         string  `json:"key"`
	IntervalSec float64 `json:"intervalSec"`
	FrameCount  int     `json:"frameCount"`
	TileWidth   int     `json:"tileWidth"`
	TileHeight  int     `json:"tileHeight"`
	Cols        int     `json:"cols"`
	Rows        int     `json:"rows"`
	SpriteURL   string  `json:"spriteUrl,omitempty"`
}

type TrickplayService struct {
	cacheDir   string
	ffmpegPath string
	enabled    bool

	mu       sync.Mutex
	inFlight map[string]bool
	sem      chan struct{}
}

func NewTrickplayService(cacheDir, ffmpegPath string, enabled bool) *TrickplayService {
	_ = os.MkdirAll(cacheDir, 0o750)
	return &TrickplayService{
		cacheDir:   cacheDir,
		ffmpegPath: ffmpegPath,
		enabled:    enabled && ffmpegPath != "",
		inFlight:   make(map[string]bool),
		sem:        make(chan struct{}, 1), // low-priority single background generator
	}
}

func (s *TrickplayService) SpriteFilePath(key string) string {
	return filepath.Join(s.cacheDir, key, "sprite.jpg")
}

func (s *TrickplayService) GetOrTrigger(absPath, key string, durationSec float64, spriteURL string) TrickplayMeta {
	if !s.enabled || durationSec <= 0 {
		return TrickplayMeta{Available: false, Key: key}
	}

	dir := filepath.Join(s.cacheDir, key)
	metaPath := filepath.Join(dir, "meta.json")
	spritePath := filepath.Join(dir, "sprite.jpg")

	if raw, err := os.ReadFile(metaPath); err == nil {
		if st, serr := os.Stat(spritePath); serr == nil && st.Size() > 0 {
			var m TrickplayMeta
			if json.Unmarshal(raw, &m) == nil && m.Ready {
				m.Available = true
				m.SpriteURL = spriteURL
				return m
			}
		}
	}

	s.mu.Lock()
	already := s.inFlight[key]
	if !already {
		s.inFlight[key] = true
		go s.generateAsync(absPath, key, durationSec)
	}
	s.mu.Unlock()

	return TrickplayMeta{
		Ready:      false,
		Generating: true,
		Available:  true,
		Key:        key,
		TileWidth:  TrickplayTileWidth,
		TileHeight: TrickplayTileHeight,
		Cols:       TrickplayGridCols,
		Rows:       TrickplayGridRows,
	}
}

func (s *TrickplayService) generateAsync(absPath, key string, durationSec float64) {
	defer func() {
		s.mu.Lock()
		delete(s.inFlight, key)
		s.mu.Unlock()
	}()

	s.sem <- struct{}{}
	defer func() { <-s.sem }()

	// For longer videos, yield briefly so initial video playback (Direct Play range
	// or HLS seg_00000.ts) gets full CPU and disk I/O priority before sprite extraction.
	if durationSec > 120 {
		time.Sleep(3 * time.Second)
	}

	maxTiles := TrickplayGridCols * TrickplayGridRows
	interval := math.Max(1, math.Ceil(durationSec/float64(maxTiles)))
	frameCount := int(math.Ceil(durationSec / interval))
	if frameCount > maxTiles {
		frameCount = maxTiles
	}
	if frameCount < 1 {
		frameCount = 1
	}

	dir := filepath.Join(s.cacheDir, key)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return
	}

	tmpSprite := filepath.Join(dir, "sprite.tmp.jpg")
	finalSprite := filepath.Join(dir, "sprite.jpg")

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	vf := fmt.Sprintf(
		"fps=1/%.4f,scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2:black,tile=%dx%d",
		interval,
		TrickplayTileWidth, TrickplayTileHeight,
		TrickplayTileWidth, TrickplayTileHeight,
		TrickplayGridCols, TrickplayGridRows,
	)

	// Fast path: decode ONLY keyframes (-skip_frame nokey) with single thread and no audio/sub decoding.
	// This avoids 100% CPU full-movie software decoding and is 30x-100x faster on large videos.
	fastArgs := []string{
		"-hide_banner",
		"-loglevel", "error",
		"-y",
		"-threads", "1",
		"-skip_frame", "nokey",
		"-i", absPath,
		"-an", "-sn", "-dn",
		"-vf", vf,
		"-frames:v", "1",
		"-q:v", "6",
		tmpSprite,
	}

	ok := false
	if err := exec.CommandContext(ctx, s.ffmpegPath, fastArgs...).Run(); err == nil {
		if st, serr := os.Stat(tmpSprite); serr == nil && st.Size() > 0 {
			ok = true
		}
	}
	if !ok {
		_ = os.Remove(tmpSprite)
		// Fallback for unusual streams with a single keyframe: still cap threads & skip audio/subs.
		fallbackArgs := []string{
			"-hide_banner",
			"-loglevel", "error",
			"-y",
			"-threads", "1",
			"-i", absPath,
			"-an", "-sn", "-dn",
			"-vf", vf,
			"-frames:v", "1",
			"-q:v", "6",
			tmpSprite,
		}
		if err := exec.CommandContext(ctx, s.ffmpegPath, fallbackArgs...).Run(); err != nil {
			_ = os.Remove(tmpSprite)
			return
		}
		if st, err := os.Stat(tmpSprite); err != nil || st.Size() == 0 {
			_ = os.Remove(tmpSprite)
			return
		}
	}
	if err := os.Rename(tmpSprite, finalSprite); err != nil {
		_ = os.Remove(tmpSprite)
		return
	}

	meta := TrickplayMeta{
		Ready:       true,
		Generating:  false,
		Available:   true,
		Key:         key,
		IntervalSec: interval,
		FrameCount:  frameCount,
		TileWidth:   TrickplayTileWidth,
		TileHeight:  TrickplayTileHeight,
		Cols:        TrickplayGridCols,
		Rows:        TrickplayGridRows,
	}
	if raw, err := json.Marshal(meta); err == nil {
		_ = os.WriteFile(filepath.Join(dir, "meta.json"), raw, 0o640)
	}
}
