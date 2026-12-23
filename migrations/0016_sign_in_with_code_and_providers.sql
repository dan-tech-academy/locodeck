-- Signing in without a password: with a code sent by email (worker/login-code.ts), or with a Google
-- or GitHub account (worker/identities.ts). Everything is new and nothing reads it before this
-- migration's Worker, so apply it before deploying.
--
-- An account made without a password has '' in users.password_hash, which no password matches.

-- When someone last proved that they read the mail sent to the account's address, with a login code or
-- a password reset link. Null until then: sign-up asks for no proof, so whoever made the account may
-- not own the address.
ALTER TABLE users ADD COLUMN email_confirmed_at TEXT;

-- When the person signed in who holds this token. Null for a token made from another one, whatever its
-- name, and for sign-ins from before this column. Connecting a Google or GitHub account needs a recent
-- one, since a stolen token must not open the account for good.
ALTER TABLE tokens ADD COLUMN signed_in_at TEXT;

-- One row per login code asked for, whether an account has the address or not. A code works once, for
-- 10 minutes, together with the secret its request was answered with; both are stored as hashes only.
-- Rows stay for a day, since they are also what the limits count. The hourly cron removes older ones.
CREATE TABLE login_codes (
  request_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  -- the name of the account the code may make, for a sign-up; null when it only logs in
  signup_name TEXT,
  -- a hash of the client address that asked; null where there is none (local development)
  network TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  -- when the email went out; null when none did, because no account has the address
  sent_at TEXT,
  used_at TEXT
);
CREATE INDEX idx_login_codes_email ON login_codes(email, created_at);
CREATE INDEX idx_login_codes_network ON login_codes(network, created_at) WHERE network IS NOT NULL;
CREATE INDEX idx_login_codes_sent ON login_codes(sent_at) WHERE sent_at IS NOT NULL;

-- The Google and GitHub accounts that open a locodeck account. `subject` is the id the provider gives
-- the person, which never changes; `label` is what they know the account by, shown to them only. The
-- provider's tokens are not kept.
CREATE TABLE identities (
  -- google or github
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_identities_user ON identities(user_id, provider);
