-- The translation memory (worker/memory/), every check with its settings (worker/findings.ts) and what AI
-- translation reads about a string. All of it is new, so apply it before deploying the Worker that reads
-- it: the one before keeps working on it.

-- Whether the memory fills an empty translation by itself. Projects that are there keep what they chose for
-- automatic translation, so nothing begins to write in one that wanted none.
ALTER TABLE projects ADD COLUMN memory_fill INTEGER NOT NULL DEFAULT 1;
UPDATE projects SET memory_fill = 0 WHERE auto_mt = 0;
-- whether the other projects of the owner get its texts
ALTER TABLE projects ADD COLUMN shares_memory INTEGER NOT NULL DEFAULT 1;
-- The severities somebody chose, as JSON: { "missing_number": "off" }. A code that is not in it has its default,
-- and for a language what the project has.
ALTER TABLE projects ADD COLUMN checks TEXT NOT NULL DEFAULT '{}';
ALTER TABLE languages ADD COLUMN checks TEXT NOT NULL DEFAULT '{}';
-- what a translator into this language has to know, such as how to address people
ALTER TABLE languages ADD COLUMN note TEXT NOT NULL DEFAULT '';

-- the most characters that a text of the string may have; NULL for no limit
ALTER TABLE keys ADD COLUMN max_length INTEGER;
ALTER TABLE trashed_keys ADD COLUMN max_length INTEGER;
-- What AI saw on the picture: NULL until it looked, '' when the text is not on it. The two after it tell when
-- somebody last began to look, so that no other request looks at the same time, and how often that was, so that
-- a picture that no model can read is left alone in the end.
ALTER TABLE screenshots ADD COLUMN seen TEXT;
ALTER TABLE screenshots ADD COLUMN seen_at TEXT;
ALTER TABLE screenshots ADD COLUMN seen_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE trashed_screenshots ADD COLUMN seen TEXT;
ALTER TABLE trashed_screenshots ADD COLUMN seen_at TEXT;
ALTER TABLE trashed_screenshots ADD COLUMN seen_tries INTEGER NOT NULL DEFAULT 0;
-- what was read for a translation of AI, as JSON
ALTER TABLE translation_history ADD COLUMN context TEXT;
ALTER TABLE trashed_history ADD COLUMN context TEXT;

-- What the checks find is worked out when somebody asks (worker/qa.ts). These two tables hold what cannot be.
-- Their rows stay where they are while a string is in the trash, since its id stays the same, and so they
-- have no foreign key to it. They go when it is deleted for good.

-- A finding that somebody wants to see no more in one string and language.
CREATE TABLE ignored_findings (
  key_id TEXT NOT NULL,
  language_id TEXT NOT NULL,
  code TEXT NOT NULL,
  -- its words, which tell it from the others of its code
  detail TEXT NOT NULL,
  PRIMARY KEY (key_id, language_id, code, detail)
) WITHOUT ROWID;

-- What AI found when it read a text for spelling and grammar.
CREATE TABLE readings (
  key_id TEXT NOT NULL,
  language_id TEXT NOT NULL,
  -- the SHA-256 of the text that was read: it says nothing about another one
  text_hash TEXT NOT NULL,
  -- a JSON array of mistakes (worker/qa/reading.ts), empty when there are none
  mistakes TEXT NOT NULL,
  read_at TEXT NOT NULL,
  PRIMARY KEY (key_id, language_id)
) WITHOUT ROWID;

-- The entries of TMX files, which belong to the account that imported them. The languages are written as
-- plainTag has them (worker/memory/languages.ts). Every query asks by the key, so an entry costs two rows
-- written: this one, and the one that finds it by its id.
CREATE TABLE memory_entries (
  id TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_language TEXT NOT NULL,
  language TEXT NOT NULL,
  source TEXT NOT NULL,
  text TEXT NOT NULL,
  -- the file it came in, and the user who imported that
  file_name TEXT NOT NULL,
  created_by TEXT,
  -- when the file says it was changed, else when it was imported
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, source_language, language, source)
) WITHOUT ROWID;

-- The memory looks for texts. This index answers that alone, and also what the one before it did.
CREATE INDEX idx_translations_language_text ON translations(language_id, text);
DROP INDEX idx_translations_lang;
