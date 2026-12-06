package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/filger/filger/internal/audit"
	"github.com/filger/filger/internal/auth"
	filgerfs "github.com/filger/filger/internal/fs"
)

func (s *Server) handleAdminListMounts(w http.ResponseWriter, r *http.Request) {
	mounts, err := s.auth.ListAllMounts(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	out := make([]MountWithStats, 0, len(mounts))
	for _, m := range mounts {
		out = append(out, MountWithStats{
			Mount: m,
			Disk:  filgerfs.GetDiskStats(m.RootPath),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"mounts": out})
}

func (s *Server) handleAdminCreateMount(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID             string `json:"id"`
		Name           string `json:"name"`
		RootPath       string `json:"rootPath"`
		ReadOnly       bool   `json:"readOnly"`
		FollowSymlinks bool   `json:"followSymlinks"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	m, err := s.auth.CreateMount(r.Context(), body.ID, body.Name, body.RootPath, body.ReadOnly, body.FollowSymlinks)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "admin_mount_create", MountID: m.ID, TargetPath: m.RootPath,
	})
	writeJSON(w, http.StatusCreated, map[string]any{"mount": m})
}

func (s *Server) handleAdminUpdateMount(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		Name           *string `json:"name"`
		ReadOnly       *bool   `json:"readOnly"`
		FollowSymlinks *bool   `json:"followSymlinks"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	m, err := s.auth.UpdateMount(r.Context(), id, body.Name, body.ReadOnly, body.FollowSymlinks)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "admin_mount_update", MountID: m.ID,
	})
	writeJSON(w, http.StatusOK, map[string]any{"mount": m})
}

