// Publishing a delivery: its strings become files in storage, and its address shows them (serve.ts).
//
// Whoever writes a string marks the deliveries of the project (watch.ts), which counts up `changes`. Then one
// request or job claims the delivery, so that no two of them publish it at once, builds the files, and says
// which of the changes they have. Files stand under their hash, so what did not change is stored once.
//
// Cloudflare ends an invocation after 10,000 calls to storage and the database, and after 1,000 on its free plan,
// which is less than the files of a large delivery. So what went up is noted along the way, and the next attempt
// goes on from there.

import type { HistoryActor } from "../core.ts";
import { keysWhere, parseStates, type State } from "../filters.ts";
import { fileFormat, needsBaseTexts, showsBaseText, type FormatId, type LeftOut, type ProjectString } from "../formats/index.ts";
import { foldAscii, parseTagFilter } from "../key-tags.ts";
import { addToday, today } from "../limits.ts";
import { inList, sql, type Sql } from "../sql.ts";
import type { Bindings } from "../types.ts";
import { err, isoAt, nowIso, sha256hex } from "../util.ts";
import { fireWebhooks, type ExecutionCtxLike } from "../webhooks.ts";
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
  tried_at: string | null;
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
// Whoever is at work this long holds it anew before going on
const HOLD_AGAIN_MS = 30_000;
const RETRY_MS = 60_000;
const DELIVERIES_A_RUN = 20;
// How often one request or job looks again for changes that came while it published
const ROUNDS = 3;
// After this time a request or a job begins no other delivery: Cloudflare ends the work behind an answer after 30 seconds
const BEGIN_MS = 20_000;
// Uploads at the same time, and how many are noted at once
const UPLOADS = 6;
const NOTED_AT_ONCE = 50;
// Strings that a delivery names of those it leaves out
const MISSING_NAMED = 20;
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

/** The condition that the caller still has the delivery. */
export const isMine = ({ id, claimed_until }: Delivery): Sql => sql`EXISTS (SELECT 1 FROM deliveries WHERE id = ${id} AND claimed_until = ${claimed_until})`;

/**
 * Holds the claim for longer, with `more` in the same batch, which is told until when. Whoever took longer than the
 * claim stops here, as the one who took the delivery over has shown something newer.
 */
export async function hold(db: D1Database, delivery: Delivery, more: (until: string) => D1PreparedStatement[] = () => []): Promise<void> {
  const until = isoAt(Date.now() + CLAIM_MS);
  const [{ meta }] = await db.batch([sql`UPDATE deliveries SET claimed_until = ${until} WHERE id = ${delivery.id} AND claimed_until = ${delivery.claimed_until}`.on(db), ...more(until)]);
  if (!meta.changes) throw changedMeanwhile();
  delivery.claimed_until = until;
}

/** For a delivery that is gone by now, or has another address: what somebody still wrote for it goes from storage again. */
async function takeBack(db: D1Database, { id, key }: Pick<Delivery, "id" | "key">): Promise<void> {
  const attempt = async () => {
    const still = await sql`SELECT key FROM deliveries WHERE id = ${id}`.on(db).first<{ key: string }>();
    if (still?.key === key) return;
    await sql`INSERT INTO deleted_deliveries (key, id) VALUES (${key}, ${still ? null : id}) ON CONFLICT (key) DO UPDATE SET id = excluded.id, noted = excluded.noted`.on(db).run();
  };
  // nobody else knows of it, so it is worth a second try
  await attempt().catch(attempt);
}

/** Gives a claimed delivery back. */
async function release(db: D1Database, { id, claimed_until }: Delivery): Promise<void> {
  await sql`UPDATE deliveries SET claimed_until = NULL WHERE id = ${id} AND claimed_until = ${claimed_until}`.on(db).run();
}

/**
 * For whoever lost the claim to somebody else, and may have written over what that one did. The address is put right,
 * or goes again when the delivery is gone, and the next job puts files there that are missing.
 */
export async function lost(db: D1Database, storage: R2Bucket, delivery: Pick<Delivery, "id" | "key">): Promise<void> {
  const attempts = [
    () => takeBack(db, delivery),
    () => sql`UPDATE deliveries SET changes = changes + 1 WHERE id = ${delivery.id}`.on(db).run(),
    async () => {
      const now = await claim(db, delivery.id);
      if (now) await setRight(storage, now).finally(() => release(db, now));
    },
  ];
  // whoever calls has an error of their own to tell
  for (const attempt of attempts) await attempt().catch(() => {});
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
    await release(db, delivery);
  }
}

