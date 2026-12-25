// Which strings of a project a request is about. Lists, the matrix, the checks, exports and actions on many
// strings (worker/routes/bulk.ts) all read their filters here, so that the same filter means the same
// strings everywhere.

import { foldAscii, tagConditions, type TagFilter } from "./key-tags.ts";
import { allOf, inList, raw, sql, type Sql } from "./sql.ts";
import { D1_LIST_CHUNK, MAX_KEY_LENGTH, err } from "./util.ts";

const STATES = ["untranslated", "translated", "reviewed"] as const;
export type State = (typeof STATES)[number];

export type KeyFilter = {
  namespace?: string | null;
  // in the name of the string
  q?: string | null;
  // in its name, its base text or its text in one of `languages`
  search?: string | null;
  tag?: TagFilter | null;
  // the text in one of `languages` has one of these states, or is missing; a string without a text is untranslated
  states?: State[];
  missing?: boolean;
  // somebody asked something about the string that is still open
  comments?: "open" | null;
  // the IDs of the languages that search, states, missing and comments look at; without them, comments
  // looks at every language. What is asked about the string as a whole or about its base text counts
  // whatever the languages: every other text is made from that one.
  languages?: string[];
  // these strings only, by their IDs
  ids?: string[];
};

export function validState(state: string): State {
  if ((STATES as readonly string[]).includes(state)) return state as State;
  throw err(400, "validation", `state must be one of: ${STATES.join(", ")}`, { field: "state" });
}

/** The states a filter names, with commas between; none when there is no filter. */
export const parseStates = (value: string | null | undefined): State[] => [
  ...new Set((value ?? "").split(",").map((s) => s.trim()).filter(Boolean).map(validState)),
];

/** What a filter says of comments: strings with open threads, or nothing. */
export function parseComments(value: string | null | undefined): "open" | null {
  if (!value) return null;
  if (value === "open") return value;
  throw err(400, "validation", "comments must be: open", { field: "comments" });
}

export const SEARCH_MAX_LENGTH = 500;

export function checkSearch(search: string | null): string | null {
  if (search && search.length > SEARCH_MAX_LENGTH) {
    throw err(400, "validation", `search must be at most ${SEARCH_MAX_LENGTH} characters`, { field: "search" });
  }
  return search;
}

// D1 refuses a LIKE pattern over 50 bytes. A longer search compares the text as it is, so its % and _
// stand for themselves.
const LIKE_PATTERN_MAX_BYTES = 50;

function nameContains(q: string): Sql {
  const pattern = `%${q}%`;
  return new TextEncoder().encode(pattern).length <= LIKE_PATTERN_MAX_BYTES ? sql`k.key LIKE ${pattern}` : sql`instr(lower(k.key), lower(${q})) > 0`;
}

// How many letters a search folds at most: each nests the expression two levels deeper, and D1 takes
// 100 levels.
const SEARCH_FOLDS = 32;

/**
 * The condition that a column holds the text of a search, whatever the case of the letters. SQLite's
 * lower() knows the letters of ASCII only, so every other letter of the search is folded by itself: its
 * capital becomes the small letter, both in the search and in what is searched. Past SEARCH_FOLDS of
 * them, the rest are compared as typed.
 */
export function searchIn(search: string): (column: string) => Sql {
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
  const text = foldAscii(Array.from(search, (letter) => folds.get(letter) ?? letter).join(""));
  return (column) => {
    const folded = [...folds].reduce((inner, [from, to]) => `replace(${inner}, ${chars(from)}, ${chars(to)})`, `lower(${column})`);
    return sql`instr(${raw(folded)}, ${text}) > 0`;
  };
}

// The text is in the string's name, its base text or its text in one of the languages.
function showsText(search: string, languages: string[]): Sql {
  const has = searchIn(search);
  return sql`(${has("k.key")} OR EXISTS (SELECT 1 FROM translations st JOIN languages sl ON sl.id = st.language_id
    WHERE st.key_id = k.id AND (sl.is_base = 1 OR sl.id IN ${inList(languages)}) AND ${has("st.text")}))`;
}

// A string has at most one text in a language, so counting them finds the languages without one.
const lacks = (languages: string[], there: Sql): Sql =>
  sql`(SELECT COUNT(*) FROM translations ft WHERE ft.key_id = k.id AND ft.language_id IN ${inList(languages)} AND ${there}) < ${languages.length}`;

function inStates(states: State[], languages: string[]): Sql {
  const written = states.filter((state) => state !== "untranslated");
  const conditions = [
    ...(states.includes("untranslated") ? [lacks(languages, sql`ft.state <> 'untranslated'`)] : []),
    ...(written.length
      ? [
          sql`EXISTS (SELECT 1 FROM translations ft WHERE ft.key_id = k.id AND ft.language_id IN ${inList(languages)}
            AND ft.state IN ${inList(written)})`,
        ]
      : []),
  ];
  return conditions.length === 1 ? conditions[0] : sql`(${conditions[0]} OR ${conditions[1]})`;
}

