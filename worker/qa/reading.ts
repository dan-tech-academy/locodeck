// What AI found when it read a text (worker/proofread.ts): which of it counts, and how it becomes a finding.
import { termsIn } from "../../public/js/terms.js";
import { readCode } from "./code.ts";
import type { Found } from "./findings.ts";
import { hasNounCapitals, isSpaced, tongueOf } from "./languages.ts";

// A mistake in spelling or grammar: words of the text and what they should be. `at` is where they stand.
export type Mistake = {
  code: "spelling" | "grammar";
  wrong: string;
  right: string;
  why: string;
  at: [start: number, end: number];
  // the form of a plural, or the case of a select, that has it
  form?: string;
  // Set where `right` is not the one answer: the model put it right in two ways, or the words stand in all
  // forms of a plural and are wrong in one.
  open?: boolean;
};

// The places are those of the text that was read, and of no other.
export function checkReading(text: string, mistakes: Mistake[]): Found[] {
  return mistakes
    .filter(({ wrong, at }) => wrong && text.slice(...at) === wrong)
    .map(({ code, wrong, right, why, at, form, open }) => ({
      code,
      detail: `"${wrong}" should be "${right}"${form && open ? ` where "${form}" is shown` : ""}${why ? `: ${why}` : ""}`,
      ...(form && { form }),
      at,
      ...(!open && { edits: [{ start: at[0], end: at[1], text: right }] }),
    }));
}

// ---------- what counts ----------

// As the model wrote it. Nothing in it is certain, not even the types.
export type Said = { wrong?: unknown; right?: unknown; kind?: unknown; why?: unknown };

type Reader = {
  language: string;
  // the base text, or ""
  source: string;
  // the glossary words of the language
  words: { term: string }[];
};

// The mistakes that an answer stands for: none when it is about something else than spelling and grammar,
// or when its words are not in the text. A word that is written wrong is so wherever it stands.
export function mistakesFrom(said: Said, text: string, { language, source, words: terms }: Reader): Mistake[] {
  const { kind } = said;
  if (typeof said.wrong !== "string" || typeof said.right !== "string" || (kind !== "spelling" && kind !== "grammar")) return [];
  const places = placesOf(text, said.wrong.trim(), language);
  if (!places.length || (places.length > 1 && kind === "grammar")) return [];
  const why = typeof said.why === "string" ? said.why.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  const kept = (it: string) => termsIn(it, terms).length;
  return changesOf(text.slice(...places[0]), said.right.trim(), language).flatMap(({ wrong, right, before }) => {
    if (!isMistake({ code: kind, wrong, right, why }, language)) return [];
    const code = codeIn(wrong);
    if (code !== codeIn(right) || changesName(wrong, right, source)) return [];
    // "{users}joined" is how an app joins them
    if (code && wrong.replace(/\s/g, "") === right.replace(/\s/g, "")) return [];
    return places
      .map(([start]): Mistake => ({ code: kind, wrong, right, why, at: [start + before, start + before + wrong.length] }))
      .filter(({ at }) => kept(text) <= kept(text.slice(0, at[0]) + right + text.slice(at[1])));
  });
}

const words = (list: string) => new Set(list.split(" "));
const LETTER = /[\p{L}\p{M}\p{N}]/u;

// Where words stand in a text, not as a part of longer ones.
function placesOf(text: string, wrong: string, language: string): [start: number, end: number][] {
  const places: [number, number][] = [];
  if (!wrong) return places;
  // the last letter of a placeholder, as in "%(user)sjoined", is none of the word after it
  const { plain, tokens } = readCode(text, [], true);
  const isPart = (inside: string, outside: string) => isSpaced(language) && LETTER.test(inside) && LETTER.test(outside);
  const cutsCode = (at: number) => tokens.some(({ start, end }) => start < at && at < end);
  for (let start = text.indexOf(wrong); start >= 0 && places.length < 20; start = text.indexOf(wrong, start + wrong.length)) {
    const end = start + wrong.length;
    if (isPart(wrong[0], plain[start - 1] ?? "") || isPart(wrong.at(-1)!, plain[end] ?? "") || cutsCode(start) || cutsCode(end)) continue;
    places.push([start, end]);
  }
  return places;
}

