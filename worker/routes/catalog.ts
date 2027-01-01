import { Hono } from "hono";
import { requireScope, hasScope } from "../auth.ts";
import {
  getProjectForActor,
  getLanguage,
  getLanguages,
  getKey,
  bulkUpsertTranslations,
  writeCells,
  countOutcomes,
  actorLabel,
  nameTaken,
  DELETED_ACCOUNT,
  LANGUAGE_COLUMNS,
  type Language,
  type Project,
} from "../core.ts";
import { fireWebhooks, fireWebhookEvents } from "../webhooks.ts";
import { autoTranslate, fillFromMemory, fillGapsOf, findGaps } from "../auto-translate.ts";
import { commentCounts, commentsByLanguage, commentsColumn, commentsFilter, forgetCommentsIn } from "../comments.ts";
import { forgetLanguage, noteFormerNames } from "../deletion.ts";
import { after, checkSearch, keysWhere, parseStates, validState } from "../filters.ts";
import { noteTranslated } from "../guide-emails.ts";
import { validateIcu } from "../icu.ts";
import { TAGS_COLUMN, checkTagRoom, parseTagFilter, replaceTags, tagStrings, tagsField } from "../key-tags.ts";
import { Checker, checksField, chosenSeverities, codeField, type Listed } from "../findings.ts";
import { getBaseLanguage } from "../core.ts";
import { chargeWork, workUnits } from "../limits.ts";
import type { MemoryScope } from "../memory/find.ts";
import { memoryScope } from "../memory/scope.ts";
import { ROWS_PER_TEXT, cellHistory, deleteStrings, openOperation } from "../operations.ts";
import { may, mayWrite, requireLanguage, requirePermission, requireStringsExist } from "../permissions.ts";
import { releaseWords, wordsAccount } from "../plans.ts";
import { raw, sql } from "../sql.ts";
import { forgetGlossaryLanguage } from "./glossary.ts";
import type { Bindings, Variables } from "../types.ts";
import {
  err,
  json,
  jsonObject,
  reqString,
  optString,
  uuid,
  rowId,
  nowIso,
  checkLangTag,
  checkKey,
  limitParam,
  encodeKeyCursor,
  decodeKeyCursor,
  ApiError,
  D1_LIST_CHUNK,
  MAX_KEY_LENGTH,
} from "../util.ts";

export const catalogRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }) {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as import("../auth.ts").Actor;
}

// The origin the dashboard is served from, for the upgrade link of a plan_limit error.
const originOf = (c: { req: { url: string } }) => new URL(c.req.url).origin;

type Named = { namespace: string; key: string };
// Where a list in the order of namespace and name goes on after `read` of its rows, null when these are all.
const cursorAfter = (rows: Named[], read: number): string | null => (rows.length > read ? encodeKeyCursor(rows[read - 1].namespace, rows[read - 1].key) : null);

// A page of such a list, from rows read with one more than fit on it.
const pageOf = <T extends Named>(rows: T[], limit: number): { page: T[]; next_cursor: string | null } => ({ page: rows.slice(0, limit), next_cursor: cursorAfter(rows, limit) });

// The cursor of a request, as a condition on `keys k`.
function afterCursor(url: URL) {
  const cursor = url.searchParams.get("cursor");
  return after(cursor ? decodeKeyCursor(cursor) : null);
}

// TAGS_COLUMN as an array
const tagsOf = (row: { tags: string }): string[] => JSON.parse(row.tags);

// ---------- languages ----------

catalogRoutes.get("/:slug/languages", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const rows = await c.env.DB
    .prepare("SELECT tag, name, is_base, checks, note, created_at FROM languages WHERE project_id = ? ORDER BY is_base DESC, tag ASC")
    .bind(project.id)
    .all<{ tag: string; name: string; is_base: number; checks: string; note: string; created_at: string }>();
  return json({ data: (rows.results ?? []).map((l) => ({ ...l, is_base: l.is_base === 1, checks: chosenSeverities(l) })) });
});

catalogRoutes.post("/:slug/languages", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "manage");
  const body = await c.req.json().catch(() => ({}));
  const tag = reqString(body, "tag", 20);
  checkLangTag(tag);
  const name = optString(body, "name", 100) || tag;

  const existing = await c.env.DB
    .prepare("SELECT id FROM languages WHERE project_id = ? AND tag = ?")
    .bind(project.id, tag)
    .first();
  if (existing) throw err(409, "conflict", `Language '${tag}' already exists`);

  const count = await c.env.DB
    .prepare("SELECT COUNT(*) AS n FROM languages WHERE project_id = ?")
    .bind(project.id)
    .first<{ n: number }>();
  const isBase = (count?.n ?? 0) === 0 ? 1 : 0;

  const id = uuid();
  await c.env.DB
    .prepare("INSERT INTO languages (id, project_id, tag, name, is_base) VALUES (?, ?, ?, ?, ?)")
    .bind(id, project.id, tag, name, isBase)
    .run();
  return json({ id, tag, name, is_base: isBase === 1, note: "" }, 201);
});