// ---------- building ----------

// A string that is not in the file of a language, as Android has no place for its name
export type Missing = LeftOut & { namespace: string };
type Built = { files: Map<string, string>; languages: string[]; strings: number; bytes: number; missing: { count: number; first: Missing[] } };
// What the database does not know yet: files that are in storage by now, those that may be, as storage answered with
// an error, and how many rows were read
type Done = { files: string[]; unsure: string[]; rows: number };

const jsonList = (list: string | null): string[] | null => (list === null ? null : (JSON.parse(list) as string[]));

/** The condition on `keys k` for the strings that a delivery has. */
export function stringsOf(delivery: Delivery): Sql {
  const namespaces = jsonList(delivery.namespaces);
  return sql`${namespaces ? sql`k.namespace IN ${inList(namespaces)}` : sql`true`} AND ${keysWhere(delivery.project_id, { tag: parseTagFilter(delivery.tag) })}`;
}

/**
 * Holds the claim, and writes down what is done, so that the next attempt goes on there and what was read counts
 * however this one ends.
 */
async function note(db: D1Database, delivery: Claimed, done: Done): Promise<void> {
  const { files, unsure, rows } = done;
  Object.assign(done, { files: [], unsure: [], rows: 0 });
  // -1 has a file go with the next cleaning. So do those of somebody who lost the claim, as the cleaning may have taken
  // them away since, and the next version must not count on one that is not there.
  const noted = (hashes: string[], last: Sql): D1PreparedStatement[] =>
    hashes.length
      ? [
          sql`INSERT INTO delivery_files (delivery_id, hash, last) SELECT d.id, j.value, ${last} FROM deliveries d, json_each(${JSON.stringify(hashes)}) j
            WHERE d.id = ${delivery.id} ON CONFLICT (delivery_id, hash) DO UPDATE SET last = 0 WHERE last < 0 AND excluded.last = 0`.on(db),
        ]
      : [];
  try {
    await hold(db, delivery, (until) => [
      ...noted(files, sql`CASE WHEN d.claimed_until = ${until} THEN 0 ELSE -1 END`),
      ...noted(unsure, sql`-1`),
      ...(rows ? [addToday(db, [{ metric: `delivery:${delivery.owner_id}`, limit: Number.MAX_SAFE_INTEGER }], rows)] : []),
    ]);
  } catch (e) {
    // a batch that failed wrote nothing, while one that found the claim gone wrote it all
    if ((e as { status?: number }).status !== 409) Object.assign(done, { files: [...files, ...done.files], unsure: [...unsure, ...done.unsure], rows: rows + done.rows });
    throw e;
  }
}

// Objects made on this one have nothing but their own fields, whatever a language is called, and cost less
// memory than those made on null.
const BARE: object = Object.freeze(Object.create(null));

