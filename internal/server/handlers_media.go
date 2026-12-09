package server

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/filger/filger/internal/auth"
	filgerfs "github.com/filger/filger/internal/fs"
	"github.com/filger/filger/internal/media"
)

func (s *Server) handleVideoInfo(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}

	absPath, cleanVirtual, err := filgerfs.ResolveSafePath(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}

	info, err := s.transcode.InspectVideo(r.Context(), absPath, cleanVirtual)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	if s.cfg.Media.SidecarSubtitles {
		info.SubtitleFonts = media.DiscoverSubtitleFonts(absPath, cleanVirtual, m.RootPath, info.Subtitles, s.makeMountReadChecker(r, m))
	}

	qParams := url.Values{}
	qParams.Set("mount", m.ID)
	qParams.Set("path", cleanVirtual)
	qs := qParams.Encode()

	for i := range info.Qualities {
		if info.Qualities[i].Mode == "direct" {
			info.Qualities[i].PlaylistURL = "/api/v1/fs/raw?" + qs
		} else {
			info.Qualities[i].PlaylistURL = fmt.Sprintf("/api/v1/media/video/hls/%s/index.m3u8?%s", info.Qualities[i].ID, qs)
		}
	}

	trickplay := s.trickplay.GetOrTrigger(
		absPath,
		info.Key,
		info.Duration,
		fmt.Sprintf("/api/v1/media/video/trickplay/%s/sprite.jpg", info.Key),
	)

	writeJSON(w, http.StatusOK, map[string]any{
		"video":     info,
		"trickplay": trickplay,
		"rawUrl":    "/api/v1/fs/raw?" + qs,
	})
}

func (s *Server) handleVideoTrickplay(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}
	absPath, cleanVirtual, err := filgerfs.ResolveSafePath(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	info, err := s.transcode.InspectVideo(r.Context(), absPath, cleanVirtual)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	tp := s.trickplay.GetOrTrigger(
		absPath,
		info.Key,
		info.Duration,
		fmt.Sprintf("/api/v1/media/video/trickplay/%s/sprite.jpg", info.Key),
	)
	writeJSON(w, http.StatusOK, map[string]any{"trickplay": tp})
}

func (s *Server) handleVideoTrickplaySprite(w http.ResponseWriter, r *http.Request) {
	key := chi.URLParam(r, "key")
	if !isSafeCacheKey(key) {
		writeError(w, http.StatusBadRequest, "invalid trickplay key")
		return
	}
	p := s.trickplay.SpriteFilePath(key)
	if _, err := os.Stat(p); err != nil {
		writeError(w, http.StatusNotFound, "sprite not ready")
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeFile(w, r, p)
}

func (s *Server) handleVideoSubtitle(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}
	absPath, _, err := filgerfs.ResolveSafePath(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	serveSubtitle(w, r, absPath)
}

func (s *Server) makeMountReadChecker(r *http.Request, m *auth.Mount) func(string) bool {
	u := currentUser(r)
	if u != nil && u.Role == "admin" {
		return nil
	}
	return func(vp string) bool {
		ps, err := s.auth.ResolvePermissions(r.Context(), u, m, vp)
		return err == nil && ps.Read
	}
}

func (s *Server) handleVideoFont(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}
	absPath, _, err := filgerfs.ResolveSafePath(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	serveFont(w, r, absPath)
}

func (s *Server) handleVideoDiscoverFonts(w http.ResponseWriter, r *http.Request) {
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")
	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}
	absPath, cleanVirtual, err := filgerfs.ResolveSafePath(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	st, err := os.Stat(absPath)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	fonts := media.DiscoverFontsAroundPath(absPath, cleanVirtual, m.RootPath, st.IsDir(), s.makeMountReadChecker(r, m))
	if fonts == nil {
		fonts = []media.SubtitleFont{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"fonts": fonts})
}

func serveFont(w http.ResponseWriter, r *http.Request, absPath string) {
	ext := strings.ToLower(filepath.Ext(absPath))
	if !media.IsSupportedFontExt(ext) {
		writeError(w, http.StatusBadRequest, "unsupported font file")
		return
	}
	info, err := os.Stat(absPath)
	if err != nil || info.IsDir() || info.Size() <= 0 || info.Size() > 64*1024*1024 {
		writeError(w, http.StatusNotFound, "font file unavailable")
		return
	}
	if ext == ".ttc" || ext == ".otc" {
		idx := 0
		if rawIdx := strings.TrimSpace(r.URL.Query().Get("index")); rawIdx != "" {
			parsed, perr := strconv.Atoi(rawIdx)
			if perr != nil || parsed < 0 {
				writeError(w, http.StatusBadRequest, "invalid font collection index")
				return
			}
			idx = parsed
		}
		raw, rerr := os.ReadFile(absPath)
		if rerr != nil {
			writeError(w, http.StatusInternalServerError, rerr.Error())
			return
		}
		extracted, xerr := media.ExtractTTCFont(raw, idx)
		if xerr != nil {
			writeError(w, http.StatusBadRequest, xerr.Error())
			return
		}
		w.Header().Set("Content-Type", media.FontMimeType(ext, extracted))
		w.Header().Set("Cache-Control", "private, max-age=86400")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(extracted)
		return
	}

	w.Header().Set("Content-Type", media.FontMimeType(ext, nil))
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeFile(w, r, absPath)
}

func serveSubtitle(w http.ResponseWriter, r *http.Request, absPath string) {
	info, err := os.Stat(absPath)
	if err != nil || info.IsDir() || info.Size() > 15*1024*1024 {
		writeError(w, http.StatusNotFound, "subtitle file unavailable")
		return
	}
	raw, err := os.ReadFile(absPath)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	text := media.DecodeSubtitleText(raw)
	ext := strings.ToLower(filepath.Ext(absPath))

	// Raw mode serves original UTF-8 .ass/.ssa script directly for full client-side ASS styling renderer.
	if (r.URL.Query().Get("raw") == "1" || r.URL.Query().Get("raw") == "true") && (ext == ".ass" || ext == ".ssa") {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "private, max-age=3600")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(text))
		return
	}

	vtt := media.ConvertSubtitleToWebVTT(filepath.Base(absPath), text)
	w.Header().Set("Content-Type", "text/vtt; charset=utf-8")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(vtt))
}

