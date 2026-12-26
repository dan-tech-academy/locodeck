import type { Actor } from "./auth.ts";
import {
  billingEnabled,
  checkWords,
  countWords,
  memberSeatSql,
  memberSuspended,
  hasText,
  wordsDeltaStatement,
  wordsLimitAborted,
  wordsLimitRefusal,
  type MemberSeat,
  type WordsAccount,
  type WordsCell,
  type WordsChange,
} from "./plans.ts";
import { tagStrings } from "./key-tags.ts";
import { FULL_ACCESS, readAccess } from "./permissions.ts";
import type { Access } from "./permissions.ts";
import type { Bindings } from "./types.ts";
import { sql, type Sql } from "./sql.ts";
import { err, nowIso, rowId, D1_LIST_CHUNK, listsThatFit } from "./util.ts";

// What the caller is in a project: its owner, a member of the owner's team working in it, or null
// for a project API key, which belongs to the project.
export type ProjectRole = "owner" | "member" | null;
// memory_fill and shares_memory are its settings of the translation memory (worker/memory/), and `checks` holds
// the severities chosen for it, as JSON (worker/findings.ts).
export type Project = {
  id: string;
  slug: string;
  name: string;
  owner_id: string;
  auto_mt: number;
  about: string;
  memory_fill: number;
  shares_memory: number;
  checks: string;
  role: ProjectRole;
  access: Access;
};
export type Language = { id: string; project_id: string; tag: string; name: string; is_base: number; checks: string; note: string };
export const LANGUAGE_COLUMNS = "id, project_id, tag, name, is_base, checks, note";
export type KeyRow = { id: string; project_id: string; namespace: string; key: string; description: string; max_length: number | null };

export const SEAT_SUSPENDED_MESSAGE =
  "Your access to this project is paused: its owner's plan has fewer seats than people on the team. Ask the owner to add a seat.";

/**
 * The project a request names, for the credential that makes it. A user reaches the projects they
 * own and those of an owner whose team they are on and who added them to it (worker/team.ts); for
 * anyone else the project does not exist (404). A member whose seat is suspended, because the
 * owner's plan has fewer seats than people on the team, gets 403 seat_suspended, unless
 * `allowSuspended` (leaving the project). The membership query runs only for a caller who is not the
 * owner, so an owner's requests cost what they did before teams. Whatever a member writes counts
 * against the owner's plan, as every write path charges project.owner_id.
 *
 * `access` is what the caller may do in it now (worker/permissions.ts): reading is for everyone who gets
 * the project, and a route that writes asks for the right it takes.
 */
export async function getProjectForActor(
  env: Bindings,
  actor: Actor,
  slug: string,
  options: { allowSuspended?: boolean } = {},
): Promise<Project> {
  const db = env.DB;
  const found = await db
    .prepare("SELECT id, slug, name, owner_id, auto_mt, about, memory_fill, shares_memory, checks FROM projects WHERE slug = ?")
    .bind(slug)
    .first<Omit<Project, "role" | "access">>();
  if (!found) throw err(404, "not_found", "Project not found");
  if (actor.type !== "user") {
    if (actor.projectId !== found.id) throw err(403, "forbidden", "API key does not belong to this project");
    return { ...found, role: null, access: actor.access };
  }
  if (found.owner_id === actor.userId) return { ...found, role: "owner", access: FULL_ACCESS };
  const member = await db
    .prepare(
      `SELECT pm.permission, pm.languages, ${memberSeatSql("tm", "a")}
       FROM project_members pm
       JOIN team_members tm ON tm.owner_id = ?1 AND tm.user_id = pm.user_id
       LEFT JOIN account_plans a ON a.user_id = tm.owner_id
       WHERE pm.project_id = ?2 AND pm.user_id = ?3`,
    )
    .bind(found.owner_id, found.id, actor.userId)
    .first<MemberSeat & { permission: string; languages: string | null }>();
  if (!member) throw err(404, "not_found", "Project not found");
  if (!options.allowSuspended && memberSuspended(member, billingEnabled(env))) {
    throw err(403, "seat_suspended", SEAT_SUSPENDED_MESSAGE);
  }
  return { ...found, role: "member", access: readAccess(member) };
}

// ---------- what members create: project API keys and webhooks ----------

// A project API key or a webhook records who created it (created_by). One the owner created, or one
// from before creators were recorded (NULL), always works. One a member of the owner's team created
// works only while that member could reach the project themselves (getProjectForActor): while they work
// in it and their seat is not suspended. Removing them from the project or the team, their leaving and a
// suspension pause it; nothing is deleted, so it works again once they have access again, and the
// owner or a member who may manage the project can delete it meanwhile.
//
// A key does at most what its creator may do in the project now (creatorRights), so a right that is
// taken from them is taken from their keys with the next request. A webhook only tells its URL what
// everyone in the project may read, so it is delivered to whatever its creator's right is.
export type CreatorAccess = "active" | "removed" | "suspended";

