// The translation memory: what it has for a string of a project, and the entries that an account brought along
// from other tools as TMX files. The texts of the projects are in it by themselves (worker/memory/find.ts).

import { Hono } from "hono";
import { requireInsider, requireScope, requireSessionUser, requireUser, type Actor } from "../auth.ts";
import { getBaseLanguage, getKey, getLanguage, getProjectForActor, type Project } from "../core.ts";
import { checkSearch, searchIn } from "../filters.ts";
import { chargeWork, workUnits } from "../limits.ts";
import { findMatches } from "../memory/find.ts";
import { plainTag, tagsLike } from "../memory/languages.ts";
import { memoryScope } from "../memory/scope.ts";
import { END_OF_TMX, readTmx, startTmx, tmxUnits, type TmxUnit } from "../memory/tmx.ts";
import { allOf, inList, sql, type Sql } from "../sql.ts";
import type { Bindings, Variables } from "../types.ts";
import { D1_LIST_CHUNK, decodeKeyCursor, encodeKeyCursor, err, json, jsonObject, limitParam, listsThatFit, nowIso, optString, reqString, uuid } from "../util.ts";

type Env = { Bindings: Bindings; Variables: Variables };
/** What the memory has for a string, under the address of its project. */
export const projectMemoryRoutes = new Hono<Env>();
/** The entries of files, which belong to an account. */
export const memoryRoutes = new Hono<Env>();

const actor = (c: { get: (k: string) => unknown }) => c.get("actor") as Actor | null;

// ---------- beside a string ----------

const MAX_TEXT = 100_000;

projectMemoryRoutes.get("/:slug/memory", async (c) => {
  // it shows texts of other projects and of the owner's files, which a key in a public page must not
  const a = requireInsider(actor(c));
  const db = c.env.DB;
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  const query = Object.fromEntries(new URL(c.req.url).searchParams);
  const language = await getLanguage(db, project.id, reqString(query, "language", 20));
  const base = await getBaseLanguage(db, project.id);
  if (language.id === base.id) throw err(400, "validation", "The memory has translations, and this is the base language", { field: "language" });
  if ((query.key === undefined) === (query.text === undefined)) throw err(400, "validation", "Send either key or text", { field: "key" });

  let text = query.text === undefined ? "" : reqString(query, "text", MAX_TEXT);
  let exceptKeyId: string | undefined;
  if (query.key !== undefined) {
    const namespace = optString(query, "namespace", 200) || "default";
    const row = await getKey(db, project.id, namespace, reqString(query, "key", 500));
    if (!row) throw err(404, "not_found", `Key '${query.key}' not found in namespace '${namespace}'`);
    exceptKeyId = row.id;
    const stored = await sql`SELECT text FROM translations WHERE key_id = ${row.id} AND language_id = ${base.id}`.on(db).first<{ text: string }>();
    text = stored?.text ?? "";
  }

  const matches = text.trim() ? await findMatches(db, { ...(await memoryScope(db, a, project, base)), language: language.tag, text, exceptKeyId }) : [];
  await chargeWork(c, workUnits.memorySearched);
  return json({
    data: matches.map(({ source, text, score, state, updated_at, from }) => ({ source, text, score, state, updated_at, from })),
  });
});

// ---------- the entries of files ----------

// how many entries an account may have
const MOST_ENTRIES = 50_000;
// what an entry comes to in database rows: itself, and its index
const ROWS_PER_ENTRY = 2;

// the condition that a language is the one asked for, however it is written there
const isLanguage = (tag: string | null): Sql[] => (tag ? [sql`e.language = ${plainTag(tag)}`] : []);

