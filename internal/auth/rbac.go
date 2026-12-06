package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
)

type Mount struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	RootPath       string `json:"rootPath"`
	ReadOnly       bool   `json:"readOnly"`
	FollowSymlinks bool   `json:"followSymlinks"`
	CreatedAt      string `json:"createdAt"`
}

type PermissionRule struct {
	ID         string `json:"id"`
	UserID     string `json:"userId"`
	Username   string `json:"username,omitempty"`
	UserRole   string `json:"userRole,omitempty"`
	MountID    string `json:"mountId"`
	MountName  string `json:"mountName,omitempty"`
	Subpath    string `json:"subpath"`
	CanRead    bool   `json:"canRead"`
	CanWrite   bool   `json:"canWrite"`
	CanDelete  bool   `json:"canDelete"`
	CanShare   bool   `json:"canShare"`
	CanExtract bool   `json:"canExtract"`
	CreatedAt  string `json:"createdAt"`
}

type PermissionSet struct {
	Read    bool `json:"read"`
	Write   bool `json:"write"`
	Delete  bool `json:"delete"`
	Share   bool `json:"share"`
	Extract bool `json:"extract"`
}

func NormalizeSubpath(p string) string {
	p = strings.ReplaceAll(strings.TrimSpace(p), "\\", "/")
	if p == "" || p == "/" {
		return "/"
	}
	cleaned := path.Clean("/" + p)
	if cleaned == "." || cleaned == "" {
		return "/"
	}
	return cleaned
}

func (s *Service) CreateMount(ctx context.Context, id, name, rootPath string, readOnly, followSymlinks bool) (*Mount, error) {
	id = strings.ToLower(strings.TrimSpace(id))
	if !mountIDRe.MatchString(id) {
		return nil, ErrMountIDInvalid
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = id
	}
	abs, err := filepath.Abs(strings.TrimSpace(rootPath))
	if err != nil {
		return nil, fmt.Errorf("resolve root path: %w", err)
	}
	info, err := os.Stat(abs)
	if err != nil {
		return nil, fmt.Errorf("mount root path error: %w", err)
	}
	if !info.IsDir() {
		return nil, errors.New("mount root path must be an existing directory")
	}
	if resolved, err := filepath.EvalSymlinks(abs); err == nil {
		abs = resolved
	}

	now := time.Now().UTC().Format(time.RFC3339)
	roInt, symInt := 0, 0
	if readOnly {
		roInt = 1
	}
	if followSymlinks {
		symInt = 1
	}

	_, err = s.db.ExecContext(ctx, `
		INSERT INTO mounts (id, name, root_path, read_only, follow_symlinks, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
	`, id, name, abs, roInt, symInt, now)
	if err != nil {
		return nil, fmt.Errorf("create mount: %w", err)
	}

	return &Mount{
		ID:             id,
		Name:           name,
		RootPath:       abs,
		ReadOnly:       readOnly,
		FollowSymlinks: followSymlinks,
		CreatedAt:      now,
	}, nil
}

func (s *Service) UpdateMount(ctx context.Context, id string, name *string, readOnly, followSymlinks *bool) (*Mount, error) {
	m, err := s.GetMount(ctx, id)
	if err != nil {
		return nil, err
	}
	if name != nil && strings.TrimSpace(*name) != "" {
		m.Name = strings.TrimSpace(*name)
	}
	if readOnly != nil {
		m.ReadOnly = *readOnly
	}
	if followSymlinks != nil {
		m.FollowSymlinks = *followSymlinks
	}
	roInt, symInt := 0, 0
	if m.ReadOnly {
		roInt = 1
	}
	if m.FollowSymlinks {
		symInt = 1
	}
	_, err = s.db.ExecContext(ctx, `
		UPDATE mounts SET name = ?, read_only = ?, follow_symlinks = ? WHERE id = ?
	`, m.Name, roInt, symInt, m.ID)
	if err != nil {
		return nil, err
	}
	return m, nil
}

