// Deleting strings, and projects with everything in them: one project from its settings
// (worker/routes/projects.ts), or all the projects of an account that goes (worker/account.ts).
//
// A deleted string goes to the trash for 30 days (trashKeys), whoever deletes it and however: with its
// translations, their history, its tags and its pictures it moves to tables of their own (trashed_*), so
// nothing that reads strings can meet it and its name is free. It comes back from there in full
// (restoreKeys), or is deleted for good: by hand, or by the hourly job (purgeTrash). A project takes its
// trash with it at once. Its comments alone do not move: they are out of sight without the string, and go
// when it is deleted for good (worker/comments.ts).
//
// The images of screenshots are in R2, which no D1 transaction covers. So the batch that deletes the
// rows notes where the images are (deleted_images), and they go once it is through: a deletion that
// fails leaves every image where it was, and one that storage refuses is not forgotten. Those of a string
// in the trash stay where they are, named by the ids that the string and its pictures keep. So does what is
// kept of its checks (NOTES), which goes when the string is deleted for good.

import { forgetComments } from "./comments.ts";
import { nameTaken, type HistoryActor } from "./core.ts";
import { deleteNotedDeliveries, forgetDeliveries } from "./delivery/clean.ts";
import { noteTranslated } from "./guide-emails.ts";
import { addTags } from "./key-tags.ts";
import { forgetProjectNotifications } from "./notifications.ts";
import { allowedWords, countTexts, moveWords, releaseWords, wordsLimitAborted, wordsRefusal, type WordsAccount } from "./plans.ts";
import { inList, sql, type Sql } from "./sql.ts";
import type { Bindings } from "./types.ts";
import { MAX_KEY_LENGTH, err, isoAt, nowIso } from "./util.ts";

export type ProjectScope = { projectId: string } | { ownerId: string };

// Notes where the images of these screenshots are stored, as worker/routes/screenshots.ts names them.
const noteImages = (table: "screenshots" | "trashed_screenshots", where: Sql): Sql =>
  sql`INSERT INTO deleted_images (object_key) SELECT project_id || '/' || key_id || '/' || id FROM ${table === "screenshots" ? sql`screenshots` : sql`trashed_screenshots`}
    WHERE ${where} ON CONFLICT (object_key) DO NOTHING`;

// What is kept of the checks of a string by its id, whether it is in the trash or not (migrations/0020).
const NOTES = [sql`ignored_findings`, sql`readings`];
const deleteNotes = (where: Sql): Sql[] => NOTES.map((table) => sql`DELETE FROM ${table} WHERE ${where}`);

// ---------- the trash ----------

export const TRASH_DAYS = 30;

/** When a string must have been deleted to be in the trash still: one from before is as good as gone. */
export const trashSince = (now = Date.now()): string => isoAt(now - TRASH_DAYS * 86_400_000);
export const deletesAt = (deletedAt: string): string => isoAt(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000);

export type KeyName = { id: string; namespace: string; key: string };

/** For the batch that takes a name from a string: remembers it, as `names` selects it with its project and the time. */
export const noteFormerNames = (names: Sql): Sql =>
  sql`INSERT INTO former_names (project_id, namespace, key, left_at) SELECT * FROM (${names}) WHERE true
    ON CONFLICT (project_id, namespace, key) DO UPDATE SET left_at = excluded.left_at`;

/**
 * The names that strings of a project had in the last 30 days and none has now, with those in the trash.
 * With `inOneFile` the strings of all namespaces share their names, as they do in a file that names no namespace.
 */
export async function namesOutOfUse(db: D1Database, projectId: string, namespace: string | null, inOneFile = false): Promise<{ key: string; namespace: string }[]> {
  const where = sql`project_id = ${projectId} AND ${namespace ? sql`namespace = ${namespace}` : sql`true`}`;
  const isFree =
    inOneFile && !namespace
      ? sql`n.key NOT IN (SELECT key FROM keys WHERE project_id = ${projectId})`
      : sql`NOT EXISTS (SELECT 1 FROM keys k WHERE k.project_id = ${projectId} AND k.namespace = n.namespace AND k.key = n.key)`;
  const { results } = await sql`SELECT n.key, n.namespace FROM
      (SELECT key, namespace FROM trashed_keys WHERE ${where} UNION SELECT key, namespace FROM former_names WHERE ${where}) n
    WHERE ${isFree}`
    .on(db)
    .all<{ key: string; namespace: string }>();
  return results;
}

