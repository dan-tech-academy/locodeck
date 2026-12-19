-- OAuth 2.1 authorization server for remote MCP clients (claude.ai, ChatGPT, Claude Code, Cursor, ...)

-- Registered clients: random ids from dynamic registration (RFC 7591), or the HTTPS URL of a
-- client ID metadata document, cached and refreshed periodically. A client nobody uses is removed
-- by the scheduled cleanup: after a day if it never received a grant (or is a metadata document,
-- which is fetched again on demand), after 90 days otherwise.
CREATE TABLE oauth_clients (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  uri TEXT,
  logo_uri TEXT,
  redirect_uris TEXT NOT NULL,
  auth_method TEXT NOT NULL DEFAULT 'none',
  secret_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  refreshed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  granted_at TEXT
);
CREATE INDEX idx_oauth_clients_last_used ON oauth_clients(last_used_at);

-- Validated authorization requests waiting for the user's decision on the consent screen.
CREATE TABLE oauth_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  state TEXT,
  code_challenge TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_oauth_requests_client ON oauth_requests(client_id);
CREATE INDEX idx_oauth_requests_expires ON oauth_requests(expires_at);

-- A user's consent for one client ("connected app"). Disconnecting it removes its codes and tokens.
-- The UNIQUE index also serves lookups by user.
CREATE TABLE oauth_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at TEXT,
  UNIQUE (user_id, client_id)
);
CREATE INDEX idx_oauth_grants_client ON oauth_grants(client_id);

-- family_id is set when the code is exchanged: it names the token family the exchange starts.
CREATE TABLE oauth_codes (
  code_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  family_id TEXT
);
CREATE INDEX idx_oauth_codes_grant ON oauth_codes(grant_id);
CREATE INDEX idx_oauth_codes_expires ON oauth_codes(expires_at);

-- Access and refresh tokens, hashed. Every token belongs to a family: the tokens that descend from
-- one authorization code through refreshes, i.e. one sign-in of one app installation. Refresh
-- tokens rotate: rotated_at marks a spent token and replaced_by names its successor. Presenting a
-- spent token again revokes its family only, so the user's other installations stay signed in.
CREATE TABLE oauth_tokens (
  id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  family_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  rotated_at TEXT,
  replaced_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_oauth_tokens_grant ON oauth_tokens(grant_id);
CREATE INDEX idx_oauth_tokens_family ON oauth_tokens(family_id);
CREATE INDEX idx_oauth_tokens_expires ON oauth_tokens(expires_at);
