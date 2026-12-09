package vpsbrowser

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/filger/filger/internal/downloader"
)

const (
	ViewportWidth  = 1280
	ViewportHeight = 720

	defaultIdleTimeout = 5 * time.Minute
	maxSessionLifetime = 30 * time.Minute
	maxCapturedItems   = 100
	maxReqMetaEntries  = 500
)

var (
	ErrBrowserMissing = errors.New("no Chromium/Chrome/Edge browser found on server (install chromium or google-chrome)")
	ErrNoActiveSession = errors.New("no active VPS browser session")
	ErrSessionBusy     = errors.New("another user currently has an active VPS browser session")
	ErrItemNotFound    = errors.New("captured media item not found")
)

type Status struct {
	Available      bool         `json:"available"`
	BrowserName    string       `json:"browserName,omitempty"`
	BrowserPath    string       `json:"browserPath,omitempty"`
	InstallHint    string       `json:"installHint"`
	IdleTimeoutSec int          `json:"idleTimeoutSec"`
	Session        *SessionInfo `json:"session,omitempty"`
}

type SessionInfo struct {
	ID            string `json:"id"`
	UserID        string `json:"userId"`
	URL           string `json:"url"`
	Title         string `json:"title"`
	Width         int    `json:"width"`
	Height        int    `json:"height"`
	BlockPopups   bool   `json:"blockPopups"`
	BlockedPopups int    `json:"blockedPopups"`
	FrameSeq      uint64 `json:"frameSeq"`
	MediaCount    int    `json:"mediaCount"`
	StartedAt     string `json:"startedAt"`
	LastActiveAt  string `json:"lastActiveAt"`
	IdleRemainSec int    `json:"idleRemainSec"`
}

type InputEvent struct {
	Type   string  `json:"type"` // "click" | "dblclick" | "rightclick" | "move" | "wheel" | "key" | "text"
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	DeltaX float64 `json:"deltaX"`
	DeltaY float64 `json:"deltaY"`
	Key    string  `json:"key"`
	Text   string  `json:"text"`
}

type ManagerConfig struct {
	BrowserPath     string
	ProfileBaseDir  string
	AllowPrivateIPs bool
	IdleTimeout     time.Duration
}

type Manager struct {
	cfg     ManagerConfig
	mu      sync.Mutex
	session *browserSession
	stopCh  chan struct{}
}

type reqMeta struct {
	URL         string
	DocumentURL string
	Headers     map[string]string
	CreatedAt   time.Time
}

type browserSession struct {
	id            string
	userID        string
	cmd           *exec.Cmd
	profileDir    string
	cdp           *cdpClient
	mainTargetID  string
	mainSessionID string
	allowPrivate  bool

	mu            sync.Mutex
	pageURL       string
	pageTitle     string
	lastNavErr    string
	blockPopups   bool
	blockedPopups int
	startedAt     time.Time
	lastActiveAt  time.Time
	closed        bool
	exitDone      chan struct{}
	getRecentLogs func() string

	frameMu     sync.Mutex
	frameSeq    uint64
	frameBytes  []byte
	frameNotify chan struct{}

	mediaMu  sync.Mutex
	reqCache map[string]*reqMeta
	items    []CapturedMedia

	hostMu    sync.Mutex
	hostCache map[string]hostCacheEntry
}

type hostCacheEntry struct {
	allowed bool
	exp     time.Time
}

func NewManager(cfg ManagerConfig) *Manager {
	if cfg.IdleTimeout <= 0 {
		cfg.IdleTimeout = defaultIdleTimeout
	}
	m := &Manager{
		cfg:    cfg,
		stopCh: make(chan struct{}),
	}
	go m.watchdogLoop()
	return m
}

func (m *Manager) Close() {
	select {
	case <-m.stopCh:
	default:
		close(m.stopCh)
	}
	m.mu.Lock()
	sess := m.session
	m.session = nil
	m.mu.Unlock()
	if sess != nil {
		sess.shutdown()
	}
}

func (m *Manager) watchdogLoop() {
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			m.mu.Lock()
			sess := m.session
			if sess != nil {
				sess.mu.Lock()
				idle := time.Since(sess.lastActiveAt) > m.cfg.IdleTimeout
				expired := time.Since(sess.startedAt) > maxSessionLifetime
				closed := sess.closed
				sess.mu.Unlock()
				if closed || idle || expired {
					m.session = nil
					m.mu.Unlock()
					sess.shutdown()
					continue
				}
			}
			m.mu.Unlock()
		}
	}
}

func (m *Manager) Status(userID string, isAdmin bool) Status {
	binPath, name := DetectBrowser(m.cfg.BrowserPath)
	st := Status{
		Available:      binPath != "",
		BrowserName:    name,
		BrowserPath:    binPath,
		InstallHint:    "sudo apt update && sudo apt install -y chromium",
		IdleTimeoutSec: int(m.cfg.IdleTimeout.Seconds()),
	}

	m.mu.Lock()
	sess := m.session
	m.mu.Unlock()

	if sess != nil && (isAdmin || sess.userID == userID) {
		info := sess.info(m.cfg.IdleTimeout)
		st.Session = &info
	}
	return st
}

func (m *Manager) Start(ctx context.Context, userID string, isAdmin bool, rawURL string, blockPopups bool) (*SessionInfo, error) {
	binPath, _ := DetectBrowser(m.cfg.BrowserPath)
	if binPath == "" {
		return nil, ErrBrowserMissing
	}

	startURL := strings.TrimSpace(rawURL)
	if startURL != "" {
		if !strings.HasPrefix(strings.ToLower(startURL), "http://") && !strings.HasPrefix(strings.ToLower(startURL), "https://") {
			startURL = "https://" + startURL
		}
		u, err := downloader.ValidateURL(ctx, startURL, m.cfg.AllowPrivateIPs)
		if err != nil {
			return nil, err
		}
		startURL = u.String()
	}

	m.mu.Lock()
	if m.session != nil {
		if m.session.userID != userID && !isAdmin {
			m.mu.Unlock()
			return nil, ErrSessionBusy
		}
		old := m.session
		m.session = nil
		m.mu.Unlock()
		old.shutdown()
	} else {
		m.mu.Unlock()
	}

	sess, err := m.launchChromium(ctx, binPath, userID, startURL, blockPopups)
	if err != nil {
		return nil, err
	}

	m.mu.Lock()
	if m.session != nil {
		// Another Start raced us; replace cleanly.
		old := m.session
		m.session = sess
		m.mu.Unlock()
		old.shutdown()
	} else {
		m.session = sess
		m.mu.Unlock()
	}

	info := sess.info(m.cfg.IdleTimeout)
	return &info, nil
}

func (m *Manager) Stop(userID string, isAdmin bool) error {
	m.mu.Lock()
	sess := m.session
	if sess == nil {
		m.mu.Unlock()
		return nil
	}
	if sess.userID != userID && !isAdmin {
		m.mu.Unlock()
		return ErrSessionBusy
	}
	m.session = nil
	m.mu.Unlock()
	sess.shutdown()
	return nil
}

