// JSON files with texts in them: nested, flat, and those of i18next, whose plurals and placeholders are
// its own. A file that is there is edited, so that its order, indentation and other values stay.
import { editMembers, jsonStyle, readJson, tooManyValues, writeJson } from "../mobile/json-text.ts";
import type { JsonMember, JsonStyle, JsonTree, JsonValue } from "../mobile/json-text.ts";
import { applyEdits } from "../mobile/shared.ts";
import type { Edit, FileEntry, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { err } from "../util.ts";
import { changesFor, readNested } from "./nested.ts";
import type { Changes, Dialect, Fresh, Member, Value } from "./nested.ts";
import { I18NEXT } from "./placeholders.ts";
import type { Task } from "./types.ts";

type Entry = Pick<FileEntry, "key" | "text">;

// ---------- reading ----------

// deeper than the groups of any app, and far from where a function can call itself no more
const MAX_DEPTH = 100;
const MAX_VALUES = 200_000;
const tooDeep = () => err(400, "validation", `data has groups more than ${MAX_DEPTH} deep`);

// Refuses a file with more groups in each other, or more texts, before it is read as a whole
function checkSize(data: string): void {
  let depth = 0;
  let texts = 0;
  for (let at = 0; at < data.length; at++) {
    const code = data.charCodeAt(at);
    if (code === 0x22) {
      // a name and its value are two
      if (++texts > 2 * MAX_VALUES) throw tooManyValues(MAX_VALUES);
      // to the end of the text: a quote with an even number of backslashes before it
      for (at++; at < data.length && data.charCodeAt(at) !== 0x22; at++) if (data.charCodeAt(at) === 0x5c) at++;
    } else if (code === 0x7b || code === 0x5b) {
      if (++depth > MAX_DEPTH + 1) throw tooDeep();
    } else if (code === 0x7d || code === 0x5d) depth--;
  }
}

/** Refuses a tree of JSON with more groups in each other than a file may have, before anything walks through it. */
export function checkDepth(tree: unknown): void {
  let level = [tree];
  for (let depth = 0; level.length; depth++) {
    if (depth > MAX_DEPTH + 1) throw tooDeep();
    level = level.flatMap((value) => (value !== null && typeof value === "object" ? Object.values(value) : [])).filter((value) => value !== null && typeof value === "object");
  }
}

function flattenJson(obj: unknown, prefix?: string, depth = 0): Entry[] {
  if (depth > MAX_DEPTH) throw tooDeep();
  const out: Entry[] = [];
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    throw err(400, "validation", "JSON data must be an object of nested strings");
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const path = prefix === undefined ? k : `${prefix}.${k}`;
    if (typeof v === "string") {
      out.push({ key: path, text: v });
    } else if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      for (const entry of flattenJson(v, path, depth + 1)) out.push(entry);
    } else {
      throw err(400, "validation", `Value at '${path}' must be a string or object`);
    }
  }
  return out;
}

function parseFlatJson(data: unknown): Entry[] {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw err(400, "validation", "flat-json data must be an object of key -> string");
  }
  const out: Entry[] = [];
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (typeof v !== "string") {
      throw err(400, "validation", `Value at '${k}' must be a string`);
    }
    out.push({ key: k, text: v });
  }
  return out;
}

export function parseJson(data: string): unknown {
  const text = data.replace(/^\uFEFF/, "");
  checkSize(text);
  try {
    return JSON.parse(text);
  } catch {
    throw err(400, "validation", "data is not valid JSON");
  }
}

export function readJsonFile(format: "json" | "flat-json", data: string): FileStrings {
  const tree = parseJson(data);
  const entries = format === "json" ? flattenJson(tree) : parseFlatJson(tree);
  const keys = new Set(entries.map(({ key }) => key));
  return { entries, unread: [], has: (key) => keys.has(key) };
}

// Which strings the app's file in the base language has. It is asked for nothing else, so a value in it that
// is no text is only a name.
export function namesInJson(format: "json" | "flat-json", data: string): (key: string) => boolean {
  const names = new Set<string>();
  const walk = (value: object, prefix: string) => {
    for (const [name, inner] of Object.entries(value)) {
      if (format === "json" && inner !== null && typeof inner === "object" && !Array.isArray(inner)) walk(inner, `${prefix}${name}.`);
      else names.add(prefix + name);
    }
  };
  const tree = parseJson(data);
  if (tree === null || typeof tree !== "object" || Array.isArray(tree)) throw err(400, "validation", "data must be a JSON object with texts in it");
  walk(tree, "");
  return (key) => names.has(key);
}

// ---------- a file edited in place ----------

const JSON_NESTED: Dialect = { notation: null, plurals: null, lists: false, flat: false };
const JSON_FLAT: Dialect = { ...JSON_NESTED, flat: true };
const JSON_I18NEXT: Dialect = { notation: I18NEXT, plurals: "names", lists: true, flat: false };
const DIALECTS = { json: JSON_NESTED, "flat-json": JSON_FLAT, i18next: JSON_I18NEXT };

type Place = { json: JsonValue; depth: number };

type Tree = { root: Value; json: JsonValue; places: Map<Value, Place>; members: Map<Member, JsonMember> };

