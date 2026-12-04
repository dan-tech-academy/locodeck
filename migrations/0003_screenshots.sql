CREATE TABLE screenshots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  key_id TEXT NOT NULL REFERENCES keys(id),
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_screenshots_key ON screenshots(key_id);
CREATE INDEX idx_screenshots_project ON screenshots(project_id);
