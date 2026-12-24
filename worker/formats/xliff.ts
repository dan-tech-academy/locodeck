// XLIFF 1.2 with a <trans-unit> for each string. parseXliff and serializeXliff take and give single texts,
// as the import and export have always done; readXliff and writeXliff know notes, and write into the file
// that is there.
import { Unfit, applyEdits, asDescription, indentAt, insertBefore, newlineOf, refusal, removeLines } from "../mobile/shared.ts";
import type { Edit, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { NAMED, NODE, XML_LIMITS, decodeEntities, readXml } from "../mobile/xml.ts";
import type { Element } from "../mobile/xml.ts";
import { INLINE, inlineTags } from "../tags.ts";
import { err } from "../util.ts";
import type { Entry } from "./json.ts";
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

export function serializeXliff(entries: Entry[], language: string, sourceLanguage?: string): string {
  // XLIFF trans-unit ids must be unique within the file: when the same key
  // exists in several namespaces, prefix it so units never collide.
  const keyCounts = new Map<string, number>();
  for (const e of entries) keyCounts.set(e.key, (keyCounts.get(e.key) ?? 0) + 1);
  const usedIds = new Set<string>();
  const unitId = (e: Entry) => {
    let id = keyCounts.get(e.key)! > 1 && e.ns ? `${e.ns}:${e.key}` : e.key;
    // keys may legitimately contain ':', so a prefixed id can collide with a
    // literal key: disambiguate deterministically instead of merging units
    if (usedIds.has(id)) {
      let i = 2;
      while (usedIds.has(`${id}~${i}`)) i++;
      id = `${id}~${i}`;
    }
    usedIds.add(id);
    return id;
  };
  const units = entries
    .map(
      (e) =>
        `    <trans-unit id="${xmlEscape(unitId(e))}">\n      <source>${writeInline(e.source ?? e.key)}</source>\n      <target>${writeInline(e.text)}</target>\n    </trans-unit>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="${xmlEscape(sourceLanguage ?? "en")}" target-language="${xmlEscape(language)}" datatype="plaintext" original="locodeck">
    <body>
${units}
    </body>
  </file>
</xliff>
`;
}

// The version of an XLIFF 2 file, whose units have other names, or null for one that is read here.
function laterVersion({ name, attrs }: Element): string | null {
  const prefix = name.slice(0, -"xliff".length);
  const namespace = attrs.get(prefix ? `xmlns:${prefix.slice(0, -1)}` : "xmlns") ?? "";
  const m = /^\s*(2(?:\.\d+)?)\s*$/.exec(attrs.get("version") ?? "") ?? /^urn:oasis:names:tc:xliff:document:(2(?:\.\d+)?)/.exec(namespace);
  return m && m[1];
}

const NO_TARGET = "has no <target>";

export type XliffUnit = { key: string; node: Element; source: Element | undefined; target: Element | undefined; notes: string; file: XliffFile };
// A <file> of an XLIFF: what an app has under the name `original`
export type XliffFile = { node: Element; original: string; body: Element | undefined };

export function readUnits(data: string, limits?: typeof XML_LIMITS): { files: XliffFile[]; units: XliffUnit[] } {
  const { root: file } = readXml(data, limits);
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

// A unit without a <target> is not translated: it is left out and named, and the project keeps what it
// has. An empty or self-closing <target/> clears the text. In a file of the base language, as tools
// extract it from the code, a unit has a <source> alone, and that is the text.
export function parseXliff(data: string, isBase = false): FileStrings {
  const entries: Entry[] = [];
  const leftOut = new Map<string, string>();
  for (const { key, source, target } of readUnits(data).units) {
    if (!key) continue;
    const node = target ?? (isBase ? source : undefined);
    if (node) entries.push({ key, text: readInline(data.slice(node.open, node.close)) });
    else leftOut.set(key, NO_TARGET);
  }
  const keys = new Set(entries.map((e) => e.key));
  return { entries, unread: [...leftOut].map(([key, reason]) => ({ key, reason })), has: (key) => keys.has(key) || leftOut.has(key) };
}

// ---------- notes, and changes in place ----------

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

export function readXliff(data: string, language: string, isBase: boolean): FileStrings {
  const { files, units } = readUnits(data, XML_LIMITS);
  const side = sideOf(files, language, isBase);
  const found = new Map<string, XliffUnit>();
  for (const unit of units) if (unit.key && !found.has(unit.key)) found.set(unit.key, unit);
  const file: FileStrings = { entries: [], unread: [], has: (key) => found.has(key) };
  for (const [key, { source, target, notes }] of found) {
    const node = side === "source" ? source : target ?? (side === "both" ? source : undefined);
    const text = node && readInline(data.slice(node.open, node.close));
    const reason = text === undefined ? NO_TARGET : refusal(key, text);
    const description = asDescription(notes);
    if (reason) file.unread.push({ key, reason });
    else file.entries.push({ key, text: text!, ...(description ? { description } : {}) });
  }
  return file;
}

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

export function writeXliff(data: string | null, task: Task): WrittenFile {
  const { language, base } = task;
  const isBase = language === base;
  const file = data ?? serializeXliff([], language, base).replace("<body>\n\n", "<body>\n");
  const { files, units } = readUnits(file, XML_LIMITS);
  const isSource = sideToWrite(files, language, isBase) === "both";
  const found = new Map<string, XliffUnit>();
  for (const unit of units) if (unit.key && !found.has(unit.key)) found.set(unit.key, unit);
  const edits: Edit[] = [];
  const fresh: string[] = [];
  const contentOf = (node: Element | undefined) => (node ? readInline(file.slice(node.open, node.close)) : null);

  const inFile = new Map([...found].map(([key, { source, target }]): [string, Current] => [key, { text: contentOf(target ?? (isSource ? source : undefined)) }]));
  const { leftOut, total } = mergeInto(task, inFile, {
    set(key, text) {
      const unit = found.get(key)!;
      if (isSource && !unit.target && unit.source) edits.push(contentEdit(file, unit.source, checkedInline(text)));
      else edits.push(...targetEdits(file, unit, checkedInline(text), null));
    },
    remove: (key) => edits.push(dropTarget(file, found.get(key)!.target!)),
    add(key, text) {
      const note = noteIn(task, key);
      fresh.push(
        `<trans-unit id="${xmlEscape(checkedInline(key) && key)}">`,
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
  if (fresh.length && !files.length) throw err(400, "validation", "data has no <file> to put new strings into");
  edits.push(...(fresh.length ? appendUnits(file, files[0], fresh) : []));
  return { data: applyEdits(file, edits), leftOut, total };
}