// SQL: the joins that find the creator's place in the project, for a query naming the row whose
// column `column` holds the creator `row` and its project `project` (with id and owner_id). With
// CREATOR_COLUMNS_SQL, and that column selected as created_by, they read a CreatorRow; nothing joins
// for a row the owner created, whose creator_ columns are NULL.
export const creatorJoinsSql = (row: string, project: string, column = "created_by"): string =>
  `LEFT JOIN project_members cpm ON cpm.project_id = ${project}.id AND cpm.user_id = ${row}.${column}
     AND ${row}.${column} <> ${project}.owner_id
   LEFT JOIN team_members ctm ON ctm.owner_id = ${project}.owner_id AND ctm.user_id = cpm.user_id
   LEFT JOIN account_plans cap ON cap.user_id = ctm.owner_id`;
export const CREATOR_COLUMNS_SQL = `ctm.user_id AS creator_member, cpm.permission AS creator_permission,
  cpm.languages AS creator_languages, ${memberSeatSql("ctm", "cap")}`;
export type CreatorRow = MemberSeat & {
  created_by: string | null;
  owner_id: string;
  creator_member: string | null;
  creator_permission: string | null;
  creator_languages: string | null;
};

// What someone is called where their id is still on record but their account is gone.
export const DELETED_ACCOUNT = "Deleted account";

// Who created a key or webhook, as a list shows it: the member, or null for the owner and for one
// from before creators were recorded. `creator_name` is the users row's name, joined by created_by;
// a member who has deleted their account since has none.
export function creatorView(row: { created_by: string | null; owner_id: string; creator_name: string | null }): {
  id: string;
  name: string;
} | null {
  if (row.created_by === null || row.created_by === row.owner_id) return null;
  return { id: row.created_by, name: row.creator_name ?? DELETED_ACCOUNT };
}

// Whether a key or webhook works now, from a CreatorRow; `enforced` is whether billing is on.
export function creatorAccess(row: CreatorRow, enforced: boolean): CreatorAccess {
  if (row.created_by === null || row.created_by === row.owner_id) return "active";
  if (row.creator_member === null) return "removed";
  return memberSuspended(row, enforced) ? "suspended" : "active";
}

// What the creator of a key may do in the project now, from a CreatorRow: everything for the owner and for
// a key from before creators were recorded. Someone who is out of the project has nothing but reading
// here, and creatorAccess says that their key does not work at all.
export function creatorRights(row: CreatorRow): Access {
  if (row.created_by === null || row.created_by === row.owner_id) return FULL_ACCESS;
  return readAccess({ permission: row.creator_permission ?? "view", languages: row.creator_languages });
}

// Renaming or deleting a project and managing its members are the owner's: a member gets 403.
// `action` completes "Only the project's owner can ...".
export function requireOwner(project: Project, action: string): void {
  if (project.role !== "owner") throw err(403, "forbidden", `Only the project's owner can ${action}`);
}

export async function getLanguage(db: D1Database, projectId: string, tag: string): Promise<Language> {
  const lang = await db
    .prepare(`SELECT ${LANGUAGE_COLUMNS} FROM languages WHERE project_id = ? AND tag = ?`)
    .bind(projectId, tag)
    .first<Language>();
  if (!lang) throw err(404, "not_found", `Language '${tag}' not found`);
  return lang;
}

/** The languages with these tags, each once and in their order; 404 names the first that the project has not. */
export async function getLanguages(db: D1Database, projectId: string, tags: string[]): Promise<Language[]> {
  const { results } = await db
    .prepare(`SELECT ${LANGUAGE_COLUMNS} FROM languages WHERE project_id = ?`)
    .bind(projectId)
    .all<Language>();
  // tags are told apart without regard to case, as in the database, and ASCII
  const byTag = new Map(results.map((l) => [l.tag.toLowerCase(), l]));
  return [
    ...new Set(
      tags.map((tag) => {
        const language = byTag.get(tag.toLowerCase());
        if (!language) throw err(404, "not_found", `Language '${tag}' not found`);
        return language;
      }),
    ),
  ];
}

export async function getBaseLanguage(db: D1Database, projectId: string): Promise<Language> {
  const lang = await db
    .prepare(`SELECT ${LANGUAGE_COLUMNS} FROM languages WHERE project_id = ? AND is_base = 1`)
    .bind(projectId)
    .first<Language>();
  if (!lang) throw err(409, "conflict", "Project has no base language");
  return lang;
}

