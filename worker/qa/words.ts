// Words: the capital a text begins with, a word that stands twice, and the words of the glossary.
import { termsIn, withoutAddresses, withoutMarkdown } from "../../public/js/terms.js";
import { HOLE } from "./code.ts";
import type { Found } from "./findings.ts";
import { hasNounCapitals, isDoubledByMistake, isSpaced, neverDoubles, tongueOf } from "./languages.ts";
import type { Pair, View } from "./views.ts";

// ---------- the first letter ----------

// Georgian has capitals for whole words only.
const CASED = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}]/u;
const UNCASED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Georgian}]/u;
const FIRST = new RegExp(`[\\p{L}\\p{N}${HOLE}\\uE0F2]`, "u");
const WORD = /[\p{L}\p{M}\p{N}'’-]+/uy;

// The word that a text starts with, or null when a number or a placeholder does.
function firstWord(plain: string): { word: string; at: number } | null {
  const m = FIRST.exec(plain);
  if (!m || !/\p{L}/u.test(m[0])) return null;
  WORD.lastIndex = m.index;
  // without the quotation mark after it
  return { word: WORD.exec(plain)![0].replace(/['’-]{1,3}$/, ""), at: m.index };
}

const isUpper = (letter: string) => /\p{Lu}/u.test(letter);
const isLower = (letter: string) => /\p{Ll}/u.test(letter);

// English writes these with a capital in the middle of a sentence too, most other languages do not.
const ENGLISH_CAPITAL =
  /^(?:I(?:['’]\p{L}+)?|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?|Mon|Tue|Wed|Thu|Fri|Sat|Sun|January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|French|Greek|Dutch|Czech|Thai|Arabic|Hebrew|Hindi|Urdu|Welsh|[A-Z]\p{L}+(?:ish|ese|ian|ean))$/u;

function capital(letter: string, language: string): string {
  const tongue = tongueOf(language);
  return tongue === "tr" || tongue === "az" ? letter.toLocaleUpperCase(tongue) : letter.toUpperCase();
}

export function checkCase({ view, base }: Pair, baseLanguage: string, language: string): Found[] {
  if (!base) return [];
  const own = firstWord(view.plain);
  const theirs = own && CASED.test(own.word[0]) && firstWord(base.plain);
  if (!theirs || !CASED.test(theirs.word[0])) return [];
  const [letter, wanted] = [own.word[0], theirs.word[0]];
  if (isUpper(letter) === isUpper(wanted) || isLower(letter) === isLower(wanted)) return [];
  // iPhone, eBay, npm and the other names that both texts have; a word with a capital inside is one too
  const inside = (word: string) => /\p{Lu}/u.test(word.slice(1));
  if ((!isUpper(letter) && inside(own.word)) || (!isUpper(wanted) && inside(theirs.word))) return [];
  if (base.plain.includes(own.word) || view.plain.includes(theirs.word)) return [];
  // "Webサイト"
  if (UNCASED.test(view.plain)) return [];
  if (isUpper(letter)) {
    if (hasNounCapitals(language) || inside(own.word)) return [];
    return [{ code: "case_mismatch", detail: "Starts with a capital, the base text with a small letter", at: [own.at, own.at + 1] }];
  }
  if (tongueOf(baseLanguage) === "en" && ENGLISH_CAPITAL.test(theirs.word)) return [];
  // "Dateien" says nothing about "files"
  if (hasNounCapitals(baseLanguage)) return [];
  // the Dutch "'s avonds" and "'n"
  if (/['’‘]$/.test(view.plain.slice(0, own.at)) && own.word.length === 1) return [];
  const length = tongueOf(language) === "nl" && own.word.startsWith("ij") ? 2 : 1;
  const text = length === 2 ? "IJ" : capital(letter, language);
  return [{ code: "case_mismatch", detail: "Starts with a small letter, the base text with a capital", at: [own.at, own.at + length], edits: [{ start: own.at, end: own.at + length, text }] }];
}

// ---------- a word twice ----------

const WORDS = /[\p{L}\p{M}\p{N}'’-]+/gu;

function doublesIn({ plain }: View, language: string): { word: string; first: number; start: number; end: number }[] {
  const out: { word: string; first: number; start: number; end: number }[] = [];
  let before = "";
  let from = 0;
  let to = -1;
  for (const m of plain.matchAll(WORDS)) {
    const word = m[0];
    const at = m.index;
    if (word.length === before.length && word.length > 1 && word.toLowerCase() === before.toLowerCase() && /\p{L}/u.test(word) && /^\s+$/.test(plain.slice(to, at))) {
      // "wenn Sie sie sehen": two words that differ in their first letter, where that means something
      const first = !/[\p{L}\p{N}]/u.test(plain.slice(Math.max(0, from - 2), from).trim());
      if (word === before || (first && !hasNounCapitals(language))) out.push({ word, first: from, start: to, end: at + word.length });
    }
    before = word;
    from = at;
    to = at + word.length;
  }
  return out;
}

export function checkRepeats({ view, base }: Pair, language: string): Found[] {
  if (!isSpaced(language)) return [];
  const doubles = doublesIn(view, language).filter(({ word }) => isDoubledByMistake(word.toLowerCase(), language));
  // "Knock knock" in both
  if (!doubles.length || (base && doublesIn(base, "").length)) return [];
  return doubles.map(({ word, first, start, end }) => ({ code: "repeated_word", detail: `"${word}" stands twice`, at: [first, end], edits: neverDoubles(language) ? [{ start, end, text: "" }] : undefined }));
}

// ---------- the glossary ----------

// A word of the glossary in the language of the text.
export type QaTerm = { term: string; keep: boolean; text: string };

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ς", "σ").replaceAll("đ", "d").replaceAll("ł", "l").replaceAll("ı", "i").replaceAll("ß", "ss");

// A project may have 500 words, and nearly none of them stands in a text.
const starts = new WeakMap<QaTerm, { term: string; start: string }>();
function mayHold(folded: string, entry: QaTerm): boolean {
  let kept = starts.get(entry);
  if (kept?.term !== entry.term) {
    kept = { term: entry.term, start: fold(entry.term).trim().split(/\s/, 1)[0] };
    starts.set(entry, kept);
  }
  return kept.start !== "" && folded.includes(kept.start);
}

// Whether a text uses a word in any of its forms: "biletów" and "bilecie" for "bilet". The beginning of each
// of its words is enough, and in a language without spaces the word as it is.
function uses(folded: string, translation: string, language: string): boolean {
  const word = fold(translation).trim();
  if (folded.includes(word)) return true;
  if (!isSpaced(language)) return false;
  return word.split(/[^\p{L}\p{N}]+/u).every((part) => {
    const letters = [...part];
    return folded.includes(letters.slice(0, Math.max(Math.min(3, letters.length), Math.ceil(letters.length * 0.6))).join(""));
  });
}

export function checkTerms({ view, base }: Pair, terms: QaTerm[], language: string): Found[] {
  if (!base || !terms.length) return [];
  const source = fold(base.text);
  const likely = terms.filter((entry) => (entry.keep || entry.text) && mayHold(source, entry));
  if (!likely.length) return [];
  // a word that stands only in code or in an address is not used, as it does not count in the base text
  const kept = fold(withoutAddresses(view.plain));
  const text = fold(withoutMarkdown(view.plain));
  const prose = withoutMarkdown(base.text);
  const found: Found[] = [];
  const hits = termsIn(base.text, likely) as { entry: QaTerm; start: number; end: number }[];
  // "@room" and "/session" are names that the text has as they are
  const words = hits.filter(({ start, end }) => !/[@#/_]/.test(base.text[start - 1] ?? "") || !view.text.includes(base.text.slice(start - 1, end)));
  for (const entry of new Set(words.map(({ entry }) => entry))) {
    if (entry.keep) {
      // what the base text has only in code may stand in what an app fills in there: `{ project, key }`
      const isCode = words.every((it) => it.entry !== entry || prose.slice(it.start, it.end) !== base.text.slice(it.start, it.end));
      if (!(isCode ? fold(withoutAddresses(view.text)) : kept).includes(fold(entry.term).trim())) found.push({ code: "glossary_term", detail: `The glossary keeps "${entry.term}" as it is` });
    } else if (!entry.text.split(/[;/,]/).some((way) => way.trim() && uses(text, way, language))) {
      found.push({ code: "glossary_term", detail: `"${entry.term}" is "${entry.text}" in the glossary` });
    }
  }
  return found;
}

