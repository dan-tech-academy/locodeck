import { Hono, type Context } from "hono";
import { requireScope } from "../auth.ts";
import type { Actor } from "../auth.ts";
import {
  getProjectForActor,
  getLanguage,
  getLanguages,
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
import { namesOutOfUse } from "../deletion.ts";
import { formatOfFile } from "../formats/detect.ts";
import { FORMAT_IDS, fileFormat, fromBase64, hasOwnWords, mayBePlurals, sameInFile, toBase64 } from "../formats/index.ts";
import type { FileData, FileFormat, FileStrings, IsPlural, ProjectString, Written } from "../formats/index.ts";
import { checkDepth } from "../formats/json.ts";
import { sameTag } from "../formats/types.ts";
import { isPluralText } from "../mobile/shared.ts";
import { findNames, keysWhere, namesField, parseStates, type KeyFilter, type State } from "../filters.ts";
import { checkTagRoom, parseTagFilter, tagsField } from "../key-tags.ts";
import { approvedFor } from "../memory/fill.ts";
import { memoryScope } from "../memory/scope.ts";
import { openOperation, operationError, recordTexts } from "../operations.ts";
import { inList, sql, type Sql } from "../sql.ts";
import { translateTexts, type Translated, type TranslationAi } from "../translate.ts";
import type { Bindings, Variables } from "../types.ts";
import { err, json, jsonObject, reqString, optBoolean, optString, checkKey, inBackground, toItsEnd } from "../util.ts";

export const transferRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

function actor(c: { get: (k: string) => unknown }): Actor {
  const a = c.get("actor");
  if (!a) throw err(401, "unauthorized", "Missing or invalid credentials");
  return a as Actor;
}

// The origin the dashboard is served from, for the upgrade link of a plan_limit error.
const originOf = (c: { req: { url: string } }) => new URL(c.req.url).origin;

// ---------- files ----------

const languagesOf = async (db: D1Database, projectId: string) =>
  (
    await db
      .prepare("SELECT id, tag, is_base FROM languages WHERE project_id = ? ORDER BY is_base DESC, tag")
      .bind(projectId)
      .all<{ id: string; tag: string; is_base: number }>()
  ).results;

// A file as it stands in JSON: bytes in base64, a text, or for a format that is JSON itself also the object.
function fileData({ id, binary, contentType }: FileFormat, value: unknown, field: string): FileData {
  if (typeof value !== "string") {
    if (contentType.startsWith("application/json")) {
      checkDepth(value);
      return JSON.stringify(value, null, 2);
    }
    throw err(400, "validation", `${field} for format '${id}' must be a string${binary ? ", the file in base64" : ""}`, { field });
  }
  return binary ? fromBase64(value) : value;
}

// ---------- import ----------

// How many strings one request writes
const IMPORT_MAX = 2000;
// A file that goes in part by part does so in smaller ones: a part is one transaction, and nobody else gets an
// answer from the database before it is through.
const IMPORT_PART = 500;

// The format that the request names, or the one that the name of the file and what is in it tell.
async function importFormat(db: D1Database, project: Project, body: Record<string, unknown>): Promise<FileFormat> {
  const name = optString(body, "file_name", 1000);
  if (body.format != null || !name) return fileFormat(reqString(body, "format", 20));
  const { data } = body;
  const languages = await languagesOf(db, project.id);
  const told = formatOfFile(name, typeof data === "string" ? data : (JSON.stringify(data) ?? ""), languages.map(({ tag }) => tag));
  if (!told) throw err(400, "validation", `file_name does not tell the format of the file. Name it in format: ${FORMAT_IDS.join(", ")}`, { field: "format" });
  return fileFormat(told);
}

function offsetField({ offset }: Record<string, unknown>): number | null {
  if (offset === undefined || offset === null) return null;
  if (typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0) return offset;
  throw err(400, "validation", "offset must be a whole number, 0 or more", { field: "offset" });
}

const nameOf = ({ namespace, key }: { namespace: string; key: string }) => JSON.stringify([namespace, key]);

// The entries, each with the text that the project has where the file says the same in its own way. So a pull
// and a push with nothing edited between them change no text, and take back no approval.
async function asStored<T extends { namespace: string; key: string; text: string }>(
  db: D1Database,
  project: Project,
  format: FileFormat,
  data: FileData,
  file: FileStrings,
  entries: T[],
  language: { id: string; tag: string },
  base: string,
  isPlural?: IsPlural,
): Promise<T[]> {
  // without a placeholder or a plural there is one way to say it
  const names = hasOwnWords(format) ? entries.filter(({ text }) => /[{%]/.test(text)) : [];
  if (!names.length) return entries;
  // CROSS JOIN looks each name up; without it SQLite compares every string of the project with every name
  const { results } = await sql`SELECT k.key, t.text FROM json_each(${JSON.stringify(names.map(({ key }) => key))}) j
      CROSS JOIN keys k ON k.project_id = ${project.id} AND k.namespace = ${names[0].namespace} AND k.key = j.value
      CROSS JOIN translations t ON t.key_id = k.id AND t.language_id = ${language.id} AND t.text <> ''`
    .on(db)
    .all<{ key: string; text: string }>();
  const inFile = new Map(names.map(({ key, text }) => [key, text]));
  const others = new Map(results.filter(({ key, text }) => text !== inFile.get(key)).map(({ key, text }) => [key, text]));
  if (!others.size) return entries;
  const same = await sameInFile(format, data, file, others, language.tag, base, isPlural);
  return entries.map((entry) => (same.has(entry.key) ? { ...entry, text: others.get(entry.key)! } : entry));
}

// The file as the project knows it. One form alone, files_other, is the plural `files` where the project has that
// plural and no string files_other.
async function readFile(db: D1Database, projectId: string, namespace: string, format: FileFormat, data: FileData, language: string, base: { id: string; tag: string }): Promise<{ file: FileStrings; isPlural?: IsPlural }> {
  const file = await format.read(data, language, base.tag);
  const names = mayBePlurals(format, file);
  const plurals = new Set<string>();
  for (let i = 0; i < names.length; i += 1000) {
    const { results } = await sql`SELECT k.key, t.text FROM json_each(${JSON.stringify(names.slice(i, i + 1000))}) j
        CROSS JOIN keys k ON k.project_id = ${projectId} AND k.namespace = ${namespace} AND k.key = j.value
        CROSS JOIN translations t ON t.key_id = k.id AND t.language_id = ${base.id}
        WHERE NOT EXISTS (SELECT 1 FROM keys o WHERE o.project_id = k.project_id AND o.namespace = k.namespace AND o.key = k.key || '_other')`
      .on(db)
      .all<{ key: string; text: string }>();
    for (const { key, text } of results) if (isPluralText(text)) plurals.add(key);
  }
  if (!plurals.size) return { file };
  const isPlural = (key: string) => plurals.has(key);
  return { file: await format.read(data, language, base.tag, isPlural), isPlural };
}

transferRoutes.post("/:slug/import", async (c) => {
  const a = requireScope(actor(c), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await c.req.json().catch(() => ({}));
  const dryRun = optBoolean(body, "dry_run", false);
  // a dry run can ask a file with several languages which ones it has, before one is chosen
  const langTag = dryRun ? optString(body, "language", 20) : reqString(body, "language", 20);
  const format = await importFormat(c.env.DB, project, body);
  if (!langTag && !format.contents) reqString(body, "language", 20);
  const namespace = optString(body, "namespace", 200) || "default";
  const onlyMissing = optBoolean(body, "only_missing", false);
  const createKeys = optBoolean(body, "create_keys", true);
  const offset = offsetField(body);
  // for the keys that the import creates
  const tags = tagsField(body) ?? [];
  // a dry run names keys of the project, which a credential that may only write must not learn
  if (dryRun) requireScope(a, "read");
  if (body["data"] === undefined) throw err(400, "validation", "Missing field: data");
  const data = fileData(format, body["data"], "data");

  const contents = dryRun && format.contents ? await format.contents(data) : null;
  const known = contents ? await languagesOf(c.env.DB, project.id) : [];
  const fileLanguages = contents && contents.languages.map((tag) => ({ tag, language: known.find((l) => sameTag(l.tag, tag))?.tag ?? null }));
  if (!langTag) return json({ dry_run: true, format: format.id, file_languages: fileLanguages, total_entries: contents!.total });

  const lang = await getLanguage(c.env.DB, project.id, langTag);
  requireLanguage(project, lang);
  const base = lang.is_base === 1 ? lang : await getBaseLanguage(c.env.DB, project.id);
  // A file has strings that belong to the app alone, or that nobody has translated yet: those are named, and
  // the rest goes in. Some formats go in as a whole or not at all (worker/formats/index.ts).
  const { file, isPlural } = await readFile(c.env.DB, project.id, namespace, format, data, lang.tag, base);

  const byName = new Map<string, FileStrings["entries"][number] & { namespace: string }>();
  for (const e of file.entries) {
    if (e.key === "") continue;
    // a table can name the namespace of each string
    const entry = { ...e, namespace: e.namespace || namespace };
    if (entry.namespace.length > 200) throw err(400, "validation", `The namespace of '${e.key}' is too long (max 200 characters)`, { key: e.key });
    byName.set(nameOf(entry), entry);
  }
  const all = [...byName.values()];
  if (offset === null && all.length > IMPORT_MAX) {
    throw err(400, "validation", `Too many entries in one request (max ${IMPORT_MAX}); split the file and import in chunks, or send offset and import it part by part`);
  }
  const most = offset === null || dryRun ? IMPORT_MAX : IMPORT_PART;
  const entries = await asStored(c.env.DB, project, format, data, file, all.slice(offset ?? 0, (offset ?? 0) + most), lang, base.tag, isPlural);

  // Whoever may not edit the project writes to the strings that are there, and leaves what describes them.
  const edits = may(project.access, "edit");
  if (createKeys) await requireStringsExist(c.env.DB, project, entries);
  await checkTagRoom(c.env.DB, project.id, tags);

  // the keys that do not exist yet, the translations and their history, in one transaction. State
  // left unspecified: review approvals survive when the text is unchanged, and a changed text
  // becomes translated. The words count for the project's owner; over the plan's limit nothing is
  // written.
  const written = await writeCells(
    c.env.DB,
    project.id,
    entries.map(({ namespace, key, text, description, maxLength }) => ({
      namespace,
      key,
      languageId: lang.id,
      tag: lang.tag,
      text,
      mt: 0,
      ...(edits ? { description, maxLength } : {}),
    })),
    actorLabel(a),
    wordsAccount(c.env, project, originOf(c)),
    { onlyMissing, createKeys: createKeys && edits, dryRun, tags },
  );
  const createdKeys = written.created.size;
  const counts = countOutcomes(written.outcomes);
  const summary = {
    language: lang.tag,
    namespace,
    // of the whole file, whatever part of it this request writes
    total_entries: all.length,
    created_keys: createdKeys,
    inserted: counts.inserted,
    updated: counts.updated,
    unchanged: counts.unchanged,
    ...(onlyMissing ? { kept: counts.kept } : {}),
    ...(createKeys ? {} : { skipped: counts.skipped }),
  };
  const next = (offset ?? 0) + entries.length;
  const answer = { ...summary, format: format.id, ...(offset === null ? {} : { next_offset: next < all.length ? next : null }) };
  // Named once, with the first part of a file. JSON and CSV files seldom have any, and their answer says so
  // by leaving the field out.
  const leftOut = offset ? [] : file.unread.map(({ key, reason }) => ({ key, language: lang.tag, reason }));
  const left = leftOut.length || !["json", "flat-json", "csv"].includes(format.id) ? { left_out: leftOut } : {};
  if (dryRun) {
    const { results } = await sql`SELECT namespace, key FROM keys
        WHERE project_id = ${project.id} AND namespace IN ${inList([...new Set([namespace, ...all.map((e) => e.namespace)])])} ORDER BY key`
      .on(c.env.DB)
      .all<{ namespace: string; key: string }>();
    const there = new Set(results.map(nameOf));
    return json({
      ...answer,
      dry_run: true,
      file_languages: fileLanguages,
      new_keys: [...new Set(entries.filter((e) => !there.has(nameOf(e))).map(({ key }) => key))],
      // of the one namespace that the request is about, since the answer has only their keys
      absent_keys: results.filter((row) => row.namespace === namespace && !byName.has(nameOf(row)) && !file.has(row.key)).map(({ key }) => key),
      ...left,
    });
  }
  // rows written count against the caller's rate limit allowance; unchanged entries cost nothing
  await chargeWork(c, workUnits.imported(createdKeys + written.described + counts.inserted + counts.updated));
  fireWebhooks(c.executionCtx, c.env, project, "import.completed", summary);
  return json({ ...answer, ...left });
});

// ---------- export ----------

// What an export takes of a project. The namespace, the tags and the names pick strings, the states pick
// texts of the language, all of them when none is named.
type Selection = { where: Sql; states: State[]; namespace: string | null };

const selection = (projectId: string, filter: KeyFilter, state: string | null): Selection => ({
  where: keysWhere(projectId, filter),
  states: parseStates(state),
  namespace: filter.namespace ?? null,
});

// One language tag, a list of them, or null for every language, which only some files can hold.
type Languages = string | string[] | null;

// Comments that a file is filtered by are those on its languages and on the string as a whole. A file of every
// language takes them all.
const askedIn = async (db: D1Database, projectId: string, comments: KeyFilter["comments"], languages: Languages) =>
  comments && languages ? (await getLanguages(db, projectId, typeof languages === "string" ? [languages] : languages)).map((l) => l.id) : undefined;

const MAX_LANGUAGES = 500;
function languageList(tags: unknown[]): string[] {
  if (tags.length && tags.length <= MAX_LANGUAGES && tags.every((tag) => typeof tag === "string" && tag !== "" && tag.length <= 20)) return tags as string[];
  throw err(400, "validation", `language must be one tag, or a list of 1 to ${MAX_LANGUAGES} tags`, { field: "language" });
}

function checkLanguages({ id, holds }: FileFormat, languages: Languages, missing: string): void {
  if (holds === "all" || typeof languages === "string") return;
  throw err(400, "validation", languages ? `A file of the format '${id}' holds one language. Name one` : missing, { field: "language" });
}

// The project's texts in a file. `data` is the file as it is now, and `source` the one of the base language,
// which tells the strings that left the code from those the project could not take. Where base texts are only
// the source of the others, and where nobody chose languages, they go in whatever their state. With
// `withDeleted`, the names that strings had and have no more leave the file.
async function exportFile(
  db: D1Database,
  project: Project,
  format: FileFormat,
  languages: Languages,
  { where, states, namespace }: Selection,
  data: FileData | null = null,
  source: FileData | null = null,
  withDeleted = false,
): Promise<Written & { language: Languages }> {
  const all = await languagesOf(db, project.id);
  const chosen = languages === null ? all : await getLanguages(db, project.id, typeof languages === "string" ? [languages] : languages);
  const base = all.find((l) => l.is_base) ?? all[0];
  const asSource = languages === null || !chosen.some((l) => l.id === base.id) ? base.id : null;
  // every string that is picked, also one without a text
  const [keys, texts] = await db.batch([
    sql`SELECT k.id, k.key, k.namespace, k.description, k.max_length FROM keys k WHERE ${where} ORDER BY k.key, k.namespace`.on(db),
    sql`SELECT t.key_id, l.tag, t.text FROM keys k
        JOIN translations t ON t.key_id = k.id AND t.text <> '' AND t.language_id IN ${inList([...chosen.map((l) => l.id), base.id])}
          AND (t.language_id = ${asSource} OR ${states.length ? sql`t.state IN ${inList(states)}` : sql`true`})
        JOIN languages l ON l.id = t.language_id
        WHERE ${where}`.on(db),
  ]);
  const strings = new Map<string, ProjectString>();
  for (const k of keys.results as { id: string; key: string; namespace: string; description: string; max_length: number | null }[]) {
    strings.set(k.id, { key: k.key, namespace: k.namespace, description: k.description, maxLength: k.max_length ?? undefined, texts: Object.create(null) });
  }
  for (const t of texts.results as { key_id: string; tag: string; text: string }[]) strings.get(t.key_id)!.texts[t.tag] = t.text;
  const tags = chosen.map((l) => l.tag);
  const language = typeof languages === "string" ? tags[0] : tags;
  const deleted = withDeleted ? await namesOutOfUse(db, project.id, namespace, format.holds === "one") : undefined;
  const file = await format.write(data, [...strings.values()], language, base.tag, { source, namespace: namespace ?? undefined, deleted });
  return { ...file, language: languages && language };
}

const EXPORT_MAX_KEYS = 2000;

// An export as JSON: with more to choose than a link has room for, and with the file that is there now, so
// that only what differs changes in it.
transferRoutes.post("/:slug/export", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const body = await jsonObject(c);
  const format = fileFormat(reqString(body, "format", 20));
  const languages: Languages = Array.isArray(body.language) ? languageList(body.language) : optString(body, "language", 20) || null;
  const names = body.keys == null ? null : namesField(body, EXPORT_MAX_KEYS);
  const filter: KeyFilter = {
    namespace: optString(body, "namespace", 200) || null,
    tag: parseTagFilter(optString(body, "tag")),
    comments: commentsFilter(a, optString(body, "comments", 20)),
    ids: names ? (await findNames(c.env.DB, project.id, names)).ids : undefined,
  };
  filter.languages = await askedIn(c.env.DB, project.id, filter.comments, languages);
  const wanted = selection(project.id, filter, optString(body, "state", 100));
  checkLanguages(format, languages, "Missing field: language");
  const data = body.data == null ? null : fileData(format, body.data, "data");
  // a file with every language has the texts of the base language in it
  const source = body.source == null || format.holds === "all" ? null : fileData(format, body.source, "source");
  const file = await exportFile(c.env.DB, project, format, languages, wanted, data, source, data !== null && !names);
  return json({
    format: format.id,
    language: file.language,
    namespace: wanted.namespace,
    ...(typeof file.data === "string" ? { encoding: "text", data: file.data } : { encoding: "base64", data: toBase64(file.data) }),
    total_entries: file.total,
    left_out: file.leftOut,
  });
});

transferRoutes.get("/:slug/export", async (c) => {
  const a = requireScope(actor(c), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const { searchParams } = new URL(c.req.url);
  const format = fileFormat(searchParams.get("format") || "json");
  // both ?language=vi&language=de and ?language=vi,de are a list
  const tags = searchParams.getAll("language").flatMap((value) => value.split(",")).map((tag) => tag.trim()).filter(Boolean);
  const languages: Languages = tags.length > 1 ? languageList(tags) : tags[0] ?? null;
  checkLanguages(format, languages, "Missing required query param: language");
  const namespace = searchParams.get("namespace");
  const filter: KeyFilter = { namespace, tag: parseTagFilter(searchParams.get("tag")), comments: commentsFilter(a, searchParams.get("comments")) };
  filter.languages = await askedIn(c.env.DB, project.id, filter.comments, languages);
  const file = await exportFile(c.env.DB, project, format, languages, selection(project.id, filter, searchParams.get("state")));
  const headers: Record<string, string> = { "content-type": format.contentType };
  if (searchParams.get("download") === "1") {
    const name = [project.slug, typeof languages === "string" ? languages : null, namespace].filter(Boolean).join("-");
    headers["content-disposition"] = `attachment; filename="${name}.${format.extension}"`;
  }
  return new Response(file.data, { headers });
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
async function translated(c: Context<{ Bindings: Bindings; Variables: Variables }>, project: Project, chars: number, prepare: () => Promise<Ready>): Promise<Ready & { translations: Translated[] }> {
  const { env } = c;
  const reservation = await reserveMt(env, project.owner_id, chars);
  if (!reservation) throw mtQuotaExceeded(await mtAllowance(env, project.owner_id));
  let ready: Ready | null = null;
  try {
    const translate = async (ai: TranslationAi) => {
      ready = await prepare();
      return { ...ready, translations: await translateTexts(ai, ready.jobs, ready.context) };
    };
    return await spendMt(env, reservation, translate, (work) => inBackground(c, work));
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
    const answer = batch.length ? await translated(c, project, batchChars, prepare).catch((e: unknown) => withoutAi(e)) : null;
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
