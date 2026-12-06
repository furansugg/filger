ALTER TABLE download_tasks ADD COLUMN subtitle_langs TEXT NOT NULL DEFAULT '';
ALTER TABLE download_tasks ADD COLUMN subtitle_auto INTEGER NOT NULL DEFAULT 0;
ALTER TABLE download_tasks ADD COLUMN subtitle_url TEXT NOT NULL DEFAULT '';
ALTER TABLE download_tasks ADD COLUMN subtitle_targets_json TEXT NOT NULL DEFAULT '[]';
