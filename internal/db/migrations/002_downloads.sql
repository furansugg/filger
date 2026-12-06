CREATE TABLE IF NOT EXISTS download_tasks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mount_id TEXT NOT NULL REFERENCES mounts(id) ON DELETE CASCADE,
    target_dir TEXT NOT NULL DEFAULT '/',
    url TEXT NOT NULL,
    engine TEXT NOT NULL DEFAULT 'auto',
    resolved_engine TEXT NOT NULL DEFAULT '',
    filename TEXT NOT NULL DEFAULT '',
    result_path TEXT NOT NULL DEFAULT '',
    quality TEXT NOT NULL DEFAULT 'best',
    audio_only INTEGER NOT NULL DEFAULT 0,
    headers_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'queued',
    downloaded_bytes INTEGER NOT NULL DEFAULT 0,
    total_bytes INTEGER NOT NULL DEFAULT 0,
    speed_bps INTEGER NOT NULL DEFAULT 0,
    progress INTEGER NOT NULL DEFAULT 0,
    etag TEXT NOT NULL DEFAULT '',
    last_modified TEXT NOT NULL DEFAULT '',
    resumable INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_download_tasks_user_created ON download_tasks(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_download_tasks_status ON download_tasks(status);
