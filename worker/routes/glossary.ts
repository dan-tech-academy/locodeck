// The glossary of a project: words that are translated one way everywhere, or never. AI translation follows
// it (worker/translate.ts), and an open text shows those it holds. Whoever may edit the project may change
// it, and the translations of its terms in the languages they have. Its words count toward no plan.

import { Hono } from "hono";
import { hasScope, requireScope } from "../auth.ts";
import { getProjectForActor } from "../core.ts";
import { termKey } from "../../public/js/terms.js";
import { chargeWork, workUnits } from "../limits.ts";
import { requireLanguage, requirePermission } from "../permissions.ts";
import type { Term } from "../translate.ts";
import type { Bindings, Variables } from "../types.ts";
import { ApiError, err, json, jsonObject, nowIso, optBoolean, optString, reqString, uuid } from "../util.ts";

export const glossaryRoutes = new Hono<{ Bindings: Bindings; Variables: Variables }>();

export const GLOSSARY_MAX_ENTRIES = 500;
// how many entries one request changes, and how many it takes away
export const GLOSSARY_MAX_CHANGES = 100;
// also of each translation
export const TERM_MAX_LENGTH = 100;
export const NOTE_MAX_LENGTH = 200;

type Language = { id: string; tag: string; is_base: number };
// `texts` are the translations, by the ID of their language
type Entry = { id: string; term: string; note: string; keep: boolean; updatedAt: string; texts: Map<string, string> };
type Glossary = { revision: number; languages: Language[]; entries: Entry[] };

// Terms, notes and translations are one line each.
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

// Whether an entry is one that a change of the glossary names, by its ID or by its term.
export function namesEntry(change: { id?: string; term?: string }, entry: { id: string; term: string }): boolean {
  return change.id === undefined ? termKey(change.term ?? "") === termKey(entry.term) : change.id === entry.id;
}

async function readGlossary(db: D1Database, projectId: string): Promise<Glossary> {
  const [project, languages, terms, texts] = await db.batch<any>([
    db.prepare("SELECT glossary_revision FROM projects WHERE id = ?").bind(projectId),
    db.prepare("SELECT id, tag, is_base FROM languages WHERE project_id = ? ORDER BY tag").bind(projectId),
    db.prepare("SELECT id, term, note, keep, updated_at FROM glossary_terms WHERE project_id = ?").bind(projectId),
    db
      .prepare(
        `SELECT gt.term_id, gt.language_id, gt.text FROM glossary_translations gt
         JOIN glossary_terms g ON g.id = gt.term_id JOIN languages l ON l.id = gt.language_id
         WHERE g.project_id = ? ORDER BY l.tag`,
      )
      .bind(projectId),
  ]);
  const entries: Entry[] = terms.results.map((t) => ({
    id: t.id,
    term: t.term,
    note: t.note,
    keep: t.keep === 1,
    updatedAt: t.updated_at,
    texts: new Map(),
  }));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const { term_id, language_id, text } of texts.results) byId.get(term_id)?.texts.set(language_id, text);
  return { revision: project.results[0]?.glossary_revision ?? 0, languages: languages.results, entries };
}

function glossaryView({ entries, languages }: Glossary) {
  // The text a term had in a language that became the base one waits until another language is that.
  const targets = languages.filter((l) => !l.is_base);
  return {
    data: [...entries]
      .sort((a, b) => a.term.localeCompare(b.term) || (a.id < b.id ? -1 : 1))
      .map(({ id, term, note, keep, updatedAt, texts }) => ({
        id,
        term,
        note,
        keep,
        translations: Object.fromEntries(targets.flatMap((l) => (texts.has(l.id) ? [[l.tag, texts.get(l.id)!]] : []))),
        updated_at: updatedAt,
      })),
    limit: GLOSSARY_MAX_ENTRIES,
  };
}

glossaryRoutes.get("/:slug/glossary", async (c) => {
  const a = requireScope(c.get("actor"), "read");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  return json(glossaryView(await readGlossary(c.env.DB, project.id)));
});

// ---------- changes ----------

// What a request says about one entry; undefined is what it leaves as it is. A translation of "" goes.
type Change = { id?: string; term?: string; note?: string; keep?: boolean; isNew: boolean; translations: Map<string, string> };