/** Hourly (the scheduled handler in index.ts): forgets the names that strings left more than 30 days ago. */
export async function forgetFormerNames(db: D1Database, now = Date.now()): Promise<void> {
  await sql`DELETE FROM former_names WHERE left_at <= ${trashSince(now)}`.on(db).run();
}

/**
 * Moves strings to the trash, by their IDs, in one transaction, and returns those that were still there.
 * Their words come off the owner's total (`account` is their words account, null when billing is off).
 * It is part of an operation, whose statement `record` runs last.
 */
export async function trashKeys(
  db: D1Database,
  account: WordsAccount | null,
  keyIds: string[],
  operation: { id: string; by: HistoryActor; record: D1PreparedStatement },
): Promise<KeyName[]> {
  const keys = inList(keyIds);
  const { id, by, record } = operation;
  const [trashed] = await db.batch<KeyName>([
    sql`INSERT INTO trashed_keys (id, project_id, namespace, key, description, max_length, tags, created_at, deleted_at, operation_id, actor_type, actor_id, actor_name)
      SELECT k.id, k.project_id, k.namespace, k.key, k.description, k.max_length,
        (SELECT json_group_array(tag) FROM (SELECT tag FROM key_tags WHERE key_id = k.id ORDER BY tag)),
        k.created_at, ${nowIso()}, ${id}, ${by.actorType}, ${by.actorId}, ${by.actorName}
      FROM keys k WHERE k.id IN ${keys} RETURNING id, namespace, key`.on(db),
    ...releaseWords(db, account, { keyIds }),
    ...[
      sql`INSERT INTO trashed_translations (key_id, language_id, id, text, state, mt, updated_at, words)
        SELECT key_id, language_id, id, text, state, mt, updated_at, words FROM translations WHERE key_id IN ${keys}`,
      sql`INSERT INTO trashed_history (key_id, id, position, translation_id, old_text, new_text, actor_type, actor_id, actor_name, created_at,
          operation_id, old_state, old_mt, old_words, context)
        SELECT t.key_id, h.id, h.rowid, h.translation_id, h.old_text, h.new_text, h.actor_type, h.actor_id, h.actor_name, h.created_at,
          h.operation_id, h.old_state, h.old_mt, h.old_words, h.context
        FROM translations t JOIN translation_history h ON h.translation_id = t.id WHERE t.key_id IN ${keys}`,
      sql`INSERT INTO trashed_screenshots (key_id, id, project_id, filename, content_type, size, created_at, seen, seen_at, seen_tries)
        SELECT key_id, id, project_id, filename, content_type, size, created_at, seen, seen_at, seen_tries FROM screenshots WHERE key_id IN ${keys}`,
      sql`DELETE FROM translation_history WHERE translation_id IN (SELECT id FROM translations WHERE key_id IN ${keys})`,
      sql`DELETE FROM translations WHERE key_id IN ${keys}`,
      sql`DELETE FROM screenshots WHERE key_id IN ${keys}`,
      sql`DELETE FROM key_tags WHERE key_id IN ${keys}`,
      sql`DELETE FROM keys WHERE id IN ${keys}`,
    ].map((statement) => statement.on(db)),
    record,
  ]);
  return trashed.results ?? [];
}

export type RestoredKey = KeyName & { renamed_from?: string };

// "_2" and so on; what is left of the longest names has room for it
const SUFFIX_ROOM = 5;
const LAST_SUFFIX = 9_999;

