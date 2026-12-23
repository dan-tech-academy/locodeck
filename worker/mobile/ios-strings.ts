// iOS and macOS .strings files, read by the rules of CoreFoundation's parser of old-style property
// lists (CFPropertyList.c), which is what an app reads them with.
import { err } from "../util.ts";
import { Unfit, applyEdits, hasCases, invalidFile, newlineOf, reasonOf, refusal, removeLines } from "./shared.ts";
import type { Edit, FileStrings, IsGone, LeftOut, Strings, WrittenFile } from "./shared.ts";

// `text` is null for a value that is a list or a dictionary; `value` is null for the short "key";
type Place = { start: number; end: number };
type Unit = { key: string; text: string | null; value: Place | null; start: number; keyEnd: number; end: number; note: Place | null };

const GAP = /[\t-\r \u2028\u2029]+|\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?\*\//y;
const STRING = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"|'[^'\\]*(?:\\[\s\S][^'\\]*)*'|(?!\/[\/*])[\w$\/:.-]+/y;
const ESCAPES: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };

// What a word or a quoted text says, or null when it has an octal escape above ASCII: those are
// characters of a table that only old NeXTSTEP files use.
function decode(token: string): string | null {
  if (!/^["']/.test(token)) return token;
  let known = true;
  const text = token.slice(1, -1).replace(/\\(?:([0-7]{1,3})|U([\da-fA-F]{0,4})|([\s\S]))/g, (_, octal, hex, ch) => {
    if (ch) return ESCAPES[ch] ?? ch;
    const code = octal ? parseInt(octal, 8) & 0xff : parseInt(hex || "0", 16);
    if (octal && code > 127) known = false;
    return String.fromCharCode(code);
  });
  return known ? text : null;
}

const encode = (text: string) =>
  `"${text
    .replace(/["\\]/g, "\\$&")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/[\0-\x1f\x7f]/g, (ch) => `\\U${ch.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;

function readUnits(data: string): Unit[] {
  if (/^\uFEFF?\s*(?:<\?xml|<!DOCTYPE|<plist|bplist)/.test(data)) {
    throw err(400, "validation", "data is a property list. A .strings file has its texts as \"key\" = \"text\";");
  }
  const units: Unit[] = [];
  let at = data[0] === "\uFEFF" ? 1 : 0;
  let note: Place | null = null;
  const fail = () => invalidFile("a valid .strings file", data, at);
  const skip = () => {
    for (GAP.lastIndex = at; GAP.test(data); at = GAP.lastIndex) if (data[at] === "/") note = { start: at, end: GAP.lastIndex };
  };
  const take = () => {
    STRING.lastIndex = at;
    const m = STRING.exec(data);
    if (!m) throw fail();
    at = STRING.lastIndex;
    return m[0];
  };
  // a value that is no text: ( list ), { dictionary } or < data >
  const pass = () => {
    let depth = 0;
    do {
      skip();
      if (at >= data.length) throw fail();
      if ("({<".includes(data[at])) depth++;
      else if (")}>".includes(data[at])) depth--;
      else if (!",;=".includes(data[at])) {
        take();
        continue;
      }
      at++;
    } while (depth > 0);
  };
  for (;;) {
    note = null;
    skip();
    if (at >= data.length) return units;
    const above = note;
    const start = at;
    const name = take();
    const key = decode(name) ?? name;
    const keyEnd = at;
    skip();
    let text = decode(name);
    let value: Place | null = null;
    if (data[at] === "=") {
      at++;
      skip();
      const from = at;
      if ("({<".includes(data[at] ?? "")) {
        pass();
        text = null;
      } else {
        text = decode(take());
      }
      value = { start: from, end: at };
      skip();
    }
    if (data[at] !== ";") throw fail();
    at++;
    units.push({ key, text, value, start, keyEnd, end: at, note: above });
  }
}

// The strings of a file by key: of two with one key, an app reads the last. `reasons` says why the
// project does not take some of them.
function readStrings(data: string): { units: Map<string, Unit>; reasons: Map<string, string> } {
  const units = new Map(readUnits(data).map((unit) => [unit.key, unit]));
  const reasons = new Map<string, string>();
  for (const { key, text } of units.values()) {
    const reason = text === null ? "is not plain text" : refusal(key, text);
    if (reason) reasons.set(key, reason);
  }
  return { units, reasons };
}

export function readIosStrings(data: string): FileStrings {
  const { units, reasons } = readStrings(data);
  return {
    entries: [...units.values()].filter((unit) => !reasons.has(unit.key)).map((unit) => ({ key: unit.key, text: unit.text! })),
    unread: [...reasons].map(([key, reason]) => ({ key, reason })),
    has: (key) => units.has(key),
  };
}

const ANOTHER = /^(?:["'\w$:.-]|\/[^\/*])/;

export function writeIosStrings(data: string | null, strings: Strings, language: string, base: string, isGone: IsGone): WrittenFile {
  const file = data ?? "";
  const { units, reasons } = readStrings(file);
  const edits: Edit[] = [];
  const leftOut: LeftOut[] = [];
  const nl = newlineOf(file);
  let total = 0;
  let fresh = "";

  for (const unit of units.values()) {
    if (language === base || strings.get(unit.key)?.[language] || !unit.text || reasons.has(unit.key) || !isGone(unit.key)) continue;
    edits.push(removeLines(file, unit.start, unit.end, unit.note, ANOTHER));
  }
  for (const [key, texts] of strings) {
    const text = texts[language];
    if (!text) continue;
    const unit = units.get(key);
    try {
      if (unit?.text === null) throw new Unfit("is not plain text in the file");
      if (hasCases(text) && !(unit && hasCases(unit.text!))) throw new Unfit("is a plural or a select, which a .strings file has no place for");
      if (!unit) fresh += `${encode(key)} = ${encode(text)};${nl}`;
      else if (unit.text !== text) {
        edits.push(unit.value ? { ...unit.value, text: encode(text) } : { start: unit.keyEnd, end: unit.keyEnd, text: ` = ${encode(text)}` });
      }
      total++;
    } catch (e) {
      leftOut.push({ key, language, reason: reasonOf(e) });
    }
  }
  if (fresh) edits.push({ start: file.length, end: file.length, text: (file && !/[\r\n]$/.test(file) ? nl : "") + fresh });
  return { data: applyEdits(file, edits), leftOut, total };
}