/** The files that the delivery has now. Those that storage does not have are put there. */
async function build(db: D1Database, storage: R2Bucket, delivery: Claimed, done: Done): Promise<Built> {
  const format = fileFormat(delivery.format);
  const chosen = jsonList(delivery.languages);
  const namespaces = jsonList(delivery.namespaces);
  const where = stringsOf(delivery);
  const states = parseStates(delivery.state);
  const [, all, stored, spaces] = (await db.batch(
    [
      // before the work, as one that takes its Worker down has to go to the end of the line too
      sql`UPDATE deliveries SET tried_at = ${nowIso()} WHERE id = ${delivery.id}`,
      sql`SELECT id, tag, is_base FROM languages WHERE project_id = ${delivery.project_id} ORDER BY is_base DESC, tag`,
      sql`SELECT hash FROM delivery_files WHERE delivery_id = ${delivery.id} AND (last IS NULL OR last >= 0)`,
      ...(namespaces ? [] : [sql`SELECT DISTINCT k.namespace FROM keys k WHERE ${where} ORDER BY k.namespace`]),
    ].map((statement) => statement.on(db)),
  )) as [D1Result, D1Result<{ id: string; tag: string; is_base: number }>, D1Result<{ hash: string }>, D1Result<{ namespace: string }>?];
  for (const { meta } of [all, stored, ...(spaces ? [spaces] : [])]) done.rows += meta?.rows_read ?? 0;
  const base = all.results.find((it) => it.is_base);
  const languages = all.results.filter(({ id }) => !chosen || chosen.includes(id));
  const known = new Set(stored.results.map(({ hash }) => hash));

  // Every language has the file of every namespace, also an empty one, so that an app never asks for one that is not there
  const names = namespaces ? [...namespaces].sort() : spaces!.results.map(({ namespace }) => namespace);
  if (!names.length) names.push("default");
  if (languages.length * names.length > MAX_FILES) {
    throw err(400, "too_large", `This delivery would have ${languages.length * names.length} files, and ${MAX_FILES} is the most`);
  }

  const files = new Map<string, string>();
  const missing: Built["missing"] = { count: 0, first: [] };
  const leave = (it: Missing) => {
    if (missing.count++ < MISSING_NAMED) missing.first.push(it);
  };
  let [strings, bytes] = [0, 0];

  // One that fails tells whoever starts the next. A rejection of its own would find nobody to hear it.
  const uploads = new Set<Promise<void>>();
  const failures: unknown[] = [];
  const upload = async (hash: string, text: string) => {
    if (uploads.size >= UPLOADS) await Promise.race(uploads);
    if (failures.length) throw failures[0];
    if (done.files.length >= NOTED_AT_ONCE) await note(db, delivery, done);
    known.add(hash);
    const it: Promise<void> = storage
      .put(fileObject(delivery.id, hash), text, { httpMetadata: { contentType: format.contentType } })
      .then(
        () => void done.files.push(hash),
        (why) => {
          failures.push(why);
          done.unsure.push(hash);
        },
      )
      .finally(() => uploads.delete(it));
    uploads.add(it);
  };

  // The texts of a language by namespace. Its base text stands beside each where the file needs that, in whatever state.
  type Text = { namespace: string; key: string; text: string; source?: string | null; source_state?: State };
  const textsOf = async (language: string): Promise<Map<string, Text[]>> => {
    const beside = base && language !== base.id && needsBaseTexts(format) ? base.id : null;
    const found = await sql`SELECT k.namespace, k.key, t.text${beside === null ? sql`` : sql`, b.text AS source, b.state AS source_state`}
      FROM translations t JOIN keys k ON k.id = t.key_id
      ${beside === null ? sql`` : sql`LEFT JOIN translations b ON b.key_id = k.id AND b.language_id = ${beside} AND b.text <> ''`}
      WHERE t.language_id = ${language} AND t.text <> '' AND t.state IN ${inList(states)} AND ${where} ORDER BY k.key`
      .on(db)
      .all<Text>();
    done.rows += found.meta?.rows_read ?? 0;
    const bySpace = new Map<string, Text[]>(names.map((name) => [name, []]));
    for (const it of found.results) bySpace.get(it.namespace)?.push(it);
    return bySpace;
  };

  // On its own, so that all of a language is out of memory before the next one is read. A Worker has 128 MB.
  const writeLanguage = async ({ id, tag }: { id: string; tag: string }) => {
    if (Date.parse(delivery.claimed_until!) - Date.now() < CLAIM_MS - HOLD_AGAIN_MS) await note(db, delivery, done);
    const bySpace = await textsOf(id);
    for (const [namespace, texts] of bySpace) {
      bySpace.delete(namespace);
      const list: ProjectString[] = [];
      for (const { key, text, source, source_state } of texts) {
        if (source && !states.includes(source_state!) && showsBaseText(format, source, text, base!.tag, tag)) {
          leave({ namespace, key, language: tag, reason: `needs its text in ${base!.tag} beside it, and that one is ${source_state === "reviewed" ? "" : "not "}approved` });
          continue;
        }
        const its: Record<string, string> = Object.create(BARE);
        if (source) its[base!.tag] = source;
        its[tag] = text;
        list.push({ key, namespace, texts: its });
      }
      const { data, total, leftOut } = await format.write(null, list, [tag], base?.tag ?? tag);
      const text = data as string;
      const hash = await sha256hex(text);
      files.set(`${namespace === "default" ? "" : `${namespace}/`}${tag}.${format.extension}`, hash);
      strings += total;
      for (const it of leftOut) leave({ ...it, namespace });
      bytes += new TextEncoder().encode(text).length;
      if (bytes > MAX_BYTES) throw err(400, "too_large", `This delivery is larger than ${MAX_BYTES / 1e6} MB. Take fewer languages or namespaces, or make two of it`);
      if (!known.has(hash)) await upload(hash, text);
    }
  };
  try {
    for (const language of languages) await writeLanguage(language);
  } finally {
    // Nothing arrives in storage any more once this is over, so what has to go from there can.
    await Promise.all(uploads);
  }
  if (failures.length) throw failures[0];
  return { files, languages: languages.map(({ tag }) => tag), strings, bytes, missing };
}

