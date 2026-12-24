-- What each member may do in a project (worker/permissions.ts), tags on strings (worker/routes/tags.ts),
-- actions on many strings that can be taken back (worker/routes/bulk.ts, worker/operations.ts) and the
-- trash (worker/routes/trash.ts). Everything here is new, so apply it before deploying the Worker that
-- reads it: the one before keeps working on it.

-- view, translate, review, edit or manage. Until now every member could do what manage allows, and the
-- Worker before this one adds members without naming a right.
ALTER TABLE project_members ADD COLUMN permission TEXT NOT NULL DEFAULT 'manage';
-- the tags of the languages the person may write, as a JSON array; NULL for every language
ALTER TABLE project_members ADD COLUMN languages TEXT;
ALTER TABLE team_invite_projects ADD COLUMN permission TEXT NOT NULL DEFAULT 'manage';
ALTER TABLE team_invite_projects ADD COLUMN languages TEXT;

-- Nothing relies on foreign key actions: deleting a string or a project deletes these rows in the same
-- batch, here and in every table below.
CREATE TABLE key_tags (
  key_id TEXT NOT NULL REFERENCES keys(id) ON DELETE CASCADE,
  -- one tag for a string without regard to the case of ASCII letters
  tag TEXT NOT NULL COLLATE NOCASE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (key_id, tag)
) WITHOUT ROWID;
CREATE INDEX idx_key_tags_project ON key_tags(project_id, tag, key_id);

-- One action on many strings. The texts it changed are in the history, under its id; what it did to the
-- strings themselves (tags, a namespace) is in its steps. The hourly job forgets both after a day.
CREATE TABLE operations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- approve, unapprove, copy, clear, translate, tag, untag, move or delete
  action TEXT NOT NULL,
  -- the tags of the languages it wrote, as a JSON array; NULL for one that writes no texts
  languages TEXT,
  changed INTEGER NOT NULL DEFAULT 0,
  -- who did it, as in translation_history; user_id is the person behind a connected app or a session
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  user_id TEXT,
  created_at TEXT NOT NULL,
  -- when it began to be taken back, from when on nothing more can be added to it, and when all of it was
  undo_started_at TEXT,
  undone_at TEXT
);
CREATE INDEX idx_operations_project ON operations(project_id, created_at);
CREATE INDEX idx_operations_created ON operations(created_at);

CREATE TABLE operation_steps (
  -- a batch writes its step first and then the operation, which counts what is in it
  operation_id TEXT NOT NULL REFERENCES operations(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  step INTEGER NOT NULL,
  -- JSON, at most 500 strings (worker/operations.ts)
  data TEXT NOT NULL,
  PRIMARY KEY (operation_id, step)
) WITHOUT ROWID;

-- The operation that wrote an entry ("undo:" and its id for the entry that took it back), and what the cell
-- held besides its text, so that it can go back: its state, its AI mark and the count of its words.
ALTER TABLE translation_history ADD COLUMN operation_id TEXT;
ALTER TABLE translation_history ADD COLUMN old_state TEXT;
ALTER TABLE translation_history ADD COLUMN old_mt INTEGER;
ALTER TABLE translation_history ADD COLUMN old_words INTEGER;
CREATE INDEX idx_history_operation ON translation_history(operation_id) WHERE operation_id IS NOT NULL;

-- The trash. A deleted string moves here with everything it has, so nothing that reads strings can meet
-- it, and its name is free. The ids stay, also those of the pictures, whose files are named by them.
CREATE TABLE trashed_keys (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  -- a JSON array
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  operation_id TEXT,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT
);
CREATE INDEX idx_trashed_keys_project ON trashed_keys(project_id, deleted_at, id);
CREATE INDEX idx_trashed_keys_deleted ON trashed_keys(deleted_at);
CREATE INDEX idx_trashed_keys_operation ON trashed_keys(operation_id) WHERE operation_id IS NOT NULL;

CREATE TABLE trashed_translations (
  key_id TEXT NOT NULL REFERENCES trashed_keys(id) ON DELETE CASCADE,
  -- no foreign key: without an index on it, deleting any language would read this whole table
  language_id TEXT NOT NULL,
  id TEXT NOT NULL,
  text TEXT NOT NULL,
  state TEXT NOT NULL,
  mt INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  words INTEGER,
  PRIMARY KEY (key_id, language_id)
) WITHOUT ROWID;

CREATE TABLE trashed_history (
  key_id TEXT NOT NULL REFERENCES trashed_keys(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  -- the rowid it had: entries go back in the order they were written
  position INTEGER NOT NULL,
  translation_id TEXT NOT NULL,
  old_text TEXT,
  new_text TEXT,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  created_at TEXT NOT NULL,
  operation_id TEXT,
  old_state TEXT,
  old_mt INTEGER,
  old_words INTEGER,
  PRIMARY KEY (key_id, id)
) WITHOUT ROWID;

CREATE TABLE trashed_screenshots (
  key_id TEXT NOT NULL REFERENCES trashed_keys(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  -- part of the file's name in storage; no foreign key, for the same reason as above
  project_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (key_id, id)
) WITHOUT ROWID;
