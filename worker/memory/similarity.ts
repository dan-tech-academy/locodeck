// How alike two texts are, and the pieces of a text by which SQL can find the ones that are like it
// (worker/memory/find.ts).
import { messageBlocks } from "../icu.ts";
import { ApiError } from "../util.ts";

// ---------- what counts in a text ----------

// A placeholder, however the app writes it: {name}, {{ name }}, ${name}, %{name}, {n, number}, %(name)s, %s,
// %1$d, %@, and a tag that stands alone, such as <0/> or <x id="1"/>. A whole sentence in braces is none.
const PLACEHOLDER =
  /\{\{[^{}\n]{0,80}\}\}|[$%#]?\{[^{}\n]{0,80}\}|(?<!\d)%(?:\([^()\s]{1,80}\)|\d{1,3}\$)?[-+#0]{0,5}\d{0,4}(?:\.\d{1,4})?(?:hh?|ll?|[qzjt])?[@sdiuxofegcap]|<[a-z0-9][^<>\n]{0,200}\/>/gi;
// stands for each of them, whatever its name
const VALUE = "\ufffc";

// The words of a message, form after form, or null when it has no plurals and selects. What stands around the
// forms, such as "{count, plural, one {", would make any two plurals look alike.
function formsOf(text: string): string | null {
  if (!/,\s*(?:plural|select|selectordinal)\s*,/.test(text)) return null;
  let blocks;
  try {
    blocks = messageBlocks(text);
  } catch (e) {
    // nothing can read this message, so its characters are all there is to compare
    if (e instanceof ApiError) return null;
    throw e;
  }
  // what is no form: from where a block starts to its first form, between two of them, and after the last
  const cuts = blocks.flatMap(({ start, end, bodies }) =>
    [...bodies, { start: end, end }].map((body, i) => ({ start: i ? bodies[i - 1].end : start, end: body.start })),
  );
  let out = "";
  let at = 0;
  for (const cut of cuts.sort((a, b) => a.start - b.start)) {
    out += `${text.slice(at, cut.start)} `;
    at = cut.end;
  }
  return (out + text.slice(at)).replace(/#/g, VALUE);
}

// Without what differs between two ways to type the same text: case, spaces, characters that do not show, and
// the Unicode form.
const plainOf = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\p{Cf}+/gu, "").replace(/\s+/g, " ").trim();

// The marks that end a sentence or a label, those of Chinese, Hindi, Arabic, Khmer and Amharic with them
const MARK = /[\s.,:;!?\u3002\u3001\u0964\u0965\u061f\u06d4\u17d4\u1362]/;
// A text without those at its end, and without the ones that Spanish has at the start. One by one: a pattern for
// the last marks of a text would try again at each one before them.
function withoutMarks(plain: string): string {
  let start = 0;
  let end = plain.length;
  while (/[¿¡]/.test(plain.charAt(start))) start++;
  while (end > start && MARK.test(plain[end - 1])) end--;
  return plain.slice(start, end) || plain;
}

const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);

// ---------- pieces ----------

// Chinese characters, kana and Korean syllables: one says as much as two or three letters do.
const isWide = (code: number) =>
  (code >= 0x1100 && code <= 0x11ff) || (code >= 0x2e80 && code <= 0x9fff) || (code >= 0xac00 && code <= 0xd7ff) || (code >= 0xf900 && code <= 0xfaff);

// How many characters a piece has that starts with these two: three, or two where one of them is wide. Most
// words of Chinese and Japanese are two characters long, and no piece of three would be left of one that
// changed.
const pieceLength = (first: number, second: number) => (isWide(first) || isWide(second) ? 2 : 3);

// Comparing takes time by the length of a text, and the rest of one that is longer than this adds little.
const MAX_COMPARED = 5000;

type Pieces = { count: number; times: Map<string, number> };
// Every piece of a text. A space on both sides makes the first and the last letter count as others do.
function piecesOf(shape: string): Pieces {
  const text = ` ${shape.slice(0, MAX_COMPARED)} `;
  const times = new Map<string, number>();
  let count = 0;
  for (let at = 0; at < text.length - 1; at++) {
    const length = pieceLength(text.charCodeAt(at), text.charCodeAt(at + 1));
    if (at + length > text.length) continue;
    const piece = text.slice(at, at + length);
    times.set(piece, (times.get(piece) ?? 0) + 1);
    count++;
  }
  return { count, times };
}

