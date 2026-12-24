import { Hono } from "hono";
import { requireScope } from "../auth.ts";
import type { Actor } from "../auth.ts";
import {
  getProjectForActor,
  getLanguage,
  getBaseLanguage,
  currentTexts,
  upsertTranslations,
  writeCells,
  countOutcomes,
  actorLabel,
  MACHINE,
  MEMORY,
  type Project,
} from "../core.ts";
import { commentsFilter } from "../comments.ts";
import { gather, readFor, type Ready } from "../context/gather.ts";
import { fireWebhooks } from "../webhooks.ts";
import { chargeWork, mtAllowance, mtChars, mtLeft, mtQuotaExceeded, reserveMt, spendMt, workUnits } from "../limits.ts";
import type { MtQuota } from "../limits.ts";
import { may, mayWrite, requireLanguage, requirePermission, requireStringsExist } from "../permissions.ts";
import {
  billingEnabled,
  countWords,
  creditsExceeded,
  creditsLeft,
  creditsSummary,
  getAccountPlan,
  refundCredits,
  reserveCredits,
  wordsAccount,
  type CreditReservation,
} from "../plans.ts";
import { FILE_EXTENSIONS, parseEntries, serializeEntries, checkFormat, type Format } from "../formats.ts";
import { findNames, keysWhere, namesField, parseStates, type KeyFilter, type State } from "../filters.ts";
import { validateIcu } from "../icu.ts";
import { checkTagRoom, parseTagFilter, tagsField } from "../key-tags.ts";
import { approvedFor } from "../memory/fill.ts";
import { memoryScope } from "../memory/scope.ts";
import { hasOneLanguage, isMobileFormat, readMobileFile, writeMobileFile } from "../mobile/index.ts";
import type { FileStrings, MobileFormat, Strings } from "../mobile/index.ts";
import { openOperation, operationError, recordTexts } from "../operations.ts";
import { inList, sql, type Sql } from "../sql.ts";
import { translateTexts, type Translated } from "../translate.ts";
import type { Bindings, Variables } from "../types.ts";
import { ApiError, err, json, jsonObject, reqString, optBoolean, optString, checkKey, toItsEnd } from "../util.ts";

export const transferRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

// The origin the dashboard is served from, for the upgrade link of a plan_limit error.
const originOf = (c: { req: { url: string } }) => new URL(c.req.url).origin;

// ---------- import ----------