export async function getKey(
  db: D1Database,
  projectId: string,
  namespace: string,
  key: string,
): Promise<KeyRow | null> {
  return db
    .prepare(
      "SELECT id, project_id, namespace, key, description, max_length FROM keys WHERE project_id = ? AND namespace = ? AND key = ?",
    )
    .bind(projectId, namespace, key)
    .first<KeyRow>();
}

// `tag` is the language's tag, whose word boundaries count the words of `text` while billing is on. `by` is who
// wrote this one, where that is not who wrote the others, and with `onlyMissing` it fills an empty cell alone.
// `context` is what AI read for the text (worker/context/gather.ts), for its history.
export type TranslationWrite = {
  keyId: string;
  languageId: string;
  tag: string;
  text: string;
  state?: string;
  mt: number;
  by?: HistoryActor;
  onlyMissing?: boolean;
  context?: string;
};
// kept: a write that only fills empty cells found a text and left it. skipped: the key does not exist
// and the write creates none.
export type WriteOutcome = "inserted" | "updated" | "unchanged" | "kept" | "skipped";

// The state a written cell gets, worked out in SQL from the row as it is when the write runs. When
// the caller gives no state, an unchanged text keeps its state (re-imports must not wipe review
// approvals) and a changed one needs review again: translated. Empty text is always untranslated.
// `text` and `state` are the row's columns; the other arguments are parameters.
const nextState = (newText: string, givenState: string, text: string, state: string) =>
  `CASE WHEN ${newText} = '' THEN 'untranslated' WHEN ${givenState} IS NOT NULL THEN ${givenState}
   WHEN ${text} = ${newText} THEN ${state} ELSE 'translated' END`;

// Whether a write may change a row that holds `text` when it runs: any row, or with `onlyMissing` (1)
// only one that is still empty, so a translation someone saved since the read stays.
const mayChange = (onlyMissing: string, text: string) => `(${onlyMissing} = 0 OR ${text} = '')`;

// A cell that was missing when the write was planned. Another request may have saved it since, or moved
// its key to the trash: then nothing is written, as the text would belong to no string.
// Every statement that sets a text sets its words (?8) too: the count while billing is on, else
// NULL, so a count from an earlier text never outlives it.
const INSERT_CELL = `INSERT INTO translations (id, key_id, language_id, text, state, mt, updated_at, words)
  SELECT ?1, ?2, ?3, ?4, CASE WHEN ?4 = '' THEN 'untranslated' ELSE COALESCE(?5, 'translated') END, ?6, ?7, ?8
  WHERE EXISTS (SELECT 1 FROM keys WHERE id = ?2)
  ON CONFLICT (key_id, language_id) DO NOTHING`;
// The history of the cell, written before the update below so that it holds what the update replaces: the
// row this write inserted (?2, nothing before it), or a row it is about to change.
const RECORD_CELL = `INSERT INTO translation_history
    (id, translation_id, old_text, new_text, actor_type, actor_id, actor_name, operation_id, old_state, old_mt, old_words, context)
  SELECT ?1, t.id, CASE WHEN t.id = ?2 THEN NULL ELSE t.text END, ?3, ?4, ?5, ?6, ?11,
    CASE WHEN t.id = ?2 THEN NULL ELSE t.state END, CASE WHEN t.id = ?2 THEN NULL ELSE t.mt END, CASE WHEN t.id = ?2 THEN NULL ELSE t.words END, ?12
  FROM translations t
  WHERE t.key_id = ?7 AND t.language_id = ?8
    AND (t.id = ?2 OR (${mayChange("?10", "t.text")} AND (t.text <> ?3 OR t.state <> ${nextState("?3", "?9", "t.text", "t.state")})))`;
// A row this write did not insert, when the write changes it.
const UPDATE_CELL = `UPDATE translations SET text = ?1, words = ?8, state = ${nextState("?1", "?2", "text", "state")}, mt = ?3, updated_at = ?4
  WHERE key_id = ?5 AND language_id = ?6 AND id <> ?7 AND ${mayChange("?9", "text")}
    AND (text <> ?1 OR state <> ${nextState("?1", "?2", "text", "state")})`;

// These three with their values, in the order they run. `id` is the row that the first one inserts,
// `state` the one that the caller gives, and `fills` is 1 when only an empty cell may change.
type Cell = { keyId: string; languageId: string; text: string; mt: number; context?: string };
const insertCell = (db: D1Database, id: string, it: Cell, state: string | null, now: string, words: number | null) =>
  db.prepare(INSERT_CELL).bind(id, it.keyId, it.languageId, it.text, state, it.mt, now, words);
