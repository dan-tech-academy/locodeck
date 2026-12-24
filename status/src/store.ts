// What the database of this Worker keeps: figures by day, and what was down (migrations/).

// how many days are kept and shown, today included
export const KEPT_DAYS = 90;
// Newest first, after what is down now. More than this many in 90 days are not shown.
const MOST_INCIDENTS = 200;
const DAY = 86_400;

// `at` is a time in unix seconds.
export const minuteOf = (at: number): number => Math.floor(at / 60);
export const dayOf = (at: number): string => new Date(at * 1000).toISOString().slice(0, 10);
// the days that are kept, oldest first
export const daysUntil = (at: number): string[] => Array.from({ length: KEPT_DAYS }, (_, i) => dayOf(at - (KEPT_DAYS - 1 - i) * DAY));

export type DayRow = { day: string; service: string; checks: number; failed: number; checked_at: number };
export type IncidentRow = { service: string; started_at: number; ended_at: number | null };

// When each service was last tried, as far as that was today or yesterday.
export async function lastChecks(db: D1Database, at: number): Promise<Record<string, number>> {
  const { results } = await db
    .prepare("SELECT service, MAX(checked_at) AS checked_at FROM days WHERE day >= ? GROUP BY service")
    .bind(dayOf(at - DAY))
    .all<{ service: string; checked_at: number }>();
  return Object.fromEntries(results.map((row) => [row.service, row.checked_at]));
}

// Files the results of a run that began at `at`, all of them or none. A minute counts once: a run that
// Cloudflare starts twice, or one that ends after a later run of the same day, changes nothing.
export async function save(db: D1Database, results: { service: string; failed: boolean }[], at: number): Promise<void> {
  const day = dayOf(at);
  const minute = minuteOf(at) * 60;
  const newest = "NOT EXISTS (SELECT 1 FROM days WHERE day >= ? AND service = ? AND checked_at >= ?)";
  await db.batch(
    results.flatMap(({ service, failed }) => [
      // before the row of the day, which says whether this check is the newest
      failed
        ? db
            .prepare(`INSERT INTO incidents (service, started_at) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM incidents WHERE service = ? AND ended_at IS NULL) AND ${newest}`)
            .bind(service, at, service, day, service, minute)
        : db.prepare(`UPDATE incidents SET ended_at = ? WHERE service = ? AND ended_at IS NULL AND ${newest}`).bind(at, service, day, service, minute),
      db
        .prepare(
          `INSERT INTO days (day, service, checks, failed, checked_at) VALUES (?, ?, 1, ?, ?)
           ON CONFLICT (day, service) DO UPDATE SET checks = checks + 1, failed = failed + excluded.failed, checked_at = excluded.checked_at
           WHERE checked_at < ?`,
        )
        .bind(day, service, failed ? 1 : 0, at, minute),
    ]),
  );
}

export async function prune(db: D1Database, at: number): Promise<void> {
  const [first] = daysUntil(at);
  await db.batch([
    db.prepare("DELETE FROM days WHERE day < ?").bind(first),
    db.prepare("DELETE FROM incidents WHERE ended_at < ?").bind(startOf(first)),
  ]);
}

const startOf = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 1000;

export async function read(db: D1Database, at: number): Promise<{ days: DayRow[]; incidents: IncidentRow[] }> {
  const [first] = daysUntil(at);
  const [days, incidents] = await db.batch([
    db.prepare("SELECT day, service, checks, failed, checked_at FROM days WHERE day >= ?").bind(first),
    db
      .prepare("SELECT service, started_at, ended_at FROM incidents WHERE ended_at IS NULL OR ended_at >= ? ORDER BY ended_at IS NULL DESC, started_at DESC LIMIT ?")
      .bind(startOf(first), MOST_INCIDENTS),
  ]);
  return { days: days.results as DayRow[], incidents: incidents.results as IncidentRow[] };
}
