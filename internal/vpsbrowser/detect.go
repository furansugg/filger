package vpsbrowser

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// DetectBrowser locates a Chromium-based browser binary suitable for headless CDP control.
func DetectBrowser(configuredPath string) (binPath string, friendlyName string) {
	if p := strings.TrimSpace(configuredPath); p != "" {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p, browserDisplayName(p)
		}
		if found, err := exec.LookPath(p); err == nil {
			return found, browserDisplayName(found)
		}
	}

	var pathNames []string
	var absPaths []string

	switch runtime.GOOS {
	case "windows":
		pathNames = []string{"chrome.exe", "msedge.exe", "brave.exe", "chromium.exe"}
		pf := os.Getenv("ProgramFiles")
		pf86 := os.Getenv("ProgramFiles(x86)")
		localApp := os.Getenv("LOCALAPPDATA")
		for _, base := range []string{pf, pf86, localApp} {
			if base == "" {
				continue
			}
			absPaths = append(absPaths,
				filepath.Join(base, "Google", "Chrome", "Application", "chrome.exe"),
				filepath.Join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
				filepath.Join(base, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
				filepath.Join(base, "Chromium", "Application", "chrome.exe"),
			)
		}
	case "darwin":
		pathNames = []string{"chromium", "google-chrome"}
		absPaths = []string{
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/Chromium.app/Contents/MacOS/Chromium",
			"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		}
	default:
		// Linux / BSD VPS
		pathNames = []string{
			"chromium",
			"chromium-browser",
			"google-chrome",
			"google-chrome-stable",
			"brave-browser",
			"microsoft-edge",
		}
		absPaths = []string{
			"/usr/bin/chromium",
			"/usr/bin/chromium-browser",
			"/usr/bin/google-chrome",
			"/usr/bin/google-chrome-stable",
			"/snap/bin/chromium",
			"/usr/bin/brave-browser",
			"/usr/bin/microsoft-edge",
			"/usr/local/bin/chromium",
		}
	}

	for _, name := range pathNames {
		if found, err := exec.LookPath(name); err == nil {
			return found, browserDisplayName(found)
		}
	}
	for _, p := range absPaths {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p, browserDisplayName(p)
		}
	}
	return "", ""
}

func browserDisplayName(binPath string) string {
	low := strings.ToLower(filepath.Base(binPath))
	switch {
	case strings.Contains(low, "brave"):
		return "Brave"
	case strings.Contains(low, "edge") || strings.Contains(low, "msedge"):
		return "Microsoft Edge"
	case strings.Contains(low, "chromium"):
		return "Chromium"
	case strings.Contains(low, "chrome"):
		return "Google Chrome"
	default:
		return filepath.Base(binPath)
	}
}