const recordCell = (db: D1Database, id: string, it: Cell, by: HistoryActor, state: string | null, fills: 0 | 1, part?: OperationPart) =>
  db
    .prepare(RECORD_CELL)
    .bind(`${part?.stamp ?? ""}${rowId()}`, id, it.text, by.actorType, by.actorId, by.actorName, it.keyId, it.languageId, state, fills, part?.id ?? null, it.context ?? null);
const updateCell = (db: D1Database, id: string, it: Cell, state: string | null, now: string, words: number | null, fills: 0 | 1) =>
  db.prepare(UPDATE_CELL).bind(it.text, state, it.mt, now, it.keyId, it.languageId, id, words, fills);

// What of an action on many strings (worker/operations.ts) one write is: the history entries it makes are the
// operation's, and their ids start with the write's stamp.
export type OperationPart = { id: string; stamp: string };

/**
 * Stores translations that nobody typed, each cell once, with their history in one transaction, and each only
 * where the cell is missing or empty when it runs: a text that a person saved meanwhile stays. With `baseId`, the
 * base language, each cell comes with the base text that it was made from, and one whose base text is another by
 * then, or gone, is not filled: nobody would see that its translation is of an old text. `by` is AI, whose
 * texts are marked as such, or the translation memory. It reads nothing before, and returns for each cell
 * whether it was filled. The memory can fill thousands of cells at once, so they go in lists.
 *
 * With an `owner` (billing on), each cell comes with the words of its text, and the owner's total moves by
 * the words of the cells that are filled. When that would take the total past `allowed` (null: unlimited),
 * nothing is stored and the error is one that wordsLimitAborted knows.
 */
export async function fillCells(
  db: D1Database,
  cells: { keyId: string; languageId: string; text: string; words: number | null; context?: string; source?: string }[],
  by: HistoryActor,
  owner: { id: string; allowed: number | null } | null,
  baseId: string | null = null,
): Promise<boolean[]> {
  if (!cells.length) return [];
  const field = (n: number) => sql`json_extract(j.value, ${`$[${n}]`})`;
  const isOfNow = baseId ? hasText(field(1), baseId, field(7)) : sql`true`;
  const statements = listsThatFit(cells, ({ text, context = "", source = "" }) => text.length + context.length + source.length).flatMap((list) => {
    const from = sql`FROM json_each(${JSON.stringify(list.map((it) => [rowId(), it.keyId, it.languageId, it.text, it.words, rowId(), it.context ?? null, it.source ?? null]))}) j`;
    const counted = list.map((it): WordsCell => [it.keyId, it.languageId, it.words ?? 0, 1, 0, 1, it.source]);
    // as in RECORD_CELL: the row this write inserts has nothing before it
    const record = (before: Sql, row: Sql) => sql`INSERT INTO translation_history
        (id, translation_id, old_text, new_text, actor_type, actor_id, actor_name, context, old_state, old_mt, old_words)
      SELECT ${field(5)}, t.id, ${before}, ${field(3)}, ${by.actorType}, ${by.actorId}, ${by.actorName}, ${field(6)}, ${row}`;
    return [
      ...(owner ? [wordsDeltaStatement(db, owner.id, counted, owner.allowed, baseId)] : []),
      sql`${record(sql`t.text`, sql`t.state, t.mt, t.words`)} ${from}
        CROSS JOIN translations t ON t.key_id = ${field(1)} AND t.language_id = ${field(2)} WHERE t.text = '' AND ${isOfNow}`.on(db),
      sql`INSERT INTO translations (id, key_id, language_id, text, state, mt, updated_at, words)
        SELECT ${field(0)}, k.id, ${field(2)}, ${field(3)}, 'translated', ${by.actorType === MACHINE.actorType ? 1 : 0}, ${nowIso()}, ${field(4)}
        ${from} CROSS JOIN keys k ON k.id = ${field(1)} WHERE ${isOfNow}
        ON CONFLICT (key_id, language_id) DO UPDATE SET text = excluded.text, state = excluded.state, mt = excluded.mt,
          updated_at = excluded.updated_at, words = excluded.words WHERE translations.text = ''
        RETURNING key_id, language_id`.on(db),
      sql`${record(sql`NULL`, sql`NULL, NULL, NULL`)} ${from} CROSS JOIN translations t ON t.id = ${field(0)}`.on(db),
    ];
  });
  const results = await db.batch<{ key_id: string; language_id: string }>(statements);
  const filled = new Set(results.flatMap(({ results }) => (results ?? []).map((row) => `${row.key_id}\n${row.language_id}`)));
  return cells.map(({ keyId, languageId }) => filled.has(`${keyId}\n${languageId}`));
}

