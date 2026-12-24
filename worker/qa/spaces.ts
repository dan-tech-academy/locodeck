// Spaces and line breaks.
import type { Edit, Found } from "./findings.ts";
import { isSpaced, setsHardSpaces } from "./languages.ts";
import type { Pair } from "./views.ts";

const isSpace = (sign: string | undefined) => sign !== undefined && /\s/.test(sign);
const isBreak = (sign: string | undefined) => sign === "\n" || sign === "\r";

// Where the spaces at the start end and those at the end begin. (A pattern such as \s+$ takes minutes on a
// long row of spaces that something else ends.)
function edgesOf(text: string): { start: number; end: number } {
  const start = text.length - text.trimStart().length;
  return { start, end: Math.max(start, text.trimEnd().length) };
}

// The spaces at the end after the last line break, and those at the start when no line break follows them.
function tailOf(text: string, end: number): number {
  let at = text.length;
  while (at > end && !isBreak(text[at - 1])) at--;
  return at;
}
function headOf(text: string, start: number): number {
  for (let at = 0; at < start; at++) if (isBreak(text[at])) return 0;
  return start;
}

export function checkEdges({ view, base }: Pair, language: string): Found[] {
  if (!base) return [];
  const { text } = view;
  if (!isSpace(text[0]) && !isSpace(base.text[0]) && !isSpace(text.at(-1)) && !isSpace(base.text.at(-1))) return [];
  const own = edgesOf(text);
  const theirs = edgesOf(base.text);
  if (own.start === text.length || theirs.start === base.text.length) return [];
  const found: Found[] = [];
  // a text that is put together with another one needs no space between the two where the language has none
  const needed = isSpaced(language);
  const tail = tailOf(text, own.end);
  const wantedTail = tailOf(base.text, theirs.end);
  if (tail < text.length !== wantedTail < base.text.length && (tail < text.length || needed)) {
    const missing = tail === text.length;
    found.push({
      code: "trailing_space_mismatch",
      detail: missing ? "The space at the end is missing" : "There is a space at the end",
      at: missing ? undefined : [tail, text.length],
      edits: [{ start: tail, end: text.length, text: base.text.slice(wantedTail) }],
    });
  }
  const head = headOf(text, own.start);
  const wantedHead = headOf(base.text, theirs.start);
  const breaks = own.start !== head || theirs.start !== wantedHead;
  // a French " :" on its own
  const isSetApart = head > 0 && /[?!:;»%]/.test(text[head]) && setsHardSpaces(language);
  if (!breaks && !isSetApart && head > 0 !== wantedHead > 0 && (head > 0 || needed)) {
    found.push({
      code: "space_mismatch",
      detail: head ? "There is a space at the start" : "The space at the start is missing",
      at: head ? [0, head] : undefined,
      edits: [{ start: 0, end: head, text: base.text.slice(0, wantedHead) }],
    });
  }
  return found;
}

// two or more within a line, where words stand before and after them
const DOUBLED = /(?<=\S)[^\S\r\n]{2,}(?=\S)/g;
const HARD = /[\u00A0\u202F]/;
const HARDS = /[\u00A0\u202F]/g;

export function checkSpaces({ view, base }: Pair, language: string): Found[] {
  const { plain } = view;
  const found: Found[] = [];
  if (!base || !doubledIn(base.plain).length) {
    for (const { index, 0: run } of doubledIn(plain)) {
      const at: [number, number] = [index, index + run.length];
      // some type two after a sentence, which the base text decides
      if (!base && /[.!?:]/.test(plain[index - 1])) continue;
      found.push({ code: "space_mismatch", detail: `There are ${run.length} spaces in a row`, at, edits: [{ start: at[0], end: at[1], text: HARD.exec(run)?.[0] ?? " " }] });
    }
  }
  if (!base) return found;
  const hard = HARD.test(plain);
  const wanted = HARD.test(base.plain);
  // Between two words of some length no rule asks for a space that does not break: it came with a copy from
  // a web page, and the line runs over the edge of its button.
  if (hard && !wanted && !setsHardSpaces(language)) {
    for (const { index } of plain.matchAll(HARDS)) {
      if (!/^\p{L}{4}$/u.test(plain.slice(Math.max(0, index - 4), index)) || !/^\p{L}{4}$/u.test(plain.slice(index + 1, index + 5))) continue;
      found.push({ code: "space_mismatch", detail: "This space keeps two words on one line, and the base text has none that does", at: [index, index + 1], edits: [{ start: index, end: index + 1, text: " " }] });
    }
  }
  if (wanted && !hard) found.push(...looseUnits(view.text, base.text));
  return found;
}

