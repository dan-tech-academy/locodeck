// Where the words of a project's glossary stand in a text. The dashboard marks them, and the Worker
// tells the model about those that a text holds (worker/translate.ts).

// Two terms are the same when this is, whatever the case of the letters, the spaces between the words and
// however accents are stored. A Greek sigma has a form of its own at the end of a word.
export const termKey = (term) => term.replace(/\s+/g, " ").trim().normalize("NFC").toLowerCase().replaceAll("ς", "σ");

// scripts that put no spaces between words, or that write particles onto them as Korean does: a term may
// stand in the middle of others
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORD = /[\p{L}\p{N}]/u;
// What next to this character of a term would make another word of it, as a pattern. A name in Latin letters
// ends where another script goes on: "Pro는".
const longer = (char) => {
  if (!WORD.test(char) || UNSPACED.test(char)) return "";
  return /\p{Script=Latin}/u.test(char) ? "[\\p{Script=Latin}\\p{N}\\p{M}]" : `(?!${UNSPACED.source})[\\p{L}\\p{N}\\p{M}]`;
};

// The line that begins a block of Markdown code, which may stand in a list or in a quote, and the one that ends it.
const FENCE = /^([ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_END = /^([ \t>]*)(`{3,}|~{3,})\s*$/;

// Where the blocks of Markdown code in a text begin and end. One that nothing ends goes on to the end of the text.
function blocksIn(text) {
  const blocks = [];
  let open = null;
  let at = 0;
  for (const line of text.split("\n")) {
    const end = at + line.length;
    const [, inset, signs] = (open ? FENCE_END : FENCE).exec(line) ?? [];
    if (!open) {
      if (signs && end < text.length) open = { start: at, inset, signs };
    } else if (signs?.startsWith(open.signs) && inset.length <= open.inset.length + 3) {
      blocks.push([open.start, end]);
      open = null;
    }
    at = end + 1;
  }
  if (open) blocks.push([open.start, text.length]);
  return blocks;
}

// Code inside of a line, as `strings.xml`, ends in its paragraph.
const INLINE = /(?<!`)(?<signs>`+)(?!`)(?:(?!\n[ \t\r]*\n)[^])*?(?<!`)\k<signs>(?!`)/.source;
// Where a link leads, as the address in [Rights](/docs/teams#members). A title behind the address is for people.
// Letters of other scripts end an address: "请访问https://example.com。"
const ADDRESS = /(?<=\])\([ \t]*[^()\s`]*(?:\([^()\s`]*\)[^()\s`]*)*|\b(?:https?:\/\/|www\.)[^\s<>"'()`\u0080-\uFFFF]+/.source;
const IN_LINE = new RegExp(`(?<code>${INLINE})|${ADDRESS}`, "g");
// What an app fills in or reads is no word of the text either: placeholders, tags, the head of a plural.
const CODE = /\{\{[^{}]*\}\}|[$%]?\{\s*[\w.$-]+\s*\}|\{\s*\w+\s*,\s*(?:plural|selectordinal|select)\s*,|<(?:\/?[A-Za-z]|[!?])[^<>]*>|%\([^()\s]+\)\w|%(?:\d+\$)?(?:[@a-zA-Z]|l{1,2}[dux])/g;

// A sign that is no letter and no space, so that "Night {day} Pass" has no "Night Pass" in it.
const blank = (code) => "\uFFFC".repeat(code.length);

// A text with signs in place of the addresses of its links, and of its Markdown code when `code` is true, so that
// places stay the same. What looks like an address in code is code.
function blanked(text, code) {
  const line = (part) => part.replace(IN_LINE, (found, ...rest) => (code || rest.at(-1).code === undefined ? blank(found) : found));
  let out = "";
  let at = 0;
  for (const [start, end] of blocksIn(text)) {
    out += line(text.slice(at, start)) + (code ? blank(text.slice(start, end)) : text.slice(start, end));
    at = end;
  }
  return out + line(text.slice(at));
}
export const withoutAddresses = (text) => blanked(text, false);
export const withoutMarkdown = (text) => blanked(text, true);

const patterns = new WeakMap();
// A term as it stands in a text, in upper or lower case and with an English plural or possessive "s".
function patternOf(entry) {
  const kept = patterns.get(entry);
  if (kept?.term === entry.term) return kept.pattern;
  const term = entry.term.normalize("NFC").trim();
  const chars = [...term];
  const [first, last] = [chars[0] ?? "", chars.at(-1) ?? ""].map(longer);
  // what Korean writes onto a noun comes after it: "역" is not in "지역"
  const before = /\p{Script=Hangul}/u.test(chars[0] ?? "") ? "(?<!\\p{Script=Hangul})" : first && `(?<!${first})`;
  const after = last && `(?:['’]s|es|s)?(?!${last})`;
  // a text may store an accent as a character of its own
  const forms = [...new Set([term, term.normalize("NFD")])].map((form) => form.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&").replace(/\s+/g, "\\s+"));
  const pattern = term ? new RegExp(`${before}(?:${forms.join("|")})${after}`, "giu") : null;
  patterns.set(entry, { term: entry.term, pattern });
  return pattern;
}

// The entries whose `term` stands in the text, as { entry, start, end } in the order of the text. Of
// two that overlap the longer one counts: in "Night Pass" that is "Night Pass", not "pass". Nobody translates code, so
// only what is never translated counts there: it has to come back in code too.
export function termsIn(text, terms) {
  const [words, translated] = [withoutAddresses, withoutMarkdown].map((without) => without(String(text ?? "")).replace(CODE, blank));
  const found = [];
  for (const entry of terms) {
    const pattern = patternOf(entry);
    if (!pattern) continue;
    for (const m of (entry.keep ? words : translated).matchAll(pattern)) found.push({ entry, start: m.index, end: m.index + m[0].length });
  }
  found.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  // The longest come first, so one that overlaps another of those has its first or last letter in it.
  const taken = new Uint8Array(words.length);
  const kept = found.filter(({ start, end }) => {
    if (taken[start] || taken[end - 1]) return false;
    taken.fill(1, start, end);
    return true;
  });
  return kept.sort((a, b) => a.start - b.start);
}
