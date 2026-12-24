// Every file format that translations come in and go out in. The routes, the MCP server and the CLI ask
// this list; how a format looks inside is the business of its own file.
import { parseEntries } from "../formats.ts";
import { hasOneLanguage, readMobileFile, writeMobileFile } from "../mobile/index.ts";
import { readCompose, writeCompose } from "../mobile/compose.ts";
import type { MobileFormat } from "../mobile/index.ts";
import type { FileStrings, LeftOut, Strings, WrittenFile } from "../mobile/shared.ts";
import { member, readJson } from "../mobile/json-text.ts";
import { ApiError, err } from "../util.ts";
import { readAppleXliff, writeAppleXliff } from "./apple-xliff.ts";
import { csvLanguages, readCsv, writeCsv } from "./csv.ts";
import { readI18next, writeJsonFile } from "./json.ts";
import { readPo, writePo } from "./po.ts";
import { readProperties, writeProperties } from "./properties.ts";
import { readResx, writeResx } from "./resx.ts";
import { readStringsdict, writeStringsdict } from "./stringsdict.ts";
import { plainTag, sameTag } from "./types.ts";
import type { ProjectString, Task } from "./types.ts";
import { readXliff, writeXliff } from "./xliff.ts";
import { readXlsx, writeXlsx, xlsxLanguages } from "./xlsx.ts";
import { readYaml, writeYaml } from "./yaml.ts";

export type { FileEntry, FileStrings, LeftOut } from "../mobile/shared.ts";
export type { ProjectString } from "./types.ts";

export const FORMAT_IDS = [
  "json",
  "flat-json",
  "i18next",
  "yaml",
  "flat-yaml",
  "rails-yaml",
  "properties",
  "resx",
  "csv",
  "xlsx",
  "po",
  "xliff",
  "apple-xliff",
  "android-xml",
  "compose-xml",
  "ios-strings",
  "ios-stringsdict",
  "xcstrings",
  "arb",
] as const;
export type FormatId = (typeof FORMAT_IDS)[number];

// The bytes of a binary format, the text of the others
export type FileData = string | Uint8Array;
export type Written = { data: FileData; leftOut: LeftOut[]; total: number };

export type FileFormat = {
  id: FormatId;
  // without a dot
  extension: string;
  contentType: string;
  // whether the file is bytes and no text. In JSON it travels as base64 (fromBase64, toBase64)
  binary: boolean;
  // whether a file has the texts of one language, or those of all
  holds: "one" | "all";
  // the languages that a file has, by their tags in it. Null for a format whose files do not say
  languagesOf: ((data: FileData) => Promise<string[]>) | null;
  // The strings of a file in one language. `base` is the project's base language: a file of it can have its
  // texts in another place. What the project cannot take is in `unread` with the reason.
  read: (data: FileData, language: string, base?: string) => Promise<FileStrings>;
  // `data` is the file that is there, in which only what differs changes, or null for a new one. `strings`
  // are all of the project, also those without a text in these languages, so that a text which is gone from
  // the project goes from the file. `source` is the file of the base language, where there is one: a string
  // that it lost goes from the others too. `total` counts the texts that the file has of those asked for.
  write: (data: FileData | null, strings: ProjectString[], languages: string[], base: string, source?: FileData | null) => Promise<Written>;
};

const MAX_BYTES = 10 * 1024 * 1024;
const tooLarge = () => err(413, "too_large", "data is larger than 10 MB. Split it into several files");

const encoder = new TextEncoder();
function textOf(data: FileData, id: FormatId): string {
  if (typeof data !== "string") throw err(400, "validation", `data for format '${id}' must be a text`);
  if (data.length > MAX_BYTES || (data.length > MAX_BYTES / 3 && encoder.encode(data).length > MAX_BYTES)) throw tooLarge();
  return data;
}
function bytesOf(data: FileData, id: FormatId): Uint8Array {
  if (typeof data === "string") throw err(400, "validation", `data for format '${id}' must be the bytes of the file`);
  if (data.length > MAX_BYTES) throw tooLarge();
  return data;
}

// ---------- formats with one language in a file ----------

type OneLanguage = {
  read: (data: string, language: string, base: string) => FileStrings;
  write: (data: string | null, task: Task) => WrittenFile;
};

