-- Teams (worker/team.ts): a project owner invites people into the projects they own. Each
-- person on an owner's team holds one seat of the owner's plan, however many of the owner's projects
-- they work in. While billing is off, teams are unlimited. D1 does not enforce foreign key actions:
-- deleting a project deletes its project_members and team_invite_projects rows in the same batch
-- (worker/routes/projects.ts).

-- people on an owner's team: each holds one seat of the owner's plan
CREATE TABLE team_members (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- the seat order: the first `allowed` people are active, the rest suspended
  seat_order INTEGER NOT NULL,
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (owner_id, user_id)
);
CREATE INDEX idx_team_members_user ON team_members(user_id);

-- which of the owner's projects a team member works in
CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX idx_project_members_user ON project_members(user_id);

-- invites by email address, which hold a seat until accepted, declined or canceled; no email is sent
CREATE TABLE team_invites (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  -- the secret in the link the owner copies (base64url of 32 random bytes): accepting needs it and
  -- an account with the invited address, since sign-up does not prove an address. Kept as it is,
  -- like a webhook's secret, so the owner can copy the link again; alone it accepts nothing.
  token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (owner_id, email)
);
CREATE INDEX idx_team_invites_email ON team_invites(email);

-- the projects an invite adds its person to when accepted
CREATE TABLE team_invite_projects (
  invite_id TEXT NOT NULL REFERENCES team_invites(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (invite_id, project_id)
);

-- member seats bought through Polar (the subscription's seats less the owner's), and an admin's
-- seat limit: NULL means the plan's, -1 unlimited
ALTER TABLE account_plans ADD COLUMN seats_purchased INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account_plans ADD COLUMN seats_limit INTEGER;

-- who created a project API key or a webhook. One a member of the owner's team created works only
-- while that member has access to the project (worker/core.ts, creatorAccess); NULL, as for the rows
-- from before, and the owner's own ID always work.
ALTER TABLE api_keys ADD COLUMN created_by TEXT;
ALTER TABLE webhooks ADD COLUMN created_by TEXT;
