// Publishing a delivery: its strings become files in storage, and its address shows them (serve.ts).
//
// Whoever writes a string marks the deliveries of the project (watch.ts), which counts up `changes`. Then one
// request or job claims the delivery, so that no two of them publish it at once, builds the files, and says
// which of the changes they have. Files stand under their hash, so what did not change is stored once.

import type { HistoryActor } from "../core.ts";
import { keysWhere, parseStates, type State } from "../filters.ts";
import { fileFormat, type FormatId, type LeftOut, type ProjectString } from "../formats/index.ts";
import { foldAscii, parseTagFilter } from "../key-tags.ts";
import { addToday, today } from "../limits.ts";
import { inList, sql, type Sql } from "../sql.ts";
import type { Bindings } from "../types.ts";
import { err, isoAt, nowIso, sha256hex } from "../util.ts";
import { fileObject, liveObject, versionObject, type Live } from "./serve.ts";

export type Delivery = {
  id: string;
  project_id: string;
  key: string;
  name: string;
  format: FormatId;
  languages: string | null;
  namespaces: string | null;
  tag: string | null;
  state: string;
  automatic: number;
  version: number;
  live: number;
  published_at: string | null;
  changes: number;
  built: number;
  missing: string;
  missing_strings: number;
  claimed_until: string | null;
  error: string | null;
  created_at: string;
  created_by: string | null;
};
// with the account that its reading counts for
export type Claimed = Delivery & { owner_id: string };

export const MAX_BYTES = 25_000_000;
const MAX_FILES = 2_000;
// One that does not come back within this time has died, and somebody else may go on
const CLAIM_MS = 90_000;
const RETRY_MS = 60_000;
const DELIVERIES_A_RUN = 20;
// Uploads at the same time
const UPLOADS = 6;
// Rows that deliveries of one account may read in a day before they go out every 15 minutes only
export const ROWS_A_DAY = 50_000_000;
const SLOW_MS = 15 * 60_000;

/** What went out by itself, in the list of versions. */
export const ITSELF: HistoryActor = { actorType: "delivery", actorId: null, actorName: null };

// ---------- claims ----------

/** Takes the delivery for the caller alone, or null when somebody else has it. */
export async function claim(db: D1Database, id: string, now = Date.now()): Promise<Claimed | null> {
  return sql`UPDATE deliveries SET claimed_until = ${isoAt(now + CLAIM_MS)}
    WHERE id = ${id} AND (claimed_until IS NULL OR claimed_until <= ${isoAt(now)})
    RETURNING *, (SELECT owner_id FROM projects WHERE id = project_id) AS owner_id`
    .on(db)
    .first<Claimed>();
}

const changedMeanwhile = () => err(409, "conflict", "This delivery changed while it was published");

/**
 * Right before the address is written: whoever took longer than the claim holds stops here, as the one who took
 * the delivery over has shown something newer since.
 */
async function renew(db: D1Database, delivery: Delivery): Promise<void> {
  const until = isoAt(Date.now() + CLAIM_MS);
  const { meta } = await sql`UPDATE deliveries SET claimed_until = ${until} WHERE id = ${delivery.id} AND claimed_until = ${delivery.claimed_until}`.on(db).run();
  if (!meta.changes) throw changedMeanwhile();
  delivery.claimed_until = until;
}

/** After the address was written for a delivery that is gone by now, or has another address: takes it down again. */
async function takeBack(db: D1Database, { id, key }: Delivery): Promise<void> {
  const still = await sql`SELECT key FROM deliveries WHERE id = ${id}`.on(db).first<{ key: string }>();
  if (still?.key === key) return;
  await sql`INSERT INTO deleted_deliveries (key, id) VALUES (${key}, ${still ? null : id}) ON CONFLICT (key) DO UPDATE SET id = excluded.id`.on(db).run();
}

/** For what a person asks: waits for whoever is at work on the delivery, and gives it back afterwards. */
export async function withDelivery<T>(db: D1Database, id: string, work: (delivery: Claimed) => Promise<T>): Promise<T> {
  let delivery = await claim(db, id);
  for (let tries = 0; !delivery && tries < 20; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    delivery = await claim(db, id);
  }
  if (!delivery) throw err(409, "conflict", "This delivery is being published. Try again in a minute");
  try {
    return await work(delivery);
  } finally {
    await sql`UPDATE deliveries SET claimed_until = NULL WHERE id = ${id} AND claimed_until = ${delivery.claimed_until}`.on(db).run();
  }
}

// ---------- building ----------

// A string that the format cannot hold, as Android with a name that is none there
export type Missing = LeftOut & { namespace: string };
type Built = { files: Map<string, string>; languages: string[]; strings: number; bytes: number; rows: number; missing: Missing[] };

