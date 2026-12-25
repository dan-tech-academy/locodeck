// Java .properties files, read by the rules of java.util.Properties.
import { applyEdits, asDescription, invalidFile, newlineOf, refusal, removeLines } from "../mobile/shared.ts";
import type { Edit, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { err } from "../util.ts";
import { mergeInto } from "./merge.ts";
import { noteIn } from "./types.ts";
import type { Task } from "./types.ts";

type Unit = { key: string; text: string; start: number; value: number; end: number; separator: string; note: { start: number; end: number } | null };

const MAX_UNITS = 100_000;
// a name and its text, also with every character escaped
const MAX_LINE = 1_000_000;

const ESCAPES: Record<string, string> = { t: "\t", n: "\n", r: "\r", f: "\f" };

// A name or a value with its escapes. A backslash at the end of a line joins the next one to it.
function decode(raw: string, data: string, at: number): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(/\\(?:\r\n?[ \t\f]*|\n[ \t\f]*|u([\da-fA-F]{4})|([^]?))/g, (all, hex?: string, ch?: string) => {
    if (hex) return String.fromCharCode(parseInt(hex, 16));
    if (ch === "u") throw invalidFile("a valid .properties file: \\u needs four hexadecimal digits", data, at + raw.indexOf(all));
    return ch === undefined ? "" : ESCAPES[ch] ?? ch;
  });
}

const isSpace = (ch: string) => ch === " " || ch === "\t" || ch === "\f";
const isBreak = (ch: string) => ch === "\n" || ch === "\r";

// What stands behind a backslash: the next line, or one character
const escaped = (data: string, at: number) => at + (data.startsWith("\r\n", at + 1) ? 3 : 2);
// The end of a line, with those that a backslash joins to it
function lineEnd(data: string, at: number): number {
  while (at < data.length && !isBreak(data[at])) at = data[at] === "\\" ? escaped(data, at) : at + 1;
  return Math.min(at, data.length);
}
// Behind white space, also where the line goes on in the next one
function skipSpace(data: string, at: number): number {
  for (; at < data.length; at = isSpace(data[at]) ? at + 1 : escaped(data, at)) if (!isSpace(data[at]) && !(data[at] === "\\" && isBreak(data[at + 1] ?? ""))) break;
  return at;
}
function nameEnd(data: string, at: number): number {
  for (let isJoined = false; at < data.length && !isBreak(data[at]) && (isJoined || !/[=: \t\f]/.test(data[at])); ) {
    // the white space at the beginning of a joined line is not in the name
    if (isJoined && !isSpace(data[at])) {
      isJoined = false;
      continue;
    }
    if (data[at] === "\\") {
      isJoined = isBreak(data[at + 1] ?? "");
      at = escaped(data, at);
    } else at++;
  }
  return Math.min(at, data.length);
}

function readUnits(data: string): Unit[] {
  const units: Unit[] = [];
  let note = null as Unit["note"];
  for (let at = data[0] === "\uFEFF" ? 1 : 0; at < data.length; ) {
    while (" \t\f".includes(data[at] ?? "-")) at++;
    if (data[at] === "\n" || data[at] === "\r" || at >= data.length) {
      // "\r\n" is one end of a line, and a blank line parts a comment from what follows
      at += data.startsWith("\r\n", at) ? 2 : 1;
      note = null;
      continue;
    }
    let end: number;
    if (data[at] === "#" || data[at] === "!") {
      end = at;
      while (end < data.length && data[end] !== "\n" && data[end] !== "\r") end++;
      note = { start: note?.start ?? at, end };
    } else {
      if (units.length === MAX_UNITS) throw err(400, "validation", `data has more than ${MAX_UNITS.toLocaleString("en")} strings. Split it into several files`);
      end = lineEnd(data, at);
      if (end - at > MAX_LINE) throw invalidFile("a .properties file of texts: a string is too long", data, at);
      const name = nameEnd(data, at);
      let value = skipSpace(data, name);
      if (data[value] === "=" || data[value] === ":") value = skipSpace(data, value + 1);
      value = Math.min(value, end);
      units.push({ key: decode(data.slice(at, name), data, at), text: decode(data.slice(value, end), data, value), start: at, value, end, separator: data.slice(name, value), note });
      note = null;
    }
    at = end + (data.startsWith("\r\n", end) ? 2 : 1);
  }
  return units;
}

