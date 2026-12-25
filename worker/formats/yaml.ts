// YAML files with texts in them: in groups, flat, and those of Rails. The yaml package tells where each
// value stands, and the changes are made there, so that comments, order, quoting and indentation stay.
import { Composer, Lexer, Parser, isAlias, isMap, isScalar, isSeq } from "yaml";
import type { CST, Document, Node, Pair, Scalar, YAMLMap } from "yaml";
import { applyEdits, invalidFile, newlineOf, removeLines } from "../mobile/shared.ts";
import type { Edit, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { ApiError, err } from "../util.ts";
import { goneByGroup, groupBy } from "./json.ts";
import { changesFor, readNested } from "./nested.ts";
import type { Changes, Dialect, Fresh, Member, Value } from "./nested.ts";
import { RAILS } from "./placeholders.ts";
import { sameTag } from "./types.ts";
import type { Task } from "./types.ts";

const YAML: Dialect = { notation: null, plurals: null, lists: true, flat: false };
const DIALECTS = {
  yaml: YAML,
  "flat-yaml": { ...YAML, lists: false, flat: true },
  "rails-yaml": { ...YAML, notation: RAILS, plurals: "group" },
} satisfies Record<string, Dialect>;
export type YamlFormat = keyof typeof DIALECTS;

// ---------- reading ----------

// A file with more signs than this, deeper groups or more text behind its aliases is none that people
// translate, and reading it would take seconds.
const MAX_TOKENS = 300_000;
const TOO_LARGE = "data is too large for a YAML file of texts. Split it into several files";
const MAX_DEPTH = 64;
const MAX_TEXT = 1_000_000;
const MAX_LENT_VALUES = 20_000;
const MAX_LENT_TEXT = 1_000_000;

type Item = { key: Node | null; value: Node | null };
type Place = { node: Node | null; flow: boolean; pair: Pair | null; column: number };
type Tree = { root: Value; places: Map<Value, Place>; pairs: Map<Member, Pair> };

function compose(data: string): Document.Parsed {
  const composer = new Composer({ keepSourceTokens: true, uniqueKeys: false, prettyErrors: false, logLevel: "silent" });
  // The first mistake ends it: a file can have a million of them. The package takes an error for one more
  // mistake in the group around it, so the first is kept.
  let mistake: ApiError | null = null;
  Object.assign(composer, {
    onError: (source: number | [number, number] | { offset: number }, _code: string, message: string, isWarning?: boolean) => {
      if (isWarning) return;
      const at = typeof source === "number" ? source : Array.isArray(source) ? source[0] : source.offset;
      mistake ??= err(400, "validation", `${invalidFile("valid YAML", data, at).message}: ${message}`);
      throw mistake;
    },
  });
  const parser = new Parser();
  const tokens: CST.Token[] = [];
  let count = 0;
  for (const lexeme of new Lexer().lex(data)) {
    if (++count > MAX_TOKENS) throw err(400, "validation", TOO_LARGE);
    if (lexeme.length > MAX_TEXT) throw err(400, "validation", "data has a text of more than a million characters");
    for (const token of parser.next(lexeme)) tokens.push(token);
    if (parser.stack.length > MAX_DEPTH) throw err(400, "validation", `data has groups more than ${MAX_DEPTH} deep`);
  }
  for (const token of parser.end()) tokens.push(token);
  const documents = [...composer.compose(tokens, true, data.length)];
  if (documents.length > 1) throw err(400, "validation", "data has several YAML documents. Put each into a file of its own");
  return documents[0] as Document.Parsed;
}

const RUBY_BOOLEAN = /^(?:y|n|yes|no|on|off|true|false)$/i;

function whyNoText(node: Scalar, isRails: boolean): string | null {
  if (node.tag && !["!", "tag:yaml.org,2002:str"].includes(node.tag)) return `has the type ${node.tag}, and is not a text`;
  if (typeof node.value === "boolean") return "is true or false, not a text. Quotes would make it one";
  if (typeof node.value !== "string") return "is a number, not a text. Quotes would make it one";
  if (!isRails || node.type !== "PLAIN") return null;
  if (RUBY_BOOLEAN.test(node.value) && node.value.length > 1) return "is true or false in Ruby, not a text. Quotes would make it one";
  return /^:["'\w]/.test(node.value) ? "is a symbol of Ruby, not a text" : null;
}

function readTree(data: string, isRails: boolean): Tree {
  const document = compose(data);
  const places: Tree["places"] = new Map();
  const pairs: Tree["pairs"] = new Map();
  const anchors = new Map<string, Value>();
  const used = new Set<string>();
  let lentValues = 0;
  let lentText = 0;

  // What an alias stands for, with every value in it marked as one that is not its own
  const lend = (origin: Value, name: string, own: "replace" | "add" | null, depth: number): Value => {
    lentText += origin.text?.length ?? 0;
    if (++lentValues > MAX_LENT_VALUES || lentText > MAX_LENT_TEXT || depth > MAX_DEPTH) throw err(400, "validation", "data has aliases that stand for too much text");
    const { text, why, empty } = origin;
    const value: Value = { text, why, empty, shared: { name, origin: origin.shared?.origin ?? origin, own } };
    if (origin.members) value.members = origin.members.map((m) => ({ name: m.name, value: lend(m.value, name, null, depth + 1) }));
    if (origin.items) value.items = origin.items.map((item) => lend(item, name, null, depth + 1));
    return value;
  };

  const valueOf = (node: Node | null, flow: boolean, pair: Pair | null, column: number, depth: number): Value => {
    let value: Value;
    if (isAlias(node)) {
      const origin = anchors.get(node.source);
      used.add(node.source);
      value = origin ? lend(origin, node.source, "replace", depth) : { why: `is a copy of &${node.source}, which the file does not have before it` };
    } else if (isMap(node)) value = groupOf(node, flow || node.flow === true, column, depth);
    else if (isSeq(node)) value = { items: node.items.map((item) => valueOf(item as Node | null, flow || node.flow === true, null, column, depth + 1)) };
    else if (isScalar(node) && node.value !== null) {
      const why = whyNoText(node, isRails);
      value = why ? { why } : { text: node.value as string };
    } else value = { empty: true };
    places.set(value, { node, flow, pair, column });
    if (node && "anchor" in node && node.anchor) anchors.set(node.anchor, value);
    return value;
  };

  const groupOf = (map: YAMLMap, flow: boolean, column: number, depth: number): Value => {
    const members: Member[] = [];
    const merged: Member[] = [];
    const own = map.items.length && !flow ? columnOf(data, map.items[0] as Pair) : column;
    for (const pair of map.items as Pair[]) {
      const { key, value } = pair as Item;
      if (isScalar(key) && key.value === "<<" && key.type === "PLAIN") {
        for (const source of isSeq(value) ? (value.items as Node[]) : [value]) {
          const origin = isAlias(source) ? anchors.get(source.source) : undefined;
          if (isAlias(source)) used.add(source.source);
          if (origin?.members) for (const m of origin.members) merged.push({ name: m.name, value: lend(m.value, (source as { source: string }).source, m.value.text === undefined ? null : "add", depth + 1) });
          else members.push({ name: "<<", value: { why: "takes over something that is no group with a name" } });
        }
        continue;
      }
      const name = isScalar(key) ? (typeof key.value === "string" ? key.value : key.source ?? "") : null;
      const member: Member =
        name === null
          ? { name: data.slice(key?.range?.[0] ?? 0, key?.range?.[1] ?? 0).slice(0, 60), value: { why: "has a list or a group for a name" } }
          : { name, value: valueOf(value, flow, pair, own, depth + 1) };
      if (isScalar(key) && key.anchor) anchors.set(key.anchor, { text: String(key.value) });
      pairs.set(member, pair);
      members.push(member);
    }
    // what the group says itself counts, and then what it takes over, the first of them before the others
    const names = new Set(members.map((m) => m.name));
    for (const m of merged) {
      if (names.has(m.name)) continue;
      names.add(m.name);
      members.push(m);
    }
    return { members };
  };

  const { contents } = document;
  const root = valueOf(contents, false, null, -1, 0);
  if (!root.members && !root.empty) throw err(400, "validation", "data must be a YAML file with a group of texts, such as title: Welcome");
  const mark = (value: Value, name: string) => {
    value.used = name;
    for (const m of value.members ?? []) mark(m.value, name);
    for (const item of value.items ?? []) mark(item, name);
  };
  for (const name of used) if (anchors.has(name)) mark(anchors.get(name)!, name);
  if (root.empty) {
    root.members = [];
    delete root.empty;
  }
  return { root, places, pairs };
}

// The group of a Rails file that holds a language: its name is the language
const groupFor = (root: Value, language: string) => root.members!.find((m) => sameTag(m.name, language))?.value;

export function readYaml(format: YamlFormat, data: string, language: string): FileStrings {
  const { root } = readTree(data, format === "rails-yaml");
  if (format !== "rails-yaml") return readNested(root, DIALECTS[format], language);
  const group = groupFor(root, language);
  if (!group && root.members!.length) {
    const names = root.members!.slice(0, 5).map((m) => m.name).join(", ");
    throw err(400, "validation", `data has no texts for ${language}: a Rails file begins with its language, and this one has ${names}`);
  }
  return readNested(group?.members ? group : { members: [] }, DIALECTS[format], language);
}

// ---------- texts ----------

type Quoting = "PLAIN" | "QUOTE_SINGLE" | "QUOTE_DOUBLE";

const HIDDEN = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const double = (text: string) => JSON.stringify(text).replace(/[\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
// What stays the same text without quotes, for readers of YAML 1.1 too, to which no is false and 1:30 is 90.
const isPlain = (text: string, flow: boolean) =>
  /^[^\s\-?:,[\]{}#&*!|>'"%@`=<~.+\d]/.test(text) && !/: |:$|\s#|\s$|[\n\t]/.test(text) && !HIDDEN.test(text) && !/^(?:null|y|n|yes|no|on|off|true|false)$/i.test(text) && !(flow && /[,[\]{}:]/.test(text));

function quoted(text: string, quoting: Quoting, flow: boolean): string {
  if (quoting === "PLAIN" && isPlain(text, flow)) return text;
  if (quoting === "QUOTE_SINGLE" && !/[\n\t]/.test(text) && !HIDDEN.test(text)) return `'${text.replace(/'/g, "''")}'`;
  return double(text);
}
const nameOf = (name: string, quoting: Quoting) => (quoting !== "PLAIN" || !/^[\p{L}_][\p{L}\p{N}_.-]*$/u.test(name) || !isPlain(name, true) ? quoted(name, quoting === "PLAIN" ? "QUOTE_DOUBLE" : quoting, true) : name);

// A text in the place of one that stands under its key, line by line: | keeps the lines and > joins them.
// `old` is what stands there now, up to the end of its last line.
function block(text: string, old: string, column: number, step: number, newline: string): string {
  const [, sign, note] = /^([|>])[-+\d]*([^\r\n]*)/.exec(old)!;
  const tail = /(?:\r?\n[ \t]*)*$/.exec(old)![0];
  const lines = text.replace(/\n$/, "").split("\n");
  if (!text.trim() || /^\s|\n\n$|\t/.test(text) || HIDDEN.test(text) || lines.some((line) => line && !line.trim())) return double(text) + (note.trim() ? note : "") + tail;
  const inner = /\n([ ]+)\S/.exec(old)?.[1] ?? " ".repeat(Math.max(column, 0) + step);
  const end = text.endsWith("\n");
  return `${sign === ">" && lines.length === 1 ? ">" : "|"}${end ? "" : "-"}${note}${newline}${lines.map((line) => line && inner + line).join(newline)}${tail || (end ? newline : "")}`;
}

// ---------- writing ----------

const lineStart = (data: string, at: number) => data.lastIndexOf("\n", at - 1) + 1;
const columnOf = (data: string, pair: Pair) => {
  const start = (pair.key as Node | null)?.range?.[0] ?? 0;
  return start - lineStart(data, start);
};

// Where a value begins that is not there: behind the colon, or behind the name when that is alone too
function afterColon(pair: Pair): number {
  const sep = (pair as { srcToken?: { sep?: CST.SourceToken[] } }).srcToken?.sep;
  const colon = sep?.find((token) => token.type === "map-value-ind");
  return colon ? colon.offset + 1 : (pair.key as Node | null)?.range?.[1] ?? 0;
}

// Where the last line of a value ends that has something in it
function endOf(data: string, node: Node | null, pair: Pair | null): number {
  if ((isMap(node) || isSeq(node)) && !node.flow && node.items.length) {
    const last = node.items[node.items.length - 1];
    return isMap(node) ? endOf(data, (last as Pair).value as Node | null, last as Pair) : endOf(data, last as Node | null, null) || node.range![1];
  }
  const [start, end] = node?.range ?? [0, 0];
  if (start === end) return pair ? afterColon(pair) : end;
  if (isScalar(node) && /^BLOCK/.test(node.type ?? "") && !/^[|>]\d*\+/.test(data.slice(start, start + 3))) return end - /\s*$/.exec(data.slice(start, end))![0].length;
  return end;
}

function apply(data: string, { root, places, pairs }: Tree, changes: Changes): string {
  const newline = newlineOf(data);
  const edits: Edit[] = [];
  const nodes = [...places.values()];

  // how the file writes its names and texts, and how far it indents a group
  const usual = (types: (string | null | undefined)[], otherwise: Quoting): Quoting => {
    const counts = groupBy(types.filter((type) => type === "PLAIN" || type === "QUOTE_SINGLE" || type === "QUOTE_DOUBLE"), (type) => type);
    return ([...counts].sort(([, a], [, b]) => b.length - a.length)[0]?.[0] as Quoting) ?? otherwise;
  };
  const texts = usual([...places].map(([value, { node }]) => (value.text !== undefined && isScalar(node) ? node.type : null)), "QUOTE_DOUBLE");
  const names = usual([...pairs.values()].map((pair) => (isScalar(pair.key) ? pair.key.type : null)), "PLAIN");
  const nested = nodes.find(({ node, column, flow }) => !flow && isMap(node) && !node.flow && node.items.length && column >= 0);
  const step = Math.max(nested ? columnOf(data, (nested.node as YAMLMap).items[0] as Pair) - nested.column : 2, 1);

  const inFlow = (value: Fresh): string => {
    if (value === null) return "~";
    if (typeof value === "string") return quoted(value, texts, true);
    if ("items" in value) return `[${value.items.map(inFlow).join(", ")}]`;
    return `{ ${value.members.map(([name, inner]) => `${nameOf(name, names)}: ${inFlow(inner)}`).join(", ")} }`;
  };
  // the lines of a group or a list, each with its indent
  const linesOf = (value: Exclude<Fresh, string | null>, column: number): string[] => {
    const pad = " ".repeat(column);
    if ("items" in value) {
      return value.items.flatMap((item) => {
        if (item === null || typeof item === "string") return [`${pad}- ${inFlow(item)}`];
        const [first, ...rest] = linesOf(item, column + 2);
        return [`${pad}- ${first.slice(column + 2)}`, ...rest];
      });
    }
    return value.members.flatMap(([name, inner]) => {
      const head = `${pad}${nameOf(name, names)}:`;
      if (inner === null) return [`${head} ~`];
      if (typeof inner === "string") return [`${head} ${quoted(inner, texts, false)}`];
      return [head, ...linesOf(inner, column + step)];
    });
  };
  // Puts lines under the one that `at` stands on. Where several groups end there, the inner one goes first.
  const insertions: { edit: Edit; column: number }[] = [];
  const under = (at: number, lines: string[]) => {
    const rest = data[at - 1] === "\n" ? "" : /[^\n]*\n?/y;
    let end = at;
    if (rest) {
      rest.lastIndex = at;
      end = at + rest.exec(data)![0].length;
    }
    const isOpen = end > 0 && data[end - 1] !== "\n" && !(end === 1 && data[0] === "\uFEFF");
    const text = lines.map((line) => (isOpen ? newline + line : line + newline)).join("");
    insertions.push({ edit: { start: end, end, text }, column: lines[0].search(/\S/) });
  };

  for (const [value, text] of changes.texts) {
    const { node, flow, pair, column } = places.get(value)!;
    const [start, end] = node?.range ?? [0, 0];
    if (start === end) {
      const at = pair ? afterColon(pair) : start;
      edits.push({ start: at, end: at, text: `${data[at - 1] === ":" || data[at - 1] === "-" ? " " : pair ? ": " : ""}${quoted(text, texts, flow)}` });
    } else if (isScalar(node) && /^BLOCK/.test(node.type ?? "")) edits.push({ start, end, text: block(text, data.slice(start, end), column, step, newline) });
    else edits.push({ start, end, text: quoted(text, isScalar(node) && /^QUOTE/.test(node.type ?? "") ? (node.type as Quoting) : isScalar(node) && node.type === "PLAIN" && node.value !== null ? "PLAIN" : texts, flow) });
  }

  for (const [value, members] of goneByGroup(root, changes)) {
    const { node } = places.get(value)!;
    const all = (node as YAMLMap).items as Pair[];
    const out = new Set([...members].map((m) => pairs.get(m)!));
    all.forEach((pair, i) => {
      if (!out.has(pair)) return;
      const start = (pair.key as Node).range![0];
      const end = endOf(data, pair.value as Node | null, pair);
      if (!(node as YAMLMap).flow) {
        const line = lineStart(data, start);
        // the comment right above it: every line of it
        let first = line;
        while (first > 0 && /^[ \t]*#/.test(data.slice(lineStart(data, first - 1), first))) first = lineStart(data, first - 1);
        const note = first < line ? { start: data.indexOf("#", first), end: line - (data[line - 2] === "\r" ? 2 : 1) } : null;
        edits.push(removeLines(data, start, end, note, /^[^\s#]/, /#.*/));
        return;
      }
      // in braces, with the comma behind it, or the one before it at the end
      const next = all[i + 1] && (all[i + 1].key as Node).range![0];
      const before = all.slice(0, i).findLast((other) => !out.has(other));
      if (next !== undefined) edits.push({ start, end: next, text: "" });
      else edits.push({ start: before ? endOf(data, before.value as Node | null, before) : start, end, text: "" });
    });
  }

  for (const [value, adds] of groupBy(changes.appended, (add) => add.to)) {
    const { node, column } = places.get(value)!;
    if (!isSeq(node)) continue;
    const fresh = adds.map((add) => add.value);
    const last = node.items[node.items.length - 1] as Node | undefined;
    if (node.flow) {
      const at = last ? endOf(data, last, null) : node.range![0] + 1;
      edits.push({ start: at, end: at, text: (last ? ", " : "") + fresh.map(inFlow).join(", ") });
    } else {
      const first = node.items[0] as Node | null;
      const dash = data.lastIndexOf("-", (first?.range?.[0] ?? node.range![1]) - 1);
      under(endOf(data, node, null), linesOf({ items: fresh }, dash < 0 ? Math.max(column, 0) + step : dash - lineStart(data, dash)));
    }
  }
  for (const [value, adds] of groupBy(changes.added, (add) => add.to)) {
    const { node, flow, pair, column } = places.get(value)!;
    const members = adds.map(({ name, value: tree }): [string, Fresh] => [name, tree]);
    const items = (isMap(node) ? node.items : []) as Pair[];
    if (flow || (isMap(node) && node.flow && items.length)) {
      const text = inFlow({ members });
      if (!items.length) edits.push(node && node.range![0] < node.range![1] ? { start: node.range![0], end: node.range![1], text } : { start: afterColon(pair!), end: afterColon(pair!), text: ` ${text}` });
      else {
        const at = endOf(data, items[items.length - 1].value as Node | null, items[items.length - 1]);
        edits.push({ start: at, end: at, text: `, ${text.slice(2, -2)}` });
      }
    } else if (!items.length) {
      const lines = linesOf({ members }, column < 0 ? 0 : column + step);
      const from = pair ? afterColon(pair) : (node?.range?.[0] ?? data.length);
      // {} or ~ goes, and the group begins on the next line
      if (node && node.range![0] < node.range![1]) edits.push({ start: from, end: node.range![1], text: "" });
      under(pair || !node ? from : data.length, lines);
    } else {
      const own = columnOf(data, items[0]);
      for (const { after, name, value: tree } of adds) {
        const behind = (after && pairs.get(after)) ?? items[items.length - 1];
        under(endOf(data, behind.value as Node | null, behind), linesOf({ members: [[name, tree]] }, own));
      }
    }
  }

  insertions.sort((a, b) => b.column - a.column);
  return applyEdits(data, [...edits, ...insertions.map(({ edit }) => edit)]);
}

const isDone = ({ texts, gone, added, appended }: Changes) => !texts.size && !gone.size && !added.length && !appended.length;

export function writeYaml(format: YamlFormat, data: string | null, task: Task): WrittenFile {
  const file = data ?? "";
  const dialect: Dialect = DIALECTS[format];
  const look = (text: string) => {
    const tree = readTree(text, format === "rails-yaml");
    const found = format === "rails-yaml" ? groupFor(tree.root, task.language) : tree.root;
    if (found?.empty) {
      found.members = [];
      delete found.empty;
    }
    const isThere = found?.members !== undefined;
    const written = changesFor(isThere ? found : { members: [] }, dialect, task);
    const { added } = written.changes;
    // the language is new to the file
    if (!isThere && added.length) {
      written.changes.added = [{ to: tree.root, name: task.language, value: { members: added.map((add): [string, Fresh] => [add.name, add.value]) } }];
    }
    return { tree, ...written };
  };
  // YAML has more ways to write a group than this knows, a text can have copies elsewhere in the file, and
  // a group whose last string went leaves its name free for a text. So the new file is read again: it tells
  // what is left out, and one that does not say what the project says is not given out.
  let now = file;
  let found = look(now);
  for (let pass = 0; pass < 3 && !isDone(found.changes); pass++) {
    now = apply(now, found.tree, found.changes);
    try {
      found = look(now);
    } catch (e) {
      if (e instanceof ApiError && e.message === TOO_LARGE) throw err(400, "validation", "These are too many strings for one YAML file. Export one namespace at a time, or split it by tags");
      break;
    }
  }
  if (isDone(found.changes)) return { data: now, leftOut: found.leftOut, total: found.total };
  throw err(400, "validation", "data is written in a way that its texts cannot be changed in. Load and save it with a YAML tool, or start from no file");
}
