// Android string resources (res/values*/strings.xml), read and written by the rules of aapt2, the
// tool that compiles them (ResourceParser.cpp and ResourceUtils.cpp in the Android sources).
import { err } from "../util.ts";
import {
  QUANTITIES,
  Unfit,
  applyEdits,
  hasCases,
  indentAt,
  insertBefore,
  invalidFile,
  newlineOf,
  pluralForms,
  pluralMessage,
  reasonOf,
  refusal,
  removeLines,
} from "./shared.ts";
import type { Edit, FileStrings, IsGone, LeftOut, Strings, Unread, WrittenFile } from "./shared.ts";

// ---------- XML, with the place of every element ----------

type Element = {
  name: string;
  attrs: Map<string, string>;
  // the start tag stands from `start` to `open`, the end tag from `close` to `end`
  start: number;
  open: number;
  close: number;
  end: number;
  nodes: Element[];
  // the comment above it, if any
  note: { start: number; end: number } | null;
};

const NODE =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^[>]*(?:\[[\s\S]*?\]\s*)?>|<(\/?)([^\s\/>!?]+)((?:[^>"'\/]|"[^"]*"|'[^']*'|\/(?!>))*)(\/?)>|[^<]+/y;

// name="value" pairs, or null for what is none
const ATTRIBUTE = /\s+([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
function attributesOf(text: string): Map<string, string> | null {
  const found = new Map<string, string>();
  let at = 0;
  for (ATTRIBUTE.lastIndex = 0; ; at = ATTRIBUTE.lastIndex) {
    const m = ATTRIBUTE.exec(text);
    if (!m) return text.slice(at).trim() ? null : found;
    if (!found.has(m[1])) found.set(m[1], m[2] ?? m[3]);
  }
}

function readXml(data: string): { root: Element; doctype: string } {
  let doctype = "";
  const root: Element = { name: "", attrs: new Map(), start: 0, open: 0, close: data.length, end: data.length, nodes: [], note: null };
  const open = [root];
  let note: Element["note"] = null;
  for (let at = 0; at < data.length; ) {
    NODE.lastIndex = at;
    const m = NODE.exec(data);
    if (!m) throw invalidFile("valid XML", data, at);
    const [token, closing, name, attrs, alone] = m;
    const end = at + token.length;
    const parent = open[open.length - 1];
    if (name === undefined) {
      if (token.startsWith("<!--")) note = { start: at, end };
      if (token.startsWith("<!DOCTYPE")) doctype = token;
    } else {
      if (!closing) {
        const pairs = attributesOf(attrs);
        if (!pairs) throw invalidFile("valid XML", data, at);
        const node: Element = { name, attrs: pairs, start: at, open: end, close: end, end, nodes: [], note };
        parent.nodes.push(node);
        if (!alone) open.push(node);
      } else {
        if (open.length === 1 || parent.name !== name) throw invalidFile("valid XML", data, at);
        parent.close = at;
        parent.end = end;
        open.pop();
      }
      note = null;
    }
    at = end;
  }
  if (open.length > 1) throw invalidFile("valid XML", data, open[open.length - 1].start);
  return { root, doctype };
}

// Named entities, and how much text the ones of a file may still stand for: a short file could name
// more than fits into memory.
type Entities = { names: Map<string, string>; left: number };
const NAMED: Entities = { names: new Map([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"]]), left: Infinity };
const MAX_ENTITY_TEXT = 1_000_000;

// The named entities of a file: XML's own five, and those its DOCTYPE defines as plain text.
function entitiesOf(doctype: string): Entities {
  const entities: Entities = { names: new Map(NAMED.names), left: MAX_ENTITY_TEXT };
  const subset = doctype.slice(doctype.indexOf("[") + 1, doctype.lastIndexOf("]"));
  for (const m of subset.matchAll(/<!ENTITY\s+([\w:.-]+)\s+(?:"([^"]*)"|'([^']*)')\s*>/g)) {
    try {
      const value = decodeEntities(m[2] ?? m[3], entities, true);
      // one that holds markup is left unknown
      if (!value.includes("<")) entities.names.set(m[1], value);
    } catch (e) {
      reasonOf(e); // too much text: unknown as well
    }
  }
  return entities;
}

function decodeEntities(text: string, entities: Entities, keepUnknown = false): string {
  return text.replace(/&(?:#(\d+)|#[xX]([\da-fA-F]+)|([\w:.-]+));/g, (all, dec, hex, name) => {
    if (name) {
      const value = entities.names.get(name);
      if (value === undefined && !keepUnknown) throw new Unfit(`uses ${all}, which the file does not define as a text`);
      entities.left -= value?.length ?? 0;
      if (entities.left < 0) throw new Unfit(`uses ${all}, and the file's entities stand for too much text`);
      return value ?? all;
    }
    const code = parseInt(dec ?? hex, dec ? 10 : 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

function attribute(element: Element, name: string): string | null {
  const value = element.attrs.get(name);
  return value === undefined ? null : decodeEntities(value, NAMED, true);
}

// ---------- the text of a string ----------

// A text keeps the styling tags of a string as they are, <b>bold</b>. Where the string has one as
// plain characters, for Html.fromHtml, the text has "&lt;" in their place, as the file does.
const markPlainTags = (plain: string) => plain.replace(/&(?=(?:amp;)*lt;)/g, "&amp;").replace(/<(?=[A-Za-z\/!?])/g, "&lt;");
const plainTags = (text: string) => text.replace(/&(amp;)?((?:amp;)*)lt;/g, (_, more, rest) => (more ? `&${rest}lt;` : "<"));

const STYLING = /<(\/?)([A-Za-z_][\w.-]*)((?:\s+[A-Za-z_][\w.-]*(?::[\w.-]+)?\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g;

// The tags of a text that can be tags in XML: each closed in its turn. Others are plain characters.
function stylingTags(text: string): RegExpExecArray[] {
  const found = [...text.matchAll(STYLING)] as RegExpExecArray[];
  const pairs = new Set<RegExpExecArray>();
  const open: RegExpExecArray[] = [];
  const waiting = new Map<string, number>();
  const count = (name: string, by: number) => waiting.set(name, (waiting.get(name) ?? 0) + by);
  for (const tag of found) {
    const [, closing, name, attrs, alone] = tag;
    const names = [...attrs.matchAll(/([\w.:-]+)\s*=\s*(?:"[^"]*"|'[^']*')/g)].map((m) => m[1]);
    if (new Set(names).size < names.length) continue;
    if (!closing) {
      if (alone) pairs.add(tag);
      else {
        open.push(tag);
        count(name, 1);
      }
    } else if (!attrs && !alone && waiting.get(name)) {
      for (;;) {
        const last = open.pop()!;
        count(last[2], -1);
        if (last[2] !== name) continue;
        pairs.add(last).add(tag);
        break;
      }
    }
  }
  return found.filter((tag) => pairs.has(tag));
}

// What the app shows for the content of a <string> or an <item>. White space collapses to one space
// except between quotes, a backslash escapes, and both start anew at a styling tag. Tags with a
// prefix (xliff:g) only mark a part for translators and are not kept.
function readText(raw: string, entities: Entities): string {
  const parts: { tag: string; text: string }[] = [{ tag: "", text: "" }];
  for (let at = 0; at < raw.length; at = NODE.lastIndex) {
    NODE.lastIndex = at;
    const m = NODE.exec(raw)!;
    const [token, , name] = m;
    if (name !== undefined) parts.push({ tag: name.includes(":") ? "" : token, text: "" });
    else if (token.startsWith("<![CDATA[")) parts[parts.length - 1].text += token.slice(9, -3);
    else if (!token.startsWith("<")) parts[parts.length - 1].text += decodeEntities(token, entities);
  }
  const texts = parts.filter((p) => p.text);
  if (texts.length && !parts.some((p) => p.tag)) {
    texts[0].text = texts[0].text.replace(/^[ \t\n\v\f\r]+/, "");
    const last = texts[texts.length - 1];
    let end = last.text.length;
    while (end && " \t\n\v\f\r".includes(last.text[end - 1])) end--;
    last.text = last.text.slice(0, end);
  }
  let out = "";
  let plain = "";
  let quoted = false;
  let spaced = false;
  for (const { tag, text } of parts) {
    if (tag) {
      out += markPlainTags(plain) + tag;
      plain = "";
      quoted = false;
      spaced = false;
    }
    plain += text.replace(/[ \t\n\v\f\r]+|\\(?:u([\da-fA-F]{4})|([\s\S]?))|"|[^ \t\n\v\f\r\\"]+/g, (m, hex, escaped) => {
      if (!quoted && /^[ \t\n\v\f\r]/.test(m)) {
        const again = spaced;
        spaced = true;
        return again ? "" : " ";
      }
      spaced = false;
      if (m === '"') quoted = !quoted;
      if (m === '"') return "";
      if (hex) return String.fromCharCode(parseInt(hex, 16));
      if (escaped === undefined) return m;
      return escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
    });
  }
  return out + markPlainTags(plain);
}

const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// The content of a <string> or an <item> that shows this text.
function writeText(text: string, { cdata = false } = {}): string {
  const tags = stylingTags(text);
  const escape = (part: string, first: boolean, last: boolean) => {
    let s = plainTags(part)
      .replace(/[\\'"]/g, "\\$&")
      .replace(/\n/g, "\\n")
      .replace(/\t/g, "\\t")
      .replace(/[\0-\x1f\x7f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}`)
      .replace(/ (?= )/g, "\\u0020");
    if (last) s = s.replace(/ $/, "\\u0020");
    // a string that starts with @ or ? is read as a reference
    if (first) s = s.replace(/^ /, "\\u0020").replace(/^[@?]/, "\\$&");
    return s;
  };
  if (cdata && !tags.length) {
    const s = escape(text, true, true);
    if (!s.includes("]]>")) return `<![CDATA[${s}]]>`;
  }
  let out = "";
  let at = 0;
  for (const tag of tags) {
    out += escapeXml(escape(text.slice(at, tag.index), at === 0, false)) + tag[0].replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/g, "&amp;");
    at = tag.index + tag[0].length;
  }
  return out + escapeXml(escape(text.slice(at), at === 0, true));
}

// Whether aapt2 takes the text without formatted="false": several placeholders have to be numbered.
// The same reading of a text as VerifyJavaStringFormat, which leaves formats of dates alone.
function formatIsFine(text: string): boolean {
  let args = 0;
  let unnumbered = false;
  for (const m of text.matchAll(/%(?:([%n])|(\d+)(?=(\$?))\$?|(<)\$?|)[-#+ ,(\d]*([\s\S]?)/g)) {
    if (m[1]) continue;
    args++;
    if (!m[2] || !m[3]) unnumbered = true;
    if (/[DFKMWZkmwyz]/.test(m[5])) return true;
  }
  return args < 2 || !unnumbered;
}

// ---------- the strings of a file ----------

type Item = { node: Element; text: string };
type Unit =
  | { kind: "string"; key: string; node: Element; text: string }
  | { kind: "plurals"; key: string; node: Element; text: string; forms: Map<string, Item> }
  | { kind: "list"; key: string; node: Element; items: Item[] };

// `taken` has every string resource by its id, also those that are not in `units`, and `reasons` why
// some of them could not be read. The id of a list is its name and [], since the app may have a string
// of that name as well (R.array.days, R.string.days).
type Resources = { root: Element; units: Unit[]; reasons: Map<string, string>; taken: Set<string> };
const listId = (name: string) => `${name}[]`;

// @string/app_name, @null or ?attr/title: a string that only points at another resource
const REFERENCE =
  /^\s*(?:@null|@empty|@[+*]?(?:[\w.]+:)?(?:anim|animator|array|attr|bool|color|dimen|drawable|font|fraction|id|integer|interpolator|layout|macro|menu|mipmap|navigation|overlayable|plurals|raw|string|style|transition|xml)\/[\w.$-]+|\?(?:[\w.]+:)?(?:attr\/)?[\w.-]+)\s*$/;

function readResources(data: string): Resources {
  const { root: file, doctype } = readXml(data);
  const root = file.nodes[0];
  if (root?.name !== "resources") throw err(400, "validation", "data is not a file of Android string resources: it has no <resources>");
  const entities = entitiesOf(doctype);
  const units: Unit[] = [];
  const reasons = new Map<string, string>();
  const taken = new Set<string>();

  const content = (node: Element) => data.slice(node.open, node.close);
  const isReference = (node: Element) => !node.nodes.length && REFERENCE.test(content(node));
  const textOf = (node: Element) => {
    const text = readText(content(node), entities);
    if (readText(writeText(text), NAMED) !== text) throw new Unfit("has markup that would not come back as it is");
    return text;
  };
  const accept = (key: string, text: string) => {
    const reason = refusal(key, text);
    if (reason) throw new Unfit(reason);
  };

  for (const node of root.nodes) {
    const key = attribute(node, "name");
    const plain = node.name === "string" || (node.name === "item" && attribute(node, "type") === "string");
    if (!key || !(plain || node.name === "plurals" || node.name === "string-array")) continue;
    const items = plain ? [node] : node.nodes.filter((n) => n.name === "item");
    const id = node.name === "string-array" ? listId(key) : key;
    const again = taken.has(id);
    taken.add(id);
    if (/^false$/i.test(attribute(node, "translatable") ?? "") || (items.length && items.every(isReference))) continue;
    try {
      if (attribute(node, "product")) throw new Unfit("differs by product");
      if (again) throw new Unfit("has the name of another string in the file");
      if (items.some(isReference)) throw new Unfit("mixes texts with references to other strings");
      if (plain) {
        const text = textOf(node);
        accept(key, text);
        units.push({ kind: "string", key, node, text });
      } else if (node.name === "plurals") {
        const forms = new Map<string, Item>();
        for (const item of items) forms.set((attribute(item, "quantity") ?? "").trim(), { node: item, text: textOf(item) });
        const odd = [...forms.keys()].find((q) => !QUANTITIES.includes(q));
        if (odd !== undefined) throw new Unfit(`has the quantity "${odd}", which Android does not know`);
        const text = pluralMessage(new Map([...forms].map(([q, item]) => [q, item.text])));
        accept(key, text);
        units.push({ kind: "plurals", key, node, text, forms });
      } else {
        const list = items.map((item) => ({ node: item, text: textOf(item) }));
        list.forEach((item, i) => accept(`${key}[${i}]`, item.text));
        units.push({ kind: "list", key, node, items: list });
      }
    } catch (e) {
      const reason = reasonOf(e);
      if (!reasons.has(id)) reasons.set(id, reason);
    }
  }
  return { root, units, reasons, taken };
}

// The list that an item's key belongs to, and its place there: days[0]
const LIST_KEY = /^(.+)\[(\d{1,4})\]$/;
const listOf = (key: string): string | undefined => LIST_KEY.exec(key)?.[1];

export function readAndroid(data: string): FileStrings {
  const { units, reasons, taken } = readResources(data);
  const entries = units.flatMap((unit) =>
    unit.kind === "list" ? unit.items.map((item, i) => ({ key: `${unit.key}[${i}]`, text: item.text })) : [{ key: unit.key, text: unit.text }],
  );
  // an item that the file's list does not have is not in the file, unless the list could not be read
  const items = new Set(entries.map((entry) => entry.key));
  const lists = new Set(units.filter((unit) => unit.kind === "list").map((unit) => unit.key));
  const has = (key: string) => {
    const list = listOf(key);
    return items.has(key) || taken.has(key) || (list !== undefined && taken.has(listId(list)) && !lists.has(list));
  };
  const unread: Unread[] = [...reasons].map(([id, reason]) => ({ key: id.replace(/\[\]$/, ""), reason }));
  return { entries, unread, has };
}

// ---------- writing ----------

const EMPTY = '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n</resources>\n';
const NAME = /^[\p{XID_Start}_][\p{XID_Continue}.-]*$/u;
const ANOTHER = /^<[^!\/?]/;

const needsFormatted = (text: string) => !stylingTags(text).length && !formatIsFine(plainTags(text));

export function writeAndroid(data: string | null, strings: Strings, language: string, base: string, isGone: IsGone): WrittenFile {
  const file = data ?? EMPTY;
  const { root, units, reasons, taken } = readResources(file);
  const isBase = language === base;
  const edits: Edit[] = [];
  const leftOut: LeftOut[] = [];
  let total = 0;

  const textOf = (key: string) => strings.get(key)?.[language] ?? "";
  const sourceOf = (key: string) => strings.get(key)?.[base] ?? "";
  // how many items each list of the project has, and which lists have a text in this language
  const sizes = new Map<string, number>();
  const begun = new Set<string>();
  for (const key of strings.keys()) {
    const m = LIST_KEY.exec(key);
    if (!m) continue;
    sizes.set(m[1], Math.max(sizes.get(m[1]) ?? 0, Number(m[2]) + 1));
    if (textOf(key)) begun.add(m[1]);
  }

  const nl = newlineOf(file);
  const first = root.nodes[0];
  const indent = (first && indentAt(file, first.start)) ?? "    ";
  const step = indent || "    ";

  const same = (now: string, text: string) => now === text || now === readText(writeText(text), NAMED);
  const remove = (node: Element) => edits.push(removeLines(file, node.start, node.end, node.note, ANOTHER));
  const itemOf = (text: string, quantity?: string) => `<item${quantity ? ` quantity="${quantity}"` : ""}>${writeText(text)}</item>`;
  // gives <string name="x"/> or <resources/> a content
  const open = (node: Element, content: string) =>
    edits.push({ start: file.lastIndexOf("/", node.end), end: node.end, text: `>${content}</${node.name}>` });
  const setText = (node: Element, text: string) => {
    if (node.open === node.end) return open(node, writeText(text));
    const cdata = /^\s*<!\[CDATA\[(?:(?!\]\]>)[\s\S])*\]\]>\s*$/.test(file.slice(node.open, node.close));
    edits.push({ start: node.open, end: node.close, text: writeText(text, { cdata }) });
  };
  // Puts new elements in front of `next`, or at the end of `parent`
  const add = (parent: Element, elements: string[], next?: Element) => {
    const sibling = parent.nodes[0];
    const inner = (sibling && indentAt(file, sibling.start)) ?? (parent === root ? indent : indent + step);
    if (parent.open === parent.end) open(parent, nl + elements.map((el) => inner + el + nl).join("") + (indentAt(file, parent.start) ?? ""));
    else for (const el of elements) edits.push(insertBefore(file, next?.start ?? parent.close, el, inner));
  };

  // The items a list should have. An app reads them by their place, so a list is written whole or
  // not at all. The base language's file keeps the items that the project does not know.
  const wantedItems = (name: string, now: Item[]): string[] => {
    const known = (i: number) => strings.has(`${name}[${i}]`);
    const size = Math.max(sizes.get(name) ?? 0, isBase ? now.length : 0);
    return Array.from({ length: size }, (_, i) => {
      const text = isBase && now[i] && !known(i) ? now[i].text : textOf(`${name}[${i}]`);
      if (!text && !(known(i) && !sourceOf(`${name}[${i}]`))) throw new Unfit(`has no text for item ${i}, and a list is written whole`);
      return text;
    });
  };

  for (const unit of units) {
    const { key, node } = unit;
    try {
      if (unit.kind === "list") {
        if (!begun.has(key)) {
          if (!isBase && unit.items.length && unit.items.every((_, i) => isGone(`${key}[${i}]`))) remove(node);
          continue;
        }
        const want = wantedItems(key, unit.items);
        unit.items.forEach((item, i) => {
          if (i >= want.length) remove(item.node);
          else if (!same(item.text, want[i])) setText(item.node, want[i]);
        });
        if (want.length > unit.items.length) add(node, want.slice(unit.items.length).map((text) => itemOf(text)));
        total += want.length;
        continue;
      }
      const text = textOf(key);
      if (!text) {
        if (!isBase && unit.text && isGone(key)) remove(node);
        continue;
      }
      if (text === unit.text) {
        // as it is
      } else if (unit.kind === "string") {
        if (hasCases(text) && !hasCases(unit.text)) throw new Unfit("is a plural or a select, and one text in the file");
        if (!same(unit.text, text)) {
          setText(node, text);
          const at = node.start + 1 + node.name.length;
          if (needsFormatted(text) && attribute(node, "formatted") === null) edits.push({ start: at, end: at, text: ' formatted="false"' });
        }
      } else {
        const want = pluralForms(text, "%d", "Android") ?? new Map([["other", text]]);
        for (const [quantity, form] of unit.forms) {
          const wanted = want.get(quantity);
          if (wanted === undefined) remove(form.node);
          else if (!same(form.text, wanted)) setText(form.node, wanted);
        }
        for (const quantity of QUANTITIES.filter((q) => want.has(q) && !unit.forms.has(q))) {
          const next = QUANTITIES.slice(QUANTITIES.indexOf(quantity)).find((q) => unit.forms.has(q) && want.has(q));
          add(node, [itemOf(want.get(quantity)!, quantity)], next && unit.forms.get(next)!.node);
        }
      }
      total++;
    } catch (e) {
      leftOut.push({ key, language, reason: reasonOf(e) });
    }
  }

  // the strings that are new to the file
  const block = (tag: string, name: string, items: string[]) =>
    [`<${tag} name="${name}">`, ...items.map((item) => indent + step + item), `${indent}</${tag}>`].join(nl);
  const lists = new Set(units.filter((unit) => unit.kind === "list").map((unit) => unit.key));
  const single = new Set(units.filter((unit) => unit.kind !== "list").map((unit) => unit.key));
  const fresh: string[] = [];
  for (const key of strings.keys()) {
    const text = textOf(key);
    const list = listOf(key);
    const name = list ?? key;
    if (!text || (list ? lists : single).has(name)) continue;
    if (list) lists.add(name);
    try {
      const id = list ? listId(list) : key;
      if (taken.has(id)) throw new Unfit(reasons.get(id) ?? "is not for translation in the file");
      if (!NAME.test(name)) throw new Unfit("is no name that Android takes");
      if (!sourceOf(key)) throw new Unfit(`has no text in ${base}, which Android needs`);
      if (list) {
        const items = wantedItems(name, []);
        fresh.push(block("string-array", name, items.map((item) => itemOf(item))));
        total += items.length;
        continue;
      }
      // the base language's text says which of the two the app asks for: R.plurals or R.string
      if (hasCases(sourceOf(key))) {
        pluralForms(sourceOf(key), "%d", "Android");
        const forms = pluralForms(text, "%d", "Android") ?? new Map([["other", text]]);
        fresh.push(block("plurals", name, QUANTITIES.filter((q) => forms.has(q)).map((q) => itemOf(forms.get(q)!, q))));
      } else {
        if (hasCases(text)) throw new Unfit(`is a plural, and one text in ${base}`);
        fresh.push(`<string name="${name}"${needsFormatted(text) ? ' formatted="false"' : ""}>${writeText(text)}</string>`);
      }
      total++;
    } catch (e) {
      leftOut.push({ key: list ? name : key, language, reason: reasonOf(e) });
    }
  }
  if (fresh.length) add(root, fresh);
  return { data: applyEdits(file, edits), leftOut, total };
}