transferRoutes.post("/:slug/import", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const langTag = reqString(body, "language", 20);
  const format = checkFormat(reqString(body, "format", 20));
  const namespace = optString(body, "namespace", 200) || "default";
  const onlyMissing = optBoolean(body, "only_missing", false);
  const createKeys = optBoolean(body, "create_keys", true);
  const dryRun = optBoolean(body, "dry_run", false);
  // for the keys that the import creates
  const tags = tagsField(body) ?? [];
  // a dry run names keys of the project, which a credential that may only write must not learn
  if (dryRun) requireScope(a, "read");
  if (body["data"] === undefined) throw err(400, "validation", "Missing field: data");

  const lang = await getLanguage(c.env.DB, project.id, langTag);
  requireLanguage(project, lang);
  // A phone app's file has strings that belong to the app alone, and PO and XLIFF files have entries
  // that are not translated yet: those are named, and the rest goes in. Apart from that, a file that is
  // not one of a phone app goes in as a whole or not at all.
  const file = isMobileFormat(format)
    ? readMobileFile(format, fileText(body["data"], format), lang.tag)
    : parseEntries(format, body["data"], lang.is_base === 1);

  const byKey = new Map<string, FileStrings["entries"][number]>();
  for (const e of file.entries) {
    checkKey(e.key);
    if (e.key === "") continue;
    try {
      validateIcu(e.text);
    } catch (error) {
      if (error instanceof ApiError) throw err(error.status, error.code, `Text of '${e.key}': ${error.message}`, { key: e.key });
      throw error;
    }
    byKey.set(e.key, e);
  }
  const entries = [...byKey.values()];
  if (entries.length > 2000) {
    throw err(400, "validation", "Too many entries in one request (max 2000); split the file and import in chunks");
  }

  // Whoever may not edit the project writes to the strings that are there, and leaves what describes them.
  const edits = may(project.access, "edit");
  if (createKeys) await requireStringsExist(c.env.DB, project, entries.map(({ key }) => ({ namespace, key })));
  await checkTagRoom(c.env.DB, project.id, tags);

  // the keys that do not exist yet, the translations and their history, in one transaction. State
  // left unspecified: review approvals survive when the text is unchanged, and a changed text
  // becomes translated. The words count for the project's owner; over the plan's limit nothing is
  // written.
  const written = await writeCells(
    c.env.DB,
    project.id,
    entries.map(({ key, text, description }) => ({ namespace, key, languageId: lang.id, tag: lang.tag, text, mt: 0, description: edits ? description : undefined })),
    actorLabel(a),
    wordsAccount(c.env, project, originOf(c)),
    { onlyMissing, createKeys: createKeys && edits, dryRun, tags },
  );
  const createdKeys = written.created.size;
  const counts = countOutcomes(written.outcomes);
  const summary = {
    language: lang.tag,
    namespace,
    total_entries: entries.length,
    created_keys: createdKeys,
    inserted: counts.inserted,
    updated: counts.updated,
    unchanged: counts.unchanged,
    ...(onlyMissing ? { kept: counts.kept } : {}),
    ...(createKeys ? {} : { skipped: counts.skipped }),
  };
  const leftOut = file.unread ? { left_out: file.unread.map(({ key, reason }) => ({ key, language: lang.tag, reason })) } : {};
  if (dryRun) {
    const rows = await c.env.DB
      .prepare("SELECT key FROM keys WHERE project_id = ? AND namespace = ? ORDER BY key")
      .bind(project.id, namespace)
      .all<{ key: string }>();
    const known = new Set((rows.results ?? []).map((row) => row.key));
    return json({
      ...summary,
      dry_run: true,
      new_keys: [...byKey.keys()].filter((key) => !known.has(key)),
      absent_keys: [...known].filter((key) => !byKey.has(key) && !file.has?.(key)),
      ...leftOut,
    });
  }
  // rows written count against the caller's rate limit allowance; unchanged entries cost nothing
  await chargeWork(c, workUnits.imported(createdKeys + written.described + counts.inserted + counts.updated));
  fireWebhooks(c.executionCtx, c.env, project, "import.completed", summary);
  return json({ ...summary, ...leftOut });
});

// ---------- export ----------

// The text of a phone app's file. Those that are JSON may come as an object.
const MAX_FILE_LENGTH = 10_000_000;
function fileText(data: unknown, format: MobileFormat, field = "data"): string {
  const asObject = (format === "arb" || format === "xcstrings") && data !== null && typeof data === "object";
  const file = asObject ? JSON.stringify(data, null, 2) : data;
  if (typeof file !== "string") throw err(400, "validation", `${field} for format '${format}' must be a string`, { field });
  if (file.length > MAX_FILE_LENGTH) throw err(400, "validation", `${field} is too large (max ${MAX_FILE_LENGTH} characters)`, { field });
  return file;
}

// What an export takes of a project. The namespace, the tags and the names pick strings, the states pick
// texts of the language, all of them when none is named.
type Selection = { where: Sql; states: State[]; namespace: string | null };

const selection = (projectId: string, filter: KeyFilter, state: string | null): Selection => ({
  where: keysWhere(projectId, filter),
  states: parseStates(state),
  namespace: filter.namespace ?? null,
});
// Comments that a file is filtered by are those on its language and on the string as a whole. A file of every
// language takes them all.
const askedIn = async (db: D1Database, projectId: string, comments: KeyFilter["comments"], langTag: string | null) =>
  comments && langTag ? [(await getLanguage(db, projectId, langTag)).id] : undefined;
const inStates = (states: State[]): Sql => (states.length ? sql`t.state IN ${inList(states)}` : sql`true`);

