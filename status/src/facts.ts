// What the page and status.json say, worked out from what the database keeps.
import { SERVICES, type Service } from "./checks.ts";
import { daysUntil, type DayRow, type IncidentRow } from "./store.ts";

// Older than this, the last check says nothing about now.
const LATE_AFTER = 5 * 60;

export type Day = { day: string; checks: number; failed: number };
export type ServiceFacts = {
  id: string;
  name: string;
  // how the last check went; null before the first one
  up: boolean | null;
  // the share of its checks that went well, in percent; null before the first one
  uptime: number | null;
  // every one of the 90 days, oldest first; one without checks has zeros
  days: Day[];
};
export type Incident = { service: string; name: string; startedAt: number; endedAt: number | null };
export type Facts = {
  // new: nothing was checked in the 90 days
  state: "good" | "down" | "late" | "new";
  checkedAt: number | null;
  services: ServiceFacts[];
  incidents: Incident[];
};

// Rounded down, so that it is 100 only when nothing failed.
export const percent = (checks: number, failed: number): number | null => (checks ? Math.floor(((checks - failed) * 10_000) / checks) / 100 : null);

// `now` is in unix seconds. What is on file about any other service than `tried` is left out.
export function factsOf({ days, incidents }: { days: DayRow[]; incidents: IncidentRow[] }, now: number, tried: Service[] = SERVICES): Facts {
  const names = new Map(tried.map(({ id, name }) => [id, name]));
  const known = incidents
    .filter(({ service }) => names.has(service))
    .map((row) => ({ service: row.service, name: names.get(row.service)!, startedAt: row.started_at, endedAt: row.ended_at }));
  const down = new Set(known.filter(({ endedAt }) => endedAt === null).map(({ service }) => service));

  const rows = new Map(days.map((row) => [`${row.day} ${row.service}`, row]));
  const services = tried.map(({ id, name }): ServiceFacts => {
    const each = daysUntil(now).map((day): Day => {
      const row = rows.get(`${day} ${id}`);
      return { day, checks: row?.checks ?? 0, failed: row?.failed ?? 0 };
    });
    const sum = (field: "checks" | "failed") => each.reduce((total, day) => total + day[field], 0);
    const uptime = percent(sum("checks"), sum("failed"));
    return { id, name, up: uptime === null ? null : !down.has(id), uptime, days: each };
  });

  const checkedAt = days.length ? Math.max(...days.map(({ checked_at }) => checked_at)) : null;
  const state = checkedAt === null ? "new" : now - checkedAt > LATE_AFTER ? "late" : down.size ? "down" : "good";
  return { state, checkedAt, services, incidents: known };
}

const iso = (at: number | null): string | null => (at === null ? null : new Date(at * 1000).toISOString().replace(".000Z", "Z"));

// The same for programs. Without facts, the database of this page did not answer.
export function jsonOf(facts: Facts | null): object {
  if (!facts) return { status: "unknown", checked_at: null, services: [], incidents: [] };
  return {
    status: facts.state,
    checked_at: iso(facts.checkedAt),
    services: facts.services,
    incidents: facts.incidents.map(({ service, startedAt, endedAt }) => ({ service, started_at: iso(startedAt), ended_at: iso(endedAt) })),
  };
}