func (m *Manager) activeSession(userID string, isAdmin bool) (*browserSession, error) {
	m.mu.Lock()
	sess := m.session
	m.mu.Unlock()
	if sess == nil {
		return nil, ErrNoActiveSession
	}
	if sess.userID != userID && !isAdmin {
		return nil, ErrSessionBusy
	}
	sess.mu.Lock()
	closed := sess.closed
	sess.mu.Unlock()
	if closed {
		return nil, ErrNoActiveSession
	}
	return sess, nil
}

func (m *Manager) Navigate(ctx context.Context, userID string, isAdmin bool, rawURL, action string) (*SessionInfo, error) {
	sess, err := m.activeSession(userID, isAdmin)
	if err != nil {
		return nil, err
	}
	sess.touch()

	switch strings.ToLower(strings.TrimSpace(action)) {
	case "back":
		if err := sess.navigateHistory(ctx, -1); err != nil {
			return nil, err
		}
	case "forward":
		if err := sess.navigateHistory(ctx, 1); err != nil {
			return nil, err
		}
	case "reload":
		_, mainSID := sess.getMainIDs()
		go func(sid string) {
			nctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
			defer cancel()
			_, _ = sess.cdp.Call(nctx, sid, "Page.reload", map[string]any{"ignoreCache": false})
		}(mainSID)
		go sess.captureFallbackFrameAfter(1200 * time.Millisecond)
	default:
		target := strings.TrimSpace(rawURL)
		if target == "" {
			return nil, downloader.ErrInvalidURL
		}
		if !strings.HasPrefix(strings.ToLower(target), "http://") && !strings.HasPrefix(strings.ToLower(target), "https://") {
			target = "https://" + target
		}
		u, err := downloader.ValidateURL(ctx, target, m.cfg.AllowPrivateIPs)
		if err != nil {
			return nil, err
		}
		sess.clearMedia()
		sess.mu.Lock()
		sess.pageURL = u.String()
		sess.mu.Unlock()
		_, mainSID := sess.getMainIDs()
		go sess.navigateAsync(mainSID, u.String())
	}

	info := sess.info(m.cfg.IdleTimeout)
	return &info, nil
}

func (m *Manager) SetBlockPopups(userID string, isAdmin bool, block bool) (*SessionInfo, error) {
	sess, err := m.activeSession(userID, isAdmin)
	if err != nil {
		return nil, err
	}
	sess.touch()
	sess.mu.Lock()
	sess.blockPopups = block
	sess.mu.Unlock()
	info := sess.info(m.cfg.IdleTimeout)
	return &info, nil
}

func (m *Manager) ClearMedia(userID string, isAdmin bool) error {
	sess, err := m.activeSession(userID, isAdmin)
	if err != nil {
		return err
	}
	sess.touch()
	sess.clearMedia()
	return nil
}

func (m *Manager) DispatchInput(ctx context.Context, userID string, isAdmin bool, ev InputEvent) error {
	sess, err := m.activeSession(userID, isAdmin)
	if err != nil {
		return err
	}
	sess.touch()
	return sess.dispatchInput(ctx, ev)
}

func (m *Manager) WaitFrame(ctx context.Context, userID string, isAdmin bool, sinceSeq uint64, maxWait time.Duration) ([]byte, uint64, SessionInfo, error) {
	sess, err := m.activeSession(userID, isAdmin)
	if err != nil {
		return nil, 0, SessionInfo{}, err
	}
	data, seq := sess.waitFrame(ctx, sinceSeq, maxWait)
	info := sess.info(m.cfg.IdleTimeout)
	return data, seq, info, nil
}

func (m *Manager) SnapshotMedia(userID string, isAdmin bool) (SessionInfo, []CapturedMedia, error) {
	sess, err := m.activeSession(userID, isAdmin)
	if err != nil {
		return SessionInfo{}, nil, err
	}
	return sess.info(m.cfg.IdleTimeout), sess.listMedia(), nil
}

func (m *Manager) PrepareDownload(ctx context.Context, userID string, isAdmin bool, itemID string, subtitleIDs []string, includeCookies bool) (CapturedMedia, map[string]string, []downloader.SubtitleTarget, error) {
	sess, err := m.activeSession(userID, isAdmin)
	if err != nil {
		return CapturedMedia{}, nil, nil, err
	}
	sess.touch()

	item, ok := sess.getMedia(itemID)
	if !ok {
		return CapturedMedia{}, nil, nil, ErrItemNotFound
	}

	headers := make(map[string]string)
	for _, k := range []string{"Referer", "Origin", "User-Agent", "Accept", "Accept-Language"} {
		if v := strings.TrimSpace(item.Headers[k]); v != "" {
			headers[k] = v
		}
	}
	if headers["Referer"] == "" {
		if headers["Origin"] != "" {
			headers["Referer"] = strings.TrimRight(headers["Origin"], "/") + "/"
		} else if sess.currentURL() != "" {
			headers["Referer"] = sess.currentURL()
		}
	}
	if includeCookies {
		if v := strings.TrimSpace(item.Headers["Authorization"]); v != "" {
			headers["Authorization"] = v
		}
		if v := strings.TrimSpace(item.Headers["Cookie"]); v != "" {
			headers["Cookie"] = v
		} else if cookieStr := sess.fetchCookiesHeader(ctx, item.URL); cookieStr != "" {
			headers["Cookie"] = cookieStr
		}
	}

	var subs []downloader.SubtitleTarget
	for _, sid := range subtitleIDs {
		if sub, found := sess.getMedia(sid); found {
			ext := sub.Ext
			if ext != "" && !strings.HasPrefix(ext, ".") {
				ext = "." + ext
			}
			subs = append(subs, downloader.SubtitleTarget{
				Lang: sub.Lang,
				URL:  sub.URL,
				Ext:  ext,
			})
		}
	}

	return item, headers, subs, nil
}

// ---------------------------------------------------------------------------
// Chromium Launcher & CDP Wiring
// ---------------------------------------------------------------------------

func reserveLoopbackPort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port, nil
}

