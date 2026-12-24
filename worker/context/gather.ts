// What AI reads about the strings that it is about to translate, beyond their texts. Every way to translate by AI
// gathers it here: the translate route and the translation that runs by itself after a save.
import { termsIn } from "../../public/js/terms.js";
import type { Language, Project } from "../core.ts";
import { approvedFrom, approvedIn, countRead, findLike, type MemoryScope } from "../memory/find.ts";
import { nearStrings } from "../near.ts";
import { glossaryTerms } from "../routes/glossary.ts";
import { sql, type Sql } from "../sql.ts";
import { readsMemory, type Job, type TranslationContext } from "../translate.ts";
import type { Bindings } from "../types.ts";
import { lookAt, picturesOf, type PictureRow } from "./pictures.ts";

export type Asked = { id: string; namespace: string; key: string; description: string; text: string };
export type AskedIn = { language: Pick<Language, "id" | "tag" | "note">; strings: Asked[] };
// What translateTexts takes for the strings of a language, and for each of them what stands in its history
// (translation_history.context).
export type Ready = { jobs: Job[]; context: TranslationContext; read: string[] };

// Keys looked at on each side of a string, to find the ones that stand near it (worker/near.ts). They come in the
// order of the index, which is nearly the order of near.ts. More than 20, so that it can tell a namespace that
// is one screen from a part of a longer one.
const KEYS_BESIDE = 21;
// characters of a near string: the model gets less, but a plural that is cut has no form to show
const NEAR_CHARS = 1000;
// what a string was before it changed, both languages together: a call has no room for more of it
const EARLIER_CHARS = 4000;
// translations of like texts for one string
const LIKE_AT_MOST = 3;
// To find like texts, the database reads all base texts of the owner once for each string, and works on nothing
// else meanwhile: 60,000 of them take about 0.2 seconds. So a call looks for as many strings as stay below this
// number of texts read, which is all of them in most projects and the first two in one of 60,000. The very same
// text is found without that.
const TEXTS_READ_AT_MOST = 120_000;
const SEARCHES_AT_MOST = 20;
// a longer text has too few like it to be worth the search
const SEARCHED_CHARS = 1000;

/**
 * Gathers it for strings of a project in some languages, in the order given. `scope` is the memory as the caller
 * may see it (memoryScope): what is in a project closed to them must not reach a text through AI either. `chars`
 * is what the translation leaves of the characters of the day, and `seconds` is the time for pictures.
 */
export async function gather(env: Bindings, project: Project, base: Pick<Language, "id" | "tag">, scope: MemoryScope, wanted: AskedIn[], limits: { seconds: number; chars: number }): Promise<Ready[]> {
  const db = env.DB;
  const strings = [...new Map(wanted.flatMap((it) => it.strings).map((it) => [it.id, it])).values()];
  const ids = strings.map(({ id }) => id);
  const cells = wanted.flatMap(({ language, strings }) => strings.map((it) => cellOf(it.id, language.id)));

  const [terms, [pictures, beside, changed]] = await Promise.all([
    glossaryTerms(db, project.id, wanted.map(({ language }) => language.id)),
    db.batch<any>([picturesOf(ids, base.id), besideOf(ids, base.id), earlierOf(cells, base.id)].map((statement) => statement.on(db))),
  ]);
  const near = nearOf(strings, beside.results as Beside[]);
  const earlier = new Map((changed.results as Earlier[]).filter((it) => it.source).map((it) => [cellOf(it.key_id, it.language_id), it]));

  // The text of a cell counts for the memory unless the string has a translation of its own to go by, or is a word
  // that means something else in every place: translateTexts would leave the memory out there anyway.
  const looksUp = (it: Asked, languageId: string) => readsMemory(it.text) && !isChanged(it, earlier.get(cellOf(it.id, languageId)));
  const [shown, { translations, memory }] = await Promise.all([
    lookAt(env, { ownerId: project.owner_id, about: project.about, baseId: base.id }, strings, pictures.results as PictureRow[], limits),
    translatedBefore(db, scope, wanted, ids, near, looksUp),
  ]);

  return wanted.map(({ language, strings }) => {
    const context: TranslationContext = { source: base.tag, target: language.tag, about: project.about, terms: terms.get(language.id)!, note: language.note };
    const jobs = strings.map((it): Job => {
      const before = earlier.get(cellOf(it.id, language.id));
      return {
        key: it.key,
        about: it.description,
        text: it.text,
        seen: shown.get(it.id),
        near: near.get(it.id)?.map(({ id, key, text }) => ({ key, text, translation: translations.get(cellOf(id, language.id)) })),
        earlier: isChanged(it, before) ? { source: before.source, text: before.text } : undefined,
        memory: looksUp(it, language.id) ? memory.get(`${language.tag}\n${it.text}`) : undefined,
      };
    });
    return { jobs, context, read: jobs.map((job) => readIn(job, context)) };
  });
}

