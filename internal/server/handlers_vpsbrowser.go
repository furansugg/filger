package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/filger/filger/internal/audit"
	"github.com/filger/filger/internal/auth"
	"github.com/filger/filger/internal/downloader"
	"github.com/filger/filger/internal/vpsbrowser"
)

func mapVPSBrowserError(err error) int {
	switch {
	case errors.Is(err, vpsbrowser.ErrBrowserMissing):
		return http.StatusServiceUnavailable
	case errors.Is(err, vpsbrowser.ErrNoActiveSession):
		return http.StatusNotFound
	case errors.Is(err, vpsbrowser.ErrSessionBusy):
		return http.StatusConflict
	case errors.Is(err, vpsbrowser.ErrItemNotFound):
		return http.StatusNotFound
	case errors.Is(err, downloader.ErrInvalidURL):
		return http.StatusBadRequest
	case errors.Is(err, downloader.ErrBlockedAddress):
		return http.StatusForbidden
	default:
		return http.StatusBadRequest
	}
}

func (s *Server) userCanUseVPSBrowser(ctx context.Context, u *auth.User) bool {
	ok, err := s.auth.HasAnyWriteAccess(ctx, u)
	return err == nil && ok
}

func (s *Server) handleVPSBrowserStatus(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if !s.userCanUseVPSBrowser(r.Context(), u) {
		writeError(w, http.StatusForbidden, "write permission on at least one mount is required to use VPS Browser")
		return
	}
	st := s.vpsBrowser.Status(u.ID, u.Role == "admin")
	writeJSON(w, http.StatusOK, map[string]any{"status": st})
}

func (s *Server) handleVPSBrowserStart(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if !s.userCanUseVPSBrowser(r.Context(), u) {
		writeError(w, http.StatusForbidden, "write permission on at least one mount is required to use VPS Browser")
		return
	}

	var body struct {
		URL         string `json:"url"`
		BlockPopups *bool  `json:"blockPopups"`
	}
	if err := decodeJSON(r, &body); err != nil && !strings.Contains(err.Error(), "empty request body") {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	blockPopups := true
	if body.BlockPopups != nil {
		blockPopups = *body.BlockPopups
	}

	sessInfo, err := s.vpsBrowser.Start(r.Context(), u.ID, u.Role == "admin", body.URL, blockPopups)
	if err != nil {
		writeError(w, mapVPSBrowserError(err), err.Error())
		return
	}

	s.audit.Log(r.Context(), audit.Entry{
		UserID:    u.ID,
		Username:  u.Username,
		IPAddress: s.clientIP(r),
		Action:    "vps_browser_start",
		Status:    "ok",
		Details:   body.URL,
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"session": sessInfo,
		"status":  s.vpsBrowser.Status(u.ID, u.Role == "admin"),
	})
}

func (s *Server) handleVPSBrowserStop(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if err := s.vpsBrowser.Stop(u.ID, u.Role == "admin"); err != nil {
		writeError(w, mapVPSBrowserError(err), err.Error())
		return
	}
	s.audit.Log(r.Context(), audit.Entry{
		UserID:    u.ID,
		Username:  u.Username,
		IPAddress: s.clientIP(r),
		Action:    "vps_browser_stop",
		Status:    "ok",
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleVPSBrowserNavigate(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	var body struct {
		URL    string `json:"url"`
		Action string `json:"action"` // "" | "back" | "forward" | "reload"
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := s.vpsBrowser.Navigate(r.Context(), u.ID, u.Role == "admin", body.URL, body.Action)
	if err != nil {
		writeError(w, mapVPSBrowserError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": info})
}

func (s *Server) handleVPSBrowserInput(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	var ev vpsbrowser.InputEvent
	if err := decodeJSON(r, &ev); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.vpsBrowser.DispatchInput(r.Context(), u.ID, u.Role == "admin", ev); err != nil {
		writeError(w, mapVPSBrowserError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleVPSBrowserSettings(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	var body struct {
		BlockPopups bool `json:"blockPopups"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	info, err := s.vpsBrowser.SetBlockPopups(u.ID, u.Role == "admin", body.BlockPopups)
	if err != nil {
		writeError(w, mapVPSBrowserError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": info})
}

func (s *Server) handleVPSBrowserClearMedia(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if err := s.vpsBrowser.ClearMedia(u.ID, u.Role == "admin"); err != nil {
		writeError(w, mapVPSBrowserError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleVPSBrowserFrame(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	var since uint64
	if raw := strings.TrimSpace(r.URL.Query().Get("since")); raw != "" {
		if n, err := strconv.ParseUint(raw, 10, 64); err == nil {
			since = n
		}
	}

	data, seq, _, err := s.vpsBrowser.WaitFrame(r.Context(), u.ID, u.Role == "admin", since, 1200*time.Millisecond)
	if err != nil {
		writeError(w, mapVPSBrowserError(err), err.Error())
		return
	}

	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("X-Frame-Seq", strconv.FormatUint(seq, 10))
	if len(data) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Server) handleVPSBrowserMedia(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	info, items, err := s.vpsBrowser.SnapshotMedia(u.ID, u.Role == "admin")
	if err != nil {
		writeError(w, mapVPSBrowserError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"session": info,
		"items":   items,
	})
}

func (s *Server) handleVPSBrowserDownload(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ItemID         string   `json:"itemId"`
		Mount          string   `json:"mount"`
		TargetDir      string   `json:"targetDir"`
		Filename       string   `json:"filename"`
		Engine         string   `json:"engine"`
		Quality        string   `json:"quality"`
		IncludeCookies bool     `json:"includeCookies"`
		SubtitleIDs    []string `json:"subtitleIds"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	targetDir := strings.TrimSpace(body.TargetDir)
	if targetDir == "" {
		targetDir = "/"
	}

	m, ps, code, err := s.resolveMountAndPerm(r, body.Mount, targetDir)
	if err != nil {
		writeError(w, code, err.Error())
		return
	}
	if !ps.Write {
		writeError(w, http.StatusForbidden, "write permission denied on destination folder")
		return
	}

	u := currentUser(r)
	item, headers, subs, err := s.vpsBrowser.PrepareDownload(
		r.Context(),
		u.ID,
		u.Role == "admin",
		body.ItemID,
		body.SubtitleIDs,
		body.IncludeCookies,
	)
	if err != nil {
		writeError(w, mapVPSBrowserError(err), err.Error())
		return
	}

	engine := strings.TrimSpace(body.Engine)
	if engine == "" {
		engine = item.Engine
	}
	filename := strings.TrimSpace(body.Filename)
	if filename == "" {
		filename = item.SuggestedName
	}

	task, err := s.downloads.Enqueue(r.Context(), downloader.EnqueueRequest{
		UserID:          u.ID,
		MountID:         m.ID,
		MountRoot:       m.RootPath,
		MountName:       m.Name,
		FollowSymlinks:  m.FollowSymlinks,
		TargetDir:       targetDir,
		URL:             item.URL,
		Engine:          engine,
		Filename:        filename,
		Quality:         body.Quality,
		SubtitleTargets: subs,
		Headers:         headers,
	})
	if err != nil {
		writeError(w, mapDownloadError(err), err.Error())
		return
	}

	s.audit.Log(r.Context(), audit.Entry{
		UserID:     u.ID,
		Username:   u.Username,
		IPAddress:  s.clientIP(r),
		Action:     "download_start",
		MountID:    m.ID,
		TargetPath: targetDir,
		Details:    "vps-browser: " + item.URL,
	})

	writeJSON(w, http.StatusAccepted, map[string]any{
		"download":  task,
		"downloads": []*downloader.Task{task},
	})
}