func (m *Manager) launchChromium(ctx context.Context, binPath, userID, startURL string, blockPopups bool) (*browserSession, error) {
	port, err := reserveLoopbackPort()
	if err != nil {
		return nil, fmt.Errorf("reserve debug port: %w", err)
	}

	sessionID := uuid.NewString()
	baseDir := m.cfg.ProfileBaseDir
	if baseDir == "" {
		baseDir = filepath.Join(os.TempDir(), "filger-vpsbrowser")
	}
	// Keep profileDir short so Chromium's SingletonSocket stays safely under Linux's 108-byte UNIX_PATH_MAX.
	profileDir := filepath.Join(baseDir, "p-"+sessionID[:12])
	if err := os.MkdirAll(profileDir, 0o750); err != nil {
		return nil, fmt.Errorf("create browser profile dir: %w", err)
	}

	args := []string{
		"--headless=new",
		"--disable-gpu",
		"--disable-dev-shm-usage",
		"--disable-background-networking",
		"--disable-background-timer-throttling",
		"--disable-backgrounding-occluded-windows",
		"--disable-renderer-backgrounding",
		"--disable-extensions",
		"--disable-sync",
		"--disable-translate",
		"--disable-default-apps",
		"--disable-crash-reporter",
		"--disable-breakpad",
		"--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,CalculateNativeWinOcclusion,PrivacySandboxSettings4",
		"--metrics-recording-only",
		"--no-first-run",
		"--no-default-browser-check",
		"--password-store=basic",
		"--use-mock-keychain",
		"--mute-audio",
		"--autoplay-policy=no-user-gesture-required",
		fmt.Sprintf("--window-size=%d,%d", ViewportWidth, ViewportHeight),
		"--remote-debugging-address=127.0.0.1",
		fmt.Sprintf("--remote-debugging-port=%d", port),
		"--user-data-dir=" + profileDir,
		"about:blank",
	}
	// On Linux VPSes (systemd NoNewPrivileges=true, Docker, LXC, Ubuntu 24.04 AppArmor userns, or root),
	// Chromium's internal sandbox fails unless --no-sandbox is passed.
	if runtime.GOOS == "linux" || isRunningAsRoot() {
		args = append([]string{"--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu-sandbox"}, args...)
	}

	cmd := exec.Command(binPath, args...)
	// Provide writable HOME/XDG directories inside profileDir on Unix so systemd ProtectSystem=strict
	// or read-only user home folders never crash Chromium (.pki / .config / .cache).
	snapBin := isSnapWrapper(binPath)
	envOverrides := map[string]string{}
	if runtime.GOOS != "windows" && !snapBin {
		homeDir := filepath.Join(profileDir, "home")
		cfgDir := filepath.Join(profileDir, "xdg-config")
		cacheDir := filepath.Join(profileDir, "xdg-cache")
		_ = os.MkdirAll(homeDir, 0o750)
		_ = os.MkdirAll(cfgDir, 0o750)
		_ = os.MkdirAll(cacheDir, 0o750)
		envOverrides["HOME"] = homeDir
		envOverrides["XDG_CONFIG_HOME"] = cfgDir
		envOverrides["XDG_CACHE_HOME"] = cacheDir
	}
	if hasProxyEnv() {
		noProxy := ensureLoopbackNoProxy(os.Getenv("NO_PROXY"))
		if noProxy == "" {
			noProxy = ensureLoopbackNoProxy(os.Getenv("no_proxy"))
		}
		envOverrides["NO_PROXY"] = noProxy
		envOverrides["no_proxy"] = noProxy
	}
	if len(envOverrides) > 0 {
		cmd.Env = overrideEnv(os.Environ(), envOverrides)
	}

	// Capture stdout/stderr so we can instantly detect `DevTools listening on ws://...`
	// or return the exact Chromium crash reason instead of blindly waiting for timeout.
	pr, pw := io.Pipe()
	cmd.Stdout = pw
	cmd.Stderr = pw

	if err := cmd.Start(); err != nil {
		_ = pw.Close()
		_ = pr.Close()
		_ = os.RemoveAll(profileDir)
		return nil, fmt.Errorf("launch browser %s: %w", filepath.Base(binPath), err)
	}

	var logMu sync.Mutex
	var logLines []string
	wsFoundCh := make(chan string, 1)
	go func() {
		scanner := bufio.NewScanner(pr)
		scanner.Buffer(make([]byte, 8*1024), 128*1024)
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" {
				continue
			}
			if idx := strings.Index(line, "DevTools listening on "); idx >= 0 {
				cand := strings.TrimSpace(line[idx+len("DevTools listening on "):])
				if strings.HasPrefix(cand, "ws://") {
					select {
					case wsFoundCh <- cand:
					default:
					}
				}
			}
			logMu.Lock()
			if len(logLines) >= 24 {
				logLines = logLines[1:]
			}
			logLines = append(logLines, line)
			logMu.Unlock()
		}
	}()

	getRecentLogs := func() string {
		logMu.Lock()
		defer logMu.Unlock()
		if len(logLines) == 0 {
			return ""
		}
		joined := strings.Join(logLines, " | ")
		if len(joined) > 420 {
			joined = joined[len(joined)-420:]
		}
		return joined
	}

	exitCh := make(chan error, 1)
	go func() {
		werr := cmd.Wait()
		_ = pw.Close()
		_ = pr.Close()
		exitCh <- werr
	}()

	cleanupOnFail := func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		select {
		case <-exitCh:
		case <-time.After(2 * time.Second):
		}
		_ = os.RemoveAll(profileDir)
	}

	wsURL, err := waitForBrowserWS(ctx, port, 22*time.Second, wsFoundCh, exitCh, getRecentLogs, binPath, snapBin)
	if err != nil {
		cleanupOnFail()
		return nil, err
	}

	now := time.Now().UTC()
	exitDone := make(chan struct{})
	sess := &browserSession{
		id:            sessionID,
		userID:        userID,
		cmd:           cmd,
		profileDir:    profileDir,
		allowPrivate:  m.cfg.AllowPrivateIPs,
		pageURL:       startURL,
		blockPopups:   blockPopups,
		startedAt:     now,
		lastActiveAt:  now,
		exitDone:      exitDone,
		getRecentLogs: getRecentLogs,
		frameNotify:   make(chan struct{}),
		reqCache:      make(map[string]*reqMeta),
		items:         make([]CapturedMedia, 0, 16),
		hostCache:     make(map[string]hostCacheEntry),
	}

	cdp, err := dialCDP(ctx, wsURL, sess.handleCDPEvent)
	if err != nil {
		cleanupOnFail()
		return nil, err
	}
	sess.cdp = cdp

	// Monitor browser process exit so session state stays accurate.
	go func() {
		<-exitCh
		close(exitDone)
		sess.markClosed()
	}()

	if err := sess.initializeTargets(ctx, startURL); err != nil {
		sess.shutdown()
		return nil, err
	}

	return sess, nil
}

func hasProxyEnv() bool {
	for _, k := range []string{"HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"} {
		if strings.TrimSpace(os.Getenv(k)) != "" {
			return true
		}
	}
	return false
}

func ensureLoopbackNoProxy(existing string) string {
	parts := []string{}
	seen := map[string]struct{}{}
	for _, raw := range strings.Split(existing, ",") {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		key := strings.ToLower(p)
		if _, ok := seen[key]; !ok {
			seen[key] = struct{}{}
			parts = append(parts, p)
		}
	}
	for _, req := range []string{"127.0.0.1", "localhost", "::1"} {
		if _, ok := seen[req]; !ok {
			seen[req] = struct{}{}
			parts = append(parts, req)
		}
	}
	return strings.Join(parts, ",")
}

func overrideEnv(base []string, overrides map[string]string) []string {
	out := make([]string, 0, len(base)+len(overrides))
	for _, kv := range base {
		k, _, ok := strings.Cut(kv, "=")
		if ok {
			if _, replaced := overrides[k]; replaced {
				continue
			}
		}
		out = append(out, kv)
	}
	for k, v := range overrides {
		out = append(out, k+"="+v)
	}
	return out
}

