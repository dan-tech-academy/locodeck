// Translation by itself: new and changed base texts fill the languages where their translation is empty, first
// from the translation memory (worker/memory/fill.ts) and then, where the project wants it, by AI, after the
// request that saved them has its answer. It never fails that request, and what it does not translate stays
// missing like any other string.
import type { Actor } from "./auth.ts";
import { gather, readFor, type Ready } from "./context/gather.ts";
import { MACHINE, fillCells, type Language, type Project } from "./core.ts";
import { frontierModels } from "./frontier.ts";
import { mtAllowance, mtChars, mtLeft, reserveMt, spendMt } from "./limits.ts";
import { approvedFor, storeFills, type Fill, type Gap as GapIn, type Source as Text } from "./memory/fill.ts";
import type { MemoryScope } from "./memory/find.ts";
import { memoryScope } from "./memory/scope.ts";
import { TEXTS_AT_ONCE } from "./operations.ts";
import { billingEnabled, countWords, creditsLeft, getAccountPlan, refundCredits, reserveCredits, wordsLimitAborted, type CreditReservation } from "./plans.ts";
import { BACKGROUND_CALL_SECONDS, FRONTIER_AT_ONCE, inTime, translateTexts, type LookTurn, type Translated, type TranslationAi } from "./translate.ts";
import type { Bindings } from "./types.ts";
import { fireWebhookEvents } from "./webhooks.ts";

// A Worker holds at most six connections open at a time, and the seconds of a call of the model run also
// while it waits for one. A language seldom needs more than one call here: a request brings at most 40 texts.
const LANGUAGES_AT_ONCE = 6;
// Cloudflare ends what a request does after its response when 30 seconds have passed. A language that is
// not done by GIVE_UP_MS is given up, so that the credits it holds go back in time. Most
// calls of the model take less than 8 seconds, so a language that would begin later than LAST_START_MS
// does not begin.
const GIVE_UP_MS = 27_000;
const LAST_START_MS = 19_000;
// A second look at the drafts takes the time that is left once every language has its drafts. It ends here, so
// that the drafts are stored in any case.
const LOOK_END_MS = 23_000;
// What new pictures may take of that time, before the first language begins. With more languages than two calls
// one after the other get through, the last ones would pay for that with their translation. The pictures then
// wait for somebody who fills a language.
const PICTURE_SECONDS = 6;
const LANGUAGES_WITH_PICTURES = 2 * LANGUAGES_AT_ONCE;

export type Source = Text & { description: string };
type GapOf<S extends Source> = GapIn<S, Pick<Language, "id" | "tag" | "note">>;
export type Gap = GapOf<Source>;
type Costed = Source & { credits: number; chars: number };

const sum = (strings: Costed[], of: "credits" | "chars") => strings.reduce((n, s) => n + s[of], 0);

/**
 * Fills gaps from the memory, as the caller sees it (memoryScope), where the project wants that: at most
 * TEXTS_AT_ONCE, for which `reserve` takes the rows from today's budget. Returns what it filled, and the gaps that the memory has
 * nothing for.
 */
export async function fillFromMemory(
  env: Bindings,
  project: Project,
  base: Language,
  scope: MemoryScope,
  gaps: Gap[],
  reserve: (texts: number) => Promise<void> = async () => {},
): Promise<{ filled: Fill[]; left: Gap[] }> {
  if (!project.memory_fill || !gaps.length) return { filled: [], left: gaps };
  const { fills, left } = await approvedFor(env.DB, scope, gaps);
  const now = fills.slice(0, TEXTS_AT_ONCE);
  if (now.length) await reserve(now.length);
  return { filled: await storeFills(env, project, base, now), left };
}

/** Fills the gaps of one base text that a request saved, from the memory and, with `ai`, by AI. It ends without an error. */
export async function fillGapsOf(ctx: ExecutionContext, env: Bindings, project: Project, actor: Actor, keyId: string, base: Language, ai: boolean): Promise<void> {
  try {
    const gaps = await findGaps(env.DB, project, [keyId], base);
    if (!gaps.length) return;
    const scope = await memoryScope(env.DB, actor, project, base);
    const { filled, left } = await fillFromMemory(env, project, base, scope, gaps);
    if (filled.length) fireWebhookEvents(ctx, env, project, filled.map(updated));
    if (ai) await autoTranslate(ctx, env, project, left, base, scope);
  } catch {
    // the request it belongs to has its answer
  }
}