// The names under which strings come back: their own, or where one is taken the first of _2, _3 and so on
// that is free. Two strings of the trash can want the same one too.
async function freeNames(db: D1Database, projectId: string, keys: KeyName[]): Promise<RestoredKey[]> {
  const id = (namespace: string, key: string) => JSON.stringify([namespace, key]);
  // CROSS JOIN looks each name up; without it SQLite may compare every string of the project with every name
  const { results: taken } = await sql`SELECT k.namespace, k.key FROM json_each(${JSON.stringify(keys.map((k) => [k.namespace, k.key]))}) j
    CROSS JOIN keys k ON k.project_id = ${projectId} AND k.namespace = json_extract(j.value, '$[0]') AND k.key = json_extract(j.value, '$[1]')`
    .on(db)
    .all<{ namespace: string; key: string }>();
  const used = new Set(taken.map((k) => id(k.namespace, k.key)));
  const waiting: KeyName[] = [];
  const named = new Map<string, RestoredKey>();
  for (const k of keys) {
    if (used.has(id(k.namespace, k.key))) waiting.push(k);
    else {
      used.add(id(k.namespace, k.key));
      named.set(k.id, k);
    }
  }
  if (waiting.length) {
    const stem = (key: string) => key.slice(0, MAX_KEY_LENGTH - SUFFIX_ROOM);
    // the other strings here that may take a number before this one gets it
    const rivals = (k: KeyName) => keys.filter((o) => o !== k && o.namespace === k.namespace && o.key.startsWith(stem(k.key))).length;
    const { results } = await sql`WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ${LAST_SUFFIX})
      SELECT (SELECT json_group_array(i) FROM (SELECT n.i FROM n WHERE NOT EXISTS (
          SELECT 1 FROM keys k WHERE k.project_id = ${projectId} AND k.namespace = json_extract(j.value, '$[0]')
            AND k.key = json_extract(j.value, '$[1]') || '_' || n.i)
        LIMIT ${1 + Math.max(...waiting.map(rivals))})) AS free
      FROM json_each(${JSON.stringify(waiting.map((k) => [k.namespace, stem(k.key)]))}) j ORDER BY j.key`
      .on(db)
      .all<{ free: string }>();
    for (const [i, k] of waiting.entries()) {
      const names = (JSON.parse(results[i].free) as number[]).map((n) => `${stem(k.key)}_${n}`);
      const key = names.find((name) => !used.has(id(k.namespace, name)));
      if (key === undefined) throw err(409, "conflict", `Too many strings are named like '${k.key}' in '${k.namespace}'. Restore it by itself, under another name.`);
      used.add(id(k.namespace, key));
      named.set(k.id, { ...k, key, renamed_from: k.key });
    }
  }
  return keys.map((k) => named.get(k.id)!);
}

/**
 * Brings strings of a project back from the trash, by their IDs, in one transaction: with the ids and
 * dates they had, their texts in the languages that are still there, the history, the tags and the
 * pictures. One whose name is taken by then comes back under another (freeNames), or with `name`, the one
 * the caller chose for it, is refused with 409. Returns those that came back; the others are not in the
 * trash, or no longer.
 *
 * The words count again. Over the limit of the owner's plan nothing comes back (402 plan_limit), unless
 * this takes a deletion back: then `alongside` holds the statements of the operation, which run first.
 */
export async function restoreKeys(
  db: D1Database,
  projectId: string,
  account: WordsAccount | null,
  ids: string[],
  { name, alongside }: { name?: { namespace?: string; key?: string }; alongside?: D1PreparedStatement[] } = {},
): Promise<RestoredKey[]> {
  for (let attempt = 1; ; attempt++) {
    const { results } = await sql`SELECT t.id, t.namespace, t.key FROM json_each(${JSON.stringify(ids)}) j CROSS JOIN trashed_keys t ON t.id = j.value
      WHERE t.project_id = ${projectId} AND t.deleted_at > ${trashSince()} ORDER BY j.key`.on(db).all<KeyName>();
    if (!results.length && !alongside) return [];
    const wanted = results.map((k): KeyName => ({ id: k.id, namespace: name?.namespace ?? k.namespace, key: name?.key ?? k.key }));
    const names = await freeNames(db, projectId, wanted);
    if (name && names[0]?.renamed_from !== undefined) {
      throw err(409, "conflict", `Key '${wanted[0].key}' already exists in namespace '${wanted[0].namespace}'`);
    }
    const restored = names.map((k, i): RestoredKey => ({
      id: k.id,
      namespace: k.namespace,
      key: k.key,
      ...(k.key === results[i].key ? {} : { renamed_from: results[i].key }),
    }));
    try {
      const back = await bringBack(db, account, restored, alongside);
      await countTexts(db, account, [...back]);
      return restored.filter((k) => back.has(k.id));
    } catch (e) {
      // another request took one of the names since the read
      if (!nameTaken(e)) throw e;
      if (attempt === 3) throw err(409, "conflict", "Other requests kept taking the same names meanwhile; nothing was restored. Send the request again.");
    }
  }
}