function changeOf(raw: unknown, languages: Map<string, Language>): Change {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw err(400, "validation", "must be an object");
  const entry = raw as Record<string, unknown>;
  const given = (field: string) => entry[field] !== undefined && entry[field] !== null;
  const change: Change = { isNew: optBoolean(entry, "new", false), translations: new Map() };
  if (given("id")) change.id = reqString(entry, "id", 100);
  if (change.isNew && change.id !== undefined) throw err(400, "validation", "An entry has an id or new, not both: one that is there is not new", { field: "new" });
  if (given("term") || change.id === undefined) {
    change.term = oneLine(reqString(entry, "term", TERM_MAX_LENGTH));
    if (!change.term) throw err(400, "validation", "Missing or invalid field: term", { field: "term" });
  }
  if (entry.note !== undefined) change.note = oneLine(optString(entry, "note", NOTE_MAX_LENGTH));
  if (given("keep")) change.keep = optBoolean(entry, "keep", false);
  if (given("translations")) {
    if (typeof entry.translations !== "object" || Array.isArray(entry.translations)) {
      throw err(400, "validation", "Invalid field: translations (a text for each language tag)", { field: "translations" });
    }
    const texts = entry.translations as Record<string, unknown>;
    for (const tag of Object.keys(texts)) {
      const language = languages.get(tag.toLowerCase());
      if (!language) throw err(404, "not_found", `Language '${tag}' not found`);
      if (language.is_base) {
        throw err(400, "validation", `'${language.tag}' is the base language: its word is the term itself`, { field: "translations" });
      }
      const text = texts[tag] ?? "";
      if (typeof text !== "string" || text.length > TERM_MAX_LENGTH) {
        throw err(400, "validation", `The translation for '${tag}' must be a text of at most ${TERM_MAX_LENGTH} characters`, { field: "translations" });
      }
      change.translations.set(language.id, oneLine(text));
    }
  }
  if (change.keep && [...change.translations.values()].some(Boolean)) {
    throw err(400, "validation", "An entry has translations or keep, not both: a term with keep is never translated", { field: "keep" });
  }
  return change;
}

function listOf(body: Record<string, unknown>, field: "set" | "remove"): unknown[] {
  const list = body[field] ?? [];
  if (!Array.isArray(list)) throw err(400, "validation", `${field} must be an array`, { field });
  if (list.length > GLOSSARY_MAX_CHANGES) {
    throw err(400, "validation", `Too many entries in ${field} (max ${GLOSSARY_MAX_CHANGES}); split them`, { field });
  }
  return list;
}

// The glossary after the changes, with the same objects for the entries that stay as they were. What is
// removed goes first, then the entries are set in the order they are given.
function changed(before: Glossary, set: Change[], remove: string[], now: string): Glossary {
  let entries = [...before.entries];
  for (const name of remove) {
    // an ID counts before a term that is spelled like one
    const found = entries.find((entry) => entry.id === name) ?? entries.find((entry) => termKey(entry.term) === termKey(name));
    if (found) entries = entries.filter((entry) => entry !== found);
  }
  for (const [i, change] of set.entries()) {
    const at = entries.findIndex((entry) => (change.id === undefined ? termKey(entry.term) === termKey(change.term!) : entry.id === change.id));
    if (at < 0 && change.id !== undefined) throw err(404, "not_found", `set[${i}]: Glossary entry '${change.id}' not found`, { index: i });
    if (at >= 0 && change.isNew) throw err(409, "conflict", `The glossary has '${entries[at].term}' already`, { term: change.term });
    const old: Entry = entries[at] ?? { id: uuid(), term: change.term!, note: "", keep: false, updatedAt: now, texts: new Map() };
    const texts = new Map(old.texts);
    for (const [languageId, text] of change.translations) {
      if (text) texts.set(languageId, text);
      else texts.delete(languageId);
    }
    const translated = [...change.translations.values()].some(Boolean);
    const keep = change.keep ?? (old.keep && !translated);
    if (keep) texts.clear();
    // by its term, an entry is only found: its spelling stays
    const term = change.id === undefined ? old.term : (change.term ?? old.term);
    const next: Entry = { ...old, term, note: change.note ?? old.note, keep, texts };
    if (at < 0) entries.push(next);
    else if (!sameEntry(old, next)) entries[at] = { ...next, updatedAt: now };
  }
  const terms = new Map<string, Entry>();
  for (const entry of entries) {
    const other = terms.get(termKey(entry.term));
    if (other) {
      const [held, wanted] = before.entries.includes(entry) ? [entry, other] : [other, entry];
      throw err(409, "conflict", `The glossary has '${held.term}' already`, { term: wanted.term });
    }
    terms.set(termKey(entry.term), entry);
  }
  if (entries.length > GLOSSARY_MAX_ENTRIES) {
    throw err(400, "validation", `A glossary holds at most ${GLOSSARY_MAX_ENTRIES} entries, and this would make ${entries.length}`, {
      limit: GLOSSARY_MAX_ENTRIES,
    });
  }
  return { ...before, entries };
}

