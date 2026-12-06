package server_test

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/filger/filger/internal/config"
	"github.com/filger/filger/internal/db"
	"github.com/filger/filger/internal/server"
)

func TestAPITokensExtensionCORSAndZipBundle(t *testing.T) {
	tmp := t.TempDir()
	mountDir := filepath.Join(tmp, "vault")
	_ = os.MkdirAll(mountDir, 0o755)

	cfg := config.Default()
	cfg.Storage.DataDir = filepath.Join(tmp, "data")
	cfg.Media.TranscodeEnabled = false
	cfg.Normalize()
	if err := cfg.EnsureDirs(); err != nil {
		t.Fatal(err)
	}

	database, err := db.Open(cfg.DBPath())
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()

	srv := server.New(cfg, database, nil)
	defer srv.Close()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	jar, _ := cookiejar.New(nil)
	sessionClient := &http.Client{Jar: jar}
	bearerClient := &http.Client{}

	// 1. Setup initial admin
	bodyBytes, _ := json.Marshal(map[string]string{
		"username": "admin", "displayName": "Admin", "password": "AdminPassword123!",
	})
	resp, err := sessionClient.Post(ts.URL+"/api/v1/auth/setup", "application/json", bytes.NewReader(bodyBytes))
	if err != nil {
		t.Fatal(err)
	}
	var setupRes struct {
		CSRFToken string `json:"csrfToken"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&setupRes)
	resp.Body.Close()
	csrf := setupRes.CSRFToken

	// 2. Create API Token via web session
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/auth/tokens", strings.NewReader(`{"name":"Chrome Grabber"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Filger-CSRF", csrf)
	resp, err = sessionClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusCreated {
		b, _ := io.ReadAll(resp.Body)
		t.Fatalf("expected 201 creating token, got %d: %s", resp.StatusCode, string(b))
	}
	var tokRes struct {
		Token struct {
			ID     string `json:"id"`
			Name   string `json:"name"`
			Prefix string `json:"prefix"`
		} `json:"token"`
		Secret string `json:"secret"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&tokRes)
	resp.Body.Close()

	if !strings.HasPrefix(tokRes.Secret, "flg_") || len(tokRes.Secret) < 30 {
		t.Fatalf("unexpected token secret format: %q", tokRes.Secret)
	}
	if tokRes.Token.Name != "Chrome Grabber" {
		t.Fatalf("unexpected token name: %q", tokRes.Token.Name)
	}

	// 3. Authenticate with Bearer token (no cookie, no CSRF needed) + Extension CORS check
	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/v1/auth/me", nil)
	req.Header.Set("Authorization", "Bearer "+tokRes.Secret)
	req.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
	resp, err = bearerClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for bearer /me, got %d", resp.StatusCode)
	}
	if got := resp.Header.Get("Access-Control-Allow-Origin"); got != "chrome-extension://abcdefghijklmnop" {
		t.Fatalf("expected extension CORS header, got %q", got)
	}
	var meRes struct {
		AuthType string `json:"authType"`
		User     struct {
			Username string `json:"username"`
		} `json:"user"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&meRes)
	resp.Body.Close()
	if meRes.AuthType != "token" || meRes.User.Username != "admin" {
		t.Fatalf("unexpected /me response: %+v", meRes)
	}

	// 4. Preflight OPTIONS from Firefox moz-extension:// allowed; arbitrary web origin NOT given CORS
	req, _ = http.NewRequest(http.MethodOptions, ts.URL+"/api/v1/downloads", nil)
	req.Header.Set("Origin", "moz-extension://1234-5678")
	resp, err = bearerClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent || resp.Header.Get("Access-Control-Allow-Origin") != "moz-extension://1234-5678" {
		t.Fatalf("expected 204 + CORS for moz-extension preflight, got %d / %q", resp.StatusCode, resp.Header.Get("Access-Control-Allow-Origin"))
	}

	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/v1/health", nil)
	req.Header.Set("Origin", "https://evil.example")
	resp, err = bearerClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if got := resp.Header.Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("expected NO CORS header for arbitrary web origin, got %q", got)
	}

	// 5. Security check: Bearer token cannot mint another API token (403)
	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/api/v1/auth/tokens", strings.NewReader(`{"name":"Escalated"}`))
	req.Header.Set("Authorization", "Bearer "+tokRes.Secret)
	req.Header.Set("Content-Type", "application/json")
	resp, err = bearerClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when creating token via Bearer auth, got %d", resp.StatusCode)
	}

	// 6. Download both Chromium and Firefox extension ZIPs and validate their manifests & files
	for _, tc := range []struct {
		query          string
		wantFilename   string
		wantInManifest string
	}{
		{"chromium", "filger-extension-chromium.zip", `"service_worker": "background.js"`},
		{"firefox", "filger-extension-firefox.zip", `"gecko"`},
	} {
		req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/v1/downloads/extension.zip?browser="+tc.query, nil)
		req.Header.Set("Authorization", "Bearer "+tokRes.Secret)
		resp, err = bearerClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		zipBytes, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("extension.zip?browser=%s failed: status=%d", tc.query, resp.StatusCode)
		}
		if !strings.Contains(resp.Header.Get("Content-Disposition"), tc.wantFilename) {
			t.Fatalf("expected filename %s in Content-Disposition, got %q", tc.wantFilename, resp.Header.Get("Content-Disposition"))
		}

		zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
		if err != nil {
			t.Fatalf("invalid zip for %s: %v", tc.query, err)
		}
		files := make(map[string]string)
		for _, f := range zr.File {
			rc, err := f.Open()
			if err != nil {
				t.Fatal(err)
			}
			raw, _ := io.ReadAll(rc)
			rc.Close()
			files[f.Name] = string(raw)
		}
		for _, reqFile := range []string{"manifest.json", "background.js", "content.js", "popup.html", "popup.css", "popup.js", "icons/icon128.png"} {
			if _, ok := files[reqFile]; !ok {
				t.Fatalf("extension zip (%s) missing required file %q", tc.query, reqFile)
			}
		}
		if !strings.Contains(files["manifest.json"], tc.wantInManifest) {
			t.Fatalf("extension zip (%s) manifest.json missing %s", tc.query, tc.wantInManifest)
		}
	}

	// 7. Revoke token via web session -> Bearer immediately rejected (401)
	req, _ = http.NewRequest(http.MethodDelete, ts.URL+"/api/v1/auth/tokens/"+tokRes.Token.ID, nil)
	req.Header.Set("X-Filger-CSRF", csrf)
	resp, err = sessionClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 revoking token, got %d", resp.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/v1/auth/me", nil)
	req.Header.Set("Authorization", "Bearer "+tokRes.Secret)
	resp, err = bearerClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after revoking token, got %d", resp.StatusCode)
	}
}