catalogRoutes.patch("/:slug/languages/:tag", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "manage");
  const lang = await getLanguage(c.env.DB, project.id, c.req.param("tag"));
  const body = await c.req.json().catch(() => ({}));
  const name = optString(body, "name", 100);
  const makeBase = body["is_base"] === true;
  // the severities of the checks in this language, over those of the project
  const checks = checksField(body);
  // what a translator into it has to know, such as how to speak to people; "" takes it away
  const note = body["note"] === undefined ? undefined : optString(body, "note", 500).trim();

  const stmts = [];
  if (name) {
    stmts.push(c.env.DB.prepare("UPDATE languages SET name = ? WHERE id = ?").bind(name, lang.id));
  }
  if (makeBase) {
    stmts.push(c.env.DB.prepare("UPDATE languages SET is_base = 0 WHERE project_id = ?").bind(project.id));
    stmts.push(c.env.DB.prepare("UPDATE languages SET is_base = 1 WHERE id = ?").bind(lang.id));
  }
  if (checks !== undefined) stmts.push(c.env.DB.prepare("UPDATE languages SET checks = json_patch(checks, ?) WHERE id = ?").bind(checks, lang.id));
  if (note !== undefined) stmts.push(c.env.DB.prepare("UPDATE languages SET note = ? WHERE id = ?").bind(note, lang.id));
  if (stmts.length === 0) throw err(400, "validation", "Nothing to update (supported: name, is_base, checks, note)");
  await c.env.DB.batch(stmts);
  return json({ ok: true });
});

catalogRoutes.delete("/:slug/languages/:tag", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "manage");
  const lang = await getLanguage(c.env.DB, project.id, c.req.param("tag"));
  if (lang.is_base) throw err(409, "conflict", "Cannot delete the base language");
  await c.env.DB.batch([
    // while the translations and their history are there
    noteTranslated(project.id).on(c.env.DB),
    // the words of the language's translations come off the owner's total in the same transaction
    ...releaseWords(c.env.DB, wordsAccount(c.env, project, originOf(c)), { languageId: lang.id }),
    c.env.DB
      .prepare(
        "DELETE FROM translation_history WHERE translation_id IN (SELECT id FROM translations WHERE language_id = ?)",
      )
      .bind(lang.id),
    c.env.DB.prepare("DELETE FROM translations WHERE language_id = ?").bind(lang.id),
    ...forgetLanguage(c.env.DB, lang),
    ...forgetCommentsIn(c.env.DB, lang),
    ...forgetGlossaryLanguage(c.env.DB, lang),
    c.env.DB.prepare("DELETE FROM languages WHERE id = ?").bind(lang.id),
  ]);
  return json({ ok: true });
});

// ---------- keys ----------

catalogRoutes.get("/:slug/keys", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const limit = limitParam(url);
  const where = keysWhere(project.id, {
    namespace: url.searchParams.get("namespace"),
    q: url.searchParams.get("q"),
    tag: parseTagFilter(url.searchParams.get("tag")),
    comments: commentsFilter(a, url.searchParams.get("comments")),
  });
  const { results } = await sql`SELECT k.id, k.namespace, k.key, k.description, k.max_length, k.created_at, ${TAGS_COLUMN} AS tags${commentsColumn(a)}
    FROM keys k WHERE ${afterCursor(url)} AND ${where} ORDER BY k.namespace, k.key LIMIT ${limit + 1}`
    .on(c.env.DB)
    .all<{ id: string; namespace: string; key: string; description: string; max_length: number | null; created_at: string; tags: string }>();
  const { page, next_cursor } = pageOf(results, limit);
  return json({ data: page.map((k) => ({ ...k, tags: tagsOf(k) })), next_cursor });
});

// The most characters a text of the string may have, null for no limit; undefined when the request says nothing.
// A longer text is stored all the same: the checks find it (too_long).
const MAX_TEXT_LENGTH = 100_000;
function maxLengthField(body: Record<string, unknown>): number | null | undefined {
  const value = body.max_length;
  if (value === undefined || value === null) return value;
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_TEXT_LENGTH) return value;
  throw err(400, "validation", `max_length must be a whole number from 1 to ${MAX_TEXT_LENGTH}, or null for no limit`, { field: "max_length" });
}

