package server

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/filger/filger/internal/audit"
	"github.com/filger/filger/internal/auth"
)

func (s *Server) handleSetupStatus(w http.ResponseWriter, r *http.Request) {
	needs, err := s.auth.NeedsSetup(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check setup status")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"needsSetup": needs})
}

func (s *Server) handleInitialSetup(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username    string `json:"username"`
		DisplayName string `json:"displayName"`
		Password    string `json:"password"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	user, err := s.auth.InitialSetup(r.Context(), body.Username, body.DisplayName, body.Password)
	if err != nil {
		if errors.Is(err, auth.ErrAlreadyInitialized) {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ip := s.clientIP(r)
	sess, err := s.auth.CreateSession(r.Context(), user.ID, ip, r.UserAgent())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create session")
		return
	}

	s.setAuthCookies(w, r, sess)
	s.audit.Log(r.Context(), audit.Entry{
		UserID:    user.ID,
		Username:  user.Username,
		IPAddress: ip,
		Action:    "initial_setup",
		Status:    "ok",
		Details:   "first admin account created",
	})

	writeJSON(w, http.StatusCreated, map[string]any{
		"user":      user,
		"csrfToken": sess.CSRFToken,
	})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	ip := s.clientIP(r)
	if ok, retry := s.loginLimiter.Allow(ip); !ok {
		w.Header().Set("Retry-After", fmt.Sprintf("%d", int(retry.Seconds())))
		writeError(w, http.StatusTooManyRequests, fmt.Sprintf("too many login attempts; try again in %ds", int(retry.Seconds())))
		return
	}

	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	user, sess, err := s.auth.Authenticate(r.Context(), body.Username, body.Password, ip, r.UserAgent())
	if err != nil {
		s.loginLimiter.RecordFailure(ip)
		s.audit.Log(r.Context(), audit.Entry{
			Username:  strings.TrimSpace(body.Username),
			IPAddress: ip,
			Action:    "login_failed",
			Status:    "denied",
			Details:   err.Error(),
		})
		if errors.Is(err, auth.ErrUserDisabled) {
			writeError(w, http.StatusForbidden, err.Error())
			return
		}
		writeError(w, http.StatusUnauthorized, "invalid username or password")
		return
	}

	s.loginLimiter.Reset(ip)
	s.setAuthCookies(w, r, sess)
	s.audit.Log(r.Context(), audit.Entry{
		UserID:    user.ID,
		Username:  user.Username,
		IPAddress: ip,
		Action:    "login_success",
		Status:    "ok",
	})

	writeJSON(w, http.StatusOK, map[string]any{
		"user":      user,
		"csrfToken": sess.CSRFToken,
	})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	sess := currentSession(r)
	u := currentUser(r)
	if sess != nil {
		_ = s.auth.RevokeSession(r.Context(), sess.ID)
	}
	s.clearAuthCookies(w, r)
	if u != nil {
		s.audit.Log(r.Context(), audit.Entry{
			UserID:    u.ID,
			Username:  u.Username,
			IPAddress: s.clientIP(r),
			Action:    "logout",
			Status:    "ok",
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleLogoutAll(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	if u != nil {
		_ = s.auth.RevokeAllUserSessions(r.Context(), u.ID)
	}
	s.clearAuthCookies(w, r)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	sess := currentSession(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":      u,
		"csrfToken": sess.CSRFToken,
	})
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	var body struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := decodeJSON(r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.auth.ChangePassword(r.Context(), u.ID, body.CurrentPassword, body.NewPassword); err != nil {
		if errors.Is(err, auth.ErrInvalidCredentials) {
			writeError(w, http.StatusUnauthorized, "current password is incorrect")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.audit.Log(r.Context(), audit.Entry{
		UserID:    u.ID,
		Username:  u.Username,
		IPAddress: s.clientIP(r),
		Action:    "password_change",
		Status:    "ok",
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
