import { MOBILE_FORMATS, isMobileFormat } from "./mobile/index.ts";
import type { FileStrings, MobileFormat } from "./mobile/index.ts";
import { NAMED, NODE, attributeNames, attributesDiffer, decodeEntities, pairTags, readXml } from "./mobile/xml.ts";
import type { Element } from "./mobile/xml.ts";
import { err } from "./util.ts";

export type Entry = { key: string; text: string; source?: string; ns?: string };

// What a PO or XLIFF file holds for one language. Entries that are no finished translation stay out of
// the project and are named, as the strings of a phone app's file are that cannot be read.
function fileStrings(entries: FileStrings["entries"], leftOut: Map<string, string>): FileStrings {
  const keys = new Set(entries.map((e) => e.key));
  return { entries, unread: [...leftOut].map(([key, reason]) => ({ key, reason })), has: (key) => keys.has(key) || leftOut.has(key) };
}

// ---------- nested JSON ----------

export function flattenJson(obj: unknown, prefix?: string): Entry[] {
  const out: Entry[] = [];
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    throw err(400, "validation", "JSON data must be an object of nested strings");
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const path = prefix === undefined ? k : `${prefix}.${k}`;
    if (typeof v === "string") {
      out.push({ key: path, text: v });
    } else if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      out.push(...flattenJson(v, path));
    } else {
      throw err(400, "validation", `Value at '${path}' must be a string or object`);
    }
  }
  return out;
}

// A key can be a text or a group, not both. Where a key is the beginning of others (nav, nav.map), it
// keeps its place and they stand beside it with their dots: {"nav": "...", "nav.map": "..."}. No order
// of the keys changes that, and flattenJson gives the same keys back.
// Objects without a prototype: a key such as "__proto__.x" becomes a nested key like any other,
// instead of reaching Object.prototype, which every request in the isolate shares.
export function unflattenJson(entries: Entry[]): Record<string, unknown> {
  const root: Record<string, unknown> = Object.create(null);
  const keys = new Set(entries.map((e) => e.key));
  for (const { key, text } of entries) {
    let node = root;
    let from = 0;
    for (let dot = key.indexOf("."); dot >= 0 && !keys.has(key.slice(0, dot)); dot = key.indexOf(".", from)) {
      node = (node[key.slice(from, dot)] ??= Object.create(null)) as Record<string, unknown>;
      from = dot + 1;
    }
    node[key.slice(from)] = text;
  }
  return root;
}

// ---------- flat JSON ----------

export function parseFlatJson(data: unknown): Entry[] {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw err(400, "validation", "flat-json data must be an object of key -> string");
  }
  const out: Entry[] = [];
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (typeof v !== "string") {
      throw err(400, "validation", `Value at '${k}' must be a string`);
    }
    out.push({ key: k, text: v });
  }
  return out;
}

// ---------- CSV (key,text with RFC-4180 quoting) ----------

export function serializeCsv(entries: Entry[]): string {
  const esc = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = entries.map((e) => `${esc(e.key)},${esc(e.text)}`);
  return `key,text\n${lines.join("\n")}\n`;
}

