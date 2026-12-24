// What the translation memory has for a text. Nothing is copied into it: these queries read the strings of the
// owner's projects as they are now, and the entries that came from TMX files (table memory_entries).
//
// SQLite's full text search is no way to do this, because a database with virtual tables cannot be exported, and
// exports are the backup. So a query reads every base text the owner has. With the index on
// translations (language_id, text) it finds the texts in the index alone, and an exact text without a scan.
import { D1_LIST_CHUNK } from "../util.ts";
import { plainTag, tagsLike } from "./languages.ts";
import { lengthsLike, likenessTo, probes } from "./similarity.ts";

export type MemoryScope = {
  ownerId: string;
  // the projects that the reader can open and that share their texts; others of the owner's are not looked into
  projectIds: string[];
  // tags of languages. The projects with this base language count, also where they write it en-US for en
  baseLanguage: string;
};

export type Candidate = {
  source: string;
  text: string;
  // reviewed is what the app calls approved
  state: "translated" | "reviewed";
  by_person: boolean;
  updated_at: string;
  from: { type: "string"; project: string; name: string; namespace: string; key: string } | { type: "file"; name: string };
};
export type Match = Candidate & { score: number };

// The approved translations of one source text in one language, the most used first. `agreed` is the only one
// there is, or null where they differ, since nobody can tell then which is right.
export type Approved = { source: string; language: string; agreed: string | null; texts: string[] };

// ---------- similar texts ----------

const MAX_CANDIDATES = 200;
// Texts can have 100,000 characters. With fewer candidates of long ones, an answer stays below some megabytes.
const MAX_ANSWER = 1_000_000;
const MAX_MATCHES = 5;
const LEAST_SCORE = 0.5;

// The share of the probes that a text needs to be looked at. One that is half like the source has about a
// third of them, by chance also less.
const LEAST_PROBES = 0.3;

// `hits` stands for how many probes are in the text `source`. The order is close to the score that JavaScript
// works out: twice what both texts share, by the length of both.
const similarSql = (hits: (source: string) => string) => {
  const isLike = (source: string) => `length(${source}) BETWEEN ?5 AND ?6 AND ${hits(source)} >= ?7`;
  const rank = (source: string) => `(${source} = ?8) + (${hits(source)}) * 1.0 / (length(?8) + length(${source}))`;
  // CROSS JOIN keeps the order: the cheap test of a text first, and its translation only when that passes.
  // Where many strings have the same text and translation, max() picks the one to show: approved, then newest.
  return `
    WITH pairs AS (
      SELECT bl.id AS base_id, tl.id AS language_id
      FROM projects p
      JOIN languages bl ON bl.project_id = p.id AND bl.is_base = 1 AND bl.tag IN (SELECT value FROM json_each(?3))
      JOIN languages tl ON tl.project_id = p.id AND tl.is_base = 0 AND tl.tag IN (SELECT value FROM json_each(?4))
      WHERE p.owner_id = ?1 AND p.id IN (SELECT value FROM json_each(?2))
    ), found AS (
      SELECT b.text AS source, t.text AS text, t.state AS state, t.mt AS mt, t.updated_at AS updated_at, t.key_id AS key_id,
        NULL AS file_name, ${rank("b.text")} AS rank, max((t.state = 'reviewed') || t.updated_at) AS best
      FROM pairs
      CROSS JOIN translations b ON b.language_id = pairs.base_id
      CROSS JOIN translations t ON t.key_id = b.key_id AND t.language_id = pairs.language_id
      WHERE ${isLike("b.text")} AND b.key_id <> ?9 AND t.text <> '' AND (t.state = 'reviewed' OR t.mt = 0)
      GROUP BY b.text, t.text
      UNION ALL
      SELECT e.source, e.text, 'reviewed', 0, e.updated_at, NULL, e.file_name, ${rank("e.source")}, NULL
      FROM memory_entries e
      WHERE e.owner_id = ?1 AND e.source_language = ?10 AND e.language = ?11 AND ${isLike("e.source")}
    )
    SELECT f.source, f.text, f.state, f.mt, f.updated_at, f.file_name, k.namespace, k.key, p.slug, p.name
    FROM (SELECT * FROM found ORDER BY rank DESC, updated_at DESC LIMIT ?12) f
    LEFT JOIN keys k ON k.id = f.key_id
    LEFT JOIN projects p ON p.id = k.project_id`;
};