func waitForBrowserWS(
	ctx context.Context,
	port int,
	timeout time.Duration,
	wsFoundCh <-chan string,
	exitCh <-chan error,
	getLogs func() string,
	binPath string,
	snapBin bool,
) (string, error) {
	deadline := time.Now().Add(timeout)
	endpoint := fmt.Sprintf("http://127.0.0.1:%d/json/version", port)
	client := &http.Client{Timeout: 2 * time.Second}

	formatErr := func(prefix string) error {
		logs := strings.TrimSpace(getLogs())
		hint := ""
		low := strings.ToLower(logs)
		if snapBin || strings.Contains(low, "snap") || strings.Contains(low, "apparmor") || strings.Contains(low, "no usable sandbox") {
			hint = " — Hint: Ubuntu's snap Chromium is blocked inside systemd/headless VPS environments. Install native Google Chrome (.deb) instead: wget https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb && sudo apt install -y ./google-chrome-stable_current_amd64.deb"
		}
		if logs != "" {
			return fmt.Errorf("%s (%s): %s%s", prefix, filepath.Base(binPath), logs, hint)
		}
		return fmt.Errorf("%s (%s)%s", prefix, filepath.Base(binPath), hint)
	}

	for time.Now().Before(deadline) {
		select {
		case ws := <-wsFoundCh:
			if ws != "" {
				return ws, nil
			}
		case exitErr := <-exitCh:
			// Give stderr scanner a moment to flush remaining lines.
			time.Sleep(120 * time.Millisecond)
			if exitErr != nil {
				return "", formatErr(fmt.Sprintf("browser exited early (%v)", exitErr))
			}
			return "", formatErr("browser exited before opening CDP endpoint")
		case <-ctx.Done():
			return "", ctx.Err()
		default:
		}

		resp, err := client.Get(endpoint)
		if err == nil {
			var info struct {
				WebSocketDebuggerURL string `json:"webSocketDebuggerUrl"`
			}
			_ = json.NewDecoder(resp.Body).Decode(&info)
			_ = resp.Body.Close()
			if info.WebSocketDebuggerURL != "" {
				return info.WebSocketDebuggerURL, nil
			}
		}

		select {
		case ws := <-wsFoundCh:
			if ws != "" {
				return ws, nil
			}
		case exitErr := <-exitCh:
			time.Sleep(120 * time.Millisecond)
			if exitErr != nil {
				return "", formatErr(fmt.Sprintf("browser exited early (%v)", exitErr))
			}
			return "", formatErr("browser exited before opening CDP endpoint")
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(150 * time.Millisecond):
		}
	}
	return "", formatErr("timed out waiting for headless Chromium CDP endpoint to start")
}

func (s *browserSession) initializeTargets(ctx context.Context, startURL string) error {
	initCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()

	// Discover all targets so popup ad tabs can be blocked immediately.
	_, _ = s.cdp.Call(initCtx, "", "Target.setDiscoverTargets", map[string]any{"discover": true})

	// Snapshot any pre-existing page targets (such as Chrome's CLI initial about:blank tab).
	var existingPageIDs []string
	if res, err := s.cdp.Call(initCtx, "", "Target.getTargets", nil); err == nil {
		var targets struct {
			TargetInfos []struct {
				TargetID string `json:"targetId"`
				Type     string `json:"type"`
			} `json:"targetInfos"`
		}
		_ = json.Unmarshal(res, &targets)
		for _, ti := range targets.TargetInfos {
			if ti.Type == "page" && ti.TargetID != "" {
				existingPageIDs = append(existingPageIDs, ti.TargetID)
			}
		}
	}

	// Explicitly create a fresh deterministic page target via Target.createTarget rather than
	// racing Chrome --headless=new's asynchronously booting CLI about:blank tab.
	var pageTargetID string
	if created, cerr := s.cdp.Call(initCtx, "", "Target.createTarget", map[string]any{
		"url":    "about:blank",
		"width":  ViewportWidth,
		"height": ViewportHeight,
	}); cerr == nil {
		var out struct {
			TargetID string `json:"targetId"`
		}
		_ = json.Unmarshal(created, &out)
		pageTargetID = out.TargetID
	}
	if pageTargetID == "" && len(existingPageIDs) > 0 {
		pageTargetID = existingPageIDs[0]
		existingPageIDs = existingPageIDs[1:]
	}
	if pageTargetID == "" {
		return errors.New("unable to create or locate Chrome page target")
	}

	s.mu.Lock()
	s.mainTargetID = pageTargetID
	s.mu.Unlock()

	_, _ = s.cdp.Call(initCtx, "", "Target.activateTarget", map[string]any{"targetId": pageTargetID})

	attRes, err := s.cdp.Call(initCtx, "", "Target.attachToTarget", map[string]any{
		"targetId": pageTargetID,
		"flatten":  true,
	})
	if err != nil {
		return fmt.Errorf("Target.attachToTarget: %w", err)
	}
	var att struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(attRes, &att)
	if att.SessionID == "" {
		return errors.New("empty CDP sessionId attaching to page target")
	}
	s.mu.Lock()
	s.mainSessionID = att.SessionID
	s.mu.Unlock()
	mainSID := att.SessionID

	// Close leftover pre-existing blank targets after our primary target is active so Chrome stays focused on one tab.
	for _, oldID := range existingPageIDs {
		if oldID != "" && oldID != pageTargetID {
			_, _ = s.cdp.Call(initCtx, "", "Target.closeTarget", map[string]any{"targetId": oldID})
		}
	}

	// Configure page session: exact 1280x720 viewport, runtime, network sniffing, OOPIF iframe auto-attach, SSRF guard, screencast.
	_, _ = s.cdp.Call(initCtx, mainSID, "Page.enable", nil)
	_, _ = s.cdp.Call(initCtx, mainSID, "Runtime.enable", nil)
	_, _ = s.cdp.Call(initCtx, mainSID, "Network.enable", map[string]any{"maxPostDataSize": 0})
	_, _ = s.cdp.Call(initCtx, mainSID, "Emulation.setDeviceMetricsOverride", map[string]any{
		"width":             ViewportWidth,
		"height":            ViewportHeight,
		"deviceScaleFactor": 1,
		"mobile":            false,
	})
	_, _ = s.cdp.Call(initCtx, mainSID, "Page.bringToFront", nil)
	_, _ = s.cdp.Call(initCtx, mainSID, "Target.setAutoAttach", map[string]any{
		"autoAttach":             true,
		"waitForDebuggerOnStart": false,
		"flatten":                true,
	})
	if !s.allowPrivate {
		_, _ = s.cdp.Call(initCtx, mainSID, "Fetch.enable", map[string]any{
			"patterns": []map[string]any{
				{"urlPattern": "*", "resourceType": "Document"},
			},
		})
	}
	_, _ = s.cdp.Call(initCtx, mainSID, "Page.startScreencast", map[string]any{
		"format":        "jpeg",
		"quality":       65,
		"maxWidth":      ViewportWidth,
		"maxHeight":     ViewportHeight,
		"everyNthFrame": 1,
	})

	// Brief renderer-ready handshake so Page.navigate never races initial about:blank binding on Linux Chrome.
	readyDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(readyDeadline) {
		rctx, rcancel := context.WithTimeout(initCtx, 700*time.Millisecond)
		_, rerr := s.cdp.Call(rctx, mainSID, "Runtime.evaluate", map[string]any{
			"expression":    "document.readyState",
			"returnByValue": true,
		})
		rcancel()
		if rerr == nil {
			break
		}
		time.Sleep(80 * time.Millisecond)
	}

	// Navigate asynchronously so slow streaming websites never block browser startup
	// or tear down the VPS Browser session on a 15s HTTP/TLS commit delay.
	if startURL != "" {
		go s.navigateAsync(mainSID, startURL)
	} else {
		go s.captureFallbackFrameAfter(800 * time.Millisecond)
	}
	return nil
}

