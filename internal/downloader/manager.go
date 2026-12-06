package downloader

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	filgerfs "github.com/filger/filger/internal/fs"
)

type Status string

const (
	StatusQueued   Status = "queued"
	StatusRunning  Status = "running"
	StatusPaused   Status = "paused"
	StatusDone     Status = "done"
	StatusFailed   Status = "failed"
	StatusCanceled Status = "canceled"
)

var (
	ErrDisabled         = errors.New("remote downloader is disabled by configuration")
	ErrTaskNotFound     = errors.New("download task not found")
	ErrForbiddenTask    = errors.New("you do not have permission to manage this download")
	ErrNotPausable      = errors.New("only active direct HTTP downloads can be paused")
	ErrNotResumable     = errors.New("download task is not paused")
	ErrNotRetryable     = errors.New("only failed or canceled downloads can be retried")
	ErrFileTooLarge     = errors.New("remote file exceeds configured maximum download size")
	ErrEngineMissing    = errors.New("required download engine is not installed on server")
)

type SubtitleTarget struct {
	Lang string `json:"lang"`
	URL  string `json:"url"`
	Ext  string `json:"ext,omitempty"`
}

type Task struct {
	ID              string            `json:"id"`
	UserID          string            `json:"userId"`
	MountID         string            `json:"mountId"`
	MountName       string            `json:"mountName,omitempty"`
	TargetDir       string            `json:"targetDir"`
	URL             string            `json:"url"`
	Engine          string            `json:"engine"`
	ResolvedEngine  string            `json:"resolvedEngine"`
	Filename        string            `json:"filename"`
	ResultPath      string            `json:"resultPath,omitempty"`
	Quality         string            `json:"quality"`
	AudioOnly       bool              `json:"audioOnly"`
	SubtitleLangs   string            `json:"subtitleLangs,omitempty"`
	SubtitleAuto    bool              `json:"subtitleAuto,omitempty"`
	SubtitleURL     string            `json:"subtitleUrl,omitempty"`
	SubtitleTargets []SubtitleTarget  `json:"subtitleTargets,omitempty"`
	Headers         map[string]string `json:"-"`
	Status          Status            `json:"status"`
	DownloadedBytes int64             `json:"downloadedBytes"`
	TotalBytes      int64             `json:"totalBytes"`
	SpeedBps        int64             `json:"speedBps"`
	EtaSec          int64             `json:"etaSec"`
	Progress        int               `json:"progress"`
	ETag            string            `json:"-"`
	LastModified    string            `json:"-"`
	Resumable       bool              `json:"resumable"`
	Error           string            `json:"error,omitempty"`
	CreatedAt       string            `json:"createdAt"`
	UpdatedAt       string            `json:"updatedAt"`
	CompletedAt     string            `json:"completedAt,omitempty"`
}

type StatusInfo struct {
	Enabled             bool   `json:"enabled"`
	HTTPReady           bool   `json:"httpReady"`
	FFmpegReady         bool   `json:"ffmpegReady"`
	FFmpegVersion       string `json:"ffmpegVersion,omitempty"`
	YtdlpReady          bool   `json:"ytdlpReady"`
	YtdlpVersion        string `json:"ytdlpVersion,omitempty"`
	YtdlpManaged        bool   `json:"ytdlpManaged"`
	MaxConcurrent       int    `json:"maxConcurrent"`
	MaxFileSizeMB       int64  `json:"maxFileSizeMb"`
	AllowPrivateIPs     bool   `json:"allowPrivateIps"`
	ConcurrentFragments int    `json:"concurrentFragments"`
}

type EnqueueRequest struct {
	UserID         string
	MountID        string
	MountRoot      string
	MountName      string
	FollowSymlinks bool
	TargetDir      string
	URL            string
	Engine         string // "auto" | "http" | "stream" | "ytdlp"
	Filename       string
	Quality         string // "best" | "1080p" | "720p" | "480p" | "360p" | "audio-mp3" | "audio-m4a"
	AudioOnly       bool
	SubtitleLangs   string // comma-separated language codes for yt-dlp (e.g. "id,en")
	SubtitleAuto    bool
	SubtitleURL     string // optional direct .ass/.ssa/.srt/.vtt URL to save alongside video
	SubtitleTargets []SubtitleTarget
	Headers         map[string]string
}

