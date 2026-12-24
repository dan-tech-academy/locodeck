import { Hono } from "hono";
import { requireScope, hasScope } from "../auth.ts";
import {
  getProjectForActor,
  getLanguage,
  getKey,
  bulkUpsertTranslations,
  writeCells,
  countOutcomes,
  actorLabel,
  DELETED_ACCOUNT,
} from "../core.ts";
import { fireWebhooks, fireWebhookEvents } from "../webhooks.ts";
import { deleteKeys, deleteNotedImages } from "../deletion.ts";
import { usableAnswer, validateIcu } from "../icu.ts";
import { qaPair } from "../qa.ts";
import { getBaseLanguage } from "../core.ts";
import { chargeWork, mtChars, refundMt, reserveMt, workUnits } from "../limits.ts";
import {
  billingEnabled,
  countWords,
  fillWordsStatement,
  getAccountPlan,
  refundCredits,
  releaseWords,
  reserveCredits,
  wordsAccount,
  wordsLimitAborted,
} from "../plans.ts";
import { forgetGlossaryLanguage } from "./glossary.ts";
import type { Bindings, Variables } from "../types.ts";
import {
  err,
  inBackground,
  json,
  jsonObject,
  reqString,
  optString,
  uuid,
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

// D1 refuses a LIKE pattern over 50 bytes. A longer search compares the text as it is, so its % and _
// stand for themselves.
const LIKE_PATTERN_MAX_BYTES = 50;

function keyContains(column: string, q: string): [condition: string, param: string] {
  const pattern = `%${q}%`;
  return new TextEncoder().encode(pattern).length <= LIKE_PATTERN_MAX_BYTES
    ? [`${column} LIKE ?`, pattern]
    : [`instr(lower(${column}), lower(?)) > 0`, q];
}

const SEARCH_MAX_LENGTH = 500;

// How many letters a search folds at most: each nests the expression two levels deeper, and D1 takes
// 100 levels.
const SEARCH_FOLDS = 32;

/**
 * The condition of a search: the text is in the key's name, its base-language text or one of its
 * translations into `tags`, whatever the case of the letters. SQLite's lower() knows the letters of
 * ASCII only, so every other letter of the search is folded by itself: its capital becomes the small
 * letter, both in the search and in what is searched. Past SEARCH_FOLDS of them, the rest are
 * compared as typed.
 */
function showsText(search: string, tags: string[]): [condition: string, params: string[]] {
  const small = (letter: string) => letter.toLowerCase().toUpperCase().toLowerCase();
  const folds = new Map<string, string>();
  // the search in small letters too, for a sigma at the end of a Greek word, which has a form of its own
  for (const letter of search + search.toLowerCase()) {
    // a capital can be several letters: that of the Armenian և is ԵՒ
    for (const form of [letter, ...letter.toUpperCase()]) {
      if (form > "\x7f" && form !== small(form) && folds.size < SEARCH_FOLDS) folds.set(form, small(form));
    }
  }
  const chars = (text: string) => `char(${[...text].map((ch) => ch.codePointAt(0)).join(", ")})`;
  const has = (column: string) => {
    const folded = [...folds].reduce((sql, [from, to]) => `replace(${sql}, ${chars(from)}, ${chars(to)})`, `lower(${column})`);
    return `instr(${folded}, ?) > 0`;
  };
  const text = foldAscii(Array.from(search, (letter) => folds.get(letter) ?? letter).join(""));
  return [
    `(${has("k.key")} OR EXISTS (SELECT 1 FROM translations st JOIN languages sl ON sl.id = st.language_id
      WHERE st.key_id = k.id AND (sl.is_base = 1 OR sl.tag IN (${tags.map(() => "?").join(", ")})) AND ${has("st.text")}))`,
    [text, ...tags, text],
  ];
}

function validState(state: string): string {
  if (state === "untranslated" || state === "translated" || state === "reviewed") return state;
  throw err(400, "validation", "state must be one of: untranslated, translated, reviewed");
}

// ---------- languages ----------

catalogRoutes.get("/:slug/languages", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const rows = await c.env.DB
    .prepare("SELECT tag, name, is_base, created_at FROM languages WHERE project_id = ? ORDER BY is_base DESC, tag ASC")
    .bind(project.id)
    .all<{ tag: string; name: string; is_base: number; created_at: string }>();
  return json({ data: (rows.results ?? []).map((l) => ({ ...l, is_base: l.is_base === 1 })) });
});

