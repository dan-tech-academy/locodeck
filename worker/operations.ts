// Actions on many strings at once (worker/routes/bulk.ts), each request of them in one transaction, and
// taking them back for a day. An operation can span several requests, which add to it, and is taken back
// as one.
//
// What an operation wrote is in the history under its id, each entry with what the cell held before: the
// text, the state, the AI mark and the count of its words. What it did to the strings themselves is in its
// steps, and strings it deleted are in the trash. Taking it back leaves alone what somebody changed since,
// and writes history entries of its own, marked with "undo:" and the operation's id.
//
// All of it is decided in SQL when the transaction runs, from what is there by then: an operation is
// taken back once, whoever asks at the same time, and nothing that another request saves is lost.

import type { Actor } from "./auth.ts";
import { actorLabel, type HistoryActor, type OperationPart, type Project } from "./core.ts";
import { noteFormerNames, restoreKeys, trashKeys, trashSince, type KeyName, type RestoredKey } from "./deletion.ts";
import { TAGS_PER_KEY, addTags, tagMatches, type TagPatterns } from "./key-tags.ts";
import type { Permission } from "./permissions.ts";
import { allowedWords, countTexts, countWords, moveWords, wordsLimitAborted, wordsRefusal, type WordsAccount } from "./plans.ts";
import { inList, sql, type Sql } from "./sql.ts";
import { D1_LIST_CHUNK, err, isoAt, listsThatFit, nowIso, uuid } from "./util.ts";

// The actions, and the right that each takes (worker/permissions.ts). The first ones write texts.
export const TEXT_ACTIONS = { approve: "review", unapprove: "review", copy: "translate", clear: "translate", fix: "translate" } as const;
export const STRING_ACTIONS = { tag: "edit", untag: "edit", move: "edit", delete: "edit" } as const;
export type TextAction = keyof typeof TEXT_ACTIONS;
export type StringAction = keyof typeof STRING_ACTIONS;
export type Action = TextAction | StringAction | "translate";
export const RIGHT_FOR: Record<Action, Permission> = { ...TEXT_ACTIONS, ...STRING_ACTIONS, translate: "translate" };

const UNDO_MS = 86_400_000;
export const undoUntil = (createdAt: string): string => isoAt(Date.parse(createdAt) + UNDO_MS);
/** When an operation must have been done to be taken back still. */
export const undoSince = (now = Date.now()): string => isoAt(now - UNDO_MS);

// ---------- operations ----------

export type OperationRow = {
  id: string;
  action: Action;
  // the tags of the languages it wrote, as a JSON array; null for one that writes no texts
  languages: string | null;
  actor_type: string;
  actor_id: string | null;
  user_id: string | null;
  created_at: string;
  undo_started_at: string | null;
};

// An operation as one request adds to it. `step` is the one this request may write.
export type Operation = OperationPart & {
  projectId: string;
  action: Action;
  languages: string[] | null;
  by: HistoryActor;
  userId: string | null;
  createdAt: string;
  step: number;
};

export async function readOperation(db: D1Database, projectId: string, id: string): Promise<OperationRow> {
  const row = await sql`SELECT id, action, languages, actor_type, actor_id, user_id, created_at, undo_started_at
    FROM operations WHERE id = ${id} AND project_id = ${projectId} AND created_at > ${undoSince()}`.on(db).first<OperationRow>();
  if (!row) throw err(404, "not_found", "Operation not found. An action can be added to, or taken back, for 24 hours.");
  return row;
}

/** Whether the caller is the one who did it: the same person, also through an app of theirs, or the same API key. */
export const didIt = (row: Pick<OperationRow, "user_id" | "actor_type" | "actor_id">, actor: Actor): boolean =>
  actor.type === "user" ? row.user_id === actor.userId : row.actor_type === "api_key" && row.actor_id === actor.apiKeyId;

const closed = () => err(409, "conflict", "This action was taken back, or is being taken back, so nothing can be added to it. Send the request without operation.");

/** A new operation, or with the `id` of an earlier answer that one, to add to. Nothing is stored before something changes. */
export async function openOperation(
  db: D1Database,
  project: Project,
  actor: Actor,
  action: Action,
  languages: string[] | null,
  id: string | null,
): Promise<Operation> {
  const request = {
    stamp: `${uuid()}:`,
    projectId: project.id,
    action,
    languages,
    by: actorLabel(actor),
    userId: actor.type === "user" ? actor.userId : null,
  };
  if (id === null) return { ...request, id: uuid(), createdAt: nowIso(), step: 1 };
  const row = await readOperation(db, project.id, id);
  if (!didIt(row, actor)) throw err(403, "forbidden", "Somebody else did this action, so nothing can be added to it. Send the request without operation.");
  if (row.action !== action) throw err(409, "conflict", `This operation is another action: ${row.action}. Send the request without operation.`);
  if (row.undo_started_at) throw closed();
  const last = await sql`SELECT COALESCE(MAX(step), 0) AS n FROM operation_steps WHERE operation_id = ${id}`.on(db).first<{ n: number }>();
  return { ...request, id, createdAt: row.created_at, step: (last?.n ?? 0) + 1 };
}

