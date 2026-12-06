package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

var (
	ErrAlreadyInitialized = errors.New("filger is already initialized")
	ErrInvalidCredentials = errors.New("invalid username or password")
	ErrUserDisabled       = errors.New("user account is disabled")
	ErrSessionInvalid     = errors.New("session is invalid or expired")
	ErrUsernameInvalid    = errors.New("username must be 2-32 chars (letters, digits, _, -, .)")
	ErrMountNotFound      = errors.New("mount not found")
	ErrMountIDInvalid     = errors.New("mount id must be 2-32 lowercase letters, digits, or hyphens")
)

var (
	usernameRe = regexp.MustCompile(`^[a-zA-Z0-9._-]{2,32}$`)
	mountIDRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,31}$`)
)

type User struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Role        string `json:"role"`
	IsActive    bool   `json:"isActive"`
	CreatedAt   string `json:"createdAt"`
	UpdatedAt   string `json:"updatedAt"`
}

type Session struct {
	ID        string `json:"id"`
	UserID    string `json:"userId"`
	Token     string `json:"-"`
	CSRFToken string `json:"csrfToken"`
	IPAddress string `json:"ipAddress"`
	UserAgent string `json:"userAgent"`
	ExpiresAt string `json:"expiresAt"`
	CreatedAt string `json:"createdAt"`
}

type Service struct {
	db            *sql.DB
	sessionTTL    time.Duration
	lastSeenMu    sync.Mutex
	lastSeenTouch map[string]time.Time
}

func NewService(db *sql.DB, sessionTTLHours int) *Service {
	if sessionTTLHours <= 0 {
		sessionTTLHours = 168
	}
	return &Service{
		db:            db,
		sessionTTL:    time.Duration(sessionTTLHours) * time.Hour,
		lastSeenTouch: make(map[string]time.Time),
	}
}

func (s *Service) NeedsSetup(ctx context.Context) (bool, error) {
	var count int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(1) FROM users`).Scan(&count); err != nil {
		return false, err
	}
	return count == 0, nil
}

func (s *Service) InitialSetup(ctx context.Context, username, displayName, password string) (*User, error) {
	username = strings.TrimSpace(username)
	if !usernameRe.MatchString(username) {
		return nil, ErrUsernameInvalid
	}
	if strings.TrimSpace(displayName) == "" {
		displayName = username
	}
	hash, err := HashPassword(password)
	if err != nil {
		return nil, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(1) FROM users`).Scan(&count); err != nil {
		return nil, err
	}
	if count > 0 {
		return nil, ErrAlreadyInitialized
	}

	now := time.Now().UTC().Format(time.RFC3339)
	u := &User{
		ID:          uuid.NewString(),
		Username:    username,
		DisplayName: strings.TrimSpace(displayName),
		Role:        "admin",
		IsActive:    true,
		CreatedAt:   now,
		UpdatedAt:   now,
	}

	_, err = tx.ExecContext(ctx, `
		INSERT INTO users (id, username, display_name, password_hash, role, is_active, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 1, ?, ?)
	`, u.ID, u.Username, u.DisplayName, hash, u.Role, now, now)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return u, nil
}

func (s *Service) Authenticate(ctx context.Context, username, password, ip, ua string) (*User, *Session, error) {
	username = strings.TrimSpace(username)
	var u User
	var hash string
	var active int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, username, display_name, password_hash, role, is_active, created_at, updated_at
		FROM users WHERE username = ?
	`, username).Scan(&u.ID, &u.Username, &u.DisplayName, &hash, &u.Role, &active, &u.CreatedAt, &u.UpdatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil, ErrInvalidCredentials
		}
		return nil, nil, err
	}
	u.IsActive = active == 1

	ok, err := VerifyPassword(password, hash)
	if err != nil || !ok {
		return nil, nil, ErrInvalidCredentials
	}
	if !u.IsActive {
		return nil, nil, ErrUserDisabled
	}

	sess, err := s.CreateSession(ctx, u.ID, ip, ua)
	if err != nil {
		return nil, nil, err
	}
	return &u, sess, nil
}