func (s *Service) DeleteMount(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM mounts WHERE id = ?`, id)
	return err
}

func (s *Service) GetMount(ctx context.Context, id string) (*Mount, error) {
	var m Mount
	var ro, sym int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, name, root_path, read_only, follow_symlinks, created_at
		FROM mounts WHERE id = ?
	`, id).Scan(&m.ID, &m.Name, &m.RootPath, &ro, &sym, &m.CreatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrMountNotFound
		}
		return nil, err
	}
	m.ReadOnly = ro == 1
	m.FollowSymlinks = sym == 1
	return &m, nil
}

func (s *Service) ListAllMounts(ctx context.Context) ([]Mount, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, name, root_path, read_only, follow_symlinks, created_at
		FROM mounts ORDER BY created_at ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]Mount, 0)
	for rows.Next() {
		var m Mount
		var ro, sym int
		if err := rows.Scan(&m.ID, &m.Name, &m.RootPath, &ro, &sym, &m.CreatedAt); err != nil {
			return nil, err
		}
		m.ReadOnly = ro == 1
		m.FollowSymlinks = sym == 1
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Service) ListAccessibleMounts(ctx context.Context, user *User) ([]Mount, error) {
	if user == nil {
		return []Mount{}, nil
	}
	if user.Role == "admin" {
		return s.ListAllMounts(ctx)
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT DISTINCT m.id, m.name, m.root_path, m.read_only, m.follow_symlinks, m.created_at
		FROM mounts m
		JOIN permissions p ON p.mount_id = m.id
		WHERE p.user_id = ? AND p.can_read = 1
		ORDER BY m.created_at ASC
	`, user.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]Mount, 0)
	for rows.Next() {
		var m Mount
		var ro, sym int
		if err := rows.Scan(&m.ID, &m.Name, &m.RootPath, &ro, &sym, &m.CreatedAt); err != nil {
			return nil, err
		}
		m.ReadOnly = ro == 1
		m.FollowSymlinks = sym == 1
		out = append(out, m)
	}
	return out, rows.Err()
}

func (s *Service) UpsertPermission(ctx context.Context, rule PermissionRule) (*PermissionRule, error) {
	rule.Subpath = NormalizeSubpath(rule.Subpath)
	if rule.ID == "" {
		rule.ID = uuid.NewString()
	}
	now := time.Now().UTC().Format(time.RFC3339)
	rule.CreatedAt = now

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO permissions (id, user_id, mount_id, subpath, can_read, can_write, can_delete, can_share, can_extract, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, mount_id, subpath) DO UPDATE SET
			can_read = excluded.can_read,
			can_write = excluded.can_write,
			can_delete = excluded.can_delete,
			can_share = excluded.can_share,
			can_extract = excluded.can_extract
	`, rule.ID, rule.UserID, rule.MountID, rule.Subpath,
		boolInt(rule.CanRead), boolInt(rule.CanWrite), boolInt(rule.CanDelete),
		boolInt(rule.CanShare), boolInt(rule.CanExtract), now)
	if err != nil {
		return nil, err
	}

	var storedID string
	_ = s.db.QueryRowContext(ctx, `SELECT id FROM permissions WHERE user_id = ? AND mount_id = ? AND subpath = ?`,
		rule.UserID, rule.MountID, rule.Subpath).Scan(&storedID)
	if storedID != "" {
		rule.ID = storedID
	}
	return &rule, nil
}