memoryRoutes.get("/", async (c) => {
  const a = requireUser(requireScope(actor(c), "read"));
  const url = new URL(c.req.url);
  const limit = limitParam(url);
  const search = checkSearch(url.searchParams.get("search"));
  const contains = search ? searchIn(search) : null;
  const cursor = url.searchParams.get("cursor");
  // the date and the ID of an entry
  const place = cursor ? decodeKeyCursor(cursor) : null;
  const wanted = allOf([
    sql`e.owner_id = ${a.userId}`,
    ...isLanguage(url.searchParams.get("language")),
    ...(contains ? [sql`(${contains("e.source")} OR ${contains("e.text")})`] : []),
  ]);
  const from = place ? sql`(e.updated_at, e.id) < (${place[0]}, ${place[1]})` : sql`true`;
  type Entry = { id: string; source_language: string; source: string; language: string; text: string; file: string; updated_at: string };
  const [entries, total] = await c.env.DB.batch<any>([
    sql`SELECT e.id, e.source_language, e.source, e.language, e.text, e.file_name AS file, e.updated_at
      FROM memory_entries e WHERE ${from} AND ${wanted} ORDER BY e.updated_at DESC, e.id DESC LIMIT ${limit + 1}`.on(c.env.DB),
    sql`SELECT COUNT(*) AS n FROM memory_entries e WHERE ${wanted}`.on(c.env.DB),
  ]);
  const page: Entry[] = entries.results.slice(0, limit);
  const last = page[page.length - 1];
  return json({
    data: page,
    next_cursor: entries.results.length > limit ? encodeKeyCursor(last.updated_at, last.id) : null,
    total: total.results[0].n,
    // how many an account may have
    max: MOST_ENTRIES,
  });
});

memoryRoutes.post("/import", async (c) => {
  const a = requireUser(requireScope(actor(c), "write"));
  const db = c.env.DB;
  const body = await jsonObject(c);
  const name = reqString(body, "name", 200);
  const conflict = body.conflict ?? "keep";
  if (conflict !== "keep" && conflict !== "replace") throw err(400, "validation", "conflict must be one of: keep, replace", { field: "conflict" });
  if (typeof body.data !== "string" || !body.data) throw err(400, "validation", "Missing or invalid field: data", { field: "data" });
  const { units, unread, unformatted } = readTmx(body.data, optString(body, "source_language", 20) || undefined);

  // one translation for each text and language: the newest, and the last of those that are as new
  const now = nowIso();
  type Entry = { id: string; from: string; into: string; source: string; text: string; at: string };
  const entries = new Map<string, Entry>();
  let doubled = 0;
  for (const { source, language, translations, changed = now } of units) {
    const from = plainTag(language);
    for (const translation of translations) {
      const into = plainTag(translation.language);
      const place = `${from}\n${into}\n${source}`;
      const known = entries.get(place);
      if (known) doubled++;
      if (!known || changed >= known.at) entries.set(place, { id: uuid(), from, into, source, text: translation.text, at: changed });
    }
  }
  if (doubled) unread.push({ reason: "is one more translation of the same text", count: doubled });

  let written: string[] = [];
  if (entries.size) {
    await c.get("writeMeter")?.reserve(c.env, a, entries.size * ROWS_PER_ENTRY);
    const onConflict =
      conflict === "keep"
        ? sql`DO NOTHING`
        : sql`DO UPDATE SET text = excluded.text, file_name = excluded.file_name, created_by = excluded.created_by, updated_at = excluded.updated_at
            WHERE memory_entries.text <> excluded.text`;
    try {
      const results = await db.batch<{ id: string }>([
        ...listsThatFit(entries.values(), ({ source, text }) => source.length + text.length).map((list) =>
          sql`INSERT INTO memory_entries (id, owner_id, source_language, language, source, text, file_name, created_by, updated_at)
            SELECT json_extract(j.value, '$[0]'), u.id, json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]'),
              json_extract(j.value, '$[4]'), ${name}, u.id, json_extract(j.value, '$[5]')
            FROM json_each(${JSON.stringify(list.map((it) => [it.id, it.from, it.into, it.source, it.text, it.at]))}) j JOIN users u ON u.id = ${a.userId}
            WHERE true ON CONFLICT (owner_id, source_language, language, source) ${onConflict} RETURNING id`.on(db),
        ),
        // Two files at once must not pass the limit together either: this fails where they do, and with it the
        // whole transaction, since an entry needs an ID.
        sql`INSERT INTO memory_entries (id, owner_id, source_language, language, source, text, file_name, updated_at)
          SELECT NULL, ${a.userId}, '', '', '', '', '', '' WHERE (SELECT COUNT(*) FROM memory_entries WHERE owner_id = ${a.userId}) > ${MOST_ENTRIES}`.on(db),
      ]);
      written = results.flatMap(({ results }) => (results ?? []).map(({ id }) => id));
    } catch (e) {
      if (!/NOT NULL constraint failed: memory_entries\.id/.test(e instanceof Error ? e.message : String(e))) throw e;
      const { n } = await countEntries(db, a.userId);
      throw err(409, "conflict", `The memory of an account has at most ${MOST_ENTRIES} entries from files. Yours has ${n}, and this file would pass that. Delete some first.`, {
        entries: n,
        max: MOST_ENTRIES,
      });
    }
    await chargeWork(c, workUnits.imported(written.length));
  }
  // an entry that was replaced kept its ID
  const added = written.filter(((ids) => (id: string) => ids.has(id))(new Set([...entries.values()].map(({ id }) => id)))).length;
  return json({
    name,
    added,
    replaced: written.length - added,
    // the same translation was there already, or another one that was to stay
    kept: entries.size - written.length,
    unread,
    unformatted,
    total: (await countEntries(db, a.userId)).n,
  });
});