// Returns the IDs of the strings that were still in the trash when the transaction ran.
async function bringBack(db: D1Database, account: WordsAccount | null, names: RestoredKey[], alongside?: D1PreparedStatement[]): Promise<Set<string>> {
  const keys = inList(names.map((k) => k.id));
  const texts = sql`FROM trashed_translations t JOIN languages l ON l.id = t.language_id WHERE t.key_id IN ${keys}`;
  const words = sql`SELECT COALESCE(SUM(t.words), 0) AS delta, COALESCE(SUM(t.words), 0) AS growth ${texts}`;
  const first = [
    ...(alongside ?? []),
    ...(account ? [moveWords(db, account.ownerId, words, alongside ? null : await allowedWords(db, account))] : []),
  ];
  const statements = [
    sql`INSERT INTO keys (id, project_id, namespace, key, description, max_length, created_at)
      SELECT t.id, t.project_id, json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), t.description, t.max_length, t.created_at
      FROM json_each(${JSON.stringify(names.map((k) => [k.id, k.namespace, k.key]))}) j CROSS JOIN trashed_keys t ON t.id = json_extract(j.value, '$[0]')
      RETURNING id`,
    sql`INSERT INTO translations (id, key_id, language_id, text, state, mt, updated_at, words)
      SELECT t.id, t.key_id, t.language_id, t.text, t.state, t.mt, t.updated_at, t.words ${texts}`,
    sql`INSERT INTO translation_history (id, translation_id, old_text, new_text, actor_type, actor_id, actor_name, created_at,
        operation_id, old_state, old_mt, old_words, context)
      SELECT h.id, h.translation_id, h.old_text, h.new_text, h.actor_type, h.actor_id, h.actor_name, h.created_at,
        h.operation_id, h.old_state, h.old_mt, h.old_words, h.context
      FROM trashed_history h WHERE h.key_id IN ${keys} AND h.translation_id IN (SELECT t.id ${texts}) ORDER BY h.position`,
    sql`INSERT INTO screenshots (id, project_id, key_id, filename, content_type, size, created_at, seen, seen_at, seen_tries)
      SELECT id, project_id, key_id, filename, content_type, size, created_at, seen, seen_at, seen_tries FROM trashed_screenshots WHERE key_id IN ${keys}`,
    addTags(sql`SELECT t.id AS key_id, g.value AS tag FROM trashed_keys t JOIN json_each(t.tags) g WHERE t.id IN ${keys}`),
    // one that comes back under another name leaves the one it had
    noteFormerNames(sql`SELECT t.project_id, t.namespace, t.key, ${nowIso()} FROM keys k JOIN trashed_keys t ON t.id = k.id
      WHERE k.id IN ${keys} AND (k.namespace <> t.namespace OR k.key <> t.key)`),
    ...forget(keys),
  ];
  try {
    const results = await db.batch<{ id: string }>([...first, ...statements.map((statement) => statement.on(db))]);
    return new Set((results[first.length].results ?? []).map((row) => row.id));
  } catch (e) {
    throw account && wordsLimitAborted(e) ? await wordsRefusal(db, account, words) : e;
  }
}

// The rows of strings in the trash, `keys` being their IDs as SQL.
const forget = (keys: Sql): Sql[] => [
  sql`DELETE FROM trashed_history WHERE key_id IN ${keys}`,
  sql`DELETE FROM trashed_translations WHERE key_id IN ${keys}`,
  sql`DELETE FROM trashed_screenshots WHERE key_id IN ${keys}`,
  sql`DELETE FROM trashed_keys WHERE id IN ${keys}`,
];

// Strings deleted for good in one transaction. With ten languages and some history they are 15,000 rows.
const PURGE_KEYS = 500;
// Transactions a request, or a run of the hourly job, makes at most for it: both have a limited number of
// D1 calls (see D1_LIST_CHUNK in worker/util.ts). What is left goes the next time.
const PURGES = 4;

