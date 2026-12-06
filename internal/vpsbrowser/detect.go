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
		// Linux / BSD VPS: prefer native ELF binaries over Ubuntu Snap shims
		// (Snap Chromium often fails under systemd NoNewPrivileges=true / ProtectSystem=strict).
		nativeCandidates := []string{
			"google-chrome-stable",
			"google-chrome",
			"chromium",
			"brave-browser",
			"microsoft-edge",
			"/usr/bin/google-chrome-stable",
			"/usr/bin/google-chrome",
			"/usr/bin/chromium",
			"/usr/bin/brave-browser",
			"/usr/bin/microsoft-edge",
			"/usr/local/bin/chromium",
		}
		var snapFallback string
		for _, cand := range nativeCandidates {
			p := resolveExecutable(cand)
			if p == "" {
				continue
			}
			if isSnapWrapper(p) {
				if snapFallback == "" {
					snapFallback = p
				}
				continue
			}
			return p, browserDisplayName(p)
		}
		for _, cand := range []string{"chromium-browser", "/usr/bin/chromium-browser", "/snap/bin/chromium"} {
			if p := resolveExecutable(cand); p != "" {
				return p, browserDisplayName(p)
			}
		}
		if snapFallback != "" {
			return snapFallback, browserDisplayName(snapFallback)
		}
		return "", ""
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

func resolveExecutable(nameOrPath string) string {
	if strings.ContainsRune(nameOrPath, os.PathSeparator) || strings.HasPrefix(nameOrPath, "/") {
		if st, err := os.Stat(nameOrPath); err == nil && !st.IsDir() {
			return nameOrPath
		}
		return ""
	}
	if found, err := exec.LookPath(nameOrPath); err == nil {
		return found
	}
	return ""
}

func isSnapWrapper(binPath string) bool {
	if strings.Contains(binPath, "/snap/") {
		return true
	}
	if target, err := filepath.EvalSymlinks(binPath); err == nil && strings.Contains(target, "/snap/") {
		return true
	}
	// Ubuntu's /usr/bin/chromium-browser is a small shell script invoking `snap run chromium`.
	f, err := os.Open(binPath)
	if err != nil {
		return false
	}
	defer f.Close()
	buf := make([]byte, 512)
	n, _ := f.Read(buf)
	head := string(buf[:n])
	return strings.HasPrefix(head, "#!") && strings.Contains(head, "snap")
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
