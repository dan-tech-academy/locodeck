// JSON with the place of every value, so that a few of them can change while the rest of the file
// stays as it is. JSON.parse keeps no places, and moves keys that look like numbers to the front.
import { err } from "../util.ts";
import { invalidFile } from "./shared.ts";
import type { Edit } from "./shared.ts";

export type JsonMember = { key: string; start: number; keyEnd: number; value: JsonValue };
// `text` is set for a string, `members` for an object and `items` for a list
export type JsonValue = { start: number; end: number; text?: string; members?: JsonMember[]; items?: JsonValue[] };

const SPACE = /[ \t\r\n]*/y;
const STRING = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"/y;
const SCALAR = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
// deeper than any translation file goes
const MAX_DEPTH = 60;

export const tooManyValues = (max: number) => err(400, "validation", `data has more than ${max.toLocaleString("en")} values. Split it into several files`);

// A file with more values than `max` is refused.
export function readJson(data: string, max = Infinity): JsonValue {
  let at = 0;
  const fail = () => invalidFile("valid JSON", data, at);
  const take = (re: RegExp) => {
    re.lastIndex = at;
    const m = re.exec(data);
    if (!m) throw fail();
    at = re.lastIndex;
    return m[0];
  };
  const next = (ch: string) => {
    take(SPACE);
    if (data[at] !== ch) return false;
    at++;
    return true;
  };
  const string = () => {
    const from = at;
    const token = take(STRING);
    try {
      return JSON.parse(token) as string;
    } catch {
      at = from;
      throw fail();
    }
  };
  // what is between the brackets of an object or a list, up to the closing one
  const each = (close: string, item: () => void) => {
    at++;
    if (next(close)) return;
    do {
      take(SPACE);
      item();
    } while (next(","));
    if (!next(close)) throw fail();
  };
  let count = 0;
  const value = (depth: number): JsonValue => {
    const start = at;
    if (depth > MAX_DEPTH) throw fail();
    if (++count > max) throw tooManyValues(max);
    if (data[at] === '"') return { start, text: string(), end: at };
    if (data[at] === "{") {
      const members: JsonMember[] = [];
      each("}", () => {
        const from = at;
        const key = string();
        const keyEnd = at;
        if (!next(":")) throw fail();
        take(SPACE);
        members.push({ key, start: from, keyEnd, value: value(depth + 1) });
      });
      return { start, members, end: at };
    }
    if (data[at] === "[") {
      const items: JsonValue[] = [];
      each("]", () => items.push(value(depth + 1)));
      return { start, items, end: at };
    }
    take(SCALAR);
    return { start, end: at };
  };
  if (data[0] === "\uFEFF") at = 1;
  take(SPACE);
  const root = value(0);
  take(SPACE);
  if (at < data.length) throw fail();
  return root;
}

// The member that counts when a key is there twice: the last one, as every JSON reader does it.
export const member = (object: JsonValue | undefined, key: string) => object?.members?.findLast((m) => m.key === key)?.value;

// ---------- writing ----------

// How a file is laid out: what ends a line, one step of indent, what stands between key and value.
export type JsonStyle = { newline: string; indent: string; colon: string };

export function jsonStyle(data: string, root: JsonValue): JsonStyle | null {
  const first = root.members?.[0];
  if (!first) return null;
  const lead = data.slice(root.start + 1, first.start);
  const newline = /\r?\n/.exec(lead)?.[0] ?? "";
  return { newline, indent: newline && lead.slice(lead.lastIndexOf("\n") + 1), colon: data.slice(first.keyEnd, first.value.start) };
}

// An object to write is a list of its members, so that no key changes its place.
export type JsonTree = string | null | [string, JsonTree][] | { items: JsonTree[] };

// `depth` is how deep the value stands in the file, which starts at 0.
export function writeJson(tree: JsonTree, style: JsonStyle, depth: number): string {
  if (typeof tree === "string" || tree === null) return JSON.stringify(tree);
  const line = (steps: number) => style.newline + style.indent.repeat(steps);
  if (!Array.isArray(tree)) return `[${tree.items.map((item) => line(depth + 1) + writeJson(item, style, depth + 1)).join(",")}${line(depth)}]`;
  // Xcode, which writes a space on both sides of the colon, puts an empty line in an empty object
  if (!tree.length) return style.colon === " : " ? `{${style.newline}${line(depth)}}` : "{}";
  const members = tree.map(([key, v]) => `${line(depth + 1)}${JSON.stringify(key)}${style.colon}${writeJson(v, style, depth + 1)}`);
  return `{${members.join(",")}${line(depth)}}`;
}

const inOrder = new Intl.Collator("en", { numeric: true }).compare;

// The edits that take members out of an object and put new ones in, with the commas right. A new
// member goes before the first one whose key sorts after it when `sorted`, else to the end.
export function editMembers(
  object: JsonValue,
  depth: number,
  style: JsonStyle,
  { remove = new Set<JsonMember>(), add = [], sorted = false }: { remove?: Set<JsonMember>; add?: [string, JsonTree][]; sorted?: boolean },
): Edit[] {
  const members = object.members ?? [];
  if (sorted) add = [...add].sort(([a], [b]) => inOrder(a, b));
  const kept = members.filter((m) => !remove.has(m));
  if (!kept.length) return remove.size || add.length ? [{ start: object.start, end: object.end, text: writeJson(add, style, depth) }] : [];

  const edits: Edit[] = [];
  members.forEach((m, i) => {
    if (!remove.has(m) || (i > 0 && remove.has(members[i - 1]))) return;
    // a run of members to take out, with the comma before it, or the one after it at the start
    let last = i;
    while (last + 1 < members.length && remove.has(members[last + 1])) last++;
    if (i > 0) edits.push({ start: members[i - 1].value.end, end: members[last].value.end, text: "" });
    else edits.push({ start: m.start, end: members[last + 1].start, text: "" });
  });
  const line = style.newline + style.indent.repeat(depth + 1);
  for (const [key, tree] of add) {
    const text = `${JSON.stringify(key)}${style.colon}${writeJson(tree, style, depth + 1)}`;
    const before = sorted ? kept.find((m) => inOrder(m.key, key) > 0) : undefined;
    if (before) edits.push({ start: before.start, end: before.start, text: `${text},${line}` });
    else edits.push({ start: kept[kept.length - 1].value.end, end: kept[kept.length - 1].value.end, text: `,${line}${text}` });
  }
  return edits;
}