func (s *Server) handleAdminDeleteMount(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := s.auth.DeleteMount(r.Context(), id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "admin_mount_delete", MountID: id,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAdminListUsers(w http.ResponseWriter, r *http.Request) {
	users, err := s.auth.ListUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (s *Server) handleAdminCreateUser(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username    string `json:"username"`
		DisplayName string `json:"displayName"`
		Password    string `json:"password"`
		Role        string `json:"role"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.Role == "" {
		body.Role = "user"
	}
	created, err := s.auth.CreateUser(r.Context(), body.Username, body.DisplayName, body.Password, body.Role)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "admin_user_create", Details: "username=" + created.Username + " role=" + created.Role,
	})
	writeJSON(w, http.StatusCreated, map[string]any{"user": created})
}

func (s *Server) handleAdminUpdateUser(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body struct {
		DisplayName *string `json:"displayName"`
		Role        *string `json:"role"`
		Password    *string `json:"password"`
		IsActive    *bool   `json:"isActive"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	updated, err := s.auth.UpdateUser(r.Context(), id, body.DisplayName, body.Role, body.Password, body.IsActive)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "admin_user_update", Details: "user=" + updated.Username,
	})
	writeJSON(w, http.StatusOK, map[string]any{"user": updated})
}

func (s *Server) handleAdminDeleteUser(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	u := currentUser(r)
	if u.ID == id {
		writeError(w, http.StatusBadRequest, "cannot delete your own admin account")
		return
	}
	if err := s.auth.DeleteUser(r.Context(), id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "admin_user_delete", Details: "userId=" + id,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAdminListPermissions(w http.ResponseWriter, r *http.Request) {
	rules, err := s.auth.ListPermissions(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"permissions": rules})
}

func (s *Server) handleAdminUpsertPermission(w http.ResponseWriter, r *http.Request) {
	var body auth.PermissionRule
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if body.UserID == "" || body.MountID == "" {
		writeError(w, http.StatusBadRequest, "userId and mountId are required")
		return
	}
	rule, err := s.auth.UpsertPermission(r.Context(), body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	u := currentUser(r)
	s.audit.Log(r.Context(), audit.Entry{
		UserID: u.ID, Username: u.Username, IPAddress: s.clientIP(r),
		Action: "admin_permission_upsert", MountID: rule.MountID, TargetPath: rule.Subpath,
	})
	writeJSON(w, http.StatusOK, map[string]any{"permission": rule})
}

func (s *Server) handleAdminDeletePermission(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := s.auth.DeletePermission(r.Context(), id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAdminAuditLogs(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	items, total, err := s.audit.Query(r.Context(), audit.QueryFilter{
		Action:   r.URL.Query().Get("action"),
		Username: r.URL.Query().Get("username"),
		Limit:    limit,
		Offset:   offset,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"logs": items, "total": total})
}

func (s *Server) handleAdminNetworkInfo(w http.ResponseWriter, r *http.Request) {
	ffmpegReady, ffmpegVersion, activeEncoder := s.transcode.Status()
	tsInstalled, tsDNS := detectTailscale(r.Context())
	_, cfErr := exec.LookPath("cloudflared")

	bindAddr := fmt.Sprintf("%s:%d", s.cfg.Server.Host, s.cfg.Server.Port)
	localhostOnly := s.cfg.Server.Host == "127.0.0.1" || s.cfg.Server.Host == "localhost" || s.cfg.Server.Host == "::1"
	httpsActive := s.isHTTPS(r)

	detectedURL := s.cfg.Server.BaseURL
	if detectedURL == "" {
		scheme := "http"
		if httpsActive {
			scheme = "https"
		}
		if tsDNS != "" {
			detectedURL = "https://" + strings.TrimSuffix(tsDNS, ".")
		} else {
			detectedURL = fmt.Sprintf("%s://%s", scheme, r.Host)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"os":                  runtime.GOOS,
		"arch":                runtime.GOARCH,
		"bindAddress":         bindAddr,
		"localhostSafe":       localhostOnly,
		"httpsDetected":       httpsActive,
		"detectedUrl":         detectedURL,
		"trustedProxies":      s.cfg.Server.TrustedProxies,
		"maxUploadChunkMb":    s.cfg.Storage.MaxUploadChunkMB,
		"tailscaleInstalled":  tsInstalled,
		"tailscaleDns":        tsDNS,
		"cloudflaredInstalled": cfErr == nil,
		"media": map[string]any{
			"ffmpegReady":      ffmpegReady,
			"ffmpegVersion":    ffmpegVersion,
			"activeEncoder":    activeEncoder,
			"trickplayEnabled": s.cfg.Media.TrickplayEnabled && ffmpegReady,
			"sidecarSubtitles": s.cfg.Media.SidecarSubtitles,
		},
		"downloader": s.downloads.Status(),
		"commands": map[string]string{
			"tailscaleServe":  fmt.Sprintf("tailscale serve --bg %d", s.cfg.Server.Port),
			"tailscaleFunnel": fmt.Sprintf("tailscale funnel --bg %d", s.cfg.Server.Port),
			"cloudflared":     fmt.Sprintf("cloudflared tunnel --url http://127.0.0.1:%d", s.cfg.Server.Port),
		},
		"checklist": []map[string]any{
			{
				"id":     "bind",
				"label":  "Localhost-only bind behind HTTPS reverse proxy / tunnel",
				"passed": localhostOnly || httpsActive,
			},
			{
				"id":     "proxies",
				"label":  "Trusted proxy IP headers configured for audit & rate limiting",
				"passed": len(s.cfg.Server.TrustedProxies) > 0,
			},
			{
				"id":     "sandbox",
				"label":  "Sandboxed root resolver active (Path Traversal, Symlink, ADS & Zip Slip blocked)",
				"passed": true,
			},
			{
				"id":     "auth",
				"label":  "Argon2id hashing + revocable HttpOnly sessions + CSRF token enforcement",
				"passed": true,
			},
			{
				"id":     "chunked",
				"label":  fmt.Sprintf("Chunked %d MB upload enabled (compatible with Cloudflare Tunnel 100 MB cap)", s.cfg.Storage.MaxUploadChunkMB),
				"passed": s.cfg.Storage.MaxUploadChunkMB <= 64,
			},
		},
	})
}

func detectTailscale(ctx context.Context) (bool, string) {
	tsPath, err := exec.LookPath("tailscale")
	if err != nil {
		return false, ""
	}
	tctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(tctx, tsPath, "status", "--json").Output()
	if err != nil {
		return true, ""
	}
	var st struct {
		Self struct {
			DNSName string `json:"DNSName"`
		} `json:"Self"`
	}
	if json.Unmarshal(out, &st) == nil {
		return true, strings.TrimSuffix(st.Self.DNSName, ".")
	}
	return true, ""
}