func (s *Service) DeletePermission(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM permissions WHERE id = ?`, id)
	return err
}

func (s *Service) ListPermissions(ctx context.Context) ([]PermissionRule, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT p.id, p.user_id, u.username, u.role, p.mount_id, m.name, p.subpath,
		       p.can_read, p.can_write, p.can_delete, p.can_share, p.can_extract, p.created_at
		FROM permissions p
		JOIN users u ON u.id = p.user_id
		JOIN mounts m ON m.id = p.mount_id
		ORDER BY u.username ASC, m.name ASC, p.subpath ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]PermissionRule, 0)
	for rows.Next() {
		var r PermissionRule
		var cr, cw, cd, cs, ce int
		if err := rows.Scan(&r.ID, &r.UserID, &r.Username, &r.UserRole, &r.MountID, &r.MountName, &r.Subpath,
			&cr, &cw, &cd, &cs, &ce, &r.CreatedAt); err != nil {
			return nil, err
		}
		r.CanRead = cr == 1
		r.CanWrite = cw == 1
		r.CanDelete = cd == 1
		r.CanShare = cs == 1
		r.CanExtract = ce == 1
		out = append(out, r)
	}
	return out, rows.Err()
}

// ResolvePermissions evaluates effective permissions for (user, mount, virtualPath)
// using deny-by-default and longest-prefix subpath matching.
func (s *Service) ResolvePermissions(ctx context.Context, user *User, mount *Mount, virtualPath string) (PermissionSet, error) {
	if user == nil || mount == nil {
		return PermissionSet{}, nil
	}
	cleanTarget := NormalizeSubpath(virtualPath)

	var ps PermissionSet
	if user.Role == "admin" {
		ps = PermissionSet{
			Read:    true,
			Write:   true,
			Delete:  true,
			Share:   true,
			Extract: true,
		}
	} else {
		rows, err := s.db.QueryContext(ctx, `
			SELECT subpath, can_read, can_write, can_delete, can_share, can_extract
			FROM permissions
			WHERE user_id = ? AND mount_id = ?
		`, user.ID, mount.ID)
		if err != nil {
			return PermissionSet{}, err
		}
		defer rows.Close()

		bestLen := -1
		for rows.Next() {
			var sub string
			var cr, cw, cd, cs, ce int
			if err := rows.Scan(&sub, &cr, &cw, &cd, &cs, &ce); err != nil {
				return PermissionSet{}, err
			}
			cleanSub := NormalizeSubpath(sub)
			if pathMatchesPrefix(cleanTarget, cleanSub) {
				if len(cleanSub) > bestLen {
					bestLen = len(cleanSub)
					ps = PermissionSet{
						Read:    cr == 1,
						Write:   cw == 1,
						Delete:  cd == 1,
						Share:   cs == 1,
						Extract: ce == 1,
					}
				}
			}
		}
		if err := rows.Err(); err != nil {
			return PermissionSet{}, err
		}
	}

	if mount.ReadOnly {
		ps.Write = false
		ps.Delete = false
		ps.Extract = false
	}
	return ps, nil
}

// ListReadableRoots returns all normalized subpaths a non-admin user has can_read=1 on for a mount.
func (s *Service) ListReadableSubpaths(ctx context.Context, user *User, mountID string) ([]string, error) {
	if user == nil {
		return nil, nil
	}
	if user.Role == "admin" {
		return []string{"/"}, nil
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT subpath FROM permissions WHERE user_id = ? AND mount_id = ? AND can_read = 1
	`, user.ID, mountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var sub string
		if err := rows.Scan(&sub); err != nil {
			return nil, err
		}
		out = append(out, NormalizeSubpath(sub))
	}
	return out, rows.Err()
}

// HasAnyWriteAccess reports whether the user can write to at least one non-read-only mount or subpath.
func (s *Service) HasAnyWriteAccess(ctx context.Context, user *User) (bool, error) {
	if user == nil {
		return false, nil
	}
	if user.Role == "admin" {
		return true, nil
	}
	var count int
	err := s.db.QueryRowContext(ctx, `
		SELECT COUNT(1)
		FROM permissions p
		JOIN mounts m ON m.id = p.mount_id
		WHERE p.user_id = ? AND p.can_write = 1 AND m.read_only = 0
	`, user.ID).Scan(&count)
	return count > 0, err
}

func pathMatchesPrefix(target, prefix string) bool {
	if prefix == "/" {
		return true
	}
	if target == prefix {
		return true
	}
	return strings.HasPrefix(target, prefix+"/")
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