// A phone app's file with the project's texts in it: one language, or for a string catalog every
// language when none is named. `data` is the file as the app has it now, `source` the one of the base
// language, which tells the strings that left the code from those the project could not take. Where
// base texts are only the source of the others, they go in whatever their state.
async function exportMobile(
  db: D1Database,
  projectId: string,
  format: MobileFormat,
  langTag: string | null,
  { where, states, namespace }: Selection,
  data: string | null,
  source: string | null = null,
) {
  if (!langTag && hasOneLanguage(format)) throw err(400, "validation", "Missing field: language");
  const wanted = langTag ? await getLanguage(db, projectId, langTag) : null;
  const all = await db
    .prepare("SELECT id, tag, is_base FROM languages WHERE project_id = ? ORDER BY is_base DESC, tag")
    .bind(projectId)
    .all<{ id: string; tag: string; is_base: number }>();
  const languages = (all.results ?? []).filter((l) => !wanted || l.id === wanted.id || l.is_base);
  const base = languages.find((l) => l.is_base);
  const sourceId = base && base.id !== wanted?.id ? base.id : null;
  // Every key, also one without a text. Where namespaces share a key, the default one counts.
  const rows = await sql`SELECT k.key, l.tag, t.text FROM keys k
      LEFT JOIN translations t ON t.key_id = k.id AND t.text <> '' AND t.language_id IN ${inList(languages.map((l) => l.id))}
        AND (t.language_id = ${sourceId} OR ${inStates(states)})
      LEFT JOIN languages l ON l.id = t.language_id
      WHERE ${where} ORDER BY k.key, k.namespace = 'default'`
    .on(db)
    .all<{ key: string; tag: string | null; text: string | null }>();
  const strings: Strings = new Map();
  for (const { key, tag, text } of rows.results ?? []) {
    if (!strings.has(key)) strings.set(key, Object.create(null));
    if (tag) strings.get(key)![tag] = text!;
  }
  const file = writeMobileFile(format, data, strings, wanted ? [wanted.tag] : languages.map((l) => l.tag), base?.tag ?? wanted?.tag ?? "en", source);
  return { format, language: wanted?.tag ?? null, namespace, data: file.data, total_entries: file.total, left_out: file.leftOut };
}

// The texts of one language in one of the other formats. An XLIFF file has the source of each beside it.
async function exportTexts(db: D1Database, projectId: string, format: Format, langTag: string, { where, states }: Selection) {
  const lang = await getLanguage(db, projectId, langTag);
  const base =
    format === "xliff"
      ? await db.prepare("SELECT id, tag FROM languages WHERE project_id = ? AND is_base = 1").bind(projectId).first<{ id: string; tag: string }>()
      : null;
  const { results } = await sql`SELECT k.key, k.namespace AS ns, t.text${base ? sql`, bt.text AS source` : sql``} FROM keys k
      JOIN translations t ON t.key_id = k.id AND t.language_id = ${lang.id}
      ${base ? sql`LEFT JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ${base.id}` : sql``}
      WHERE t.text <> '' AND ${inStates(states)} AND ${where} ORDER BY k.key`
    .on(db)
    .all<{ key: string; ns: string; text: string; source?: string }>();
  return { language: lang.tag, total: results.length, ...serializeEntries(format, results, lang.tag, base?.tag) };
}

const EXPORT_MAX_KEYS = 2000;

// An export as JSON: with more to choose than a link has room for, and for the phone app formats with the
// file the app has now, so that only what differs changes in it.
transferRoutes.post("/:slug/export", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await jsonObject(c);
  const format = checkFormat(reqString(body, "format", 20));
  const langTag = optString(body, "language", 20) || null;
  const names = body.keys == null ? null : namesField(body, EXPORT_MAX_KEYS);
  const filter: KeyFilter = {
    namespace: optString(body, "namespace", 200) || null,
    tag: parseTagFilter(optString(body, "tag")),
    comments: commentsFilter(a, optString(body, "comments", 20)),
    ids: names ? (await findNames(c.env.DB, project.id, names)).ids : undefined,
  };
  filter.languages = await askedIn(c.env.DB, project.id, filter.comments, langTag);
  const wanted = selection(project.id, filter, optString(body, "state", 100));
  if (isMobileFormat(format)) {
    const data = body.data == null ? null : fileText(body.data, format);
    const source = body.source == null ? null : fileText(body.source, format, "source");
    return json(await exportMobile(c.env.DB, project.id, format, langTag, wanted, data, source));
  }
  for (const field of ["data", "source"]) {
    if (body[field] != null) throw err(400, "validation", `${field} is only for the formats of phone apps; '${format}' starts from no file`, { field });
  }
  if (!langTag) throw err(400, "validation", "Missing field: language", { field: "language" });
  const file = await exportTexts(c.env.DB, project.id, format, langTag, wanted);
  return json({ format, language: file.language, namespace: wanted.namespace, data: file.body, total_entries: file.total, left_out: [] });
});