// The rows a request made, whose IDs start with its stamp: what follows it sorts before a tilde.
const stamped = (column: Sql, stamp: string): Sql => sql`${column} >= ${stamp} AND ${column} < ${`${stamp}~`}`;

/**
 * The statement that stores an operation, or adds to it, for the end of the batch that did `changed` (a
 * SELECT of one row with `n`); an action that changed nothing leaves none. When somebody has begun to take
 * the operation back, this fails and the batch with it (operationError), since `changed` is NOT NULL.
 */
const record = (db: D1Database, op: Operation, changed: Sql): D1PreparedStatement =>
  sql`INSERT INTO operations (id, project_id, action, languages, changed, actor_type, actor_id, actor_name, user_id, created_at)
    SELECT ${op.id}, ${op.projectId}, ${op.action}, ${op.languages && JSON.stringify(op.languages)}, c.n,
      ${op.by.actorType}, ${op.by.actorId}, ${op.by.actorName}, ${op.userId}, ${op.createdAt}
    FROM (${changed}) c WHERE c.n > 0
    ON CONFLICT (id) DO UPDATE SET
      changed = CASE WHEN operations.undo_started_at IS NULL THEN operations.changed + excluded.changed END,
      languages = CASE WHEN operations.languages IS NOT NULL THEN (SELECT json_group_array(value) FROM (
        SELECT value FROM json_each(operations.languages) UNION SELECT value FROM json_each(excluded.languages))) END`.on(db);

/** The same for the texts that this request wrote as part of the operation. */
export const recordTexts = (db: D1Database, op: Operation): D1PreparedStatement =>
  record(db, op, sql`SELECT COUNT(*) AS n FROM translation_history WHERE ${stamped(sql`id`, op.stamp)}`);

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
// the operation's row refused the batch: see record and closing
const refusedByOperation = (e: unknown) => /NOT NULL constraint failed: operations\.changed/.test(messageOf(e));

/** What a batch that failed means to the caller, when it added to an operation. */
export function operationError(e: unknown): unknown {
  if (refusedByOperation(e)) return closed();
  if (/UNIQUE constraint failed: operation_steps\./.test(messageOf(e))) {
    return err(409, "conflict", "Another request is adding to this operation at the same time. Send them one after the other.");
  }
  return e;
}

// ---------- actions on texts ----------

// `selection` is a condition on `keys k`: the strings of one request, by their IDs, or for a look at the
// count beforehand everything that a filter finds (worker/filters.ts). It comes last, as allOf says.

export type Skipped = { namespace: string; key: string; reason: string };
export type Changed = { changed: number; changed_keys: number; skipped: Skipped[] };

/** What to do with the texts in these languages, by their IDs; `from` is the language that copies come from. Fixes come with their texts (replaceTexts). */
export type TextChange =
  | { action: "approve" | "unapprove" | "clear"; languageIds: string[] }
  | { action: "copy"; languageIds: string[]; from: string; onlyMissing: boolean };

const CHANGES = {
  approve: sql`t.state = 'translated' AND t.text <> ''`,
  unapprove: sql`t.state = 'reviewed' AND t.text <> ''`,
  clear: sql`t.text <> ''`,
};

// The cells that an action changes, `t` in each row. For `copy`, `s` is the text that goes there and `l` the
// language, and there may be no cell yet; one that holds the same text already stays, reviewed or not.
function cellsOf(selection: Sql, change: TextChange): Sql {
  if (change.action !== "copy") {
    return sql`FROM keys k JOIN translations t ON t.key_id = k.id
      WHERE t.language_id IN ${inList(change.languageIds)} AND ${CHANGES[change.action]} AND ${selection}`;
  }
  return sql`FROM keys k JOIN translations s ON s.key_id = k.id AND s.language_id = ${change.from} AND s.text <> ''
    JOIN languages l ON l.id IN ${inList(change.languageIds)}
    LEFT JOIN translations t ON t.key_id = k.id AND t.language_id = l.id
    WHERE ${change.onlyMissing ? sql`COALESCE(t.text, '') = ''` : sql`(t.id IS NULL OR t.text <> s.text)`} AND ${selection}`;
}