type ManagerConfig struct {
	Enabled             bool
	StagingDir          string
	ManagedBinDir       string
	FFmpegPath          string
	FFprobePath         string
	YtdlpPath           string
	MaxConcurrent       int
	MaxFileSizeMB       int64
	AllowPrivateIPs     bool
	ConcurrentFragments int
	ResolveMount        func(ctx context.Context, mountID string) (rootPath string, followSymlinks bool, err error)
	OnTaskFinished      func(task Task)
}

type activeWorker struct {
	cancel  context.CancelFunc
	pausing bool
	done    chan struct{}
}

type Manager struct {
	db                  *sql.DB
	cfg                 ManagerConfig
	ytdlpPath           string
	ytdlpVersion        string
	ytdlpManaged        bool
	ytdlpReleaseBaseURL string
	ffmpegVersion       string

	sem       chan struct{}
	mu        sync.Mutex
	installMu sync.Mutex
	active    map[string]*activeWorker
	live      map[string]Task
	subs      map[string]map[chan Task]struct{}
	closing   bool
}

func NewManager(db *sql.DB, cfg ManagerConfig) *Manager {
	if cfg.MaxConcurrent <= 0 {
		cfg.MaxConcurrent = 3
	}
	if cfg.ConcurrentFragments <= 0 {
		cfg.ConcurrentFragments = 8
	}
	_ = os.MkdirAll(cfg.StagingDir, 0o750)

	managed := false
	if cfg.YtdlpPath != "" && cfg.ManagedBinDir != "" {
		cleanBin := filepath.Clean(cfg.ManagedBinDir)
		cleanYtdlp := filepath.Clean(cfg.YtdlpPath)
		if strings.HasPrefix(strings.ToLower(cleanYtdlp), strings.ToLower(cleanBin)) {
			managed = true
		}
	}

	m := &Manager{
		db:           db,
		cfg:          cfg,
		ytdlpPath:    cfg.YtdlpPath,
		ytdlpManaged: managed,
		sem:          make(chan struct{}, cfg.MaxConcurrent),
		active:       make(map[string]*activeWorker),
		live:         make(map[string]Task),
		subs:         make(map[string]map[chan Task]struct{}),
	}

	if cfg.YtdlpPath != "" {
		m.ytdlpVersion = "ready"
		ytPath := cfg.YtdlpPath
		go func() {
			ver := detectBinaryVersion(ytPath, "--version")
			m.mu.Lock()
			if m.ytdlpPath == ytPath {
				m.ytdlpVersion = ver
			}
			m.mu.Unlock()
		}()
	}
	if cfg.FFmpegPath != "" {
		m.ffmpegVersion = detectBinaryVersion(cfg.FFmpegPath, "-version")
	}

	m.recoverInterruptedTasks()
	return m
}

func (m *Manager) getYtdlp() (binPath, version string, managed bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.ytdlpPath, m.ytdlpVersion, m.ytdlpManaged
}

func (m *Manager) Close() {
	m.mu.Lock()
	m.closing = true
	workers := make([]*activeWorker, 0, len(m.active))
	for _, w := range m.active {
		w.cancel()
		workers = append(workers, w)
	}
	m.mu.Unlock()

	for _, w := range workers {
		select {
		case <-w.done:
		case <-time.After(3 * time.Second):
		}
	}
}

func (m *Manager) Status() StatusInfo {
	ytPath, ytVer, ytManaged := m.getYtdlp()
	return StatusInfo{
		Enabled:             m.cfg.Enabled,
		HTTPReady:           true,
		FFmpegReady:         m.cfg.FFmpegPath != "",
		FFmpegVersion:       m.ffmpegVersion,
		YtdlpReady:          ytPath != "",
		YtdlpVersion:        ytVer,
		YtdlpManaged:        ytManaged,
		MaxConcurrent:       m.cfg.MaxConcurrent,
		MaxFileSizeMB:       m.cfg.MaxFileSizeMB,
		AllowPrivateIPs:     m.cfg.AllowPrivateIPs,
		ConcurrentFragments: m.cfg.ConcurrentFragments,
	}
}

