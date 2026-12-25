// Android string resources (res/values*/strings.xml), read and written by the rules of aapt2, the
// tool that compiles them (ResourceParser.cpp and ResourceUtils.cpp in the Android sources). Compose
// Multiplatform has the same file with other rules for the texts in it (compose.ts).
import { attributesDiffer, pairTags } from "../tags.ts";
import { err } from "../util.ts";
import {
  QUANTITIES,
  Unfit,
  applyEdits,
  asDescription,
  hasCases,
  indentAt,
  insertBefore,
  newlineOf,
  pluralForms,
  pluralMessage,
  reasonOf,
  refusal,
  removeLines,
} from "./shared.ts";
import type { Edit, FileStrings, IsGone, LeftOut, Strings, Unread, WrittenFile } from "./shared.ts";
import { NAMED, NODE, XML_LIMITS, decodeEntities, readXml } from "./xml.ts";
import type { Element, Entities } from "./xml.ts";

// What the tool that takes the file makes of it
export type Dialect = {
  platform: string;
  // prints the number of a plural
  count: string;
  names: RegExp;
  // the text that an app shows for the content of an element, and the content for a text
  read: (raw: string, entities: Entities) => string;
  write: (text: string, options?: { cdata?: boolean }) => string;
  // whether a string can point at another one, @string/app_name
  references: boolean;
  // whether the build checks the placeholders of a text, unless it has formatted="false"
  needsFormatted: (text: string) => boolean;
  // whether the comment right above a string is its description
  notes: boolean;
};

// ---------- entities ----------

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
  const found = ([...text.matchAll(STYLING)] as RegExpExecArray[]).filter((tag) => attributesDiffer(tag[3]));
  const pairs = pairTags(found);
  const closed = new Set(pairs.values());
  return found.filter((tag) => pairs.has(tag) || closed.has(tag));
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

const ANDROID: Dialect = {
  platform: "Android",
  count: "%d",
  names: /^[\p{XID_Start}_][\p{XID_Continue}.-]*$/u,
  read: readText,
  write: writeText,
  references: true,
  needsFormatted: (text) => !stylingTags(text).length && !formatIsFine(plainTags(text)),
  notes: false,
};

// longer than any text that a project holds, also with every character escaped
const MAX_CONTENT = 1_000_000;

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