// Comments `oc` that begin a thread nobody closed, as the index on them has it (idx_comments_open).
export const OPEN_THREAD = raw("oc.thread_id IS NULL AND oc.resolved_at IS NULL");

function hasOpenThread(projectId: string, languages: string[] | undefined): Sql {
  const about = languages
    ? sql`(oc.language_id IS NULL OR oc.language_id IN ${inList(languages)}
        OR oc.language_id = (SELECT id FROM languages WHERE project_id = ${projectId} AND is_base = 1))`
    : sql`true`;
  return sql`k.id IN (SELECT oc.key_id FROM comments oc WHERE oc.project_id = ${projectId} AND ${OPEN_THREAD} AND ${about})`;
}

/** The condition on `keys k` that a filter stands for. */
export function keysWhere(projectId: string, filter: KeyFilter): Sql {
  const languages = filter.languages ?? [];
  const conditions = [sql`k.project_id = ${projectId}`];
  if (filter.ids) conditions.push(sql`k.id IN ${inList(filter.ids)}`);
  if (filter.namespace) conditions.push(sql`k.namespace = ${filter.namespace}`);
  if (filter.q) conditions.push(nameContains(filter.q));
  if (filter.tag) conditions.push(...tagConditions(filter.tag));
  if (filter.comments) conditions.push(hasOpenThread(projectId, filter.languages));
  if (filter.missing) conditions.push(lacks(languages, sql`ft.text <> ''`));
  if (filter.states?.length) conditions.push(inStates(filter.states, languages));
  // last, as allOf wants the one that nests the most
  if (filter.search) conditions.push(showsText(filter.search, languages));
  return allOf(conditions);
}

/** The strings after a cursor, in the order of the lists: by namespace and name. */
export const after = (cursor: [namespace: string, key: string] | null): Sql =>
  cursor ? sql`(k.namespace, k.key) > (${cursor[0]}, ${cursor[1]})` : sql`true`;

// ---------- strings by their names ----------

export type Name = { namespace: string; key: string };
// as every route that writes one holds it to
const MAX_NAMESPACE_LENGTH = 200;

/** The strings a request names, each once; `namespace` can be left out for "default". */
export function namesField(body: Record<string, unknown>, most: number, field = "keys"): Name[] {
  const value = body[field];
  if (!Array.isArray(value) || value.length === 0) {
    throw err(400, "validation", `${field} must be a non-empty array of { namespace, key }`, { field });
  }
  if (value.length > most) throw err(400, "validation", `Too many ${field} in one request (max ${most}); split them`, { field });
  const names = new Map<string, Name>();
  for (const [i, item] of value.entries()) {
    if (item === null || typeof item !== "object") throw err(400, "validation", `${field}[${i}] must be an object with key and namespace`, { field: `${field}[${i}]` });
    const { key, namespace = "default" }: { key?: unknown; namespace?: unknown } = item;
    if (typeof key !== "string" || key === "" || key.length > MAX_KEY_LENGTH) {
      throw err(400, "validation", `${field}[${i}].key must be the name of a string, 1 to ${MAX_KEY_LENGTH} characters`, { field: `${field}[${i}].key` });
    }
    if (typeof namespace !== "string" || namespace === "" || namespace.length > MAX_NAMESPACE_LENGTH) {
      throw err(400, "validation", `${field}[${i}].namespace must be the name of a namespace, 1 to ${MAX_NAMESPACE_LENGTH} characters`, { field: `${field}[${i}].namespace` });
    }
    names.set(JSON.stringify([namespace, key]), { namespace, key });
  }
  return [...names.values()];
}

/** The IDs of the strings with these names, and the names that no string has. */
export async function findNames(db: D1Database, projectId: string, names: Name[]): Promise<{ ids: string[]; missing: Name[] }> {
  const ids: string[] = [];
  const missing: Name[] = [];
  for (let i = 0; i < names.length; i += D1_LIST_CHUNK) {
    const chunk = names.slice(i, i + D1_LIST_CHUNK);
    const { results } = await sql`SELECT k.id FROM json_each(${JSON.stringify(chunk.map((n) => [n.namespace, n.key]))}) j
      LEFT JOIN keys k ON k.project_id = ${projectId} AND k.namespace = json_extract(j.value, '$[0]') AND k.key = json_extract(j.value, '$[1]')
      ORDER BY j.key`.on(db).all<{ id: string | null }>();
    for (const [n, { id }] of results.entries()) {
      if (id === null) missing.push(chunk[n]);
      else ids.push(id);
    }
  }
  return { ids, missing };
}
