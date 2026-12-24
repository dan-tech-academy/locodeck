import { parseCsv, serializeCsv } from "./formats/csv.ts";
import { checkSize, flattenJson, parseFlatJson, unflattenJson } from "./formats/json.ts";
import type { Entry } from "./formats/json.ts";
import { parsePo, serializePo } from "./formats/po.ts";
import { parseXliff, serializeXliff } from "./formats/xliff.ts";
import { MOBILE_FORMATS, isMobileFormat } from "./mobile/index.ts";
import type { FileStrings, MobileFormat } from "./mobile/index.ts";
import { err } from "./util.ts";

export { flattenJson, parseFlatJson, unflattenJson } from "./formats/json.ts";
export type { Entry } from "./formats/json.ts";
export { parsePo, serializePo } from "./formats/po.ts";
export { parseCsv, serializeCsv } from "./formats/csv.ts";
export { parseXliff, serializeXliff } from "./formats/xliff.ts";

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
      checkSize(data);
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
    // without a prototype, as in unflattenJson: on a plain object, "__proto__" would set nothing
    const obj: Record<string, string> = Object.create(null);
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
