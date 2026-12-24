-- One row for each service and UTC day: how many checks it had, how many of them failed, and when the
-- last one began (unix seconds, like every time here). A check writes this one row.
CREATE TABLE days (
  day TEXT NOT NULL,
  service TEXT NOT NULL,
  checks INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (day, service)
) WITHOUT ROWID;

-- What was down: from the first check that failed to the first that was good again.
CREATE TABLE incidents (
  service TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (service, started_at)
) WITHOUT ROWID;
-- a service is down once at a time
CREATE UNIQUE INDEX idx_incidents_open ON incidents(service) WHERE ended_at IS NULL;
