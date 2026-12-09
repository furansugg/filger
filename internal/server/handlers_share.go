package server

import (
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/filger/filger/internal/archive"
	"github.com/filger/filger/internal/audit"
	"github.com/filger/filger/internal/auth"
	filgerfs "github.com/filger/filger/internal/fs"
	"github.com/filger/filger/internal/media"
	"github.com/filger/filger/internal/share"
)

func (s *Server) handleShareList(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	items, err := s.shares.List(r.Context(), u)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"shares": items})
}

func (s *Server) handleShareCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount        string `json:"mount"`
		Path         string `json:"path"`
		Label        string `json:"label"`
		Password     string `json:"password"`
		ExpiresHours int    `json:"expiresHours"`
		MaxDownloads int    `json:"maxDownloads"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Path == "" {
		body.Path = "/"
	}
	m, ps, code, err := s.resolveMountAndPerm(r, body.Mount, body.Path)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Read || !ps.Share {
		writeError(w, http.StatusForbidden, "share permission denied")
		return
	}
	entry, err := filgerfs.StatEntry(m.RootPath, body.Path, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}

	u := currentUser(r)
	sh, err := s.shares.Create(r.Context(), share.CreateInput{
		MountID:      m.ID,
		RelPath:      entry.Path,
		IsDir:        entry.IsDir,
		Label:        body.Label,
		CreatedBy:    u.ID,
		Password:     body.Password,
		ExpiresHours: body.ExpiresHours,
		MaxDownloads: body.MaxDownloads,
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "share_create", MountID: m.ID, TargetPath: entry.Path,
		Details: "token=" + sh.Token[:8] + "...",
	})
	writeJSON(w, http.StatusCreated, map[string]any{"share": sh})
}

func (s *Server) handleShareRevoke(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	u := currentUser(r)
	if r.URL.Query().Get("permanent") == "1" {
		if err := s.shares.Delete(r.Context(), id, u); err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
	} else {
		if err := s.shares.Revoke(r.Context(), id, u); err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
	}
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "share_revoke", Details: "shareId=" + id,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) resolvePublicShare(r *http.Request, requireUnlocked bool) (*share.Share, *auth.Mount, int, error) {
	token := chi.URLParam(r, "token")
	sh, err := s.shares.GetByToken(r.Context(), token)
	if err != nil {
		return nil, nil, http.StatusNotFound, err
	}
	if err := s.shares.ValidateActive(sh); err != nil {
		switch {
		case errors.Is(err, share.ErrShareExpired), errors.Is(err, share.ErrShareRevoked):
			return nil, nil, http.StatusGone, err
		case errors.Is(err, share.ErrShareLimitReached):
			return nil, nil, http.StatusTooManyRequests, err
		default:
			return nil, nil, http.StatusNotFound, err
		}
	}
	m, err := s.auth.GetMount(r.Context(), sh.MountID)
	if err != nil {
		return nil, nil, http.StatusNotFound, err
	}
	if requireUnlocked && sh.HasPassword && !s.verifyShareCookie(r, sh.ID) {
		return sh, m, http.StatusUnauthorized, errors.New("password required to access this share")
	}
	return sh, m, http.StatusOK, nil
}

func (s *Server) resolveShareTargetPath(m *auth.Mount, sh *share.Share, subPath string) (string, string, error) {
	if !sh.IsDir {
		return filgerfs.ResolveSafePath(m.RootPath, sh.RelPath, m.FollowSymlinks)
	}
	return filgerfs.ResolveSafeSubRoot(m.RootPath, sh.RelPath, subPath, m.FollowSymlinks)
}

func (s *Server) handlePublicShareInfo(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, false)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	unlocked := !sh.HasPassword || s.verifyShareCookie(r, sh.ID)

	resp := map[string]any{
		"share": map[string]any{
			"token":         sh.Token,
			"label":         sh.Label,
			"isDir":         sh.IsDir,
			"createdByName": sh.CreatedByName,
			"hasPassword":   sh.HasPassword,
			"expiresAt":     sh.ExpiresAt,
			"maxDownloads":  sh.MaxDownloads,
			"downloadCount": sh.DownloadCount,
			"createdAt":     sh.CreatedAt,
		},
		"unlocked": unlocked,
	}

	if unlocked {
		if entry, serr := filgerfs.StatEntry(m.RootPath, sh.RelPath, m.FollowSymlinks); serr == nil {
			entry.Path = "/"
			resp["entry"] = entry
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handlePublicShareUnlock(w http.ResponseWriter, r *http.Request) {
	ip := s.clientIP(r)
	if ok, retry := s.shareLimiter.Allow(ip); !ok {
		writeError(w, http.StatusTooManyRequests, fmt.Sprintf("too many attempts; retry in %ds", int(retry.Seconds())))
		return
	}
	sh, _, code, err := s.resolvePublicShare(r, false)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if !s.shares.VerifyPassword(sh, body.Password) {
		s.shareLimiter.RecordFailure(ip)
		s.audit.Log(r.Context(), audit.Entry{
			IPAddress: ip, Action: "share_unlock_failed", MountID: sh.MountID, TargetPath: sh.RelPath, Status: "denied",
		})
		writeError(w, http.StatusUnauthorized, "incorrect share password")
		return
	}

	s.shareLimiter.Reset(ip)
	http.SetCookie(w, &http.Cookie{
		Name:     "filger_share_" + sh.ID,
		Value:    s.signShareCookie(sh.ID),
		Path:     "/",
		Expires:  time.Now().UTC().Add(12 * time.Hour),
		HttpOnly: true,
		Secure:   s.isHTTPS(r),
		SameSite: http.SameSiteLaxMode,
	})
	_ = s.shares.RecordAccess(r.Context(), sh.ID, false)
	s.audit.Log(r.Context(), audit.Entry{
		IPAddress: ip, Action: "share_access", MountID: sh.MountID, TargetPath: sh.RelPath, Status: "ok",
	})
	writeJSON(w, http.StatusOK, map[string]any{"unlocked": true})
}

func (s *Server) handlePublicShareList(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !sh.IsDir {
		entry, serr := filgerfs.StatEntry(m.RootPath, sh.RelPath, m.FollowSymlinks)
		if serr != nil {
			writeError(w, mapFSError(serr), serr.Error())
			return
		}
		entry.Path = "/" + entry.Name
		writeJSON(w, http.StatusOK, map[string]any{"path": "/", "entries": []filgerfs.FileEntry{*entry}})
		return
	}

	shareRootAbs, _, err := filgerfs.ResolveSafePath(m.RootPath, sh.RelPath, m.FollowSymlinks)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	subPath := r.URL.Query().Get("path")
	if subPath == "" {
		subPath = "/"
	}
	sortBy := r.URL.Query().Get("sortBy")
	sortDir := r.URL.Query().Get("sortDir")

	entries, cleanSub, err := filgerfs.ListDir(shareRootAbs, subPath, m.FollowSymlinks, false, sortBy, sortDir)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	_ = s.shares.RecordAccess(r.Context(), sh.ID, false)
	writeJSON(w, http.StatusOK, map[string]any{"path": cleanSub, "entries": entries})
}

func (s *Server) handlePublicShareRaw(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	subPath := r.URL.Query().Get("path")
	forceDownload := r.URL.Query().Get("download") == "1" || r.URL.Query().Get("download") == "true"

	absPath, _, err := s.resolveShareTargetPath(m, sh, subPath)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	if forceDownload {
		_ = s.shares.RecordAccess(r.Context(), sh.ID, true)
	}
	serveRawFileSafely(w, r, absPath, forceDownload)
}

func (s *Server) handlePublicShareThumb(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	absPath, _, err := s.resolveShareTargetPath(m, sh, r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	ext := strings.ToLower(filepath.Ext(absPath))
	cat := filgerfs.DetectCategory(false, ext, filgerfs.DetectMime(filepath.Base(absPath), false))
	thumbPath, err := s.thumbs.GetOrCreate(r.Context(), absPath, cat)
	if err != nil {
		writeError(w, http.StatusNotFound, "thumbnail unavailable")
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeFile(w, r, thumbPath)
}

func (s *Server) handlePublicShareZip(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	_ = s.shares.RecordAccess(r.Context(), sh.ID, true)
	zipName := sh.Label
	if zipName == "" {
		zipName = "shared-files"
	}
	if !strings.HasSuffix(strings.ToLower(zipName), ".zip") {
		zipName += ".zip"
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": zipName}))
	w.Header().Set("X-Accel-Buffering", "no")
	_ = archive.StreamZip(r.Context(), m.RootPath, []string{sh.RelPath}, m.FollowSymlinks, w)
}

func (s *Server) handlePublicShareVideoInfo(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	subPath := r.URL.Query().Get("path")
	absPath, cleanSub, err := s.resolveShareTargetPath(m, sh, subPath)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	info, err := s.transcode.InspectVideo(r.Context(), absPath, cleanSub)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	if s.cfg.Media.SidecarSubtitles {
		boundaryRoot := filepath.Dir(absPath)
		if sh.IsDir {
			if shareRootAbs, _, rerr := filgerfs.ResolveSafePath(m.RootPath, sh.RelPath, m.FollowSymlinks); rerr == nil {
				boundaryRoot = shareRootAbs
			}
		}
		info.SubtitleFonts = media.DiscoverSubtitleFonts(absPath, cleanSub, boundaryRoot, info.Subtitles, nil)
	}

	qs := url.Values{"path": {cleanSub}}.Encode()
	base := "/api/v1/public/shares/" + url.PathEscape(sh.Token)
	for i := range info.Qualities {
		if info.Qualities[i].Mode == "direct" {
			info.Qualities[i].PlaylistURL = base + "/raw?" + qs
		} else {
			info.Qualities[i].PlaylistURL = fmt.Sprintf("%s/video/hls/%s/index.m3u8?%s", base, info.Qualities[i].ID, qs)
		}
	}
	tp := s.trickplay.GetOrTrigger(absPath, info.Key, info.Duration, fmt.Sprintf("%s/video/trickplay/%s/sprite.jpg", base, info.Key))
	writeJSON(w, http.StatusOK, map[string]any{
		"video":     info,
		"trickplay": tp,
		"rawUrl":    base + "/raw?" + qs,
	})
}

func (s *Server) handlePublicShareTrickplay(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	absPath, cleanSub, err := s.resolveShareTargetPath(m, sh, r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	info, err := s.transcode.InspectVideo(r.Context(), absPath, cleanSub)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	base := "/api/v1/public/shares/" + url.PathEscape(sh.Token)
	tp := s.trickplay.GetOrTrigger(absPath, info.Key, info.Duration, fmt.Sprintf("%s/video/trickplay/%s/sprite.jpg", base, info.Key))
	writeJSON(w, http.StatusOK, map[string]any{"trickplay": tp})
}

func (s *Server) handlePublicShareTrickplaySprite(w http.ResponseWriter, r *http.Request) {
	_, _, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	key := chi.URLParam(r, "key")
	if !isSafeCacheKey(key) {
		writeError(w, http.StatusBadRequest, "invalid key")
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

func (s *Server) handlePublicShareSubtitle(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	subPath := r.URL.Query().Get("path")
	if !sh.IsDir {
		// Allow only sidecar subtitle tracks discovered for the shared video (same folder or subtitle subfolder).
		videoAbs, cleanVideo, verr := filgerfs.ResolveSafePath(m.RootPath, sh.RelPath, m.FollowSymlinks)
		if verr != nil {
			writeError(w, mapFSError(verr), verr.Error())
			return
		}
		tracks := media.DiscoverSidecarSubtitles(videoAbs, cleanVideo)
		cleanRequested := path.Clean("/" + strings.TrimPrefix(subPath, "/"))
		matchedRel := ""
		for _, tr := range tracks {
			if path.Clean("/"+strings.TrimPrefix(tr.RelPath, "/")) == cleanRequested {
				matchedRel = tr.RelPath
				break
			}
		}
		if matchedRel == "" {
			writeError(w, http.StatusNotFound, "subtitle file unavailable")
			return
		}
		subAbs, _, serr := filgerfs.ResolveSafePath(m.RootPath, matchedRel, m.FollowSymlinks)
		if serr != nil {
			writeError(w, mapFSError(serr), serr.Error())
			return
		}
		serveSubtitle(w, r, subAbs)
		return
	}
	absPath, _, err := s.resolveShareTargetPath(m, sh, subPath)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	serveSubtitle(w, r, absPath)
}

func (s *Server) handlePublicShareFont(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	fontPath := r.URL.Query().Get("path")
	if !sh.IsDir {
		// Allow only font files discovered for the shared video (within the shared video's folder/subfolders).
		videoAbs, cleanVideo, verr := filgerfs.ResolveSafePath(m.RootPath, sh.RelPath, m.FollowSymlinks)
		if verr != nil {
			writeError(w, mapFSError(verr), verr.Error())
			return
		}
		tracks := media.DiscoverSidecarSubtitles(videoAbs, cleanVideo)
		fonts := media.DiscoverSubtitleFonts(videoAbs, cleanVideo, filepath.Dir(videoAbs), tracks, nil)
		cleanRequested := path.Clean("/" + strings.TrimPrefix(fontPath, "/"))
		matchedRel := ""
		for _, f := range fonts {
			if path.Clean("/"+strings.TrimPrefix(f.RelPath, "/")) == cleanRequested {
				matchedRel = f.RelPath
				break
			}
		}
		if matchedRel == "" {
			writeError(w, http.StatusNotFound, "font file unavailable")
			return
		}
		fontAbs, _, ferr := filgerfs.ResolveSafePath(m.RootPath, matchedRel, m.FollowSymlinks)
		if ferr != nil {
			writeError(w, mapFSError(ferr), ferr.Error())
			return
		}
		serveFont(w, r, fontAbs)
		return
	}
	absPath, _, err := s.resolveShareTargetPath(m, sh, fontPath)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	serveFont(w, r, absPath)
}

func (s *Server) handlePublicShareHLSPlaylist(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	absPath, cleanSub, err := s.resolveShareTargetPath(m, sh, r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	info, err := s.transcode.InspectVideo(r.Context(), absPath, cleanSub)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	if !info.TranscodeAvailable {
		writeError(w, http.StatusServiceUnavailable, "transcoding unavailable")
		return
	}
	quality := chi.URLParam(r, "quality")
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

	playlist := media.GenerateVODPlaylist(info.Duration, url.Values{"path": {cleanSub}}.Encode())
	w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(playlist))
}

func (s *Server) handlePublicShareVideoStop(w http.ResponseWriter, r *http.Request) {
	_, _, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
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

func (s *Server) handlePublicShareArchiveList(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	var body struct {
		Path     string `json:"path"`
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	absPath, _, err := s.resolveShareTargetPath(m, sh, body.Path)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	serveArchiveList(w, r, absPath, body.Password)
}

func (s *Server) handlePublicShareArchiveEntry(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	var body struct {
		Path     string `json:"path"`
		Entry    string `json:"entry"`
		Password string `json:"password"`
		Mode     string `json:"mode"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	absPath, _, err := s.resolveShareTargetPath(m, sh, body.Path)
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	serveArchiveEntry(w, r, absPath, body.Entry, body.Password, body.Mode)
}

func (s *Server) handlePublicShareHLSSegment(w http.ResponseWriter, r *http.Request) {
	sh, m, code, err := s.resolvePublicShare(r, true)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	quality := chi.URLParam(r, "quality")
	segIdx, err := parseSegmentParam(chi.URLParam(r, "seg"))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid segment")
		return
	}
	absPath, cleanSub, err := s.resolveShareTargetPath(m, sh, r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, mapFSError(err), err.Error())
		return
	}
	info, err := s.transcode.InspectVideo(r.Context(), absPath, cleanSub)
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