catalogRoutes.post("/:slug/keys", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const body = await c.req.json().catch(() => ({}));
  const key = reqString(body, "key", 500);
  checkKey(key);
  const namespace = optString(body, "namespace", 200) || "default";
  const description = optString(body, "description", 1000);

  const maxLength = maxLengthField(body) ?? null;
  const tags = tagsField(body) ?? [];

  const taken = () => err(409, "conflict", `Key '${key}' already exists in namespace '${namespace}'`);
  if (await getKey(c.env.DB, project.id, namespace, key)) throw taken();
  await checkTagRoom(c.env.DB, project.id, tags);

  const id = rowId();
  const results = await c.env.DB
    .batch<{ tags: string }>([
      c.env.DB
        .prepare("INSERT INTO keys (id, project_id, namespace, key, description, max_length) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(id, project.id, namespace, key, description, maxLength),
      ...(tags.length ? [tagStrings([id], tags).on(c.env.DB)] : []),
      // as the project spells them
      sql`SELECT ${TAGS_COLUMN} AS tags FROM keys k WHERE k.id = ${id}`.on(c.env.DB),
    ])
    .catch((e: unknown) => {
      // another request created it since the read
      throw nameTaken(e) ? taken() : e;
    });
  fireWebhooks(c.executionCtx, c.env, project, "key.created", { key, namespace, description });
  return json({ id, namespace, key, description, max_length: maxLength, tags: tagsOf(results[results.length - 1].results[0]) }, 201);
});

catalogRoutes.patch("/:slug/keys/:key", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const url = new URL(c.req.url);
  const namespace = url.searchParams.get("namespace") || "default";
  const row = await getKey(c.env.DB, project.id, namespace, c.req.param("key"));
  if (!row) throw err(404, "not_found", "Key not found");

  const body = await c.req.json().catch(() => ({}));
  const newKey = optString(body, "key", 500);
  if (newKey) checkKey(newKey);
  const newNamespace = optString(body, "namespace", 200);
  const description = optString(body, "description", 1000);
  const maxLength = maxLengthField(body);
  const tags = tagsField(body);
  if (!newKey && !newNamespace && body["description"] === undefined && maxLength === undefined && !tags) {
    throw err(400, "validation", "Nothing to update (supported: key, namespace, description, max_length, tags)");
  }

  const targetKey = newKey || row.key;
  const targetNs = newNamespace || row.namespace;
  const taken = () => err(409, "conflict", `Key '${targetKey}' already exists in namespace '${targetNs}'`);
  const isRenamed = targetKey !== row.key || targetNs !== row.namespace;
  if (isRenamed && (await getKey(c.env.DB, project.id, targetNs, targetKey))) throw taken();
  if (tags) await checkTagRoom(c.env.DB, project.id, tags);
  const [updated] = await c.env.DB
    .batch([
      c.env.DB
        .prepare("UPDATE keys SET key = ?, namespace = ?, description = ?, max_length = ? WHERE id = ?")
        .bind(targetKey, targetNs, body["description"] === undefined ? row.description : description, maxLength === undefined ? row.max_length : maxLength, row.id),
      ...(isRenamed ? [noteFormerNames(sql`SELECT ${project.id}, ${row.namespace}, ${row.key}, ${nowIso()}`).on(c.env.DB)] : []),
      ...(tags ? replaceTags(row.id, tags).map((statement) => statement.on(c.env.DB)) : []),
    ])
    .catch((e: unknown) => {
      // another request took the name since the read
      throw nameTaken(e) ? taken() : e;
    });
  // deleted since the read
  if (!updated.meta.changes) throw err(404, "not_found", "Key not found");
  fireWebhooks(c.executionCtx, c.env, project, "key.updated", {
    key: targetKey,
    namespace: targetNs,
    previous_key: row.key,
    previous_namespace: row.namespace,
  });
  return json({ ok: true });
});

catalogRoutes.delete("/:slug/keys/:key", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const url = new URL(c.req.url);
  const namespace = url.searchParams.get("namespace") || "default";
  const row = await getKey(c.env.DB, project.id, namespace, c.req.param("key"));
  if (!row) throw err(404, "not_found", "Key not found");
  const operation = await openOperation(c.env.DB, project, a, "delete", null, null);
  const deleted = await deleteStrings(c.env.DB, wordsAccount(c.env, project, originOf(c)), operation, [row.id]);
  // another request deleted it since the read
  if (!deleted.length) throw err(404, "not_found", "Key not found");
  fireWebhooks(c.executionCtx, c.env, project, "key.deleted", { key: row.key, namespace });
  return json({ ok: true, operation: operation.id });
});

// Moves the keys a request names to the trash, all in one namespace and one transaction. Only a name deletes:
// nothing here works out by itself which keys go. A name that is no key, or no longer one, is passed
// over, so sending a request again does no harm.
catalogRoutes.delete("/:slug/keys", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const body = await jsonObject(c);
  const namespace = optString(body, "namespace", 200) || "default";
  const names = body.keys;
  if (!Array.isArray(names) || names.length === 0) {
    throw err(400, "validation", "keys must be a non-empty array of key names", { field: "keys" });
  }
  if (names.length > D1_LIST_CHUNK) {
    throw err(400, "validation", `Too many keys in one request (max ${D1_LIST_CHUNK}); split them`, { field: "keys" });
  }
  if (!names.every((name) => typeof name === "string" && name !== "" && name.length <= MAX_KEY_LENGTH)) {
    throw err(400, "validation", `keys must hold key names of 1 to ${MAX_KEY_LENGTH} characters`, { field: "keys" });
  }
  const rows = await c.env.DB
    .prepare("SELECT id FROM keys WHERE project_id = ? AND namespace = ? AND key IN (SELECT value FROM json_each(?))")
    .bind(project.id, namespace, JSON.stringify(names))
    .all<{ id: string }>();
  const ids = rows.results.map((row) => row.id);
  const operation = await openOperation(c.env.DB, project, a, "delete", null, null);
  const gone = ids.length ? await deleteStrings(c.env.DB, wordsAccount(c.env, project, originOf(c)), operation, ids) : [];
  const deleted = gone.map((row) => row.key).sort();
  if (deleted.length) {
    await chargeWork(c, workUnits.keysDeleted(deleted.length));
    // one event with every name, however many keys went
    fireWebhooks(c.executionCtx, c.env, project, "key.deleted", { namespace, keys: deleted });
  }
  return json({ namespace, deleted, operation: deleted.length ? operation.id : null });
});