func (m *Manager) recoverInterruptedTasks() {
	now := time.Now().UTC().Format(time.RFC3339)
	// Interrupted HTTP resumable tasks -> paused; others -> failed so user can one-click retry.
	_, _ = m.db.Exec(`
		UPDATE download_tasks
		SET status = CASE WHEN resolved_engine = 'http' AND resumable = 1 THEN 'paused' ELSE 'failed' END,
		    speed_bps = 0,
		    error = CASE WHEN resolved_engine = 'http' AND resumable = 1 THEN '' ELSE 'Interrupted by server restart — click Retry' END,
		    updated_at = ?
		WHERE status IN ('running', 'queued')
	`, now)
}

func (m *Manager) Subscribe(userID string) chan Task {
	ch := make(chan Task, 32)
	m.mu.Lock()
	if m.subs[userID] == nil {
		m.subs[userID] = make(map[chan Task]struct{})
	}
	m.subs[userID][ch] = struct{}{}
	m.mu.Unlock()
	return ch
}

func (m *Manager) Unsubscribe(userID string, ch chan Task) {
	m.mu.Lock()
	if userSubs := m.subs[userID]; userSubs != nil {
		delete(userSubs, ch)
		if len(userSubs) == 0 {
			delete(m.subs, userID)
		}
	}
	m.mu.Unlock()
	close(ch)
}

func (m *Manager) broadcast(task Task) {
	m.mu.Lock()
	if task.Status == StatusRunning || task.Status == StatusQueued {
		m.live[task.ID] = task
	} else {
		delete(m.live, task.ID)
	}
	for ch := range m.subs[task.UserID] {
		select {
		case ch <- task:
		default:
		}
	}
	m.mu.Unlock()
}

func (m *Manager) overlayLive(t *Task) {
	m.mu.Lock()
	lv, ok := m.live[t.ID]
	m.mu.Unlock()
	if !ok {
		return
	}
	t.Status = lv.Status
	if lv.ResolvedEngine != "" {
		t.ResolvedEngine = lv.ResolvedEngine
	}
	if lv.Filename != "" {
		t.Filename = lv.Filename
	}
	t.DownloadedBytes = lv.DownloadedBytes
	t.TotalBytes = lv.TotalBytes
	t.SpeedBps = lv.SpeedBps
	t.EtaSec = lv.EtaSec
	t.Progress = lv.Progress
	t.Resumable = lv.Resumable
	t.UpdatedAt = lv.UpdatedAt
}