const countEntries = async (db: D1Database, userId: string): Promise<{ n: number }> =>
  (await sql`SELECT COUNT(*) AS n FROM memory_entries WHERE owner_id = ${userId}`.on(db).first<{ n: number }>()) ?? { n: 0 };

memoryRoutes.delete("/", async (c) => {
  // an entry has no trash to come back from, so an app that acts for somebody cannot delete any
  const a = requireSessionUser(actor(c));
  const body = await jsonObject(c);
  const { ids, all } = body;
  if ((ids === undefined) === (all === undefined)) throw err(400, "validation", "Send either ids or all: true", { field: "ids" });
  if (all !== undefined && all !== true) throw err(400, "validation", "all must be true", { field: "all" });
  if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > D1_LIST_CHUNK || ids.some((id) => typeof id !== "string"))) {
    throw err(400, "validation", `ids must be a list of 1 to ${D1_LIST_CHUNK} entries' IDs`, { field: "ids" });
  }
  const which = ids === undefined ? sql`true` : sql`id IN ${inList(ids as string[])}`;
  const { meta } = await sql`DELETE FROM memory_entries WHERE owner_id = ${a.userId} AND ${which}`.on(c.env.DB).run();
  return json({ deleted: meta.changes });
});

// ---------- handing it on ----------

// Texts that are read at a time. A request has a limited number of calls to the database, so this decides how
// large a memory can be that goes into one file.
const EXPORT_PAGE = 2000;

type Exported = { source: string; language: string; text: string; changed: string };

/** The approved translations of a project, each text once with what it has in every language, in pages. */
async function* approvedOf(db: D1Database, project: { id: string; base_id: string; base_tag: string }, language: string | null): AsyncGenerator<TmxUnit[]> {
  const isWanted = language ? sql`lower(l.tag) IN ${inList(tagsLike(language))}` : sql`true`;
  let after = "";
  while (true) {
    // One row for each translation, since a value in D1 holds 2 MB, which long texts in many languages can pass
    // together. The last row says where the page ends, whether anything in it was approved or not.
    const { results } = await sql`WITH page AS MATERIALIZED (
        SELECT DISTINCT text FROM translations WHERE language_id = ${project.base_id} AND text > ${after} ORDER BY text LIMIT ${EXPORT_PAGE}
      )
      SELECT * FROM (
        SELECT b.text AS source, l.tag AS language, t.text AS text, max(t.updated_at) AS changed
        FROM page
        CROSS JOIN translations b ON b.language_id = ${project.base_id} AND b.text = page.text
        CROSS JOIN translations t ON t.key_id = b.key_id AND t.state = 'reviewed' AND t.text <> ''
        CROSS JOIN languages l ON l.id = t.language_id AND l.is_base = 0
        WHERE ${isWanted} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
      )
      UNION ALL SELECT max(text), NULL, NULL, count(*) FROM page`
      .on(db)
      .all<Exported>();
    const end = results.pop() as unknown as { source: string | null; changed: number };
    yield [...Map.groupBy(results, ({ source }) => source)].flatMap(([source, rows]) => {
      // a unit has one text for each language: where people approved two, the second goes into a unit of its own
      const units: Map<string, Exported>[] = [];
      for (const row of rows) {
        let unit = units.find((it) => !it.has(row.language));
        if (!unit) units.push((unit = new Map()));
        unit.set(row.language, row);
      }
      const changed = rows.reduce((last, row) => (row.changed > last ? row.changed : last), "");
      return units.map((unit) => ({ source, language: project.base_tag, translations: [...unit.values()].map(({ language, text }) => ({ language, text })), changed }));
    });
    if (end.changed < EXPORT_PAGE) return;
    after = end.source!;
  }
}