/** What changeTexts would do, without doing it. */
export async function countTextChange(db: D1Database, selection: Sql, change: TextChange): Promise<Changed> {
  const row = await sql`SELECT COUNT(*) AS changed, COUNT(DISTINCT k.id) AS changed_keys ${cellsOf(selection, change)}`
    .on(db)
    .first<{ changed: number; changed_keys: number }>();
  return { changed: row?.changed ?? 0, changed_keys: row?.changed_keys ?? 0, skipped: [] };
}

/** History entries for the cells `t` that `from` finds and that are about to hold `text`: run it before they do. */
export const cellHistory = (id: Sql, by: HistoryActor, operationId: string | null, text: Sql, from: Sql): Sql => sql`INSERT INTO translation_history
    (id, translation_id, old_text, new_text, actor_type, actor_id, actor_name, operation_id, old_state, old_mt, old_words)
  SELECT ${id}, t.id, t.text, ${text}, ${by.actorType}, ${by.actorId}, ${by.actorName}, ${operationId}, t.state, t.mt, t.words ${from}`;

// The texts that this request wrote, and the strings they are of.
const countWritten = (op: Operation): Sql => sql`SELECT COUNT(*) AS changed, COUNT(DISTINCT t.key_id) AS changed_keys
  FROM translation_history h JOIN translations t ON t.id = h.translation_id WHERE ${stamped(sql`h.id`, op.stamp)}`;

/**
 * Approves, sends back, clears or copies the texts of strings, by their IDs, in one transaction with their
 * history. The words move with them (`account` is the owner's words account, null when billing is off):
 * a copy that would go over the plan's limit changes nothing (402 plan_limit).
 */
export async function changeTexts(db: D1Database, account: WordsAccount | null, op: Operation, keyIds: string[], change: TextChange): Promise<Changed> {
  const cells = cellsOf(sql`k.id IN ${inList(keyIds)}`, change);
  const now = nowIso();
  const entry = sql`${op.stamp} || t.rowid`;
  let words: Sql | null = null;
  let statements: Sql[];
  if (change.action === "copy") {
    // a copy has as many words as the text it comes from
    await countTexts(db, account, keyIds);
    const difference = sql`COALESCE(SUM(COALESCE(s.words, 0) - COALESCE(t.words, 0)), 0)`;
    words = sql`SELECT ${difference} AS delta, ${difference} AS growth ${cells}`;
    const count = account ? sql`s.words` : sql`NULL`;
    statements = [
      cellHistory(entry, op.by, op.id, sql`s.text`, sql`${cells} AND t.id IS NOT NULL`),
      sql`UPDATE translations SET text = c.text, state = 'translated', mt = c.mt, words = c.words, updated_at = ${now}
        FROM (SELECT t.id, s.text, s.mt, ${count} AS words ${cells} AND t.id IS NOT NULL) AS c WHERE translations.id = c.id`,
      sql`INSERT INTO translations (id, key_id, language_id, text, state, mt, updated_at, words)
        SELECT ${op.stamp} || s.rowid || '.' || l.rowid, k.id, l.id, s.text, 'translated', s.mt, ${now}, ${count} ${cells} AND t.id IS NULL
        ON CONFLICT (key_id, language_id) DO NOTHING`,
      sql`INSERT INTO translation_history (id, translation_id, new_text, actor_type, actor_id, actor_name, operation_id)
        SELECT ${entry}, t.id, t.text, ${op.by.actorType}, ${op.by.actorId}, ${op.by.actorName}, ${op.id}
        FROM translations t WHERE ${stamped(sql`t.id`, op.stamp)}`,
    ];
  } else if (change.action === "clear") {
    words = sql`SELECT -COALESCE(SUM(t.words), 0) AS delta, 0 AS growth ${cells}`;
    statements = [
      cellHistory(entry, op.by, op.id, sql`''`, cells),
      sql`UPDATE translations SET text = '', state = 'untranslated', mt = 0, words = ${account ? 0 : null}, updated_at = ${now} WHERE id IN (SELECT t.id ${cells})`,
    ];
  } else {
    statements = [
      cellHistory(entry, op.by, op.id, sql`t.text`, cells),
      sql`UPDATE translations SET state = ${change.action === "approve" ? "reviewed" : "translated"}, updated_at = ${now} WHERE id IN (SELECT t.id ${cells})`,
    ];
  }
  try {
    const results = await db.batch<{ changed: number; changed_keys: number }>([
      ...(account && words ? [moveWords(db, account.ownerId, words, await allowedWords(db, account))] : []),
      ...statements.map((statement) => statement.on(db)),
      recordTexts(db, op),
      countWritten(op).on(db),
    ]);
    return { ...results[results.length - 1].results[0], skipped: [] };
  } catch (e) {
    throw account && words && wordsLimitAborted(e) ? await wordsRefusal(db, account, words) : operationError(e);
  }
}