type CandidateRow = {
  source: string;
  text: string;
  state: "translated" | "reviewed";
  mt: number;
  updated_at: string;
  file_name: string | null;
  namespace: string | null;
  key: string | null;
  slug: string | null;
  name: string | null;
};

export type SimilarQuery = MemoryScope & {
  language: string;
  text: string;
  // the string that the matches are for, which is no match of its own
  exceptKeyId?: string;
};

/**
 * Translations that may be of a text like `text`, at most 200, the likeliest first: approved ones, those that
 * people wrote, and the entries of files. Those of AI that nobody approved are not among them.
 */
export async function findCandidates(db: D1Database, query: SimilarQuery): Promise<Candidate[]> {
  const { ownerId, projectIds, baseLanguage, language, text, exceptKeyId = "" } = query;
  const pieces = probes(text);
  if (!pieces.length) return [];
  const { least, most } = lengthsLike(text);
  const values = [
    ownerId,
    JSON.stringify(projectIds),
    JSON.stringify(tagsLike(baseLanguage)),
    JSON.stringify(tagsLike(language)),
    least,
    most,
    Math.max(1, Math.floor(pieces.length * LEAST_PROBES)),
    text,
    exceptKeyId,
    plainTag(baseLanguage),
    plainTag(language),
    Math.min(MAX_CANDIDATES, Math.max(MAX_MATCHES, Math.floor(MAX_ANSWER / most))),
  ];
  // LIKE does not mind the case of A to Z, which saves a lower() of every text
  const hits = (source: string) => `(${pieces.map((_, i) => `(${source} LIKE ?${values.length + i + 1})`).join(" + ")})`;
  const { results } = await db
    .prepare(similarSql(hits))
    .bind(...values, ...pieces.map((piece) => `%${piece}%`))
    .all<CandidateRow>();
  return results.map((row) => ({
    source: row.source,
    text: row.text,
    state: row.state,
    by_person: row.mt === 0,
    updated_at: row.updated_at,
    from:
      row.file_name === null
        ? { type: "string", project: row.slug ?? "", name: row.name ?? "", namespace: row.namespace ?? "", key: row.key ?? "" }
        : { type: "file", name: row.file_name },
  }));
}

/** The candidates that are at least half like the text, best first, each translation once. */
export function bestMatches(text: string, candidates: Candidate[], limit = MAX_MATCHES): Match[] {
  const scoreOf = likenessTo(text);
  const order = (match: Match) => `${match.state === "reviewed" ? 1 : 0}${match.updated_at}`;
  const matches = candidates
    .map((candidate): Match => ({ ...candidate, score: scoreOf(candidate.source) }))
    .filter((match) => match.score >= LEAST_SCORE)
    .sort((a, b) => b.score - a.score || (order(a) < order(b) ? 1 : order(a) > order(b) ? -1 : 0));
  // a translation says nothing new when a better match has it already
  const seen = new Set<string>();
  const best = matches.filter((match) => !seen.has(match.text) && seen.add(match.text)).slice(0, limit);
  return best.map((match) => ({ ...match, score: Math.round(match.score * 100) / 100 }));
}

/** What stands beside a string: the translations of the texts most like its own. */
export const findMatches = async (db: D1Database, query: SimilarQuery, limit = MAX_MATCHES): Promise<Match[]> =>
  bestMatches(query.text, await findCandidates(db, query), limit);

// ---------- the same text ----------

const MAX_VARIANTS = 5;
// D1 takes 2 MB in one value, and a character takes at most three bytes in it, or six as JSON writes some
const MAX_LIST = 300_000;

