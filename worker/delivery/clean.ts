// What goes from storage: versions that are too old to bring back, and deliveries that somebody deleted.
import { sql, type Sql } from "../sql.ts";
import type { Bindings } from "../types.ts";
import { isoAt } from "../util.ts";
import { claim } from "./publish.ts";
import { fileObject, filesOf, liveObject, versionObject } from "./serve.ts";

// The newest versions that can be brought back, none of them older than this. The live one stays in any case.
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
    sql`INSERT INTO deleted_deliveries (key, id) SELECT key, id FROM deliveries WHERE ${where} ON CONFLICT (key) DO UPDATE SET id = excluded.id`,
    sql`DELETE FROM delivery_versions WHERE delivery_id IN ${ids}`,
    sql`DELETE FROM delivery_files WHERE delivery_id IN ${ids}`,
    sql`DELETE FROM deliveries WHERE ${where}`,
  ];
}

/** Takes the noted addresses and files out of storage: in the background of a request that noted some, and with each run of the jobs. */
export async function deleteNotedDeliveries({ DB: db, SCREENSHOTS: storage }: Bindings): Promise<void> {
  if (!storage) return;
  const { results } = await sql`SELECT key, id FROM deleted_deliveries ORDER BY id IS NOT NULL LIMIT ${DELIVERIES}`.on(db).all<{ key: string; id: string | null }>();
  if (!results.length) return;
  // the addresses first, since those are what people wait for
  await storage.delete(results.map(({ key }) => liveObject(key)));
  let left = OBJECTS;
  for (const { key, id } of results) {
    let isEmpty = id === null;
    while (!isEmpty && left > 0) {
      const { objects } = await storage.list({ prefix: filesOf(id!), limit: OBJECTS });
      if (objects.length) await storage.delete(objects.map((it) => it.key));
      left -= objects.length;
      isEmpty = objects.length < OBJECTS;
    }
    if (isEmpty) await sql`DELETE FROM deleted_deliveries WHERE key = ${key}`.on(db).run();
  }
}

/** Hourly: takes versions out that are too many or too old, and the files that only they had. */
export async function cleanDeliveries({ DB: db, SCREENSHOTS: storage }: Bindings, now = Date.now()): Promise<void> {
  if (!storage) return;
  // the oldest version that stays
  const floor = sql`MIN(d.live, MAX(d.version - ${VERSIONS_KEPT - 1},
    COALESCE((SELECT MIN(number) FROM delivery_versions WHERE delivery_id = d.id AND created_at >= ${isoAt(now - VERSION_DAYS * 86_400_000)}), d.version)))`;
  const { results } = await sql`SELECT d.id, ${floor} AS floor FROM deliveries d
    WHERE EXISTS (SELECT 1 FROM delivery_versions v WHERE v.delivery_id = d.id AND v.number < ${floor}) LIMIT ${DELIVERIES}`
    .on(db)
    .all<{ id: string; floor: number }>();
  for (const { id, floor } of results) {
    // so that nobody builds on a file that goes, or brings back a version that does
    const delivery = await claim(db, id);
    if (!delivery) continue;
    const oldest = Math.min(floor, delivery.live);
    const versions = await sql`SELECT number FROM delivery_versions WHERE delivery_id = ${id} AND number < ${oldest} ORDER BY number LIMIT ${VERSIONS}`.on(db).all<{ number: number }>();
    const numbers = versions.results.map(({ number }) => number);
    const next = numbers.length < VERSIONS ? oldest : numbers[numbers.length - 1] + 1;
    const files = await sql`SELECT hash FROM delivery_files WHERE delivery_id = ${id} AND last < ${next} LIMIT ${OBJECTS - VERSIONS}`.on(db).all<{ hash: string }>();
    const hashes = files.results.map(({ hash }) => hash);
    // While files are left, the last of their versions stays in the list, so that the next run goes on here.
    const done = hashes.length < OBJECTS - VERSIONS ? numbers : numbers.slice(0, -1);
    await storage.delete([...done.map((number) => versionObject(id, number)), ...hashes.map((hash) => fileObject(id, hash))]);
    await db.batch(
      [
        sql`DELETE FROM delivery_versions WHERE delivery_id = ${id} AND number IN (SELECT value FROM json_each(${JSON.stringify(done)}))`,
        sql`DELETE FROM delivery_files WHERE delivery_id = ${id} AND hash IN (SELECT value FROM json_each(${JSON.stringify(hashes)}))`,
        sql`UPDATE deliveries SET claimed_until = NULL WHERE id = ${id} AND claimed_until = ${delivery.claimed_until}`,
      ].map((statement) => statement.on(db)),
    );
  }
}