// `tag` is that of its language, for the count of its words
export type NewText = { keyId: string; translationId: string; old: string; text: string; tag: string };

/**
 * Gives cells a new text in one transaction with their history, each only while it holds the text that its new
 * one was made from. What wrote the old text, a person or AI, keeps its mark: a fix is no translation. An
 * approved text needs another look, as after any change.
 */
export async function replaceTexts(db: D1Database, account: WordsAccount | null, op: Operation, texts: NewText[]): Promise<Changed> {
  const lists = listsThatFit(texts, ({ old, text }) => old.length + text.length).map((list) =>
    list.map(({ translationId, old, text, tag }) => [translationId, old, text, account ? countWords(text, tag) : null]),
  );
  if (!lists.length) return { changed: 0, changed_keys: 0, skipped: [] };
  await countTexts(db, account, [...new Set(texts.map((it) => it.keyId))]);
  const now = nowIso();
  const field = (n: number) => sql`json_extract(j.value, ${`$[${n}]`})`;
  const cells = lists.map((list) => sql`FROM json_each(${JSON.stringify(list)}) j CROSS JOIN translations t ON t.id = ${field(0)} WHERE t.text = ${field(1)}`);
  const difference = sql`COALESCE(SUM(${field(3)} - COALESCE(t.words, 0)), 0)`;
  const words = cells.map((from) => sql`SELECT ${difference} AS delta, ${difference} AS growth ${from}`);
  const allowed = account ? await allowedWords(db, account) : null;
  try {
    const results = await db.batch<{ changed: number; changed_keys: number }>([
      ...(account ? words.map((change) => moveWords(db, account.ownerId, change, allowed)) : []),
      ...cells.flatMap((from) => [
        cellHistory(sql`${op.stamp} || t.rowid`, op.by, op.id, field(2), from).on(db),
        sql`UPDATE translations SET text = c.text, state = 'translated', words = c.words, updated_at = ${now}
          FROM (SELECT t.id, ${field(2)} AS text, ${field(3)} AS words ${from}) AS c WHERE translations.id = c.id`.on(db),
      ]),
      recordTexts(db, op),
      countWritten(op).on(db),
    ]);
    return { ...results[results.length - 1].results[0], skipped: [] };
  } catch (e) {
    throw account && wordsLimitAborted(e) ? await wordsRefusal(db, account, words[0]) : operationError(e);
  }
}

// ---------- actions on strings ----------

export type StringChange = { action: "tag"; tags: string[] } | { action: "untag"; tags: TagPatterns } | { action: "move"; namespace: string };

// What an action does to each string, as rows of `item` (JSON, for its step), and the strings it has to
// pass over, as rows of a Skipped.
function stringsOf(projectId: string, selection: Sql, change: StringChange): { items: Sql; skipped: Sql | null } {
  if (change.action === "untag") {
    return {
      items: sql`SELECT json_array(kt.key_id, json_group_array(kt.tag)) AS item FROM keys k JOIN key_tags kt ON kt.key_id = k.id
        WHERE ${tagMatches(sql`kt.tag`, change.tags)} AND ${selection} GROUP BY kt.key_id`,
      skipped: null,
    };
  }
  if (change.action === "tag") {
    // the tags that each string does not have yet, and whether it has room for them
    const lacking = sql`(SELECT k.id, k.namespace, k.key, json_group_array(g.value) AS tags,
        COUNT(*) + (SELECT COUNT(*) FROM key_tags h WHERE h.key_id = k.id) <= ${TAGS_PER_KEY} AS fits
      FROM keys k JOIN json_each(${JSON.stringify(change.tags)}) g LEFT JOIN key_tags kt ON kt.key_id = k.id AND kt.tag = g.value
      WHERE kt.key_id IS NULL AND ${selection} GROUP BY k.id)`;
    return {
      items: sql`SELECT json_array(w.id, json(w.tags)) AS item FROM ${lacking} w WHERE w.fits`,
      skipped: sql`SELECT w.namespace, w.key, 'too_many_tags' AS reason FROM ${lacking} w WHERE NOT w.fits`,
    };
  }
  // of two strings with one name in different namespaces, the first one gets it
  const moving = sql`(SELECT m.id, m.namespace, m.key, m.place > 1 OR EXISTS (
        SELECT 1 FROM keys o WHERE o.project_id = ${projectId} AND o.namespace = ${change.namespace} AND o.key = m.key) AS taken
    FROM (SELECT k.id, k.namespace, k.key, row_number() OVER (PARTITION BY k.key ORDER BY k.namespace) AS place
      FROM keys k WHERE k.namespace <> ${change.namespace} AND ${selection}) m)`;
  return {
    items: sql`SELECT json_array(w.id, w.namespace) AS item FROM ${moving} w WHERE NOT w.taken`,
    skipped: sql`SELECT w.namespace, w.key, 'name_taken' AS reason FROM ${moving} w WHERE w.taken`,
  };
}

