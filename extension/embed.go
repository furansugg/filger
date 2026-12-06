package extension

import (
	"archive/zip"
	"bytes"
	"embed"
	"fmt"
	"io/fs"
	"path"
	"strings"
)

//go:embed manifest.chromium.json manifest.firefox.json src
var bundleFS embed.FS

// BuildZip produces a ready-to-load browser extension ZIP package in memory for
// either "chromium" (Chrome, Edge, Brave, Opera, Vivaldi) or "firefox".
func BuildZip(browser string) (filename string, data []byte, err error) {
	b := strings.ToLower(strings.TrimSpace(browser))
	manifestSrc := "manifest.chromium.json"
	filename = "filger-extension-chromium.zip"
	if b == "firefox" || b == "gecko" {
		manifestSrc = "manifest.firefox.json"
		filename = "filger-extension-firefox.zip"
	}

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)

	manifestBytes, err := fs.ReadFile(bundleFS, manifestSrc)
	if err != nil {
		return "", nil, fmt.Errorf("read %s: %w", manifestSrc, err)
	}
	mw, err := zw.Create("manifest.json")
	if err != nil {
		return "", nil, err
	}
	if _, err := mw.Write(manifestBytes); err != nil {
		return "", nil, err
	}

	err = fs.WalkDir(bundleFS, "src", func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return walkErr
		}
		rel := strings.TrimPrefix(path.Clean(p), "src/")
		if rel == "" || rel == "src" {
			return nil
		}
		raw, rerr := fs.ReadFile(bundleFS, p)
		if rerr != nil {
			return rerr
		}
		w, cerr := zw.Create(rel)
		if cerr != nil {
			return cerr
		}
		_, werr := w.Write(raw)
		return werr
	})
	if err != nil {
		_ = zw.Close()
		return "", nil, err
	}
	if err := zw.Close(); err != nil {
		return "", nil, err
	}
	return filename, buf.Bytes(), nil
}