// ---------- translations ----------

// With checks=1 a list says what the checks find in the texts of its page, and with ignored=1 also what somebody
// ignored. Strings without a text are left out: that they lack one is seen without it.
type Checks = { findings: (language: Language, text: string | null | undefined, stored: { key_id: string; base_text?: string | null; max_length: number | null }) => Promise<Listed[]> };

async function checksOf(c: { env: Bindings }, project: Project, url: URL, languages: Language[], rows: { key_id: string }[]): Promise<Checks | null> {
  if (url.searchParams.get("checks") !== "1") return null;
  const base = await getBaseLanguage(c.env.DB, project.id);
  const checker = await Checker.of(c.env.DB, project, base, languages, rows.map((row) => row.key_id));
  const shown = shownIn(url);
  return {
    findings: async (language, text, { key_id, base_text, max_length }) =>
      text ? shown(await checker.findings(language, { keyId: key_id, source: base_text ?? "", text, maxLength: max_length })) : [],
  };
}

// Of what the checks find, what a request wants to see.
const shownIn = (url: URL) => {
  const all = url.searchParams.get("ignored") === "1";
  return (found: Listed[]): Listed[] => (all ? found : found.filter((it) => !it.ignored));
};

// Whether a finding is one that the list is to have strings for (?findings and ?codes), or null for a list of
// all strings. What somebody ignored is none, also where the list shows it.
function findingFilter(url: URL): ((finding: Listed) => boolean) | null {
  const severity = url.searchParams.get("findings");
  const codes = url.searchParams.get("codes")?.split(",").map((code) => codeField(code.trim(), "codes"));
  if (severity === null && !codes) return null;
  if (severity !== null && severity !== "error" && severity !== "warning") throw err(400, "validation", "findings must be error or warning", { field: "findings" });
  if (url.searchParams.get("checks") !== "1") throw err(400, "validation", "findings and codes need checks=1", { field: "checks" });
  // that would mean to check every text of the project
  if (url.searchParams.get("count") === "1") throw err(400, "validation", "count=1 does not go with findings or codes", { field: "count" });
  return (it) => !it.ignored && (severity === null || it.severity === severity) && (!codes || codes.includes(it.code));
}

// Findings are not stored, so such a list looks for them in as many strings as the largest page of the matrix has
// texts. A page can then be short, or empty, and still have a cursor.
const TEXTS_CHECKED = 2000;
const rowsToCheck = (limit: number, languages: number) => Math.max(limit, Math.floor(TEXTS_CHECKED / languages));

catalogRoutes.get("/:slug/translations", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langTag = url.searchParams.get("language");
  if (!langTag) throw err(400, "validation", "Missing required query param: language");
  const lang = await getLanguage(c.env.DB, project.id, langTag);
  const limit = limitParam(url);
  const wanted = findingFilter(url);
  const most = wanted ? rowsToCheck(limit, 1) : limit;
  const where = keysWhere(project.id, {
    namespace: url.searchParams.get("namespace"),
    q: url.searchParams.get("q"),
    tag: parseTagFilter(url.searchParams.get("tag")),
    comments: commentsFilter(a, url.searchParams.get("comments")),
    states: parseStates(url.searchParams.get("state")),
    missing: url.searchParams.get("missing") === "1",
    languages: [lang.id],
  });
  const baseLang = await c.env.DB
    .prepare("SELECT id FROM languages WHERE project_id = ? AND is_base = 1")
    .bind(project.id)
    .first<{ id: string }>();
  const { results } = await sql`SELECT k.id AS key_id, k.namespace, k.key, k.description, k.max_length, ${TAGS_COLUMN} AS tags,
      t.text, t.state, t.mt, t.updated_at${commentsColumn(a, baseLang ? [lang.id, baseLang.id] : [lang.id])}${baseLang ? sql`, bt.text AS base_text` : sql``}
    FROM keys k LEFT JOIN translations t ON t.key_id = k.id AND t.language_id = ${lang.id}
    ${baseLang ? sql`LEFT JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ${baseLang.id}` : sql``}
    WHERE ${afterCursor(url)} AND ${where} ORDER BY k.namespace, k.key LIMIT ${most + 1}`
    .on(c.env.DB)
    .all<ListRow>();
  const page = results.slice(0, most);
  const checks = await checksOf(c, project, url, [lang], page);
  const data = [];
  let read = 0;
  while (read < page.length && data.length < limit) {
    const r = page[read++];
    const issues = await checks?.findings(lang, r.text, r);
    if (!wanted || issues?.some(wanted)) data.push({ ...r, tags: tagsOf(r), ...(issues && { issues }) });
  }
  return json({ language: lang.tag, data, next_cursor: cursorAfter(results, read) });
});