func (s *browserSession) navigateAsync(mainSID, targetURL string) {
	if mainSID == "" || targetURL == "" {
		return
	}
	nctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	_, _ = s.cdp.Call(nctx, mainSID, "Page.bringToFront", nil)

	var lastErr string
	for attempt := 0; attempt < 3; attempt++ {
		if s.isClosed() {
			return
		}
		res, err := s.cdp.Call(nctx, mainSID, "Page.navigate", map[string]any{"url": targetURL})
		if err != nil {
			lastErr = err.Error()
			time.Sleep(250 * time.Millisecond)
			continue
		}
		var navOut struct {
			ErrorText string `json:"errorText"`
		}
		_ = json.Unmarshal(res, &navOut)
		if navOut.ErrorText != "" {
			lastErr = navOut.ErrorText
			if strings.EqualFold(navOut.ErrorText, "net::ERR_ABORTED") && attempt < 2 {
				time.Sleep(250 * time.Millisecond)
				continue
			}
		} else {
			lastErr = ""
		}
		break
	}

	s.mu.Lock()
	s.lastNavErr = lastErr
	s.mu.Unlock()

	go s.captureFallbackFrameAfter(800 * time.Millisecond)
	go s.captureFallbackFrameAfter(2800 * time.Millisecond)

	// Verify initial navigation didn't get silently dropped back to about:blank under --headless=new.
	go func() {
		time.Sleep(450 * time.Millisecond)
		if s.isClosed() {
			return
		}
		liveURL, liveTitle := s.refreshPageTitle()
		if (liveURL == "" || liveURL == "about:blank") && liveTitle == "" && strings.HasPrefix(strings.ToLower(targetURL), "http") && s.currentURL() == targetURL {
			rctx, rcancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer rcancel()
			_, _ = s.cdp.Call(rctx, mainSID, "Page.bringToFront", nil)
			if res, err := s.cdp.Call(rctx, mainSID, "Page.navigate", map[string]any{"url": targetURL}); err == nil {
				var navOut struct {
					ErrorText string `json:"errorText"`
				}
				_ = json.Unmarshal(res, &navOut)
				if navOut.ErrorText != "" {
					s.mu.Lock()
					s.lastNavErr = navOut.ErrorText
					s.mu.Unlock()
				}
			}
			time.Sleep(500 * time.Millisecond)
			s.refreshPageTitle()
			go s.captureFallbackFrameAfter(300 * time.Millisecond)
		}
	}()
}

func (s *browserSession) getMainIDs() (targetID, sessionID string) {
	s.mu.Lock()
	targetID = s.mainTargetID
	sessionID = s.mainSessionID
	s.mu.Unlock()
	return
}

// ---------------------------------------------------------------------------
// CDP Event Handlers (Screencast, OOPIF Iframes, Popup Blocker, SSRF, Sniffer)
// ---------------------------------------------------------------------------

func (s *browserSession) handleCDPEvent(sessionID, method string, raw json.RawMessage) {
	mainTargetID, mainSessionID := s.getMainIDs()
	switch method {
	case "Page.screencastFrame":
		var ev struct {
			Data      string `json:"data"`
			SessionID int64  `json:"sessionId"`
		}
		if json.Unmarshal(raw, &ev) != nil {
			return
		}
		if ev.Data != "" {
			if decoded, err := base64.StdEncoding.DecodeString(ev.Data); err == nil && len(decoded) > 0 {
				s.publishFrame(decoded)
			}
		}
		go func(ackID int64, sid string) {
			if sid == "" {
				return
			}
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			_, _ = s.cdp.Call(ctx, sid, "Page.screencastFrameAck", map[string]any{"sessionId": ackID})
		}(ev.SessionID, mainSessionID)

	case "Page.frameNavigated":
		if mainSessionID == "" || sessionID != mainSessionID {
			return
		}
		var ev struct {
			Frame struct {
				ParentID string `json:"parentId"`
				URL      string `json:"url"`
			} `json:"frame"`
		}
		if json.Unmarshal(raw, &ev) == nil && ev.Frame.ParentID == "" && ev.Frame.URL != "" {
			s.mu.Lock()
			s.pageURL = ev.Frame.URL
			s.mu.Unlock()
			go s.refreshPageTitle()
		}

	case "Page.loadEventFired":
		if mainSessionID != "" && sessionID == mainSessionID {
			go s.refreshPageTitle()
			go s.captureFallbackFrameAfter(500 * time.Millisecond)
		}

	case "Target.targetCreated":
		var ev struct {
			TargetInfo struct {
				TargetID string `json:"targetId"`
				Type     string `json:"type"`
				OpenerID string `json:"openerId"`
			} `json:"targetInfo"`
		}
		if json.Unmarshal(raw, &ev) != nil {
			return
		}
		// Block unwanted popup ad tabs spawned from clicks inside streaming pages.
		if ev.TargetInfo.Type == "page" && mainTargetID != "" && ev.TargetInfo.TargetID != mainTargetID && ev.TargetInfo.OpenerID != "" {
			s.mu.Lock()
			shouldBlock := s.blockPopups
			if shouldBlock {
				s.blockedPopups++
			}
			s.mu.Unlock()
			if shouldBlock {
				go func(tid string) {
					ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
					defer cancel()
					_, _ = s.cdp.Call(ctx, "", "Target.closeTarget", map[string]any{"targetId": tid})
				}(ev.TargetInfo.TargetID)
			}
		}

	case "Target.attachedToTarget":
		// Automatically enable Network sniffing + SSRF Document guard on every cross-origin <iframe> OOPIF!
		var ev struct {
			SessionID  string `json:"sessionId"`
			TargetInfo struct {
				Type string `json:"type"`
			} `json:"targetInfo"`
		}
		if json.Unmarshal(raw, &ev) != nil || ev.SessionID == "" || ev.SessionID == mainSessionID {
			return
		}
		if ev.TargetInfo.Type == "iframe" || ev.TargetInfo.Type == "frame" || ev.TargetInfo.Type == "worker" {
			go func(childSID string) {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				_, _ = s.cdp.Call(ctx, childSID, "Network.enable", map[string]any{"maxPostDataSize": 0})
				_, _ = s.cdp.Call(ctx, childSID, "Target.setAutoAttach", map[string]any{
					"autoAttach":             true,
					"waitForDebuggerOnStart": false,
					"flatten":                true,
				})
				if !s.allowPrivate {
					_, _ = s.cdp.Call(ctx, childSID, "Fetch.enable", map[string]any{
						"patterns": []map[string]any{
							{"urlPattern": "*", "resourceType": "Document"},
						},
					})
				}
			}(ev.SessionID)
		}

	case "Fetch.requestPaused":
		// SSRF guard on every Document navigation & redirect (both main page & iframes).
		var ev struct {
			RequestID string `json:"requestId"`
			Request   struct {
				URL string `json:"url"`
			} `json:"request"`
		}
		if json.Unmarshal(raw, &ev) != nil || ev.RequestID == "" {
			return
		}
		go s.handleDocumentFetchGuard(sessionID, ev.RequestID, ev.Request.URL)

	case "Network.requestWillBeSent":
		var ev struct {
			RequestID   string `json:"requestId"`
			DocumentURL string `json:"documentURL"`
			Request     struct {
				URL     string         `json:"url"`
				Method  string         `json:"method"`
				Headers map[string]any `json:"headers"`
			} `json:"request"`
		}
		if json.Unmarshal(raw, &ev) != nil || ev.RequestID == "" {
			return
		}
		s.recordRequestMeta(ev.RequestID, ev.Request.URL, ev.DocumentURL, flattenHeaderMap(ev.Request.Headers))

	case "Network.requestWillBeSentExtraInfo":
		var ev struct {
			RequestID string         `json:"requestId"`
			Headers   map[string]any `json:"headers"`
		}
		if json.Unmarshal(raw, &ev) != nil || ev.RequestID == "" {
			return
		}
		s.recordRequestMeta(ev.RequestID, "", "", flattenHeaderMap(ev.Headers))

	case "Network.responseReceived":
		var ev struct {
			RequestID string `json:"requestId"`
			Response  struct {
				URL      string         `json:"url"`
				Status   int            `json:"status"`
				MimeType string         `json:"mimeType"`
				Headers  map[string]any `json:"headers"`
			} `json:"response"`
		}
		if json.Unmarshal(raw, &ev) != nil || ev.Response.URL == "" {
			return
		}
		s.handleResponseCaptured(ev.RequestID, ev.Response.URL, ev.Response.Status, ev.Response.MimeType, flattenHeaderMap(ev.Response.Headers))

	case "Network.loadingFinished", "Network.loadingFailed":
		var ev struct {
			RequestID string `json:"requestId"`
		}
		if json.Unmarshal(raw, &ev) == nil && ev.RequestID != "" {
			s.mediaMu.Lock()
			delete(s.reqCache, ev.RequestID)
			s.mediaMu.Unlock()
		}
	}
}

