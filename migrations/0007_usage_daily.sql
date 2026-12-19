-- Daily totals of metered work, one row per UTC day and metric (worker/limits.ts).
-- mt_chars: characters of source text sent to Workers AI for machine translation. Machine
-- translation stops for the day once the total reaches MT_DAILY_CHAR_LIMIT.
-- The hourly cron removes rows older than 30 days.
CREATE TABLE usage_daily (
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, metric)
) WITHOUT ROWID;