catalogRoutes.post("/:slug/languages", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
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
  return json({ id, tag, name, is_base: isBase === 1 }, 201);
});

catalogRoutes.patch("/:slug/languages/:tag", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const lang = await getLanguage(c.env.DB, project.id, c.req.param("tag"));
  const body = await c.req.json().catch(() => ({}));
  const name = optString(body, "name", 100);
  const makeBase = body["is_base"] === true;

  const stmts = [];
  if (name) {
    stmts.push(c.env.DB.prepare("UPDATE languages SET name = ? WHERE id = ?").bind(name, lang.id));
  }
  if (makeBase) {
    stmts.push(c.env.DB.prepare("UPDATE languages SET is_base = 0 WHERE project_id = ?").bind(project.id));
    stmts.push(c.env.DB.prepare("UPDATE languages SET is_base = 1 WHERE id = ?").bind(lang.id));
  }
  if (stmts.length === 0) throw err(400, "validation", "Nothing to update (supported: name, is_base)");
  await c.env.DB.batch(stmts);
  return json({ ok: true });
});

catalogRoutes.delete("/:slug/languages/:tag", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const lang = await getLanguage(c.env.DB, project.id, c.req.param("tag"));
  if (lang.is_base) throw err(409, "conflict", "Cannot delete the base language");
  await c.env.DB.batch([
    // the words of the language's translations come off the owner's total in the same transaction
    ...releaseWords(c.env.DB, wordsAccount(c.env, project, originOf(c)), { languageId: lang.id }),
    c.env.DB
      .prepare(
        "DELETE FROM translation_history WHERE translation_id IN (SELECT id FROM translations WHERE language_id = ?)",
      )
      .bind(lang.id),
    c.env.DB.prepare("DELETE FROM translations WHERE language_id = ?").bind(lang.id),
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
  const namespace = url.searchParams.get("namespace");
  const q = url.searchParams.get("q");
  const cursor = url.searchParams.get("cursor");

  const conds = ["project_id = ?"];
  const params: string[] = [project.id];
  if (namespace) {
    conds.push("namespace = ?");
    params.push(namespace);
  }
  if (q) {
    const [cond, param] = keyContains("key", q);
    conds.push(cond);
    params.push(param);
  }
  if (cursor) {
    conds.push("(namespace, key) > (?, ?)");
    params.push(...decodeKeyCursor(cursor));
  }
  const rows = await c.env.DB
    .prepare(
      `SELECT id, namespace, key, description, created_at FROM keys WHERE ${conds.join(" AND ")} ORDER BY namespace, key LIMIT ?`,
    )
    .bind(...params, String(limit + 1))
    .all<{ id: string; namespace: string; key: string; description: string; created_at: string }>();

  const list = rows.results ?? [];
  const hasMore = list.length > limit;
  const page = hasMore ? list.slice(0, limit) : list;
  const last = page[page.length - 1];
  return json({ data: page, next_cursor: hasMore ? encodeKeyCursor(last.namespace, last.key) : null });
});

catalogRoutes.post("/:slug/keys", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const key = reqString(body, "key", 500);
  checkKey(key);
  const namespace = optString(body, "namespace", 200) || "default";
  const description = optString(body, "description", 1000);

  const existing = await getKey(c.env.DB, project.id, namespace, key);
  if (existing) throw err(409, "conflict", `Key '${key}' already exists in namespace '${namespace}'`);

  const id = uuid();
  await c.env.DB
    .prepare("INSERT INTO keys (id, project_id, namespace, key, description) VALUES (?, ?, ?, ?, ?)")
    .bind(id, project.id, namespace, key, description)
    .run();
  fireWebhooks(c.executionCtx, c.env, project, "key.created", { key, namespace, description });
  return json({ id, namespace, key, description }, 201);
});

