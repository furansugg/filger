package media

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const MaxThumbDimension = 320

type ThumbService struct {
	cacheDir   string
	ffmpegPath string
	sem        chan struct{}
	mu         sync.Mutex
	keyLocks   map[string]*sync.Mutex
}

func NewThumbService(cacheDir, ffmpegPath string) *ThumbService {
	_ = os.MkdirAll(cacheDir, 0o750)
	return &ThumbService{
		cacheDir:   cacheDir,
		ffmpegPath: ffmpegPath,
		sem:        make(chan struct{}, 2), // cap concurrent thumbnail renders so video playback is never starved
		keyLocks:   make(map[string]*sync.Mutex),
	}
}

func (s *ThumbService) lockFor(key string) *sync.Mutex {
	s.mu.Lock()
	defer s.mu.Unlock()
	lk, ok := s.keyLocks[key]
	if !ok {
		lk = &sync.Mutex{}
		s.keyLocks[key] = lk
	}
	return lk
}

func FileCacheKey(absPath string, info os.FileInfo) string {
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%s|%d|%d", absPath, info.ModTime().UTC().UnixNano(), info.Size())
	return hex.EncodeToString(h.Sum(nil))[:24]
}

// GetOrCreate returns the cached JPEG thumbnail file path for an image or video.
func (s *ThumbService) GetOrCreate(ctx context.Context, absPath string, category string) (string, error) {
	info, err := os.Stat(absPath)
	if err != nil {
		return "", err
	}
	if info.IsDir() {
		return "", errors.New("cannot thumbnail directory")
	}

	key := FileCacheKey(absPath, info)
	outPath := filepath.Join(s.cacheDir, key+".jpg")
	if st, err := os.Stat(outPath); err == nil && st.Size() > 0 {
		return outPath, nil
	}

	// Single-flight lock per file key so duplicate requests don't spawn duplicate FFmpeg jobs.
	lk := s.lockFor(key)
	lk.Lock()
	defer lk.Unlock()
	if st, err := os.Stat(outPath); err == nil && st.Size() > 0 {
		return outPath, nil
	}

	// Bounded concurrency semaphore (respects request cancellation).
	select {
	case s.sem <- struct{}{}:
		defer func() { <-s.sem }()
	case <-ctx.Done():
		return "", ctx.Err()
	}

	switch category {
	case "image":
		if strings.EqualFold(filepath.Ext(absPath), ".svg") {
			return "", errors.New("svg thumbnail skipped")
		}
		if err := s.renderImageThumb(absPath, outPath); err != nil {
			return "", err
		}
		return outPath, nil
	case "video":
		if s.ffmpegPath == "" {
			return "", errors.New("ffmpeg unavailable for video thumbnail")
		}
		if err := s.renderVideoThumb(ctx, absPath, outPath); err != nil {
			return "", err
		}
		return outPath, nil
	default:
		return "", errors.New("unsupported thumbnail category")
	}
}

func (s *ThumbService) renderImageThumb(srcPath, dstPath string) error {
	f, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer f.Close()

	src, _, err := image.Decode(f)
	if err != nil {
		return err
	}

	bounds := src.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	if w <= 0 || h <= 0 {
		return errors.New("invalid image dimensions")
	}

	dstW, dstH := w, h
	if w > MaxThumbDimension || h > MaxThumbDimension {
		if w >= h {
			dstW = MaxThumbDimension
			dstH = max(1, (h*MaxThumbDimension)/w)
		} else {
			dstH = MaxThumbDimension
			dstW = max(1, (w*MaxThumbDimension)/h)
		}
	}

	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, bounds, draw.Over, nil)

	tmpPath := dstPath + ".tmp"
	out, err := os.Create(tmpPath)
	if err != nil {
		return err
	}
	if err := jpeg.Encode(out, dst, &jpeg.Options{Quality: 82}); err != nil {
		_ = out.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return os.Rename(tmpPath, dstPath)
}

func (s *ThumbService) renderVideoThumb(ctx context.Context, srcPath, dstPath string) error {
	tctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	tmpPath := dstPath + ".tmp.jpg"
	args := []string{
		"-hide_banner",
		"-loglevel", "error",
		"-y",
		"-threads", "1",
		"-ss", "00:00:02",
		"-i", srcPath,
		"-an", "-sn", "-dn",
		"-vframes", "1",
		"-vf", fmt.Sprintf("scale=%d:-2:force_original_aspect_ratio=decrease", MaxThumbDimension),
		"-q:v", "4",
		tmpPath,
	}
	cmd := exec.CommandContext(tctx, s.ffmpegPath, args...)
	if err := cmd.Run(); err != nil {
		// Retry at 00:00:00 for very short videos (< 2s)
		args[7] = "00:00:00"
		cmd2 := exec.CommandContext(tctx, s.ffmpegPath, args...)
		if err2 := cmd2.Run(); err2 != nil {
			_ = os.Remove(tmpPath)
			return err2
		}
	}
	if st, err := os.Stat(tmpPath); err != nil || st.Size() == 0 {
		_ = os.Remove(tmpPath)
		return errors.New("video thumbnail output empty")
	}
	return os.Rename(tmpPath, dstPath)
}
