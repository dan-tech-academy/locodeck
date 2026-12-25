// TMX, the file that translation tools hand their memories on with: read in every version up to 1.4b, as
// Trados, memoQ, OmegaT, Phrase, Lokalise and Tolgee write it, and written as 1.4.
import { validateIcu } from "../icu.ts";
import { Unfit } from "../mobile/shared.ts";
import { NAMED, NODE, decodeEntities, readXml } from "../mobile/xml.ts";
import { ApiError, VERSION, err } from "../util.ts";
import { plainTag, scriptTag } from "./languages.ts";

export type TmxUnit = {
  source: string;
  // the language of the source
  language: string;
  translations: { language: string; text: string }[];
  note?: string;
  // when it was last changed, as an ISO date
  changed?: string;
};

export type TmxFile = {
  units: TmxUnit[];
  // the translations that stayed out, by reason. With those in the units they are all that the file has
  unread: { reason: string; count: number }[];
  // how many translations were read without their formatting, because the file does not hold its code
  unformatted: number;
};

const MAX_LENGTH = 10_000_000;
// as long as a text of a project can be
const MAX_TEXT = 100_000;
export const MAX_TMX_TRANSLATIONS = 10_000;
const MAX_NOTE = 2000;
// a <sub> can hold elements that hold a <sub> again, but nobody writes more than a few
const MAX_DEPTH = 50;

const refuse = (message: string, details?: unknown): ApiError => err(400, "validation", message, details);

function invalid(file: string, at: number, what = "valid XML"): ApiError {
  let line = 1;
  for (let end = file.indexOf("\n"); end >= 0 && end < at; end = file.indexOf("\n", end + 1)) line++;
  return refuse(`data is not ${what} (line ${line})`, { line });
}

// ---------- from bytes to text ----------

// The encoding by the mark at the start, or by how the first < is written, or as the file itself says
function encodingOf(bytes: Uint8Array): string {
  const [a, b, c] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return "utf-8";
  if ((a === 0xff && b === 0xfe) || (a === 0x3c && b === 0)) return "utf-16le";
  if ((a === 0xfe && b === 0xff) || (a === 0 && b === 0x3c)) return "utf-16be";
  const start = String.fromCharCode(...bytes.subarray(0, 200));
  const named = /^\s*<\?xml[^>]*\sencoding\s*=\s*["']([^"']+)["']/.exec(start)?.[1].toLowerCase() ?? "utf-8";
  // it was UTF-16 before somebody saved it anew, or its first < would have been two bytes long
  return named.startsWith("utf-16") ? "utf-8" : named;
}

function textOf(data: string | Uint8Array): string {
  let file: string;
  if (typeof data === "string") {
    file = data.startsWith("\ufeff") ? data.slice(1) : data;
  } else {
    if (data.length > 2 * MAX_LENGTH) throw refuse(`data is too large (max ${MAX_LENGTH} characters)`);
    const encoding = encodingOf(data);
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: false });
    } catch {
      throw refuse(`data is written in ${encoding.slice(0, 40)}, which is not read here. Save the file as UTF-8`);
    }
    try {
      file = decoder.decode(data);
    } catch {
      throw refuse(`data is not valid ${encoding}. Save the file as UTF-8`);
    }
  }
  if (file.length > MAX_LENGTH) throw refuse(`data is too large (max ${MAX_LENGTH} characters)`);
  if (file.includes("\0")) throw refuse("data was read in the wrong encoding: it is probably UTF-16. Save the file as UTF-8");
  return file;
}

// ---------- elements ----------

// Gets every tag and text of a file in its order. A tag that is empty (<x/>) opens and closes.
type Handler = {
  open(name: string, attributes: () => Map<string, string>): void;
  close(name: string): void;
  // as the file has it. In a CDATA section & is only a character
  text(raw: string, hasEntities: boolean): void;
};

