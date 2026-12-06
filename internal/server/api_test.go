package server_test

import (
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

func TestFullEndToEndAPIFlow(t *testing.T) {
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
	client := &http.Client{Jar: jar}

	doReq := func(method, urlPath string, body any, csrf string) *http.Response {
		var r io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			r = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, ts.URL+urlPath, r)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if csrf != "" {
			req.Header.Set("X-Filger-CSRF", csrf)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s %s failed: %v", method, urlPath, err)
		}
		return resp
	}

	// 1. Setup status -> needsSetup=true
	resp := doReq("GET", "/api/v1/auth/setup-status", nil, "")
	var st struct{ NeedsSetup bool `json:"needsSetup"` }
	_ = json.NewDecoder(resp.Body).Decode(&st)
	resp.Body.Close()
	if !st.NeedsSetup {
		t.Fatalf("expected needsSetup=true")
	}

	// 2. Initial admin setup
	resp = doReq("POST", "/api/v1/auth/setup", map[string]string{
		"username": "admin", "displayName": "Admin", "password": "AdminPassword123!",
	}, "")
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("setup failed: status=%d", resp.StatusCode)
	}
	var setupRes struct{ CSRFToken string `json:"csrfToken"` }
	_ = json.NewDecoder(resp.Body).Decode(&setupRes)
	resp.Body.Close()
	csrf := setupRes.CSRFToken

	// 3. CSRF enforcement check (missing header -> 403)
	resp = doReq("POST", "/api/v1/admin/mounts", map[string]any{
		"id": "vault", "name": "Vault", "rootPath": mountDir,
	}, "")
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 without CSRF token, got %d", resp.StatusCode)
	}

	// 4. Create mount with CSRF
	resp = doReq("POST", "/api/v1/admin/mounts", map[string]any{
		"id": "vault", "name": "Vault", "rootPath": mountDir,
	}, csrf)
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create mount failed: %d", resp.StatusCode)
	}

	// 5. Mkdir + Chunked Upload + HTTP Range check
	resp = doReq("POST", "/api/v1/fs/mkdir", map[string]string{"mount": "vault", "path": "/", "name": "docs"}, csrf)
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("mkdir failed: %d", resp.StatusCode)
	}

	content := "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	resp = doReq("POST", "/api/v1/fs/upload/init", map[string]any{
		"mount": "vault", "path": "/docs", "fileName": "hello.txt", "totalSize": len(content),
	}, csrf)
	var upInit struct{ Upload struct{ ID string `json:"id"` } `json:"upload"` }
	_ = json.NewDecoder(resp.Body).Decode(&upInit)
	resp.Body.Close()

	reqChunk, _ := http.NewRequest("PATCH", ts.URL+"/api/v1/fs/upload/"+upInit.Upload.ID, strings.NewReader(content))
	reqChunk.Header.Set("X-Filger-CSRF", csrf)
	reqChunk.Header.Set("X-Upload-Offset", "0")
	resp, _ = client.Do(reqChunk)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("chunk upload failed: %d", resp.StatusCode)
	}

	resp = doReq("POST", "/api/v1/fs/upload/"+upInit.Upload.ID+"/complete", map[string]any{}, csrf)
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("chunk complete failed: %d", resp.StatusCode)
	}

	// Range streaming check
	reqRange, _ := http.NewRequest("GET", ts.URL+"/api/v1/fs/raw?mount=vault&path=/docs/hello.txt", nil)
	reqRange.Header.Set("Range", "bytes=0-9")
	resp, _ = client.Do(reqRange)
	partial, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent || string(partial) != "0123456789" {
		t.Fatalf("expected 206 partial content '0123456789', got status=%d body=%q", resp.StatusCode, string(partial))
	}

	// Dangerous active HTML forced attachment + CSP sandbox
	_ = os.WriteFile(filepath.Join(mountDir, "xss.html"), []byte("<script>alert(1)</script>"), 0o644)
	resp = doReq("GET", "/api/v1/fs/raw?mount=vault&path=/xss.html", nil, "")
	disp := resp.Header.Get("Content-Disposition")
	csp := resp.Header.Get("Content-Security-Policy")
	resp.Body.Close()
	if !strings.Contains(disp, "attachment") || csp != "sandbox" {
		t.Fatalf("expected attachment + CSP sandbox for .html, got disp=%q csp=%q", disp, csp)
	}

	// 6. Trash move & restore
	resp = doReq("POST", "/api/v1/trash/move", map[string]any{"mount": "vault", "paths": []string{"/docs/hello.txt"}}, csrf)
	var trRes struct{ Items []struct{ ID string `json:"id"` } `json:"items"` }
	_ = json.NewDecoder(resp.Body).Decode(&trRes)
	resp.Body.Close()
	if len(trRes.Items) != 1 {
		t.Fatalf("expected 1 trashed item")
	}
	resp = doReq("POST", "/api/v1/trash/restore", map[string]any{"ids": []string{trRes.Items[0].ID}}, csrf)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("trash restore failed: %d", resp.StatusCode)
	}

	// 7. Password-protected Public Share link
	resp = doReq("POST", "/api/v1/shares", map[string]any{
		"mount": "vault", "path": "/docs", "label": "Shared Docs", "password": "SharePass123", "expiresHours": 24,
	}, csrf)
	var shRes struct{ Share struct{ Token string `json:"token"` } `json:"share"` }
	_ = json.NewDecoder(resp.Body).Decode(&shRes)
	resp.Body.Close()

	// Unauthenticated guest client
	guestJar, _ := cookiejar.New(nil)
	guest := &http.Client{Jar: guestJar}

	gResp, _ := guest.Get(ts.URL + "/api/v1/public/shares/" + shRes.Share.Token + "/list")
	gResp.Body.Close()
	if gResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 before share password unlock, got %d", gResp.StatusCode)
	}

	unlockBody, _ := json.Marshal(map[string]string{"password": "SharePass123"})
	gResp, _ = guest.Post(ts.URL+"/api/v1/public/shares/"+shRes.Share.Token+"/unlock", "application/json", bytes.NewReader(unlockBody))
	gResp.Body.Close()
	if gResp.StatusCode != http.StatusOK {
		t.Fatalf("share unlock failed: %d", gResp.StatusCode)
	}

	gResp, _ = guest.Get(ts.URL + "/api/v1/public/shares/" + shRes.Share.Token + "/list")
	gRaw, _ := io.ReadAll(gResp.Body)
	gResp.Body.Close()
	if gResp.StatusCode != http.StatusOK || !strings.Contains(string(gRaw), "hello.txt") {
		t.Fatalf("expected hello.txt in unlocked share list, status=%d body=%s", gResp.StatusCode, string(gRaw))
	}

	// 8. Network info & Audit logs check
	resp = doReq("GET", "/api/v1/admin/audit-logs", nil, "")
	var auditRes struct{ Total int `json:"total"` }
	_ = json.NewDecoder(resp.Body).Decode(&auditRes)
	resp.Body.Close()
	if auditRes.Total < 5 {
		t.Fatalf("expected >=5 audit log entries, got %d", auditRes.Total)
	}
}