// The words of a text, each with the spaces after it.
function wordsOf(text: string, language: string): string[] {
  if (isSpaced(language)) return text.match(/\S+\s*/g) ?? [];
  return [...new Intl.Segmenter(language, { granularity: "word" }).segment(text)].map(({ segment }) => segment);
}

// `before` is how much of the words that the model gave stands before it.
type Change = { wrong: string; right: string; before: number };

// The words that differ, without those around them that the model gave too. Of as many words on both sides,
// each that differs is a change of its own.
function changesOf(wrong: string, right: string, language: string): Change[] {
  const [a, b] = [wordsOf(wrong, language), wordsOf(right, language)];
  const same = (i: number, j: number) => a[i].trimEnd() === b[j].trimEnd();
  const change = (start: number, end: number, more: number): Change => {
    const cut = (words: string[], to: number) => words.slice(start, to).join("").trimEnd();
    let [from, to] = [cut(a, end), cut(b, end + more)];
    // the mark that ends the sentence is no part of the word
    while (from.length > 1 && to.length > 1 && from.at(-1) === to.at(-1) && ".,;:!?…。、！？".includes(from.at(-1)!)) [from, to] = [from.slice(0, -1), to.slice(0, -1)];
    return { wrong: from, right: to, before: a.slice(0, start).join("").length };
  };
  if (isSpaced(language) && a.length === b.length) {
    const changes: Change[] = [];
    for (let i = 0; i < a.length; i++) {
      const start = i;
      while (i < a.length && !same(i, i)) i++;
      if (i > start) changes.push(change(start, i, 0));
    }
    return changes;
  }
  // Neither side ends up empty: a word that is missing comes with the one before it.
  const least = Math.min(a.length, b.length) - 1;
  let end = 0;
  while (end < least && same(a.length - 1 - end, b.length - 1 - end)) end++;
  let start = 0;
  while (start < least - end && same(start, start)) start++;
  // without spaces a particle alone says too little
  if (!isSpaced(language)) [start, end] = [Math.max(0, start - 1), Math.max(0, end - 1)];
  return [change(start, a.length - end, b.length - a.length)];
}