func (s *Server) handleVideoHLSPlaylist(w http.ResponseWriter, r *http.Request) {
	quality := chi.URLParam(r, "quality")
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")

	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}
	absPath, cleanVirtual, err := filgerfs.ResolveSafePath(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}

	info, err := s.transcode.InspectVideo(r.Context(), absPath, cleanVirtual)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	if !info.TranscodeAvailable {
		writeError(w, http.StatusServiceUnavailable, "FFmpeg transcoding unavailable on host")
		return
	}

	// Cancel previous quality worker immediately on quality switch, then pre-warm target segment.
	if prev := strings.TrimSpace(r.URL.Query().Get("prev")); prev != "" && prev != quality {
		s.transcode.StopWorker(info.Key, prev)
	}
	startSeg := 0
	if rawStart := strings.TrimSpace(r.URL.Query().Get("start")); rawStart != "" {
		if sec, err := strconv.ParseFloat(rawStart, 64); err == nil && sec > 0 {
			startSeg = int(sec) / media.HLSSegmentDurationSec
		}
	}
	s.transcode.Prewarm(absPath, info, quality, startSeg)

	qParams := url.Values{}
	qParams.Set("mount", m.ID)
	qParams.Set("path", cleanVirtual)
	playlist := media.GenerateVODPlaylist(info.Duration, qParams.Encode())

	w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(playlist))
}

func (s *Server) handleVideoStop(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Key     string `json:"key"`
		Quality string `json:"quality"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	key := strings.TrimSpace(body.Key)
	if !isSafeCacheKey(key) {
		writeError(w, http.StatusBadRequest, "invalid video key")
		return
	}
	s.transcode.StopWorker(key, strings.TrimSpace(body.Quality))
	writeJSON(w, http.StatusOK, map[string]any{"stopped": true})
}

func (s *Server) handleVideoHLSSegment(w http.ResponseWriter, r *http.Request) {
	quality := chi.URLParam(r, "quality")
	segParam := chi.URLParam(r, "seg")
	mountID := r.URL.Query().Get("mount")
	vPath := r.URL.Query().Get("path")

	segIdx, err := parseSegmentParam(segParam)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid segment name")
		return
	}

	m, ps, code, err := s.resolveMountAndPerm(r, mountID, vPath)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read {
		writeError(w, http.StatusForbidden, "read permission denied")
		return
	}
	absPath, cleanVirtual, err := filgerfs.ResolveSafePath(m.RootPath, vPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}

	info, err := s.transcode.InspectVideo(r.Context(), absPath, cleanVirtual)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}

	segPath, err := s.transcode.GetSegment(r.Context(), absPath, info, quality, segIdx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	w.Header().Set("Content-Type", "video/mp2t")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	http.ServeFile(w, r, segPath)
}

func parseSegmentParam(segParam string) (int, error) {
	if !strings.HasPrefix(segParam, "seg_") || !strings.HasSuffix(segParam, ".ts") {
		return -1, fmt.Errorf("bad segment format")
	}
	numStr := strings.TrimSuffix(strings.TrimPrefix(segParam, "seg_"), ".ts")
	n, err := strconv.Atoi(numStr)
	if err != nil || n < 0 {
		return -1, fmt.Errorf("bad segment index")
	}
	return n, nil
}

func isSafeCacheKey(key string) bool {
	if len(key) < 8 || len(key) > 64 {
		return false
	}
	for _, c := range key {
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
			return false
		}
	}
	return true
}
