// What the readers and writers of phone apps' translation files share (worker/mobile/index.ts).
import { messageBlocks, validateIcu } from "../icu.ts";
import { ApiError, checkKey, err } from "../util.ts";

// A string that one side has and the other cannot hold. The reason stands after the key and a colon.
export type Unread = { key: string; reason: string };
export type LeftOut = Unread & { language: string };

// The strings of a file in one language. `has` tells whether the file has a key in any form, also one
// that is not among the entries: it could not be read, is not for translation, or has no text here.
// `description` is what the file tells translators about a string, `namespace` the one it names, and
// `maxLength` how many characters its text may have, where the format has a place for them.
export type FileEntry = { key: string; text: string; description?: string; namespace?: string; maxLength?: number };
export type FileStrings = { entries: FileEntry[]; unread: Unread[]; has: (key: string) => boolean };

// The project's strings: every key, with its text per language tag. An empty text is not listed.
export type Strings = Map<string, Record<string, string>>;

// Whether a translation that has no text in the project goes from the file of the app. One that the
// project never took, for a reason of its own or because the source text was left out, is not deleted.
export type IsGone = (key: string) => boolean;

// A file with the project's texts in it. `total` counts the texts it holds of those asked for.
export type WrittenFile = { data: string; leftOut: LeftOut[]; total: number };

// Thrown for a text that the other side has no place for. The message is the reason to give.
export class Unfit extends Error {}

export const reasonOf = (e: unknown): string => {
  if (e instanceof Unfit || e instanceof ApiError) return e.message;
  throw e;
};

// Why the project does not take this string from a file, or null when it does.
export function refusal(key: string, text: string): string | null {
  try {
    checkKey(key);
    validateIcu(text);
    return null;
  } catch (e) {
    return reasonOf(e);
  }
}

// What a file says about a string, cut to what the description of a key may hold
const MAX_DESCRIPTION = 1000;
export function asDescription(note: string | undefined): string {
  const text = note?.trim() ?? "";
  // no half of a pair is left at the end
  return text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text;
}

export function invalidFile(what: string, data: string, at: number): ApiError {
  const line = data.slice(0, at).split("\n").length;
  return err(400, "validation", `data is not ${what} (line ${line})`, { line });
}

// ---------- changing a file in place ----------

export type Edit = { start: number; end: number; text: string };

// The file with every edit made. Of two at the same place, the one made first comes first.
export function applyEdits(data: string, edits: Edit[]): string {
  let out = "";
  let at = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    out += data.slice(at, edit.start) + edit.text;
    at = Math.max(at, edit.end);
  }
  return out + data.slice(at);
}

export const newlineOf = (data: string) => (data.includes("\r\n") ? "\r\n" : "\n");

// The white space before `at` when nothing else stands on its line, else null.
export function indentAt(data: string, at: number): string | null {
  let start = at;
  while (data[start - 1] === " " || data[start - 1] === "\t") start--;
  return start === 0 || data[start - 1] === "\n" ? data.slice(start, at) : null;
}

// Takes out what stands between `start` and `end`: whole lines when nothing but a comment is behind
// it. The comment right above goes too, unless the next line is another string: then it heads them all.
// `note` is where that comment stands, `another` what a string begins with and `comment` what a comment
// behind one looks like.
const COMMENT = /\/\/.*|\/\*(?:(?!\*\/).)*\*\/|<!--(?:(?!-->).)*-->/;
export function removeLines(data: string, start: number, end: number, note: { start: number; end: number } | null, another: RegExp, comment = COMMENT): Edit {
  const indent = indentAt(data, start);
  const rest = new RegExp(`[ \\t]*(?:(?:${comment.source})[ \\t]*)?(?:\\r?\\n|$)`, "y");
  rest.lastIndex = end;
  const tail = indent === null ? null : rest.exec(data);
  if (indent === null || !tail) return { start, end, text: "" };
  const to = end + tail[0].length;
  const heading = note && indentAt(data, note.start);
  const above = typeof heading === "string" && /^[ \t]*\r?\n[ \t]*$/.test(data.slice(note!.end, start));
  const next = to + /^[ \t]*/.exec(data.slice(to, to + 200))![0].length;
  const headsAll = another.test(data.slice(next, next + 2));
  return { start: above && !headsAll ? note!.start - heading.length : start - indent.length, end: to, text: "" };
}