type ListRow = Record<string, unknown> & { key_id: string; namespace: string; key: string; max_length: number | null; tags: string; text: string | null; base_text?: string | null };

// Multi-language matrix view: one row per key, per-language entries as JSON.
// Filters apply across the selected languages: missing = any language empty,
// state = any language in one of these states (untranslated also covers keys with no row),
// search = the text in the key name, the base text or any language, findings = a finding in any language.
// With count=1 the answer also has how many keys fit, whatever the page.
catalogRoutes.get("/:slug/translations/matrix", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langsRaw = url.searchParams.get("languages");
  if (!langsRaw) throw err(400, "validation", "Missing required query param: languages");
  const requested = [...new Set(langsRaw.split(",").map((s) => s.trim()).filter(Boolean))];
  if (requested.length < 1 || requested.length > 10) {
    throw err(400, "validation", "languages must be 1-10 comma-separated tags");
  }
  const languages = await getLanguages(c.env.DB, project.id, requested);

  const limit = limitParam(url);
  const wanted = findingFilter(url);
  const most = wanted ? rowsToCheck(limit, languages.length) : limit;
  const where = keysWhere(project.id, {
    namespace: url.searchParams.get("namespace"),
    q: url.searchParams.get("q"),
    search: checkSearch(url.searchParams.get("search")),
    tag: parseTagFilter(url.searchParams.get("tag")),
    comments: commentsFilter(a, url.searchParams.get("comments")),
    states: parseStates(url.searchParams.get("state")),
    missing: url.searchParams.get("missing") === "1",
    languages: languages.map((l) => l.id),
  });

  // for each language a json object, or NULL without a translation: one column each, as D1 takes 2 MB a value
  const columns = languages
    .map(
      (l, i) => sql`, (SELECT json_object('text', t.text, 'state', t.state, 'mt', t.mt, 'updated_at', t.updated_at)
        FROM translations t WHERE t.key_id = k.id AND t.language_id = ${l.id}) AS ${raw(`l${i}`)}`,
    )
    .reduce((all, column) => sql`${all}${column}`);
  const { results } = await sql`SELECT k.id AS key_id, k.namespace, k.key, k.description, k.max_length, ${TAGS_COLUMN} AS tags,
      (SELECT bt.text FROM translations bt JOIN languages bl ON bl.id = bt.language_id WHERE bt.key_id = k.id AND bl.is_base = 1) AS base_text${commentsByLanguage(a, languages)}${columns}
    FROM keys k WHERE ${afterCursor(url)} AND ${where} ORDER BY k.namespace, k.key LIMIT ${most + 1}`
    .on(c.env.DB)
    .all<{
      key_id: string;
      namespace: string;
      key: string;
      description: string;
      max_length: number | null;
      tags: string;
      base_text: string | null;
      comments?: string;
      [cell: `l${number}`]: string | null;
    }>();
  const page = results.slice(0, most);
  const count =
    url.searchParams.get("count") === "1"
      ? await sql`SELECT COUNT(*) AS total FROM keys k WHERE ${where}`.on(c.env.DB).first<{ total: number }>()
      : null;
  const checks = await checksOf(c, project, url, languages, page);
  const data = [];
  let read = 0;
  while (read < page.length && data.length < limit) {
    const r = page[read++];
    const cells = languages.map((_, i): { text: string } | null => JSON.parse(r[`l${i}`] ?? "null"));
    // by language, those alone where something was found
    const issues: Record<string, Listed[]> = {};
    if (checks) {
      for (const [i, language] of languages.entries()) {
        const found = await checks.findings(language, cells[i]?.text, r);
        if (found.length) issues[language.tag] = found;
      }
    }
    if (wanted && !Object.values(issues).some((found) => found.some(wanted))) continue;
    data.push({
      key_id: r.key_id,
      namespace: r.namespace,
      key: r.key,
      description: r.description,
      max_length: r.max_length,
      tags: tagsOf(r),
      base_text: r.base_text,
      // beside the cells, as one without a text is null
      ...commentCounts(r.comments, languages),
      translations: Object.fromEntries(languages.map((l, i) => [l.tag, cells[i]])),
      ...(checks && { issues }),
    });
  }
  return json({ languages: languages.map((l) => l.tag), data, next_cursor: cursorAfter(results, read), ...count });
});