export function parseCsv(data: string): Entry[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  while (i < data.length) {
    const c = data[i];
    if (inQuotes) {
      if (c === '"') {
        if (data[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      pushField();
    } else if (c === "\n") {
      pushRow();
    } else if (c === "\r") {
      // skip, \n handles row end
    } else {
      field += c;
    }
    i++;
  }
  if (field !== "" || row.length > 0) pushRow();

  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  if (header[0] !== "key" || header[1] !== "text") {
    throw err(400, "validation", "CSV must start with header row: key,text");
  }
  const out: Entry[] = [];
  for (const r of rows.slice(1)) {
    if (r.length < 2 || r[0] === "") continue;
    out.push({ key: r[0], text: r[1] ?? "" });
  }
  return out;
}

// ---------- PO (minimal msgid/msgstr catalog) ----------

function poUnescape(s: string): string {
  return s.replace(/\\(.)/g, (m, c) => {
    if (c === "n") return "\n";
    if (c === "t") return "\t";
    if (c === "r") return "\r";
    if (c === '"') return '"';
    if (c === "\\") return "\\";
    return c;
  });
}

function poEscape(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "\\r");
}

// Stands in a key between the context of an entry and its msgid. gettext itself joins them with U+0004,
// which cannot stand in XML and shows as nothing; this is the sign for it.
const CONTEXT_END = "\u2404";

export function serializePo(entries: Entry[], language: string): string {
  const head = `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Language: ${poEscape(language)}\\n"\n`;
  const id = (key: string) => {
    const end = key.indexOf(CONTEXT_END);
    return `${end < 0 ? "" : `msgctxt "${poEscape(key.slice(0, end))}"\n`}msgid "${poEscape(key.slice(end + 1))}"`;
  };
  const body = entries
    .map((e) => `${id(e.key)}\nmsgstr "${poEscape(e.text)}"`)
    .join("\n\n");
  return `${head}\n${body}\n`;
}

// An entry flagged fuzzy is a guess that nobody has checked, so it is left out, as msgfmt does. A key
// holds one text, so plural entries (msgid_plural with msgstr[0], msgstr[1] ...) have no place to go.
// They are refused rather than imported empty: an empty text clears the translation. ICU plural
// messages hold every form in one text.
export function parsePo(data: string): FileStrings {
  const entries: Entry[] = [];
  const leftOut = new Map<string, string>();
  const plurals: string[] = [];
  let entry: { msgctxt?: string; msgid?: string; msgstr?: string; plural?: boolean; fuzzy?: boolean } = {};
  // the text that a line with nothing but a string goes on with; those of the plural forms go nowhere
  let current: "msgctxt" | "msgid" | "msgstr" | null = null;
  let fuzzy = false;

  const finish = () => {
    const { msgctxt, msgid, msgstr } = entry;
    if (msgid === undefined) return;
    // an empty context is one too, and the header has none
    const key = msgctxt === undefined ? msgid : msgctxt + CONTEXT_END + msgid;
    if (key === "") return;
    if (entry.fuzzy) leftOut.set(key, "is marked fuzzy");
    else if (entry.plural) plurals.push(key);
    else entries.push({ key, text: msgstr ?? "" });
  };

  const strLit = (line: string): string => {
    const m = line.match(/^"((?:[^"\\]|\\.)*)"$/);
    return m ? poUnescape(m[1]) : "";
  };

  for (const rawLine of data.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("#")) {
      // a flag is for the entry below it, blank line or not; #~ is an entry no longer in use, and
      // the flag above goes with it
      if (line.startsWith("#~")) fuzzy = false;
      else if (line.startsWith("#,") && line.slice(2).split(",").some((flag) => flag.trim() === "fuzzy")) fuzzy = true;
      continue;
    }
    const m = /^(msgctxt|msgid_plural|msgid|msgstr(?:\[\d+\])?)?\s*(".*)$/s.exec(line);
    if (!m) continue;
    const [, word, literal] = m;
    if (!word) {
      if (current) entry[current] = (entry[current] ?? "") + strLit(literal);
      continue;
    }
    // an entry starts with its context, or with its msgid when it has none
    if (word === "msgctxt" || (word === "msgid" && (entry.msgid !== undefined || entry.msgctxt === undefined))) {
      finish();
      entry = { fuzzy };
      fuzzy = false;
    }
    current = word === "msgctxt" || word === "msgid" || word === "msgstr" ? word : null;
    if (current) entry[current] = strLit(literal);
    else entry.plural = true;
  }
  finish();
  if (plurals.length) {
    const sample = plurals.slice(0, 5).map((id) => JSON.stringify(id)).join(", ");
    throw err(
      400,
      "validation",
      `Gettext plural entries are not supported (${plurals.length}: ${sample}${plurals.length > 5 ? ", ..." : ""}). ` +
        "Write each as one ICU plural message, such as {count, plural, one {# file} other {# files}}, and import it as JSON.",
      { plural_entries: plurals.length },
    );
  }
  return fileStrings(entries, leftOut);
}

// ---------- XLIFF 1.2 (minimal trans-unit catalog) ----------

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// The inline elements of XLIFF 1.2 stand in a text as they are written: Hi <x id="1"/>. <mrk> is not among
// them: translation tools put it around a sentence or a term, and it is no part of the app's text. This
// finds what looks like one and can stand in a file as it is: no prefix and no namespace, which the new
// file would not declare, and no & or < in a value.
const INLINE = new Set(["g", "x", "bx", "ex", "bpt", "ept", "ph", "it", "sub"]);
const VALUE = ['"', "'"].map((quote) => `${quote}(?:[^${quote}<&]|&(?:amp|lt|gt|quot|apos|#\\d+|#x[\\da-fA-F]+);)*${quote}`).join("|");
const INLINE_TAG = new RegExp(`<(/?)(${[...INLINE].join("|")})((?:\\s+(?!xmlns\\b)(?:xml:)?[A-Za-z_][\\w.-]*\\s*=\\s*(?:${VALUE}))*)\\s*(/?)>`, "g");
// what tells an inline element from a tag of HTML
const hasId = (attrs: string) => attributeNames(attrs).includes("id");
// those that hold code of the app, where <sub>, which has no id in XLIFF, marks a text to translate
const CODE = new Set(["bpt", "ept", "ph", "it"]);