// Puts `item` before what starts at `at`: on a line of its own when that has one.
export function insertBefore(data: string, at: number, item: string, indent: string): Edit {
  const before = indentAt(data, at);
  if (before === null) return { start: at, end: at, text: item };
  const line = at - before.length;
  return { start: line, end: line, text: `${indent}${item}${newlineOf(data)}` };
}

// ---------- plurals ----------

export const QUANTITIES = ["zero", "one", "two", "few", "many", "other"];

// Whether a text is an ICU message with cases, which an app that prints it as it is would show raw
export const hasCases = (text: string) => /\{\s*\w+\s*,\s*(?:plural|select|selectordinal)\s*,/.test(text);

const EXACT = /^=\d+$/;

// The forms of a plural as one ICU message. A "#" in a form is only a character, which ICU writes
// '#', because # alone prints the count.
export function pluralMessage(forms: Map<string, string>, name = "count", kind: "plural" | "selectordinal" = "plural"): string {
  for (const form of forms.values()) {
    validateIcu(form);
    if (hasCases(form)) throw new Unfit("has a plural inside a plural");
  }
  const names = [...[...forms.keys()].filter((q) => EXACT.test(q)), ...QUANTITIES.filter((q) => forms.has(q))];
  const cases = new Map(names.map((q) => [q, forms.get(q)!.replace(/#/g, "'#'")]));
  const message = `{${name}, ${kind}, ${[...cases].map(([q, body]) => `${q} {${body}}`).join(" ")}}`;
  // each form was read alone, and a quoted brace in one can find a partner in another
  const read = messageBlocks(message)[0].cases;
  if ([...cases].some(([q, body]) => read[q] !== body)) throw new Unfit("has quoted braces that cannot be told from those of a plural");
  return message;
}

export type Plural = { name: string; ordinal: boolean; forms: Map<string, string> };

// The other way round: the plural of a text, or null when it has no cases. `count` prints the number
// and `platform` names who reads the forms. What stands around the plural goes into every form. The
// app gives the number once, so a form that prints it twice, or numbers its values, numbers it too.
// `ordinals` takes a selectordinal as well, and `exact` the cases for one number, such as =0.
export function pluralOf(text: string, count: string, platform: string, { ordinals = false, exact = false } = {}): Plural | null {
  if (!hasCases(text)) return null;
  const blocks = messageBlocks(text).filter((b) => b.kind === "plural" || (ordinals && b.kind === "selectordinal"));
  if (blocks.length !== 1) throw new Unfit(`has ${blocks.length ? "more than one plural" : "a select"}, which ${platform} has no place for`);
  const [{ start, end, cases, offset, name, kind }] = blocks;
  // the app would choose the form by the whole number and print that
  if (offset) throw new Unfit(`has a plural with an offset, which ${platform} has no place for`);
  if (hasCases(text.slice(0, start) + text.slice(end))) throw new Unfit(`has a select, which ${platform} has no place for`);
  const forms = new Map<string, string>();
  for (const [name, body] of Object.entries(cases)) {
    if (!QUANTITIES.includes(name) && !(exact && EXACT.test(name))) throw new Unfit(`has a case for ${name}, which ${platform} has no place for`);
    if (hasCases(body)) throw new Unfit(`has a select, which ${platform} has no place for`);
    const whole = (number: string) => text.slice(0, start) + body.replace(/'#'|#/g, (m) => (m === "#" ? number : "#")) + text.slice(end);
    const numbered = (body.replace(/'#'/g, "").match(/#/g) ?? []).length > 1 || /%\d+\$/.test(whole(""));
    forms.set(name, whole(numbered ? count.replace(/^%(?![\d(])/, "%1$$") : count));
  }
  return { name, ordinal: kind === "selectordinal", forms };
}

/** Whether a text is a plural by number, and not an ordinal or a select. */
export function isPluralText(text: string): boolean {
  try {
    return pluralOf(text, "#", "an app", { exact: true }) !== null;
  } catch (e) {
    reasonOf(e);
    return false;
  }
}

export const pluralForms = (text: string, count: string, platform: string): Map<string, string> | null => pluralOf(text, count, platform)?.forms ?? null;