catalogRoutes.patch("/:slug/keys/:key", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const namespace = url.searchParams.get("namespace") || "default";
  const row = await getKey(c.env.DB, project.id, namespace, c.req.param("key"));
  if (!row) throw err(404, "not_found", "Key not found");

  const body = await c.req.json().catch(() => ({}));
  const newKey = optString(body, "key", 500);
  if (newKey) checkKey(newKey);
  const newNamespace = optString(body, "namespace", 200);
  const description = optString(body, "description", 1000);
  if (!newKey && !newNamespace && body["description"] === undefined) {
    throw err(400, "validation", "Nothing to update (supported: key, namespace, description)");
  }

  const targetKey = newKey || row.key;
  const targetNs = newNamespace || row.namespace;
  if (targetKey !== row.key || targetNs !== row.namespace) {
    const clash = await getKey(c.env.DB, project.id, targetNs, targetKey);
    if (clash) throw err(409, "conflict", `Key '${targetKey}' already exists in namespace '${targetNs}'`);
  }
  await c.env.DB
    .prepare("UPDATE keys SET key = ?, namespace = ?, description = ? WHERE id = ?")
    .bind(targetKey, targetNs, body["description"] === undefined ? row.description : description, row.id)
    .run();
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
  const url = new URL(c.req.url);
  const namespace = url.searchParams.get("namespace") || "default";
  const row = await getKey(c.env.DB, project.id, namespace, c.req.param("key"));
  if (!row) throw err(404, "not_found", "Key not found");
  await c.env.DB.batch(deleteKeys(c.env.DB, wordsAccount(c.env, project, originOf(c)), [row.id]));
  inBackground(c, deleteNotedImages(c.env));
  fireWebhooks(c.executionCtx, c.env, project, "key.deleted", { key: row.key, namespace });
  return json({ ok: true });
});

// Deletes the keys a request names, all in one namespace and in one transaction. Only a name deletes:
// nothing here works out by itself which keys go. A name that is no key, or no longer one, is passed
// over, so sending a request again does no harm.
catalogRoutes.delete("/:slug/keys", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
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
    .prepare("SELECT id, key FROM keys WHERE project_id = ? AND namespace = ? AND key IN (SELECT value FROM json_each(?)) ORDER BY key")
    .bind(project.id, namespace, JSON.stringify(names))
    .all<{ id: string; key: string }>();
  const found = rows.results ?? [];
  const deleted = found.map((row) => row.key);
  if (found.length) {
    const ids = found.map((row) => row.id);
    await c.env.DB.batch(deleteKeys(c.env.DB, wordsAccount(c.env, project, originOf(c)), ids));
    inBackground(c, deleteNotedImages(c.env));
    await chargeWork(c, workUnits.keysDeleted(found.length));
    // one event with every name, however many keys went
    fireWebhooks(c.executionCtx, c.env, project, "key.deleted", { namespace, keys: deleted });
  }
  return json({ namespace, deleted });
});

// ---------- translations ----------