// IN, not a join on the list: without an index on the text SQLite then reads the base texts once, not once for
// each text that is asked for.
const APPROVED_SQL = `
  WITH bases AS (
    SELECT p.id AS project_id, bl.id AS base_id
    FROM projects p
    JOIN languages bl ON bl.project_id = p.id AND bl.is_base = 1 AND bl.tag IN (SELECT value FROM json_each(?3))
    WHERE p.owner_id = ?1 AND p.id IN (SELECT value FROM json_each(?2))
  ), approved AS (
    SELECT b.text AS source, a.value ->> 1 AS language, t.text AS text, count(*) AS uses, max(t.updated_at) AS updated_at
    FROM bases
    CROSS JOIN translations b ON b.language_id = bases.base_id AND b.text IN (SELECT value FROM json_each(?5))
    CROSS JOIN languages tl ON tl.project_id = bases.project_id AND tl.is_base = 0
    CROSS JOIN json_each(?4) a ON a.value ->> 0 = lower(tl.tag)
    CROSS JOIN translations t ON t.key_id = b.key_id AND t.language_id = tl.id
    WHERE t.state = 'reviewed' AND t.text <> ''
    GROUP BY 1, 2, 3
    UNION ALL
    SELECT e.source, a.value ->> 1, e.text, 1, e.updated_at
    FROM json_each(?7) a
    CROSS JOIN memory_entries e ON e.owner_id = ?1 AND e.source_language = ?6 AND e.language = a.value ->> 0
      AND e.source IN (SELECT value FROM json_each(?5))
  )
  SELECT source, language, text FROM (
    SELECT *, row_number() OVER (PARTITION BY source, language ORDER BY uses DESC, updated_at DESC, text) AS place
    FROM (SELECT source, language, text, sum(uses) AS uses, max(updated_at) AS updated_at FROM approved GROUP BY 1, 2, 3)
  )
  WHERE place <= ?8
  ORDER BY source, language, place`;

// Lists of texts that each fit into one value
function listsOf(texts: string[]): string[][] {
  const lists: string[][] = [];
  let left = 0;
  for (const text of new Set(texts)) {
    if (!text) continue;
    if (!lists.length || text.length > left || lists[lists.length - 1].length === D1_LIST_CHUNK) {
      lists.push([]);
      left = MAX_LIST;
    }
    lists[lists.length - 1].push(text);
    left -= text.length;
  }
  return lists;
}

/**
 * The approved translations of exactly these texts into these languages, with those of the entries of files,
 * whose translations count as approved. A text or a language that has none is not in the answer. It takes one
 * call to the database for 500 texts, and for more.
 */
export async function findApproved(
  db: D1Database,
  { ownerId, projectIds, baseLanguage, languages, texts }: MemoryScope & { languages: string[]; texts: string[] },
): Promise<Approved[]> {
  const lists = listsOf(texts);
  if (!lists.length || !languages.length) return [];
  const statement = db.prepare(APPROVED_SQL);
  const answers = await db.batch<{ source: string; language: string; text: string }>(
    lists.map((list) =>
      statement.bind(
        ownerId,
        JSON.stringify(projectIds),
        JSON.stringify(tagsLike(baseLanguage)),
        // each tag that a project can have, with the one that was asked for
        JSON.stringify(languages.flatMap((language) => tagsLike(language).map((tag) => [tag, language]))),
        JSON.stringify(list),
        plainTag(baseLanguage),
        JSON.stringify(languages.map((language) => [plainTag(language), language])),
        MAX_VARIANTS,
      ),
    ),
  );
  const found = new Map<string, Approved>();
  for (const { source, language, text } of answers.flatMap(({ results }) => results)) {
    const id = JSON.stringify([source, language]);
    const known = found.get(id);
    if (known) {
      known.texts.push(text);
      known.agreed = null;
    } else {
      found.set(id, { source, language, agreed: text, texts: [text] });
    }
  }
  return [...found.values()];
}
