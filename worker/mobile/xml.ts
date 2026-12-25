// XML as translation files have it (Android's strings.xml, XLIFF): every element with its place in the
// file, and the entities.
import { err } from "../util.ts";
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

// What a file of texts stays far below. Without a limit, a file of 10 MB can hold millions of elements,
// and reading it takes seconds.
export const XML_LIMITS = { depth: 100, elements: 300_000 };

export function readXml(data: string, limits = { depth: Infinity, elements: Infinity }): { root: Element; doctype: string } {
  let doctype = "";
  const root: Element = { name: "", attrs: new Map(), start: 0, open: 0, close: data.length, end: data.length, nodes: [], note: null };
  const open = [root];
  let note: Element["note"] = null;
  let count = 0;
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
        if (++count > limits.elements) throw err(400, "validation", `data has more than ${limits.elements.toLocaleString("en")} elements. Split it into several files`);
        if (open.length > limits.depth) throw err(400, "validation", `data has elements more than ${limits.depth} deep`);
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
