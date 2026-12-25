// The checks (worker/qa.ts) of the texts a project has stored: with the severities it chose, its glossary, the
// limit of each string, what AI found when it read a text (worker/proofread.ts), and what somebody wants to
// see no more. What they find is not stored: it is worked out from the texts as they are now.

import type { Language, Project } from "./core.ts";
import type { NewText } from "./operations.ts";
import { DEFAULT_SEVERITIES, checkText, type Finding, type Mistake, type QaCode, type QaTerm, type Severities, type Severity } from "./qa.ts";
import { checkReading } from "./qa/reading.ts";
import { glossaryTerms } from "./routes/glossary.ts";
import { inList, sql } from "./sql.ts";
import { D1_LIST_CHUNK, err, sha256hex } from "./util.ts";

// ---------- severities ----------

export const QA_CODES = Object.keys(DEFAULT_SEVERITIES) as QaCode[];
const isCode = (code: string): code is QaCode => Object.hasOwn(DEFAULT_SEVERITIES, code);

export function codeField(value: unknown, field: string): QaCode {
  if (typeof value === "string" && isCode(value)) return value;
  throw err(400, "validation", `${field} must be the code of a check: ${QA_CODES.join(", ")}`, { field });
}

/** The severities that `checks` of a project or a language holds: those that somebody chose. */
export const chosenSeverities = (row: { checks: string }): Severities => JSON.parse(row.checks);

/** Every check of a project with the severity it has there, and in a language where one is given. */
export const severitiesOf = (project: { checks: string }, language?: { checks: string }): Record<QaCode, Severity> => ({
  ...DEFAULT_SEVERITIES,
  ...chosenSeverities(project),
  ...(language && chosenSeverities(language)),
});

/**
 * The `checks` of a request, as a JSON merge patch for the column: a severity for each code that it names, null
 * for one that goes back to what it is without a choice. undefined when the request has none.
 */
export function checksField(body: Record<string, unknown>): string | undefined {
  const { checks } = body;
  if (checks === undefined) return undefined;
  if (checks === null || typeof checks !== "object" || Array.isArray(checks)) {
    throw err(400, "validation", 'checks must be an object such as { "missing_number": "off" }', { field: "checks" });
  }
  for (const [code, severity] of Object.entries(checks)) {
    codeField(code, "each field of checks");
    if (severity !== null && severity !== "error" && severity !== "warning" && severity !== "off") {
      throw err(400, "validation", `checks.${code} must be error, warning, off, or null for its default`, { field: `checks.${code}` });
    }
  }
  return JSON.stringify(checks);
}

// ---------- the findings of stored texts ----------

// A text of a string, "" where it has none, with the base text it goes with.
export type Stored = { keyId: string; source: string; text: string; maxLength: number | null };
export type Listed = Finding & { ignored: boolean };

// The words of a finding hold what it is about, which can be an address as long as the text. This much of them
// tells it from the others.
const DETAIL_KEPT = 500;
const nameOf = (code: string, detail: string) => `${code}\n${detail.slice(0, DETAIL_KEPT)}`;
export const keptDetail = (detail: string): string => detail.slice(0, DETAIL_KEPT);

type Notes = { ignored: Set<string>; read?: { text_hash: string; mistakes: string } };
const NONE: Notes = { ignored: new Set() };

// What is kept of the checks of these strings, by string and language.
async function notesOf(db: D1Database, keyIds: string[]): Promise<Map<string, Notes>> {
  const notes = new Map<string, Notes>();
  const of = (row: { key_id: string; language_id: string }): Notes => {
    const id = `${row.key_id}\n${row.language_id}`;
    let own = notes.get(id);
    if (!own) notes.set(id, (own = { ignored: new Set() }));
    return own;
  };
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < keyIds.length; i += D1_LIST_CHUNK) {
    const keys = inList(keyIds.slice(i, i + D1_LIST_CHUNK));
    statements.push(
      sql`SELECT key_id, language_id, code, detail FROM ignored_findings WHERE key_id IN ${keys}`.on(db),
      sql`SELECT key_id, language_id, text_hash, mistakes FROM readings WHERE key_id IN ${keys}`.on(db),
    );
  }
  if (!statements.length) return notes;
  type Row = { key_id: string; language_id: string; code?: string; detail?: string; text_hash?: string; mistakes?: string };
  for (const { results } of await db.batch<Row>(statements)) {
    for (const row of results) {
      if (row.code !== undefined) of(row).ignored.add(nameOf(row.code, row.detail!));
      else of(row).read = { text_hash: row.text_hash!, mistakes: row.mistakes! };
    }
  }
  return notes;
}

const isReading = (code: string): code is Mistake["code"] => code === "spelling" || code === "grammar";

/** Checks the texts of some strings, for which it has read what the checks need besides. */
export class Checker {
  private readonly project: Project;
  private readonly base: Language;
  private readonly terms: Map<string, QaTerm[]>;
  private readonly notes: Map<string, Notes>;
  private readonly severities = new Map<string, Severities>();

  constructor(project: Project, base: Language, terms: Map<string, QaTerm[]>, notes: Map<string, Notes>) {
    this.project = project;
    this.base = base;
    this.terms = terms;
    this.notes = notes;
  }

  static async of(db: D1Database, project: Project, base: Language, languages: Language[], keyIds: string[]): Promise<Checker> {
    // the base language has no glossary of its own
    const targets = languages.filter((language) => language.id !== base.id).map((language) => language.id);
    const [terms, notes] = await Promise.all([targets.length ? glossaryTerms(db, project.id, targets) : new Map<string, QaTerm[]>(), notesOf(db, keyIds)]);
    return new Checker(project, base, terms, notes);
  }