func (s *Service) CreateSession(ctx context.Context, userID, ip, ua string) (*Session, error) {
	rawToken, err := randomToken(32)
	if err != nil {
		return nil, err
	}
	csrfToken, err := randomToken(24)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	exp := now.Add(s.sessionTTL)

	sess := &Session{
		ID:        uuid.NewString(),
		UserID:    userID,
		Token:     rawToken,
		CSRFToken: csrfToken,
		IPAddress: ip,
		UserAgent: truncate(ua, 240),
		ExpiresAt: exp.Format(time.RFC3339),
		CreatedAt: now.Format(time.RFC3339),
	}

	_, err = s.db.ExecContext(ctx, `
		INSERT INTO sessions (id, user_id, token_hash, csrf_token, ip_address, user_agent, expires_at, last_seen_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, sess.ID, sess.UserID, hashToken(rawToken), sess.CSRFToken, sess.IPAddress, sess.UserAgent, sess.ExpiresAt, sess.CreatedAt, sess.CreatedAt)
	if err != nil {
		return nil, err
	}
	return sess, nil
}

func (s *Service) ValidateSession(ctx context.Context, rawToken string) (*User, *Session, error) {
	if strings.TrimSpace(rawToken) == "" {
		return nil, nil, ErrSessionInvalid
	}
	var u User
	var sess Session
	var active int
	err := s.db.QueryRowContext(ctx, `
		SELECT s.id, s.user_id, s.csrf_token, s.ip_address, s.user_agent, s.expires_at, s.created_at,
		       u.id, u.username, u.display_name, u.role, u.is_active, u.created_at, u.updated_at
		FROM sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ?
	`, hashToken(rawToken)).Scan(
		&sess.ID, &sess.UserID, &sess.CSRFToken, &sess.IPAddress, &sess.UserAgent, &sess.ExpiresAt, &sess.CreatedAt,
		&u.ID, &u.Username, &u.DisplayName, &u.Role, &active, &u.CreatedAt, &u.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil, ErrSessionInvalid
		}
		return nil, nil, err
	}
	u.IsActive = active == 1
	if !u.IsActive {
		return nil, nil, ErrUserDisabled
	}

	exp, err := time.Parse(time.RFC3339, sess.ExpiresAt)
	if err != nil || time.Now().UTC().After(exp) {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE id = ?`, sess.ID)
		return nil, nil, ErrSessionInvalid
	}

	// Throttle last_seen_at writes to at most once every 5 minutes per session so
	// high-frequency video Range / HLS segment / thumbnail requests don't contend on SQLite writes.
	now := time.Now().UTC()
	shouldTouch := false
	s.lastSeenMu.Lock()
	if prev, ok := s.lastSeenTouch[sess.ID]; !ok || now.Sub(prev) >= 5*time.Minute {
		s.lastSeenTouch[sess.ID] = now
		shouldTouch = true
	}
	s.lastSeenMu.Unlock()
	if shouldTouch {
		_, _ = s.db.ExecContext(ctx, `UPDATE sessions SET last_seen_at = ? WHERE id = ?`, now.Format(time.RFC3339), sess.ID)
	}
	return &u, &sess, nil
}

func (s *Service) RevokeSession(ctx context.Context, sessionID string) error {
	s.lastSeenMu.Lock()
	delete(s.lastSeenTouch, sessionID)
	s.lastSeenMu.Unlock()
	_, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE id = ?`, sessionID)
	return err
}

func (s *Service) RevokeAllUserSessions(ctx context.Context, userID string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
	return err
}

func (s *Service) PurgeExpiredSessions(ctx context.Context) {
	_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at < ?`, time.Now().UTC().Format(time.RFC3339))
}

