// Empty translations that the memory fills: with what people approved for the very same base text, before AI is
// asked, and without credits. Where two approved translations differ nobody can tell which is right, so nothing
// is filled there.
import { MEMORY, fillCells, type Language, type Project } from "../core.ts";
import { billingEnabled, countWords, getAccountPlan, wordsLimitAborted } from "../plans.ts";
import type { Bindings } from "../types.ts";
import { findApproved, type MemoryScope } from "./find.ts";

// A string with its base text, and the strings that lack a translation into a language.
export type Source = { id: string; namespace: string; key: string; text: string };
type InLanguage = { id: string; tag: string };
export type Gap<S extends Source = Source, L extends InLanguage = InLanguage> = { language: L; strings: S[] };
export type Fill<S extends Source = Source> = { source: S; language: InLanguage; text: string };

/** What the memory has for these gaps, and those that are left. */
export async function approvedFor<S extends Source, L extends InLanguage>(db: D1Database, scope: MemoryScope, gaps: Gap<S, L>[]): Promise<{ fills: Fill<S>[]; left: Gap<S, L>[] }> {
  const approved = await findApproved(db, {
    ...scope,
    languages: gaps.map(({ language }) => language.tag),
    texts: [...new Set(gaps.flatMap(({ strings }) => strings.map((s) => s.text)))],
  });
  const agreed = new Map(approved.flatMap((it) => (it.agreed === null ? [] : [[`${it.language}\n${it.source}`, it.agreed] as const])));
  const fills: Fill<S>[] = [];
  const left = gaps.map(({ language, strings }) => ({
    language,
    strings: strings.filter((source) => {
      const text = agreed.get(`${language.tag}\n${source.text}`);
      if (text !== undefined) fills.push({ source, language, text });
      return text === undefined;
    }),
  }));
  return { fills, left: left.filter(({ strings }) => strings.length) };
}

/**
 * Stores what the memory has, each text only where the translation is still empty and the base text is still the
 * one that it was looked up for, and returns those that it filled. Their words count for the project's owner:
 * those that the plan has no room for stay out.
 */
export async function storeFills(env: Bindings, project: Project, base: Pick<Language, "id">, fills: Fill[]): Promise<Fill[]> {
  if (!fills.length) return [];
  const account = billingEnabled(env) ? await getAccountPlan(env.DB, env, project.owner_id) : null;
  const allowed = account?.limits.words ?? null;
  let used = account?.words_used ?? 0;
  const cells = fills.flatMap((fill) => {
    const { source, language, text } = fill;
    const words = account ? countWords(text, language.tag) : null;
    if (words && allowed !== null && used + words > allowed) return [];
    used += words ?? 0;
    return [{ fill, keyId: source.id, languageId: language.id, text, words, source: source.text }];
  });
  try {
    const filled = await fillCells(env.DB, cells, MEMORY, account && { id: project.owner_id, allowed }, base.id);
    return cells.filter((_, i) => filled[i]).map(({ fill }) => fill);
  } catch (e) {
    // other requests used up the words meanwhile
    if (wordsLimitAborted(e)) return [];
    throw e;
  }
}