func (m *Manager) Enqueue(ctx context.Context, req EnqueueRequest) (*Task, error) {
	if !m.cfg.Enabled {
		return nil, ErrDisabled
	}
	u, err := ValidateURL(ctx, req.URL, m.cfg.AllowPrivateIPs)
	if err != nil {
		return nil, err
	}

	// Ensure destination folder is valid and inside sandbox.
	targetDir := strings.TrimSpace(req.TargetDir)
	if targetDir == "" {
		targetDir = "/"
	}
	_, cleanDir, err := filgerfs.ResolveSafePath(req.MountRoot, targetDir, req.FollowSymlinks)
	if err != nil {
		return nil, err
	}

	engine := strings.ToLower(strings.TrimSpace(req.Engine))
	if engine == "" {
		engine = "auto"
	}
	switch engine {
	case "auto", "http", "stream", "ffmpeg", "ytdlp":
	default:
		engine = "auto"
	}

	quality := strings.ToLower(strings.TrimSpace(req.Quality))
	if quality == "" {
		quality = "best"
	}
	audioOnly := req.AudioOnly || quality == "audio-mp3" || quality == "audio-m4a"

	cleanHeaders := SanitizeHeaders(req.Headers)
	headersJSON := "{}"
	if len(cleanHeaders) > 0 {
		if b, err := json.Marshal(cleanHeaders); err == nil {
			headersJSON = string(b)
		}
	}

	// Validate optional external / detected subtitle URLs through the exact same SSRF guard.
	cleanSubLangs := sanitizeSubtitleLangs(req.SubtitleLangs)
	cleanSubURL := strings.TrimSpace(req.SubtitleURL)
	if cleanSubURL != "" {
		su, serr := ValidateURL(ctx, cleanSubURL, m.cfg.AllowPrivateIPs)
		if serr != nil {
			return nil, fmt.Errorf("subtitle URL rejected: %w", serr)
		}
		cleanSubURL = su.String()
	}
	var cleanSubTargets []SubtitleTarget
	for _, st := range req.SubtitleTargets {
		if len(cleanSubTargets) >= 12 {
			break
		}
		rawSub := strings.TrimSpace(st.URL)
		if rawSub == "" {
			continue
		}
		su, serr := ValidateURL(ctx, rawSub, m.cfg.AllowPrivateIPs)
		if serr != nil {
			return nil, fmt.Errorf("subtitle URL rejected: %w", serr)
		}
		cleanSubTargets = append(cleanSubTargets, SubtitleTarget{
			Lang: sanitizeSubLangCode(st.Lang),
			URL:  su.String(),
			Ext:  inferSubExtFromURL(su.String(), st.Ext),
		})
	}
	subTargetsJSON := "[]"
	if len(cleanSubTargets) > 0 {
		if b, err := json.Marshal(cleanSubTargets); err == nil {
			subTargetsJSON = string(b)
		}
	}

	customFilename := sanitizeFilename(req.Filename)
	now := time.Now().UTC().Format(time.RFC3339)

	t := &Task{
		ID:              uuid.NewString(),
		UserID:          req.UserID,
		MountID:         req.MountID,
		MountName:       req.MountName,
		TargetDir:       cleanDir,
		URL:             u.String(),
		Engine:          engine,
		Filename:        customFilename,
		Quality:         quality,
		AudioOnly:       audioOnly,
		SubtitleLangs:   cleanSubLangs,
		SubtitleAuto:    req.SubtitleAuto,
		SubtitleURL:     cleanSubURL,
		SubtitleTargets: cleanSubTargets,
		Headers:         cleanHeaders,
		Status:          StatusQueued,
		CreatedAt:       now,
		UpdatedAt:       now,
	}

	_, err = m.db.ExecContext(ctx, `
		INSERT INTO download_tasks (
			id, user_id, mount_id, target_dir, url, engine, resolved_engine, filename,
			result_path, quality, audio_only, headers_json, status, downloaded_bytes,
			total_bytes, speed_bps, progress, etag, last_modified, resumable, error,
			created_at, updated_at, completed_at,
			subtitle_langs, subtitle_auto, subtitle_url, subtitle_targets_json
		) VALUES (?, ?, ?, ?, ?, ?, '', ?, '', ?, ?, ?, 'queued', 0, 0, 0, 0, '', '', 0, '', ?, ?, '', ?, ?, ?, ?)
	`, t.ID, t.UserID, t.MountID, t.TargetDir, t.URL, t.Engine, t.Filename,
		t.Quality, boolInt(t.AudioOnly), headersJSON, now, now,
		t.SubtitleLangs, boolInt(t.SubtitleAuto), t.SubtitleURL, subTargetsJSON)
	if err != nil {
		return nil, fmt.Errorf("create download task: %w", err)
	}

	m.broadcast(*t)
	m.launchWorker(*t, req.MountRoot, req.FollowSymlinks)
	return t, nil
}

func (m *Manager) List(ctx context.Context, userID string, includeAll bool) ([]Task, error) {
	query := `
		SELECT d.id, d.user_id, d.mount_id, COALESCE(mo.name, d.mount_id), d.target_dir,
		       d.url, d.engine, d.resolved_engine, d.filename, d.result_path, d.quality,
		       d.audio_only, d.headers_json, d.status, d.downloaded_bytes, d.total_bytes,
		       d.speed_bps, d.progress, d.etag, d.last_modified, d.resumable, d.error,
		       d.created_at, d.updated_at, d.completed_at,
		       d.subtitle_langs, d.subtitle_auto, d.subtitle_url, d.subtitle_targets_json
		FROM download_tasks d
		LEFT JOIN mounts mo ON mo.id = d.mount_id
	`
	var args []any
	if !includeAll {
		query += ` WHERE d.user_id = ?`
		args = append(args, userID)
	}
	query += ` ORDER BY d.created_at DESC LIMIT 200`

	rows, err := m.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]Task, 0)
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, err
		}
		m.overlayLive(&t)
		out = append(out, t)
	}
	return out, rows.Err()
}