const updated = ({ source, language, text }: Fill) => ({
  event: "translation.updated",
  data: { key: source.key, namespace: source.namespace, language: language.tag, text, state: "translated" },
});

/**
 * Translates base texts into the languages that lack a translation of them (findGaps), each language with all
 * its strings at once. The number of D1 queries grows with the languages, not with the strings: a
 * request has a limited number of them, and this work shares it. `scope` is the memory as the caller sees it,
 * since AI reads what it has for texts like these (worker/context/gather.ts).
 *
 * With plans on, each text costs the project owner's AI credits, one per source word, taken before the
 * model is asked, and the words of the translations must fit the owner's plan. Running out of credits, of
 * words or of today's characters (worker/limits.ts) stops the work quietly.
 */
export async function autoTranslate(ctx: ExecutionContext, env: Bindings, project: Project, gaps: Gap[], base: Language, scope: MemoryScope): Promise<void> {
  try {
    if (!gaps.length) return;
    const start = Date.now();
    const db = env.DB;
    const account = billingEnabled(env) ? await getAccountPlan(db, env, project.owner_id) : null;

    // what fits the credits and the characters that are left now; each language takes its own part of them
    // before the model is asked
    let credits = account ? creditsLeft(account) : Infinity;
    let chars = mtLeft(await mtAllowance(env, project.owner_id));
    const queue: GapOf<Costed>[] = [];
    for (const { language, strings } of gaps) {
      const costed = strings.map((s): Costed => ({ ...s, credits: account ? countWords(s.text, base.tag) : 0, chars: mtChars(s.text) }));
      const fit = costed.filter((s) => {
        if (s.credits > credits || s.chars > chars) return false;
        credits -= s.credits;
        chars -= s.chars;
        return true;
      });
      if (fit.length) queue.push({ language, strings: fit });
    }
    if (!queue.length) return;
    const gathered = await gather(env, project, base, scope, queue, { seconds: PICTURE_SECONDS, chars: queue.length > LANGUAGES_WITH_PICTURES ? 0 : chars });
    const ready = new Map(queue.map(({ language }, i) => [language.id, gathered[i]]));

    // the owner's words limit, null when unlimited or without plans. The words are checked against one
    // read of the account, and the batch that stores them holds the limit exactly (fillCells).
    const allowed = account?.limits.words ?? null;
    let wordsUsed = account?.words_used ?? 0;
    let stopped = false;

    // the frontier models wait for the drafts of all languages, and leave a connection free, as within one language
    const lanes = new Lanes(LANGUAGES_AT_ONCE, frontierModels(env).length ? FRONTIER_AT_ONCE : undefined);
    const passed = () => Date.now() - start;

    // The translations of a language, with an empty text where there is none. `drafted` ends its turn: the look at
    // the drafts waits for one of its own, behind the languages that have no drafts yet.
    const translate = async (strings: Costed[], { jobs, context }: Ready, drafted: () => void): Promise<Translated[]> => {
      const reservation = await reserveMt(env, project.owner_id, sum(strings, "chars"));
      if (!reservation) {
        stopped = true;
        return [];
      }
      const inTurn: LookTurn = async (look) => {
        drafted();
        if (!(await lanes.take(LOOK_END_MS - passed(), true))) return;
        try {
          await look(LOOK_END_MS - passed());
        } finally {
          lanes.give(true);
        }
      };
      const ask = (ai: TranslationAi) => inTime(translateTexts(ai, jobs, context, BACKGROUND_CALL_SECONDS, inTurn), GIVE_UP_MS - passed());
      return spendMt(env, reservation, ask, (work) => ctx.waitUntil(work));
    };

    // Stores the translations that fit the words limit, and returns the strings that got theirs.
    const store = async ({ language, strings }: GapOf<Costed>, { jobs, context }: Ready, translations: Translated[]): Promise<Costed[]> => {
      const cells: { of: Costed; source: string; keyId: string; languageId: string; text: string; words: number | null; context: string }[] = [];
      for (const [i, source] of strings.entries()) {
        const { text, read } = translations[i] ?? {};
        if (!text) continue;
        const words = account ? countWords(text, language.tag) : null;
        if (words && allowed !== null && wordsUsed + words > allowed) {
          stopped = true;
          break;
        }
        wordsUsed += words ?? 0;
        cells.push({ of: source, source: source.text, keyId: source.id, languageId: language.id, text, words, context: readFor(jobs[i], context, read!) });
      }
      if (!cells.length) return [];
      const filled = await fillCells(db, cells, MACHINE, account && { id: project.owner_id, allowed }, base.id);
      const stored = cells.filter((_, i) => filled[i]);
      fireWebhookEvents(
        ctx,
        env,
        project,
        stored.map(({ of, text }) => updated({ source: of, language, text })),
      );
      return stored.map(({ of }) => of);
    };

    const fill = async (gap: GapOf<Costed>): Promise<void> => {
      if (!(await lanes.take(LAST_START_MS - passed()))) return;
      let isMine = true;
      const drafted = () => {
        if (isMine) lanes.give();
        isMine = false;
      };
      if (stopped) return drafted();
      const wanted = sum(gap.strings, "credits");
      let held: CreditReservation | null = null;
      // credits pay for stored translations and for nothing else
      let spent = 0;
      try {
        held = account ? await reserveCredits(db, account, wanted) : null;
        if (account && !held) {
          stopped = true;
          return;
        }
        const known = ready.get(gap.language.id)!;
        spent = sum(await store(gap, known, await translate(gap.strings, known, drafted)), "credits");
      } catch (e) {
        // other writes used up the words meanwhile; after anything else the next language has its turn
        if (wordsLimitAborted(e)) stopped = true;
      } finally {
        drafted();
        if (held) await refundCredits(db, held, wanted - spent);
      }
    };
    await Promise.all(queue.map(fill));
  } catch {
    // the request it belongs to has its answer
  }
}