catalogRoutes.get("/:slug/translations", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langTag = url.searchParams.get("language");
  if (!langTag) throw err(400, "validation", "Missing required query param: language");
  const lang = await getLanguage(c.env.DB, project.id, langTag);
  const limit = limitParam(url);
  const namespace = url.searchParams.get("namespace");
  const q = url.searchParams.get("q");
  const cursor = url.searchParams.get("cursor");
  const missingOnly = url.searchParams.get("missing") === "1";
  const stateFilter = url.searchParams.get("state");
  if (stateFilter) validState(stateFilter);

  const conds = ["k.project_id = ?"];
  const params: string[] = [project.id];
  if (namespace) {
    conds.push("k.namespace = ?");
    params.push(namespace);
  }
  if (q) {
    const [cond, param] = keyContains("k.key", q);
    conds.push(cond);
    params.push(param);
  }
  if (cursor) {
    conds.push("(k.namespace, k.key) > (?, ?)");
    params.push(...decodeKeyCursor(cursor));
  }
  if (missingOnly) {
    conds.push("(t.text IS NULL OR t.text = '')");
  }
  if (stateFilter === "untranslated") {
    // keys with no translation row are untranslated too
    conds.push("(t.state = ? OR t.state IS NULL)");
    params.push(stateFilter);
  } else if (stateFilter) {
    conds.push("t.state = ?");
    params.push(stateFilter);
  }
  const baseLang = await c.env.DB
    .prepare("SELECT id FROM languages WHERE project_id = ? AND is_base = 1")
    .bind(project.id)
    .first<{ id: string }>();
  const baseJoin = baseLang
    ? "LEFT JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ?"
    : "";
  const rows = await c.env.DB
    .prepare(
      `SELECT k.id AS key_id, k.namespace, k.key, k.description, t.text, t.state, t.mt, t.updated_at${baseLang ? ", bt.text AS base_text" : ""}
       FROM keys k LEFT JOIN translations t ON t.key_id = k.id AND t.language_id = ?
       ${baseJoin}
       WHERE ${conds.join(" AND ")} ORDER BY k.namespace, k.key LIMIT ?`,
    )
    .bind(...(baseLang ? [lang.id, baseLang.id] : [lang.id]), ...params, String(limit + 1))
    .all<Record<string, unknown> & { namespace: string; key: string }>();

  const list = rows.results ?? [];
  const hasMore = list.length > limit;
  const page = hasMore ? list.slice(0, limit) : list;
  const last = page[page.length - 1];
  return json({
    language: lang.tag,
    data: page,
    next_cursor: hasMore && last ? encodeKeyCursor(last.namespace, last.key) : null,
  });
});