func (s *browserSession) handleDocumentFetchGuard(sessionID, requestID, rawURL string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	allow := false
	low := strings.ToLower(strings.TrimSpace(rawURL))
	if low == "about:blank" || strings.HasPrefix(low, "about:") || strings.HasPrefix(low, "data:") || strings.HasPrefix(low, "blob:") {
		allow = true
	} else if strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "https://") {
		if u, err := url.Parse(rawURL); err == nil {
			host := strings.ToLower(strings.TrimSpace(u.Hostname()))
			cached, hit := false, false
			if host != "" {
				s.hostMu.Lock()
				if ent, ok := s.hostCache[host]; ok && time.Now().Before(ent.exp) {
					cached = ent.allowed
					hit = true
				}
				s.hostMu.Unlock()
			}
			if hit {
				allow = cached
			} else {
				_, verr := downloader.ValidateURL(ctx, rawURL, s.allowPrivate)
				allow = verr == nil
				if host != "" {
					s.hostMu.Lock()
					s.hostCache[host] = hostCacheEntry{allowed: allow, exp: time.Now().Add(5 * time.Minute)}
					s.hostMu.Unlock()
				}
			}
		}
	}

	if allow {
		_, _ = s.cdp.Call(ctx, sessionID, "Fetch.continueRequest", map[string]any{"requestId": requestID})
	} else {
		_, _ = s.cdp.Call(ctx, sessionID, "Fetch.failRequest", map[string]any{
			"requestId":   requestID,
			"errorReason": "BlockedByClient",
		})
	}
}

func flattenHeaderMap(raw map[string]any) map[string]string {
	if len(raw) == 0 {
		return nil
	}
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		switch val := v.(type) {
		case string:
			if strings.TrimSpace(val) != "" {
				out[k] = val
			}
		}
	}
	return out
}

func (s *browserSession) recordRequestMeta(requestID, reqURL, docURL string, hdrs map[string]string) {
	s.mediaMu.Lock()
	defer s.mediaMu.Unlock()

	rm := s.reqCache[requestID]
	if rm == nil {
		rm = &reqMeta{
			Headers:   make(map[string]string),
			CreatedAt: time.Now(),
		}
		s.reqCache[requestID] = rm
	}
	if reqURL != "" {
		rm.URL = reqURL
	}
	if docURL != "" {
		rm.DocumentURL = docURL
	}
	for k, v := range hdrs {
		switch strings.ToLower(k) {
		case "referer":
			rm.Headers["Referer"] = v
		case "origin":
			rm.Headers["Origin"] = v
		case "user-agent":
			rm.Headers["User-Agent"] = v
		case "cookie":
			rm.Headers["Cookie"] = v
		case "authorization":
			rm.Headers["Authorization"] = v
		case "accept":
			rm.Headers["Accept"] = v
		case "accept-language":
			rm.Headers["Accept-Language"] = v
		}
	}

	if len(s.reqCache) > maxReqMetaEntries {
		cutoff := time.Now().Add(-45 * time.Second)
		for id, entry := range s.reqCache {
			if entry.CreatedAt.Before(cutoff) {
				delete(s.reqCache, id)
			}
		}
	}
}

func (s *browserSession) handleResponseCaptured(requestID, respURL string, status int, mimeType string, respHdrs map[string]string) {
	s.mu.Lock()
	title := s.pageTitle
	s.mu.Unlock()

	item := classifyNetworkResponse(respURL, status, mimeType, respHdrs, title)
	if item == nil {
		return
	}

	s.mediaMu.Lock()
	rm := s.reqCache[requestID]
	hdrs := make(map[string]string)
	docURL := ""
	if rm != nil {
		docURL = rm.DocumentURL
		for k, v := range rm.Headers {
			hdrs[k] = v
		}
	}
	s.mediaMu.Unlock()

	// Preserve iframe Origin/Referer cleanly when browser omits Referer on CORS requests.
	if hdrs["Origin"] == "" && docURL != "" {
		if du, derr := url.Parse(docURL); derr == nil && (du.Scheme == "http" || du.Scheme == "https") {
			if ru, rerr := url.Parse(respURL); rerr == nil && !strings.EqualFold(du.Host, ru.Host) {
				hdrs["Origin"] = du.Scheme + "://" + du.Host
			}
		}
	}
	if hdrs["Referer"] == "" {
		if hdrs["Origin"] != "" {
			hdrs["Referer"] = strings.TrimRight(hdrs["Origin"], "/") + "/"
		} else if strings.HasPrefix(docURL, "http://") || strings.HasPrefix(docURL, "https://") {
			hdrs["Referer"] = docURL
		}
	}

	item.Headers = hdrs
	item.HasReferer = hdrs["Referer"] != ""
	item.HasOrigin = hdrs["Origin"] != ""
	item.HasCookie = hdrs["Cookie"] != "" || hdrs["Authorization"] != ""
	if hdrs["Referer"] != "" {
		item.RefererPreview = hdrs["Referer"]
	} else if hdrs["Origin"] != "" {
		item.RefererPreview = hdrs["Origin"]
	}
	item.CapturedAt = time.Now().UnixMilli()

	s.mediaMu.Lock()
	defer s.mediaMu.Unlock()

	for i := range s.items {
		if s.items[i].Key == item.Key {
			prev := s.items[i]
			item.ID = prev.ID
			if prev.Size > item.Size {
				item.Size = prev.Size
			}
			merged := make(map[string]string, len(prev.Headers)+len(item.Headers))
			for k, v := range prev.Headers {
				merged[k] = v
			}
			for k, v := range item.Headers {
				if v != "" {
					merged[k] = v
				}
			}
			item.Headers = merged
			item.HasReferer = merged["Referer"] != ""
			item.HasOrigin = merged["Origin"] != ""
			item.HasCookie = merged["Cookie"] != "" || merged["Authorization"] != ""
			s.items[i] = *item
			return
		}
	}

	item.ID = uuid.NewString()[:10]
	s.items = append([]CapturedMedia{*item}, s.items...)
	if len(s.items) > maxCapturedItems {
		s.items = s.items[:maxCapturedItems]
	}
}