// The tags of a text that are inline elements, each closed in its turn. Others are plain characters.
function inlineTags(text: string): RegExpExecArray[] {
  const found = ([...text.matchAll(INLINE_TAG)] as RegExpExecArray[]).filter((tag) => attributesDiffer(tag[3]));
  const pairs = pairTags(found);
  const elements = new Set<RegExpExecArray>();
  // the elements around a tag, the innermost last
  const around: { name: string; end: number }[] = [];
  for (const tag of found) {
    const end = pairs.get(tag);
    if (!end) continue;
    while (around.length && around[around.length - 1].end < tag.index) around.pop();
    const [, , name, attrs] = tag;
    const inCode = name === "sub" && CODE.has(around[around.length - 1]?.name);
    if (!inCode && !hasId(attrs)) continue;
    elements.add(tag).add(end);
    if (end !== tag) around.push({ name, end: end.index });
  }
  return found.filter((tag) => elements.has(tag));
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
    // literal key — disambiguate deterministically instead of merging units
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

// A unit without a <target> is not translated: it is left out and named, and the project keeps what it
// has. An empty or self-closing <target/> clears the text. In a file of the base language, as tools
// extract it from the code, a unit has a <source> alone, and that is the text.
export function parseXliff(data: string, isBase = false): FileStrings {
  const { root: file } = readXml(data);
  const root = file.nodes.find((node) => /^(?:[^:]+:)?xliff$/.test(node.name));
  const version = root && laterVersion(root);
  if (version) throw err(400, "validation", `data is XLIFF ${version}, and only 1.2 is read. Save it as XLIFF 1.2 and import that`);

  const units: Element[] = [];
  const rest = [file];
  while (rest.length) {
    const node = rest.pop()!;
    if (node.name === "trans-unit") units.push(node);
    else for (let i = node.nodes.length - 1; i >= 0; i--) rest.push(node.nodes[i]);
  }
  if (!units.length && root?.name !== "xliff") throw err(400, "validation", "data is not valid XLIFF");

  const entries: Entry[] = [];
  const leftOut = new Map<string, string>();
  for (const unit of units) {
    const key = decodeEntities(unit.attrs.get("id") ?? "", NAMED, true);
    if (!key) continue;
    // only its own: an <alt-trans> in it has a <target> too, which is a suggestion
    const own = (name: string) => unit.nodes.find((node) => node.name === name);
    const node = own("target") ?? (isBase ? own("source") : undefined);
    if (node) entries.push({ key, text: readInline(data.slice(node.open, node.close)) });
    else leftOut.set(key, "has no <target>");
  }
  return fileStrings(entries, leftOut);
}

// ---------- dispatch ----------

// The formats read and written here; worker/mobile has those of phone apps, which are written into
// the file an app has.
const FORMATS = ["json", "flat-json", "csv", "po", "xliff"] as const;
export type Format = (typeof FORMATS)[number];

export function checkFormat(format: string): Format | MobileFormat {
  if (isMobileFormat(format) || (FORMATS as readonly string[]).includes(format)) return format as Format | MobileFormat;
  throw err(400, "validation", `format must be one of: ${[...FORMATS, ...MOBILE_FORMATS].join(", ")}`);
}

export const FILE_EXTENSIONS: Record<Format | MobileFormat, string> = {
  json: "json",
  "flat-json": "json",
  csv: "csv",
  po: "po",
  xliff: "xlf",
  "android-xml": "xml",
  "ios-strings": "strings",
  xcstrings: "xcstrings",
  arb: "arb",
};

// What an import takes from a file, `isBase` when it goes into the base language. JSON and CSV files leave
// nothing out, so theirs has only the entries.
export type FileEntries = Pick<FileStrings, "entries"> & Partial<FileStrings>;

export function parseEntries(format: Format, data: unknown, isBase = false): FileEntries {
  if (format === "json" || format === "flat-json") {
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        throw err(400, "validation", "data is not valid JSON");
      }
    }
    return { entries: format === "json" ? flattenJson(data) : parseFlatJson(data) };
  }
  if (typeof data !== "string") {
    throw err(400, "validation", `data for format '${format}' must be a string`);
  }
  if (format === "csv") return { entries: parseCsv(data) };
  if (format === "po") return parsePo(data);
  return parseXliff(data, isBase);
}

export function serializeEntries(
  format: Format,
  entries: Entry[],
  language: string,
  sourceLanguage?: string,
): { body: string; contentType: string } {
  if (format === "json") {
    return { body: JSON.stringify(unflattenJson(entries), null, 2) + "\n", contentType: "application/json; charset=utf-8" };
  }
  if (format === "flat-json") {
    const obj: Record<string, string> = {};
    for (const e of entries) obj[e.key] = e.text;
    return { body: JSON.stringify(obj, null, 2) + "\n", contentType: "application/json; charset=utf-8" };
  }
  if (format === "csv") {
    return { body: serializeCsv(entries), contentType: "text/csv; charset=utf-8" };
  }
  if (format === "po") {
    return { body: serializePo(entries, language), contentType: "text/plain; charset=utf-8" };
  }
  return { body: serializeXliff(entries, language, sourceLanguage), contentType: "application/xliff+xml; charset=utf-8" };
}