// Deletes the oldest strings of the trash that `where` picks for good, and returns how many went. Call
// deleteNotedImages afterwards.
async function purge(db: D1Database, where: Sql): Promise<number> {
  const keys = sql`(SELECT id FROM trashed_keys WHERE ${where} ORDER BY deleted_at, id LIMIT ${PURGE_KEYS})`;
  const statements = [
    noteFormerNames(sql`SELECT project_id, namespace, key, deleted_at FROM trashed_keys WHERE id IN ${keys} AND deleted_at > ${trashSince()}`),
    noteImages("trashed_screenshots", sql`key_id IN ${keys}`),
    ...deleteNotes(sql`key_id IN ${keys}`),
    ...forgetComments(sql`key_id IN ${keys}`),
    ...forget(keys),
  ];
  let deleted = 0;
  for (let i = 0; i < PURGES; i++) {
    const results = await db.batch(statements.map((statement) => statement.on(db)));
    const went = results[results.length - 1].meta.changes;
    deleted += went;
    if (went < PURGE_KEYS) break;
  }
  return deleted;
}

/** Deletes these strings of a project's trash for good, at most 500. Returns how many were in it. */
export async function deleteTrashed(db: D1Database, projectId: string, ids: string[]): Promise<number> {
  await noteTranslated(projectId).on(db).run();
  return purge(db, sql`project_id = ${projectId} AND id IN ${inList(ids)}`);
}

/**
 * Empties a project's trash. A big one takes longer than a request has: what is left then is marked as
 * deleted long ago, which nothing shows or brings back any more, and the hourly job takes it away.
 */
export async function emptyTrash(db: D1Database, projectId: string): Promise<number> {
  await noteTranslated(projectId).on(db).run();
  const all = sql`project_id = ${projectId} AND deleted_at <= ${nowIso()}`;
  const deleted = await purge(db, sql`${all} AND deleted_at > ${trashSince()}`);
  if (deleted < PURGES * PURGE_KEYS) return deleted;
  const rest = sql`${all} AND deleted_at > ${trashSince()}`;
  const [, left] = await db.batch([
    noteFormerNames(sql`SELECT project_id, namespace, key, deleted_at FROM trashed_keys WHERE ${rest}`).on(db),
    sql`UPDATE trashed_keys SET deleted_at = ${isoAt(0)} WHERE ${rest}`.on(db),
  ]);
  return deleted + left.meta.changes;
}

/** Hourly (the scheduled handler in index.ts): deletes for good what is in the trash for longer than 30 days. */
export const purgeTrash = (db: D1Database, now = Date.now()): Promise<number> => purge(db, sql`deleted_at <= ${trashSince(now)}`);

/**
 * For the batch that deletes a language: takes away what is kept of the checks of its texts, and takes the
 * texts, with their history, out of the project's trash as well. Strings come back without them.
 */
export function forgetLanguage(db: D1Database, language: { id: string; project_id: string }): D1PreparedStatement[] {
  const keys = sql`(SELECT id FROM trashed_keys WHERE project_id = ${language.project_id})`;
  const texts = sql`key_id IN ${keys} AND language_id = ${language.id}`;
  return [
    noteTranslated(language.project_id),
    ...deleteNotes(sql`language_id = ${language.id} AND key_id IN (SELECT id FROM keys WHERE project_id = ${language.project_id})`),
    ...deleteNotes(texts),
    sql`DELETE FROM trashed_history WHERE key_id IN ${keys} AND translation_id IN (SELECT id FROM trashed_translations WHERE ${texts})`,
    sql`DELETE FROM trashed_translations WHERE ${texts}`,
  ].map((statement) => statement.on(db));
}

// ---------- projects ----------

/**
 * For one batch: the statements that delete the projects and everything in them, their trash included, in
 * dependency order, so nothing relies on foreign key actions. The projects' members keep their seats on
 * the owner's team; only their place in these projects goes. Call deleteNotedFiles after the batch.
 */