const about = (strings: ProjectString[]) => new Map(strings.flatMap(({ key, description }): [string, string][] => (description ? [[key, description]] : [])));

// The strings by key. Where namespaces share one, the default one counts, and the others are named.
function byKey(all: ProjectString[], languages: string[]): { strings: ProjectString[]; leftOut: LeftOut[] } {
  const isDefault = ({ namespace }: ProjectString) => !namespace || namespace === "default";
  const kept = new Map<string, ProjectString>();
  for (const string of all) if (!kept.has(string.key) || isDefault(string)) kept.set(string.key, string);
  const leftOut: LeftOut[] = [];
  for (const string of all) {
    const winner = kept.get(string.key)!;
    if (winner === string) continue;
    for (const language of languages) {
      const text = string.texts[language];
      if (text && text !== winner.texts[language]) {
        leftOut.push({ key: string.key, language, reason: `is in the namespaces ${winner.namespace || "default"} and ${string.namespace || "default"}, and the file has one place for it. Export one namespace` });
      }
    }
  }
  return { strings: [...kept.values()], leftOut };
}

const mapOf = (strings: ProjectString[]): Strings => new Map(strings.map(({ key, texts }) => [key, texts]));

function oneLanguage(id: FormatId, extension: string, contentType: string, { read, write }: OneLanguage): FileFormat {
  return {
    id,
    extension,
    contentType: `${contentType}; charset=utf-8`,
    binary: false,
    holds: "one",
    languagesOf: null,
    read: async (data, language, base = language) => read(textOf(data, id), language, base),
    async write(data, all, languages, base, source = null) {
      if (languages.length !== 1) throw err(400, "validation", `a file of the format '${id}' holds one language. Name one`);
      const [language] = languages;
      const text = data === null ? null : textOf(data, id);
      // a blank file is none yet, and keeps its byte order mark
      const isBlank = text !== null && !text.replace("\uFEFF", "").trim();
      const mark = isBlank && text.startsWith("\uFEFF") ? "\uFEFF" : "";
      const origin = language === base || source === null || !textOf(source, id).replace("\uFEFF", "").trim() ? null : textOf(source, id);
      let inSource: FileStrings | null = null;
      if (origin !== null) {
        try {
          inSource = read(origin, base, base);
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          throw err(e.status, e.code, e.message.replace(/^data/, "source, the file of the base language,"), e.details);
        }
      }
      const { strings, leftOut } = byKey(all, languages);
      const texts = mapOf(strings);
      const isGone = (key: string) => texts.has(key) || (inSource !== null && !inSource.has(key));
      const written = write(isBlank ? null : text, { strings: texts, about: about(strings), language, base, isGone, source: origin });
      return { data: mark + written.data, leftOut: [...written.leftOut, ...leftOut], total: written.total };
    },
  };
}

// JSON is read as the import has always read it
const asJson = (format: "json" | "flat-json"): OneLanguage => ({
  read(data) {
    const { entries } = parseEntries(format, data.replace(/^\uFEFF/, ""));
    const keys = new Set(entries.map(({ key }) => key));
    return { entries, unread: [], has: (key) => keys.has(key) };
  },
  write: (data, task) => writeJsonFile(format, data, task),
});

const yaml = (format: "yaml" | "flat-yaml" | "rails-yaml"): OneLanguage => ({
  read: (data, language) => readYaml(format, data, language),
  write: (data, task) => writeYaml(format, data, task),
});

// ---------- the formats of phone apps that were here first ----------

function mobile(id: MobileFormat, contentType: string, languagesOf: FileFormat["languagesOf"] = null): FileFormat {
  return {
    id,
    extension: { "android-xml": "xml", "ios-strings": "strings", xcstrings: "xcstrings", arb: "arb" }[id],
    contentType: `${contentType}; charset=utf-8`,
    binary: false,
    holds: hasOneLanguage(id) ? "one" : "all",
    languagesOf,
    read: async (data, language) => readMobileFile(id, textOf(data, id), language),
    async write(data, all, languages, base, source = null) {
      if (hasOneLanguage(id) && languages.length !== 1) throw err(400, "validation", `a file of the format '${id}' holds one language. Name one`);
      const { strings, leftOut } = byKey(all, languages);
      const written = writeMobileFile(id, data === null ? null : textOf(data, id), mapOf(strings), languages, base, source === null ? null : textOf(source, id));
      return { ...written, leftOut: [...written.leftOut, ...leftOut] };
    },
  };
}