// What the history of a translation says about it, as short JSON.
const readIn = ({ text, about, seen = [], near = [], earlier, memory = [] }: Job, context: TranslationContext): string =>
  JSON.stringify({
    pictures: seen.length,
    near: near.map(({ key }) => key),
    earlier: Boolean(earlier),
    memory: memory.length,
    // what the project says about the language, about its app and about this string
    note: Boolean(context.note?.trim()),
    about: Boolean(context.about.trim()),
    description: Boolean(about.trim()),
    terms: new Set(termsIn(text, context.terms).map(({ entry }: { entry: { term: string } }) => entry.term)).size,
  });

// One string in one language.
const cellOf = (keyId: string, languageId: string) => `${keyId}\n${languageId}`;
const listOf = (cells: Iterable<string>) => JSON.stringify([...cells].map((cell) => cell.split("\n")));

// ---------- near strings ----------

type Beside = { id: string; namespace: string; key: string; text: string };

// The strings whose keys stand on both sides of the keys of these, and they themselves, with their base texts.
const besideOf = (ids: string[], baseId: string): Sql => {
  const side = (where: Sql) => sql`SELECT n.value FROM asked a CROSS JOIN json_each((
      SELECT json_group_array(id) FROM (SELECT id FROM keys WHERE project_id = a.project_id AND namespace = a.namespace AND ${where} LIMIT ${KEYS_BESIDE + 1}))) n`;
  return sql`WITH asked AS (SELECT k.id, k.project_id, k.namespace, k.key FROM json_each(${JSON.stringify(ids)}) j CROSS JOIN keys k ON k.id = j.value),
      beside (id) AS (${side(sql`key <= a.key ORDER BY key DESC`)} UNION ${side(sql`key > a.key ORDER BY key`)})
    SELECT k.id, k.namespace, k.key, substr(t.text, 1, ${NEAR_CHARS}) AS text FROM beside
    CROSS JOIN keys k ON k.id = beside.id
    CROSS JOIN translations t ON t.key_id = k.id AND t.language_id = ${baseId} WHERE t.text <> ''`;
};

function nearOf(strings: Asked[], beside: Beside[]): Map<string, Beside[]> {
  const near = new Map<string, Beside[]>();
  const lists = Map.groupBy(beside, ({ namespace }) => namespace);
  for (const [namespace, asked] of Map.groupBy(strings, (it) => it.namespace)) {
    const found = nearStrings(lists.get(namespace) ?? [], asked.map(({ key }) => key));
    for (const { id, key } of asked) near.set(id, found.get(key) ?? []);
  }
  return near;
}

// ---------- what a string was before it changed ----------

type Earlier = { key_id: string; language_id: string; source: string | null; text: string };