// Reads a file without keeping its elements: those of 10 MB would not fit into the memory of a Worker.
function walk(file: string, on: Handler): void {
  const notTmx = () => refuse("data is not a TMX file: its first element is not <tmx>");
  const open: { name: string; at: number }[] = [];
  let root = "";
  for (let at = 0; at < file.length; ) {
    NODE.lastIndex = at;
    let node: RegExpExecArray | null;
    try {
      node = NODE.exec(file);
    } catch (e) {
      // a tag of some hundred thousand characters is too long for the pattern, and none of TMX
      if (!(e instanceof RangeError)) throw e;
      node = null;
    }
    if (!node) throw invalid(file, at);
    const [token, closing, name, attributes, alone] = node;
    const start = at;
    at += token.length;
    if (name === undefined) {
      if (token.startsWith("<![CDATA[")) on.text(token.slice(9, -3), false);
      else if (token.startsWith("<!DOCTYPE")) checkEntities(token);
      else if (!token.startsWith("<")) on.text(token, true);
    } else if (closing) {
      if (open.pop()?.name !== name) throw invalid(file, start);
      on.close(name);
    } else {
      root ||= name;
      if (root !== "tmx") throw notTmx();
      if (open.length === MAX_DEPTH) throw refuse(`data has more than ${MAX_DEPTH} elements inside one another, which no TMX file has`);
      on.open(name, () => {
        try {
          return readXml(`<a${attributes}/>`).root.nodes[0].attrs;
        } catch (e) {
          throw e instanceof ApiError ? invalid(file, start) : e;
        }
      });
      if (alone) on.close(name);
      else open.push({ name, at: start });
    }
  }
  if (!root) throw notTmx();
  if (open.length) throw invalid(file, open[open.length - 1].at, `complete: <${open[open.length - 1].name.slice(0, 40)}> is not closed`);
}

// The document type can define names for texts, also ones that stand for gigabytes. No tool does so in a TMX
// file: only the five of XML itself are read, which the DTD of TMX defines once more.
function checkEntities(doctype: string): void {
  for (const [, name] of doctype.matchAll(/<!ENTITY\s+([^\s%<>]+)/g)) {
    if (!NAMED.names.has(name)) throw refuse(`data defines the XML entity &${name.slice(0, 40)}; which is not read. Save the file without it`);
  }
}

// ---------- texts with inline elements ----------

const LOST_CODE = "has a placeholder whose code the file does not hold";
const LOST_HALF = "has formatting of which the file holds one half only";
const UNKNOWN_ENTITY = "uses an XML entity that the file does not define";
const TOO_LONG = `is longer than ${MAX_TEXT} characters`;

// Elements that hold code of the document. Without the code of a <ph>, which is a placeholder, something is
// missing in the text. The others are formatting, which only changes how the text around it looks.
const CODE = new Set(["bpt", "ept", "it", "ph", "ut"]);

// Tools that number the code of a text and write the number, where the code itself belongs
const NUMBERED: { tool: RegExp; code: RegExp }[] = [
  { tool: /omegat/i, code: /^<\/?[^\s\/\d<>]+\d+\/?>$/ }, // <f0>, </f0>, <x1/>
  { tool: /memsource|phrase/i, code: /^(?:\{\d+>|<\d+\}|\{\d+\})$/ }, // {1>, <1}, {2}
  { tool: /memoq/i, code: /^\{\d*\}$/ }, // {}
];

// What an app had in the place of an element, or null when the file does not tell. `isRtf` is a file that comes
// from a word processor, whose styles were never in an app.
function codeOf(name: string, written: string, tool: string, isRtf: boolean): string | null {
  if (isRtf && (/^\{?\\[a-z*]/i.test(written) || (name !== "ph" && /^[{}]+$/.test(written)))) return null;
  if (written === "" || NUMBERED.some((it) => it.tool.test(tool) && it.code.test(written))) return null;
  // memoQ writes a tag of its own around some characters: <mq:ch val="..." />
  if (written.startsWith("<mq:")) {
    const value = /\sval="([^"]*)"/.exec(written)?.[1];
    return value ? decodeEntities(value, NAMED, true) : null;
  }
  return written;
}

type Text = { text: string; problem: string | null; unformatted: boolean };
const NO_TEXT: Text = { text: "", problem: null, unformatted: false };

/**
 * Puts together the text of a <seg>. The code in an element is part of the text, as it was in the app:
 * <ph>{name}</ph> is {name}, and <bpt i="1">&lt;b></bpt> is <b>. Formatting whose code is not in the file is
 * passed over. A text that lacks a placeholder is of no use, which `problem` says.
 */