function catalogLanguages(data: string): string[] {
  const root = readJson(data);
  const tags = new Map<string, string>();
  const add = (tag: string | undefined) => tag && !tags.has(plainTag(tag)) && tags.set(plainTag(tag), tag);
  add(member(root, "sourceLanguage")?.text);
  for (const { value } of member(root, "strings")?.members ?? []) for (const { key } of member(value, "localizations")?.members ?? []) add(key);
  return [...tags.values()];
}

// ---------- the list ----------

const JSON_TYPE = "application/json";
const YAML_TYPE = "application/yaml";

const LIST: FileFormat[] = [
  oneLanguage("json", "json", JSON_TYPE, asJson("json")),
  oneLanguage("flat-json", "json", JSON_TYPE, asJson("flat-json")),
  oneLanguage("i18next", "json", JSON_TYPE, { read: readI18next, write: (data, task) => writeJsonFile("i18next", data, task) }),
  oneLanguage("yaml", "yaml", YAML_TYPE, yaml("yaml")),
  oneLanguage("flat-yaml", "yaml", YAML_TYPE, yaml("flat-yaml")),
  oneLanguage("rails-yaml", "yml", YAML_TYPE, yaml("rails-yaml")),
  oneLanguage("properties", "properties", "text/plain", { read: readProperties, write: writeProperties }),
  oneLanguage("resx", "resx", "application/xml", { read: readResx, write: writeResx }),
  {
    id: "csv",
    extension: "csv",
    contentType: "text/csv; charset=utf-8",
    binary: false,
    holds: "all",
    languagesOf: async (data) => csvLanguages(textOf(data, "csv")),
    read: async (data, language) => readCsv(textOf(data, "csv"), language),
    async write(data, strings, languages, base) {
      const text = data === null ? null : textOf(data, "csv");
      const isBlank = !text?.replace("\uFEFF", "").trim();
      const written = writeCsv(isBlank ? null : text, strings, languages, base);
      return isBlank && text?.startsWith("\uFEFF") ? { ...written, data: `\uFEFF${written.data}` } : written;
    },
  },
  {
    id: "xlsx",
    extension: "xlsx",
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    binary: true,
    holds: "all",
    languagesOf: async (data) => xlsxLanguages(bytesOf(data, "xlsx")),
    read: async (data, language) => readXlsx(bytesOf(data, "xlsx"), language),
    write: async (data, strings, languages, base) => writeXlsx(data === null ? null : bytesOf(data, "xlsx"), strings, languages, base),
  },
  oneLanguage("po", "po", "text/plain", { read: (data, language, base) => readPo(data, language, sameTag(language, base)), write: writePo }),
  oneLanguage("xliff", "xlf", "application/xliff+xml", { read: (data, language, base) => readXliff(data, language, sameTag(language, base)), write: writeXliff }),
  oneLanguage("apple-xliff", "xliff", "application/xliff+xml", { read: readAppleXliff, write: writeAppleXliff }),
  mobile("android-xml", "application/xml"),
  oneLanguage("compose-xml", "xml", "application/xml", {
    read: readCompose,
    write: (data, { strings, language, base, isGone, about }) => writeCompose(data, strings, language, base, isGone, about),
  }),
  mobile("ios-strings", "text/plain"),
  oneLanguage("ios-stringsdict", "stringsdict", "application/xml", { read: readStringsdict, write: writeStringsdict }),
  mobile("xcstrings", JSON_TYPE, async (data) => catalogLanguages(textOf(data, "xcstrings"))),
  mobile("arb", JSON_TYPE),
];

export const FILE_FORMATS: ReadonlyMap<FormatId, FileFormat> = new Map(LIST.map((format) => [format.id, format]));

export function fileFormat(id: string): FileFormat {
  const format = FILE_FORMATS.get(id as FormatId);
  if (!format) throw err(400, "validation", `format must be one of: ${FORMAT_IDS.join(", ")}`);
  return format;
}

// ---------- base64 ----------

export function fromBase64(text: string): Uint8Array {
  // three bytes stand in four characters
  if (text.length > (MAX_BYTES / 3) * 4 * 1.1) throw tooLarge();
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    throw err(400, "validation", "data must be the file in base64");
  }
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // a call takes only so many arguments
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}
