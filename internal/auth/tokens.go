package auth

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
)

var (
	ErrTokenInvalid  = errors.New("api token is invalid")
	ErrTokenNotFound = errors.New("api token not found")
)

const apiTokenPrefix = "flg_"

type APIToken struct {
	ID         string `json:"id"`
	UserID     string `json:"userId"`
	Name       string `json:"name"`
	Prefix     string `json:"prefix"`
	LastUsedAt string `json:"lastUsedAt"`
	CreatedAt  string `json:"createdAt"`
}

func (s *Service) CreateAPIToken(ctx context.Context, userID, name string) (*APIToken, string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Browser Extension"
	}
	if len(name) > 80 {
		name = name[:80]
	}

	rawPart, err := randomToken(32)
	if err != nil {
		return nil, "", err
	}
	rawToken := apiTokenPrefix + rawPart
	displayPrefix := rawToken
	if len(displayPrefix) > 12 {
		displayPrefix = displayPrefix[:12]
	}

	now := time.Now().UTC().Format(time.RFC3339)
	tok := &APIToken{
		ID:        uuid.NewString(),
		UserID:    userID,
		Name:      name,
		Prefix:    displayPrefix,
		CreatedAt: now,
	}

	_, err = s.db.ExecContext(ctx, `
		INSERT INTO api_tokens (id, user_id, name, token_prefix, token_hash, last_used_at, created_at)
		VALUES (?, ?, ?, ?, ?, '', ?)
	`, tok.ID, tok.UserID, tok.Name, tok.Prefix, hashToken(rawToken), tok.CreatedAt)
	if err != nil {
		return nil, "", err
	}
	return tok, rawToken, nil
}

func (s *Service) ListAPITokens(ctx context.Context, userID string) ([]APIToken, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, user_id, name, token_prefix, last_used_at, created_at
		FROM api_tokens
		WHERE user_id = ?
		ORDER BY created_at DESC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var tokens []APIToken
	for rows.Next() {
		var t APIToken
		if err := rows.Scan(&t.ID, &t.UserID, &t.Name, &t.Prefix, &t.LastUsedAt, &t.CreatedAt); err != nil {
			return nil, err
		}
		tokens = append(tokens, t)
	}
	if tokens == nil {
		tokens = []APIToken{}
	}
	return tokens, rows.Err()
}

func (s *Service) RevokeAPIToken(ctx context.Context, userID, tokenID string) error {
	s.lastSeenMu.Lock()
	delete(s.lastSeenTouch, "tok:"+tokenID)
	s.lastSeenMu.Unlock()

	res, err := s.db.ExecContext(ctx, `DELETE FROM api_tokens WHERE id = ? AND user_id = ?`, tokenID, userID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrTokenNotFound
	}
	return nil
}

func (s *Service) ValidateAPIToken(ctx context.Context, rawToken string) (*User, *APIToken, error) {
	rawToken = strings.TrimSpace(rawToken)
	if !strings.HasPrefix(rawToken, apiTokenPrefix) || len(rawToken) < 20 {
		return nil, nil, ErrTokenInvalid
	}

	var u User
	var t APIToken
	var active int
	err := s.db.QueryRowContext(ctx, `
		SELECT t.id, t.user_id, t.name, t.token_prefix, t.last_used_at, t.created_at,
		       u.id, u.username, u.display_name, u.role, u.is_active, u.created_at, u.updated_at
		FROM api_tokens t
		JOIN users u ON u.id = t.user_id
		WHERE t.token_hash = ?
	`, hashToken(rawToken)).Scan(
		&t.ID, &t.UserID, &t.Name, &t.Prefix, &t.LastUsedAt, &t.CreatedAt,
		&u.ID, &u.Username, &u.DisplayName, &u.Role, &active, &u.CreatedAt, &u.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil, ErrTokenInvalid
		}
		return nil, nil, err
	}
	u.IsActive = active == 1
	if !u.IsActive {
		return nil, nil, ErrUserDisabled
	}

	// Throttle last_used_at writes to avoid SQLite write contention during rapid extension calls.
	now := time.Now().UTC()
	cacheKey := "tok:" + t.ID
	shouldTouch := false
	s.lastSeenMu.Lock()
	if prev, ok := s.lastSeenTouch[cacheKey]; !ok || now.Sub(prev) >= 5*time.Minute {
		s.lastSeenTouch[cacheKey] = now
		shouldTouch = true
	}
	s.lastSeenMu.Unlock()
	if shouldTouch {
		ts := now.Format(time.RFC3339)
		t.LastUsedAt = ts
		_, _ = s.db.ExecContext(ctx, `UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, ts, t.ID)
	}

	return &u, &t, nil
}