// A look at the count beforehand names at most this many of the strings that would be passed over.
const MOST_SKIPPED = 500;

/** What changeStrings would do, without doing it. */
export async function countStringChange(db: D1Database, projectId: string, selection: Sql, change: StringChange): Promise<Changed> {
  const { items, skipped } = stringsOf(projectId, selection, change);
  const row = await sql`SELECT COUNT(*) AS n FROM (${items})`.on(db).first<{ n: number }>();
  const passed = skipped ? (await sql`${skipped} ORDER BY 1, 2 LIMIT ${MOST_SKIPPED}`.on(db).all<Skipped>()).results : [];
  return { changed: row?.n ?? 0, changed_keys: row?.n ?? 0, skipped: passed };
}

// The strings of a step: `id`, and `was`, which is what the step says about each: its tags, or the namespace it was in.
const stepItems = (operationId: string, step: number): Sql => sql`(SELECT json_extract(e.value, '$[0]') AS id, json_extract(e.value, '$[1]') AS was
  FROM operation_steps s JOIN json_each(s.data, '$.keys') e WHERE s.operation_id = ${operationId} AND s.step = ${step})`;
// The same with a row for each tag.
const stepTags = (operationId: string, step: number): Sql =>
  sql`SELECT i.id AS key_id, g.value AS tag FROM ${stepItems(operationId, step)} i JOIN json_each(i.was) g`;
const removeTags = (pairs: Sql): Sql => sql`DELETE FROM key_tags WHERE (key_id, tag) IN (${pairs})`;

/**
 * Tags, untags or moves strings, by their IDs, in one transaction. What there is to do is stored as a step
 * of the operation first, and then done from there.
 */
export async function changeStrings(db: D1Database, op: Operation, keyIds: string[], change: StringChange): Promise<Changed> {
  const { items, skipped } = stringsOf(op.projectId, sql`k.id IN ${inList(keyIds)}`, change);
  const to = change.action === "move" ? change.namespace : null;
  const pairs = stepTags(op.id, op.step);
  const count = sql`SELECT COALESCE(SUM(json_array_length(data, '$.keys')), 0) AS n FROM operation_steps WHERE operation_id = ${op.id} AND step = ${op.step}`;
  try {
    const results = await db.batch<{ n: number } | Skipped>([
      count.on(db),
      ...(skipped ? [skipped.on(db)] : []),
      sql`INSERT INTO operation_steps (operation_id, step, data) SELECT ${op.id}, ${op.step}, json_object('to', ${to}, 'keys', json(d.items))
        FROM (SELECT json_group_array(json(item)) AS items FROM (${items})) d WHERE d.items <> '[]'`.on(db),
      ...(change.action === "move"
        ? [noteFormerNames(sql`SELECT project_id, namespace, key, ${nowIso()} FROM keys WHERE id IN (SELECT id FROM ${stepItems(op.id, op.step)})`).on(db)]
        : []),
      (change.action === "tag"
        ? addTags(pairs)
        : change.action === "untag"
          ? removeTags(pairs)
          : sql`UPDATE keys SET namespace = ${to} WHERE id IN (SELECT id FROM ${stepItems(op.id, op.step)})`
      ).on(db),
      record(db, op, count),
      count.on(db),
    ]);
    const { n } = results[results.length - 1].results[0] as { n: number };
    return { changed: n, changed_keys: n, skipped: skipped ? (results[1].results as Skipped[]) : [] };
  } catch (e) {
    throw operationError(e);
  }
}

// Texts one request writes at most, each of them about nine rows with its history: a request that writes
// texts in hundreds of languages would use up the whole instance's daily budget, which is checked once,
// before it starts. As many as 500 strings in 10 languages have.
export const TEXTS_AT_ONCE = 5_000;
/** Database rows of one text with its history and their indexes: of a new one, one that changes, and one whose state does. */
export const ROWS_PER_TEXT = { made: 9, changed: 6, marked: 5 };