// ---------- publishing ----------

const put = (storage: R2Bucket, name: string, value: unknown) =>
  storage.put(name, JSON.stringify(value), { httpMetadata: { contentType: "application/json; charset=utf-8" } });

const noVersion = (version: number) => err(404, "not_found", `There is no version ${version} any more`);
const noStorage = () => err(503, "storage_unavailable", "R2 binding is not configured");

export async function versionOf(storage: R2Bucket, delivery: Pick<Delivery, "id">, version: number): Promise<Live | null> {
  const found = version > 0 ? await storage.get(versionObject(delivery.id, version)) : null;
  return found ? found.json<Live>() : null;
}

/**
 * Builds a claimed delivery and shows it at its address. Answers the row as it is then. When every file is the
 * one of the newest version there is no new version, and the address goes to that one. Without `mayBeEmpty`, a
 * delivery that would lose all of its strings keeps the version it has.
 */
export async function publish(env: Bindings, delivery: Claimed, by: HistoryActor, { mayBeEmpty = by !== ITSELF } = {}): Promise<Delivery> {
  const { DB: db, SCREENSHOTS: storage } = env;
  if (!storage) throw noStorage();
  const done: Done = { files: [], unsure: [], rows: 0 };
  try {
    return await show(db, storage, delivery, by, done, mayBeEmpty);
  } catch (e) {
    // What went wrong is worth more than whether this works. A database that is down has the next attempt start over.
    if (done.files.length || done.unsure.length || done.rows) await note(db, delivery, done).catch(() => {});
    const { status } = e as { status?: number };
    if (status === 409) await lost(db, storage, delivery);
    else await takeBack(db, delivery).catch(() => {});
    // No publishing puts the address right as long as this one is refused
    if (status === 400) await setRight(storage, delivery).then(() => hold(db, delivery)).catch(() => lost(db, storage, delivery));
    throw e;
  }
}

async function show(db: D1Database, storage: R2Bucket, delivery: Claimed, by: HistoryActor, done: Done, mayBeEmpty: boolean): Promise<Delivery> {
  const [built, before] = [await build(db, storage, delivery, done), await versionOf(storage, delivery, delivery.version)];
  const changed = [...built.files].filter(([name, hash]) => before?.files[name] !== hash).map(([name]) => name);
  const gone = Object.keys(before?.files ?? {}).filter((name) => !built.files.has(name));
  const contentType = fileFormat(delivery.format).contentType;
  const isSame = before !== null && !changed.length && !gone.length && before.content_type === contentType && before.languages.join() === built.languages.join();

  // A tag that is gone or mistyped, or strings that somebody moved to another namespace: the app would show nothing but keys.
  if (!mayBeEmpty && !built.strings && before?.strings) {
    throw err(400, "would_be_empty", "It would have no strings any more, so the last version stays. Publish it yourself if that is meant");
  }

  const version = isSame ? delivery.version : delivery.version + 1;
  const now = nowIso();
  const live: Live = isSame
    ? before
    : { delivery: delivery.id, version, published_at: now, languages: built.languages, strings: built.strings, content_type: contentType, files: Object.fromEntries([...built.files].sort(([a], [b]) => (a < b ? -1 : 1))) };
  await note(db, delivery, done);
  if (!isSame) await put(storage, versionObject(delivery.id, version), live);
  // Also when it is the same version, since the attempt before may have failed after it wrote another one there.
  await put(storage, liveObject(delivery.key), live);

  const kept = new Set(built.files.values());
  const left = [...new Set(Object.values(before?.files ?? {}))].filter((hash) => !kept.has(hash));
  const others = [...changed, ...gone].sort();
  const mine = isMine(delivery);
  const results = await db.batch<Delivery>(
    [
      ...(isSame
        ? []
        : [
            sql`INSERT INTO delivery_versions (delivery_id, number, created_at, files, strings, bytes, changed, changed_files, actor_type, actor_id, actor_name)
              SELECT ${delivery.id}, ${version}, ${now}, ${built.files.size}, ${built.strings}, ${built.bytes}, ${JSON.stringify(others.slice(0, 20))}, ${others.length},
                ${by.actorType}, ${by.actorId}, ${by.actorName}
              WHERE ${mine} ON CONFLICT (delivery_id, number) DO NOTHING`,
            sql`UPDATE delivery_files SET last = ${delivery.version} WHERE delivery_id = ${delivery.id} AND hash IN ${inList(left)} AND ${mine}`,
          ]),
      // also for the same version, one of whose files may have gone up anew as it was not there any more
      sql`UPDATE delivery_files SET last = NULL WHERE delivery_id = ${delivery.id} AND last IS NOT NULL AND hash IN ${inList([...kept])} AND ${mine}`,
      // last, since it gives the claim back that the others ask for
      sql`UPDATE deliveries SET version = ${version}, live = ${version}, built = ${delivery.changes}, error = NULL, claimed_until = NULL,
          missing = ${JSON.stringify(built.missing.first)}, missing_strings = ${built.missing.count},
          published_at = ${isSame && delivery.live === version ? delivery.published_at : now}
        WHERE id = ${delivery.id} AND claimed_until = ${delivery.claimed_until} RETURNING *`,
    ].map((statement) => statement.on(db)),
  );
  const after = results[results.length - 1].results[0];
  if (!after) throw changedMeanwhile();
  return after;
}

