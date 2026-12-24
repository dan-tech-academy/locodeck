// XML as translation files have it (Android's strings.xml, XLIFF): every element with its place in the
// file, the entities, and the tags of a text that can stand in a file as elements.
import { Unfit, invalidFile } from "./shared.ts";

export type Element = {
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

// A comment, a CDATA section, an instruction, the document type, a tag or the text between them
export const NODE =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^[>]*(?:\[[\s\S]*?\]\s*)?>|<(\/?)([^\s\/>!?]+)(?=[\s\/>])((?:[^>"'\/]|"[^"]*"|'[^']*'|\/(?!>))*)(\/?)>|[^<]+/y;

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

export function readXml(data: string): { root: Element; doctype: string } {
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
export type Entities = { names: Map<string, string>; left: number };
export const NAMED: Entities = { names: new Map([["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"]]), left: Infinity };

// The characters XML has: no NUL, no other control character but the white space, no half of a pair.
const isCharacter = (code: number) =>
  code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);

export function decodeEntities(text: string, entities: Entities, keepUnknown = false): string {
  return text.replace(/&(?:#(\d+)|#[xX]([\da-fA-F]+)|([\w:.-]+));/g, (all, dec, hex, name) => {
    if (name) {
      const value = entities.names.get(name);
      if (value === undefined && !keepUnknown) throw new Unfit(`uses ${all}, which the file does not define as a text`);
      entities.left -= value?.length ?? 0;
      if (entities.left < 0) throw new Unfit(`uses ${all}, and the file's entities stand for too much text`);
      return value ?? all;
    }
    const code = parseInt(dec ?? hex, dec ? 10 : 16);
    return isCharacter(code) ? String.fromCodePoint(code) : all;
  });
}

// ---------- tags in a text ----------

// The tags of a text that can be elements in XML, each start tag with the end tag that closes it in its
// turn, and one that is empty (<x/>) with itself. The rest are plain characters. `tags` are matches of a
// pattern whose groups are the slash of an end tag, the name, the attributes and the slash of an empty one.
export function pairTags(tags: RegExpExecArray[]): Map<RegExpExecArray, RegExpExecArray> {
  const pairs = new Map<RegExpExecArray, RegExpExecArray>();
  const open: RegExpExecArray[] = [];
  const waiting = new Map<string, number>();
  const count = (name: string, by: number) => waiting.set(name, (waiting.get(name) ?? 0) + by);
  for (const tag of tags) {
    const [, closing, name, attrs, alone] = tag;
    if (!closing) {
      if (alone) pairs.set(tag, tag);
      else {
        open.push(tag);
        count(name, 1);
      }
    } else if (!attrs && !alone && waiting.get(name)) {
      for (;;) {
        const last = open.pop()!;
        count(last[2], -1);
        if (last[2] !== name) continue;
        pairs.set(last, tag);
        break;
      }
    }
  }
  return pairs;
}

export const attributeNames = (attrs: string): string[] => [...attrs.matchAll(/([\w.:-]+)\s*=\s*(?:"[^"]*"|'[^']*')/g)].map((m) => m[1]);

// Whether no attribute of a tag is there twice, which XML does not take
export function attributesDiffer(attrs: string): boolean {
  const names = attributeNames(attrs);
  return new Set(names).size === names.length;
}