function readTree(data: string): Tree {
  const places = new Map<Value, Place>();
  const members = new Map<Member, JsonMember>();
  const valueOf = (json: JsonValue, depth: number): Value => {
    let value: Value;
    if (json.text !== undefined) value = { text: json.text };
    else if (json.members) {
      value = { members: [] };
      for (const m of json.members) {
        const member = { name: m.key, value: valueOf(m.value, depth + 1) };
        members.set(member, m);
        value.members!.push(member);
      }
    }
    else if (json.items) value = { items: json.items.map((item) => valueOf(item, depth + 1)) };
    else value = data[json.start] === "n" ? { empty: true } : { why: /^[tf]/.test(data[json.start]) ? "is true or false, not a text" : "is a number, not a text" };
    places.set(value, { json, depth });
    return value;
  };
  const json = readJson(data, MAX_VALUES);
  if (!json.members) throw err(400, "validation", "data must be a JSON object with texts in it");
  return { root: valueOf(json, 0), json, places, members };
}

const treeOf = (value: Fresh): JsonTree => {
  if (typeof value === "string" || value === null) return value;
  if ("items" in value) return { items: value.items.map(treeOf) };
  return value.members.map(([name, inner]): [string, JsonTree] => [name, treeOf(inner)]);
};

const STYLE: JsonStyle = { newline: "\n", indent: "  ", colon: ": " };

// Lists by what they belong to
export function groupBy<K, T>(items: Iterable<T>, keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

// The members to take out, by the group they stand in. A group that loses all of them goes as well.
export function goneByGroup(root: Value, changes: Changes): Map<Value, Set<Member>> {
  const gone = new Map<Value, Set<Member>>();
  const grows = new Set(changes.added.map((add) => add.to));
  // tells whether nothing is left of a group
  const look = (value: Value): boolean => {
    if (value.shared) return false;
    for (const item of value.items ?? []) look(item);
    const out = (value.members ?? []).filter((m) => changes.gone.has(m) || look(m.value));
    if (!out.length) return false;
    if (out.length === value.members!.length && !grows.has(value) && value !== root) return true;
    gone.set(value, new Set(out));
    return false;
  };
  look(root);
  return gone;
}

function apply(data: string, { root, json, places, members }: Tree, changes: Changes): string {
  const style = jsonStyle(data, json) ?? STYLE;
  // what stands on one line stays on it
  const styleAt = (open: number, first: number, end: number, second: number | undefined): JsonStyle => {
    const lead = data.slice(open + 1, first);
    if (lead.includes("\n")) return style;
    return { ...style, newline: second === undefined ? lead || " " : data.slice(end, second).replace(/^\s*,/, ""), indent: "" };
  };
  const edits: Edit[] = [];
  for (const [value, text] of changes.texts) {
    const { start, end } = places.get(value)!.json;
    edits.push({ start, end, text: JSON.stringify(text) });
  }

  const gone = goneByGroup(root, changes);
  const added = groupBy(changes.added, (add) => add.to);
  for (const value of new Set([...gone.keys(), ...added.keys()])) {
    const { json: object, depth } = places.get(value)!;
    const [first, second] = object.members ?? [];
    const own = first ? styleAt(object.start, first.start, first.value.end, second?.start) : style;
    const remove = new Set([...(gone.get(value) ?? [])].map((m) => members.get(m)!));
    const line = own.newline + own.indent.repeat(depth + 1);
    const atEnd: [string, JsonTree][] = [];
    for (const { after, name, value: tree } of added.get(value) ?? []) {
      const behind = after && members.get(after);
      // a new form of a plural stands behind the others
      if (!behind || remove.has(behind)) atEnd.push([name, treeOf(tree)]);
      else edits.push({ start: behind.value.end, end: behind.value.end, text: `,${line}${JSON.stringify(name)}${own.colon}${writeJson(treeOf(tree), own, depth + 1)}` });
    }
    edits.push(...editMembers(object, depth, own, { remove, add: atEnd }));
  }
  for (const [list, items] of groupBy(changes.appended, (it) => it.to)) {
    const { json: array, depth } = places.get(list)!;
    const [first, second] = array.items!;
    if (!first) {
      edits.push({ start: array.start, end: array.end, text: writeJson({ items: items.map((it) => treeOf(it.value)) }, style, depth) });
      continue;
    }
    const own = styleAt(array.start, first.start, first.end, second?.start);
    const at = array.items![array.items!.length - 1].end;
    const line = own.newline + own.indent.repeat(depth + 1);
    edits.push({ start: at, end: at, text: items.map((it) => `,${line}${writeJson(treeOf(it.value), own, depth + 1)}`).join("") });
  }
  return applyEdits(data, edits);
}

export const readI18next = (data: string, language: string, isPlural?: (key: string) => boolean): FileStrings => readNested(readTree(data).root, JSON_I18NEXT, language, isPlural);

export function writeJsonFile(format: keyof typeof DIALECTS, data: string | null, task: Task): WrittenFile {
  const blank = data === null || !data.trim();
  const file = blank ? `${data?.startsWith("\uFEFF") ? "\uFEFF" : ""}{}\n` : data;
  const once = (text: string) => {
    const tree = readTree(text);
    const { changes, leftOut, total } = changesFor(tree.root, DIALECTS[format], task);
    return { data: apply(text, tree, changes), leftOut, total, isLess: changes.gone.size > 0 };
  };
  const written = once(file);
  // a group whose last string went leaves its name free for a text
  const { data: next, leftOut, total } = written.isLess && written.leftOut.length ? once(written.data) : written;
  return { data: next, leftOut, total };
}