catalogRoutes.put("/:slug/translations", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const key = reqString(body, "key", 500);
  checkKey(key);
  const namespace = optString(body, "namespace", 200) || "default";
  const langTag = reqString(body, "language", 20);
  // empty text is valid: it means clearing the translation (state -> untranslated)
  if (typeof body.text !== "string") {
    throw err(400, "validation", "Missing or invalid field: text", { field: "text" });
  }
  if (body.text.length > 100000) {
    throw err(400, "validation", "Field too long: text (max 100000)", { field: "text" });
  }
  const text = body.text;
  validateIcu(text);
  const stateRaw = optString(body, "state", 20);
  const asked = stateRaw ? validState(stateRaw) : undefined;

  const lang = await getLanguage(c.env.DB, project.id, langTag);
  requireLanguage(project, lang, asked === "reviewed" ? "review" : "translate");
  // Whoever may not review leaves the state to the write: a changed text is translated, and one that is
  // the same keeps its state, also when somebody approves it before the write runs.
  const reviews = mayWrite(project.access, lang, "review");
  const state = reviews ? asked : undefined;
  const keyRow = await getKey(c.env.DB, project.id, namespace, key);
  if (!keyRow) throw err(404, "not_found", `Key '${key}' not found in namespace '${namespace}'`);

  const existing = await c.env.DB
    .prepare("SELECT text, state FROM translations WHERE key_id = ? AND language_id = ?")
    .bind(keyRow.id, lang.id)
    .first<{ text: string; state: string }>();
  // a state that takes an approval away from a text that stays as it is sends the text back
  if (asked && !reviews && existing?.state === "reviewed" && existing.text === text) requireLanguage(project, lang, "review");
  // mirror bulkUpsertTranslations' state resolution so the webhook payload
  // carries the state actually saved, not just the one explicitly requested
  const effState =
    text === ""
      ? "untranslated"
      : (state ?? (existing ? (existing.text !== text ? "translated" : existing.state) : "translated"));

  // the words count for the project's owner, whoever writes them
  const result = await bulkUpsertTranslations(
    c.env.DB,
    lang,
    [{ keyId: keyRow.id, text, state, mt: 0 }],
    actorLabel(a),
    wordsAccount(c.env, project, originOf(c)),
  );
  const changed = result.inserted + result.updated > 0;
  // nothing was written where something should have been: the key may have been deleted since the read
  if (!changed && (existing?.text !== text || existing?.state !== effState) && !(await getKey(c.env.DB, project.id, namespace, key))) {
    throw err(404, "not_found", `Key '${key}' not found in namespace '${namespace}'`);
  }
  if (changed) {
    fireWebhooks(c.executionCtx, c.env, project, "translation.updated", {
      key,
      namespace,
      language: lang.tag,
      text,
      state: effState,
    });
  }

  // A base-language upsert fills missing translations in the other project languages in the background: with
  // what was approved for the same text before, and then by auto-MT (marked machine-translated). Machine
  // translation consumes the AI binding, so it requires the 'translate' scope
  // just like the manual translate endpoint. Signed-in users are unrestricted;
  // API keys and connected apps (OAuth) need the scope.
  if (changed && text !== "" && lang.is_base) {
    const ai = Boolean(project.auto_mt && c.env.AI && hasScope(a, "translate"));
    if (ai || project.memory_fill) c.executionCtx.waitUntil(fillGapsOf(c.executionCtx, c.env, project, a, keyRow.id, lang, ai));
  }
  return json({ ok: true, changed });
});

// ---------- batch upsert: many keys, languages and namespaces at once ----------

const BATCH_MAX_ITEMS = 500;
// each language and namespace in a batch is reported, and announced to webhooks, on its own
const BATCH_MAX_GROUPS = 10;
// Base-language edits in a batch are machine translated after the response, like single edits, within
// the time a request keeps running in the background: at most this many texts, one per empty translation.
export const BATCH_AUTO_MT_CALLS = 40;

type BatchItem = { key: string; namespace: string; language: string; text: string };

function batchItem(raw: unknown, i: number): BatchItem {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw err(400, "validation", `items[${i}] must be an object`, { field: `items[${i}]` });
  }
  const item = raw as Record<string, unknown>;
  try {
    const key = reqString(item, "key", 500);
    checkKey(key);
    const language = reqString(item, "language", 20);
    const namespace = optString(item, "namespace", 200) || "default";
    // empty text is valid: it clears the translation
    if (typeof item.text !== "string") throw err(400, "validation", "Missing or invalid field: text", { field: "text" });
    if (item.text.length > 100000) throw err(400, "validation", "Field too long: text (max 100000)", { field: "text" });
    validateIcu(item.text);
    return { key, namespace, language, text: item.text };
  } catch (e) {
    if (e instanceof ApiError) throw err(e.status, e.code, `items[${i}]: ${e.message}`, { ...(e.details ?? {}), index: i });
    throw e;
  }
}

