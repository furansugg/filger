package trash

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/filger/filger/internal/auth"
	filgerfs "github.com/filger/filger/internal/fs"
)

var ErrTrashNotFound = errors.New("trash item not found")

type Item struct {
	ID              string `json:"id"`
	MountID         string `json:"mountId"`
	MountName       string `json:"mountName,omitempty"`
	OriginalRelPath string `json:"originalRelPath"`
	OriginalName    string `json:"originalName"`
	StoredPath      string `json:"-"`
	IsDir           bool   `json:"isDir"`
	Size            int64  `json:"size"`
	DeletedBy       string `json:"deletedBy"`
	DeletedByName   string `json:"deletedByName,omitempty"`
	DeletedAt       string `json:"deletedAt"`
}

type Service struct {
	db            *sql.DB
	fallbackDir   string
	retentionDays int
}

func NewService(db *sql.DB, fallbackDir string, retentionDays int) *Service {
	if retentionDays <= 0 {
		retentionDays = 30
	}
	_ = os.MkdirAll(fallbackDir, 0o750)
	return &Service{
		db:            db,
		fallbackDir:   fallbackDir,
		retentionDays: retentionDays,
	}
}

func (s *Service) MoveToTrash(ctx context.Context, mount *auth.Mount, virtualPath string, userID string) (*Item, error) {
	absPath, cleanVirtual, err := filgerfs.ResolveSafePath(mount.RootPath, virtualPath, mount.FollowSymlinks)
	if err != nil {
		return nil, err
	}
	if cleanVirtual == "/" {
		return nil, errors.New("cannot delete mount root")
	}
	info, err := os.Lstat(absPath)
	if err != nil {
		return nil, err
	}

	size := info.Size()
	if info.IsDir() {
		size = dirSize(absPath)
	}

	id := uuid.NewString()
	trashDir := filepath.Join(mount.RootPath, filgerfs.TrashDirName)
	if err := os.MkdirAll(trashDir, 0o750); err != nil {
		// Fallback to central data dir trash
		trashDir = filepath.Join(s.fallbackDir, mount.ID)
		if ferr := os.MkdirAll(trashDir, 0o750); ferr != nil {
			return nil, fmt.Errorf("create trash dir: %w", ferr)
		}
	} else {
		filgerfs.HidePath(trashDir)
	}

	storedPath := filepath.Join(trashDir, id)
	if err := os.Rename(absPath, storedPath); err != nil {
		// Cross-volume fallback if needed.
		if cerr := copyAny(absPath, storedPath); cerr != nil {
			return nil, fmt.Errorf("move to trash: %w", cerr)
		}
		if rerr := os.RemoveAll(absPath); rerr != nil {
			return nil, rerr
		}
	}

	now := time.Now().UTC().Format(time.RFC3339)
	isDirInt := 0
	if info.IsDir() {
		isDirInt = 1
	}

	item := &Item{
		ID:              id,
		MountID:         mount.ID,
		MountName:       mount.Name,
		OriginalRelPath: cleanVirtual,
		OriginalName:    path.Base(cleanVirtual),
		StoredPath:      storedPath,
		IsDir:           info.IsDir(),
		Size:            size,
		DeletedBy:       userID,
		DeletedAt:       now,
	}

	_, err = s.db.ExecContext(ctx, `
		INSERT INTO trash_items (id, mount_id, original_rel_path, original_name, stored_path, is_dir, size, deleted_by, deleted_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, item.ID, item.MountID, item.OriginalRelPath, item.OriginalName, item.StoredPath, isDirInt, item.Size, item.DeletedBy, item.DeletedAt)
	if err != nil {
		// Best-effort rollback on DB failure
		_ = os.Rename(storedPath, absPath)
		return nil, err
	}
	return item, nil
}

func (s *Service) List(ctx context.Context, user *auth.User, mountID string) ([]Item, error) {
	query := `
		SELECT t.id, t.mount_id, m.name, t.original_rel_path, t.original_name, t.stored_path,
		       t.is_dir, t.size, t.deleted_by, u.username, t.deleted_at
		FROM trash_items t
		JOIN mounts m ON m.id = t.mount_id
		JOIN users u ON u.id = t.deleted_by
	`
	where := make([]string, 0, 2)
	args := make([]any, 0, 2)
	if user.Role != "admin" {
		where = append(where, "t.deleted_by = ?")
		args = append(args, user.ID)
	}
	if strings.TrimSpace(mountID) != "" {
		where = append(where, "t.mount_id = ?")
		args = append(args, strings.TrimSpace(mountID))
	}
	if len(where) > 0 {
		query += " WHERE " + strings.Join(where, " AND ")
	}
	query += " ORDER BY t.deleted_at DESC"

	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]Item, 0)
	for rows.Next() {
		var it Item
		var isDirInt int
		if err := rows.Scan(&it.ID, &it.MountID, &it.MountName, &it.OriginalRelPath, &it.OriginalName, &it.StoredPath,
			&isDirInt, &it.Size, &it.DeletedBy, &it.DeletedByName, &it.DeletedAt); err != nil {
			return nil, err
		}
		it.IsDir = isDirInt == 1
		items = append(items, it)
	}
	return items, rows.Err()
}

func (s *Service) Get(ctx context.Context, id string) (*Item, error) {
	var it Item
	var isDirInt int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, mount_id, original_rel_path, original_name, stored_path, is_dir, size, deleted_by, deleted_at
		FROM trash_items WHERE id = ?
	`, id).Scan(&it.ID, &it.MountID, &it.OriginalRelPath, &it.OriginalName, &it.StoredPath, &isDirInt, &it.Size, &it.DeletedBy, &it.DeletedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrTrashNotFound
		}
		return nil, err
	}
	it.IsDir = isDirInt == 1
	return &it, nil
}

