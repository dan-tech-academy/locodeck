-- Sign-in requests that a project's owner approves in the browser (worker/device.ts), so a CLI or
-- an AI agent gets a project API key without anyone pasting one. `locodeck login --project <slug>`
-- starts a request and shows a link with user_code; the owner opens it while signed in, checks the
-- code and approves or denies; the CLI then collects a new project API key with its device code.
-- Only hashes of the device code and of the key are stored, and the key is created when it is
-- collected, once. The hourly cron removes requests once they expire; a collected request is
-- removed at once, and deleting a project removes the requests that name it.
CREATE TABLE device_logins (
  id TEXT PRIMARY KEY,
  device_code_hash TEXT NOT NULL UNIQUE,
  -- 8 letters without the hyphen the dashboard shows, such as BCDFGHJK for BCDF-GHJK
  user_code TEXT NOT NULL UNIQUE,
  -- the project the CLI asked for, as given: whether it exists shows only to its signed-in owner
  project_slug TEXT NOT NULL,
  -- what the CLI calls itself (for example "locodeck CLI on laptop"), shown as reported
  client_name TEXT NOT NULL,
  scopes TEXT NOT NULL DEFAULT 'read,write',
  -- pending, approved or denied
  status TEXT NOT NULL DEFAULT 'pending',
  -- set by the decision: who decided and, on approval, the project the key is for
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_at TEXT,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_device_logins_expires ON device_logins(expires_at);
CREATE INDEX idx_device_logins_project ON device_logins(project_id);