function readResources(data: string, dialect: Dialect): Resources {
  const { root: file, doctype } = readXml(data, XML_LIMITS);
  const root = file.nodes[0];
  if (root?.name !== "resources") throw err(400, "validation", `data is not a file of ${dialect.platform} string resources: it has no <resources>`);
  const entities = entitiesOf(doctype);
  const units: Unit[] = [];
  const reasons = new Map<string, string>();
  const taken = new Set<string>();

  const content = (node: Element) => data.slice(node.open, node.close);
  const isReference = (node: Element) => dialect.references && !node.nodes.length && REFERENCE.test(content(node));
  const textOf = (node: Element) => {
    const raw = content(node);
    if (raw.length > MAX_CONTENT) throw new Unfit("is too long for a text");
    const text = dialect.read(raw, entities);
    if (dialect.read(dialect.write(text), NAMED) !== text) throw new Unfit("has markup that would not come back as it is");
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
        if (odd !== undefined) throw new Unfit(`has the quantity "${odd}", which ${dialect.platform} does not know`);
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

// The comment on the line above an element, or on the lines above it
function commentAbove(data: string, { note, start }: Element): string {
  if (!note || indentAt(data, note.start) === null || !/^[ \t]*\r?\n[ \t]*$/.test(data.slice(note.end, start))) return "";
  return asDescription(data.slice(note.start + 4, note.end - 3).trim().replace(/\s*\r?\n\s*/g, "\n"));
}

export function readResourceFile(data: string, dialect: Dialect): FileStrings {
  const { units, reasons, taken } = readResources(data, dialect);
  const entries = units.flatMap((unit) => {
    const note = dialect.notes ? commentAbove(data, unit.node) : "";
    const about = note ? { description: note } : {};
    return unit.kind === "list" ? unit.items.map((item, i) => ({ key: `${unit.key}[${i}]`, text: item.text, ...about })) : [{ key: unit.key, text: unit.text, ...about }];
  });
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
const ANOTHER = /^<[^!\/?]/;

const NO_NOTES: ReadonlyMap<string, string> = new Map();

export function writeResourceFile(
  data: string | null,
  strings: Strings,
  language: string,
  base: string,
  isGone: IsGone,
  dialect: Dialect,
  about = NO_NOTES,
): WrittenFile {
  const { platform, count, read, write, needsFormatted } = dialect;
  const file = data ?? EMPTY;
  const { root, units, reasons, taken } = readResources(file, dialect);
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

  const same = (now: string, text: string) => now === text || now === read(write(text), NAMED);
  const remove = (node: Element) => edits.push(removeLines(file, node.start, node.end, node.note, ANOTHER));
  const itemOf = (text: string, quantity?: string) => `<item${quantity ? ` quantity="${quantity}"` : ""}>${write(text)}</item>`;
  // gives <string name="x"/> or <resources/> a content
  const open = (node: Element, content: string) =>
    edits.push({ start: file.lastIndexOf("/", node.end), end: node.end, text: `>${content}</${node.name}>` });
  const setText = (node: Element, text: string) => {
    if (node.open === node.end) return open(node, write(text));
    const cdata = /^\s*<!\[CDATA\[(?:(?!\]\]>)[\s\S])*\]\]>\s*$/.test(file.slice(node.open, node.close));
    edits.push({ start: node.open, end: node.close, text: write(text, { cdata }) });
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
        const want = pluralForms(text, count, platform) ?? new Map([["other", text]]);
        for (const [quantity, form] of unit.forms) {
          const wanted = want.get(quantity);
          if (wanted === undefined) remove(form.node);
          else if (!same(form.text, wanted)) setText(form.node, wanted);
        }
        for (const quantity of QUANTITIES.filter((q) => want.has(q) && !unit.forms.has(q))) {
          const next = QUANTITIES.slice(QUANTITIES.indexOf(quantity)).find((q) => unit.forms.has(q) && want.has(q));
          add(node, [itemOf(want.get(quantity)!, quantity)], next ? unit.forms.get(next)!.node : undefined);
        }
      }
      total++;
    } catch (e) {
      leftOut.push({ key, language, reason: reasonOf(e) });
    }
  }

  // the strings that are new to the file, each with its description above it
  const noteOf = (key: string) => {
    const note = asDescription(about.get(key)).replace(/--/g, "- -").replace(/-$/, "- ");
    return note && `<!-- ${note.replace(/\r?\n/g, `${nl}${indent}     `)} -->${nl}${indent}`;
  };
  const block = (tag: string, name: string, items: string[]) =>
    [`${noteOf(tag === "string-array" ? `${name}[0]` : name)}<${tag} name="${name}">`, ...items.map((item) => indent + step + item), `${indent}</${tag}>`].join(nl);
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
      if (!dialect.names.test(name)) throw new Unfit(`is no name that ${platform} takes`);
      if (!sourceOf(key)) throw new Unfit(`has no text in ${base}, which ${platform} needs`);
      if (list) {
        const items = wantedItems(name, []);
        fresh.push(block("string-array", name, items.map((item) => itemOf(item))));
        total += items.length;
        continue;
      }
      // the base language's text says which of the two the app asks for: R.plurals or R.string
      if (hasCases(sourceOf(key))) {
        pluralForms(sourceOf(key), count, platform);
        const forms = pluralForms(text, count, platform) ?? new Map([["other", text]]);
        fresh.push(block("plurals", name, QUANTITIES.filter((q) => forms.has(q)).map((q) => itemOf(forms.get(q)!, q))));
      } else {
        if (hasCases(text)) throw new Unfit(`is a plural, and one text in ${base}`);
        fresh.push(`${noteOf(name)}<string name="${name}"${needsFormatted(text) ? ' formatted="false"' : ""}>${write(text)}</string>`);
      }
      total++;
    } catch (e) {
      leftOut.push({ key: list ? name : key, language, reason: reasonOf(e) });
    }
  }
  if (fresh.length) add(root, fresh);
  return { data: applyEdits(file, edits), leftOut, total };
}

export const readAndroid = (data: string): FileStrings => readResourceFile(data, ANDROID);
export const writeAndroid = (data: string | null, strings: Strings, language: string, base: string, isGone: IsGone): WrittenFile =>
  writeResourceFile(data, strings, language, base, isGone, ANDROID);
