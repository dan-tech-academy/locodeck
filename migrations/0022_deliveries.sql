-- Deliveries (worker/delivery/): the strings of a project as files at a public address of their own. And the
-- sites that use a project, where people change its texts on the page (worker/routes/sites.ts).
-- Everything here is new, so apply it before deploying the Worker that reads it: the one before keeps
-- working on it. Nothing relies on foreign key actions: the batch that deletes a project names these too.

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- the part of the address that nobody can guess
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  format TEXT NOT NULL,
  -- What is in it: the ids of languages and the names of namespaces, as JSON arrays, with NULL for all of
  -- them; a tag filter as lists take it ("ios,-draft"); the states of the texts, with commas between
  languages TEXT,
  namespaces TEXT,
  tag TEXT,
  state TEXT NOT NULL DEFAULT 'translated,reviewed',
  -- whether a change goes out by itself
  automatic INTEGER NOT NULL DEFAULT 1,
  -- The newest version and the one at the address, which is an older one once somebody brought it back.
  -- 0 before the first.
  version INTEGER NOT NULL DEFAULT 0,
  live INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  -- How often its strings changed, and how many of those changes the newest version has
  changes INTEGER NOT NULL DEFAULT 1,
  built INTEGER NOT NULL DEFAULT 0,
  -- Texts that the format cannot hold: the first of them with the reason, as a JSON array, and how many there are
  missing TEXT NOT NULL DEFAULT '[]',
  missing_strings INTEGER NOT NULL DEFAULT 0,
  -- until when somebody is at work on it, when somebody last began to build it, and why the last attempt failed
  claimed_until TEXT,
  tried_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE INDEX idx_deliveries_project ON deliveries(project_id, created_at);
-- those that the job of each minute has something to do for, the one that waits the longest first
CREATE INDEX idx_deliveries_due ON deliveries(tried_at) WHERE automatic = 1 AND live = version AND changes > built;

CREATE TABLE delivery_versions (
  delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  files INTEGER NOT NULL,
  strings INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  -- the names of the first files that are other ones than in the version before, as a JSON array, and how many are
  changed TEXT NOT NULL,
  changed_files INTEGER NOT NULL,
  -- who published it; "delivery" for one that went out by itself
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  PRIMARY KEY (delivery_id, number)
) WITHOUT ROWID;

-- The files in storage, by their hash. `last` is the last version that has the file, NULL while the newest does.
-- 0 is one that no version has yet: it went up for the next one. -1 is one that is on its way out of storage.
CREATE TABLE delivery_files (
  delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  hash TEXT NOT NULL,
  last INTEGER,
  PRIMARY KEY (delivery_id, hash)
) WITHOUT ROWID;
-- those that the hourly job takes away
CREATE INDEX idx_delivery_files_unused ON delivery_files(delivery_id) WHERE last <= 0;

-- Addresses that are gone, and deliveries whose files are still in storage; `id` is NULL where only the address went.
-- `noted` is another one each time somebody asks for it, so that what comes while the files go is not taken for done.
CREATE TABLE deleted_deliveries (
  key TEXT PRIMARY KEY,
  id TEXT,
  noted TEXT NOT NULL DEFAULT (hex(randomblob(8)))
) WITHOUT ROWID;

CREATE TABLE project_sites (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- as a browser names it: "https://example.com"
  origin TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT,
  PRIMARY KEY (project_id, origin)
) WITHOUT ROWID;
