// XLIFF 1.2 with a <trans-unit> for each string.
import { Unfit, applyEdits, asDescription, indentAt, insertBefore, newlineOf, removeLines } from "../mobile/shared.ts";
import type { Edit, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { NAMED, NODE, XML_LIMITS, decodeEntities, readXml } from "../mobile/xml.ts";
import type { Element } from "../mobile/xml.ts";
import { INLINE, inlineTags } from "../tags.ts";
import { err } from "../util.ts";
import { mergeInto } from "./merge.ts";
import type { Current } from "./merge.ts";
import { noteIn, sameTag, sourceIn } from "./types.ts";
import type { Task } from "./types.ts";
import { NOT_XML, contentEdit, plainText } from "./xml-text.ts";

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// A text as the content of a <source> or <target>
function writeInline(text: string): string {
  let out = "";
  let at = 0;
  for (const tag of inlineTags(text)) {
    out += xmlEscape(text.slice(at, tag.index)) + tag[0];
    at = tag.index + tag[0].length;
  }
  return out + xmlEscape(text.slice(at));
}

// The other way round. Comments, <mrk> and elements that XLIFF does not have there are passed over, but
// not the text in an element.
function readInline(content: string): string {
  let out = "";
  for (let at = 0; at < content.length; at = NODE.lastIndex) {
    NODE.lastIndex = at;
    const [token, , name] = NODE.exec(content)!;
    if (name !== undefined) out += INLINE.has(name) ? token : "";
    else if (token.startsWith("<![CDATA[")) out += token.slice(9, -3);
    else if (!token.startsWith("<")) out += decodeEntities(token, NAMED, true);
  }
  return out;
}

// The version of an XLIFF 2 file, whose units have other names, or null for one that is read here.
function laterVersion({ name, attrs }: Element): string | null {
  const prefix = name.slice(0, -"xliff".length);
  const namespace = attrs.get(prefix ? `xmlns:${prefix.slice(0, -1)}` : "xmlns") ?? "";
  const m = /^\s*(2(?:\.\d+)?)\s*$/.exec(attrs.get("version") ?? "") ?? /^urn:oasis:names:tc:xliff:document:(2(?:\.\d+)?)/.exec(namespace);
  return m && m[1];
}

export type XliffUnit = { key: string; node: Element; source: Element | undefined; target: Element | undefined; notes: string; file: XliffFile };
// A <file> of an XLIFF: what an app has under the name `original`
export type XliffFile = { node: Element; original: string; body: Element | undefined };

export function readUnits(data: string): { files: XliffFile[]; units: XliffUnit[] } {
  const { root: file } = readXml(data, XML_LIMITS);
  const root = file.nodes.find((node) => /^(?:[^:]+:)?xliff$/.test(node.name));
  const version = root && laterVersion(root);
  if (version) throw err(400, "validation", `data is XLIFF ${version}, and only 1.2 is read. Save it as XLIFF 1.2 and import that`);

  const files: XliffFile[] = [];
  const units: XliffUnit[] = [];
  let current: XliffFile = { node: file, original: "", body: undefined };
  const rest = [file];
  while (rest.length) {
    const node = rest.pop()!;
    if (node.name === "file") {
      current = { node, original: decodeEntities(node.attrs.get("original") ?? "", NAMED, true), body: node.nodes.find((n) => n.name === "body") };
      files.push(current);
    }
    if (node.name === "trans-unit") {
      // only its own: an <alt-trans> in it has a <target> too, which is a suggestion
      const own = (name: string) => node.nodes.find((n) => n.name === name);
      const notes = node.nodes.filter((n) => n.name === "note").map((n) => plainText(data, n).trim());
      units.push({ key: decodeEntities(node.attrs.get("id") ?? "", NAMED, true), node, source: own("source"), target: own("target"), notes: notes.filter(Boolean).join("\n"), file: current });
    } else for (let i = node.nodes.length - 1; i >= 0; i--) rest.push(node.nodes[i]);
  }
  if (!units.length && root?.name !== "xliff") throw err(400, "validation", "data is not valid XLIFF");
  return { files, units };
}

// ---------- reading ----------

// Which text of its units a file has for a language: the <target>, or for the language that the file is
// translated from, the <source>. A file of that language alone can have both, and then the <target> is the
// one that somebody has edited.
export type Side = "source" | "target" | "both";
export function sideOf(files: XliffFile[], language: string, isBase: boolean): Side {
  const tag = (name: string) => decodeEntities(files[0]?.node.attrs.get(name) ?? "", NAMED, true);
  const isSource = tag("source-language") ? sameTag(tag("source-language"), language) : isBase;
  if (!isSource) return isBase && !tag("target-language") ? "both" : "target";
  return tag("target-language") && !sameTag(tag("target-language"), language) ? "source" : "both";
}
// Nobody's text goes over the <target> of another language.
export function sideToWrite(files: XliffFile[], language: string, isBase: boolean): Exclude<Side, "source"> {
  const side = sideOf(files, language, isBase);
  if (side !== "source") return side;
  throw err(400, "validation", `data is the file for ${files[0].node.attrs.get("target-language")}, and ${language} is the language it is translated from`);
}

// Where a unit has its text for the language
const textNode = ({ source, target }: XliffUnit, side: Side) => (side === "source" ? source : target ?? (side === "both" ? source : undefined));

// The units by key. Of two with one id the last that has a text counts, as it always has for the import.
function unitsByKey(units: XliffUnit[], side: Side): Map<string, XliffUnit> {
  const found = new Map<string, XliffUnit>();
  for (const unit of units) if (unit.key && (!found.has(unit.key) || textNode(unit, side))) found.set(unit.key, unit);
  return found;
}

// How many characters a text may have, up to the most that a string of a project takes. A maxwidth without
// a size-unit is in pixels.
const MAX_LIMIT = 100_000;
function limitOf({ attrs }: Element): number | undefined {
  const limit = Number(attrs.get("maxwidth") ?? NaN);
  return attrs.get("size-unit") === "char" && Number.isInteger(limit) && limit > 0 && limit <= MAX_LIMIT ? limit : undefined;
}

// A unit without a <target> is not translated: it is left out and named, and the project keeps what it
// has. An empty or self-closing <target/> clears the text. In a file of the base language, as tools
// extract it from the code, a unit has a <source> alone, and that is the text.
export function readXliff(data: string, language: string, isBase: boolean): FileStrings {
  const { files, units } = readUnits(data);
  const named = sideOf(files, language, isBase);
  const side = isBase && named === "target" ? "both" : named;
  const found = unitsByKey(units, side);
  const file: FileStrings = { entries: [], unread: [], has: (key) => found.has(key) };
  for (const [key, unit] of found) {
    const node = textNode(unit, side);
    if (!node) {
      file.unread.push({ key, reason: "has no <target>" });
      continue;
    }
    const description = asDescription(unit.notes);
    const maxLength = limitOf(unit.node);
    file.entries.push({ key, text: readInline(data.slice(node.open, node.close)), ...(description ? { description } : {}), ...(maxLength ? { maxLength } : {}) });
  }
  return file;
}

// ---------- changes in place ----------

// What says that a translation is not finished
const UNFINISHED = /^(?:new|needs-.*)$/;

// Gives a unit another <target>, or its first one. `state` is for one that is new.
export function targetEdits(data: string, { node, source, target }: XliffUnit, content: string, state: string | null): Edit[] {
  if (target) {
    const edits = [contentEdit(data, target, content)];
    const start = data.slice(target.start, target.open);
    const old = /\sstate\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(start);
    if (old && UNFINISHED.test(old[1] ?? old[2])) {
      const at = target.start + old.index + old[0].search(/["']/) + 1;
      edits.push({ start: at, end: at + (old[1] ?? old[2]).length, text: "translated" });
    }
    return edits;
  }
  const element = `<target${state ? ` state="${state}"` : ""}>${content}</target>`;
  if (source) {
    const indent = indentAt(data, source.start);
    return [{ start: source.end, end: source.end, text: indent === null ? element : newlineOf(data) + indent + element }];
  }
  return [node.open === node.end ? contentEdit(data, node, element) : insertBefore(data, node.nodes[0]?.start ?? node.close, element, `${indentAt(data, node.start) ?? ""}  `)];
}

// A unit that nobody has translated has no <target>
export const dropTarget = (data: string, target: Element): Edit => removeLines(data, target.start, target.end, null, /^<[^!\/?]/);

// Puts lines at the end of the <body> of a file
export function appendUnits(data: string, { node, body }: XliffFile, lines: string[]): Edit[] {
  if (!lines.length) return [];
  const newline = newlineOf(data);
  const at = body ?? node;
  const own = indentAt(data, at.start) ?? "";
  const indent = (at.nodes[0] && indentAt(data, at.nodes[0].start)) ?? `${own}  `;
  const text = lines.map((line) => indent + line);
  if (!body) return [insertBefore(data, node.close, ["<body>", ...text, `${own}  </body>`].join(newline), `${own}  `)];
  if (body.open === body.end) return [contentEdit(data, body, newline + text.join(newline) + newline + own)];
  return text.map((line) => insertBefore(data, body.close, line.slice(indent.length), indent));
}

function checkedInline(text: string): string {
  const wrong = NOT_XML.exec(text);
  if (wrong) throw new Unfit(`has the character U+${wrong[0].charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}, which XML has no place for`);
  return writeInline(text).replace(/\r/g, "&#xD;");
}

// Gives a unit another limit for its text. One that is in pixels or bytes stays as it is.
function limitEdits(data: string, node: Element, limit: number): Edit[] {
  const start = data.slice(node.start, node.open);
  const place = (name: string) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(start);
    const value = m && (m[1] ?? m[2]);
    const end = m ? node.start + m.index + m[0].length : 0;
    return m && { value, start: end - 1 - value!.length, end: end - 1 };
  };
  const [id, width, unit] = [place("id"), place("maxwidth"), place("size-unit")];
  if (unit ? unit.value !== "char" : width) return [];
  if (width) return [{ start: width.start, end: width.end, text: String(limit) }];
  const at = (unit ?? id)!.end + 1;
  return [{ start: at, end: at, text: ` maxwidth="${limit}"${unit ? "" : ' size-unit="char"'}` }];
}

const newFile = (language: string, base: string) => `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="${xmlEscape(base)}" target-language="${xmlEscape(language)}" datatype="plaintext" original="locodeck">
    <body>
    </body>
  </file>
</xliff>
`;

export function writeXliff(data: string | null, task: Task): WrittenFile {
  const { language, base } = task;
  const isBase = language === base;
  const file = data ?? newFile(language, base);
  const { files, units } = readUnits(file);
  const side = sideToWrite(files, language, isBase);
  const isSource = side === "both";
  const found = unitsByKey(units, side);
  const edits: Edit[] = [];
  const fresh: string[] = [];
  const contentOf = (node: Element | undefined) => (node ? readInline(file.slice(node.open, node.close)) : null);

  const inFile = new Map([...found].map(([key, unit]): [string, Current] => [key, { text: contentOf(textNode(unit, side)) }]));
  const { leftOut, total } = mergeInto(task, inFile, {
    set(key, text) {
      const unit = found.get(key)!;
      if (isSource && !unit.target && unit.source) edits.push(contentEdit(file, unit.source, checkedInline(text)));
      else edits.push(...targetEdits(file, unit, checkedInline(text), null));
    },
    // A unit without a target is one to translate, which a deleted string is not
    remove(key) {
      const { node, target } = found.get(key)!;
      edits.push(target && !task.deleted.has(key) ? dropTarget(file, target) : removeLines(file, node.start, node.end, null, /(?!)/));
    },
    add(key, text) {
      const note = noteIn(task, key);
      const limit = task.limits.get(key);
      fresh.push(
        `<trans-unit id="${xmlEscape(checkedInline(key) && key)}"${limit ? ` maxwidth="${limit}" size-unit="char"` : ""}>`,
        `  <source>${checkedInline(sourceIn(task, key) || key)}</source>`,
        `  <target>${checkedInline(text)}</target>`,
        ...(note ? [`  <note>${checkedInline(note)}</note>`] : []),
        "</trans-unit>",
      );
    },
  });
  // The <source> in a file of another tool comes from the code of the app. In one from here it is the text
  // of the base language, which can have changed.
  for (const [key, { source, file: { original } }] of found) {
    const text = sourceIn(task, key);
    if (original !== "locodeck" || !source || !text || contentOf(source) === text || (isSource && !found.get(key)!.target)) continue;
    if (!NOT_XML.test(text)) edits.push(contentEdit(file, source, writeInline(text)));
  }
  for (const [key, { node }] of found) {
    const limit = task.limits.get(key);
    if (limit && limit !== limitOf(node)) edits.push(...limitEdits(file, node, limit));
  }
  if (fresh.length && !files.length) throw err(400, "validation", "data has no <file> to put new strings into");
  edits.push(...(fresh.length ? appendUnits(file, files[0], fresh) : []));
  return { data: applyEdits(file, edits), leftOut, total };
}