const jsonList = (list: string | null): string[] | null => (list === null ? null : (JSON.parse(list) as string[]));

/** The condition on `keys k` for the strings that a delivery has. */
export function stringsOf(delivery: Delivery): Sql {
  const namespaces = jsonList(delivery.namespaces);
  return sql`${namespaces ? sql`k.namespace IN ${inList(namespaces)}` : sql`true`} AND ${keysWhere(delivery.project_id, { tag: parseTagFilter(delivery.tag) })}`;
}

/** The files that the delivery has now. Those that storage does not have are put there. */
async function build(db: D1Database, storage: R2Bucket, delivery: Delivery): Promise<Built> {
  const format = fileFormat(delivery.format);
  const chosen = jsonList(delivery.languages);
  const all = await sql`SELECT id, tag, is_base FROM languages WHERE project_id = ${delivery.project_id} ORDER BY is_base DESC, tag`
    .on(db)
    .all<{ id: string; tag: string; is_base: number }>();
  const base = all.results.find((it) => it.is_base);
  const languages = all.results.filter(({ id }) => !chosen || chosen.includes(id));
  const namespaces = jsonList(delivery.namespaces);
  const where = stringsOf(delivery);
  const states = parseStates(delivery.state);

  // Every language has the file of every namespace, also an empty one, so that an app never asks for one that is not there
  const [spaces, stored] = await Promise.all([
    sql`SELECT DISTINCT k.namespace FROM keys k WHERE ${where} ORDER BY k.namespace`.on(db).all<{ namespace: string }>(),
    sql`SELECT hash FROM delivery_files WHERE delivery_id = ${delivery.id}`.on(db).all<{ hash: string }>(),
  ]);
  const names = spaces.results.length ? spaces.results.map(({ namespace }) => namespace) : (namespaces ?? ["default"]);
  if (languages.length * names.length > MAX_FILES) {
    throw err(400, "too_large", `This delivery would have ${languages.length * names.length} files, and ${MAX_FILES} is the most`);
  }
  const known = new Set(stored.results.map(({ hash }) => hash));
  let rows = (spaces.meta?.rows_read ?? 0) + (stored.meta?.rows_read ?? 0);

  type Text = { namespace: string; key: string; text: string; state: State };
  const textsOf = async (language: string, inStates: State[]) => {
    const found = await sql`SELECT k.namespace, k.key, t.text, t.state FROM translations t JOIN keys k ON k.id = t.key_id
      WHERE t.language_id = ${language} AND t.text <> '' AND ${inStates.length ? sql`t.state IN ${inList(inStates)}` : sql`true`} AND ${where} ORDER BY k.key`
      .on(db)
      .all<Text>();
    rows += found.meta?.rows_read ?? 0;
    return found.results;
  };
  // The base text of each string, in any state: XLIFF has it beside the translation, and Android takes no
  // translation without it.
  const ofBase = base ? await textsOf(base.id, []) : [];
  const placeOf = ({ namespace, key }: { namespace: string; key: string }) => JSON.stringify([namespace, key]);
  const sources = new Map(ofBase.map((it) => [placeOf(it), it.text]));

  const files = new Map<string, string>();
  const missing: Missing[] = [];
  let [strings, bytes] = [0, 0];
  const uploads = new Set<Promise<unknown>>();
  for (const { id, tag } of languages) {
    const bySpace = new Map<string, ProjectString[]>(names.map((name) => [name, []]));
    const found = id === base?.id ? ofBase.filter(({ state }) => states.includes(state)) : await textsOf(id, states);
    for (const { namespace, key, text } of found) {
      const source = sources.get(placeOf({ namespace, key }));
      const texts: Record<string, string> = Object.create(null);
      if (source !== undefined && base) texts[base.tag] = source;
      texts[tag] = text;
      bySpace.get(namespace)?.push({ key, namespace, texts });
    }
    for (const [namespace, list] of bySpace) {
      const { data, total, leftOut } = await format.write(null, list, [tag], base?.tag ?? tag);
      const text = data as string;
      const name = `${namespace === "default" ? "" : `${namespace}/`}${tag}.${format.extension}`;
      const hash = await sha256hex(text);
      files.set(name, hash);
      strings += total;
      for (const it of leftOut) missing.push({ ...it, namespace });
      bytes += new TextEncoder().encode(text).length;
      if (bytes > MAX_BYTES) throw err(400, "too_large", `This delivery is larger than ${MAX_BYTES / 1e6} MB. Take fewer languages or namespaces, or make two of it`);
      if (known.has(hash)) continue;
      known.add(hash);
      const upload = storage.put(fileObject(delivery.id, hash), text, { httpMetadata: { contentType: format.contentType } }).finally(() => uploads.delete(upload));
      uploads.add(upload);
      if (uploads.size >= UPLOADS) await Promise.race(uploads);
    }
  }
  await Promise.all(uploads);
  return { files, languages: languages.map(({ tag }) => tag), strings, bytes, rows, missing };
}

