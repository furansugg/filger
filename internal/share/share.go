package share

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/filger/filger/internal/auth"
)

var (
	ErrShareNotFound      = errors.New("share link not found")
	ErrShareRevoked       = errors.New("share link has been revoked")
	ErrShareExpired       = errors.New("share link has expired")
	ErrShareLimitReached  = errors.New("share download limit reached")
	ErrSharePasswordWrong = errors.New("invalid share password")
)

type Share struct {
	ID             string `json:"id"`
	Token          string `json:"token"`
	MountID        string `json:"mountId"`
	MountName      string `json:"mountName,omitempty"`
	RelPath        string `json:"relPath"`
	IsDir          bool   `json:"isDir"`
	Label          string `json:"label"`
	CreatedBy      string `json:"createdBy"`
	CreatedByName  string `json:"createdByName,omitempty"`
	HasPassword    bool   `json:"hasPassword"`
	PasswordHash   string `json:"-"`
	ExpiresAt      string `json:"expiresAt"`
	MaxDownloads   int    `json:"maxDownloads"`
	DownloadCount  int    `json:"downloadCount"`
	RevokedAt      string `json:"revokedAt"`
	LastAccessedAt string `json:"lastAccessedAt"`
	CreatedAt      string `json:"createdAt"`
}

type CreateInput struct {
	MountID      string
	RelPath      string
	IsDir        bool
	Label        string
	CreatedBy    string
	Password     string
	ExpiresHours int
	MaxDownloads int
}

type Service struct {
	db *sql.DB
}

func NewService(db *sql.DB) *Service {
	return &Service{db: db}
}

