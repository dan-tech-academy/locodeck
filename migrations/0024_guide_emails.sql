-- Emails that help somebody start, which people can turn off, and news of locodeck, which they have to ask for
-- (worker/guide-emails.ts). And the summary of both that whoever runs the instance gets (worker/summary.ts).
-- Everything here is new, so apply it before deploying the Worker that reads it: the one before keeps working on it.

-- When somebody turned the emails that help them start off. NULL while they are on.
ALTER TABLE notification_settings ADD COLUMN guide_off_at TEXT;
-- When somebody asked for news and offers. NULL for everybody who did not, and then there are none.
ALTER TABLE notification_settings ADD COLUMN news_at TEXT;

-- When somebody was first seen to have a translation. It stays when they delete it, since it ends the emails that
-- help them start. Set for new accounts by the hourly job, and when a project, a language or the trash goes.
ALTER TABLE users ADD COLUMN translated_at TEXT;

-- New accounts are looked for every hour.
CREATE INDEX idx_users_created ON users(created_at);

-- The emails that help somebody start, each of which goes to them once at most. An email has its row before it
-- goes out, so that it never goes out twice.
CREATE TABLE guide_emails (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- start, language or stuck
  kind TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  -- the code of the error when it could not be sent
  error TEXT,
  -- 1 while the next run tries again
  again INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, kind)
) WITHOUT ROWID;
CREATE INDEX idx_guide_emails_sent ON guide_emails(sent_at);

-- One summary for each UTC day: its numbers, which the one after it is compared with.
CREATE TABLE summaries (
  day TEXT PRIMARY KEY,
  -- a JSON object, empty while the summary is being made
  totals TEXT NOT NULL DEFAULT '{}',
  sent_at TEXT NOT NULL
) WITHOUT ROWID;

-- Who stood in a summary as somebody worth a personal email. Nobody does twice.
CREATE TABLE summary_people (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  named_at TEXT NOT NULL
) WITHOUT ROWID;
