-- What AI translation knows of a project (worker/translate.ts): what its app is, and its glossary
-- (worker/routes/glossary.ts). Everything here is new, and nothing reads it before this migration's
-- Worker, so apply it before deploying.

-- What the owner says about the app, such as who uses it and how it speaks to them.
ALTER TABLE projects ADD COLUMN about TEXT NOT NULL DEFAULT '';

-- Counts the changes to the project's glossary. A change is planned from a read of the whole glossary and
-- starts by raising the count that it read. NOT NULL is the guard: when another request changed the
-- glossary since, the count becomes NULL, which aborts the change with everything in it.
ALTER TABLE projects ADD COLUMN glossary_revision INTEGER NOT NULL DEFAULT 0;

-- The words of a project that are translated one way everywhere, or never.
CREATE TABLE glossary_terms (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- in the base language, once for a project without regard to case. SQLite folds the letters of ASCII only
  -- (NOCASE); the Worker compares those of every script.
  term TEXT NOT NULL COLLATE NOCASE,
  -- what it means or how to use it, for whoever translates
  note TEXT NOT NULL DEFAULT '',
  -- 1: the term is never translated, and has no translations
  keep INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, term)
);

-- How a term is translated into one language of the project. D1 does not enforce foreign key actions:
-- deleting a project or a language deletes these rows in the same batch.
CREATE TABLE glossary_translations (
  term_id TEXT NOT NULL REFERENCES glossary_terms(id) ON DELETE CASCADE,
  language_id TEXT NOT NULL REFERENCES languages(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  PRIMARY KEY (term_id, language_id)
) WITHOUT ROWID;
CREATE INDEX idx_glossary_translations_language ON glossary_translations(language_id);