func (s *Service) Create(ctx context.Context, in CreateInput) (*Share, error) {
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)

	var passHash string
	if strings.TrimSpace(in.Password) != "" {
		h, err := auth.HashPassword(in.Password)
		if err != nil {
			return nil, err
		}
		passHash = h
	}

	now := time.Now().UTC()
	var expiresAt string
	if in.ExpiresHours > 0 {
		expiresAt = now.Add(time.Duration(in.ExpiresHours) * time.Hour).Format(time.RFC3339)
	}

	label := strings.TrimSpace(in.Label)
	if label == "" {
		label = path.Base(in.RelPath)
		if label == "/" || label == "." {
			label = in.MountID
		}
	}

	isDirInt := 0
	if in.IsDir {
		isDirInt = 1
	}

	sh := &Share{
		ID:            uuid.NewString(),
		Token:         token,
		MountID:       in.MountID,
		RelPath:       auth.NormalizeSubpath(in.RelPath),
		IsDir:         in.IsDir,
		Label:         label,
		CreatedBy:     in.CreatedBy,
		HasPassword:   passHash != "",
		PasswordHash:  passHash,
		ExpiresAt:     expiresAt,
		MaxDownloads:  in.MaxDownloads,
		DownloadCount: 0,
		CreatedAt:     now.Format(time.RFC3339),
	}

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO shares (id, token, mount_id, rel_path, is_dir, label, created_by, password_hash, expires_at, max_downloads, download_count, revoked_at, last_accessed_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', ?)
	`, sh.ID, sh.Token, sh.MountID, sh.RelPath, isDirInt, sh.Label, sh.CreatedBy, sh.PasswordHash, sh.ExpiresAt, sh.MaxDownloads, sh.CreatedAt)
	if err != nil {
		return nil, err
	}
	return sh, nil
}

func (s *Service) List(ctx context.Context, user *auth.User) ([]Share, error) {
	query := `
		SELECT s.id, s.token, s.mount_id, m.name, s.rel_path, s.is_dir, s.label,
		       s.created_by, u.username, s.password_hash, s.expires_at, s.max_downloads,
		       s.download_count, s.revoked_at, s.last_accessed_at, s.created_at
		FROM shares s
		JOIN mounts m ON m.id = s.mount_id
		JOIN users u ON u.id = s.created_by
	`
	var args []any
	if user.Role != "admin" {
		query += " WHERE s.created_by = ?"
		args = append(args, user.ID)
	}
	query += " ORDER BY s.created_at DESC"

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]Share, 0)
	for rows.Next() {
		var sh Share
		var isDirInt int
		if err := rows.Scan(&sh.ID, &sh.Token, &sh.MountID, &sh.MountName, &sh.RelPath, &isDirInt, &sh.Label,
			&sh.CreatedBy, &sh.CreatedByName, &sh.PasswordHash, &sh.ExpiresAt, &sh.MaxDownloads,
			&sh.DownloadCount, &sh.RevokedAt, &sh.LastAccessedAt, &sh.CreatedAt); err != nil {
			return nil, err
		}
		sh.IsDir = isDirInt == 1
		sh.HasPassword = sh.PasswordHash != ""
		out = append(out, sh)
	}
	return out, rows.Err()
}

func (s *Service) GetByToken(ctx context.Context, token string) (*Share, error) {
	var sh Share
	var isDirInt int
	err := s.db.QueryRowContext(ctx, `
		SELECT s.id, s.token, s.mount_id, m.name, s.rel_path, s.is_dir, s.label,
		       s.created_by, u.username, s.password_hash, s.expires_at, s.max_downloads,
		       s.download_count, s.revoked_at, s.last_accessed_at, s.created_at
		FROM shares s
		JOIN mounts m ON m.id = s.mount_id
		JOIN users u ON u.id = s.created_by
		WHERE s.token = ?
	`, token).Scan(&sh.ID, &sh.Token, &sh.MountID, &sh.MountName, &sh.RelPath, &isDirInt, &sh.Label,
		&sh.CreatedBy, &sh.CreatedByName, &sh.PasswordHash, &sh.ExpiresAt, &sh.MaxDownloads,
		&sh.DownloadCount, &sh.RevokedAt, &sh.LastAccessedAt, &sh.CreatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrShareNotFound
		}
		return nil, err
	}
	sh.IsDir = isDirInt == 1
	sh.HasPassword = sh.PasswordHash != ""
	return &sh, nil
}

func (s *Service) ValidateActive(sh *Share) error {
	if sh == nil {
		return ErrShareNotFound
	}
	if sh.RevokedAt != "" {
		return ErrShareRevoked
	}
	if sh.ExpiresAt != "" {
		exp, err := time.Parse(time.RFC3339, sh.ExpiresAt)
		if err == nil && time.Now().UTC().After(exp) {
			return ErrShareExpired
		}
	}
	if sh.MaxDownloads > 0 && sh.DownloadCount >= sh.MaxDownloads {
		return ErrShareLimitReached
	}
	return nil
}

func (s *Service) VerifyPassword(sh *Share, password string) bool {
	if !sh.HasPassword {
		return true
	}
	ok, err := auth.VerifyPassword(password, sh.PasswordHash)
	return err == nil && ok
}

func (s *Service) RecordAccess(ctx context.Context, shareID string, isDownload bool) error {
	now := time.Now().UTC().Format(time.RFC3339)
	if isDownload {
		_, err := s.db.ExecContext(ctx, `UPDATE shares SET download_count = download_count + 1, last_accessed_at = ? WHERE id = ?`, now, shareID)
		return err
	}
	_, err := s.db.ExecContext(ctx, `UPDATE shares SET last_accessed_at = ? WHERE id = ?`, now, shareID)
	return err
}

func (s *Service) Revoke(ctx context.Context, shareID string, user *auth.User) error {
	now := time.Now().UTC().Format(time.RFC3339)
	if user.Role == "admin" {
		_, err := s.db.ExecContext(ctx, `UPDATE shares SET revoked_at = ? WHERE id = ?`, now, shareID)
		return err
	}
	res, err := s.db.ExecContext(ctx, `UPDATE shares SET revoked_at = ? WHERE id = ? AND created_by = ?`, now, shareID, user.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrShareNotFound
	}
	return nil
}

func (s *Service) Delete(ctx context.Context, shareID string, user *auth.User) error {
	if user.Role == "admin" {
		_, err := s.db.ExecContext(ctx, `DELETE FROM shares WHERE id = ?`, shareID)
		return err
	}
	res, err := s.db.ExecContext(ctx, `DELETE FROM shares WHERE id = ? AND created_by = ?`, shareID, user.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrShareNotFound
	}
	return nil
}