const sameEntry = (a: Entry, b: Entry) =>
  a.term === b.term && a.note === b.note && a.keep === b.keep && a.texts.size === b.texts.size && [...a.texts].every(([id, text]) => b.texts.get(id) === text);

// The languages in which an entry of `after` has another text than it had, or a new one a text. An entry
// that goes takes its texts with it, as a string does.
function languagesWritten(before: Glossary, after: Glossary): Language[] {
  const old = new Map(before.entries.map((entry) => [entry.id, entry]));
  const written = after.entries.filter((entry) => old.get(entry.id) !== entry);
  return before.languages.filter((l) => !l.is_base && written.some((entry) => old.get(entry.id)?.texts.get(l.id) !== entry.texts.get(l.id)));
}

// translations in one statement, bound as one JSON array: with 100 characters each they stay far below the
// 2 MB of a D1 value
const TEXTS_CHUNK = 1000;

// What turns the glossary `before` into `after`, for one batch, and how many entries and translations it
// touches. No statements when nothing differs.
function planChange(db: D1Database, projectId: string, before: Glossary, after: Glossary): { statements: D1PreparedStatement[]; rows: number } {
  const old = new Map(before.entries.map((entry) => [entry.id, entry]));
  const written = after.entries.filter((entry) => old.get(entry.id) !== entry);
  const there = new Set(after.entries.map((entry) => entry.id));
  const removed = before.entries.filter((entry) => !there.has(entry.id)).map((entry) => entry.id);
  const textsSet: [string, string, string][] = [];
  const textsGone: [string, string][] = [];
  for (const { id, texts } of written) {
    const had = old.get(id)?.texts ?? new Map<string, string>();
    for (const [languageId, text] of texts) if (had.get(languageId) !== text) textsSet.push([id, languageId, text]);
    for (const languageId of had.keys()) if (!texts.has(languageId)) textsGone.push([id, languageId]);
  }
  const rows = written.length + removed.length + textsSet.length + textsGone.length;
  if (!rows) return { statements: [], rows };

  const list = (sql: string, items: unknown[], ...params: unknown[]) => db.prepare(sql).bind(JSON.stringify(items), ...params);
  const statements = [
    db
      .prepare("UPDATE projects SET glossary_revision = CASE WHEN glossary_revision = ?1 THEN ?1 + 1 END WHERE id = ?2")
      .bind(before.revision, projectId),
  ];
  if (removed.length) {
    statements.push(list("DELETE FROM glossary_translations WHERE term_id IN (SELECT value FROM json_each(?1))", removed));
    statements.push(list("DELETE FROM glossary_terms WHERE id IN (SELECT value FROM json_each(?1))", removed));
  }
  for (let i = 0; i < textsGone.length; i += TEXTS_CHUNK) {
    statements.push(
      list(
        `DELETE FROM glossary_translations WHERE (term_id, language_id) IN
           (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?1))`,
        textsGone.slice(i, i + TEXTS_CHUNK),
      ),
    );
  }
  const row = ({ id, term, note, keep, updatedAt }: Entry) => [id, term, note, keep ? 1 : 0, updatedAt];
  const field = (i: number) => `json_extract(j.value, '$[${i}]')`;
  const kept = written.filter((entry) => old.has(entry.id));
  // Entries that are renamed together let go of their terms first: one may take what another gives up.
  const renamed = kept.filter((entry) => old.get(entry.id)!.term !== entry.term).map((entry) => entry.id);
  if (renamed.length > 1) statements.push(list("UPDATE glossary_terms SET term = id WHERE id IN (SELECT value FROM json_each(?1))", renamed));
  if (kept.length) {
    statements.push(
      list(
        `UPDATE glossary_terms SET term = ${field(1)}, note = ${field(2)}, keep = ${field(3)}, updated_at = ${field(4)}
         FROM json_each(?1) j WHERE glossary_terms.id = ${field(0)}`,
        kept.map(row),
      ),
    );
  }
  const added = written.filter((entry) => !old.has(entry.id));
  if (added.length) {
    statements.push(
      list(
        `INSERT INTO glossary_terms (id, project_id, term, note, keep, created_at, updated_at)
         SELECT ${field(0)}, ?2, ${field(1)}, ${field(2)}, ${field(3)}, ${field(4)}, ${field(4)} FROM json_each(?1) j`,
        added.map(row),
        projectId,
      ),
    );
  }
  for (let i = 0; i < textsSet.length; i += TEXTS_CHUNK) {
    statements.push(
      list(
        `INSERT INTO glossary_translations (term_id, language_id, text)
         SELECT ${field(0)}, ${field(1)}, ${field(2)} FROM json_each(?1) j WHERE true
         ON CONFLICT (term_id, language_id) DO UPDATE SET text = excluded.text`,
        textsSet.slice(i, i + TEXTS_CHUNK),
      ),
    );
  }
  return { statements, rows };
}