func (s *Service) ChangePassword(ctx context.Context, userID, currentPassword, newPassword string) error {
	var hash string
	if err := s.db.QueryRowContext(ctx, `SELECT password_hash FROM users WHERE id = ?`, userID).Scan(&hash); err != nil {
		return err
	}
	ok, err := VerifyPassword(currentPassword, hash)
	if err != nil || !ok {
		return ErrInvalidCredentials
	}
	newHash, err := HashPassword(newPassword)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if _, err := s.db.ExecContext(ctx, `UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`, newHash, now, userID); err != nil {
		return err
	}
	return nil
}

func (s *Service) CreateUser(ctx context.Context, username, displayName, password, role string) (*User, error) {
	username = strings.TrimSpace(username)
	if !usernameRe.MatchString(username) {
		return nil, ErrUsernameInvalid
	}
	if role != "admin" && role != "user" {
		return nil, errors.New("role must be 'admin' or 'user'")
	}
	if strings.TrimSpace(displayName) == "" {
		displayName = username
	}
	hash, err := HashPassword(password)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	u := &User{
		ID:          uuid.NewString(),
		Username:    username,
		DisplayName: strings.TrimSpace(displayName),
		Role:        role,
		IsActive:    true,
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO users (id, username, display_name, password_hash, role, is_active, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 1, ?, ?)
	`, u.ID, u.Username, u.DisplayName, hash, u.Role, now, now)
	if err != nil {
		return nil, fmt.Errorf("create user: %w", err)
	}
	return u, nil
}

func (s *Service) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, username, display_name, role, is_active, created_at, updated_at
		FROM users ORDER BY created_at ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var users []User
	for rows.Next() {
		var u User
		var active int
		if err := rows.Scan(&u.ID, &u.Username, &u.DisplayName, &u.Role, &active, &u.CreatedAt, &u.UpdatedAt); err != nil {
			return nil, err
		}
		u.IsActive = active == 1
		users = append(users, u)
	}
	if users == nil {
		users = []User{}
	}
	return users, rows.Err()
}

func (s *Service) UpdateUser(ctx context.Context, userID string, displayName, role, newPassword *string, isActive *bool) (*User, error) {
	var u User
	var active int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, username, display_name, role, is_active, created_at, updated_at
		FROM users WHERE id = ?
	`, userID).Scan(&u.ID, &u.Username, &u.DisplayName, &u.Role, &active, &u.CreatedAt, &u.UpdatedAt)
	if err != nil {
		return nil, err
	}
	u.IsActive = active == 1

	if displayName != nil && strings.TrimSpace(*displayName) != "" {
		u.DisplayName = strings.TrimSpace(*displayName)
	}
	if role != nil {
		if *role != "admin" && *role != "user" {
			return nil, errors.New("role must be 'admin' or 'user'")
		}
		u.Role = *role
	}
	if isActive != nil {
		u.IsActive = *isActive
	}
	now := time.Now().UTC().Format(time.RFC3339)
	u.UpdatedAt = now

	activeInt := 0
	if u.IsActive {
		activeInt = 1
	}

	if newPassword != nil && *newPassword != "" {
		hash, err := HashPassword(*newPassword)
		if err != nil {
			return nil, err
		}
		_, err = s.db.ExecContext(ctx, `
			UPDATE users SET display_name = ?, role = ?, is_active = ?, password_hash = ?, updated_at = ?
			WHERE id = ?
		`, u.DisplayName, u.Role, activeInt, hash, now, u.ID)
		if err != nil {
			return nil, err
		}
	} else {
		_, err = s.db.ExecContext(ctx, `
			UPDATE users SET display_name = ?, role = ?, is_active = ?, updated_at = ?
			WHERE id = ?
		`, u.DisplayName, u.Role, activeInt, now, u.ID)
		if err != nil {
			return nil, err
		}
	}

	if !u.IsActive {
		_ = s.RevokeAllUserSessions(ctx, u.ID)
	}
	return &u, nil
}

func (s *Service) DeleteUser(ctx context.Context, userID string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, userID)
	return err
}

func randomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func truncate(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max]
}