  /** What the checks find in a text, with what somebody ignored among it, marked as such. */
  async findings(language: Language, stored: Stored): Promise<Listed[]> {
    return this.look(language, stored, await this.mistakes(language, stored));
  }

  /**
   * The text with every finding of these codes put right that has a certain fix, or null when there is none.
   * What AI found goes first, since it is known by its place in the text that was read.
   */
  async fixed(language: Language, stored: Stored, codes: ReadonlySet<QaCode>): Promise<string | null> {
    let mistakes = await this.mistakes(language, stored);
    let { text } = stored;
    const left = new Set(codes);
    while (left.size) {
      const found = this.look(language, { ...stored, text }, mistakes).filter((it) => left.has(it.code) && it.fix !== undefined);
      const next = found.find((it) => isReading(it.code)) ?? found[0];
      if (!next) break;
      // a fix leaves nothing of its code, so each has its turn once
      left.delete(next.code);
      text = next.fix!;
      if (isReading(next.code)) mistakes = without(mistakes, next.code);
    }
    return text === stored.text ? null : text;
  }

  // What AI found in this very text.
  private async mistakes(language: Language, { keyId, text }: Stored): Promise<Mistake[]> {
    const read = this.notesFor(keyId, language).read;
    return read && read.mistakes !== "[]" && read.text_hash === (await sha256hex(text)) ? JSON.parse(read.mistakes) : [];
  }

  private notesFor(keyId: string, language: Language): Notes {
    return this.notes.get(`${keyId}\n${language.id}`) ?? NONE;
  }

  private look(language: Language, { keyId, source, text, maxLength }: Stored, mistakes: Mistake[]): Listed[] {
    const { ignored } = this.notesFor(keyId, language);
    const isIgnored = ({ code, detail }: { code: string; detail: string }) => ignored.has(nameOf(code, detail));
    let severities = this.severities.get(language.id);
    if (!severities) this.severities.set(language.id, (severities = severitiesOf(this.project, language)));
    const find = (read: Mistake[]) =>
      checkText({ source, text, language: language.tag, baseLanguage: this.base.tag, maxLength, terms: this.terms.get(language.id), read, severities, isIgnored: ignored.size ? isIgnored : undefined });
    if (!ignored.size) return find(mistakes).map((it) => ({ ...it, ignored: false }));

    // A fix puts everything of its code right at once. What AI found and somebody ignored is kept from it, and
    // where another finding of a code is ignored, no fix is offered that would change it too.
    const passed = mistakes.filter((mistake) => checkReading(text, [mistake]).some(isIgnored));
    const found: Listed[] = find(mistakes.filter((mistake) => !passed.includes(mistake))).map((it) => ({ ...it, ignored: isIgnored(it) }));
    const kept = new Set(found.filter((it) => it.ignored).map((it) => it.code));
    const out = found.map((it) => {
      if (!kept.has(it.code)) return it;
      const { fix: _, ...rest } = it;
      return rest;
    });
    for (const mistake of passed) {
      const severity = severities[mistake.code] ?? DEFAULT_SEVERITIES[mistake.code];
      if (severity === "off") continue;
      const { form, at } = mistake;
      for (const { code, detail } of checkReading(text, [mistake])) out.push({ code, severity, detail, ...(form && { form }), at, ignored: true });
    }
    return out;
  }
}

// The mistakes that are left when all of one code are put right, each at the place it has then.
function without(mistakes: Mistake[], code: Mistake["code"]): Mistake[] {
  const gone = mistakes.filter((mistake) => mistake.code === code);
  return mistakes.flatMap((mistake) => {
    if (mistake.code === code) return [];
    const moved = gone.filter((it) => it.at[1] <= mistake.at[0]).reduce((n, { wrong, right }) => n + right.length - wrong.length, 0);
    return [{ ...mistake, at: [mistake.at[0] + moved, mistake.at[1] + moved] as Mistake["at"] }];
  });
}

// ---------- fixes ----------

/**
 * The texts of these strings, by their IDs, in some languages with every finding of these codes put right that
 * has a certain fix and that nobody ignored. A text that has none is not among them.
 */
export async function fixedTexts(
  db: D1Database,
  project: Project,
  base: Language,
  languages: Language[],
  keyIds: string[],
  codes: ReadonlySet<QaCode>,
): Promise<NewText[]> {
  if (!keyIds.length) return [];
  const [{ results }, checker] = await Promise.all([
    sql`SELECT t.id, t.key_id, t.language_id, t.text, k.max_length, COALESCE(b.text, '') AS source
      FROM keys k JOIN translations t ON t.key_id = k.id LEFT JOIN translations b ON b.key_id = k.id AND b.language_id = ${base.id}
      WHERE k.id IN ${inList(keyIds)} AND t.language_id IN ${inList(languages.map((language) => language.id))} AND t.text <> ''`
      .on(db)
      .all<{ id: string; key_id: string; language_id: string; text: string; max_length: number | null; source: string }>(),
    Checker.of(db, project, base, languages, keyIds),
  ]);
  const byId = new Map(languages.map((language) => [language.id, language]));
  const out: NewText[] = [];
  for (const row of results) {
    const language = byId.get(row.language_id)!;
    // what is not compared with a base text is not put right by it either
    if (!row.source && language.id !== base.id) continue;
    const text = await checker.fixed(language, { keyId: row.key_id, source: row.source, text: row.text, maxLength: row.max_length }, codes);
    if (text !== null) out.push({ keyId: row.key_id, translationId: row.id, old: row.text, text, tag: language.tag });
  }
  return out;
}