type TranslationPlan = {
  statements: D1PreparedStatement[];
  // what the read says will happen to each item
  expected: WriteOutcome[];
  // what happened to each item, from the batch results of `statements`
  outcomes(results: D1Result[]): WriteOutcome[];
  // the error to throw for a batch holding `statements` that failed with `e`: 402 plan_limit when
  // the words guard aborted it, else `e` itself
  failure(e: unknown): Promise<unknown>;
};

/**
 * Plans an idempotent upsert of translations in any number of languages, with history for every
 * insert and update. Items name each key and language once; the reads take one query per 500 keys.
 * What the read finds only decides which statements to send: whether a cell is inserted or updated,
 * its state and the old text its history keeps are decided in SQL when the statements run, so a
 * cell another request saves in between is updated, not inserted twice. A cell the read finds
 * unchanged gets no statement, as if this write had run before the other one.
 *
 * With an account (billing on), every cell written stores the words of its text (for a text the read
 * finds unchanged, its stored count). A write that,
 * estimated from the read, lengthens its texts and would take the account over its plan's limit is
 * refused before anything is sent (402 plan_limit), and the batch starts with the statement that
 * moves the account's total by the exact difference the cells make when they run, and aborts the
 * batch when a write that lengthens its texts would pass the limit. A write that shortens, clears or
 * keeps its texts' words always passes. Without one (billing off), no words are counted: the cells
 * store NULL.
 *
 * With `onlyMissing`, the write fills cells that are missing or empty and keeps every other text. That
 * too is decided when the statements run, for the words as well, and so is whether the key is still there:
 * nothing is written for one that is in the trash by then.
 */
