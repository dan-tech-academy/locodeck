// What goes from storage: versions that are too old to bring back, and deliveries that somebody deleted.
import { inList, sql, type Sql } from "../sql.ts";
import type { Bindings } from "../types.ts";
import { isoAt } from "../util.ts";
import { claim, hold, isMine, setRight, type Claimed } from "./publish.ts";
import { fileObject, filesOf, liveObject, versionObject } from "./serve.ts";

// The newest versions that can be brought back, none of them replaced longer ago than this. The live one stays in any case.
export const VERSIONS_KEPT = 50;
export const VERSION_DAYS = 90;
// What one run does at most
const DELIVERIES = 50;
const OBJECTS = 1000;
const VERSIONS = 200;

/** For the batch that deletes deliveries: their files are noted, and go once it is through. */
export function forgetDeliveries(where: Sql): Sql[] {
  const ids = sql`(SELECT id FROM deliveries WHERE ${where})`;
  return [
    sql`INSERT INTO deleted_deliveries (key, id) SELECT key, id FROM deliveries WHERE ${where} ON CONFLICT (key) DO UPDATE SET id = excluded.id, noted = noted + 1`,
    sql`DELETE FROM delivery_versions WHERE delivery_id IN ${ids}`,
    sql`DELETE FROM delivery_files WHERE delivery_id IN ${ids}`,
    sql`DELETE FROM deliveries WHERE ${where}`,
  ];
}

/** Takes the noted addresses and files out of storage: in the background of a request that noted some, and with each run of the jobs. */
export async function deleteNotedDeliveries({ DB: db, SCREENSHOTS: storage }: Bindings): Promise<void> {
  if (!storage) return;
  const { results } = await sql`SELECT key, id, noted FROM deleted_deliveries ORDER BY id IS NOT NULL LIMIT ${DELIVERIES}`.on(db).all<{ key: string; id: string | null; noted: number }>();
  if (!results.length) return;
  // the addresses first, since those are what people wait for
  await storage.delete(results.map(({ key }) => liveObject(key)));
  let left = OBJECTS;
  for (const { key, id, noted } of results) {
    let isEmpty = id === null;
    while (!isEmpty && left > 0) {
      const { objects } = await storage.list({ prefix: filesOf(id!), limit: OBJECTS });
      if (objects.length) await storage.delete(objects.map((it) => it.key));
      left -= objects.length;
      isEmpty = objects.length < OBJECTS;
    }
    // not one that somebody noted again meanwhile, who may have written it after it went from storage
    if (isEmpty) await sql`DELETE FROM deleted_deliveries WHERE key = ${key} AND noted = ${noted}`.on(db).run();
  }
}

/**
 * Hourly: takes versions out that are too many or too old, the files that only they had, and files that went up for
 * a version which never came.
 */
export async function cleanDeliveries({ DB: db, SCREENSHOTS: storage }: Bindings, now = Date.now()): Promise<void> {
  if (!storage) return;
  // The oldest version that stays. Its days count from when another one replaced it: the newest version from before
  // them was still there when they began.
  const floor = sql`MIN(d.live, MAX(d.version - ${VERSIONS_KEPT - 1},
    COALESCE((SELECT MAX(number) FROM delivery_versions WHERE delivery_id = d.id AND created_at < ${isoAt(now - VERSION_DAYS * 86_400_000)}), 0)))`;
  // Those that are the furthest behind come first, so that every one has its turn.
  const [old, unused] = (await db.batch(
    [
      sql`SELECT d.id, ${floor} AS floor FROM deliveries d
        WHERE EXISTS (SELECT 1 FROM delivery_versions v WHERE v.delivery_id = d.id AND v.number < ${floor})
        ORDER BY floor - (SELECT MIN(number) FROM delivery_versions WHERE delivery_id = d.id) DESC LIMIT ${DELIVERIES}`,
      // the planner would go through all files, as those have the order that DISTINCT asks for
      sql`SELECT DISTINCT delivery_id AS id FROM delivery_files INDEXED BY idx_delivery_files_unused WHERE last <= 0 LIMIT ${DELIVERIES}`,
    ].map((statement) => statement.on(db)),
  )) as [D1Result<{ id: string; floor: number }>, D1Result<{ id: string }>];
  const floors = new Map([...unused.results.map(({ id }): [string, number] => [id, 0]), ...old.results.map(({ id, floor }): [string, number] => [id, floor])]);
  for (const [id, floor] of floors) {
    // so that nobody builds on a file that goes, or brings back a version that does
    const delivery = await claim(db, id);
    if (!delivery) continue;
    try {
      await cleanDelivery(db, storage, delivery, floor);
    } catch (e) {
      // somebody else has it by now, and the next run takes what is left
      if ((e as { status?: number }).status !== 409) throw e;
    }
  }
}

async function cleanDelivery(db: D1Database, storage: R2Bucket, delivery: Claimed, floor: number): Promise<void> {
  const { id } = delivery;
  await setRight(storage, delivery);
  const oldest = Math.min(floor, delivery.live);
  const versions = await sql`SELECT number FROM delivery_versions WHERE delivery_id = ${id} AND number < ${oldest} ORDER BY number LIMIT ${VERSIONS}`.on(db).all<{ number: number }>();
  const numbers = versions.results.map(({ number }) => number);
  const next = numbers.length < VERSIONS ? oldest : numbers[numbers.length - 1] + 1;
  await hold(db, delivery);
  // the next one is there when it went up and never came
  await storage.delete([...numbers, delivery.version + 1].map((number) => versionObject(id, number)));
  // A version leaves the list before the first of its files goes. Those are marked, so that no new version counts
  // on them, and the next run goes on where this one ends.
  const [, , marked] = (await db.batch(
    [
      sql`DELETE FROM delivery_versions WHERE delivery_id = ${id} AND number IN ${inList(numbers)} AND ${isMine(delivery)}`,
      sql`UPDATE delivery_files SET last = -1 WHERE delivery_id = ${id} AND last < ${Math.max(next, 1)} AND ${isMine(delivery)}`,
      sql`SELECT hash FROM delivery_files WHERE delivery_id = ${id} AND last = -1 LIMIT ${OBJECTS}`,
    ].map((statement) => statement.on(db)),
  )) as [D1Result, D1Result, D1Result<{ hash: string }>];
  const hashes = marked.results.map(({ hash }) => hash);
  // right before, since whoever has the delivery next may put the same files there again
  await hold(db, delivery);
  if (hashes.length) await storage.delete(hashes.map((hash) => fileObject(id, hash)));
  await db.batch(
    [
      sql`DELETE FROM delivery_files WHERE delivery_id = ${id} AND hash IN ${inList(hashes)}`,
      // Storage took longer than the claim. A version that came meanwhile may have had one of these files, and the
      // next job puts it there again.
      sql`UPDATE deliveries SET changes = changes + 1 WHERE id = ${id} AND NOT ${isMine(delivery)}`,
      sql`UPDATE deliveries SET claimed_until = NULL WHERE id = ${id} AND claimed_until = ${delivery.claimed_until}`,
    ].map((statement) => statement.on(db)),
  );
}
