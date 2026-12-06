package audit

import (
	"context"
	"database/sql"
	"strings"
	"time"
)

type Entry struct {
	ID         int64  `json:"id"`
	UserID     string `json:"userId"`
	Username   string `json:"username"`
	IPAddress  string `json:"ipAddress"`
	Action     string `json:"action"`
	MountID    string `json:"mountId"`
	TargetPath string `json:"targetPath"`
	Status     string `json:"status"`
	Details    string `json:"details"`
	CreatedAt  string `json:"createdAt"`
}

type QueryFilter struct {
	Action   string
	Username string
	Limit    int
	Offset   int
}

type Logger struct {
	db *sql.DB
}

func New(db *sql.DB) *Logger {
	return &Logger{db: db}
}

func (l *Logger) Log(ctx context.Context, e Entry) {
	if l == nil || l.db == nil {
		return
	}
	if e.Status == "" {
		e.Status = "ok"
	}
	if e.CreatedAt == "" {
		e.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	_, _ = l.db.ExecContext(ctx, `
		INSERT INTO audit_logs (user_id, username, ip_address, action, mount_id, target_path, status, details, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, e.UserID, e.Username, e.IPAddress, e.Action, e.MountID, e.TargetPath, e.Status, e.Details, e.CreatedAt)
}

func (l *Logger) Query(ctx context.Context, f QueryFilter) ([]Entry, int, error) {
	if f.Limit <= 0 || f.Limit > 500 {
		f.Limit = 100
	}
	if f.Offset < 0 {
		f.Offset = 0
	}

	where := make([]string, 0, 2)
	args := make([]any, 0, 4)

	if strings.TrimSpace(f.Action) != "" {
		where = append(where, "action = ?")
		args = append(args, strings.TrimSpace(f.Action))
	}
	if strings.TrimSpace(f.Username) != "" {
		where = append(where, "username LIKE ?")
		args = append(args, "%"+strings.TrimSpace(f.Username)+"%")
	}

	clause := ""
	if len(where) > 0 {
		clause = " WHERE " + strings.Join(where, " AND ")
	}

	var total int
	if err := l.db.QueryRowContext(ctx, "SELECT COUNT(1) FROM audit_logs"+clause, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	qArgs := append(append([]any{}, args...), f.Limit, f.Offset)
	rows, err := l.db.QueryContext(ctx, `
		SELECT id, user_id, username, ip_address, action, mount_id, target_path, status, details, created_at
		FROM audit_logs`+clause+` ORDER BY id DESC LIMIT ? OFFSET ?
	`, qArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()

	items := make([]Entry, 0, f.Limit)
	for rows.Next() {
		var it Entry
		if err := rows.Scan(&it.ID, &it.UserID, &it.Username, &it.IPAddress, &it.Action, &it.MountID, &it.TargetPath, &it.Status, &it.Details, &it.CreatedAt); err != nil {
			return nil, 0, err
		}
		items = append(items, it)
	}
	return items, total, rows.Err()
}