/** Strings one request goes over when it writes their texts in this many languages, `texts` in all: at most 500. */
export const stringsAtOnce = (languages: number, texts = TEXTS_AT_ONCE): number => Math.max(1, Math.min(D1_LIST_CHUNK, Math.floor(texts / Math.max(1, languages))));

/** How many languages the texts of a project's strings are in. */
export async function countLanguages(db: D1Database, projectId: string): Promise<number> {
  const row = await sql`SELECT COUNT(*) AS n FROM languages WHERE project_id = ${projectId}`.on(db).first<{ n: number }>();
  return row?.n ?? 0;
}

/** The strings that an operation has not moved yet, as a condition. In their new namespace they can come after the cursor again. */
export const notMovedBy = (op: Operation): Sql =>
  sql`k.id NOT IN (SELECT json_extract(e.value, '$[0]') FROM operation_steps s JOIN json_each(s.data, '$.keys') e WHERE s.operation_id = ${op.id})`;

/** Moves strings to the trash, by their IDs, and returns those that were still there. */
export async function deleteStrings(db: D1Database, account: WordsAccount | null, op: Operation, keyIds: string[]): Promise<KeyName[]> {
  const count = sql`SELECT COUNT(*) AS n FROM trashed_keys WHERE id IN ${inList(keyIds)} AND operation_id = ${op.id}`;
  try {
    return await trashKeys(db, account, keyIds, { id: op.id, by: op.by, record: record(db, op, count) });
  } catch (e) {
    throw operationError(e);
  }
}

// ---------- taking an operation back ----------

export type Undone = {
  // what went back, and what somebody changed since and so stays: texts, or strings for the actions on strings
  undone: number;
  kept: number;
  // where the next request goes on; null when all of it is done
  next: number | null;
  // the strings that came back from the trash
  restored: RestoredKey[];
};

type Part = {
  db: D1Database;
  projectId: string;
  account: WordsAccount | null;
  id: string;
  createdAt: string;
  by: HistoryActor;
  position: number;
};

const undoneAlready = () => err(409, "conflict", "This action has been taken back already.");

/**
 * Takes back a part of an operation, as much as a request has time for, from `position` on: 0, and then the
 * `next` of the part before. From the first part on nothing can be added to the operation, so nothing is
 * missed. One that stops halfway can be started again: what went back already is passed over.
 */
export async function undoOperation(
  db: D1Database,
  projectId: string,
  account: WordsAccount | null,
  row: OperationRow,
  by: HistoryActor,
  position: number,
): Promise<Undone> {
  if (position && !row.undo_started_at) throw err(400, "validation", "Invalid cursor: this action is not being taken back yet", { field: "cursor" });
  const begun = await sql`UPDATE operations SET undo_started_at = COALESCE(undo_started_at, ${nowIso()}) WHERE id = ${row.id} AND undone_at IS NULL`.on(db).run();
  if (!begun.meta.changes) throw undoneAlready();
  const part = { db, projectId, account, id: row.id, createdAt: row.created_at, by, position };
  try {
    if (row.action === "delete") return await undoDelete(part);
    if (row.action === "tag" || row.action === "untag" || row.action === "move") return await undoStep(part, row.action);
    return await undoTexts(part);
  } catch (e) {
    throw refusedByOperation(e) ? undoneAlready() : e;
  }
}

// The first statement of each part's batch. It fails, and the batch with it, when another request has
// finished taking the operation back; with the last part, this one has.
const closing = ({ db, id }: Part, last: boolean): D1PreparedStatement =>
  sql`UPDATE operations SET changed = CASE WHEN undone_at IS NULL THEN changed END, undone_at = ${last ? nowIso() : null} WHERE id = ${id}`.on(db);

async function undoDelete(part: Part): Promise<Undone> {
  const { db, projectId, account, id, position } = part;
  const atOnce = stringsAtOnce(await countLanguages(db, projectId));
  // without those of a trash that was emptied, which the hourly job has yet to take away (emptyTrash)
  const { results } = await sql`SELECT id FROM trashed_keys WHERE operation_id = ${id} AND project_id = ${projectId} AND deleted_at > ${trashSince()}
    ORDER BY namespace, key, id LIMIT ${atOnce + 1}`.on(db).all<{ id: string }>();
  const last = results.length <= atOnce;
  const ids = results.slice(0, atOnce).map((k) => k.id);
  const restored = await restoreKeys(db, projectId, account, ids, { alongside: [closing(part, last)] });
  // those that came back are not found again, so the position only says that there is more
  return { undone: restored.length, kept: 0, next: last ? null : position + 1, restored };
}

