// The mark at the end of a text, and brackets.
import { TAG } from "./code.ts";
import type { Edit, Found } from "./findings.ts";
import { endsWithVerb, hasFullStop, hasQuestionMark, isForeignSign, isSpaced, markOf, signOf, tongueOf, type Mark } from "./languages.ts";
import type { Pair } from "./views.ts";

// ---------- the mark at the end ----------

// What may stand after the mark: quotation marks and brackets that close, the signs of Markdown, and
// characters nobody sees, such as those that set the direction.
const CLOSING = /["'”’»›“‘「」『』《》〈〉*_)\]）］】〕}\p{Cf}\uFE0F]/u;
const PICTURE = /\p{Extended_Pictographic}/u;
const SPACE = /\s/;

type End = {
  mark: Mark | "";
  // the mark as it is written, with what stands before it to set it apart in French
  written: string;
  start: number;
  end: number;
};

function endOf(plain: string, language: string): End {
  let at = plain.length;
  // from the end to the last thing that is read
  while (at > 0) {
    const sign = plain[at - 1];
    if (sign === TAG || SPACE.test(sign)) at--;
    // :) and ;-) are no brackets
    else if ((sign === ")" || sign === "(") && /[:;]-?$/.test(plain.slice(Math.max(0, at - 3), at - 1))) at -= plain[at - 2] === "-" ? 3 : 2;
    else if (CLOSING.test(sign)) at--;
    else if (sign >= "\uDC00" && sign <= "\uDFFF" && PICTURE.test(plain.slice(at - 2, at))) at -= 2;
    else if (PICTURE.test(sign)) at--;
    else break;
  }
  const end = at;
  const seen = new Set<Mark>();
  let dots = 0;
  while (at > 0) {
    const mark = markOf(plain[at - 1], language);
    if (!mark) break;
    seen.add(mark);
    if (mark === ".") dots++;
    at--;
  }
  const none: End = { mark: "", written: "", start: end, end };
  if (at === end) return none;
  let mark: Mark;
  if (seen.has("?")) mark = "?";
  else if (seen.has("!")) mark = "!";
  else if (seen.has("…") || dots > 1) mark = "…";
  else mark = markOf(plain[end - 1], language) as Mark;
  let start = at;
  while (start > 0 && SPACE.test(plain[start - 1])) start--;
  return { mark, written: plain.slice(at, end), start: start || at, end };
}

const quoted = (sign: string) => `"${sign}"`;

// An abbreviation ends in a dot that is no full stop: "10 min.", "etc.", "Inc."
const SHORT = /(?:^|[\s(/\d\uE0F0])((?:\p{L}\.\s?){0,3}[\p{L}\p{M}]{1,5})\.$/u;
const ABBREVIATIONS = new Set(
  ("etc usw vs inc incl inkl ltd co corp no nr nº min max sec sek approx ca e.g i.e a.m p.m jr sr st std tdn abs bzw ggf evtl zzgl osv dvs m.fl t.ex bl.a ex jne yms tms pvm sis " +
    "jan feb mar apr jun jul aug sep sept oct nov dec mon tue tues wed thu thur thurs fri sat sun hr hrs yr yrs wk mo qty amt avg tel ext dept est vol fig mr mrs dr prof itd itp np tj tzn godz tyg str ob atd apod např hod stb pl db kb vb vs sn dk sa ecc pag pág núm aprox máx mín ej др т.д т.п т.е сек мин ч стр руб шт κ.λπ κλπ π.χ ημ ώρ λεπ").split(" "),
);
// What a text ends with when that is one of the common ones, or looks like it: "U.S."
function isShortened(plain: string, { end }: End): boolean {
  const word = SHORT.exec(plain.slice(Math.max(0, end - 60), end))?.[1];
  return word !== undefined && (word.includes(".") || ABBREVIATIONS.has(word.toLowerCase()));
}
// In a text of a few words any short word may be one, in one of the languages that this list does not have.
const mayBeShortened = (plain: string, to: End) =>
  isShortened(plain, to) || (SHORT.test(plain.slice(Math.max(0, to.end - 60), to.end)) && plain.slice(Math.max(0, to.end - 60), to.end).trim().split(/\s+/).length <= 3);

// "3." is "3rd" in many languages.
const isOrdinal = (plain: string, { start }: End, base: string) => /[\d\uE0F0]$/.test(plain.slice(0, start)) && /[\d\uE0F0](?:st|nd|rd|th)(?![a-z])/.test(base);

// Whether a text has the full stop after one sentence and forgot that after its last: "Saved. Press F"
const lacksLastStop = (plain: string) => /\p{Ll}[\p{Ll}\d"'”’)]\.\s+\p{Lu}/u.test(plain);

// Marks that say the same in another tone, or that a language likes better.
function isAsGood(from: End, to: End, base: Pair["base"] & object, plain: string, language: string): boolean {
  if (from.mark === to.mark) return !isForeignSign(to.written, plain[to.end - 2] ?? "", language);
  if ((from.mark === "." && !to.mark) || (!from.mark && to.mark === ".")) {
    if (!hasFullStop(language)) return true;
    if (from.mark) return isShortened(base.plain, from);
    return mayBeShortened(plain, to) || isOrdinal(plain, to, base.plain) || endsWithVerb(plain.slice(Math.max(0, to.end - 10), to.end), language) || lacksLastStop(base.plain);
  }
  if (from.mark === "?" && !hasQuestionMark(language)) return true;
  // the Armenian marks of a question and of a call stand within a word
  if (tongueOf(language) === "hy" && ((from.mark === "?" && plain.includes("՞")) || (from.mark === "!" && plain.includes("՜")))) return true;
  // the Japanese and Korean question has its own ending
  if (from.mark === "?" && tongueOf(language) === "ja") return /か[。]?$/.test(plain.slice(0, to.end));
  // "Hello Ana," is "Witaj, Ana!" in many languages
  if (from.mark === "," && to.mark === "!") return true;
  return false;
}

export function checkEnd({ view, base }: Pair, baseLanguage: string, language: string): Found[] {
  if (!base) return [];
  const { plain } = view;
  const from = endOf(base.plain, baseLanguage);
  const to = endOf(plain, language);
  // a text of marks alone, such as "..." or ":", has no end
  if ((!from.mark && !to.mark) || !from.start || !to.start || isAsGood(from, to, base, plain, language)) return [];
  // the last word is code, a name or a number that ends in a dot of its own
  const right = from.mark === "…" ? from.written : from.mark && signOf(from.mark, language);
  const mark = from.mark && right.trim();
  const detail = !to.mark ? `${quoted(mark || from.written)} is missing at the end` : !from.mark ? `${quoted(to.written)} at the end is not in the base text` : from.mark === to.mark ? `Ends with ${quoted(to.written)}, which this language writes ${quoted(mark)}` : `Ends with ${quoted(to.written)}, the base text with ${quoted(from.written)}`;
  let edits: Edit[] | undefined;
  // "What's new?" is "Neuigkeiten" without a mark as well, so only its sign is certain, not whether it is there
  const isUpToPeople = from.mark !== to.mark && (from.mark === "?" || to.mark === "?");
  if (isUpToPeople) edits = undefined;
  else if (!from.mark) edits = [{ start: to.start, end: to.end, text: "" }];
  // the mark goes where the base text has it: with the same tags after it, or nothing
  else if (right && (to.mark || base.text.slice(from.end) === view.text.slice(to.end))) edits = [{ start: to.start, end: to.end, text: right }];
  return [{ code: "punctuation_mismatch", detail, at: to.mark ? [to.end - to.written.length, to.end] : undefined, edits }];
}

// Spanish opens a question and an exclamation too.
export function checkOpening({ view }: Pair, language: string): Found[] {
  if (tongueOf(language) !== "es") return [];
  const { plain } = view;
  if (!/[?!]/.test(plain) || /[¿¡]/.test(plain)) return [];
  const m = /[\p{L}\p{N}\uE0F0"'”»)][?!]+/u.exec(plain);
  if (!m || !/\p{L}{2}/u.test(plain)) return [];
  const mark = m.index + 1;
  const sign = plain[mark];
  const opening = sign === "?" ? "¿" : "¡";
  // the sentence starts after the last one
  let start = mark;
  while (start > 0 && !/[.?!…:;,\n]/.test(plain[start - 1])) start--;
  const before = start ? plain[start - 1] : "";
  while (start < mark && !/[\p{L}\p{N}\uE0F0]/u.test(plain[start])) start++;
  // after a comma nobody can tell where the question starts: "Si quieres, ¿vienes?"
  const only = !/[?!]/.test(plain.slice(mark).replace(/^[?!]+/, ""));
  const edits = before !== "," && before !== ";" && only ? [{ start, end: start, text: opening }] : undefined;
  return [{ code: "punctuation_mismatch", detail: `In Spanish ${quoted(sign)} at the end needs ${quoted(opening)} at the start`, at: [mark, mark + 1], edits }];
}

// ---------- brackets ----------

const PAIRS = [
  { name: "( )", open: "(（", close: ")）" },
  { name: "[ ]", open: "[［【〔", close: "]］】〕" },
];
const BRACKET = /[()（）[\]［］【】〔〕]/g;

type Bracket = { pair: number; start: number; end: number };
type Brackets = { pairs: Bracket[]; alone: { sign: string; at: number; open: boolean }[] };

function bracketsOf(plain: string): Brackets {
  const pairs: Bracket[] = [];
  const alone: Brackets["alone"] = [];
  const open: { pair: number; sign: string; at: number }[] = [];
  for (const m of plain.matchAll(BRACKET)) {
    const sign = m[0];
    const at = m.index;
    // :) and ;-( are faces
    if (/[:;=]['-]?$/.test(plain.slice(Math.max(0, at - 2), at)) && !open.length) continue;
    const pair = PAIRS.findIndex((it) => it.open.includes(sign) || it.close.includes(sign));
    if (PAIRS[pair].open.includes(sign)) {
      open.push({ pair, sign, at });
      continue;
    }
    const last = open.at(-1);
    if (last?.pair === pair) {
      pairs.push({ pair, start: last.at, end: at + 1 });
      open.pop();
    } // "a)" and "1)" of a list
    else if (!/(?:^|[\s(])[\p{L}\p{N}]{1,2}$/u.test(plain.slice(Math.max(0, at - 3), at))) alone.push({ sign, at, open: false });
  }
  for (const { sign, at } of open) alone.push({ sign, at, open: true });
  return { pairs, alone };
}

// "file(s)", "Nutzer(in)", "элемент(-ы)" and the Korean "을(를)" are ways to write a word, which other
// languages need or not.
function isEnding(plain: string, { start, end }: Bracket): boolean {
  if (end - start > 16) return false;
  const inside = plain.slice(start + 1, end - 1);
  if (!/^[-~/]?\p{L}{1,5}(?:[-/|,]\s?-?\p{L}{1,5})*$/u.test(inside) || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(inside)) return false;
  if (/^\p{Script=Hangul}{1,2}$/u.test(inside)) return true;
  return inside[0] === "-" || /[\p{L}\p{M}\p{N}\uE0F0]/u.test(plain[start - 1] ?? "");
}

// "Übernahme (deploy)" and "同步（Sync）" say the word of the base text too, and "ファイル(&F)" has the key that
// opens a menu. `base` is in small letters.
function isGloss(plain: string, { start, end }: Bracket, base: string): boolean {
  if (end - start > 40) return false;
  const words = plain.slice(start + 1, end - 1).toLowerCase().match(/[\p{L}\p{N}]+/gu);
  return !!words && (plain[start + 1] === "&" || words.every((word) => base.includes(word.slice(0, 5))));
}
// Each of them is looked for in the whole base text, which would take long for a text full of them.
const MOST_GLOSSES = 50;

export function checkBrackets({ view, base }: Pair, language: string): Found[] {
  const { plain } = view;
  BRACKET.lastIndex = 0;
  const here = BRACKET.test(plain);
  BRACKET.lastIndex = 0;
  if (!here && !(base && BRACKET.test(base.plain))) return [];
  BRACKET.lastIndex = 0;
  const { pairs, alone } = bracketsOf(plain);
  const wanted = base ? bracketsOf(base.plain) : { pairs: [], alone: [] };
  const found: Found[] = [];
  // a text that is a part of a longer one may hold one end only
  const known = { true: 0, false: 0 };
  for (const { open } of wanted.alone) known[`${open}`]++;
  const odd = alone.filter(({ open }) => known[`${open}`]-- <= 0);
  for (const { sign, at, open } of odd) {
    found.push({ code: "unbalanced_brackets", detail: `${quoted(sign)} ${open ? "is not closed" : "is not opened"}`, at: [at, at + 1], edits: odd.length === 1 && open && base ? closingFor(view.text, base.text, sign) : undefined });
  }
  if (!base || odd.length || wanted.alone.length) return found;
  const small = pairs.length > MOST_GLOSSES ? null : base.text.toLowerCase();
  for (const [i, { name }] of PAIRS.entries()) {
    const own = pairs.filter((it) => it.pair === i && !isEnding(plain, it) && (small === null || !isGloss(plain, it, small)));
    const theirs = wanted.pairs.filter((it) => it.pair === i && !isEnding(base.plain, it));
    if (pairs.filter((it) => it.pair === i).length < theirs.length) {
      // 「OK」 stands for [OK]
      if (!isSpaced(language) && i === 1 && /[「『《]/.test(plain)) continue;
      found.push({ code: "bracket_mismatch", detail: `${name} of the base text is missing` });
    } else if (own.length > theirs.length) {
      const { start, end } = own[theirs.length];
      found.push({ code: "bracket_mismatch", detail: `${name} is not in the base text`, at: [start, end] });
    }
  }
  return found;
}

// Where the base text ends with a bracket, the one that is missing goes to the end as well.
function closingFor(text: string, base: string, sign: string): Edit[] | undefined {
  const close = { "(": ")", "（": "）", "[": "]", "［": "］", "【": "】", "〔": "〕" }[sign];
  if (!close || !/[)\]]$/.test(base)) return undefined;
  return [{ start: text.length, end: text.length, text: close }];
}
