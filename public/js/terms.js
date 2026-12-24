// Where the words of a project's glossary stand in a text. The dashboard marks them, and the Worker
// tells the model about those that a text holds (worker/translate.ts).

// scripts that put no spaces between words, where a term may stand in the middle of others
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORD = /[\p{L}\p{N}]/u;

// What an app fills in or reads is no word of the text: placeholders, tags, the head of a plural.
const CODE = /\{\{[^{}]*\}\}|[$%]?\{\s*[\w.$-]+\s*\}|\{\s*\w+\s*,\s*(?:plural|selectordinal|select)\s*,|<[^<>]*>|%\([^()\s]+\)\w|%(?:\d+\$)?(?:[@a-zA-Z]|l{1,2}[dux])/g;

const patterns = new WeakMap();
// A term as it stands in a text, in upper or lower case and with an English plural or possessive "s".
function patternOf(entry) {
  const kept = patterns.get(entry);
  if (kept?.term === entry.term) return kept.pattern;
  const term = entry.term.normalize("NFC").trim();
  const chars = [...term];
  const before = WORD.test(chars[0] ?? "") && !UNSPACED.test(chars[0]) ? "(?<![\\p{L}\\p{N}])" : "";
  const last = chars.at(-1) ?? "";
  const after = WORD.test(last) && !UNSPACED.test(last) ? "(?:['’]s|es|s)?(?![\\p{L}\\p{N}])" : "";
  const pattern = term ? new RegExp(before + term.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&").replace(/\s+/g, "\\s+") + after, "giu") : null;
  patterns.set(entry, { term: entry.term, pattern });
  return pattern;
}

// The entries whose `term` stands in the text, as { entry, start, end } in the order of the text. Of
// two that overlap the longer one counts: in "Night Pass" that is "Night Pass", not "pass".
export function termsIn(text, terms) {
  const words = String(text ?? "").replace(CODE, (code) => " ".repeat(code.length));
  const found = [];
  for (const entry of terms) {
    const pattern = patternOf(entry);
    if (!pattern) continue;
    for (const m of words.matchAll(pattern)) found.push({ entry, start: m.index, end: m.index + m[0].length });
  }
  found.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const taken = [];
  for (const it of found) if (!taken.some((t) => it.start < t.end && t.start < it.end)) taken.push(it);
  return taken.sort((a, b) => a.start - b.start);
}