func (m *Manager) Get(ctx context.Context, id string) (*Task, error) {
	row := m.db.QueryRowContext(ctx, `
		SELECT d.id, d.user_id, d.mount_id, COALESCE(mo.name, d.mount_id), d.target_dir,
		       d.url, d.engine, d.resolved_engine, d.filename, d.result_path, d.quality,
		       d.audio_only, d.headers_json, d.status, d.downloaded_bytes, d.total_bytes,
		       d.speed_bps, d.progress, d.etag, d.last_modified, d.resumable, d.error,
		       d.created_at, d.updated_at, d.completed_at,
		       d.subtitle_langs, d.subtitle_auto, d.subtitle_url, d.subtitle_targets_json
		FROM download_tasks d
		LEFT JOIN mounts mo ON mo.id = d.mount_id
		WHERE d.id = ?
	`, id)
	t, err := scanTask(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrTaskNotFound
		}
		return nil, err
	}
	m.overlayLive(&t)
	return &t, nil
}

func (m *Manager) Pause(ctx context.Context, userID string, isAdmin bool, id string) (*Task, error) {
	t, err := m.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if !isAdmin && t.UserID != userID {
		return nil, ErrForbiddenTask
	}
	if t.Status != StatusRunning && t.Status != StatusQueued {
		return nil, ErrNotPausable
	}
	if t.ResolvedEngine != "" && t.ResolvedEngine != "http" {
		return nil, ErrNotPausable
	}

	m.mu.Lock()
	w, ok := m.active[id]
	if ok {
		w.pausing = true
		w.cancel()
	}
	m.mu.Unlock()

	if ok {
		select {
		case <-w.done:
		case <-time.After(3 * time.Second):
		}
		if fresh, ferr := m.Get(ctx, id); ferr == nil {
			t = fresh
			if t.Status == StatusDone {
				return t, nil
			}
		}
	}

	t.Status = StatusPaused
	t.SpeedBps = 0
	t.EtaSec = 0
	t.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	m.persistProgress(*t)
	m.broadcast(*t)
	return t, nil
}

func (m *Manager) Resume(ctx context.Context, userID string, isAdmin bool, id string) (*Task, error) {
	t, err := m.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if !isAdmin && t.UserID != userID {
		return nil, ErrForbiddenTask
	}
	if t.Status != StatusPaused {
		return nil, ErrNotResumable
	}
	if m.cfg.ResolveMount == nil {
		return nil, errors.New("mount resolver unavailable")
	}
	rootPath, followSym, err := m.cfg.ResolveMount(ctx, t.MountID)
	if err != nil {
		return nil, err
	}

	t.Status = StatusQueued
	t.Error = ""
	t.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	m.persistProgress(*t)
	m.broadcast(*t)
	m.launchWorker(*t, rootPath, followSym)
	return t, nil
}

func (m *Manager) Cancel(ctx context.Context, userID string, isAdmin bool, id string) (*Task, error) {
	t, err := m.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if !isAdmin && t.UserID != userID {
		return nil, ErrForbiddenTask
	}

	m.mu.Lock()
	w, ok := m.active[id]
	if ok {
		w.pausing = false
		w.cancel()
	}
	m.mu.Unlock()

	if ok {
		select {
		case <-w.done:
		case <-time.After(3 * time.Second):
		}
		if fresh, ferr := m.Get(ctx, id); ferr == nil {
			t = fresh
		}
	}

	m.cleanupStaging(id)
	t.Status = StatusCanceled
	t.SpeedBps = 0
	t.EtaSec = 0
	t.Error = ""
	t.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	m.persistProgress(*t)
	m.broadcast(*t)
	return t, nil
}