// Everything in some words that an app or a browser reads, and the numbers.
function codeIn(text: string): string {
  const { plain, tokens } = readCode(text, [], true);
  return [...tokens.map(({ written }) => written), ...(plain.match(/[{}<>#\\|@\uE000-\uF8FF\p{Cc}]|\d+/gu) ?? [])].join(" ");
}

// Names stand in the base text too, and "GitHub" or "E2EE" is one anywhere.
function changesName(wrong: string, right: string, source: string): boolean {
  const kept = new Set(right.match(/[\p{L}\p{M}\p{N}]+/gu));
  const known = new Set(source.match(/[\p{L}\p{M}\p{N}]+/gu));
  return (wrong.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).some((word) => !kept.has(word) && ((word.length > 2 && known.has(word)) || /\p{Ll}\p{Lu}|^(?=.*\p{Lu})[\p{Lu}\p{N}]{2,5}$/u.test(word)));
}

// Marks that a sentence has around its words. Those within a word belong to it: "aujourd'hui", which ICU
// messages write with two of them.
const MARKS = /(?<![\p{L}\p{M}\p{N}])[^\p{L}\p{M}\p{N}\s]+|[^\p{L}\p{M}\p{N}\s]+(?![\p{L}\p{M}\p{N}])/gu;
const bare = (text: string) => text.normalize("NFC").replace(/[’ʼ`´]/g, "'").replace(/''/g, "'").replace(MARKS, " ").replace(/\s+/g, " ").trim();

// "hoà" and "hòa" are the same word, with its tone on another letter.
const TONES = /[\u0300\u0301\u0303\u0309\u0323]/g;
const withoutTonePlace = (text: string) =>
  text.normalize("NFD").replace(/[\p{L}\p{M}]+/gu, (word) => word.replace(TONES, "") + (word.match(TONES) ?? []).join(""));

// Of words that have two correct ways to be written, one way.
const ONE_WAY: Record<string, (text: string) => string> = {
  vi: withoutTonePlace,
  // the spelling of 1990; "sur" and "du" are other words than "sûr" and "dû"
  fr: (text) => text.replace(/évènement/g, "événement").replace(/(?<!\p{L})(?!(?:s|d|m)û)\p{L}+/gu, (word) => word.replaceAll("î", "i").replaceAll("û", "u")),
  es: (text) => text.replace(/(?<!\p{L})(?:sólo|ést[aeo]s?|és[aeo]s?|aquél)(?!\p{L})/gu, (word) => word.normalize("NFD").replace(/\u0301/g, "")),
  ja: (text) => text.replaceAll("済み", "済").replaceAll("下さい", "ください").replaceAll("出来", "でき").replaceAll("全て", "すべて").replaceAll("既に", "すでに"),
};

// Words that apps leave out of labels, and that the model misses there.
const ARTICLES: Record<string, Set<string>> = {
  de: words("der die das den dem des ein eine einen einem einer"),
  en: words("a an the"),
  es: words("el la los las un una unos unas"),
  fr: words("le la les un une des"),
  it: words("il lo la i gli le un uno una"),
  nl: words("de het een"),
  pt: words("o a os as um uma"),
};
const addsArticle = (wrong: string, right: string, language: string): boolean => {
  const left = right.split(" ");
  for (const word of wrong.split(" ")) {
    const at = left.indexOf(word);
    if (at < 0) return false;
    left.splice(at, 1);
  }
  return left.length > 0 && left.every((word) => ARTICLES[tongueOf(language)]?.has(word));
};

// Chinese leaves these out where the sense is plain: "已忽略用户" is as good as "已忽略的用户".
const LEFT_OUT = new Set("的时時中是");
function addsLeftOut(wrong: string, right: string, language: string): boolean {
  if (tongueOf(language) !== "zh") return false;
  let at = 0;
  for (const letter of right) {
    if (letter === wrong[at]) at++;
    else if (!LEFT_OUT.has(letter)) return false;
  }
  return at === wrong.length;
}

// What the model says of a text that is correct and that it would write in another way
const TASTE = /natural|\bcontexts?\b(?! of)|\busual|awkward|\baccepted|\bbetter|\bliteral|\bprefer|readab|confus|\bflow|idiomatic|\bclear|\btranslation/i;
const MOST_WORDS = 4;

// Whether some words differ from others in more than what is a matter of style, and in no more than a
// mistake does.
function isMistake({ code, wrong, right, why }: Omit<Mistake, "at">, language: string): boolean {
  const [a, b] = [bare(wrong), bare(right)];
  const [low, lowRight] = [a.toLowerCase(), b.toLowerCase()];
  if (!a || !b || a === b) return false;
  // Where words are joined, "E-Mailadresse" or "E-Mail-Adresse", has seldom one right answer. A capital has
  // one in German only.
  if (low.replaceAll("-", "") === lowRight.replaceAll("-", "") && (low !== lowRight || !hasNounCapitals(language))) return false;
  const oneWay = ONE_WAY[tongueOf(language)];
  if (oneWay && oneWay(low) === oneWay(lowRight)) return false;
  // another word is another way to say it
  const most = Math.max(low.length, lowRight.length);
  if (code === "spelling") return distance(low, lowRight) <= Math.max(2, Math.ceil(most * 0.4));
  if (TASTE.test(why) || addsArticle(low, lowRight, language) || addsLeftOut(low, lowRight, language)) return false;
  if (!isSpaced(language)) return distance(low, lowRight) <= Math.max(4, Math.ceil(most * 0.5));
  const [from, to] = [low.split(" "), lowRight.split(" ")];
  return Math.max(from.length, to.length) <= MOST_WORDS && to.every((word) => word.length < 5 || from.some((it) => distance(it, word) <= Math.ceil(word.length * 0.6)));
}

// How many letters are to be added, taken away, or put in the place of another.
function distance(a: string, b: string): number {
  if (Math.max(a.length, b.length) > 200) return Infinity;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length];
}