/**
 * Has the address of a claimed delivery show the version that the database says it does. It can have another one
 * when a publishing failed right after it wrote the address.
 */
export async function setRight(storage: R2Bucket, delivery: Claimed): Promise<void> {
  const shown = await storage.get(liveObject(delivery.key));
  if (((await shown?.json<Live>())?.version ?? 0) === delivery.live) return;
  const live = await versionOf(storage, delivery, delivery.live);
  await (live ? put(storage, liveObject(delivery.key), live) : storage.delete(liveObject(delivery.key)));
}

/** Points the address of a claimed delivery to an older version, where it stays until somebody publishes. */
export async function bringBack(env: Bindings, delivery: Delivery, version: number): Promise<Delivery> {
  const { DB: db, SCREENSHOTS: storage } = env;
  if (!storage) throw noStorage();
  const kept = await sql`SELECT number FROM delivery_versions WHERE delivery_id = ${delivery.id} AND number = ${version}`.on(db).first();
  const live = kept ? await versionOf(storage, delivery, version) : null;
  if (!live) throw noVersion(version);
  try {
    await hold(db, delivery);
    await put(storage, liveObject(delivery.key), live);
    const row = await sql`UPDATE deliveries SET live = ${version}, error = NULL, published_at = ${nowIso()} WHERE id = ${delivery.id} AND claimed_until = ${delivery.claimed_until} RETURNING *`.on(db).first<Delivery>();
    if (!row) throw changedMeanwhile();
    return row;
  } catch (e) {
    // the row says what holds, also when only the answer went missing
    await release(db, delivery).catch(() => {});
    await lost(db, storage, delivery);
    throw e;
  }
}

/**
 * Changes the columns of a claimed delivery as `set` says. With a `key` it goes by another address, which shows what
 * the old one does before the row names it: when storage fails in between, the app still has the old one.
 */
