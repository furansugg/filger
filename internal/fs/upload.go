package fs

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

var (
	ErrUploadNotFound = errors.New("upload session not found")
	ErrChunkOffset    = errors.New("invalid chunk offset")
	ErrChunkTooLarge  = errors.New("chunk exceeds max_upload_chunk_mb")
)

type UploadSession struct {
	ID            string    `json:"id"`
	UserID        string    `json:"userId"`
	MountID       string    `json:"mountId"`
	MountRoot     string    `json:"-"`
	FollowSymlink bool      `json:"-"`
	TargetDir     string    `json:"targetDir"`
	RelativePath  string    `json:"relativePath"`
	FileName      string    `json:"fileName"`
	TotalSize     int64     `json:"totalSize"`
	ReceivedBytes int64     `json:"receivedBytes"`
	Conflict      string    `json:"conflict"`
	PartPath      string    `json:"-"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

type UploadManager struct {
	mu           sync.Mutex
	tempDir      string
	maxChunkSize int64
	sessions     map[string]*UploadSession
}

func NewUploadManager(tempDir string, maxChunkMB int64) *UploadManager {
	if maxChunkMB <= 0 {
		maxChunkMB = 32
	}
	_ = os.MkdirAll(tempDir, 0o750)
	return &UploadManager{
		tempDir:      tempDir,
		maxChunkSize: maxChunkMB * 1024 * 1024,
		sessions:     make(map[string]*UploadSession),
	}
}

func (m *UploadManager) MaxChunkBytes() int64 {
	return m.maxChunkSize
}

func (m *UploadManager) Init(userID, mountID, mountRoot string, followSymlinks bool, targetDir, relativePath, fileName string, totalSize int64, conflict string) (*UploadSession, error) {
	if totalSize < 0 {
		return nil, errors.New("invalid total size")
	}
	relClean, err := normalizeUploadRelPath(relativePath, fileName)
	if err != nil {
		return nil, err
	}
	// Validate target path strictly before creating upload session.
	fullVirtual := path.Join(targetDir, relClean)
	if _, _, err := ResolveSafePath(mountRoot, fullVirtual, followSymlinks); err != nil {
		return nil, err
	}

	id := uuid.NewString()
	partPath := filepath.Join(m.tempDir, id+".part")
	f, err := os.Create(partPath)
	if err != nil {
		return nil, err
	}
	_ = f.Close()

	now := time.Now().UTC()
	sess := &UploadSession{
		ID:            id,
		UserID:        userID,
		MountID:       mountID,
		MountRoot:     mountRoot,
		FollowSymlink: followSymlinks,
		TargetDir:     targetDir,
		RelativePath:  relClean,
		FileName:      path.Base(relClean),
		TotalSize:     totalSize,
		ReceivedBytes: 0,
		Conflict:      conflict,
		PartPath:      partPath,
		CreatedAt:     now,
		UpdatedAt:     now,
	}

	m.mu.Lock()
	m.sessions[id] = sess
	m.mu.Unlock()
	return sess, nil
}

func (m *UploadManager) Get(id, userID string) (*UploadSession, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sess, ok := m.sessions[id]
	if !ok || sess.UserID != userID {
		return nil, ErrUploadNotFound
	}
	cp := *sess
	return &cp, nil
}

func (m *UploadManager) WriteChunk(id, userID string, offset int64, body io.Reader) (*UploadSession, error) {
	m.mu.Lock()
	sess, ok := m.sessions[id]
	if !ok || sess.UserID != userID {
		m.mu.Unlock()
		return nil, ErrUploadNotFound
	}
	if offset < 0 || offset != sess.ReceivedBytes {
		m.mu.Unlock()
		return nil, fmt.Errorf("%w: expected %d, got %d", ErrChunkOffset, sess.ReceivedBytes, offset)
	}
	partPath := sess.PartPath
	m.mu.Unlock()

	f, err := os.OpenFile(partPath, os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		_ = f.Close()
		return nil, err
	}

	limited := io.LimitReader(body, m.maxChunkSize+1)
	n, err := io.Copy(f, limited)
	closeErr := f.Close()
	if err != nil {
		return nil, err
	}
	if closeErr != nil {
		return nil, closeErr
	}
	if n > m.maxChunkSize {
		return nil, ErrChunkTooLarge
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	sess, ok = m.sessions[id]
	if !ok {
		return nil, ErrUploadNotFound
	}
	sess.ReceivedBytes += n
	sess.UpdatedAt = time.Now().UTC()
	cp := *sess
	return &cp, nil
}

func (m *UploadManager) Complete(id, userID string) (*FileEntry, error) {
	m.mu.Lock()
	sess, ok := m.sessions[id]
	if !ok || sess.UserID != userID {
		m.mu.Unlock()
		return nil, ErrUploadNotFound
	}
	delete(m.sessions, id)
	m.mu.Unlock()

	defer func() { _ = os.Remove(sess.PartPath) }()

	if sess.TotalSize > 0 && sess.ReceivedBytes != sess.TotalSize {
		return nil, fmt.Errorf("incomplete upload: received %d of %d bytes", sess.ReceivedBytes, sess.TotalSize)
	}

	fullVirtual := path.Join(sess.TargetDir, sess.RelativePath)
	absTarget, cleanVirtual, err := ResolveSafePath(sess.MountRoot, fullVirtual, sess.FollowSymlink)
	if err != nil {
		return nil, err
	}
	parentDir := filepath.Dir(absTarget)
	if err := os.MkdirAll(parentDir, 0o755); err != nil {
		return nil, err
	}

	finalAbs, finalName, err := resolveConflictTarget(parentDir, filepath.Base(absTarget), sess.Conflict)
	if err != nil {
		return nil, err
	}
	if finalAbs == "" {
		return StatEntry(sess.MountRoot, cleanVirtual, sess.FollowSymlink)
	}

	if err := movePartFile(sess.PartPath, finalAbs); err != nil {
		return nil, err
	}
	finalVirtual := path.Join(path.Dir(cleanVirtual), finalName)
	return StatEntry(sess.MountRoot, finalVirtual, sess.FollowSymlink)
}

func (m *UploadManager) Cancel(id, userID string) error {
	m.mu.Lock()
	sess, ok := m.sessions[id]
	if !ok || sess.UserID != userID {
		m.mu.Unlock()
		return ErrUploadNotFound
	}
	delete(m.sessions, id)
	m.mu.Unlock()
	_ = os.Remove(sess.PartPath)
	return nil
}

func (m *UploadManager) CleanupStale(maxAge time.Duration) {
	cutoff := time.Now().UTC().Add(-maxAge)
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, sess := range m.sessions {
		if sess.UpdatedAt.Before(cutoff) {
			_ = os.Remove(sess.PartPath)
			delete(m.sessions, id)
		}
	}
}

func SaveDirectUpload(mountRoot string, followSymlinks bool, targetDir, relativePath, fileName string, conflict string, src io.Reader) (*FileEntry, error) {
	relClean, err := normalizeUploadRelPath(relativePath, fileName)
	if err != nil {
		return nil, err
	}
	fullVirtual := path.Join(targetDir, relClean)
	absTarget, cleanVirtual, err := ResolveSafePath(mountRoot, fullVirtual, followSymlinks)
	if err != nil {
		return nil, err
	}
	parentDir := filepath.Dir(absTarget)
	if err := os.MkdirAll(parentDir, 0o755); err != nil {
		return nil, err
	}
	finalAbs, finalName, err := resolveConflictTarget(parentDir, filepath.Base(absTarget), conflict)
	if err != nil {
		return nil, err
	}
	if finalAbs == "" {
		return StatEntry(mountRoot, cleanVirtual, followSymlinks)
	}

	tmp, err := os.CreateTemp(parentDir, ".filger-up-*")
	if err != nil {
		return nil, err
	}
	tmpPath := tmp.Name()
	if _, err := io.Copy(tmp, src); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
		return nil, err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return nil, err
	}
	if err := movePartFile(tmpPath, finalAbs); err != nil {
		_ = os.Remove(tmpPath)
		return nil, err
	}
	finalVirtual := path.Join(path.Dir(cleanVirtual), finalName)
	return StatEntry(mountRoot, finalVirtual, followSymlinks)
}

func movePartFile(srcPart, dstAbs string) error {
	if err := os.Rename(srcPart, dstAbs); err == nil {
		return nil
	}
	// Cross-drive move fallback (e.g. data_dir on C: and mount on D:).
	if err := copyFile(srcPart, dstAbs, 0o644); err != nil {
		return err
	}
	_ = os.Remove(srcPart)
	return nil
}

func normalizeUploadRelPath(relativePath, fileName string) (string, error) {
	raw := strings.TrimSpace(relativePath)
	if raw == "" {
		raw = strings.TrimSpace(fileName)
	}
	raw = strings.ReplaceAll(raw, "\\", "/")
	raw = strings.TrimPrefix(raw, "/")
	if raw == "" {
		return "", ErrInvalidName
	}
	parts := strings.Split(raw, "/")
	clean := make([]string, 0, len(parts))
	for _, p := range parts {
		if p == "" || p == "." {
			continue
		}
		if err := ValidateSegment(p); err != nil {
			return "", err
		}
		clean = append(clean, p)
	}
	if len(clean) == 0 {
		return "", ErrInvalidName
	}
	return path.Join(clean...), nil
}
