package server

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/filger/filger/extension"
	"github.com/filger/filger/internal/audit"
	"github.com/filger/filger/internal/downloader"
)

func mapDownloadError(err error) int {
	switch {
	case errors.Is(err, downloader.ErrDisabled):
		return http.StatusServiceUnavailable
	case errors.Is(err, downloader.ErrInvalidURL):
		return http.StatusBadRequest
	case errors.Is(err, downloader.ErrBlockedAddress):
		return http.StatusForbidden
	case errors.Is(err, downloader.ErrTaskNotFound):
		return http.StatusNotFound
	case errors.Is(err, downloader.ErrForbiddenTask):
		return http.StatusForbidden
	case errors.Is(err, downloader.ErrNotPausable), errors.Is(err, downloader.ErrNotResumable), errors.Is(err, downloader.ErrNotRetryable):
		return http.StatusConflict
	case errors.Is(err, downloader.ErrFileTooLarge):
		return http.StatusRequestEntityTooLarge
	case errors.Is(err, downloader.ErrEngineMissing):
		return http.StatusServiceUnavailable
	default:
		return http.StatusBadRequest
	}
}

func (s *Server) handleDownloadsStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status": s.downloads.Status(),
	})
}

func (s *Server) handleDownloadsInstallYtdlp(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if u.Role != "admin" {
		writeError(w, http.StatusForbidden, "administrator privileges required to install yt-dlp")
		return
	}
	st, err := s.downloads.InstallOrUpdateYtdlp(r.Context())
	if err != nil {
		s.audit.Log(r.Context(), audit.Entry{
			UserID:    u.ID,
			Username:  u.Username,
			IPAddress: s.clientIP(r),
			Action:    "downloader_install_ytdlp",
			Status:    "error",
			Details:   err.Error(),
		})
		writeError(w, mapDownloadError(err), err.Error())
		return
	}
	s.audit.Log(r.Context(), audit.Entry{
		UserID:    u.ID,
		Username:  u.Username,
		IPAddress: s.clientIP(r),
		Action:    "downloader_install_ytdlp",
		Status:    "ok",
		Details:   "yt-dlp " + st.YtdlpVersion,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"status": st,
	})
}

func (s *Server) handleDownloadsProbe(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL     string            `json:"url"`
		Headers map[string]string `json:"headers"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	res, err := s.downloads.ProbeURL(r.Context(), body.URL, body.Headers)
	if err != nil {
		writeError(w, mapDownloadError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"probe": res})
}

func (s *Server) handleDownloadsList(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	includeAll := u.Role == "admin" && r.URL.Query().Get("all") == "1"
	tasks, err := s.downloads.List(r.Context(), u.ID, includeAll)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"downloads": tasks,
		"status":    s.downloads.Status(),
	})
}

func (s *Server) handleDownloadsCreate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Mount           string                      `json:"mount"`
		TargetDir       string                      `json:"targetDir"`
		URL             string                      `json:"url"`
		URLs            []string                    `json:"urls"`
		Engine          string                      `json:"engine"`
		Filename        string                      `json:"filename"`
		Quality         string                      `json:"quality"`
		AudioOnly       bool                        `json:"audioOnly"`
		SubtitleLangs   string                      `json:"subtitleLangs"`
		SubtitleAuto    bool                        `json:"subtitleAuto"`
		SubtitleURL     string                      `json:"subtitleUrl"`
		SubtitleTargets []downloader.SubtitleTarget `json:"subtitleTargets"`
		Headers         map[string]string           `json:"headers"`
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

	var urls []string
	if strings.TrimSpace(body.URL) != "" {
		urls = append(urls, strings.TrimSpace(body.URL))
	}
	for _, u := range body.URLs {
		if trimmed := strings.TrimSpace(u); trimmed != "" {
			urls = append(urls, trimmed)
		}
	}
	if len(urls) == 0 {
		writeError(w, http.StatusBadRequest, "at least one URL is required")
		return
	}
	if len(urls) > 25 {
		writeError(w, http.StatusBadRequest, "maximum 25 URLs per batch")
		return
	}

	u := currentUser(r)
	ip := s.clientIP(r)
	created := make([]*downloader.Task, 0, len(urls))

	for idx, rawURL := range urls {
		fn := ""
		if len(urls) == 1 && idx == 0 {
			fn = body.Filename
		}
		task, err := s.downloads.Enqueue(r.Context(), downloader.EnqueueRequest{
			UserID:          u.ID,
			MountID:         m.ID,
			MountRoot:       m.RootPath,
			MountName:       m.Name,
			FollowSymlinks:  m.FollowSymlinks,
			TargetDir:       targetDir,
			URL:             rawURL,
			Engine:          body.Engine,
			Filename:        fn,
			Quality:         body.Quality,
			AudioOnly:       body.AudioOnly,
			SubtitleLangs:   body.SubtitleLangs,
			SubtitleAuto:    body.SubtitleAuto,
			SubtitleURL:     body.SubtitleURL,
			SubtitleTargets: body.SubtitleTargets,
			Headers:         body.Headers,
		})
		if err != nil {
			if len(created) == 0 {
				writeError(w, mapDownloadError(err), err.Error())
				return
			}
			continue
		}
		created = append(created, task)
		s.audit.Log(r.Context(), audit.Entry{
			UserID:     u.ID,
			Username:   u.Username,
			IPAddress:  ip,
			Action:     "download_start",
			MountID:    m.ID,
			TargetPath: targetDir,
			Details:    rawURL,
		})
	}

	resp := map[string]any{"downloads": created}
	if len(created) == 1 {
		resp["download"] = created[0]
	}
	writeJSON(w, http.StatusAccepted, resp)
}

func (s *Server) handleDownloadsPause(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	task, err := s.downloads.Pause(r.Context(), u.ID, u.Role == "admin", chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, mapDownloadError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"download": task})
}

func (s *Server) handleDownloadsResume(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	task, err := s.downloads.Resume(r.Context(), u.ID, u.Role == "admin", chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, mapDownloadError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"download": task})
}

func (s *Server) handleDownloadsCancel(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	task, err := s.downloads.Cancel(r.Context(), u.ID, u.Role == "admin", chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, mapDownloadError(err), err.Error())
		return
	}
	s.audit.Log(r.Context(), audit.Entry{
		UserID:     u.ID,
		Username:   u.Username,
		IPAddress:  s.clientIP(r),
		Action:     "download_canceled",
		MountID:    task.MountID,
		TargetPath: task.TargetDir,
		Details:    task.URL,
	})
	writeJSON(w, http.StatusOK, map[string]any{"download": task})
}

func (s *Server) handleDownloadsRetry(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	task, err := s.downloads.Retry(r.Context(), u.ID, u.Role == "admin", chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, mapDownloadError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"download": task})
}

func (s *Server) handleDownloadsDelete(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if err := s.downloads.Delete(r.Context(), u.ID, u.Role == "admin", chi.URLParam(r, "id")); err != nil {
		writeError(w, mapDownloadError(err), err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDownloadsClear(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	includeAll := u.Role == "admin" && r.URL.Query().Get("all") == "1"
	n, err := s.downloads.ClearFinished(r.Context(), u.ID, includeAll)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cleared": n})
}

func (s *Server) handleDownloadsExtensionZip(w http.ResponseWriter, r *http.Request) {
	browser := r.URL.Query().Get("browser")
	filename, data, err := extension.BuildZip(browser)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to package browser extension: "+err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filename))
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(data)))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}