func (m *Manager) Retry(ctx context.Context, userID string, isAdmin bool, id string) (*Task, error) {
	t, err := m.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if !isAdmin && t.UserID != userID {
		return nil, ErrForbiddenTask
	}
	if t.Status != StatusFailed && t.Status != StatusCanceled {
		return nil, ErrNotRetryable
	}
	if m.cfg.ResolveMount == nil {
		return nil, errors.New("mount resolver unavailable")
	}
	rootPath, followSym, err := m.cfg.ResolveMount(ctx, t.MountID)
	if err != nil {
		return nil, err
	}

	m.cleanupStaging(id)
	t.Status = StatusQueued
	t.DownloadedBytes = 0
	t.TotalBytes = 0
	t.SpeedBps = 0
	t.EtaSec = 0
	t.Progress = 0
	t.Error = ""
	t.ResultPath = ""
	t.CompletedAt = ""
	t.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	m.persistProgress(*t)
	m.broadcast(*t)
	m.launchWorker(*t, rootPath, followSym)
	return t, nil
}

func (m *Manager) Delete(ctx context.Context, userID string, isAdmin bool, id string) error {
	t, err := m.Get(ctx, id)
	if err != nil {
		return err
	}
	if !isAdmin && t.UserID != userID {
		return ErrForbiddenTask
	}
	if t.Status == StatusRunning || t.Status == StatusQueued {
		_, _ = m.Cancel(ctx, userID, isAdmin, id)
	}
	m.cleanupStaging(id)
	_, err = m.db.ExecContext(ctx, `DELETE FROM download_tasks WHERE id = ?`, id)
	return err
}

func (m *Manager) ClearFinished(ctx context.Context, userID string, includeAll bool) (int64, error) {
	var (
		res sql.Result
		err error
	)
	if includeAll {
		res, err = m.db.ExecContext(ctx, `DELETE FROM download_tasks WHERE status IN ('done', 'failed', 'canceled')`)
	} else {
		res, err = m.db.ExecContext(ctx, `DELETE FROM download_tasks WHERE user_id = ? AND status IN ('done', 'failed', 'canceled')`, userID)
	}
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return n, nil
}

func (m *Manager) stagingPartPath(id string) string {
	return filepath.Join(m.cfg.StagingDir, id+".part")
}

func (m *Manager) stagingTaskDir(id string) string {
	return filepath.Join(m.cfg.StagingDir, id)
}

func (m *Manager) cleanupStaging(id string) {
	_ = os.Remove(m.stagingPartPath(id))
	_ = os.RemoveAll(m.stagingTaskDir(id))
}

func (m *Manager) persistProgress(t Task) {
	_, _ = m.db.Exec(`
		UPDATE download_tasks
		SET resolved_engine = ?, filename = ?, result_path = ?, status = ?,
		    downloaded_bytes = ?, total_bytes = ?, speed_bps = ?, progress = ?,
		    etag = ?, last_modified = ?, resumable = ?, error = ?,
		    updated_at = ?, completed_at = ?
		WHERE id = ?
	`, t.ResolvedEngine, t.Filename, t.ResultPath, string(t.Status),
		t.DownloadedBytes, t.TotalBytes, t.SpeedBps, t.Progress,
		t.ETag, t.LastModified, boolInt(t.Resumable), t.Error,
		t.UpdatedAt, t.CompletedAt, t.ID)
}

