package downloader

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const defaultYtdlpReleaseBaseURL = "https://github.com/yt-dlp/yt-dlp/releases/latest/download"

// ytdlpReleaseAsset resolves the official standalone (zero-Python) yt-dlp binary asset
// for the host OS and CPU architecture.
func ytdlpReleaseAsset(goos, goarch string) (assetName, localName string, err error) {
	switch goos {
	case "windows":
		switch goarch {
		case "amd64":
			return "yt-dlp.exe", "yt-dlp.exe", nil
		case "arm64":
			return "yt-dlp_arm64.exe", "yt-dlp.exe", nil
		case "386":
			return "yt-dlp_x86.exe", "yt-dlp.exe", nil
		}
	case "linux":
		switch goarch {
		case "amd64":
			return "yt-dlp_linux", "yt-dlp", nil
		case "arm64":
			return "yt-dlp_linux_aarch64", "yt-dlp", nil
		}
	case "darwin":
		return "yt-dlp_macos", "yt-dlp", nil
	}
	return "", "", fmt.Errorf("unsupported platform for standalone yt-dlp binary: %s/%s", goos, goarch)
}

func parseSHA256Sums(raw, targetAsset string) (string, error) {
	scanner := bufio.NewScanner(strings.NewReader(raw))
	for scanner.Scan() {
		fields := strings.Fields(strings.TrimSpace(scanner.Text()))
		if len(fields) < 2 {
			continue
		}
		hash := strings.ToLower(fields[0])
		name := strings.TrimPrefix(fields[1], "*")
		if name == targetAsset && len(hash) == 64 {
			return hash, nil
		}
	}
	return "", fmt.Errorf("checksum entry for %q not found in SHA2-256SUMS", targetAsset)
}

// InstallOrUpdateYtdlp downloads the official standalone yt-dlp release binary for this OS/arch,
// verifies its SHA-256 digest against official SHA2-256SUMS, installs it atomically into
// <dataDir>/bin/yt-dlp[.exe], and hot-activates it without restarting Filger.
func (m *Manager) InstallOrUpdateYtdlp(ctx context.Context) (StatusInfo, error) {
	if !m.cfg.Enabled {
		return m.Status(), ErrDisabled
	}

	m.installMu.Lock()
	defer m.installMu.Unlock()

	binDir := m.cfg.ManagedBinDir
	if binDir == "" {
		binDir = filepath.Join(filepath.Dir(m.cfg.StagingDir), "bin")
	}
	if err := os.MkdirAll(binDir, 0o750); err != nil {
		return m.Status(), fmt.Errorf("create managed bin dir: %w", err)
	}

	assetName, localName, err := ytdlpReleaseAsset(runtime.GOOS, runtime.GOARCH)
	if err != nil {
		return m.Status(), err
	}

	baseURL := strings.TrimRight(m.ytdlpReleaseBaseURL, "/")
	if baseURL == "" {
		baseURL = defaultYtdlpReleaseBaseURL
	}

	client := NewSafeHTTPClient(m.cfg.AllowPrivateIPs, 5*time.Minute)

	// 1. Fetch official SHA2-256SUMS manifest.
	sumsURL := baseURL + "/SHA2-256SUMS"
	sumsReq, err := http.NewRequestWithContext(ctx, http.MethodGet, sumsURL, nil)
	if err != nil {
		return m.Status(), err
	}
	sumsReq.Header.Set("User-Agent", "FilgerDownloader/1.0")
	sumsResp, err := client.Do(sumsReq)
	if err != nil {
		return m.Status(), fmt.Errorf("fetch yt-dlp SHA2-256SUMS: %w", err)
	}
	sumsBody, rerr := io.ReadAll(io.LimitReader(sumsResp.Body, 256*1024))
	_ = sumsResp.Body.Close()
	if rerr != nil {
		return m.Status(), fmt.Errorf("read SHA2-256SUMS: %w", rerr)
	}
	if sumsResp.StatusCode != http.StatusOK {
		return m.Status(), fmt.Errorf("fetch SHA2-256SUMS returned HTTP %d", sumsResp.StatusCode)
	}

	expectedSHA, err := parseSHA256Sums(string(sumsBody), assetName)
	if err != nil {
		return m.Status(), err
	}

	// 2. Download standalone binary to temporary path while hashing simultaneously.
	binURL := baseURL + "/" + assetName
	binReq, err := http.NewRequestWithContext(ctx, http.MethodGet, binURL, nil)
	if err != nil {
		return m.Status(), err
	}
	binReq.Header.Set("User-Agent", "FilgerDownloader/1.0")
	binResp, err := client.Do(binReq)
	if err != nil {
		return m.Status(), fmt.Errorf("download %s: %w", assetName, err)
	}
	defer binResp.Body.Close()
	if binResp.StatusCode != http.StatusOK {
		return m.Status(), fmt.Errorf("download %s returned HTTP %d", assetName, binResp.StatusCode)
	}

	finalPath := filepath.Join(binDir, localName)
	tmpPath := finalPath + ".tmp"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return m.Status(), fmt.Errorf("create temp binary: %w", err)
	}

	hasher := sha256.New()
	const maxBinaryBytes = 120 * 1024 * 1024 // 120 MB safety cap
	n, cerr := io.Copy(io.MultiWriter(f, hasher), io.LimitReader(binResp.Body, maxBinaryBytes+1))
	closeErr := f.Close()
	if cerr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		if cerr != nil {
			return m.Status(), fmt.Errorf("write %s: %w", assetName, cerr)
		}
		return m.Status(), fmt.Errorf("close temp binary: %w", closeErr)
	}
	if n == 0 || n > maxBinaryBytes {
		_ = os.Remove(tmpPath)
		return m.Status(), errors.New("downloaded yt-dlp binary size out of expected bounds")
	}

	actualSHA := hex.EncodeToString(hasher.Sum(nil))
	if actualSHA != expectedSHA {
		_ = os.Remove(tmpPath)
		return m.Status(), fmt.Errorf("yt-dlp SHA-256 verification failed (expected %s, got %s)", expectedSHA[:12], actualSHA[:12])
	}

	if runtime.GOOS != "windows" {
		_ = os.Chmod(tmpPath, 0o755)
	}

	// Replace atomically (Windows requires removing existing destination before Rename).
	if err := os.Rename(tmpPath, finalPath); err != nil {
		_ = os.Remove(finalPath)
		if err2 := os.Rename(tmpPath, finalPath); err2 != nil {
			_ = os.Remove(tmpPath)
			return m.Status(), fmt.Errorf("install yt-dlp binary: %w", err2)
		}
	}

	// Verify execution and grab version string (unless running synthetic test stub).
	ver := detectBinaryVersion(finalPath, "--version")

	m.mu.Lock()
	m.ytdlpPath = finalPath
	m.ytdlpVersion = ver
	m.ytdlpManaged = true
	m.mu.Unlock()

	return m.Status(), nil
}