// ---------- publishing ----------

const put = (storage: R2Bucket, name: string, value: unknown) =>
  storage.put(name, JSON.stringify(value), { httpMetadata: { contentType: "application/json; charset=utf-8" } });

export async function versionOf(storage: R2Bucket, delivery: Pick<Delivery, "id">, version: number): Promise<Live | null> {
  const found = version > 0 ? await storage.get(versionObject(delivery.id, version)) : null;
  return found ? found.json<Live>() : null;
}

/**
 * Builds a claimed delivery and shows it at its address. Answers the row as it is then. When every file is the
 * one of the newest version there is no new version, and the address goes to that one.
 */
export async function publish(env: Bindings, delivery: Claimed, by: HistoryActor): Promise<Delivery> {
  const { DB: db, SCREENSHOTS: storage } = env;
  if (!storage) throw err(503, "storage_unavailable", "R2 binding is not configured");
  const [built, before] = [await build(db, storage, delivery), await versionOf(storage, delivery, delivery.version)];
  const changed = [...built.files].filter(([name, hash]) => before?.files[name] !== hash).map(([name]) => name);
  const gone = Object.keys(before?.files ?? {}).filter((name) => !built.files.has(name));
  const contentType = fileFormat(delivery.format).contentType;
  const isSame = before !== null && !changed.length && !gone.length && before.content_type === contentType && before.languages.join() === built.languages.join();

  // A tag that is gone, or strings that somebody moved to another namespace: the app would show nothing but keys.
  if (by === ITSELF && !built.strings && before?.strings) {
    throw err(400, "would_be_empty", "It would have no strings any more, so the last version stays. Publish it yourself if that is meant");
  }

  const version = isSame ? delivery.version : delivery.version + 1;
  const now = nowIso();
  const live: Live = isSame
    ? before
    : { delivery: delivery.id, version, published_at: now, languages: built.languages, strings: built.strings, content_type: contentType, files: Object.fromEntries([...built.files].sort(([a], [b]) => (a < b ? -1 : 1))) };
  await renew(db, delivery);
  if (!isSame) await put(storage, versionObject(delivery.id, version), live);
  if (!isSame || delivery.live !== version) await put(storage, liveObject(delivery.key), live);

  const kept = new Set(built.files.values());
  const left = [...new Set(Object.values(before?.files ?? {}))].filter((hash) => !kept.has(hash));
  const came = [...new Set(changed.map((name) => built.files.get(name)!))];
  const others = [...changed, ...gone].sort();
  const [row] = await db.batch<Delivery>(
    [
      sql`UPDATE deliveries SET version = ${version}, live = ${version}, built = ${delivery.changes}, error = NULL, claimed_until = NULL,
          missing = ${JSON.stringify(built.missing.slice(0, 20))}, missing_strings = ${built.missing.length},
          published_at = ${isSame && delivery.live === version ? delivery.published_at : now}
        WHERE id = ${delivery.id} AND claimed_until = ${delivery.claimed_until} RETURNING *`,
      ...(isSame
        ? []
        : [
            sql`INSERT INTO delivery_versions (delivery_id, number, created_at, files, strings, bytes, changed, changed_files, actor_type, actor_id, actor_name)
              SELECT ${delivery.id}, ${version}, ${now}, ${built.files.size}, ${built.strings}, ${built.bytes}, ${JSON.stringify(others.slice(0, 20))}, ${others.length},
                ${by.actorType}, ${by.actorId}, ${by.actorName}
              WHERE EXISTS (SELECT 1 FROM deliveries WHERE id = ${delivery.id})
              ON CONFLICT (delivery_id, number) DO NOTHING`,
            sql`UPDATE delivery_files SET last = ${delivery.version} WHERE delivery_id = ${delivery.id} AND hash IN ${inList(left)}`,
            sql`INSERT INTO delivery_files (delivery_id, hash) SELECT ${delivery.id}, value FROM json_each(${JSON.stringify(came)})
              WHERE EXISTS (SELECT 1 FROM deliveries WHERE id = ${delivery.id})
              ON CONFLICT (delivery_id, hash) DO UPDATE SET last = NULL`,
          ]),
      addToday(db, [{ metric: `delivery:${delivery.owner_id}`, limit: Number.MAX_SAFE_INTEGER }], built.rows),
    ].map((statement) => ("on" in statement ? statement.on(db) : statement)),
  );
  const after = row.results[0];
  if (!after) {
    await takeBack(db, delivery);
    throw changedMeanwhile();
  }
  return after;
}