// Whether a batch failed because the glossary had changed since it was read: nothing of it was written.
const overtaken = (e: unknown) => /NOT NULL constraint failed: projects\.glossary_revision/.test(e instanceof Error ? e.message : String(e));

glossaryRoutes.patch("/:slug/glossary", async (c) => {
  const a = requireScope(c.get("actor"), "write");
  const project = await getProjectForActor(c.env, a, c.req.param("slug"));
  requirePermission(project, "edit");
  const body = await jsonObject(c);
  if (body.set === undefined && body.remove === undefined) throw err(400, "validation", "Nothing to change (supported: set, remove)");
  const set = listOf(body, "set");
  const remove = listOf(body, "remove");
  if (!remove.every((name): name is string => typeof name === "string" && name !== "")) {
    throw err(400, "validation", "remove must hold IDs or terms (strings)", { field: "remove" });
  }

  const db = c.env.DB;
  // Every change is all or nothing. One that another request overtook is planned again from what is there now.
  for (let attempt = 1; ; attempt++) {
    const before = await readGlossary(db, project.id);
    const languages = new Map(before.languages.map((l) => [l.tag.toLowerCase(), l]));
    const changes = set.map((entry, i) => {
      try {
        return changeOf(entry, languages);
      } catch (e) {
        if (e instanceof ApiError) throw err(e.status, e.code, `set[${i}]: ${e.message}`, { ...(e.details ?? {}), index: i });
        throw e;
      }
    });
    const after = changed(before, changes, remove, nowIso());
    for (const language of languagesWritten(before, after)) requireLanguage(project, language);
    const { statements, rows } = planChange(db, project.id, before, after);
    try {
      if (statements.length) await db.batch(statements);
    } catch (e) {
      if (!overtaken(e)) throw e;
      if (attempt === 5) throw err(409, "conflict", "Other requests kept changing the glossary meanwhile; nothing was written. Send the request again.");
      continue;
    }
    // as many units as for the texts of an import
    await chargeWork(c, workUnits.imported(rows));
    // a credential that may only write must not learn what the glossary holds
    return json(hasScope(a, "read") ? glossaryView(after) : { data: [], limit: GLOSSARY_MAX_ENTRIES });
  }
});

// For the batch that deletes a language: the glossary's texts in it go, and a change of the glossary that
// was planned with them is planned again.
export function forgetGlossaryLanguage(db: D1Database, language: { id: string; project_id: string }): D1PreparedStatement[] {
  return [
    db.prepare("DELETE FROM glossary_translations WHERE language_id = ?").bind(language.id),
    db.prepare("UPDATE projects SET glossary_revision = glossary_revision + 1 WHERE id = ?").bind(language.project_id),
  ];
}

// ---------- for AI translation ----------

/** The whole glossary as worker/translate.ts takes it, for each of the languages, by their IDs. */
export async function glossaryTerms(db: D1Database, projectId: string, languageIds: string[]): Promise<Map<string, Term[]>> {
  const { entries } = await readGlossary(db, projectId);
  return new Map(
    languageIds.map((id) => [id, entries.map(({ term, note, keep, texts }) => ({ term, note, keep, text: texts.get(id) ?? "" }))]),
  );
}