// The last step first: a string that the operation moved twice goes back the way it came. The position is
// the step that was done before.
async function undoStep(part: Part, action: StringChange["action"]): Promise<Undone> {
  const { db, id, projectId, position } = part;
  const { results: steps } = await sql`SELECT step, json_array_length(data, '$.keys') AS n, json_extract(data, '$.to') AS moved_to FROM operation_steps
    WHERE operation_id = ${id} AND (${position} = 0 OR step < ${position}) ORDER BY step DESC LIMIT 2`.on(db).all<{ step: number; n: number; moved_to: string | null }>();
  if (!steps.length) {
    await closing(part, true).run();
    return { undone: 0, kept: 0, next: null, restored: [] };
  }
  const [{ step, n, moved_to }, before] = steps;
  const pairs = stepTags(id, step);
  // a tag that is gone by now, one that is there again, and a string in yet another namespace were changed by somebody
  const back =
    action === "tag"
      ? sql`${removeTags(pairs)} RETURNING key_id AS id`
      : action === "untag"
        ? sql`${addTags(pairs)} RETURNING key_id AS id`
        : sql`UPDATE keys SET namespace = b.was FROM ${stepItems(id, step)} AS b WHERE keys.id = b.id AND keys.namespace = ${moved_to}
            AND NOT EXISTS (SELECT 1 FROM keys o WHERE o.project_id = ${projectId} AND o.namespace = b.was AND o.key = keys.key) RETURNING id`;
  const [, changed] = await db.batch<{ id: string }>([
    closing(part, !before),
    back.on(db),
    ...(action === "move"
      ? [noteFormerNames(sql`SELECT k.project_id, ${moved_to}, k.key, ${nowIso()} FROM ${stepItems(id, step)} b JOIN keys k ON k.id = b.id AND k.namespace = b.was`).on(db)]
      : []),
  ]);
  const undone = new Set(changed.results.map((k) => k.id)).size;
  return { undone, kept: n - undone, next: before ? step : null, restored: [] };
}

// history entries one request goes over
const UNDO_ENTRIES = TEXTS_AT_ONCE;

export type Entry = { at: number; operation_id: string | null };

/**
 * Where a cell goes back to when an operation is taken back: to what it was before the operation's first
 * entry that no entry of anybody else follows. `entries` are the cell's from the operation's first one on, in the
 * order they were written. Other operations that were taken back in between left the cell as it was.
 * "changed" when somebody changed it since, "done" when it went back already.
 */
export function wayBack(entries: Entry[], operationId: string): number | "changed" | "done" {
  const undoOf = (id: string) => `undo:${id}`;
  let to: number | null = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const { at, operation_id: written } = entries[i];
    if (written === operationId) {
      to = at;
      continue;
    }
    if (written === undoOf(operationId)) return to ?? "done";
    const cancelled = written !== null && (written.startsWith("undo:") || entries.slice(i + 1).some((e) => e.operation_id === undoOf(written)));
    if (!cancelled) break;
  }
  return to ?? "changed";
}