/** Points the address of a claimed delivery to an older version, where it stays until somebody publishes. */
export async function bringBack(env: Bindings, delivery: Delivery, version: number): Promise<Delivery> {
  const { DB: db, SCREENSHOTS: storage } = env;
  if (!storage) throw err(503, "storage_unavailable", "R2 binding is not configured");
  const kept = await sql`SELECT number FROM delivery_versions WHERE delivery_id = ${delivery.id} AND number = ${version}`.on(db).first();
  const live = kept ? await versionOf(storage, delivery, version) : null;
  if (!live) throw err(404, "not_found", `There is no version ${version} any more`);
  await renew(db, delivery);
  await put(storage, liveObject(delivery.key), live);
  const row = await sql`UPDATE deliveries SET live = ${version}, error = NULL, published_at = ${nowIso()} WHERE id = ${delivery.id} AND claimed_until = ${delivery.claimed_until} RETURNING *`.on(db).first<Delivery>();
  if (!row) {
    await takeBack(db, delivery);
    throw changedMeanwhile();
  }
  return row;
}

/** For the batch that renames a tag: the deliveries that take their strings by it go on doing so. */
export async function renameTagInDeliveries(db: D1Database, project: string, from: string, to: string): Promise<D1PreparedStatement[]> {
  const { results } = await sql`SELECT id, tag FROM deliveries WHERE project_id = ${project} AND tag IS NOT NULL`.on(db).all<{ id: string; tag: string }>();
  return results.flatMap(({ id, tag }) => {
    const renamed = tag
      .split(",")
      .map((item) => {
        const [without, name] = /^\s*(-?)\s*(.*?)\s*$/.exec(item)!.slice(1);
        return foldAscii(name) === foldAscii(from) ? `${without}${to}` : item;
      })
      .join(",");
    return renamed === tag ? [] : [sql`UPDATE deliveries SET tag = ${renamed} WHERE id = ${id} AND EXISTS (SELECT 1 FROM key_tags WHERE project_id = ${project} AND tag = ${to})`.on(db)];
  });
}

// ---------- by itself ----------

/** Publishes a delivery that somebody marked, unless somebody else is at it. */
async function publishByItself(env: Bindings, id: string): Promise<Delivery | null> {
  const delivery = await claim(env.DB, id);
  if (!delivery) return null;
  const release = (built: number, until: string | null, message: string) =>
    sql`UPDATE deliveries SET claimed_until = ${until}, built = ${built}, error = ${message} WHERE id = ${id} AND claimed_until = ${delivery.claimed_until}`.on(env.DB).run();
  if (delivery.live !== delivery.version || !delivery.automatic || delivery.changes <= delivery.built) {
    await sql`UPDATE deliveries SET claimed_until = NULL WHERE id = ${id} AND claimed_until = ${delivery.claimed_until}`.on(env.DB).run();
    return null;
  }
  try {
    return await publish(env, delivery, ITSELF);
  } catch (e) {
    const error = e as Error & { status?: number };
    // What the delivery itself is the reason for stays until something changes. Anything else is tried again.
    if (error.status === 400) await release(delivery.changes, null, error.message);
    else if (error.status !== 409) {
      console.error(JSON.stringify({ level: "error", message: "a delivery was not published; the next job tries again", delivery: id, error: error.message }));
      await release(delivery.built, isoAt(Date.now() + RETRY_MS), "It could not be published. The next attempt follows within two minutes");
    }
    return null;
  }
}

/**
 * Publishes the deliveries that have changes and nobody at work on them: of one project, or of all of them for the
 * job of each minute, which finds what a request left behind.
 */
export async function publishDue(env: Bindings, project: string | null, onPublished?: (delivery: Delivery) => void): Promise<void> {
  if (!env.SCREENSHOTS) return;
  const now = Date.now();
  const due = await sql`SELECT d.id FROM deliveries d JOIN projects p ON p.id = d.project_id
    LEFT JOIN usage_daily u ON u.day = ${today()} AND u.metric = 'delivery:' || p.owner_id
    WHERE d.automatic = 1 AND d.live = d.version AND d.changes > d.built AND (d.claimed_until IS NULL OR d.claimed_until <= ${isoAt(now)})
      AND ${project === null ? sql`true` : sql`d.project_id = ${project}`}
      AND (COALESCE(u.used, 0) < ${ROWS_A_DAY} OR d.published_at IS NULL OR d.published_at <= ${isoAt(now - SLOW_MS)})
    ORDER BY d.published_at LIMIT ${DELIVERIES_A_RUN}`
    .on(env.DB)
    .all<{ id: string }>();
  for (const { id } of due.results) {
    const delivery = await publishByItself(env, id);
    if (delivery) onPublished?.(delivery);
  }
}
