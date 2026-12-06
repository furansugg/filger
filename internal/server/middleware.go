package server

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/filger/filger/internal/auth"
)

const (
	sessionCookieName = "filger_session"
	csrfCookieName    = "filger_csrf"
	csrfHeaderName    = "X-Filger-CSRF"
)

type ctxKey int

const (
	ctxUserKey ctxKey = iota + 1
	ctxSessionKey
	ctxTokenKey
)

func isExtensionOrigin(origin string) bool {
	origin = strings.TrimSpace(origin)
	return strings.HasPrefix(origin, "chrome-extension://") ||
		strings.HasPrefix(origin, "moz-extension://") ||
		strings.HasPrefix(origin, "safari-web-extension://")
}

func (s *Server) extensionCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if strings.HasPrefix(r.URL.Path, "/api/") && isExtensionOrigin(origin) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Max-Age", "600")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Referrer-Policy", "same-origin")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Support Personal API Tokens via Authorization: Bearer flg_...
		if authHdr := strings.TrimSpace(r.Header.Get("Authorization")); len(authHdr) > 7 && strings.EqualFold(authHdr[:7], "Bearer ") {
			rawToken := strings.TrimSpace(authHdr[7:])
			user, tok, err := s.auth.ValidateAPIToken(r.Context(), rawToken)
			if err != nil {
				if errors.Is(err, auth.ErrUserDisabled) {
					writeError(w, http.StatusForbidden, "user account is disabled")
					return
				}
				writeError(w, http.StatusUnauthorized, "invalid API token")
				return
			}
			ctx := context.WithValue(r.Context(), ctxUserKey, user)
			ctx = context.WithValue(ctx, ctxTokenKey, tok)
			next.ServeHTTP(w, r.WithContext(ctx))
			return
		}

		cookie, err := r.Cookie(sessionCookieName)
		if err != nil || strings.TrimSpace(cookie.Value) == "" {
			writeError(w, http.StatusUnauthorized, "authentication required")
			return
		}
		user, sess, err := s.auth.ValidateSession(r.Context(), cookie.Value)
		if err != nil {
			s.clearAuthCookies(w, r)
			writeError(w, http.StatusUnauthorized, "session invalid or expired")
			return
		}

		// Enforce CSRF token on all state-changing HTTP methods.
		switch r.Method {
		case http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
			hdr := strings.TrimSpace(r.Header.Get(csrfHeaderName))
			if hdr == "" || subtle.ConstantTimeCompare([]byte(hdr), []byte(sess.CSRFToken)) != 1 {
				writeError(w, http.StatusForbidden, "missing or invalid CSRF token")
				return
			}
		}

		ctx := context.WithValue(r.Context(), ctxUserKey, user)
		ctx = context.WithValue(ctx, ctxSessionKey, sess)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *Server) requireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := currentUser(r)
		if u == nil || u.Role != "admin" {
			writeError(w, http.StatusForbidden, "admin privileges required")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func currentUser(r *http.Request) *auth.User {
	u, _ := r.Context().Value(ctxUserKey).(*auth.User)
	return u
}

func currentSession(r *http.Request) *auth.Session {
	sess, _ := r.Context().Value(ctxSessionKey).(*auth.Session)
	return sess
}

func currentAPIToken(r *http.Request) *auth.APIToken {
	tok, _ := r.Context().Value(ctxTokenKey).(*auth.APIToken)
	return tok
}

func (s *Server) isTrustedProxy(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	if ip == nil {
		return false
	}
	if _, ok := s.trustedIPs[ip.String()]; ok {
		return true
	}
	for _, cidr := range s.trustedCIDRs {
		if cidr.Contains(ip) {
			return true
		}
	}
	return false
}

func (s *Server) clientIP(r *http.Request) string {
	remoteHost, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		remoteHost = r.RemoteAddr
	}
	if s.isTrustedProxy(r.RemoteAddr) {
		if cf := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); cf != "" {
			return cf
		}
		if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
			parts := strings.Split(xff, ",")
			if ip := strings.TrimSpace(parts[0]); ip != "" {
				return ip
			}
		}
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			return xri
		}
	}
	return remoteHost
}

func (s *Server) isHTTPS(r *http.Request) bool {
	if s.cfg.Security.SecureCookiesOverride != nil {
		return *s.cfg.Security.SecureCookiesOverride
	}
	if r.TLS != nil {
		return true
	}
	if s.isTrustedProxy(r.RemoteAddr) {
		proto := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")))
		if proto == "https" {
			return true
		}
	}
	return false
}

func (s *Server) setAuthCookies(w http.ResponseWriter, r *http.Request, sess *auth.Session) {
	secure := s.isHTTPS(r)
	exp, err := time.Parse(time.RFC3339, sess.ExpiresAt)
	if err != nil {
		exp = time.Now().UTC().Add(7 * 24 * time.Hour)
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    sess.Token,
		Path:     "/",
		Expires:  exp,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     csrfCookieName,
		Value:    sess.CSRFToken,
		Path:     "/",
		Expires:  exp,
		HttpOnly: false,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) clearAuthCookies(w http.ResponseWriter, r *http.Request) {
	secure := s.isHTTPS(r)
	for _, name := range []string{sessionCookieName, csrfCookieName} {
		http.SetCookie(w, &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			MaxAge:   -1,
			HttpOnly: name == sessionCookieName,
			Secure:   secure,
			SameSite: http.SameSiteLaxMode,
		})
	}
}

func (s *Server) signShareCookie(shareID string) string {
	mac := hmac.New(sha256.New, s.shareHMACKey)
	mac.Write([]byte("share:" + shareID))
	return hex.EncodeToString(mac.Sum(nil))
}

func (s *Server) verifyShareCookie(r *http.Request, shareID string) bool {
	c, err := r.Cookie("filger_share_" + shareID)
	if err != nil || c.Value == "" {
		return false
	}
	expected := s.signShareCookie(shareID)
	return subtle.ConstantTimeCompare([]byte(c.Value), []byte(expected)) == 1
}

func (s *Server) handleSPA(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeError(w, http.StatusNotFound, "api endpoint not found")
		return
	}
	clean := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if clean == "" {
		clean = "index.html"
	}

	if f, err := s.webFS.Open(clean); err == nil {
		defer f.Close()
		if st, serr := f.Stat(); serr == nil && !st.IsDir() {
			if strings.HasPrefix(clean, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else if clean == "index.html" {
				w.Header().Set("Cache-Control", "no-cache")
			}
			if rs, ok := f.(io.ReadSeeker); ok {
				http.ServeContent(w, r, st.Name(), st.ModTime(), rs)
				return
			}
		}
	}

	// SPA client-side routing fallback to index.html.
	indexBytes, err := fs.ReadFile(s.webFS, "index.html")
	if err != nil {
		http.Error(w, "Filger frontend bundle not built yet", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(indexBytes)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"error": msg})
}

func decodeJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 2*1024*1024))
	if err := dec.Decode(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return errors.New("empty request body")
		}
		return err
	}
	return nil
}