// Multi-language matrix view: one row per key, per-language entries as JSON.
// Filters apply across the selected languages: missing = any language empty,
// state = any language in that state (untranslated also covers keys with no row),
// search = the text in the key name, the base text or any language.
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
  const langRows = await c.env.DB
    .prepare(`SELECT tag FROM languages WHERE project_id = ? AND tag IN (${requested.map(() => "?").join(", ")})`)
    .bind(project.id, ...requested)
    .all<{ tag: string }>();
  // Tags match case-insensitively, like every other language lookup (the column is COLLATE NOCASE,
  // which folds ASCII only; tags are ASCII). The response uses each language's stored tag.
  const stored = new Map((langRows.results ?? []).map((r) => [foldAscii(r.tag), r.tag]));
  const tags = [
    ...new Set(
      requested.map((t) => {
        const tag = stored.get(foldAscii(t));
        if (!tag) throw err(404, "not_found", `Language '${t}' not found`);
        return tag;
      }),
    ),
  ];

  const limit = limitParam(url);
  const namespace = url.searchParams.get("namespace");
  const q = url.searchParams.get("q");
  const search = url.searchParams.get("search");
  if (search && search.length > SEARCH_MAX_LENGTH) {
    throw err(400, "validation", `search must be at most ${SEARCH_MAX_LENGTH} characters`);
  }
  const cursor = url.searchParams.get("cursor");
  const missingOnly = url.searchParams.get("missing") === "1";
  const stateFilter = url.searchParams.get("state");
  if (stateFilter) validState(stateFilter);

  // per-language correlated subquery yielding a json object or NULL
  const expr = () =>
    `(SELECT json_object('text', t.text, 'state', t.state, 'mt', t.mt, 'updated_at', t.updated_at) FROM translations t JOIN languages l ON l.id = t.language_id WHERE t.key_id = k.id AND l.tag = ?)`;
  const langCols = tags.map((_, i) => `${expr()} AS l${i}`).join(", ");

  const conds = ["k.project_id = ?"];
  const params: string[] = [project.id];
  if (namespace) {
    conds.push("k.namespace = ?");
    params.push(namespace);
  }
  if (q) {
    const [cond, param] = keyContains("k.key", q);
    conds.push(cond);
    params.push(param);
  }
  if (search) {
    const [cond, texts] = showsText(search, tags);
    conds.push(cond);
    params.push(...texts);
  }
  if (cursor) {
    conds.push("(k.namespace, k.key) > (?, ?)");
    params.push(...decodeKeyCursor(cursor));
  }
  if (missingOnly) {
    conds.push(`(${tags.map(() => `(${expr()} IS NULL OR json_extract(${expr()}, '$.text') = '')`).join(" OR ")})`);
    params.push(...tags.flatMap((t) => [t, t]));
  }
  if (stateFilter === "untranslated") {
    conds.push(`(${tags.map(() => `(json_extract(${expr()}, '$.state') = ? OR ${expr()} IS NULL)`).join(" OR ")})`);
    params.push(...tags.flatMap((t) => [t, stateFilter, t]));
  } else if (stateFilter) {
    conds.push(`(${tags.map(() => `json_extract(${expr()}, '$.state') = ?`).join(" OR ")})`);
    params.push(...tags.flatMap((t) => [t, stateFilter]));
  }

  const baseLang = await c.env.DB
    .prepare("SELECT id FROM languages WHERE project_id = ? AND is_base = 1")
    .bind(project.id)
    .first<{ id: string }>();
  const baseCol = baseLang
    ? `(SELECT bt.text FROM translations bt WHERE bt.key_id = k.id AND bt.language_id = ?) AS base_text, `
    : "";

  const rows = await c.env.DB
    .prepare(
      `SELECT k.id AS key_id, k.namespace, k.key, k.description, ${baseCol}${langCols}
       FROM keys k WHERE ${conds.join(" AND ")} ORDER BY k.namespace, k.key LIMIT ?`,
    )
    .bind(...(baseLang ? [baseLang.id] : []), ...tags, ...params, String(limit + 1))
    .all<Record<string, string | number | null>>();

  const list = rows.results ?? [];
  const hasMore = list.length > limit;
  const page = hasMore ? list.slice(0, limit) : list;
  const data = page.map((r) => ({
    key_id: r.key_id,
    namespace: r.namespace,
    key: r.key,
    description: r.description,
    base_text: r.base_text ?? null,
    translations: Object.fromEntries(
      tags.map((t, i) => [t, r[`l${i}`] ? JSON.parse(r[`l${i}`] as string) : null]),
    ),
  }));
  const last = data[data.length - 1];
  return json({
    languages: tags,
    data,
    next_cursor: hasMore && last ? encodeKeyCursor(String(last.namespace), String(last.key)) : null,
  });
});

function foldAscii(s: string): string {
  return s.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
}

