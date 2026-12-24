// What the translation memory has for a text. Nothing is copied into it: these queries read the strings of the
// owner's projects as they are now, and the entries that came from TMX files (table memory_entries).
//
// SQLite's full text search is no way to do this, because a database with virtual tables cannot be exported, and
// exports are the backup. So a query reads every base text the owner has. With the index on
// translations (language_id, text) it finds the texts in the index alone, and an exact text without a scan.
import { listsThatFit } from "../util.ts";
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

// The projects of the owner (?1) that count (?2), with their base language, written in one of these ways (?3).
const BASES_SQL = `bases AS (
    SELECT p.id AS project_id, bl.id AS base_id
    FROM projects p
    JOIN languages bl ON bl.project_id = p.id AND bl.is_base = 1 AND bl.tag IN (SELECT value FROM json_each(?3))
    WHERE p.owner_id = ?1 AND p.id IN (SELECT value FROM json_each(?2))
  )`;

// Each tag that a project can have for these languages, and each that an entry has, with the one asked for.
const tagsIn = (languages: string[]) => JSON.stringify(languages.flatMap((language) => tagsLike(language).map((tag) => [tag, language])));
const plainTagsIn = (languages: string[]) => JSON.stringify(languages.map((language) => [plainTag(language), language]));

// `hits` stands for how many probes are in the text `source`. The order is close to the score that JavaScript
// works out: twice what both texts share, by the length of both.
const similarSql = (hits: (source: string) => string, several: boolean) => {
  const isLike = (source: string) => `length(${source}) BETWEEN ?5 AND ?6 AND ${hits(source)} >= ?7`;
  const rank = (source: string) => `(${source} = ?8) + (${hits(source)}) * 1.0 / (length(?8) + length(${source}))`;
  // For one language SQLite keeps only the best while it reads. Numbering the rows of each language sorts them all.
  const first = several
    ? "SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY language ORDER BY rank DESC, updated_at DESC) AS place FROM found) WHERE place <= ?12"
    : "SELECT * FROM found ORDER BY rank DESC, updated_at DESC LIMIT ?12";
  // CROSS JOIN keeps the order: the cheap test of a text first, once for all languages, and its translations only
  // when that passes. Where many strings have the same text and translation, max() picks the one to show:
  // approved, then newest.
  return `
    WITH ${BASES_SQL}, targets AS MATERIALIZED (
      SELECT bases.base_id, tl.id AS language_id, a.value ->> 1 AS language
      FROM bases JOIN languages tl ON tl.project_id = bases.project_id AND tl.is_base = 0 JOIN json_each(?4) a ON a.value ->> 0 = lower(tl.tag)
    ), found AS (
      SELECT tl.language, b.text AS source, t.text AS text, t.state AS state, t.mt AS mt, t.updated_at AS updated_at,
        t.key_id AS key_id, NULL AS file_name, ${rank("b.text")} AS rank, max((t.state = 'reviewed') || t.updated_at) AS best
      FROM bases
      CROSS JOIN translations b ON b.language_id = bases.base_id
      CROSS JOIN targets tl ON tl.base_id = bases.base_id
      CROSS JOIN translations t ON t.key_id = b.key_id AND t.language_id = tl.language_id
      WHERE ${isLike("b.text")} AND b.key_id NOT IN (SELECT value FROM json_each(?9)) AND t.text <> '' AND (t.state = 'reviewed' OR (t.mt = 0 AND ?13 = 0))
      GROUP BY 1, b.text, t.text
      UNION ALL
      SELECT a.value ->> 1, e.source, e.text, 'reviewed', 0, e.updated_at, NULL, e.file_name, ${rank("e.source")}, NULL
      FROM json_each(?11) a
      CROSS JOIN memory_entries e ON e.owner_id = ?1 AND e.source_language = ?10 AND e.language = a.value ->> 0
      WHERE ${isLike("e.source")}
    )
    SELECT f.language, f.source, f.text, f.state, f.mt, f.updated_at, f.file_name, k.namespace, k.key, p.slug, p.name
    FROM (${first}) f
    LEFT JOIN keys k ON k.id = f.key_id
    LEFT JOIN projects p ON p.id = k.project_id
    ORDER BY f.language, f.rank DESC, f.updated_at DESC`;
};