const doubledIn = (plain: string) => (plain.includes("  ") || HARD.test(plain) || plain.includes("\t") ? [...plain.matchAll(DOUBLED)] : []);

// The base text keeps "10 GB" or "{size} MB" on one line. The translation has the same number or placeholder
// with a space after it that breaks.
const KEPT = /(?<!\p{Nd})(?:\p{Nd}{1,12}|\{[^{}\s]*\}|%[\w$]{1,8})[\u00A0\u202F](?=\S)/gu;

function looseUnits(text: string, base: string): Found[] {
  const found: Found[] = [];
  for (const m of [...base.matchAll(KEPT)].slice(0, 20)) {
    const kept = m[0].slice(0, -1);
    const at = text.indexOf(`${kept} `);
    if (at < 0 || text.indexOf(kept, at + 1) >= 0 || /\p{Nd}/u.test(text[at - 1] ?? "") || !/\S/.test(text[at + kept.length + 1] ?? " ")) continue;
    const start = at + kept.length;
    const edits: Edit[] = [{ start, end: start + 1, text: m[0].slice(-1) }];
    found.push({ code: "space_mismatch", detail: `The space after ${kept} breaks the line, the one of the base text does not`, at: [start, start + 1], edits });
  }
  return found;
}

const breaksIn = (plain: string) => (/[\r\n]/.test(plain) ? (plain.match(/\r\n?|\n/g) ?? []).length : 0);
// Long texts are often broken in the middle of a sentence to fit the file they are written in. Each language
// does that in its own places.
const wrapsIn = (plain: string) => (plain.match(/(?<=[\p{L}\p{N},])[^\S\r\n]?(?:\r\n?|\n)[^\S\r\n]?(?=\p{Ll}|\p{Lo})/gu) ?? []).length;
const inBreaks = (n: number) => (n === 1 ? "1 line break" : `${n || "no"} line breaks`);

export function checkLines({ view, base }: Pair): Found[] {
  if (!base) return [];
  const have = breaksIn(view.plain);
  const need = breaksIn(base.plain);
  if (have === need || have - wrapsIn(view.plain) === need - wrapsIn(base.plain)) return [];
  const own = edgesOf(view.text);
  const theirs = edgesOf(base.text);
  const { text } = view;
  const [start, end] = [text.slice(0, own.start), text.slice(own.end)];
  const [wantedStart, wantedEnd] = [base.text.slice(0, theirs.start), base.text.slice(theirs.end)];
  // where only the breaks at the start or the end differ, those of the base text are right
  const atEdges = have - breaksIn(start) - breaksIn(end) === need - breaksIn(wantedStart) - breaksIn(wantedEnd);
  const edits: Edit[] = [];
  if (atEdges && breaksIn(start) !== breaksIn(wantedStart)) edits.push({ start: 0, end: own.start, text: wantedStart });
  if (atEdges && breaksIn(end) !== breaksIn(wantedEnd)) edits.push({ start: own.end, end: text.length, text: wantedEnd });
  return [{ code: "line_mismatch", detail: `The text has ${inBreaks(have)}, the base text ${inBreaks(need)}`, edits }];
}

// Of the base text alone: a space or a line break at its start or end shows up in every translation.
export function checkTrimmed(text: string): Found[] {
  const { start, end } = edgesOf(text);
  if (start === text.length) return [];
  const name = (spaces: string) => (/[\r\n]/.test(spaces) ? "a line break" : "a space");
  const found: Found[] = [];
  if (start) found.push({ code: "untrimmed", detail: `The text starts with ${name(text.slice(0, start))}`, at: [0, start] });
  if (end < text.length) found.push({ code: "untrimmed", detail: `The text ends with ${name(text.slice(end))}`, at: [end, text.length] });
  return found;
}