async function planTranslationWrites(
  db: D1Database,
  items: TranslationWrite[],
  by: HistoryActor,
  account: WordsAccount | null,
  onlyMissing = false,
  part?: OperationPart,
): Promise<TranslationPlan> {
  const pair = (keyId: string, languageId: string) => `${keyId}\n${languageId}`;
  const languageIds = JSON.stringify([...new Set(items.map((it) => it.languageId))]);
  const keyIds = [...new Set(items.map((it) => it.keyId))];
  const existingByPair = new Map<string, { text: string; state: string; words: number | null }>();
  for (let i = 0; i < keyIds.length; i += D1_LIST_CHUNK) {
    const chunk = keyIds.slice(i, i + D1_LIST_CHUNK);
    const rows = await db
      .prepare(
        `SELECT key_id, language_id, text, state, words FROM translations
         WHERE key_id IN (SELECT value FROM json_each(?)) AND language_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(chunk), languageIds)
      .all<{ key_id: string; language_id: string; text: string; state: string; words: number | null }>();
    for (const r of rows.results ?? []) existingByPair.set(pair(r.key_id, r.language_id), r);
  }

  const now = nowIso();
  const cellStatements: D1PreparedStatement[] = [];
  const fillsOnly = (it: TranslationWrite) => onlyMissing || it.onlyMissing === true;
  // per item: the index of its insert (-1 when the cell existed) and of its update in
  // cellStatements, or what the read already decided
  const written: ({ insertAt: number; updateAt: number } | "unchanged" | "kept")[] = [];
  // the words of the cells this write changes, and the change to the words it expects
  const cells: WordsCell[] = [];
  const change: WordsChange = { delta: 0, growth: 0 };
  for (const it of items) {
    const given = it.state ?? null;
    const fills = fillsOnly(it) ? 1 : 0;
    const existing = existingByPair.get(pair(it.keyId, it.languageId));
    if (existing) {
      const state = it.text === "" ? "untranslated" : (given ?? (existing.text === it.text ? existing.state : "translated"));
      if (existing.text === it.text && existing.state === state) {
        written.push("unchanged");
        continue;
      }
      if (fills && existing.text !== "") {
        written.push("kept");
        continue;
      }
    }
    let words: number | null = null;
    if (account) {
      // a text the read finds unchanged keeps its stored count, so a change of state alone neither
      // grows the texts nor moves the total, even if a newer runtime would count the same text
      // differently
      words = existing && existing.text === it.text && existing.words !== null ? existing.words : countWords(it.text, it.tag);
      // the old text's words: its stored count, or for a row never counted, counted from its text
      const found = existing ? (existing.words ?? countWords(existing.text, it.tag)) : 0;
      cells.push([it.keyId, it.languageId, words, existing ? 0 : 1, found, fills]);
      // a row whose words were never counted is not part of the total: the new words count in full
      change.delta += words - (existing?.words ?? 0);
      change.growth += words - found;
    }
    // the id this write gives a cell it inserts; for a cell that existed it matches no row
    const id = existing ? "" : rowId();
    let insertAt = -1;
    if (!existing) {
      insertAt = cellStatements.length;
      cellStatements.push(insertCell(db, id, it, given, now, words));
    }
    cellStatements.push(recordCell(db, id, it, it.by ?? by, given, fills, part));
    written.push({ insertAt, updateAt: cellStatements.length });
    cellStatements.push(updateCell(db, id, it, given, now, words, fills));
  }

  const counter: D1PreparedStatement[] = [];
  if (account && cells.length) {
    const allowed = await checkWords(db, account, change);
    counter.push(wordsDeltaStatement(db, account.ownerId, cells, allowed));
  }
  const offset = counter.length;
  const changed = (res: D1Result | undefined) => (res?.meta?.changes ?? 0) > 0;
  return {
    statements: [...counter, ...cellStatements],
    expected: written.map((w) => (typeof w === "string" ? w : w.insertAt >= 0 ? "inserted" : "updated")),
    outcomes: (results) =>
      written.map((w, i) => {
        if (typeof w === "string") return w;
        if (w.insertAt >= 0 && changed(results[offset + w.insertAt])) return "inserted";
        if (changed(results[offset + w.updateAt])) return "updated";
        // another request saved the cell since the read
        return fillsOnly(items[i]) ? "kept" : "unchanged";
      }),
    failure: async (e) => (account && counter.length && wordsLimitAborted(e) ? wordsLimitRefusal(db, account, cells) : e),
  };
}

// Runs a write's batch; a batch the words guard aborted wrote nothing and is refused with 402.
async function runBatch(db: D1Database, statements: D1PreparedStatement[], plan: TranslationPlan): Promise<D1Result[]> {
  if (!statements.length) return [];
  try {
    return await db.batch(statements);
  } catch (e) {
    throw await plan.failure(e);
  }
}

// The texts of these keys in a language, by key. The model takes seconds to translate a text, and one that
// was changed or deleted meanwhile must not get the translation of the old one.
export async function currentTexts(db: D1Database, languageId: string, keyIds: string[]): Promise<Map<string, string>> {
  const { results } = await db
    .prepare("SELECT key_id, text FROM translations WHERE language_id = ? AND key_id IN (SELECT value FROM json_each(?))")
    .bind(languageId, JSON.stringify(keyIds))
    .all<{ key_id: string; text: string }>();
  return new Map(results.map((t) => [t.key_id, t.text]));
}

/**
 * Idempotent bulk upsert of translations in any number of languages, in one transaction. Returns
 * what happened to each item, in order. Records history for inserts and updates. `account` is the
 * project owner's words account (wordsAccount), null when billing is off. With `onlyMissing` it fills
 * cells that are missing or empty, and keeps every other text. As part of an operation, `record` stores
 * the operation at the end of the transaction.
 */
export async function upsertTranslations(
  db: D1Database,
  items: TranslationWrite[],
  by: HistoryActor,
  account: WordsAccount | null = null,
  { onlyMissing = false, operation }: { onlyMissing?: boolean; operation?: OperationPart & { record: D1PreparedStatement } } = {},
): Promise<WriteOutcome[]> {
  const plan = await planTranslationWrites(db, items, by, account, onlyMissing, operation);
  const statements = plan.statements.length && operation ? [...plan.statements, operation.record] : plan.statements;
  return plan.outcomes(await runBatch(db, statements, plan));
}

// `tag` is the language's tag, whose word boundaries count the words of `text` while billing is on.
// `description` goes to the key when it has none; one that is there stays. `maxLength` takes the place of the
// limit that the key has, unless only what is missing is written.
export type CellWrite = { namespace: string; key: string; languageId: string; tag: string; text: string; mt: number; description?: string; maxLength?: number };
export type CellWriteResult = {
  // what happened to each cell, in order
  outcomes: WriteOutcome[];
  // key IDs by JSON.stringify([namespace, key])
  keyIds: Map<string, string>;
  // the keys this write created, by JSON.stringify([namespace, key])
  created: Set<string>;
  // how many keys that existed got a description or another limit
  described: number;
};

// How a write of cells differs from a plain upsert.
export type CellWriteOptions = {
  // fill cells that are missing or empty, and keep every other text
  onlyMissing?: boolean;
  // false: pass over cells whose key does not exist, instead of creating it
  createKeys?: boolean;
  // write nothing, and answer what would happen
  dryRun?: boolean;
  // for the keys that the write creates
  tags?: string[];
};

const keyName = (namespace: string, key: string) => JSON.stringify([namespace, key]);

// Descriptions for keys that have none when the statement runs, bound as one JSON array of [key id,
// description]: 250 of at most 1000 characters stay below D1's 2 MB, however JSON escapes them.
const DESCRIBE_CHUNK = 250;
const DESCRIBE_KEYS = `UPDATE keys SET description = json_extract(j.value, '$[1]') FROM json_each(?) j
  WHERE keys.id = json_extract(j.value, '$[0]') AND keys.description = ''`;

// Limits for keys, bound in the same way
const LIMIT_KEYS = `UPDATE keys SET max_length = json_extract(j.value, '$[1]') FROM json_each(?1) j
  WHERE keys.id = json_extract(j.value, '$[0]') AND (keys.max_length IS NULL OR NOT ?2)`;

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Whether a statement failed because a string already has the name it gives one.
export const nameTaken = (e: unknown): boolean => /UNIQUE constraint failed: keys\./.test(messageOf(e));

// Fails, and with it its batch, when one of these keys (a JSON array of IDs) is gone, by adding a key of no
// project. Without this a write would lose the texts of a key that is moved to the trash meanwhile.
const KEYS_STAY = `INSERT INTO keys (id, project_id, namespace, key) SELECT '', NULL, '', ''
  WHERE EXISTS (SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (SELECT 1 FROM keys k WHERE k.id = j.value))`;
const keyGone = (e: unknown): boolean => /NOT NULL constraint failed: keys\.project_id/.test(messageOf(e));

/**
 * Upserts translations of keys named by namespace and key, and creates the keys that do not exist.
 * The keys, the translations and their history go out in one batch, which D1 runs as one
 * transaction: the write happens in full or not at all. When another request creates one of the
 * keys first, or moves one to the trash, the transaction fails and the write is planned again from a
 * fresh read; after three such failures in a row it gives up with 409. `account` is the project
 * owner's words account (wordsAccount), null when billing is off: with one, a write that would take
 * it over its plan's words is refused with 402 plan_limit and writes nothing, also when other
 * requests add words at the same time. A dry run is refused the same way when the write would be.
 */
export async function writeCells(
  db: D1Database,
  projectId: string,
  cells: CellWrite[],
  by: HistoryActor,
  account: WordsAccount | null = null,
  options: CellWriteOptions = {},
): Promise<CellWriteResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await writeCellsOnce(db, projectId, cells, by, account, options);
    } catch (e) {
      if (!nameTaken(e) && !keyGone(e)) throw e;
      if (attempt === 3) {
        throw err(409, "conflict", "Other requests kept creating or deleting the same keys meanwhile; nothing was written. Send the request again.");
      }
    }
  }
}

async function writeCellsOnce(
  db: D1Database,
  projectId: string,
  cells: CellWrite[],
  by: HistoryActor,
  account: WordsAccount | null,
  { onlyMissing = false, createKeys = true, dryRun = false, tags = [] }: CellWriteOptions,
): Promise<CellWriteResult> {
  const names = [...new Map(cells.map((c) => [keyName(c.namespace, c.key), [c.namespace, c.key]])).values()];
  const descriptions = new Map(cells.flatMap((c) => (c.description ? [[keyName(c.namespace, c.key), c.description] as const] : [])));
  const limits = new Map(cells.flatMap((c) => (c.maxLength ? [[keyName(c.namespace, c.key), c.maxLength] as const] : [])));
  const keyIds = new Map<string, string>();
  const toDescribe: [string, string][] = [];
  const toLimit: [string, number][] = [];
  for (let i = 0; i < names.length; i += D1_LIST_CHUNK) {
    const rows = await db
      .prepare(
        // CROSS JOIN looks each name up; without it SQLite may compare every key of the project with every name
        `SELECT k.id, k.namespace, k.key, k.description = '' AS bare, k.max_length FROM json_each(?) j
         CROSS JOIN keys k ON k.project_id = ? AND k.namespace = json_extract(j.value, '$[0]') AND k.key = json_extract(j.value, '$[1]')`,
      )
      .bind(JSON.stringify(names.slice(i, i + D1_LIST_CHUNK)), projectId)
      .all<{ id: string; namespace: string; key: string; bare: number; max_length: number | null }>();
    for (const r of rows.results ?? []) {
      const name = keyName(r.namespace, r.key);
      keyIds.set(name, r.id);
      const description = descriptions.get(name);
      if (r.bare && description) toDescribe.push([r.id, description]);
      const limit = limits.get(name);
      if (limit && limit !== r.max_length && (r.max_length === null || !onlyMissing)) toLimit.push([r.id, limit]);
    }
  }
  const known = [...keyIds.values()];
  const created = new Set<string>();
  const keyWrites: D1PreparedStatement[] = [];
  for (const [namespace, key] of names) {
    const name = keyName(namespace, key);
    if (keyIds.has(name) || !createKeys) continue;
    const id = rowId();
    keyIds.set(name, id);
    created.add(name);
    keyWrites.push(
      db
        .prepare("INSERT INTO keys (id, project_id, namespace, key, description, max_length) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, projectId, namespace, key, descriptions.get(name) ?? "", limits.get(name) ?? null),
    );
  }
  if (created.size && tags.length) keyWrites.push(tagStrings([...created].map((name) => keyIds.get(name)!), tags).on(db));
  for (let i = 0; i < toDescribe.length; i += DESCRIBE_CHUNK) {
    keyWrites.push(db.prepare(DESCRIBE_KEYS).bind(JSON.stringify(toDescribe.slice(i, i + DESCRIBE_CHUNK))));
  }
  if (toLimit.length) keyWrites.push(db.prepare(LIMIT_KEYS).bind(JSON.stringify(toLimit), onlyMissing ? 1 : 0));
  // the key of each cell; undefined for one that does not exist and is not created
  const ids = cells.map((c) => keyIds.get(keyName(c.namespace, c.key)));
  const plan = await planTranslationWrites(
    db,
    cells.flatMap((c, i) => {
      const keyId = ids[i];
      return keyId === undefined ? [] : [{ keyId, languageId: c.languageId, tag: c.tag, text: c.text, mt: c.mt }];
    }),
    by,
    account,
    onlyMissing,
  );
  if (plan.statements.length && known.length) keyWrites.push(db.prepare(KEYS_STAY).bind(JSON.stringify(known)));
  const outcomes = dryRun ? plan.expected : plan.outcomes((await runBatch(db, [...keyWrites, ...plan.statements], plan)).slice(keyWrites.length));
  let next = 0;
  return { outcomes: ids.map((id) => (id === undefined ? "skipped" : outcomes[next++])), keyIds, created, described: new Set([...toDescribe, ...toLimit].map(([id]) => id)).size };
}

export function countOutcomes(outcomes: WriteOutcome[]): Record<WriteOutcome, number> {
  const counts = { inserted: 0, updated: 0, unchanged: 0, kept: 0, skipped: 0 };
  for (const o of outcomes) counts[o]++;
  return counts;
}

/**
 * Idempotent bulk upsert of translations for one language.
 * Returns counts: inserted, updated, unchanged. Records history for inserts/updates.
 */
export async function bulkUpsertTranslations(
  db: D1Database,
  language: { id: string; tag: string },
  items: { keyId: string; text: string; state?: string; mt: number }[],
  by: HistoryActor,
  account: WordsAccount | null = null,
): Promise<{ inserted: number; updated: number; unchanged: number }> {
  const writes = items.map((it) => ({ ...it, languageId: language.id, tag: language.tag }));
  const { inserted, updated, unchanged } = countOutcomes(await upsertTranslations(db, writes, by, account));
  return { inserted, updated, unchanged };
}

// Who a history entry names. A connected app acts for its user, but history records the app (its
// client ID, and its name as it was then), so its edits can be told apart from the user's own.
export type HistoryActor = { actorType: string; actorId: string | null; actorName: string | null };

export const MACHINE: HistoryActor = { actorType: "machine", actorId: null, actorName: null };
// the translation memory, which fills a text that was approved elsewhere (worker/memory/fill.ts)
export const MEMORY: HistoryActor = { actorType: "memory", actorId: null, actorName: null };

export function actorLabel(actor: Actor | null): HistoryActor {
  if (!actor) return { actorType: "user", actorId: null, actorName: null };
  if (actor.type === "user") {
    if (actor.oauthClientId) {
      return { actorType: "oauth_app", actorId: actor.oauthClientId, actorName: actor.oauthClientName ?? null };
    }
    return { actorType: "user", actorId: actor.userId, actorName: null };
  }
  return { actorType: "api_key", actorId: actor.apiKeyId, actorName: null };
}

/**
 * Who did something, for the answer to `reader`. Project keys can stand in a public page, so only people
 * who work in the project see the names of the others. `user_name` is the name of the account now.
 */
export function actorView(row: { actor_type: string; actor_id: string | null; actor_name: string | null; user_name: string | null }, reader: Actor) {
  if (row.actor_type !== "user") return { type: row.actor_type, name: row.actor_name };
  return { type: row.actor_type, name: reader.type === "user" && row.actor_id ? (row.user_name ?? DELETED_ACCOUNT) : null };
}
