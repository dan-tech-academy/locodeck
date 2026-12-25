-- Comments on strings (worker/comments.ts), what people are told (worker/notifications.ts) and the names that
-- strings had before (worker/deletion.ts). Everything here is new, so apply it before deploying the Worker that reads it: the one before keeps working on it.
-- Nothing relies on foreign key actions: what goes with a string, a language, a project or an account is
-- named by the batch that deletes it.

-- A thread is a first comment and its answers, one level deep.
CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- No foreign key: the comments of a string stay here while it is in the trash. Whatever reads them joins
  -- keys, so they are out of sight for as long, and back with the string, whose id stays.
  key_id TEXT NOT NULL,
  -- NULL for the string as a whole. No foreign key, as it would take an index of its own.
  language_id TEXT,
  -- the first comment of the thread, for an answer; NULL for a first comment
  thread_id TEXT,
  -- Without the names of the people in it: `mentions` has them as [[<user id>, <where the name goes>], …],
  -- so that everybody appears under the name they have now. Empty for a first comment that was deleted
  -- and has answers.
  text TEXT NOT NULL,
  mentions TEXT NOT NULL DEFAULT '[]',
  -- who wrote it, as in translation_history; user_id is the person behind a connected app or a session
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  user_id TEXT,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  -- of a first comment: when the thread was closed and by whom; NULL while it is open
  resolved_at TEXT,
  resolved_type TEXT,
  resolved_id TEXT,
  resolved_name TEXT
);
CREATE INDEX idx_comments_key ON comments(key_id, created_at);
CREATE INDEX idx_comments_project ON comments(project_id, created_at, id);
CREATE INDEX idx_comments_thread ON comments(thread_id, created_at) WHERE thread_id IS NOT NULL;
-- the open threads, which lists of strings count and filter by
CREATE INDEX idx_comments_open ON comments(project_id, key_id, language_id) WHERE thread_id IS NULL AND resolved_at IS NULL;

-- One line for each person a comment concerns. What the bell shows besides, strings that wait for somebody
-- and invites to them, is read from where it is and has no line here.
CREATE TABLE notifications (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  -- mention, reply or comment
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT,
  -- when an email about it is due, NULL when none is to go out or it went, and the address of the instance
  -- for the links in it
  email_at TEXT,
  email_origin TEXT,
  PRIMARY KEY (user_id, comment_id)
) WITHOUT ROWID;
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at, comment_id);
CREATE INDEX idx_notifications_comment ON notifications(comment_id);
CREATE INDEX idx_notifications_created ON notifications(created_at);
CREATE INDEX idx_notifications_due ON notifications(email_at) WHERE email_at IS NOT NULL;

-- What somebody has read of the lines that have no row above: strings:<project id>:<translate or review>
-- and invite:<invite id>. For strings, `seen` is how many waited then: the line is unread again once more do.
CREATE TABLE notification_marks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0,
  read_at TEXT NOT NULL,
  PRIMARY KEY (user_id, item)
) WITHOUT ROWID;

-- What a person changed; without a row both emails are on.
CREATE TABLE notification_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_mention INTEGER NOT NULL DEFAULT 1,
  email_reply INTEGER NOT NULL DEFAULT 1,
  -- The secret of the link in every email that turns these emails off, which is all it can do. Kept as it
  -- is, since each email names it again.
  unsubscribe TEXT UNIQUE
);

-- the projects a person wants to hear nothing of
CREATE TABLE notification_mutes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, project_id)
) WITHOUT ROWID;
CREATE INDEX idx_notification_mutes_project ON notification_mutes(project_id);

-- How many texts the languages of a big project have and how many of them wait for approval, so that the
-- bell does not count them again each time (worker/waiting.ts). JSON. A project without a row, or with one
-- that is past its time, is counted when it is read.
CREATE TABLE waiting_texts (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  counts TEXT NOT NULL,
  fresh_until TEXT NOT NULL
) WITHOUT ROWID;

-- Names that a string left when somebody gave it another one, moved it or deleted it for good. For 30 days
-- an export that edits a file takes them out of it, as it does with the names in the trash. Otherwise the
-- next push would make a new string of each.
CREATE TABLE former_names (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  left_at TEXT NOT NULL,
  PRIMARY KEY (project_id, namespace, key)
) WITHOUT ROWID;
CREATE INDEX idx_former_names_left ON former_names(left_at);