transferRoutes.get("/:slug/export", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const url = new URL(c.req.url);
  const langTag = url.searchParams.get("language");
  const format = checkFormat(url.searchParams.get("format") || "json");
  if (!langTag && hasOneLanguage(format)) throw err(400, "validation", "Missing required query param: language");
  const namespace = url.searchParams.get("namespace");
  const filter: KeyFilter = { namespace, tag: parseTagFilter(url.searchParams.get("tag")), comments: commentsFilter(a, url.searchParams.get("comments")) };
  filter.languages = await askedIn(c.env.DB, project.id, filter.comments, langTag);
  const wanted = selection(project.id, filter, url.searchParams.get("state"));
  const headers: Record<string, string> = {};
  if (url.searchParams.get("download") === "1") {
    const name = [project.slug, langTag, namespace].filter(Boolean).join("-");
    headers["content-disposition"] = `attachment; filename="${name}.${FILE_EXTENSIONS[format]}"`;
  }
  if (isMobileFormat(format)) {
    const file = await exportMobile(c.env.DB, project.id, format, langTag, wanted, null);
    const type = { "android-xml": "application/xml", "ios-strings": "text/plain", xcstrings: "application/json", arb: "application/json" }[format];
    return new Response(file.data, { headers: { ...headers, "content-type": `${type}; charset=utf-8` } });
  }
  const { body, contentType } = await exportTexts(c.env.DB, project.id, format, langTag!, wanted);
  return new Response(body, { headers: { ...headers, "content-type": contentType } });
});

// ---------- stats ----------

transferRoutes.get("/:slug/stats", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const namespace = new URL(c.req.url).searchParams.get("namespace");
  const totalKeys = await c.env.DB
    .prepare(`SELECT COUNT(*) AS n FROM keys WHERE project_id = ?${namespace ? " AND namespace = ?" : ""}`)
    .bind(...[project.id, ...(namespace ? [namespace] : [])])
    .first<{ n: number }>();
  const total = totalKeys?.n ?? 0;

  const langs = await c.env.DB
    .prepare("SELECT id, tag, name, is_base FROM languages WHERE project_id = ? ORDER BY is_base DESC, tag ASC")
    .bind(project.id)
    .all<{ id: string; tag: string; name: string; is_base: number }>();

  const out = [];
  for (const l of langs.results ?? []) {
    const row = await c.env.DB
      .prepare(
        `SELECT
           SUM(CASE WHEN t.text <> '' THEN 1 ELSE 0 END) AS translated,
           SUM(CASE WHEN t.text <> '' AND t.state = 'reviewed' THEN 1 ELSE 0 END) AS reviewed,
           SUM(CASE WHEN t.text <> '' AND t.mt = 1 THEN 1 ELSE 0 END) AS machine
         FROM keys k LEFT JOIN translations t ON t.key_id = k.id AND t.language_id = ?
         WHERE k.project_id = ?${namespace ? " AND k.namespace = ?" : ""}`,
      )
      .bind(...[l.id, project.id, ...(namespace ? [namespace] : [])])
      .first<{ translated: number | null; reviewed: number | null; machine: number | null }>();
    const translated = row?.translated ?? 0;
    out.push({
      tag: l.tag,
      name: l.name,
      is_base: l.is_base === 1,
      total_keys: total,
      translated,
      reviewed: row?.reviewed ?? 0,
      machine: row?.machine ?? 0,
      percent: total === 0 ? 100 : Math.round((translated / total) * 100),
    });
  }
  return json({ project: project.slug, total_keys: total, languages: out });
});

// ---------- machine translation ----------

// how many keys a call can pass over; as key names in one JSON text, they stay below D1's 2 MB
const MAX_SKIPPED_KEYS = 1000;
// The strings of a call that the translation memory is asked for. They are more than the call translates, so
// that what is free is found also where no credits are left for the strings before it.
const MEMORY_LOOKS = 500;

