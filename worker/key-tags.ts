// Tags on strings: words a project files its strings under, such as "ios" or "release-2.1". A project knows
// a tag in one spelling, that of its first use, whatever the case of the ASCII letters in later ones.

import { inList, sql, type Sql } from "./sql.ts";
import { err } from "./util.ts";

export const TAG_MAX_LENGTH = 60;
export const TAGS_PER_KEY = 20;
export const TAGS_PER_PROJECT = 500;
const FILTER_MAX_TAGS = 50;

// SQLite's NOCASE knows the letters of ASCII only
export const foldAscii = (s: string): string => s.replace(/[A-Z]/g, (ch) => ch.toLowerCase());

// Whether tags may start so. One with a hyphen in front could not be filtered by: there it says "without".
const startsTag = (text: string) => text.length <= TAG_MAX_LENGTH && !text.startsWith("-") && !/[,*\p{Cc}\p{Cs}]/u.test(text);

// A tag as it may be stored, or null.
function cleanTag(value: unknown): string | null {
  const tag = typeof value === "string" ? value.trim() : "";
  return tag !== "" && startsTag(tag) ? tag : null;
}

const TAG_RULE = `A tag has 1 to ${TAG_MAX_LENGTH} characters, does not start with a hyphen, and holds no comma, asterisk or control character`;

export function tagField(body: Record<string, unknown>, field: string): string {
  const tag = cleanTag(body[field]);
  if (tag === null) throw err(400, "validation", TAG_RULE, { field });
  return tag;
}

/** The tags a request gives a string, each once; undefined when it does not say. */
export function tagsField(body: Record<string, unknown>, field = "tags"): string[] | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw err(400, "validation", `${field} must be an array of tags`, { field });
  const tags = new Map<string, string>();
  for (const item of value) {
    const tag = cleanTag(item);
    if (tag === null) throw err(400, "validation", TAG_RULE, { field, ...(typeof item === "string" ? { tag: item.slice(0, 100) } : {}) });
    if (!tags.has(foldAscii(tag))) tags.set(foldAscii(tag), tag);
  }
  if (tags.size > TAGS_PER_KEY) throw err(400, "validation", `A string has at most ${TAGS_PER_KEY} tags`, { field });
  return [...tags.values()];
}

// ---------- patterns ----------

// Tags by their names, and by what they start with: "release-*" is every tag that starts with "release-".
export type TagPatterns = { names: string[]; starts: string[] };
// A string with any tag of `any`, when there are some, and with none of `none`.
export type TagFilter = { any: TagPatterns; none: TagPatterns };

const isEmpty = ({ names, starts }: TagPatterns) => !names.length && !starts.length;

function readPatterns(items: string[], field: string): TagPatterns {
  const patterns: TagPatterns = { names: [], starts: [] };
  for (const item of items) {
    const open = item.endsWith("*");
    const name = open ? item.slice(0, -1) : item;
    // "*" alone is every tag
    if (!startsTag(name) || (!open && name === "")) {
      throw err(400, "validation", `'${item.slice(0, 100)}' is no tag. ${TAG_RULE}; an asterisk at the end stands for every tag that starts so`, { field });
    }
    (open ? patterns.starts : patterns.names).push(name);
  }
  return patterns;
}

/** The tags to take off strings: names, and with an asterisk at the end every tag that starts so. */
export function tagPatternsField(body: Record<string, unknown>, field = "tags"): TagPatterns {
  const value = body[field];
  if (!Array.isArray(value) || value.length === 0 || value.length > FILTER_MAX_TAGS || !value.every((v) => typeof v === "string")) {
    throw err(400, "validation", `${field} must be an array of 1 to ${FILTER_MAX_TAGS} tags`, { field });
  }
  return readPatterns(value.map((v: string) => v.trim()), field);
}