/** The entries of an account's files, in pages. */
async function* entriesOf(db: D1Database, userId: string, language: string | null): AsyncGenerator<TmxUnit[]> {
  type Entry = { source_language: string; language: string; source: string; text: string; updated_at: string };
  let last: Entry | null = null;
  while (true) {
    const from: Sql = last ? sql`(e.source_language, e.language, e.source) > (${last.source_language}, ${last.language}, ${last.source})` : sql`true`;
    const { results }: { results: Entry[] } = await sql`SELECT e.source_language, e.language, e.source, e.text, e.updated_at FROM memory_entries e
      WHERE ${from} AND ${allOf([sql`e.owner_id = ${userId}`, ...isLanguage(language)])} ORDER BY e.source_language, e.language, e.source LIMIT ${EXPORT_PAGE}`
      .on(db)
      .all<Entry>();
    yield results.map((it) => ({ source: it.source, language: it.source_language, translations: [{ language: it.language, text: it.text }], changed: it.updated_at }));
    if (results.length < EXPORT_PAGE) return;
    last = results[results.length - 1];
  }
}

memoryRoutes.get("/export", async (c) => {
  const a = requireUser(requireScope(actor(c), "read"));
  const db = c.env.DB;
  const url = new URL(c.req.url);
  const slug = url.searchParams.get("project");
  const language = url.searchParams.get("language");
  if (language !== null && (!language || language.length > 20)) throw err(400, "validation", "Invalid language", { field: "language" });
  let one: Project | null = null;
  if (slug !== null) {
    one = await getProjectForActor(c.env, a, slug);
    if (one.owner_id !== a.userId) throw err(403, "forbidden", "Only the owner of a project can export its memory");
  }
  // the texts of one project, or everything that the memory has: a project that shares nothing is not in it
  const which = one ? sql`p.id = ${one.id}` : sql`p.shares_memory = 1`;
  const { results: projects } = await sql`SELECT p.id, l.id AS base_id, l.tag AS base_tag FROM projects p JOIN languages l ON l.project_id = p.id AND l.is_base = 1
    WHERE p.owner_id = ${a.userId} AND ${which} ORDER BY p.slug`.on(db).all<{ id: string; base_id: string; base_tag: string }>();

  const options = { sourceLanguage: projects[0]?.base_tag ?? "en", tool: "locodeck" };
  async function* file(): AsyncGenerator<string> {
    yield startTmx(options);
    for (const project of projects) for await (const units of approvedOf(db, project, language)) yield tmxUnits(units, options);
    if (!one) for await (const units of entriesOf(db, a.userId, language)) yield tmxUnits(units, options);
    yield END_OF_TMX;
  }
  // The first page is read before the answer begins, so that an error at the start is one that can be told.
  const parts = file();
  const encoder = new TextEncoder();
  const start = `${(await parts.next()).value ?? ""}${(await parts.next()).value ?? ""}`;
  await chargeWork(c, workUnits.memorySearched);
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => controller.enqueue(encoder.encode(start)),
    async pull(controller) {
      const { done, value } = await parts.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    cancel: async () => void (await parts.return(undefined)),
  });
  return new Response(stream, {
    headers: {
      "content-type": "application/x-tmx+xml; charset=utf-8",
      "content-disposition": `attachment; filename="${one ? one.slug : "memory"}.tmx"`,
    },
  });
});