// The last translation that each cell had, also where it is empty by now, with the base text that it was made
// for: the one that the first change after it replaced. There is none where the base text is still the same.
const earlierOf = (cells: string[], baseId: string): Sql =>
  sql`SELECT * FROM (
    SELECT t.key_id, t.language_id, h.new_text AS text,
      (SELECT b.old_text FROM translation_history b WHERE b.translation_id = bt.id AND b.created_at > h.created_at AND b.old_text IS NOT b.new_text
        ORDER BY b.created_at, b.rowid LIMIT 1) AS source
    FROM json_each(${listOf(cells)}) j
    CROSS JOIN translations t ON t.key_id = json_extract(j.value, '$[0]') AND t.language_id = json_extract(j.value, '$[1]')
    CROSS JOIN translations bt ON bt.key_id = t.key_id AND bt.language_id = ${baseId}
    CROSS JOIN translation_history h ON h.id = (SELECT id FROM translation_history WHERE translation_id = t.id AND new_text <> '' ORDER BY created_at DESC, rowid DESC LIMIT 1)
  ) WHERE length(source) + length(text) <= ${EARLIER_CHARS}`;

// a text that was changed and changed back is no other
const isChanged = (it: Asked, before: Earlier | undefined): before is Earlier & { source: string } => Boolean(before?.source) && before!.source !== it.text;

// ---------- the memory ----------

type Like = { source: string; text: string; score: number };

// The translations of the near strings, by cell, and what people approved for the same and for like texts, by
// `language\ntext`, best first. Where two approved translations of a text differ, AI gets both.
async function translatedBefore(
  db: D1Database,
  scope: MemoryScope,
  wanted: AskedIn[],
  ids: string[],
  near: Map<string, Beside[]>,
  looksUp: (it: Asked, languageId: string) => boolean,
): Promise<{ translations: Map<string, string>; memory: Map<string, Like[]> }> {
  const nearCells = new Set(wanted.flatMap(({ language, strings }) => strings.flatMap((it) => near.get(it.id)!.map(({ id }) => cellOf(id, language.id)))));
  const asked = wanted.flatMap(({ language, strings }) => strings.filter((it) => looksUp(it, language.id)).map(({ text }) => ({ language: language.tag, text })));
  const languages = [...new Set(asked.map(({ language }) => language))];
  // the strings themselves are what is being translated, so what they say is no example
  const query = { ...scope, languages, exceptKeyIds: ids };
  const statements = asked.length ? [countRead(db, query), ...approvedIn(db, { ...query, texts: asked.map(({ text }) => text) })] : [];
  const [there, count, ...approved] = await db.batch<any>([
    sql`SELECT t.key_id, t.language_id, substr(t.text, 1, ${NEAR_CHARS}) AS text FROM json_each(${listOf(nearCells)}) j
      CROSS JOIN translations t ON t.key_id = json_extract(j.value, '$[0]') AND t.language_id = json_extract(j.value, '$[1]') WHERE t.text <> ''`.on(db),
    ...statements,
  ]);
  const translations = new Map((there.results as { key_id: string; language_id: string; text: string }[]).map((it) => [cellOf(it.key_id, it.language_id), it.text]));

  const memory = new Map<string, Like[]>(
    approvedFrom(approved).map(({ source, language, texts }) => [`${language}\n${source}`, texts.slice(0, LIKE_AT_MOST).map((text) => ({ source, text, score: 1 }))]),
  );
  const unknown = asked.filter(({ language, text }) => !memory.has(`${language}\n${text}`) && text.length <= SEARCHED_CHARS);
  const searches = Math.min(SEARCHES_AT_MOST, Math.floor(TEXTS_READ_AT_MOST / Math.max(1, count?.results[0].n ?? 0)));
  const texts = [...new Set(unknown.map(({ text }) => text))].slice(0, searches);
  if (texts.length) for (const [id, matches] of await findLike(db, { ...query, texts }, LIKE_AT_MOST)) if (!memory.has(id)) memory.set(id, matches);
  return { translations, memory };
}