// Turns for so many at once. Whoever asks for one with `behind` waits until nobody else does. Where `apart` says how
// many of them may have one at a time, they also wait until nobody else has one.
class Lanes {
  #free: number;
  #apart?: number;
  // the turns that are taken, by who took them
  #taken = { ahead: 0, behind: 0 };
  #waiting: (() => void)[] = [];
  #behind: (() => void)[] = [];

  constructor(free: number, apart?: number) {
    this.#free = free;
    this.#apart = apart;
  }

  /** Whether there was a turn within `ms`. Every turn that was taken has to be given back, the way it was taken. */
  async take(ms: number, behind = false): Promise<boolean> {
    if (ms <= 0) return false;
    const line = behind ? this.#behind : this.#waiting;
    return new Promise((resolve) => {
      const go = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        line.splice(line.indexOf(go), 1);
        resolve(false);
      }, ms);
      line.push(go);
      this.#next();
    });
  }

  give(behind = false): void {
    this.#free++;
    this.#taken[behind ? "behind" : "ahead"]--;
    this.#next();
  }

  #next(): void {
    while (this.#free) {
      const first = this.#waiting.shift();
      const { ahead, behind } = this.#taken;
      const go = first ?? (this.#apart === undefined || (!ahead && behind < this.#apart) ? this.#behind.shift() : undefined);
      if (!go) return;
      this.#free--;
      this.#taken[first ? "ahead" : "behind"]++;
      go();
    }
  }
}

// The languages that lack a translation of these keys, each with the base texts it lacks, in the order of
// the keys. A translation saved after this read is safe: only what is still empty is filled (fillCells).
export async function findGaps(db: D1Database, project: Project, keyIds: string[], base: Language): Promise<Gap[]> {
  const ids = JSON.stringify(keyIds);
  const [sources, filled, languages] = await db.batch<any>([
    db
      .prepare(
        // CROSS JOIN keeps the order: SQLite would else read every base text of the project once for each key
        `SELECT k.id, k.namespace, k.key, k.description, t.text FROM json_each(?1) j
         CROSS JOIN keys k ON k.id = j.value CROSS JOIN translations t ON t.key_id = k.id AND t.language_id = ?2
         WHERE t.text <> '' ORDER BY j.key`,
      )
      .bind(ids, base.id),
    db.prepare("SELECT key_id, language_id FROM translations WHERE key_id IN (SELECT value FROM json_each(?)) AND text <> ''").bind(ids),
    db.prepare("SELECT id, tag, note FROM languages WHERE project_id = ? AND is_base = 0 ORDER BY tag").bind(project.id),
  ]);
  const strings: Source[] = sources.results;
  const has = new Set(filled.results.map((t) => `${t.key_id}\n${t.language_id}`));
  return languages.results
    .map((language) => ({ language, strings: strings.filter((s) => !has.has(`${s.id}\n${language.id}`)) }))
    .filter((gap) => gap.strings.length);
}