catalogRoutes.put("/:slug/translations/batch", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const raw = body.items;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw err(400, "validation", "items must be a non-empty array", { field: "items" });
  }
  if (raw.length > BATCH_MAX_ITEMS) {
    throw err(400, "validation", `Too many items in one request (max ${BATCH_MAX_ITEMS}); split them`, { field: "items" });
  }
  // for the keys that the batch creates
  const tags = tagsField(body) ?? [];
  const langRows = await c.env.DB
    .prepare(`SELECT ${LANGUAGE_COLUMNS} FROM languages WHERE project_id = ?`)
    .bind(project.id)
    .all<Language>();
  const languages = langRows.results ?? [];
  // language tags match ignoring case, as everywhere else; items carry the project's spelling
  const langByTag = new Map(languages.map((l) => [l.tag.toLowerCase(), l]));
  // the last item for a key, namespace and language wins, as in an import
  const items = new Map<string, BatchItem>();
  for (const [i, r] of raw.entries()) {
    const item = batchItem(r, i);
    item.language = langByTag.get(item.language.toLowerCase())?.tag ?? item.language;
    items.set(JSON.stringify([item.namespace, item.key, item.language.toLowerCase()]), item);
  }
  const groups = new Map<string, { language: string; namespace: string; items: BatchItem[] }>();
  for (const item of items.values()) {
    const id = JSON.stringify([item.language.toLowerCase(), item.namespace]);
    if (!groups.has(id)) groups.set(id, { language: item.language, namespace: item.namespace, items: [] });
    groups.get(id)!.items.push(item);
  }
  if (groups.size > BATCH_MAX_GROUPS) {
    throw err(400, "validation", `Too many language and namespace combinations in one request (max ${BATCH_MAX_GROUPS}); split them`, {
      field: "items",
    });
  }
  for (const g of groups.values()) {
    const language = langByTag.get(g.language.toLowerCase());
    if (!language) throw err(404, "not_found", `Language '${g.language}' not found`);
    requireLanguage(project, language);
  }
  await requireStringsExist(c.env.DB, project, [...items.values()]);

  // keys, translations and history in one transaction: the whole batch is written, or none of it.
  // State left unspecified: unchanged texts keep their review state, changed ones become translated.
  const ordered = [...groups.values()].flatMap((g) => g.items);
  await checkTagRoom(c.env.DB, project.id, tags);
  const { outcomes, keyIds, created } = await writeCells(
    c.env.DB,
    project.id,
    ordered.map((it) => {
      const language = langByTag.get(it.language.toLowerCase())!;
      return { namespace: it.namespace, key: it.key, languageId: language.id, tag: language.tag, text: it.text, mt: 0 };
    }),
    actorLabel(a),
    // the words count for the project's owner; over the plan's limit nothing is written
    wordsAccount(c.env, project, originOf(c)),
    { createKeys: may(project.access, "edit"), tags },
  );
  const total = countOutcomes(outcomes);
  // rows written count against the caller's rate limit allowance, as for an import
  await chargeWork(c, workUnits.imported(created.size + total.inserted + total.updated));

  let offset = 0;
  const counted = new Set<string>();
  const results = [...groups.values()].map((g) => {
    const counts = countOutcomes(outcomes.slice(offset, offset + g.items.length));
    offset += g.items.length;
    // a key created for several languages counts once, in the first of them
    let createdKeys = 0;
    for (const it of g.items) {
      const id = JSON.stringify([it.namespace, it.key]);
      if (created.has(id) && !counted.has(id)) {
        counted.add(id);
        createdKeys++;
      }
    }
    return {
      language: g.language,
      namespace: g.namespace,
      total_entries: g.items.length,
      created_keys: createdKeys,
      inserted: counts.inserted,
      updated: counts.updated,
      unchanged: counts.unchanged,
    };
  });
  // a batch is announced like an import: one import.completed per language and namespace
  fireWebhookEvents(
    c.executionCtx,
    c.env,
    project,
    results.map((r) => ({ event: "import.completed", data: r })),
  );

  // Empty translations are filled as after a single base-language edit. What the memory has is stored before the
  // answer, since it takes no longer than the batch itself; AI works in the background, with a daily cap.
  let autoMt: { queued_keys: number; skipped_keys: number } | null = null;
  let fromMemory = 0;
  const base = languages.find((l) => l.is_base);
  const ai = Boolean(project.auto_mt && c.env.AI && hasScope(a, "translate"));
  if (base && languages.length > 1 && (ai || project.memory_fill)) {
    const changed = ordered
      .filter((it, i) => it.language === base.tag && it.text !== "" && outcomes[i] !== "unchanged")
      .map((it) => keyIds.get(JSON.stringify([it.namespace, it.key]))!);
    // only empty translations are filled, read after this batch wrote its own: a key whose other
    // languages are all filled needs nothing
    let gaps = changed.length ? await findGaps(c.env.DB, project, changed, base) : [];
    let scope: MemoryScope | null = null;
    try {
      if (gaps.length) scope = await memoryScope(c.env.DB, a, project, base);
      const { filled, left } = scope ? await fillFromMemory(c.env, project, base, scope, gaps, async (texts) => c.get("writeMeter")?.reserve(c.env, a, texts * ROWS_PER_TEXT.made)) : { filled: [], left: gaps };
      gaps = left;
      fromMemory = filled.length;
      if (fromMemory) {
        await chargeWork(c, workUnits.imported(fromMemory));
        const tags = [...new Set(filled.map(({ language }) => language.tag))].sort();
        fireWebhooks(c.executionCtx, c.env, project, "bulk.completed", { action: "memory", operation: null, languages: tags, matched: changed.length, changed: fromMemory });
      }
    } catch {
      // the batch is written, and what the memory could not store now stays missing
    }
    if (ai) {
      const empty = new Map<string, number>();
      for (const { strings } of gaps) for (const { id } of strings) empty.set(id, (empty.get(id) ?? 0) + 1);
      const queued = new Set<string>();
      let texts = 0;
      for (const id of changed) {
        const more = empty.get(id) ?? 0;
        if (!more || texts + more > BATCH_AUTO_MT_CALLS) continue;
        texts += more;
        queued.add(id);
      }
      autoMt = { queued_keys: queued.size, skipped_keys: empty.size - queued.size };
      const queue = gaps.map(({ language, strings }) => ({ language, strings: strings.filter(({ id }) => queued.has(id)) })).filter(({ strings }) => strings.length);
      if (queue.length && scope) c.executionCtx.waitUntil(autoTranslate(c.executionCtx, c.env, project, queue, base, scope));
    }
  }
  return json({ results, auto_mt: autoMt, from_memory: fromMemory });
});