func (m *Manager) launchWorker(task Task, mountRoot string, followSymlinks bool) {
	wctx, cancel := context.WithCancel(context.Background())
	w := &activeWorker{
		cancel: cancel,
		done:   make(chan struct{}),
	}

	m.mu.Lock()
	if m.closing {
		m.mu.Unlock()
		cancel()
		close(w.done)
		return
	}
	m.active[task.ID] = w
	m.mu.Unlock()

	go func() {
		defer close(w.done)
		defer func() {
			m.mu.Lock()
			if m.active[task.ID] == w {
				delete(m.active, task.ID)
			}
			m.mu.Unlock()
		}()

		// Acquire concurrency slot while honoring pause/cancel.
		select {
		case m.sem <- struct{}{}:
			defer func() { <-m.sem }()
		case <-wctx.Done():
			return
		}

		t := task
		t.Status = StatusRunning
		t.Error = ""
		t.UpdatedAt = time.Now().UTC().Format(time.RFC3339)

		err := m.executeTask(wctx, &t, mountRoot, followSymlinks)

		// Check whether worker was intentionally paused or canceled.
		m.mu.Lock()
		wasPausing := w.pausing
		m.mu.Unlock()

		if err != nil {
			if errors.Is(err, context.Canceled) || wctx.Err() != nil {
				if wasPausing {
					t.Status = StatusPaused
					t.SpeedBps = 0
					t.EtaSec = 0
					t.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
					m.persistProgress(t)
					m.broadcast(t)
				}
				return
			}
			m.cleanupStaging(t.ID)
			t.Status = StatusFailed
			t.SpeedBps = 0
			t.EtaSec = 0
			t.Error = err.Error()
			t.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			m.persistProgress(t)
			m.broadcast(t)
			if m.cfg.OnTaskFinished != nil {
				m.cfg.OnTaskFinished(t)
			}
			return
		}

		now := time.Now().UTC().Format(time.RFC3339)
		t.Status = StatusDone
		t.Progress = 100
		t.SpeedBps = 0
		t.EtaSec = 0
		t.Error = ""
		t.UpdatedAt = now
		t.CompletedAt = now
		m.persistProgress(t)
		m.broadcast(t)
		if m.cfg.OnTaskFinished != nil {
			m.cfg.OnTaskFinished(t)
		}
	}()
}

type taskScanner interface {
	Scan(dest ...any) error
}

func scanTask(s taskScanner) (Task, error) {
	var (
		t              Task
		audioInt       int
		resumInt       int
		subAutoInt     int
		headersJSON    string
		subTargetsJSON string
		statusStr      string
	)
	err := s.Scan(
		&t.ID, &t.UserID, &t.MountID, &t.MountName, &t.TargetDir,
		&t.URL, &t.Engine, &t.ResolvedEngine, &t.Filename, &t.ResultPath, &t.Quality,
		&audioInt, &headersJSON, &statusStr, &t.DownloadedBytes, &t.TotalBytes,
		&t.SpeedBps, &t.Progress, &t.ETag, &t.LastModified, &resumInt, &t.Error,
		&t.CreatedAt, &t.UpdatedAt, &t.CompletedAt,
		&t.SubtitleLangs, &subAutoInt, &t.SubtitleURL, &subTargetsJSON,
	)
	if err != nil {
		return t, err
	}
	t.AudioOnly = audioInt == 1
	t.Resumable = resumInt == 1
	t.SubtitleAuto = subAutoInt == 1
	t.Status = Status(statusStr)
	if headersJSON != "" && headersJSON != "{}" {
		var hdrs map[string]string
		if json.Unmarshal([]byte(headersJSON), &hdrs) == nil {
			t.Headers = hdrs
		}
	}
	if subTargetsJSON != "" && subTargetsJSON != "[]" {
		var targets []SubtitleTarget
		if json.Unmarshal([]byte(subTargetsJSON), &targets) == nil {
			t.SubtitleTargets = targets
		}
	}
	if t.Status == StatusRunning && t.SpeedBps > 0 && t.TotalBytes > t.DownloadedBytes {
		t.EtaSec = (t.TotalBytes - t.DownloadedBytes) / t.SpeedBps
	}
	return t, nil
}

func sanitizeSubtitleLangs(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	parts := strings.Split(raw, ",")
	clean := make([]string, 0, len(parts))
	for _, p := range parts {
		c := sanitizeSubLangCode(p)
		if c != "" {
			clean = append(clean, c)
		}
		if len(clean) >= 12 {
			break
		}
	}
	return strings.Join(clean, ",")
}

func sanitizeSubLangCode(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	var b strings.Builder
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
		if b.Len() >= 20 {
			break
		}
	}
	return b.String()
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func detectBinaryVersion(binPath, flag string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, binPath, flag).Output()
	if err != nil {
		return "installed"
	}
	line := strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
	if flag == "-version" {
		fields := strings.Fields(line)
		if len(fields) >= 3 {
			return fields[2]
		}
	}
	if len(line) > 32 {
		return line[:32]
	}
	return line
}
