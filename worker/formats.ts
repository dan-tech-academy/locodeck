import { MOBILE_FORMATS, isMobileFormat } from "./mobile/index.ts";
import type { MobileFormat } from "./mobile/index.ts";
import { err } from "./util.ts";

export type Entry = { key: string; text: string; source?: string; ns?: string };

// ---------- nested JSON ----------

export function flattenJson(obj: unknown, prefix = ""): Entry[] {
  const out: Entry[] = [];
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    throw err(400, "validation", "JSON data must be an object of nested strings");
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${k}` : k;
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

// Objects without a prototype: a key such as "__proto__.x" becomes a nested key like any other,
// instead of reaching Object.prototype, which every request in the isolate shares.
export function unflattenJson(entries: Entry[]): Record<string, unknown> {
  const root: Record<string, unknown> = Object.create(null);
  for (const { key, text } of entries) {
    const parts = key.split(".");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i];
      if (typeof node[p] !== "object" || node[p] === null) node[p] = Object.create(null);
      node = node[p] as Record<string, unknown>;
    }
    node[parts[parts.length - 1]] = text;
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

export function serializePo(entries: Entry[], language: string): string {
  const head = `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Language: ${poEscape(language)}\\n"\n`;
  const body = entries
    .map((e) => `msgid "${poEscape(e.key)}"\nmsgstr "${poEscape(e.text)}"`)
    .join("\n\n");
  return `${head}\n${body}\n`;
}

// A key holds one text, so plural entries (msgid_plural with msgstr[0], msgstr[1] ...) have no
// place to go. They are refused rather than imported empty: an empty text clears the translation.
// ICU plural messages hold every form in one text.
export function parsePo(data: string): Entry[] {
  const out: Entry[] = [];
  const plurals: string[] = [];
  let msgid: string | null = null;
  let msgstr: string | null = null;
  let plural = false;
  let current: "msgid" | "msgstr" | "other" | null = null;

  const flush = () => {
    if (msgid !== null && msgid !== "") {
      if (plural) plurals.push(msgid);
      else out.push({ key: msgid, text: msgstr ?? "" });
    }
    msgid = null;
    msgstr = null;
    plural = false;
    current = null;
  };

  const strLit = (line: string): string => {
    const m = line.match(/^"((?:[^"\\]|\\.)*)"$/);
    return m ? poUnescape(m[1]) : "";
  };

  for (const rawLine of data.split("\n")) {
    const line = rawLine.trim();
    if (line === "") {
      flush();
      continue;
    }
    if (line.startsWith("#")) continue;
    if (line.startsWith("msgid ")) {
      if (msgid !== null) flush();
      msgid = strLit(line.slice(6));
      current = "msgid";
    } else if (line.startsWith("msgstr ")) {
      msgstr = strLit(line.slice(7));
      current = "msgstr";
    } else if (line.startsWith("msgid_plural") || line.startsWith("msgstr[")) {
      plural = true;
      current = "other";
    } else if (line.startsWith("msgctxt")) {
      // a context line starts the next entry
      if (msgid !== null) flush();
      current = "other";
    } else if (line.startsWith('"') && current) {
      // continuation lines of msgid_plural, msgstr[n] and msgctxt belong to neither text
      if (current === "msgid") msgid = (msgid ?? "") + strLit(line);
      else if (current === "msgstr") msgstr = (msgstr ?? "") + strLit(line);
    }
  }
  flush();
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
  return out;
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

function xmlUnescape(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlText(inner: string): string {
  return xmlUnescape(inner.replace(/<[^>]+>/g, ""));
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
        `    <trans-unit id="${xmlEscape(unitId(e))}">\n      <source>${xmlEscape(e.source ?? e.key)}</source>\n      <target>${xmlEscape(e.text)}</target>\n    </trans-unit>`,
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

export function parseXliff(data: string): Entry[] {
  const out: Entry[] = [];
  // the opening-tag pattern consumes quoted sections whole, so a '>' inside
  // an attribute value does not truncate the tag
  const unitRe = /<trans-unit\b((?:"[^"]*"|'[^']*'|[^"'>])*)>([\s\S]*?)<\/trans-unit>/g;
  const attrRe = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = unitRe.exec(data)) !== null) {
    const attrs = m[1];
    const body = m[2];
    // pick the attribute named exactly 'id' — an id='…' substring inside
    // another attribute's value must not redirect the unit
    let key = "";
    attrRe.lastIndex = 0;
    let am: RegExpExecArray | null;
    while ((am = attrRe.exec(attrs)) !== null) {
      if (am[1] === "id") {
        key = xmlUnescape(am[2] ?? am[3] ?? "");
        break;
      }
    }
    const target = body.match(/<target\b[^>]*>([\s\S]*?)<\/target>/);
    const selfClosingTarget = /<target\b[^>]*\/\s*>/.test(body);
    const source = body.match(/<source\b[^>]*>([\s\S]*?)<\/source>/);
    // an empty or self-closing <target/> means untranslated — never fall back
    // to the source text in that case; only a fully absent target does that.
    const text = target ? xmlText(target[1]) : selfClosingTarget ? "" : source ? xmlText(source[1]) : "";
    if (key) out.push({ key, text });
  }
  if (out.length === 0 && !data.includes("<xliff")) {
    throw err(400, "validation", "data is not valid XLIFF");
  }
  return out;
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

export function parseEntries(format: Format, data: unknown): Entry[] {
  if (format === "json" || format === "flat-json") {
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        throw err(400, "validation", "data is not valid JSON");
      }
    }
    return format === "json" ? flattenJson(data) : parseFlatJson(data);
  }
  if (typeof data !== "string") {
    throw err(400, "validation", `data for format '${format}' must be a string`);
  }
  if (format === "csv") return parseCsv(data);
  if (format === "po") return parsePo(data);
  return parseXliff(data);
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