function segment(tool: string, isRtf: boolean): Handler & { read(): Text } {
  const parts: string[] = [];
  let length = 0;
  let problem: string | null = null;
  let unformatted = false;
  // the starts of formatting that are in the text, less the ends
  let pairs = 0;
  // the elements open here: where in `parts` they start, and whether they are a line break
  const open: { from: number; isBreak: boolean }[] = [];
  const add = (text: string) => {
    parts.push(text);
    length += text.length;
    if (length > MAX_TEXT) problem ??= TOO_LONG;
  };

  return {
    open(name, attributes) {
      open.push({ from: parts.length, isBreak: name === "ph" && !problem && attributes().get("type") === "lb" });
    },
    close(name) {
      const { from, isBreak } = open.pop()!;
      if (problem || name === "hi" || name === "sub") return;
      // One that is not of TMX: what it holds is text. Without any it stands for something.
      if (!CODE.has(name)) {
        if (parts.length === from) problem = LOST_CODE;
        return;
      }
      const written = parts.splice(from).join("");
      length -= written.length;
      const code = isBreak && !written ? "\n" : codeOf(name, written, tool, isRtf);
      if (code !== null) {
        add(code);
        if (name === "bpt") pairs++;
        if (name === "ept") pairs--;
      } else if (name === "ph" || (name === "ut" && !isRtf)) {
        problem = LOST_CODE;
      } else {
        unformatted = true;
      }
    },
    text(raw, hasEntities) {
      // a character is written with ten at most: &#x10FFFF;
      if (raw.length > 10 * MAX_TEXT) problem ??= TOO_LONG;
      if (problem) return;
      // in XML a line ends with \n, however the file ends it
      const lines = raw.replace(/\r\n?/g, "\n");
      try {
        add(hasEntities ? decodeEntities(lines, NAMED) : lines);
      } catch (e) {
        if (!(e instanceof Unfit)) throw e;
        problem = UNKNOWN_ENTITY;
      }
    },
    read: () => ({ text: parts.join(""), problem: problem ?? (unformatted && pairs ? LOST_HALF : null), unformatted }),
  };
}

// ---------- reading ----------

// A tag as projects write theirs, en-US for EN_us, or null for what names no language of an app
function languageOf(written: string | undefined): string | null {
  const [language, ...rest] = (written ?? "").trim().split(/[-_]/);
  if (!/^[a-zA-Z]{2,3}$/.test(language) || rest.length > 4 || rest.some((part) => !/^[a-zA-Z0-9]{2,8}$/.test(part))) return null;
  const cased = rest.map((part) => {
    if (part.length === 2) return part.toUpperCase();
    return part.length === 4 ? part[0].toUpperCase() + part.slice(1).toLowerCase() : part.toLowerCase();
  });
  return [language.toLowerCase(), ...cased].join("-");
}