// ---------- the score ----------

// What of a text is compared: as people type it, without the marks around it, and without the names of its
// placeholders and the syntax of its plurals.
function fold(text: string): { plain: string; bare: string; shape: string } {
  const plain = plainOf(text);
  const forms = formsOf(text);
  const words = withoutMarks(forms === null ? plain : plainOf(forms));
  return { plain, bare: withoutMarks(plain), shape: words.replace(PLACEHOLDER, VALUE) };
}

/**
 * How alike other texts are to `text`, from 0 to 1: Dice's coefficient, which is the share of pieces that
 * both have. 1 is only for the very same text. One that differs in nothing but case, spaces or Unicode form
 * has 0.99, in the mark at its end 0.98, in the names of its placeholders 0.97, and any other 0.96 at most,
 * so that what needs the least work comes first.
 */
export function likenessTo(text: string): (other: string) => number {
  const own = fold(text);
  const ownPieces = piecesOf(own.shape);

  return (other) => {
    if (other === text) return 1;
    const its = fold(other);
    if (its.plain === own.plain) return own.plain ? 0.99 : 0;
    // two texts of placeholders alone have nothing in common that somebody translated
    if (!hasWords(own.shape) || !hasWords(its.shape)) return 0;
    if (its.bare === own.bare) return 0.98;
    if (its.shape === own.shape) return 0.97;
    const { count, times } = piecesOf(its.shape);
    let shared = 0;
    for (const [piece, n] of times) shared += Math.min(n, ownPieces.times.get(piece) ?? 0);
    return Math.min(0.96, (2 * shared) / (count + ownPieces.count));
  };
}

export const similarity = (a: string, b: string): number => likenessTo(a)(b);

// ---------- finding what is like a text ----------

// More pieces find no more of the best matches, and each one is looked for in every text of an account.
const MAX_PROBES = 10;

// Letters that SQL can match as they are written: its LIKE takes a for A, but not é for É. So only
// the case of the first 26 is evened out, and a match in capitals of another script can be missed.
const lowerAscii = (text: string) => text.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

/**
 * Pieces of a text, spread over all of it, that SQL can look for with LIKE: a text at least half like it has
 * about a third of them. They have no placeholder in them, no wildcard of LIKE and no space that may be
 * another one. None for a text that has no words.
 */
export function probes(text: string): string[] {
  const words = (formsOf(text) ?? text).replace(PLACEHOLDER, VALUE).normalize("NFC");
  if (!hasWords(words)) return [];
  const found = new Set<string>();
  for (const part of lowerAscii(words).split(/[\ufffc%_\\\p{Cf}]+|[^\S ]+| {2,}/u)) {
    const run = withoutMarks(part.trim());
    if (!hasWords(run)) continue;
    // whole characters: half of an emoji is nothing that SQL can look for
    const characters = [...run.slice(0, MAX_COMPARED)];
    let whole = false;
    for (let at = 0; at < characters.length - 1; at++) {
      const length = pieceLength(characters[at].charCodeAt(0), characters[at + 1].charCodeAt(0));
      if (at + length > characters.length) continue;
      found.add(characters.slice(at, at + length).join(""));
      whole = true;
    }
    // a word shorter than a piece
    if (!whole) found.add(run);
  }
  const all = [...found];
  if (all.length <= MAX_PROBES) return all;
  return Array.from({ length: MAX_PROBES }, (_, i) => all[Math.floor(((i + 0.5) * all.length) / MAX_PROBES)]);
}

/**
 * How many characters a text can have, as SQL counts them, that is at least half like this one: a third to
 * three times as many. Its placeholders may have longer names, and its plurals more forms.
 */
export function lengthsLike(text: string): { least: number; most: number } {
  const all = [...text].length;
  const compared = [...fold(text).shape].length;
  return { least: Math.floor(compared / 3), most: 3 * Math.max(all, compared) + 20 };
}