// QA: compare base text against target-language translations and report issues.
catalogRoutes.get("/:slug/qa", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langTag = url.searchParams.get("language");
  if (!langTag) throw err(400, "validation", "Missing required query param: language");
  const namespace = url.searchParams.get("namespace");
  const limit = limitParam(url);

  const target = await getLanguage(c.env.DB, project.id, langTag);
  const base = await getBaseLanguage(c.env.DB, project.id);
  if (target.id === base.id) throw err(400, "validation", "Target language is the base language");

  const conds = ["k.project_id = ?", "bt.text <> ''"];
  const params: string[] = [project.id];
  if (namespace) {
    conds.push("k.namespace = ?");
    params.push(namespace);
  }
  // a gap is a finding too, and a language with many of them would leave no room for the others
  if (url.searchParams.get("missing") === "0") conds.push("tt.text <> ''");
  const cursor = url.searchParams.get("cursor");
  if (cursor) {
    conds.push("(k.namespace, k.key) > (?, ?)");
    params.push(...decodeKeyCursor(cursor));
  }
  const scan = limit * 5;
  const rows = await c.env.DB
    .prepare(
      `SELECT k.key, k.namespace, bt.text AS source_text, tt.text AS target_text
       FROM keys k
       JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ?
       LEFT JOIN translations tt ON tt.key_id = k.id AND tt.language_id = ?
       WHERE ${conds.join(" AND ")} ORDER BY k.namespace, k.key LIMIT ?`,
    )
    .bind(base.id, target.id, ...params, String(scan + 1))
    .all<{ key: string; namespace: string; source_text: string; target_text: string | null }>();

  const list = rows.results ?? [];
  const issues = [];
  let read = 0;
  while (read < Math.min(list.length, scan) && issues.length < limit) {
    const r = list[read++];
    const found = qaPair(r.source_text, r.target_text ?? "", target.tag);
    if (found.length > 0) issues.push({ key: r.key, namespace: r.namespace, language: target.tag, issues: found });
  }
  const last = list[read - 1];
  return json({
    language: target.tag,
    data: issues,
    next_cursor: read < list.length ? encodeKeyCursor(last.namespace, last.key) : null,
  });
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
  const state = stateRaw ? validState(stateRaw) : undefined;

  const lang = await getLanguage(c.env.DB, project.id, langTag);
  const keyRow = await getKey(c.env.DB, project.id, namespace, key);
  if (!keyRow) throw err(404, "not_found", `Key '${key}' not found in namespace '${namespace}'`);

  const existing = await c.env.DB
    .prepare("SELECT text, state FROM translations WHERE key_id = ? AND language_id = ?")
    .bind(keyRow.id, lang.id)
    .first<{ text: string; state: string }>();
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
  if (changed) {
    fireWebhooks(c.executionCtx, c.env, project, "translation.updated", {
      key,
      namespace,
      language: lang.tag,
      text,
      state: effState,
    });
  }

  // auto-MT: a base-language upsert fills missing translations in the other
  // project languages in the background (marked machine-translated). Machine
  // translation consumes the AI binding, so it requires the 'translate' scope
  // just like the manual translate endpoint. Signed-in users are unrestricted;
  // API keys and connected apps (OAuth) need the scope.
  const canTranslate = hasScope(a, "translate");
  if (changed && text !== "" && project.auto_mt && c.env.AI && canTranslate) {
    const base = await getBaseLanguage(c.env.DB, project.id);
    if (base.id === lang.id) {
      c.executionCtx.waitUntil(autoTranslateKey(c.executionCtx, c.env, project, keyRow.id, key, namespace, base));
    }
  }
  return json({ ok: true, changed });
});

// ---------- batch upsert: many keys, languages and namespaces at once ----------

const BATCH_MAX_ITEMS = 500;
// each language and namespace in a batch is reported, and announced to webhooks, on its own
const BATCH_MAX_GROUPS = 10;
// Base-language edits in a batch are machine translated after the response, like single edits,
// within the time a request keeps running in the background: at most this many model calls, one
// per empty translation.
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
  const langRows = await c.env.DB
    .prepare("SELECT id, project_id, tag, name, is_base FROM languages WHERE project_id = ?")
    .bind(project.id)
    .all<import("../core.ts").Language>();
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
    if (!langByTag.has(g.language.toLowerCase())) throw err(404, "not_found", `Language '${g.language}' not found`);
  }

  // keys, translations and history in one transaction: the whole batch is written, or none of it.
  // State left unspecified: unchanged texts keep their review state, changed ones become translated.
  const ordered = [...groups.values()].flatMap((g) => g.items);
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

  // auto-MT, as for a single base-language edit: same conditions, background work, daily cap
  let autoMt: { queued_keys: number; skipped_keys: number } | null = null;
  const base = languages.find((l) => l.is_base);
  const targets = languages.length - 1;
  if (project.auto_mt && c.env.AI && hasScope(a, "translate") && base && targets > 0) {
    const keyIdOf = (it: BatchItem) => keyIds.get(JSON.stringify([it.namespace, it.key]))!;
    const changed = ordered.filter((it, i) => it.language === base.tag && it.text !== "" && outcomes[i] !== "unchanged");
    // the model calls go to empty translations, read after this batch wrote its own: a key whose
    // other languages are all filled needs none
    const targetIds = JSON.stringify(languages.filter((l) => !l.is_base).map((l) => l.id));
    const filled = new Map<string, number>();
    for (let i = 0; i < changed.length; i += D1_LIST_CHUNK) {
      const rows = await c.env.DB
        .prepare(
          `SELECT key_id, COUNT(*) AS n FROM translations
           WHERE key_id IN (SELECT value FROM json_each(?)) AND language_id IN (SELECT value FROM json_each(?)) AND text <> ''
           GROUP BY key_id`,
        )
        .bind(JSON.stringify(changed.slice(i, i + D1_LIST_CHUNK).map(keyIdOf)), targetIds)
        .all<{ key_id: string; n: number }>();
      for (const r of rows.results ?? []) filled.set(r.key_id, r.n);
    }
    const queued: BatchItem[] = [];
    let calls = 0;
    let skipped = 0;
    for (const it of changed) {
      const empty = targets - (filled.get(keyIdOf(it)) ?? 0);
      if (empty <= 0) continue;
      if (calls + empty > BATCH_AUTO_MT_CALLS) {
        skipped++;
        continue;
      }
      calls += empty;
      queued.push(it);
    }
    autoMt = { queued_keys: queued.length, skipped_keys: skipped };
    if (queued.length) {
      const env = c.env;
      const ctx = c.executionCtx;
      ctx.waitUntil(
        (async () => {
          for (const it of queued) {
            await autoTranslateKey(ctx, env, project, keyIdOf(it), it.key, it.namespace, base);
          }
        })(),
      );
    }
  }
  return json({ results, auto_mt: autoMt });
});