async function undoTexts(part: Part): Promise<Undone> {
  const { db, id, by, account, projectId, createdAt } = part;
  // each entry with the first and the last of the operation for the same cell, and the last of all
  const { results: found } = await sql`SELECT h.rowid AS at, h.translation_id,
      (SELECT MIN(x.rowid) FROM translation_history x WHERE x.translation_id = h.translation_id AND +x.operation_id = ${id}) AS first,
      (SELECT MAX(x.rowid) FROM translation_history x WHERE x.translation_id = h.translation_id AND +x.operation_id = ${id}) AS last,
      (SELECT MAX(x.rowid) FROM translation_history x WHERE x.translation_id = h.translation_id) AS latest
    FROM translation_history h WHERE h.operation_id = ${id} AND h.rowid > ${part.position} ORDER BY h.rowid LIMIT ${UNDO_ENTRIES + 1}`
    .on(db)
    .all<{ at: number; translation_id: string; first: number; last: number; latest: number }>();
  const page = found.slice(0, UNDO_ENTRIES);
  const isLast = found.length <= UNDO_ENTRIES;
  // a cell that the operation wrote twice has its turn at the last entry
  const cells = page.filter((h) => h.at === h.last);
  const rewritten = cells.filter((h) => h.first !== h.latest);
  const chains = new Map<string, Entry[]>(rewritten.map((h) => [h.translation_id, []]));
  if (rewritten.length) {
    const { results } = await sql`SELECT x.translation_id, x.rowid AS at, x.operation_id FROM json_each(${JSON.stringify(rewritten.map((h) => [h.translation_id, h.first]))}) j
      CROSS JOIN translation_history x ON x.translation_id = json_extract(j.value, '$[0]') AND x.rowid >= json_extract(j.value, '$[1]') ORDER BY x.rowid`
      .on(db)
      .all<Entry & { translation_id: string }>();
    for (const entry of results) chains.get(entry.translation_id)?.push(entry);
  }
  let kept = 0;
  // each cell that goes back, with the entry that holds what it was, and the last one it has now
  const going: [translationId: string, to: number, latest: number][] = [];
  for (const h of cells) {
    const chain = chains.get(h.translation_id);
    const to = chain ? wayBack(chain, id) : h.at;
    if (to === "changed") kept++;
    else if (to !== "done") going.push([h.translation_id, to, chain?.at(-1)?.at ?? h.latest]);
  }

  const stamp = `${uuid()}:`;
  const plan = sql`(SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS entry, json_extract(value, '$[2]') AS latest
    FROM json_each(${JSON.stringify(going)}))`;
  const latest = sql`(SELECT MAX(x.rowid) FROM translation_history x WHERE x.translation_id = c.id)`;
  // one that somebody wrote since the read stays; CROSS JOIN goes over the plan once, from there by index
  const back = sql`FROM ${plan} c CROSS JOIN translations t ON t.id = c.id CROSS JOIN translation_history h ON h.rowid = c.entry WHERE ${latest} = c.latest`;
  // a cell that the operation added held nothing, and stays as an empty one with its history
  const words = sql`CASE WHEN h.old_text IS NULL THEN ${account ? 0 : null} ELSE h.old_words END`;
  const results = await db.batch<{ undone: number; back: number }>([
    closing(part, isLast),
    ...(account
      ? [moveWords(db, account.ownerId, sql`SELECT COALESCE(SUM(COALESCE(${words}, 0) - COALESCE(t.words, 0)), 0) AS delta, 0 AS growth ${back}`, null)]
      : []),
    cellHistory(sql`${stamp} || c.entry`, by, `undo:${id}`, sql`COALESCE(h.old_text, '')`, back).on(db),
    sql`UPDATE translations SET text = b.text, state = b.state, mt = b.mt, words = b.words, updated_at = ${nowIso()}
      FROM (SELECT c.id, COALESCE(h.old_text, '') AS text, COALESCE(h.old_state, 'untranslated') AS state, COALESCE(h.old_mt, 0) AS mt, ${words} AS words
        FROM ${plan} c CROSS JOIN translation_history u ON u.id = ${stamp} || c.entry CROSS JOIN translation_history h ON h.rowid = c.entry) AS b
      WHERE translations.id = b.id`.on(db),
    // `back` counts what another request took back at the same time too: nobody changed that
    sql`SELECT (SELECT COUNT(*) FROM translation_history WHERE ${stamped(sql`id`, stamp)}) AS undone,
      (SELECT COUNT(*) FROM ${plan} c WHERE ${`undo:${id}`} =
        (SELECT x.operation_id FROM translation_history x WHERE x.translation_id = c.id ORDER BY x.rowid DESC LIMIT 1)) AS back`.on(db),
  ]);
  const counts = results[results.length - 1].results[0];
  kept += going.length - counts.back;
  if (account && counts.undone) {
    const { results: uncounted } = await sql`SELECT DISTINCT t.key_id AS id FROM translation_history h JOIN translations t ON t.id = h.translation_id
      WHERE ${stamped(sql`h.id`, stamp)} AND t.words IS NULL`.on(db).all<{ id: string }>();
    if (uncounted.length) await countTexts(db, account, uncounted.map((k) => k.id));
  }
  if (isLast) {
    // texts of strings that somebody deleted since
    const trashed = await sql`SELECT COUNT(DISTINCT h.translation_id) AS n FROM trashed_keys k JOIN trashed_history h ON h.key_id = k.id
      WHERE k.project_id = ${projectId} AND k.deleted_at >= ${createdAt} AND h.operation_id = ${id}`.on(db).first<{ n: number }>();
    kept += trashed?.n ?? 0;
  }
  return { undone: counts.undone, kept, next: isLast ? null : page[page.length - 1].at, restored: [] };
}

/** Hourly (the scheduled handler in index.ts): forgets operations that can no longer be taken back. */
export async function pruneOperations(db: D1Database, now = Date.now()): Promise<void> {
  const old = sql`created_at <= ${undoSince(now)}`;
  await db.batch([
    sql`DELETE FROM operation_steps WHERE operation_id IN (SELECT id FROM operations WHERE ${old})`.on(db),
    sql`DELETE FROM operations WHERE ${old}`.on(db),
  ]);
}
