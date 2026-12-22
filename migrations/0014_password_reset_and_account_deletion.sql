-- Password reset by email (worker/password-reset.ts) and account deletion (worker/account.ts). The
-- tables are new and nothing reads them before this migration's Worker, so apply it before deploying.

-- One row per reset link sent. The link's token is stored as a hash, works once and for an hour.
-- Rows stay for a day after that, since they are also what the daily limits count: so many links for
-- one account and for the whole instance. The hourly cron removes older ones.
CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  -- when a link of the account set a new password: every link sent before it stops working then
  used_at TEXT
);
CREATE INDEX idx_password_resets_user ON password_resets(user_id, created_at);
CREATE INDEX idx_password_resets_created ON password_resets(created_at);

-- The random id of an account deleted in the last 30 days, and nothing else about it. A checkout the
-- person left open can still be paid after they deleted the account: the webhook that reports that
-- subscription finds the id here and ends it, so nobody pays for an account that is gone.
CREATE TABLE deleted_accounts (
  id TEXT PRIMARY KEY,
  deleted_at TEXT NOT NULL
);
CREATE INDEX idx_deleted_accounts_deleted ON deleted_accounts(deleted_at);

-- Where the image of a deleted screenshot is stored, until it is deleted there too
-- (worker/deletion.ts). A row is written in the transaction that deletes the screenshot with its key,
-- project or account, and storage comes after it: a deletion that fails keeps every image, and an
-- image that storage does not delete then goes with the hourly cron.
CREATE TABLE deleted_images (
  object_key TEXT PRIMARY KEY
) WITHOUT ROWID;