async function autoTranslateKey(ctx: ExecutionContext, env: Bindings, project: import("../core.ts").Project, keyId: string, key: string, namespace: string, base: import("../core.ts").Language): Promise<void> {
  try {
    // one read for the base text and every translation of the key, so that a key costs two
    // queries plus a few per translation it fills, whatever the number of languages: a request
    // has a limited number of D1 queries, and the background work shares them. A translation saved
    // after this read is safe: the write below fills only a translation that is still empty.
    const rows = await env.DB
      .prepare("SELECT id, language_id, text FROM translations WHERE key_id = ?")
      .bind(keyId)
      .all<{ id: string; language_id: string; text: string }>();
    const byLanguage = new Map((rows.results ?? []).map((r) => [r.language_id, r]));
    const src = byLanguage.get(base.id);
    if (!src || src.text === "") return;
    const targets = await env.DB
      .prepare("SELECT id, tag FROM languages WHERE project_id = ? AND is_base = 0")
      .bind(project.id)
      .all<{ id: string; tag: string }>();
    // With plans on, each language costs the project owner's AI credits, one per source word, taken
    // before the model call, and the words of the output must fit the owner's plan. Running out of
    // either stops the work quietly: the remaining languages stay missing like any other
    // untranslated string. The words are checked against one read of the account before each fill,
    // and the fill's batch holds the limit exactly (fillWordsStatement). Without plans no words are
    // counted: the fill stores NULL words, as every write does then.
    const account = billingEnabled(env) ? await getAccountPlan(env.DB, env, project.owner_id) : null;
    const credits = account ? countWords(src.text, base.tag) : 0;
    // the owner's words limit, null when unlimited or without plans
    const allowed = account?.limits.words ?? null;
    let wordsUsed = account?.words_used ?? 0;
    const srcLang = base.tag.split("-")[0].toLowerCase();
    for (const t of targets.results ?? []) {
      const existing = byLanguage.get(t.id);
      if (existing && existing.text !== "") continue;
      const held = account ? await reserveCredits(env.DB, account, credits) : null;
      if (account && !held) return;
      // whether the translation was stored: credits pay for nothing else
      let kept = false;
      try {
        // the instance-wide daily cap (worker/limits.ts): once today's allowance is used up, the
        // remaining languages stay missing like any other untranslated string
        const reservation = await reserveMt(env, mtChars(src.text));
        if (!reservation) return;
        try {
          let mtText = "";
          try {
            const result = (await env.AI!.run("@cf/meta/m2m100-1.2b", {
              text: src.text,
              source_lang: srcLang,
              target_lang: t.tag.split("-")[0].toLowerCase(),
            })) as { translated_text?: string };
            // a text that no app could show is as good as none: the language stays missing
            mtText = usableAnswer(result?.translated_text, src.text);
          } finally {
            if (!mtText) await refundMt(env, reservation, reservation.chars);
          }
          if (!mtText) continue;
          const words = account ? countWords(mtText, t.tag) : null;
          if (words !== null && allowed !== null && words > 0 && wordsUsed + words > allowed) return;
          // atomic conditional upsert: never overwrite a translation that became
          // non-empty after the initial missing check (a translator saving during
          // machine generation). It returns the row it wrote, which is another
          // request's when that one inserted the empty translation meanwhile.
          const writeAt = nowIso();
          const fill = env.DB
            .prepare(
              `INSERT INTO translations (id, key_id, language_id, text, state, mt, updated_at, words) VALUES (?, ?, ?, ?, 'translated', 1, ?, ?)
               ON CONFLICT(key_id, language_id) DO UPDATE SET text = excluded.text, words = excluded.words, state = 'translated', mt = 1, updated_at = excluded.updated_at WHERE translations.text = ''
               RETURNING id`,
            )
            .bind(existing?.id ?? uuid(), keyId, t.id, mtText, writeAt, words);
          // with plans on, the owner's words grow in the same transaction, exactly when the fill
          // writes; a fill that would pass the limit aborts there, and the work stops
          let results: D1Result<{ id: string }>[];
          try {
            results = await env.DB.batch<{ id: string }>(
              words !== null ? [fillWordsStatement(env.DB, project.owner_id, keyId, t.id, words, allowed), fill] : [fill],
            );
          } catch (e) {
            if (words !== null && wordsLimitAborted(e)) return;
            throw e;
          }
          const written = results[results.length - 1]?.results?.[0];
          if (!written) continue;
          kept = true;
          wordsUsed += words ?? 0;
          // stamp history with the upsert time so it cannot appear newer than a
          // human edit that landed between the upsert and this insert
          await env.DB
            .prepare("INSERT INTO translation_history (id, translation_id, old_text, new_text, actor_type, actor_id, created_at) VALUES (?, ?, ?, ?, 'machine', NULL, ?)")
            .bind(uuid(), written.id, existing?.text ?? null, mtText, writeAt)
            .run();
          fireWebhooks(ctx, env, project, "translation.updated", { key, namespace, language: t.tag, text: mtText, state: "translated" });
        } catch {
          // best effort per language
        }
      } finally {
        // the credits of a language that got no stored translation go back
        if (held && !kept) await refundCredits(env.DB, held, credits);
      }
    }
  } catch {
    // auto-MT must never fail the originating request
  }
}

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
    const by = actorLabel(a);
    await c.env.DB.batch([
      c.env.DB
        .prepare("UPDATE translations SET state = ?, updated_at = ? WHERE id = ?")
        .bind(state, nowIso(), existing.id),
      c.env.DB
        .prepare(
          "INSERT INTO translation_history (id, translation_id, old_text, new_text, actor_type, actor_id, actor_name) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(uuid(), existing.id, existing.text, existing.text, by.actorType, by.actorId, by.actorName),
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
      `SELECT h.old_text, h.new_text, h.actor_type, h.actor_name, h.created_at, h.actor_id, u.name AS user_name
       FROM translation_history h
       JOIN translations t ON t.id = h.translation_id
       LEFT JOIN users u ON h.actor_type = 'user' AND u.id = h.actor_id
       WHERE t.key_id = ? AND t.language_id = ?
       ORDER BY h.created_at DESC LIMIT 50`,
    )
    .bind(keyRow.id, lang.id)
    .all<Record<string, string | null>>();
  // Project keys can stand in a public page, so only people who work in the project see the names of
  // the others, as in its member list.
  const named = a.type === "user";
  return json({
    data: (rows.results ?? []).map(({ actor_id, user_name, ...entry }) => ({
      ...entry,
      user: named && entry.actor_type === "user" && actor_id ? { id: actor_id, name: user_name ?? DELETED_ACCOUNT } : null,
    })),
  });
});