// ---------------------------------------------------------------------------
// Input, Navigation, Frame & Cookie Helpers
// ---------------------------------------------------------------------------

func (s *browserSession) dispatchInput(ctx context.Context, ev InputEvent) error {
	x := clampFloat(ev.X, 0, ViewportWidth)
	y := clampFloat(ev.Y, 0, ViewportHeight)

	switch ev.Type {
	case "move":
		_, err := s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
			"type": "mouseMoved", "x": x, "y": y,
		})
		return err

	case "click":
		_, _ = s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
			"type": "mouseMoved", "x": x, "y": y,
		})
		if _, err := s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
			"type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": 1,
		}); err != nil {
			return err
		}
		_, err := s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
			"type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": 1,
		})
		go s.refreshPageTitle()
		return err

	case "dblclick":
		for count := 1; count <= 2; count++ {
			_, _ = s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
				"type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": count,
			})
			_, _ = s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
				"type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": count,
			})
		}
		return nil

	case "rightclick":
		_, _ = s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
			"type": "mouseMoved", "x": x, "y": y,
		})
		_, _ = s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
			"type": "mousePressed", "x": x, "y": y, "button": "right", "buttons": 2, "clickCount": 1,
		})
		_, err := s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
			"type": "mouseReleased", "x": x, "y": y, "button": "right", "buttons": 0, "clickCount": 1,
		})
		return err

	case "wheel":
		_, err := s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchMouseEvent", map[string]any{
			"type": "mouseWheel", "x": x, "y": y, "deltaX": ev.DeltaX, "deltaY": ev.DeltaY,
		})
		return err

	case "text":
		if ev.Text == "" {
			return nil
		}
		_, err := s.cdp.Call(ctx, s.mainSessionID, "Input.insertText", map[string]any{"text": ev.Text})
		return err

	case "key":
		return s.dispatchSpecialKey(ctx, ev.Key)

	default:
		return fmt.Errorf("unsupported input type %q", ev.Type)
	}
}

func (s *browserSession) dispatchSpecialKey(ctx context.Context, key string) error {
	type keyDef struct {
		key  string
		code string
		vk   int
		text string
	}
	table := map[string]keyDef{
		"Enter":      {key: "Enter", code: "Enter", vk: 13, text: "\r"},
		"Backspace":  {key: "Backspace", code: "Backspace", vk: 8},
		"Tab":        {key: "Tab", code: "Tab", vk: 9},
		"Escape":     {key: "Escape", code: "Escape", vk: 27},
		"Space":      {key: " ", code: "Space", vk: 32, text: " "},
		" ":          {key: " ", code: "Space", vk: 32, text: " "},
		"Delete":     {key: "Delete", code: "Delete", vk: 46},
		"ArrowUp":    {key: "ArrowUp", code: "ArrowUp", vk: 38},
		"ArrowDown":  {key: "ArrowDown", code: "ArrowDown", vk: 40},
		"ArrowLeft":  {key: "ArrowLeft", code: "ArrowLeft", vk: 37},
		"ArrowRight": {key: "ArrowRight", code: "ArrowRight", vk: 39},
		"Home":       {key: "Home", code: "Home", vk: 36},
		"End":        {key: "End", code: "End", vk: 35},
		"PageUp":     {key: "PageUp", code: "PageUp", vk: 33},
		"PageDown":   {key: "PageDown", code: "PageDown", vk: 34},
	}

	def, ok := table[key]
	if !ok {
		if len(key) == 1 {
			_, err := s.cdp.Call(ctx, s.mainSessionID, "Input.insertText", map[string]any{"text": key})
			return err
		}
		return nil
	}

	down := map[string]any{
		"type":                  "rawKeyDown",
		"key":                   def.key,
		"code":                  def.code,
		"windowsVirtualKeyCode": def.vk,
		"nativeVirtualKeyCode":  def.vk,
	}
	if _, err := s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchKeyEvent", down); err != nil {
		return err
	}
	if def.text != "" {
		_, _ = s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchKeyEvent", map[string]any{
			"type":                  "char",
			"key":                   def.key,
			"code":                  def.code,
			"text":                  def.text,
			"unmodifiedText":        def.text,
			"windowsVirtualKeyCode": def.vk,
		})
	}
	_, err := s.cdp.Call(ctx, s.mainSessionID, "Input.dispatchKeyEvent", map[string]any{
		"type":                  "keyUp",
		"key":                   def.key,
		"code":                  def.code,
		"windowsVirtualKeyCode": def.vk,
		"nativeVirtualKeyCode":  def.vk,
	})
	return err
}

