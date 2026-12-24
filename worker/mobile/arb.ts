// Flutter's .arb files, as gen-l10n reads them: JSON whose texts are ICU messages. A key that starts
// with @ holds data about the string of that name, @@locale and the like about the file.
import { extractPluralBlocks } from "../icu.ts";
import { err } from "../util.ts";
import { editMembers, jsonStyle, member, readJson } from "./json-text.ts";
import type { JsonMember, JsonStyle, JsonTree } from "./json-text.ts";
import { Unfit, applyEdits, reasonOf, refusal } from "./shared.ts";
import type { Edit, FileStrings, IsGone, LeftOut, Strings, Unread, WrittenFile } from "./shared.ts";

// Flutter prints a # as it is and the count with {count}; here # prints the count and '#' a #.
function eachCase(text: string, replace: (mark: string, name: string) => string, marks: RegExp): string {
  if (!text.includes("#")) return text;
  const bodies = extractPluralBlocks(text)
    .flatMap(({ name, bodies }) => bodies.map((body) => ({ ...body, name })))
    .sort((a, b) => a.start - b.start);
  // those that the mark stands in, the innermost last
  const around: typeof bodies = [];
  let next = 0;
  return text.replace(marks, (mark, at: number) => {
    for (; next < bodies.length && bodies[next].start <= at; next++) {
      while (around.length && around[around.length - 1].end <= bodies[next].start) around.pop();
      around.push(bodies[next]);
    }
    while (around.length && around[around.length - 1].end <= at) around.pop();
    return around.length ? replace(mark, around[around.length - 1].name) : mark;
  });
}
const fromFlutter = (text: string) => eachCase(text, () => "'#'", /#/g);
const toFlutter = (text: string) => {
  // Flutter knows no offset, and {count} would print the whole number
  if (text.includes("offset:") && extractPluralBlocks(text).some((b) => b.offset)) throw new Unfit("has a plural with an offset, which Flutter has no place for");
  return eachCase(text, (mark, name) => (mark === "#" ? `{${name}}` : "#"), /'#'|#/g);
};

function readFile(data: string) {
  const root = readJson(data);
  if (!root.members) throw err(400, "validation", "data is not a Flutter .arb file: it is no JSON object");
  // of two with one key, the last counts
  const strings = new Map<string, JsonMember>();
  const about = new Map<string, JsonMember>();
  for (const m of root.members) (m.key.startsWith("@") ? about : strings).set(m.key, m);
  return { root, strings, about };
}

function textOf(m: JsonMember): string {
  if (m.value.text === undefined) throw new Unfit("is not a text");
  const reason = refusal(m.key, m.value.text);
  if (reason) throw new Unfit(reason);
  return fromFlutter(m.value.text);
}

// What the file says about a string, cut to what the description of a key may hold
const MAX_DESCRIPTION = 1000;
function descriptionOf(about: JsonMember | undefined): string {
  const text = member(about?.value, "description")?.text?.trim() ?? "";
  // no half of a pair is left at the end
  return text.length > MAX_DESCRIPTION ? `${text.slice(0, MAX_DESCRIPTION - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : text;
}

export function readArb(data: string): FileStrings {
  const { strings, about } = readFile(data);
  const entries: FileStrings["entries"] = [];
  const unread: Unread[] = [];
  for (const m of strings.values()) {
    try {
      const description = descriptionOf(about.get(`@${m.key}`));
      entries.push({ key: m.key, text: textOf(m), ...(description ? { description } : {}) });
    } catch (e) {
      unread.push({ key: m.key, reason: reasonOf(e) });
    }
  }
  return { entries, unread, has: (key) => strings.has(key) };
}

const STYLE: JsonStyle = { newline: "\n", indent: "  ", colon: ": " };
// gen-l10n makes a Dart method of each name
const NAME = /^[a-z$][A-Za-z0-9_$]*$/;
const RESERVED = new Set(
  "assert break case catch class const continue default do else enum extends false final finally for if in is new null rethrow return super switch this throw true try var void while with".split(" "),
);

export function writeArb(data: string | null, strings: Strings, language: string, base: string, isGone: IsGone): WrittenFile {
  const file = data ?? `{\n  "@@locale": ${JSON.stringify(language.replace(/-/g, "_"))}\n}\n`;
  const { root, strings: inFile } = readFile(file);
  const edits: Edit[] = [];
  const leftOut: LeftOut[] = [];
  const remove = new Set<JsonMember>();
  const add: [string, JsonTree][] = [];
  let total = 0;

  if (language !== base) {
    const gone = new Set<string>();
    for (const { key, value } of inFile.values()) {
      if (value.text && !strings.get(key)?.[language] && isGone(key) && !refusal(key, value.text)) gone.add(key);
    }
    for (const m of root.members!) if (gone.has(m.key.replace(/^@/, ""))) remove.add(m);
  }
  for (const [key, texts] of strings) {
    const text = texts[language];
    if (!text) continue;
    const m = inFile.get(key);
    try {
      if (m) {
        if (m.value.text === undefined) throw new Unfit("is not a text in the file");
        const next = toFlutter(text);
        if (next !== m.value.text) edits.push({ start: m.value.start, end: m.value.end, text: JSON.stringify(next) });
      } else {
        if (!NAME.test(key) || RESERVED.has(key)) throw new Unfit("is no name that Flutter takes");
        add.push([key, toFlutter(text)]);
      }
      total++;
    } catch (e) {
      leftOut.push({ key, language, reason: reasonOf(e) });
    }
  }
  edits.push(...editMembers(root, 0, jsonStyle(file, root) ?? STYLE, { remove, add }));
  return { data: applyEdits(file, edits), leftOut, total };
}