export async function change(env: Bindings, delivery: Delivery, set: Sql, key: string | null): Promise<void> {
  const { DB: db, SCREENSHOTS: storage } = env;
  if (!storage) throw noStorage();
  const live = key === null ? null : await versionOf(storage, delivery, delivery.live);
  if (key !== null && !live && delivery.live) throw noVersion(delivery.live);
  try {
    if (key !== null && live) await put(storage, liveObject(key), live);
    const results = await db.batch(
      [
        ...(key === null ? [] : [sql`INSERT INTO deleted_deliveries (key, id) SELECT ${delivery.key}, NULL WHERE ${isMine(delivery)}`]),
        sql`UPDATE deliveries SET ${set}${key === null ? sql`` : sql`, key = ${key}, published_at = ${live && nowIso()}`} WHERE id = ${delivery.id} AND claimed_until = ${delivery.claimed_until}`,
      ].map((statement) => statement.on(db)),
    );
    if (!results[results.length - 1].meta.changes) throw changedMeanwhile();
  } catch (e) {
    if (key !== null) await takeBack(db, { id: delivery.id, key }).catch(() => {});
    throw e;
  }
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

/** Gives a claimed delivery back that cannot be published for a reason of its own. That stands there until something changes. */
export async function refused(db: D1Database, { id, claimed_until, changes }: Delivery, reason: string): Promise<void> {
  await sql`UPDATE deliveries SET claimed_until = NULL, built = ${changes}, error = ${reason} WHERE id = ${id} AND claimed_until = ${claimed_until}`.on(db).run();
}

/** Publishes a delivery that somebody marked, unless somebody else is at it. Null when its address shows nothing new. */
async function publishByItself(env: Bindings, id: string): Promise<Delivery | null> {
  const delivery = await claim(env.DB, id);
  if (!delivery) return null;
  const { version, live } = delivery;
  if (live !== version || !delivery.automatic || delivery.changes <= delivery.built) {
    await release(env.DB, delivery);
    return null;
  }
  try {
    const after = await publish(env, delivery, ITSELF);
    return after.version === version && after.live === live ? null : after;
  } catch (e) {
    const error = e as Error & { status?: number };
    // Anything but what the delivery itself is the reason for is tried again
    if (error.status === 400) await refused(env.DB, delivery, error.message);
    else if (error.status !== 409) {
      console.error(JSON.stringify({ level: "error", message: "a delivery was not published; the next job tries again", delivery: id, error: error.message }));
      const says = "It could not be published. The next attempt follows within two minutes";
      await sql`UPDATE deliveries SET claimed_until = ${isoAt(Date.now() + RETRY_MS)}, error = ${says} WHERE id = ${id} AND claimed_until = ${delivery.claimed_until}`.on(env.DB).run();
    }
    return null;
  }
}

// Whether the deliveries of the owner of a project `p` have read too much today
const readTooMuch = (): Sql => sql`COALESCE((SELECT used FROM usage_daily WHERE day = ${today()} AND metric = 'delivery:' || p.owner_id), 0) >= ${ROWS_A_DAY}`;

/** For a list of deliveries `d`: whether they go out every 15 minutes only. */
export const isSlow = (): Sql => sql`(SELECT ${readTooMuch()} FROM projects p WHERE p.id = d.project_id)`;

/** When the changes of a slow delivery go out, or null when they do not wait for that. */
export function waitsUntil({ automatic, live, version, changes, built, tried_at }: Delivery, now = Date.now()): string | null {
  if (!automatic || live !== version || changes <= built || !tried_at) return null;
  const next = Date.parse(tried_at) + SLOW_MS;
  return next > now ? isoAt(next) : null;
}

/**
 * Publishes the deliveries that have changes and nobody at work on them: of one project, or of all of them for the
 * job of each minute, which finds what a request left behind. Whoever writes meanwhile finds a delivery taken and
 * leaves it, so it looks again when it is through. `since` is when the request or the job began with this, and
 * webhooks hear of each new version where there is a context to send them in.
 */
export async function publishDue(env: Bindings, project: string | null, { ctx, since = Date.now() }: { ctx?: ExecutionCtxLike; since?: number } = {}): Promise<void> {
  if (!env.SCREENSHOTS) return;
  let begun = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const now = Date.now();
    // the one that waits the longest first, so that every one has its turn
    const due = await sql`SELECT d.id, p.slug FROM deliveries d JOIN projects p ON p.id = d.project_id
      WHERE d.automatic = 1 AND d.live = d.version AND d.changes > d.built AND (d.claimed_until IS NULL OR d.claimed_until <= ${isoAt(now)})
        AND ${project === null ? sql`true` : sql`d.project_id = ${project}`}
        AND (NOT ${readTooMuch()} OR d.tried_at IS NULL OR d.tried_at <= ${isoAt(now - SLOW_MS)})
      ORDER BY d.tried_at LIMIT ${DELIVERIES_A_RUN}`
      .on(env.DB)
      .all<{ id: string; slug: string }>();
    if (!due.results.length) return;
    for (const { id, slug } of due.results) {
      if (begun++ && Date.now() - since >= BEGIN_MS) return;
      const delivery = await publishByItself(env, id);
      if (delivery && ctx) fireWebhooks(ctx, env, { id: delivery.project_id, slug }, "delivery.published", { id, name: delivery.name, version: delivery.version });
    }
  }
}