/** The filter `tag` of a list: "ios,release-*,-old" is a string with ios or any release tag, and without old. */
export function parseTagFilter(raw: string | null | undefined, field = "tag"): TagFilter | null {
  const items = (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!items.length) return null;
  if (items.length > FILTER_MAX_TAGS) throw err(400, "validation", `${field} takes at most ${FILTER_MAX_TAGS} tags`, { field });
  return {
    any: readPatterns(items.filter((item) => !item.startsWith("-")), field),
    none: readPatterns(items.filter((item) => item.startsWith("-")).map((item) => item.slice(1).trim()), field),
  };
}

/** Whether the tag in the column `column` is one of the patterns'. */
export function tagMatches(column: Sql, { names, starts }: TagPatterns): Sql {
  return sql`(${column} IN ${inList(names)} OR EXISTS (SELECT 1 FROM json_each(${JSON.stringify(starts)}) s
    WHERE substr(${column}, 1, length(s.value)) = s.value COLLATE NOCASE))`;
}

/** The conditions of a tag filter on the string `k`. */
export function tagConditions({ any, none }: TagFilter): Sql[] {
  const has = (patterns: TagPatterns) => sql`EXISTS (SELECT 1 FROM key_tags kt WHERE kt.key_id = k.id AND ${tagMatches(sql`kt.tag`, patterns)})`;
  return [...(isEmpty(any) ? [] : [has(any)]), ...(isEmpty(none) ? [] : [sql`NOT ${has(none)}`])];
}

// ---------- reading and writing ----------

/** A column with the tags of the string `k`, as a JSON array in their order. */
export const TAGS_COLUMN = sql`(SELECT json_group_array(tag) FROM (SELECT tag FROM key_tags WHERE key_id = k.id ORDER BY tag))`;

/** Adds tags to strings that are there: `pairs` selects a `key_id` and a `tag` for each. */
export const addTags = (pairs: Sql): Sql => sql`INSERT INTO key_tags (key_id, tag, project_id)
  SELECT k.id, COALESCE((SELECT o.tag FROM key_tags o WHERE o.project_id = k.project_id AND o.tag = p.tag LIMIT 1), p.tag), k.project_id
  FROM (${pairs}) p JOIN keys k ON k.id = p.key_id WHERE true ON CONFLICT (key_id, tag) DO NOTHING`;

/** The same tags for several strings, by their IDs. */
export const tagStrings = (keyIds: string[], tags: string[]): Sql =>
  addTags(sql`SELECT i.value AS key_id, g.value AS tag FROM json_each(${JSON.stringify(keyIds)}) i JOIN json_each(${JSON.stringify(tags)}) g`);

/** For one batch: gives a string these tags and no others. */
export const replaceTags = (keyId: string, tags: string[]): Sql[] => [
  sql`DELETE FROM key_tags WHERE key_id = ${keyId} AND tag NOT IN ${inList(tags)}`,
  ...(tags.length ? [tagStrings([keyId], tags)] : []),
];

/** Refuses tags that are new to a project which has as many as it may. */
export async function checkTagRoom(db: D1Database, projectId: string, tags: string[]): Promise<void> {
  if (!tags.length) return;
  const isNew = sql`NOT EXISTS (SELECT 1 FROM key_tags o WHERE o.project_id = ${projectId} AND o.tag = j.value)`;
  const added = await sql`SELECT COUNT(*) AS n FROM json_each(${JSON.stringify(tags)}) j WHERE ${isNew}`.on(db).first<{ n: number }>();
  if (!added?.n) return;
  const there = await sql`SELECT COUNT(DISTINCT tag) AS n FROM key_tags WHERE project_id = ${projectId}`.on(db).first<{ n: number }>();
  if ((there?.n ?? 0) + added.n <= TAGS_PER_PROJECT) return;
  throw err(409, "conflict", `This project has ${there?.n} of the ${TAGS_PER_PROJECT} tags it may have. Use one of them, or rename or delete some first.`, {
    tags: there?.n,
    limit: TAGS_PER_PROJECT,
  });
}