func (s *browserSession) navigateHistory(ctx context.Context, delta int) error {
	res, err := s.cdp.Call(ctx, s.mainSessionID, "Page.getNavigationHistory", nil)
	if err != nil {
		return err
	}
	var hist struct {
		CurrentIndex int `json:"currentIndex"`
		Entries      []struct {
			ID  int    `json:"id"`
			URL string `json:"url"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(res, &hist); err != nil {
		return err
	}
	next := hist.CurrentIndex + delta
	if next < 0 || next >= len(hist.Entries) {
		return nil
	}
	_, err = s.cdp.Call(ctx, s.mainSessionID, "Page.navigateToHistoryEntry", map[string]any{
		"entryId": hist.Entries[next].ID,
	})
	return err
}

func (s *browserSession) refreshPageTitle() (liveURL string, liveTitle string) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, sid := s.getMainIDs()
	if sid == "" {
		return "", ""
	}
	res, err := s.cdp.Call(ctx, sid, "Runtime.evaluate", map[string]any{
		"expression":    "JSON.stringify({title: document.title || '', url: location.href || ''})",
		"returnByValue": true,
	})
	if err != nil {
		return "", ""
	}
	var out struct {
		Result struct {
			Value string `json:"value"`
		} `json:"result"`
	}
	if json.Unmarshal(res, &out) != nil || out.Result.Value == "" {
		return "", ""
	}
	var state struct {
		Title string `json:"title"`
		URL   string `json:"url"`
	}
	if json.Unmarshal([]byte(out.Result.Value), &state) != nil {
		return "", ""
	}
	liveURL = strings.TrimSpace(state.URL)
	liveTitle = strings.TrimSpace(state.Title)

	s.mu.Lock()
	if liveTitle != "" {
		s.pageTitle = liveTitle
	}
	if liveURL != "" && liveURL != "about:blank" {
		s.pageURL = liveURL
	}
	s.mu.Unlock()

	if liveTitle != "" {
		// Refresh suggested names for any already-captured generic stream filenames (e.g. master.m3u8).
		s.mediaMu.Lock()
		for i := range s.items {
			if s.items[i].Category != "subtitle" {
				s.items[i].SuggestedName = suggestMediaFilename(s.items[i].Filename, s.items[i].Ext, s.items[i].Category, liveTitle)
			}
		}
		s.mediaMu.Unlock()
	}
	return liveURL, liveTitle
}

func (s *browserSession) isClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

func (s *browserSession) debugDiagnostics() string {
	s.mu.Lock()
	navErr := s.lastNavErr
	pURL := s.pageURL
	pTitle := s.pageTitle
	logsFn := s.getRecentLogs
	s.mu.Unlock()

	liveURL, liveTitle := s.refreshPageTitle()
	logs := ""
	if logsFn != nil {
		logs = logsFn()
	}
	return fmt.Sprintf("pageURL=%q pageTitle=%q liveURL=%q liveTitle=%q navErr=%q chromeLogs=%q",
		pURL, pTitle, liveURL, liveTitle, navErr, logs)
}

func (s *browserSession) captureFallbackFrameAfter(delay time.Duration) {
	time.Sleep(delay)
	s.mu.Lock()
	closed := s.closed
	s.mu.Unlock()
	if closed {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	res, err := s.cdp.Call(ctx, s.mainSessionID, "Page.captureScreenshot", map[string]any{
		"format":  "jpeg",
		"quality": 65,
	})
	if err != nil {
		return
	}
	var out struct {
		Data string `json:"data"`
	}
	if json.Unmarshal(res, &out) == nil && out.Data != "" {
		if decoded, err := base64.StdEncoding.DecodeString(out.Data); err == nil && len(decoded) > 0 {
			s.publishFrame(decoded)
		}
	}
}

func (s *browserSession) fetchCookiesHeader(ctx context.Context, targetURL string) string {
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	res, err := s.cdp.Call(cctx, s.mainSessionID, "Network.getCookies", map[string]any{
		"urls": []string{targetURL},
	})
	if err != nil {
		return ""
	}
	var out struct {
		Cookies []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"cookies"`
	}
	if json.Unmarshal(res, &out) != nil || len(out.Cookies) == 0 {
		return ""
	}
	parts := make([]string, 0, len(out.Cookies))
	for _, c := range out.Cookies {
		if c.Name != "" {
			parts = append(parts, c.Name+"="+c.Value)
		}
	}
	return strings.Join(parts, "; ")
}

func (s *browserSession) publishFrame(jpegBytes []byte) {
	s.frameMu.Lock()
	s.frameBytes = jpegBytes
	s.frameSeq++
	close(s.frameNotify)
	s.frameNotify = make(chan struct{})
	s.frameMu.Unlock()
}

func (s *browserSession) waitFrame(ctx context.Context, sinceSeq uint64, maxWait time.Duration) ([]byte, uint64) {
	s.frameMu.Lock()
	if s.frameSeq > sinceSeq && len(s.frameBytes) > 0 {
		out := make([]byte, len(s.frameBytes))
		copy(out, s.frameBytes)
		seq := s.frameSeq
		s.frameMu.Unlock()
		return out, seq
	}
	waitCh := s.frameNotify
	s.frameMu.Unlock()

	if maxWait <= 0 {
		return nil, sinceSeq
	}
	timer := time.NewTimer(maxWait)
	defer timer.Stop()

	select {
	case <-waitCh:
		s.frameMu.Lock()
		defer s.frameMu.Unlock()
		if len(s.frameBytes) == 0 {
			return nil, s.frameSeq
		}
		out := make([]byte, len(s.frameBytes))
		copy(out, s.frameBytes)
		return out, s.frameSeq
	case <-timer.C:
		return nil, sinceSeq
	case <-ctx.Done():
		return nil, sinceSeq
	}
}

func (s *browserSession) touch() {
	s.mu.Lock()
	s.lastActiveAt = time.Now().UTC()
	s.mu.Unlock()
}

func (s *browserSession) currentURL() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pageURL
}

func (s *browserSession) clearMedia() {
	s.mediaMu.Lock()
	s.items = s.items[:0]
	s.mediaMu.Unlock()
}

func (s *browserSession) listMedia() []CapturedMedia {
	s.mediaMu.Lock()
	defer s.mediaMu.Unlock()
	out := make([]CapturedMedia, len(s.items))
	copy(out, s.items)
	return out
}

func (s *browserSession) getMedia(id string) (CapturedMedia, bool) {
	s.mediaMu.Lock()
	defer s.mediaMu.Unlock()
	for _, it := range s.items {
		if it.ID == id {
			return it, true
		}
	}
	return CapturedMedia{}, false
}

func (s *browserSession) info(idleTimeout time.Duration) SessionInfo {
	s.mu.Lock()
	id := s.id
	uid := s.userID
	u := s.pageURL
	title := s.pageTitle
	bp := s.blockPopups
	bpc := s.blockedPopups
	started := s.startedAt
	lastAct := s.lastActiveAt
	s.mu.Unlock()

	s.frameMu.Lock()
	fseq := s.frameSeq
	s.frameMu.Unlock()

	s.mediaMu.Lock()
	mc := len(s.items)
	s.mediaMu.Unlock()

	rem := int(idleTimeout.Seconds() - time.Since(lastAct).Seconds())
	if rem < 0 {
		rem = 0
	}

	return SessionInfo{
		ID:            id,
		UserID:        uid,
		URL:           u,
		Title:         title,
		Width:         ViewportWidth,
		Height:        ViewportHeight,
		BlockPopups:   bp,
		BlockedPopups: bpc,
		FrameSeq:      fseq,
		MediaCount:    mc,
		StartedAt:     started.Format(time.RFC3339),
		LastActiveAt:  lastAct.Format(time.RFC3339),
		IdleRemainSec: rem,
	}
}

func (s *browserSession) markClosed() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
}

func (s *browserSession) shutdown() {
	s.markClosed()
	if s.cdp != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		_, _ = s.cdp.Call(ctx, "", "Browser.close", nil)
		cancel()
		s.cdp.Close()
	}
	// Give Chrome a brief moment to exit gracefully after Browser.close, then force-kill if still alive.
	if s.exitDone != nil {
		select {
		case <-s.exitDone:
		case <-time.After(400 * time.Millisecond):
			if s.cmd != nil && s.cmd.Process != nil {
				_ = s.cmd.Process.Kill()
			}
			select {
			case <-s.exitDone:
			case <-time.After(1200 * time.Millisecond):
			}
		}
	} else if s.cmd != nil && s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
	}
	if s.profileDir != "" {
		if err := os.RemoveAll(s.profileDir); err != nil {
			// Retry brief removal because Windows Chromium may release SQLite/profile locks ~200ms after kill.
			go func(dir string) {
				for i := 0; i < 6; i++ {
					time.Sleep(250 * time.Millisecond)
					if err := os.RemoveAll(dir); err == nil {
						return
					}
				}
			}(s.profileDir)
		}
	}
}

func clampFloat(v, minV, maxV float64) float64 {
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}