// The latest of the dates that these attributes have, written 20261224T125900Z, or "" when there is none
function latestDate(attributes: Map<string, string>, known = ""): string {
  let latest = known;
  for (const name of ["creationdate", "changedate"]) {
    const m = /^(\d{4})-?(\d\d)-?(\d\d)T(\d\d):?(\d\d):?(\d\d)/.exec(attributes.get(name) ?? "");
    const time = m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`) : NaN;
    if (!Number.isNaN(time) && new Date(time).toISOString() > latest) latest = new Date(time).toISOString();
  }
  return latest;
}

const isMessage = (text: string): boolean => {
  try {
    validateIcu(text);
    return true;
  } catch (e) {
    if (e instanceof ApiError) return false;
    throw e;
  }
};

type Variant = Text & { language: string | null };
type RawUnit = { srclang: string | undefined; datatype: string | undefined; variants: Variant[]; notes: Set<string>; changed: string };

/**
 * The units of a TMX file, given as text or as the bytes of the file. `sourceLanguage` is the language to
 * translate from, where the caller knows it: a unit that has it is read that way round, whatever the file calls
 * its source, and one that lacks it stays out. Without it the file decides, and where that takes any language
 * as the source (srclang="*all*") it is the first one of each unit.
 *
 * Throws 400 for what is no TMX file, and for one that is too large or has more than 10,000 translations.
 */
export function readTmx(data: string | Uint8Array, sourceLanguage?: string): TmxFile {
  const file = textOf(data);
  const units: TmxUnit[] = [];
  const unread = new Map<string, number>();
  let unformatted = 0;
  const leaveOut = (reason: string, translations = 1) => unread.set(reason, (unread.get(reason) ?? 0) + translations);
  // Those that stay out count too: a file has at most 10 MB, but millions of units fit into that.
  let translationsSeen = 0;
  const count = () => {
    if (++translationsSeen > MAX_TMX_TRANSLATIONS) {
      throw refuse(`data has more than ${MAX_TMX_TRANSLATIONS} translations. Split the file and import the parts one by one`);
    }
  };

  // a file names a few languages over and over
  const known = new Map<string, { plain: string; script: string }>();
  const kindOf = (tag: string) => {
    let kind = known.get(tag);
    if (!kind) known.set(tag, (kind = { plain: plainTag(tag), script: scriptTag(tag) }));
    return kind;
  };
  const asked = sourceLanguage === undefined ? null : (languageOf(sourceLanguage) ?? sourceLanguage);

  // The variant in the language `wanted`. Files say EN at the start and en-GB in their units, so where none
  // has that very language, one that is written the same way does.
  const sourceOf = (variants: Variant[], wanted: string | null): Variant | undefined => {
    if (wanted === null) return variants[0];
    const find = (by: "plain" | "script") => variants.find(({ language }) => language !== null && kindOf(language)[by] === kindOf(wanted)[by]);
    return find("plain") ?? find("script");
  };

  const finish = ({ srclang, variants, notes, changed }: RawUnit) => {
    const named = srclang === undefined || srclang.trim() === "*all*" ? null : (languageOf(srclang) ?? srclang);
    const source = sourceOf(variants, asked ?? named);
    const others = variants.filter((variant) => variant !== source);
    if (variants.length < 2) count();
    // every translation of a unit that has no source to go with is left out
    const whole = (reason: string) => leaveOut(reason, Math.max(1, variants.length - 1));
    if (!source) return whole(asked === null ? "has no text in its source language" : `has no text in ${asked}`);
    const language = asked ?? source.language;
    if (language === null) return whole("names no language that an app can have");
    if (source.problem) return whole(source.problem);
    if (!source.text.trim()) return whole("has no source text");
    if (!others.length) return whole("has no translation");

    const translations: TmxUnit["translations"] = [];
    const taken = new Set([kindOf(language).plain]);
    for (const { language: into, text, problem, unformatted: isPlain } of others) {
      if (into === null) leaveOut("names no language that an app can have");
      else if (taken.has(kindOf(into).plain)) leaveOut("is one more text in the same language");
      else if (problem) leaveOut(problem);
      else if (!text.trim()) leaveOut("is empty");
      else if (!isMessage(text)) leaveOut("has braces or plurals that no app can read");
      else {
        taken.add(kindOf(into).plain);
        translations.push({ language: into, text });
        if (isPlain || source.unformatted) unformatted++;
      }
    }
    if (!translations.length) return;
    units.push({ source: source.text, language, translations, ...(notes.size ? { note: [...notes].join("\n").slice(0, MAX_NOTE) } : {}), ...(changed ? { changed } : {}) });
  };

  let header = new Map<string, string>();
  let unit: RawUnit | null = null;
  let variant: { language: string | null; datatype: string | undefined; text: Text | null } | null = null;
  let seg: ReturnType<typeof segment> | null = null;
  let note: string | null = null;
  // how many elements are open inside of <seg>
  let inside = 0;

  walk(file, {
    open(name, attributes) {
      if (seg) {
        inside++;
        seg.open(name, attributes);
      } else if ((name === "tu" && unit) || (name === "tuv" && variant)) {
        throw refuse(`data has a <${name}> inside another one, which no TMX file has`);
      } else if (name === "tmx") {
        const version = attributes().get("version") ?? "";
        if (/^\s*[2-9]/.test(version)) throw refuse(`data is TMX ${version.trim().slice(0, 10)}, and only versions up to 1.4 are read`);
      } else if (name === "header") {
        header = attributes();
      } else if (name === "tu") {
        const own = attributes();
        unit = { srclang: own.get("srclang") ?? header.get("srclang"), datatype: own.get("datatype") ?? header.get("datatype"), variants: [], notes: new Set(), changed: latestDate(own) };
      } else if (name === "tuv" && unit) {
        if (unit.variants.length) count();
        const own = attributes();
        unit.changed = latestDate(own, unit.changed);
        variant = {
          language: languageOf(own.get("xml:lang") ?? own.get("lang")),
          datatype: own.get("datatype") ?? unit.datatype,
          text: null,
        };
      } else if (name === "tuv") {
        count();
        leaveOut("stands outside of a unit");
      } else if (name === "seg" && variant) {
        seg = segment(header.get("creationtool") ?? "", variant.datatype?.trim().toLowerCase() === "rtf");
      } else if (name === "note" && unit) {
        note = "";
      }
    },
    close(name) {
      if (seg && inside) {
        inside--;
        seg.close(name);
      } else if (name === "seg" && seg && variant) {
        variant.text = variant.text ? { ...NO_TEXT, problem: "has more than one <seg>" } : seg.read();
        seg = null;
      } else if (name === "tuv" && unit && variant) {
        unit.variants.push({ language: variant.language, ...(variant.text ?? NO_TEXT) });
        variant = null;
      } else if (name === "tu" && unit) {
        finish(unit);
        unit = null;
      } else if (name === "note" && unit && note !== null) {
        if (note.trim()) unit.notes.add(note.trim());
        note = null;
      }
    },
    text(raw, hasEntities) {
      if (seg) seg.text(raw, hasEntities);
      else if (note !== null) note += hasEntities ? decodeEntities(raw.slice(0, 10 * MAX_NOTE), NAMED, true) : raw;
    },
  });
  return { units, unread: [...unread].map(([reason, count]) => ({ reason, count })), unformatted };
}

// ---------- writing ----------

// The characters that XML cannot hold, not even by their number
const NO_XML = /[^\t\n\r\u{20}-\u{d7ff}\u{e000}-\u{fffd}\u{10000}-\u{10ffff}]/gu;

// A reader makes \n of a \r, unless it is written by its number
const escaped = (text: string) =>
  text.replace(NO_XML, "\ufffd").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\r/g, "&#13;");

// A long file is written piece by piece: its start, its units as they are read, and its end. Units of another
// source language than the file's can be among them. The texts are plain, also their placeholders and tags:
// every tool reads that, and an app gets back what it gave.

export type TmxOptions = { sourceLanguage: string; tool: string };

export const startTmx = ({ sourceLanguage, tool }: TmxOptions): string => `<?xml version="1.0" encoding="UTF-8"?>
<tmx version="1.4">
  <header creationtool="${escaped(tool)}" creationtoolversion="${VERSION}" segtype="block" o-tmf="${escaped(tool)}" adminlang="en" srclang="${escaped(sourceLanguage)}" datatype="plaintext"/>
  <body>
`;

export const END_OF_TMX = `  </body>
</tmx>
`;

export function tmxUnits(units: TmxUnit[], { sourceLanguage }: { sourceLanguage: string }): string {
  const variant = (language: string, text: string) => `      <tuv xml:lang="${escaped(language)}"><seg>${escaped(text)}</seg></tuv>\n`;
  const written = units.map(({ source, language, translations, note, changed }) => {
    const other = language === sourceLanguage ? "" : ` srclang="${escaped(language)}"`;
    const date = changed ? ` changedate="${changed.replace(/\.\d+|[-:]/g, "")}"` : "";
    const texts = [variant(language, source), ...translations.map((it) => variant(it.language, it.text))];
    return `    <tu${other}${date}>\n${note ? `      <note>${escaped(note)}</note>\n` : ""}${texts.join("")}    </tu>\n`;
  });
  return written.join("");
}

/** A whole TMX file with these units. */
export const writeTmx = (units: TmxUnit[], options: TmxOptions): string => startTmx(options) + tmxUnits(units, options) + END_OF_TMX;