type CandidateRow = {
  language: string;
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

type Search = MemoryScope & {
  languages: string[];
  text: string;
  // strings that are no matches themselves
  exceptKeyIds: string[];
  // leaves out what people wrote and nobody approved
  approvedOnly: boolean;
  // candidates for each language
  most: number;
};

// null for a text without words, which is like no other
function searchFor(db: D1Database, { ownerId, projectIds, baseLanguage, languages, text, exceptKeyIds, approvedOnly, most }: Search): D1PreparedStatement | null {
  const pieces = probes(text);
  if (!pieces.length) return null;
  const lengths = lengthsLike(text);
  const values = [
    ownerId,
    JSON.stringify(projectIds),
    JSON.stringify(tagsLike(baseLanguage)),
    tagsIn(languages),
    lengths.least,
    lengths.most,
    Math.max(1, Math.floor(pieces.length * LEAST_PROBES)),
    text,
    JSON.stringify(exceptKeyIds),
    plainTag(baseLanguage),
    plainTagsIn(languages),
    Math.min(most, Math.max(MAX_MATCHES, Math.floor(MAX_ANSWER / lengths.most))),
    approvedOnly ? 1 : 0,
  ];
  // LIKE does not mind the case of A to Z, which saves a lower() of every text
  const hits = (source: string) => `(${pieces.map((_, i) => `(${source} LIKE ?${values.length + i + 1})`).join(" + ")})`;
  return db.prepare(similarSql(hits, languages.length > 1)).bind(...values, ...pieces.map((piece) => `%${piece}%`));
}

const candidateOf = (row: CandidateRow): Candidate => ({
  source: row.source,
  text: row.text,
  state: row.state,
  by_person: row.mt === 0,
  updated_at: row.updated_at,
  from:
    row.file_name === null
      ? { type: "string", project: row.slug ?? "", name: row.name ?? "", namespace: row.namespace ?? "", key: row.key ?? "" }
      : { type: "file", name: row.file_name },
});

/**
 * Translations that may be of a text like `text`, at most 200, the likeliest first: approved ones, those that
 * people wrote, and the entries of files. Those of AI that nobody approved are not among them.
 */
export async function findCandidates(db: D1Database, { language, exceptKeyId, ...query }: SimilarQuery): Promise<Candidate[]> {
  const search = searchFor(db, { ...query, languages: [language], exceptKeyIds: exceptKeyId ? [exceptKeyId] : [], approvedOnly: false, most: MAX_CANDIDATES });
  return search ? (await search.all<CandidateRow>()).results.map(candidateOf) : [];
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

const FEW_CANDIDATES = 40;

/**
 * For AI: what people approved for texts like these, the best of each text and language first, by
 * `language\ntext`. It takes one call to the database, and reads every base text once for each of the texts.
 */
export async function findLike(db: D1Database, query: MemoryScope & Pick<Search, "languages" | "exceptKeyIds"> & { texts: string[] }, limit: number): Promise<Map<string, Match[]>> {
  const { texts, ...rest } = query;
  const searches = texts.flatMap((text) => {
    const search = searchFor(db, { ...rest, text, approvedOnly: true, most: FEW_CANDIDATES });
    return search ? [{ text, search }] : [];
  });
  const found = new Map<string, Match[]>();
  if (!searches.length) return found;
  const answers = await db.batch<CandidateRow>(searches.map(({ search }) => search));
  for (const [i, { text }] of searches.entries()) {
    for (const language of rest.languages) {
      const matches = bestMatches(text, answers[i].results.filter((row) => row.language === language).map(candidateOf), limit);
      if (matches.length) found.set(`${language}\n${text}`, matches);
    }
  }
  return found;
}

/** How many texts such a search reads: the base texts, and the entries of files in these languages. */
export const countRead = (db: D1Database, { ownerId, projectIds, baseLanguage, languages }: MemoryScope & { languages: string[] }): D1PreparedStatement =>
  db
    .prepare(
      `WITH ${BASES_SQL} SELECT (SELECT COUNT(*) FROM bases CROSS JOIN translations b ON b.language_id = bases.base_id)
        + (SELECT COUNT(*) FROM json_each(?4) a CROSS JOIN memory_entries e ON e.owner_id = ?1 AND e.source_language = ?5 AND e.language = a.value ->> 0) AS n`,
    )
    .bind(ownerId, JSON.stringify(projectIds), JSON.stringify(tagsLike(baseLanguage)), plainTagsIn(languages), plainTag(baseLanguage));

// ---------- the same text ----------

const MAX_VARIANTS = 5;

// IN, not a join on the list: without an index on the text SQLite then reads the base texts once, not once for
// each text that is asked for. `exact` tells the translations into the very tag that is asked for: an app with es
// and es-ES has a reason for both, so the other one counts only where this one has nothing.
const APPROVED_SQL = `
  WITH ${BASES_SQL}, approved AS (
    SELECT b.text AS source, a.value ->> 1 AS language, t.text AS text, count(*) AS uses, max(t.updated_at) AS updated_at,
      a.value ->> 0 = lower(a.value ->> 1) AS exact
    FROM bases
    CROSS JOIN translations b ON b.language_id = bases.base_id AND b.text IN (SELECT value FROM json_each(?5))
    CROSS JOIN languages tl ON tl.project_id = bases.project_id AND tl.is_base = 0
    CROSS JOIN json_each(?4) a ON a.value ->> 0 = lower(tl.tag)
    CROSS JOIN translations t ON t.key_id = b.key_id AND t.language_id = tl.id
    WHERE t.state = 'reviewed' AND t.text <> '' AND b.key_id NOT IN (SELECT value FROM json_each(?9))
    GROUP BY 1, 2, 3, 6
    UNION ALL
    SELECT e.source, a.value ->> 1, e.text, 1, e.updated_at, lower(e.language) = lower(a.value ->> 1)
    FROM json_each(?7) a
    CROSS JOIN memory_entries e ON e.owner_id = ?1 AND e.source_language = ?6 AND e.language = a.value ->> 0
      AND e.source IN (SELECT value FROM json_each(?5))
  )
  SELECT source, language, text FROM (
    SELECT *, row_number() OVER (PARTITION BY source, language ORDER BY exact DESC, uses DESC, updated_at DESC, text) AS place,
      max(exact) OVER (PARTITION BY source, language) AS best
    FROM (SELECT source, language, text, sum(uses) AS uses, max(updated_at) AS updated_at, max(exact) AS exact FROM approved GROUP BY 1, 2, 3)
  )
  WHERE place <= ?8 AND exact = best
  ORDER BY source, language, place`;

type SameQuery = MemoryScope & {
  languages: string[];
  texts: string[];
  // strings whose own translations do not count
  exceptKeyIds?: string[];
};
type ApprovedRow = { source: string; language: string; text: string };

/** The statements of findApproved, for a call to the database that asks for more than this. */
export function approvedIn(db: D1Database, { ownerId, projectIds, baseLanguage, languages, texts, exceptKeyIds = [] }: SameQuery): D1PreparedStatement[] {
  if (!languages.length) return [];
  const statement = db.prepare(APPROVED_SQL);
  return listsThatFit(new Set(texts.filter(Boolean)), (text) => text.length).map((list) =>
    statement.bind(
      ownerId,
      JSON.stringify(projectIds),
      JSON.stringify(tagsLike(baseLanguage)),
      tagsIn(languages),
      JSON.stringify(list),
      plainTag(baseLanguage),
      plainTagsIn(languages),
      MAX_VARIANTS,
      JSON.stringify(exceptKeyIds),
    ),
  );
}

/** What they found. */
export function approvedFrom(answers: D1Result<ApprovedRow>[]): Approved[] {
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

/**
 * The approved translations of exactly these texts into these languages, with those of the entries of files,
 * whose translations count as approved. A text or a language that has none is not in the answer. It takes one
 * call to the database for 500 texts, and for more.
 */
export async function findApproved(db: D1Database, query: SameQuery): Promise<Approved[]> {
  const statements = approvedIn(db, query);
  return statements.length ? approvedFrom(await db.batch<ApprovedRow>(statements)) : [];
}