export function deleteProjects(db: D1Database, scope: ProjectScope): D1PreparedStatement[] {
  const where = "projectId" in scope ? sql`id = ${scope.projectId}` : sql`owner_id = ${scope.ownerId}`;
  const projects = sql`(SELECT id FROM projects WHERE ${where})`;
  const keys = sql`(SELECT id FROM keys WHERE project_id IN ${projects})`;
  const trashed = sql`(SELECT id FROM trashed_keys WHERE project_id IN ${projects})`;
  return [
    ...("projectId" in scope ? [noteTranslated(scope.projectId)] : []),
    noteImages("screenshots", sql`project_id IN ${projects}`),
    noteImages("trashed_screenshots", sql`key_id IN ${trashed}`),
    sql`DELETE FROM translation_history WHERE translation_id IN
      (SELECT t.id FROM translations t JOIN keys k ON k.id = t.key_id WHERE k.project_id IN ${projects})`,
    sql`DELETE FROM translations WHERE key_id IN ${keys}`,
    sql`DELETE FROM screenshots WHERE project_id IN ${projects}`,
    sql`DELETE FROM key_tags WHERE project_id IN ${projects}`,
    ...deleteNotes(sql`key_id IN ${keys}`),
    ...deleteNotes(sql`key_id IN ${trashed}`),
    sql`DELETE FROM keys WHERE project_id IN ${projects}`,
    ...forget(trashed),
    sql`DELETE FROM former_names WHERE project_id IN ${projects}`,
    ...forgetComments(sql`project_id IN ${projects}`),
    ...forgetProjectNotifications(projects),
    sql`DELETE FROM operation_steps WHERE operation_id IN (SELECT id FROM operations WHERE project_id IN ${projects})`,
    sql`DELETE FROM operations WHERE project_id IN ${projects}`,
    sql`DELETE FROM glossary_translations WHERE term_id IN (SELECT id FROM glossary_terms WHERE project_id IN ${projects})`,
    sql`DELETE FROM glossary_terms WHERE project_id IN ${projects}`,
    ...forgetDeliveries(sql`project_id IN ${projects}`),
    sql`DELETE FROM project_sites WHERE project_id IN ${projects}`,
    sql`DELETE FROM languages WHERE project_id IN ${projects}`,
    sql`DELETE FROM api_keys WHERE project_id IN ${projects}`,
    sql`DELETE FROM device_logins WHERE project_id IN ${projects} OR project_slug IN (SELECT slug FROM projects WHERE ${where})`,
    sql`DELETE FROM webhook_deliveries WHERE webhook_id IN (SELECT id FROM webhooks WHERE project_id IN ${projects})`,
    sql`DELETE FROM webhooks WHERE project_id IN ${projects}`,
    sql`DELETE FROM project_members WHERE project_id IN ${projects}`,
    sql`DELETE FROM team_invite_projects WHERE project_id IN ${projects}`,
    sql`DELETE FROM projects WHERE ${where}`,
  ].map((statement) => statement.on(db));
}

// ---------- images ----------

// R2 deletes at most this many objects a call.
const R2_DELETE_KEYS = 1000;
// Calls made at once, so that a request or the hourly job keeps to the D1 calls one may make on the
// Workers Free plan (see D1_LIST_CHUNK in worker/util.ts). What is left goes the next time.
const R2_DELETE_CALLS = 10;

/**
 * Deletes the noted images from storage and forgets them: in the background of a request that noted
 * some, and hourly (the scheduled handler in index.ts) for what was left. Nothing shows these images
 * any more, so a failure is only logged.
 */
export async function deleteNotedImages(env: Bindings): Promise<void> {
  if (!env.SCREENSHOTS) return;
  try {
    for (let call = 0; call < R2_DELETE_CALLS; call++) {
      const noted = await env.DB.prepare("SELECT object_key FROM deleted_images LIMIT ?").bind(R2_DELETE_KEYS).all<{ object_key: string }>();
      const images = (noted.results ?? []).map((row) => row.object_key);
      if (images.length === 0) return;
      await env.SCREENSHOTS.delete(images);
      await env.DB.prepare("DELETE FROM deleted_images WHERE object_key IN (SELECT value FROM json_each(?))").bind(JSON.stringify(images)).run();
      if (images.length < R2_DELETE_KEYS) return;
    }
  } catch (e) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "images of deleted screenshots are still in storage; the hourly job tries again",
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

/** What is in storage of deleted projects: the images of their strings and the files of their deliveries. */
export async function deleteNotedFiles(env: Bindings): Promise<void> {
  await Promise.all([
    deleteNotedImages(env),
    deleteNotedDeliveries(env).catch((e) => {
      console.error(JSON.stringify({ level: "error", message: "files of deleted deliveries are still in storage; the next job tries again", error: e instanceof Error ? e.message : String(e) }));
    }),
  ]);
}