// ---------- review workflow ----------

catalogRoutes.post("/:slug/translations/review", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const key = reqString(body, "key", 500);
  checkKey(key);
  const namespace = optString(body, "namespace", 200) || "default";
  const langTag = reqString(body, "language", 20);
  const action = reqString(body, "action", 20);
  if (action !== "approve" && action !== "reject") {
    throw err(400, "validation", "action must be one of: approve, reject");
  }

  const lang = await getLanguage(c.env.DB, project.id, langTag);
  requireLanguage(project, lang, "review");
  const keyRow = await getKey(c.env.DB, project.id, namespace, key);
  if (!keyRow) throw err(404, "not_found", `Key '${key}' not found in namespace '${namespace}'`);

  const existing = await c.env.DB
    .prepare("SELECT id, text, state FROM translations WHERE key_id = ? AND language_id = ?")
    .bind(keyRow.id, lang.id)
    .first<{ id: string; text: string; state: string }>();
  if (!existing || existing.text === "") {
    throw err(409, "conflict", "Nothing to review: translation is empty");
  }
  const state = action === "approve" ? "reviewed" : "translated";

  // Touch only the state column: rewriting the text here could clobber a
  // concurrent translator edit committed after the SELECT above.
  if (existing.state !== state) {
    const there = sql`FROM translations t WHERE t.id = ${existing.id} AND t.text <> '' AND t.state <> ${state}`;
    await c.env.DB.batch([
      cellHistory(sql`${rowId()}`, actorLabel(a), null, sql`t.text`, there).on(c.env.DB),
      sql`UPDATE translations SET state = ${state}, updated_at = ${nowIso()} WHERE id IN (SELECT t.id ${there})`.on(c.env.DB),
    ]);
    fireWebhooks(c.executionCtx, c.env, project, "translation.updated", {
      key,
      namespace,
      language: lang.tag,
      text: existing.text,
      state,
      review: action,
    });
  }
  return json({ ok: true, key, language: lang.tag, state });
});

catalogRoutes.get("/:slug/translations/history", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langTag = url.searchParams.get("language");
  const key = url.searchParams.get("key");
  if (!langTag || !key) throw err(400, "validation", "Required query params: language, key");
  const namespace = url.searchParams.get("namespace") || "default";
  const lang = await getLanguage(c.env.DB, project.id, langTag);
  const keyRow = await getKey(c.env.DB, project.id, namespace, key);
  if (!keyRow) throw err(404, "not_found", "Key not found");
  const rows = await c.env.DB
    .prepare(
      `SELECT h.old_text, h.new_text, h.actor_type, h.actor_name, h.created_at, h.context, h.actor_id, u.name AS user_name
       FROM translation_history h
       JOIN translations t ON t.id = h.translation_id
       LEFT JOIN users u ON h.actor_type = 'user' AND u.id = h.actor_id
       WHERE t.key_id = ? AND t.language_id = ?
       ORDER BY h.created_at DESC, h.rowid DESC LIMIT 50`,
    )
    .bind(keyRow.id, lang.id)
    .all<Record<string, string | null>>();
  // Project keys can stand in a public page, so only people who work in the project see the names of
  // the others, as in its member list.
  const named = a.type === "user";
  return json({
    data: (rows.results ?? []).map(({ actor_id, user_name, context, ...entry }) => ({
      ...entry,
      // what AI read for its text (worker/context/gather.ts); null for a text of anybody else
      context: context ? JSON.parse(context) : null,
      user: named && entry.actor_type === "user" && actor_id ? { id: actor_id, name: user_name ?? DELETED_ACCOUNT } : null,
    })),
  });
});