// What looking at new pictures may add to a call.
const PICTURE_SECONDS = 8;

// The translation of each string, with an empty text where the model gave none that an app could show, and what
// `prepare` gathered for them. Their characters, `chars` in all, are taken from today's limits before that, since
// new pictures take some as well and must not leave too few for the texts. When the model fails, the call ends
// with 502, which names the first string so that a client can pass it over: one alone can be too much for it.
async function translated(env: Bindings, project: Project, chars: number, prepare: () => Promise<Ready>): Promise<Ready & { translations: Translated[] }> {
  const reservation = await reserveMt(env, project.owner_id, chars);
  if (!reservation) throw mtQuotaExceeded(await mtAllowance(env, project.owner_id));
  let ready: Ready | null = null;
  try {
    return await spendMt(env, reservation, async (ai) => {
      ready = await prepare();
      return { ...ready, translations: await translateTexts(ai, ready.jobs, ready.context) };
    });
  } catch (e) {
    if (!ready) throw e;
    const reason = e instanceof Error ? e.message : String(e);
    throw err(502, "mt_unavailable", `Machine translation backend failed: ${reason}`, { key: (ready as Ready).jobs[0].key });
  }
}

transferRoutes.use("/:slug/translate", toItsEnd);
transferRoutes.post("/:slug/translate", async (c) => {
  const a = requireScope(actor(c), "translate");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "translate");

  const body = await c.req.json().catch(() => ({}));
  const langTag = reqString(body, "language", 20);
  const namespace = optString(body, "namespace", 200) || "default";
  const rawKeys = body["keys"];
  if (rawKeys != null && (!Array.isArray(rawKeys) || rawKeys.some((k) => typeof k !== "string"))) {
    throw err(400, "validation", "keys must be an array of key names (strings)", { field: "keys" });
  }
  const keysFilter = Array.isArray(rawKeys) ? (rawKeys as string[]).slice(0, 100) : null;
  // named strings are translated again, unless the texts that are there are to stay; without names they always do
  const onlyMissing = optBoolean(body, "only_missing", false) || !keysFilter;
  // the strings that failed before in the same run: they come first every time, and would fail again
  const skipKeys = body["skip_keys"] ?? [];
  if (!Array.isArray(skipKeys) || skipKeys.length > MAX_SKIPPED_KEYS || skipKeys.some((k) => typeof k !== "string")) {
    throw err(400, "validation", `skip_keys must be an array of at most ${MAX_SKIPPED_KEYS} key names (strings)`, { field: "skip_keys" });
  }
  let limit = 50;
  if (body["limit"] !== undefined) {
    const n = Number(body["limit"]);
    if (!Number.isInteger(n) || n < 1 || n > 100) throw err(400, "validation", "limit must be 1-100");
    limit = n;
  }

  const target = await getLanguage(c.env.DB, project.id, langTag);
  requireLanguage(project, target);
  const base = await getBaseLanguage(c.env.DB, project.id);
  if (target.id === base.id) throw err(400, "validation", "Target language is the base language");
  const given = optString(body, "operation", 100) || null;
  const operation = await openOperation(c.env.DB, project, a, "translate", [target.tag], given);

  const conds = ["k.project_id = ?", "k.namespace = ?"];
  const params: string[] = [project.id, namespace];
  if (keysFilter) {
    for (const k of keysFilter) checkKey(k);
    conds.push("k.key IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(keysFilter));
  }
  if (onlyMissing) conds.push("(tt.text IS NULL OR tt.text = '')");
  if (skipKeys.length) {
    conds.push("k.key NOT IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(skipKeys));
  }
  // The daily limits on characters sent to the model, of the project's owner and of the instance
  // (worker/limits.ts). Strings that fit what is left today come first, so near a limit a long string
  // cannot keep shorter ones out of the page (SQLite's length() counts characters the way mtChars does).
  const allowance = await mtAllowance(c.env, project.owner_id);
  const left = mtLeft(allowance);
  const rows = await c.env.DB
    .prepare(
      `SELECT k.id AS key_id, k.namespace, k.key, k.description, bt.text AS source_text, COALESCE(tt.text, '') = '' AS missing
       FROM keys k
       JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ?
       LEFT JOIN translations tt ON tt.key_id = k.id AND tt.language_id = ?
       WHERE ${conds.join(" AND ")} AND bt.text <> ''
       ORDER BY length(bt.text) > ?, k.id LIMIT ?`,
    )
    .bind(base.id, target.id, ...params, left, String(project.memory_fill ? MEMORY_LOOKS : limit))
    .all<{ key_id: string; namespace: string; key: string; description: string; source_text: string; missing: number }>();

  // What people approved for the same text before fills the empty ones, without credits, and AI gets the rest.
  // A text that is there is translated again only by AI, which the caller asked for by its name.
  let candidates = rows.results ?? [];
  // the memory as the caller sees it, for what it fills and for what AI reads of it
  const scope = await memoryScope(c.env.DB, a, project, base);
  let fills: { row: (typeof candidates)[number]; text: string }[] = [];
  const empty = project.memory_fill ? candidates.filter((r) => r.missing) : [];
  if (empty.length) {
    const strings = empty.map((row) => ({ id: row.key_id, namespace: row.namespace, key: row.key, text: row.source_text, row }));
    const known = await approvedFor(c.env.DB, scope, [{ language: target, strings }]);
    const has = new Set(known.fills.map(({ source }) => source.id));
    fills = known.fills.slice(0, limit).map(({ source, text }) => ({ row: source.row, text }));
    candidates = candidates.filter((r) => !has.has(r.key_id));
  }
  candidates = candidates.slice(0, limit - fills.length);

  // With plans on, a string costs the project owner's AI credits: one per word of its source text.
  // Words are counted for the owner whoever calls, so the credits are theirs too.
  const origin = originOf(c);
  const account = billingEnabled(c.env) ? await getAccountPlan(c.env.DB, c.env, project.owner_id) : null;
  const creditsAvailable = account ? creditsLeft(account) : Infinity;
  const creditsOf = (r: { source_text: string }) => (account ? countWords(r.source_text, base.tag) : 0);

  // take the strings that fit both today's characters and the owner's credits, reserved before the
  // first call; the rest wait for tomorrow or for more credits
  let batch: typeof candidates = [];
  let deferred: string[] = [];
  let batchChars = 0;
  let batchCredits = 0;
  // credits of the strings that fit today's characters, which is what the credits fell short of
  let creditsWanted = 0;
  let fitChars = false;
  for (const r of candidates) {
    const chars = mtChars(r.source_text);
    if (batchChars + chars > left) {
      deferred.push(r.key);
      continue;
    }
    fitChars = true;
    const credits = creditsOf(r);
    creditsWanted += credits;
    if (batchCredits + credits > creditsAvailable) {
      deferred.push(r.key);
      continue;
    }
    batch.push(r);
    batchChars += chars;
    batchCredits += credits;
  }
  // Why AI does nothing in this call. With texts from the memory to store the call goes on without it, and the
  // next one, for which the memory has nothing left, says it.
  const withoutAi = (reason: unknown): void => {
    if (!fills.length) throw reason;
    // who named the strings learns which of them are not done
    if (keysFilter || deferred.length) deferred = candidates.map((r) => r.key);
    batch = [];
  };
  let held: CreditReservation | null = null;
  if (!c.env.AI) {
    deferred = [];
    withoutAi(err(503, "mt_unavailable", "Workers AI binding is not configured"));
  } else if (candidates.length && !batch.length) {
    // nothing fits: the owner's credits when some strings fit today's characters, else the daily limit
    withoutAi(account && fitChars ? creditsExceeded(account, creditsWanted, origin) : mtQuotaExceeded(allowance));
  } else if (account) {
    held = await reserveCredits(c.env.DB, account, batchCredits);
    // another request spent the credits since the read
    if (!held) withoutAi(creditsExceeded(await getAccountPlan(c.env.DB, c.env, account.user_id), batchCredits, origin));
  }

  // the keys of the strings that the model gave no translation for that an app could show
  const failures: string[] = [];
  // the strings that AI translated and that were stored, whose credits are all that the call spends: none until
  // the write succeeds
  let stored: typeof candidates = [];
  let fromMemory = 0;
  let quotaAfter: MtQuota;
  try {
    const strings = batch.map((r) => ({ id: r.key_id, namespace: r.namespace, key: r.key, description: r.description, text: r.source_text }));
    const prepare = async () => {
      const [ready] = await gather(c.env, project, base, scope, [{ language: target, strings }], { seconds: PICTURE_SECONDS, chars: left - batchChars });
      return ready;
    };
    const answer = batch.length ? await translated(c.env, project, batchChars, prepare).catch((e: unknown) => withoutAi(e)) : null;
    for (const [i, r] of batch.entries()) if (!answer?.translations[i]?.text) failures.push(r.key);
    if (batch.length) await chargeWork(c, workUnits.machineTranslated(batch.length));
    if (fills.length) await chargeWork(c, workUnits.imported(fills.length));
    // read again: other calls may have used some of today's allowance meanwhile
    const { scope: _, ...quota } = await mtAllowance(c.env, project.owner_id);
    quotaAfter = quota;
    const current = await currentTexts(c.env.DB, base.id, [...fills.map(({ row }) => row), ...batch].map((r) => r.key_id));
    const isCurrent = ({ row }: { row: (typeof candidates)[number] }) => current.get(row.key_id) === row.source_text;
    const known = fills.filter(isCurrent);
    const done = batch
      .flatMap((row, i) => {
        const { text, read } = answer?.translations[i] ?? {};
        return text ? [{ row, text, context: readFor(answer!.jobs[i], answer!.context, read!) }] : [];
      })
      .filter(isCurrent);
    // The output's words count for the project's owner: over the plan's limit nothing is written. A text
    // that someone saved meanwhile stays, unless the caller named the keys to translate again. A text the
    // model writes just as it was loses its approval only to somebody who may take it.
    // They are part of an operation, which can be taken back (worker/operations.ts).
    const state = mayWrite(project.access, target, "review") ? "translated" : undefined;
    const outcomes = await upsertTranslations(
      c.env.DB,
      [
        ...known.map(({ row, text }) => ({ keyId: row.key_id, languageId: target.id, tag: target.tag, text, mt: 0, by: MEMORY, onlyMissing: true })),
        ...done.map(({ row, text, context }) => ({ keyId: row.key_id, languageId: target.id, tag: target.tag, text, state, mt: 1, context })),
      ],
      MACHINE,
      wordsAccount(c.env, project, origin),
      { onlyMissing, operation: { ...operation, record: recordTexts(c.env.DB, operation) } },
    ).catch((e: unknown) => {
      throw operationError(e);
    });
    const wrote = outcomes.map((outcome) => outcome === "inserted" || outcome === "updated");
    fromMemory = wrote.slice(0, known.length).filter(Boolean).length;
    stored = done.filter((_, i) => wrote[known.length + i]).map(({ row }) => row);
  } finally {
    // Every credit held and not spent goes back: all of them when anything stopped the call before
    // the translations were stored (today's characters, the model, the words limit, a database
    // error), else those of the strings that were not.
    if (held) await refundCredits(c.env.DB, held, batchCredits - stored.reduce((n, r) => n + creditsOf(r), 0));
  }

  const remaining = await c.env.DB
    .prepare(
      `SELECT COUNT(*) AS n FROM keys k
       LEFT JOIN translations tt ON tt.key_id = k.id AND tt.language_id = ?
       JOIN translations bt ON bt.key_id = k.id AND bt.language_id = ?
       WHERE k.project_id = ? AND k.namespace = ? AND bt.text <> '' AND (tt.text IS NULL OR tt.text = '')`,
    )
    .bind(target.id, base.id, project.id, namespace)
    .first<{ n: number }>();

  const result = {
    language: target.tag,
    namespace,
    translated: stored.length + fromMemory,
    // those of them that the translation memory had, which cost no credits
    from_memory: fromMemory,
    failed_keys: failures,
    deferred_keys: deferred,
    remaining_missing: remaining?.n ?? 0,
    operation: stored.length || fromMemory || given ? operation.id : null,
    mt_quota: quotaAfter,
    // the owner's AI credits after this call; null when the instance has no plans
    credits: account ? creditsSummary(await getAccountPlan(c.env.DB, c.env, account.user_id)) : null,
  };
  if (result.translated > 0) {
    fireWebhooks(c.executionCtx, c.env, project, "translate.completed", result);
  }
  return json(result);
});