func (s *Service) Restore(ctx context.Context, mount *auth.Mount, item *Item) (string, error) {
	if _, err := os.Lstat(item.StoredPath); err != nil {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM trash_items WHERE id = ?`, item.ID)
		return "", fmt.Errorf("trashed data missing on disk: %w", err)
	}

	absDst, cleanVirtual, err := filgerfs.ResolveSafePath(mount.RootPath, item.OriginalRelPath, mount.FollowSymlinks)
	if err != nil {
		return "", err
	}
	parentDir := filepath.Dir(absDst)
	if err := os.MkdirAll(parentDir, 0o755); err != nil {
		return "", err
	}

	// Auto-rename if a file already exists at original path.
	finalAbs := absDst
	finalVirtual := cleanVirtual
	if _, err := os.Lstat(finalAbs); err == nil {
		base := filepath.Base(absDst)
		ext := filepath.Ext(base)
		stem := strings.TrimSuffix(base, ext)
		for i := 1; i <= 9999; i++ {
			altName := fmt.Sprintf("%s (restored %d)%s", stem, i, ext)
			altAbs := filepath.Join(parentDir, altName)
			if _, serr := os.Lstat(altAbs); os.IsNotExist(serr) {
				finalAbs = altAbs
				finalVirtual = path.Join(path.Dir(cleanVirtual), altName)
				break
			}
		}
	}

	if err := os.Rename(item.StoredPath, finalAbs); err != nil {
		if cerr := copyAny(item.StoredPath, finalAbs); cerr != nil {
			return "", fmt.Errorf("restore trash item: %w", cerr)
		}
		_ = os.RemoveAll(item.StoredPath)
	}

	_, err = s.db.ExecContext(ctx, `DELETE FROM trash_items WHERE id = ?`, item.ID)
	return finalVirtual, err
}

func (s *Service) DeletePermanent(ctx context.Context, item *Item) error {
	if item.StoredPath != "" {
		_ = os.RemoveAll(item.StoredPath)
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM trash_items WHERE id = ?`, item.ID)
	return err
}

func (s *Service) EmptyTrash(ctx context.Context, user *auth.User, mountID string) (int, error) {
	items, err := s.List(ctx, user, mountID)
	if err != nil {
		return 0, err
	}
	count := 0
	for i := range items {
		if err := s.DeletePermanent(ctx, &items[i]); err == nil {
			count++
		}
	}
	return count, nil
}

func (s *Service) PurgeExpired(ctx context.Context) int {
	cutoff := time.Now().UTC().AddDate(0, 0, -s.retentionDays).Format(time.RFC3339)
	rows, err := s.db.QueryContext(ctx, `SELECT id, stored_path FROM trash_items WHERE deleted_at < ?`, cutoff)
	if err != nil {
		return 0
	}
	type pair struct{ id, path string }
	var expired []pair
	for rows.Next() {
		var p pair
		if err := rows.Scan(&p.id, &p.path); err == nil {
			expired = append(expired, p)
		}
	}
	_ = rows.Close()

	purged := 0
	for _, p := range expired {
		_ = os.RemoveAll(p.path)
		if _, err := s.db.ExecContext(ctx, `DELETE FROM trash_items WHERE id = ?`, p.id); err == nil {
			purged++
		}
	}
	return purged
}

func dirSize(root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(_ string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}

func copyAny(src, dst string) error {
	info, err := os.Lstat(src)
	if err != nil {
		return err
	}
	if info.IsDir() {
		if err := os.MkdirAll(dst, info.Mode().Perm()); err != nil {
			return err
		}
		entries, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, e := range entries {
			if err := copyAny(filepath.Join(src, e.Name()), filepath.Join(dst, e.Name())); err != nil {
				return err
			}
		}
		return nil
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}