const about = (data: string, note: Unit["note"]) =>
  asDescription(
    note
      ? data
          .slice(note.start, note.end)
          .split(/\r\n?|\n/)
          .map((line) => line.replace(/^[ \t\f]*[#!]+ ?/, "").trimEnd())
          .join("\n")
      : "",
  );

export function readProperties(data: string): FileStrings {
  // of two with one name, Java takes the last
  const units = new Map(readUnits(data).map((unit) => [unit.key, unit]));
  const file: FileStrings = { entries: [], unread: [], has: (key) => units.has(key) };
  for (const { key, text, note } of units.values()) {
    const reason = key ? refusal(key, text) : "has no name";
    const description = about(data, note);
    if (reason) file.unread.push({ key, reason });
    else file.entries.push({ key, text, ...(description ? { description } : {}) });
  }
  return file;
}

// ---------- writing ----------

const hex = (ch: string) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}`;

export function writeProperties(data: string | null, task: Task): WrittenFile {
  const file = data ?? "";
  const newline = newlineOf(file);
  const all = readUnits(file);
  const units = new Map(all.map((unit) => [unit.key, unit]));
  // Files for Java before 9 are in Latin-1, with every other character as an escape. One that has such
  // escapes and no such character stays that way.
  const isAscii = /\\u[\da-fA-F]{4}/.test(file) && !/[^\0-\x7f\ufeff]/.test(file);
  const separator = all.find((unit) => /[=:]/.test(unit.separator) && !/[\r\n]/.test(unit.separator))?.separator ?? "=";
  const encode = (s: string) => {
    const escaped = s.replace(/[\\\n\t\r\f]/g, (ch) => ({ "\n": "\\n", "\t": "\\t", "\r": "\\r", "\f": "\\f" })[ch] ?? "\\\\").replace(/[\0-\x1f\x7f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, hex);
    return isAscii ? escaped.replace(/[^\0-\x7f]/g, hex) : escaped;
  };
  const valueOf = (text: string) => encode(text).replace(/^ /, "\\ ");
  const nameOf = (key: string) => encode(key).replace(/[ =:]/g, "\\$&").replace(/^[#!]/, "\\$&");
  const edits: Edit[] = [];
  let fresh = "";

  const { leftOut, total } = mergeInto(task, new Map([...units].map(([key, { text }]) => [key, { text }])), {
    set(key, text) {
      const { value, end, separator: own } = units.get(key)!;
      // a text on several lines, joined with backslashes, keeps a line for each of its own
      const joined = /\\(\r\n|\r|\n)([ \t\f]*)/.exec(file.slice(value, end));
      const next = joined ? valueOf(text).replace(/((?:^|[^\\])(?:\\\\)*\\n)(?=[^ ])/g, `$1\\${joined[1]}${joined[2]}`) : valueOf(text);
      edits.push({ start: value, end, text: (own ? "" : separator) + next });
    },
    remove(key) {
      for (const unit of all) if (unit.key === key) edits.push(removeLines(file, unit.start, unit.end, unit.note, /^[^\s#!]/, /(?!)/));
    },
    add(key, text) {
      const note = noteIn(task, key);
      const comment = note && `${note.split(/\r\n?|\n/).map((line) => `# ${isAscii ? line.replace(/[^\0-\x7f]/g, "?") : line}`.trimEnd()).join(newline)}${newline}`;
      fresh += `${comment}${nameOf(key)}${separator}${valueOf(text)}${newline}`;
    },
  });
  if (fresh) edits.push({ start: file.length, end: file.length, text: (file && !/[\r\n]$/.test(file) ? newline : "") + fresh });
  return { data: applyEdits(file, edits), leftOut, total };
}
