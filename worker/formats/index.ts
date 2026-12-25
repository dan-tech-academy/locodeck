// Every file format that translations come in and go out in. The routes, the MCP server and the CLI ask
// this list; how a format looks inside is the business of its own file.
import { validateIcu } from "../icu.ts";
import { hasOneLanguage, readMobileFile, writeMobileFile } from "../mobile/index.ts";
import { readCompose, writeCompose } from "../mobile/compose.ts";
import type { MobileFormat } from "../mobile/index.ts";
import { refusal } from "../mobile/shared.ts";
import type { FileStrings, LeftOut, Strings, WrittenFile } from "../mobile/shared.ts";
import { member, readJson } from "../mobile/json-text.ts";
import { ApiError, checkKey, err } from "../util.ts";
import { readAppleXliff, writeAppleXliff } from "./apple-xliff.ts";
import { csvContents, readCsv, writeCsv, writeKeyText } from "./csv.ts";
import { namesInJson, readI18next, readJsonFile, writeJsonFile } from "./json.ts";
import { readPo, showsBasePlural, writePo } from "./po.ts";
import { readProperties, writeProperties } from "./properties.ts";
import { readResx, writeResx } from "./resx.ts";
import { readStringsdict, writeStringsdict } from "./stringsdict.ts";
import type { Contents } from "./table.ts";
import type { Deleted } from "./table.ts";
import { plainTag, sameTag } from "./types.ts";
import type { ProjectString, Task } from "./types.ts";
import { readXliff, writeXliff } from "./xliff.ts";
import { readXlsx, writeXlsx, xlsxContents } from "./xlsx.ts";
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

export type WriteOptions = {
  // the file of the base language, where there is one: a string that it lost goes from the others too
  source?: FileData | null;
  // the namespace of the strings in a file that names none
  namespace?: string;
  // the strings that somebody deleted in the project. They leave the file, also that of the base language.
  // Only the files of phone apps keep them, as an app whose code names a string is not built without it.
  deleted?: Deleted;
};

export type IsPlural = (key: string) => boolean;

export type FileFormat = {
  id: FormatId;
  // without a dot
  extension: string;
  contentType: string;
  // whether the file is bytes and no text. In JSON it travels as base64 (fromBase64, toBase64)
  binary: boolean;
  // whether a file has the texts of one language, or those of all
  holds: "one" | "all";
  // The languages that a file has, by their tags in it, and how many strings. Null for a format whose files
  // do not say.
  contents: ((data: FileData) => Promise<Contents>) | null;
  // The strings of a file in one language. `base` is the project's base language: a file of it can have its
  // texts in another place. What the project cannot take is in `unread` with the reason. The formats that
  // were here first are read as a whole or not at all: there one broken text refuses the file. `isPlural` tells
  // the plurals of the project where one form alone does not say that it is one (mayBePlurals).
  read: (data: FileData, language: string, base?: string, isPlural?: IsPlural) => Promise<FileStrings>;
  // `data` is the file that is there, in which only what differs changes, or null for a new one. `strings`
  // are all of the project, also those without a text in these languages, so that a text which is gone from
  // the project goes from the file. `languages` is one tag or a list: a table has a column for each of a
  // list, and a new CSV file of one tag is key,text. `total` counts the texts that the file has of those
  // asked for.
  write: (data: FileData | null, strings: ProjectString[], languages: string | string[], base: string, options?: WriteOptions) => Promise<Written>;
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

// Whether there is no file yet. A new one keeps the byte order mark of a blank one.
const isBlank = (data: FileData | null): boolean => data === null || (typeof data === "string" && !data.replace("\uFEFF", "").trim());
const markOf = (data: string | null) => (data?.startsWith("\uFEFF") ? "\uFEFF" : "");

// ---------- texts that are no ICU ----------

function wholeOrNothing(file: FileStrings): FileStrings {
  for (const { key, text } of file.entries) {
    checkKey(key);
    try {
      validateIcu(text);
    } catch (e) {
      if (e instanceof ApiError) throw err(e.status, e.code, `Text of '${key}': ${e.message}`, { key });
      throw e;
    }
  }
  return file;
}

function namingBroken({ entries, unread, has }: FileStrings): FileStrings {
  const broken = entries.flatMap(({ key, text }) => {
    const reason = refusal(key, text);
    return reason ? [{ key, reason }] : [];
  });
  if (!broken.length) return { entries, unread, has };
  return { entries: entries.filter(({ key, text }) => !refusal(key, text)), unread: [...unread, ...broken], has };
}

// ---------- formats with one language in a file ----------

type OneLanguage = {
  read: (data: string, language: string, base: string, isPlural?: IsPlural) => FileStrings;
  write: (data: string | null, task: Task) => WrittenFile;
  // which strings a file of the base language has, where `read` asks more of a file than that
  namesIn?: (data: string) => (key: string) => boolean;
};

const about = (strings: ProjectString[]) => new Map(strings.flatMap(({ key, description }): [string, string][] => (description ? [[key, description]] : [])));
const limits = (strings: ProjectString[]) => new Map(strings.flatMap(({ key, maxLength }): [string, number][] => (maxLength ? [[key, maxLength]] : [])));

const listOf = (languages: string | string[]) => (typeof languages === "string" ? [languages] : languages);
function onlyOne(id: FormatId, languages: string | string[]): string {
  const [language, another] = listOf(languages);
  if (!language || another) throw err(400, "validation", `a file of the format '${id}' holds one language. Name one`, { field: "language" });
  return language;
}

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

function oneLanguage(id: FormatId, extension: string, contentType: string, { read, write, namesIn }: OneLanguage, ofPhoneApp = false): FileFormat {
  return {
    id,
    extension,
    contentType: `${contentType}; charset=utf-8`,
    binary: false,
    holds: "one",
    contents: null,
    read: async (data, language, base = language, isPlural) => read(textOf(data, id), language, base, isPlural),
    async write(data, all, languages, base, { source = null, deleted = [] } = {}) {
      const language = onlyOne(id, languages);
      const text = data === null ? null : textOf(data, id);
      const isNew = isBlank(text);
      const origin = language === base || source === null || isBlank(textOf(source, id)) ? null : textOf(source, id);
      let inSource: ((key: string) => boolean) | null = null;
      if (origin !== null) {
        try {
          inSource = namesIn ? namesIn(origin) : read(origin, base, base).has;
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          throw err(e.status, e.code, e.message.replace(/^data/, "source, the file of the base language,"), e.details);
        }
      }
      const { strings, leftOut } = byKey(all, [language]);
      const texts = mapOf(strings);
      const isGone = (key: string) => texts.has(key) || (inSource !== null && !inSource(key));
      const gone = new Set(ofPhoneApp ? [] : deleted.map(({ key }) => key).filter((key) => !texts.has(key)));
      const written = write(isNew ? null : text, { strings: texts, about: about(strings), limits: limits(strings), language, base, isGone, deleted: gone, source: origin });
      return { data: (isNew ? markOf(text) : "") + written.data, leftOut: [...written.leftOut, ...leftOut], total: written.total };
    },
  };
}

const whole = (format: FileFormat): FileFormat => ({ ...format, read: async (...file) => wholeOrNothing(await format.read(...file)) });

const json = (format: "json" | "flat-json"): OneLanguage => ({
  read: (data) => readJsonFile(format, data),
  write: (data, task) => writeJsonFile(format, data, task),
  namesIn: (data) => namesInJson(format, data),
});

// A new XLIFF has room for a key that several namespaces have: the namespace stands before it. A key can
// have a colon of its own, so where that makes two alike, the later one gets a number.
function apart(strings: ProjectString[], language: string): ProjectString[] {
  const texts = strings.filter((string) => string.texts[language]);
  const counts = new Map<string, number>();
  for (const { key } of texts) counts.set(key, (counts.get(key) ?? 0) + 1);
  const taken = new Set([...counts].filter(([, count]) => count === 1).map(([key]) => key));
  return texts.map((string) => {
    if (counts.get(string.key) === 1) return string;
    const id = `${string.namespace || "default"}:${string.key}`;
    let key = id;
    for (let i = 2; taken.has(key); i++) key = `${id}~${i}`;
    taken.add(key);
    return { ...string, key };
  });
}

function xliff(): FileFormat {
  const format = oneLanguage("xliff", "xlf", "application/xliff+xml", { read: (data, language, base) => readXliff(data, language, sameTag(language, base)), write: writeXliff });
  return {
    ...format,
    write: async (data, strings, languages, base, options) => format.write(data, isBlank(data) ? apart(strings, onlyOne("xliff", languages)) : strings, languages, base, options),
  };
}

const yaml = (format: "yaml" | "flat-yaml" | "rails-yaml"): OneLanguage => ({
  read: (data, language) => readYaml(format, data, language),
  write: (data, task) => writeYaml(format, data, task),
});

// ---------- the formats of phone apps that were here first ----------

function mobile(id: MobileFormat, contentType: string, contents: FileFormat["contents"] = null): FileFormat {
  return {
    id,
    extension: { "android-xml": "xml", "ios-strings": "strings", xcstrings: "xcstrings", arb: "arb" }[id],
    contentType: `${contentType}; charset=utf-8`,
    binary: false,
    holds: hasOneLanguage(id) ? "one" : "all",
    contents,
    read: async (data, language) => readMobileFile(id, textOf(data, id), language),
    async write(data, all, wanted, base, { source = null } = {}) {
      const languages = hasOneLanguage(id) ? [onlyOne(id, wanted)] : listOf(wanted);
      const { strings, leftOut } = byKey(all, languages);
      const written = writeMobileFile(id, data === null ? null : textOf(data, id), mapOf(strings), languages, base, source === null ? null : textOf(source, id));
      return { ...written, leftOut: [...written.leftOut, ...leftOut] };
    },
  };
}

function catalogContents(data: string): Contents {
  const root = readJson(data);
  const tags = new Map<string, string>();
  const add = (tag: string | undefined) => tag && !tags.has(plainTag(tag)) && tags.set(plainTag(tag), tag);
  add(member(root, "sourceLanguage")?.text);
  const strings = member(root, "strings")?.members ?? [];
  for (const { value } of strings) for (const { key } of member(value, "localizations")?.members ?? []) add(key);
  return { languages: [...tags.values()], total: strings.length };
}

// ---------- the list ----------

const JSON_TYPE = "application/json";
const YAML_TYPE = "application/yaml";

const LIST: FileFormat[] = [
  whole(oneLanguage("json", "json", JSON_TYPE, json("json"))),
  whole(oneLanguage("flat-json", "json", JSON_TYPE, json("flat-json"))),
  oneLanguage("i18next", "json", JSON_TYPE, { read: (data, language, base, isPlural) => readI18next(data, language, isPlural), write: (data, task) => writeJsonFile("i18next", data, task) }),
  oneLanguage("yaml", "yaml", YAML_TYPE, yaml("yaml")),
  oneLanguage("flat-yaml", "yaml", YAML_TYPE, yaml("flat-yaml")),
  oneLanguage("rails-yaml", "yml", YAML_TYPE, yaml("rails-yaml")),
  oneLanguage("properties", "properties", "text/plain", { read: readProperties, write: writeProperties }),
  oneLanguage("resx", "resx", "application/xml", { read: readResx, write: writeResx }),
  whole({
    id: "csv",
    extension: "csv",
    contentType: "text/csv; charset=utf-8",
    binary: false,
    holds: "all",
    contents: async (data) => csvContents(textOf(data, "csv")),
    read: async (data, language) => readCsv(textOf(data, "csv"), language),
    async write(data, strings, languages, base, { namespace = "default", deleted } = {}) {
      const text = data === null ? null : textOf(data, "csv");
      if (!isBlank(text)) return writeCsv(text, strings, listOf(languages), base, namespace, deleted);
      const written = typeof languages === "string" ? writeKeyText(strings, languages, base) : writeCsv(null, strings, languages, base, namespace);
      return { ...written, data: markOf(text) + written.data };
    },
  }),
  {
    id: "xlsx",
    extension: "xlsx",
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    binary: true,
    holds: "all",
    contents: async (data) => xlsxContents(bytesOf(data, "xlsx")),
    read: async (data, language) => namingBroken(await readXlsx(bytesOf(data, "xlsx"), language)),
    write: async (data, strings, languages, base, { namespace = "default", deleted } = {}) =>
      writeXlsx(data === null ? null : bytesOf(data, "xlsx"), strings, listOf(languages), base, namespace, deleted),
  },
  whole(oneLanguage("po", "po", "text/plain", { read: (data, language, base) => readPo(data, language, sameTag(language, base)), write: writePo })),
  whole(xliff()),
  oneLanguage("apple-xliff", "xliff", "application/xliff+xml", { read: readAppleXliff, write: writeAppleXliff }, true),
  mobile("android-xml", "application/xml"),
  oneLanguage("compose-xml", "xml", "application/xml", {
    read: readCompose,
    write: (data, { strings, language, base, isGone, about }) => writeCompose(data, strings, language, base, isGone, about),
  }, true),
  mobile("ios-strings", "text/plain"),
  oneLanguage("ios-stringsdict", "stringsdict", "application/xml", { read: readStringsdict, write: writeStringsdict }, true),
  mobile("xcstrings", JSON_TYPE, async (data) => catalogContents(textOf(data, "xcstrings"))),
  mobile("arb", JSON_TYPE),
];

export const FILE_FORMATS: ReadonlyMap<FormatId, FileFormat> = new Map(LIST.map((format) => [format.id, format]));

export function fileFormat(id: string): FileFormat {
  const format = FILE_FORMATS.get(id as FormatId);
  if (!format) throw err(400, "validation", `format must be one of: ${FORMAT_IDS.join(", ")}`, { field: "format" });
  return format;
}

// ---------- the base texts, in a new file of another language ----------

// These files have the base text of a string beside its translation. In gettext only a plural has it.
const BESIDE: ReadonlyMap<FormatId, typeof showsBasePlural> = new Map([["xliff", () => true], ["apple-xliff", () => true], ["po", showsBasePlural]]);
// Here the base text only says how the app asks for the string, such as with a number or without.
const ASKED: ReadonlySet<FormatId> = new Set(["i18next", "rails-yaml", "android-xml", "compose-xml", "ios-stringsdict"]);

/** Whether the writer needs the base texts. The others write the same file without them. */
export const needsBaseTexts = ({ id }: FileFormat): boolean => BESIDE.has(id) || ASKED.has(id);
/** Whether whoever opens a new file sees this base text in it, beside `text` in another language. */
export const showsBaseText = ({ id }: FileFormat, source: string, text: string, base: string, language: string): boolean => BESIDE.get(id)?.(source, text, base, language) ?? false;

// ---------- texts that read otherwise and say the same ----------

// These have a text as ICU, as the project has it. The others say plurals and placeholders in their own way.
const AS_THEY_STAND: ReadonlySet<FormatId> = new Set(["json", "flat-json", "yaml", "flat-yaml", "properties", "resx", "csv", "xlsx", "xliff"]);
export const hasOwnWords = ({ id }: FileFormat): boolean => !AS_THEY_STAND.has(id);

// Of some texts of the project, the keys of those that the file has already, though it reads as another text:
// {n, plural, other {# files}} comes back as {count, plural, other {# files}}. They are written into the file,
// and nothing that is read from it may change by that.
export async function sameInFile(format: FileFormat, data: FileData, { entries }: FileStrings, texts: ReadonlyMap<string, string>, language: string, base: string, isPlural?: IsPlural): Promise<Set<string>> {
  const strings = [...texts].map(([key, text]) => ({ key, texts: { [language]: text } }));
  const written = await format.write(data, strings, language, base);
  const leftOut = new Set(written.leftOut.map(({ key }) => key));
  const now = new Map((await format.read(written.data, language, base, isPlural)).entries.map(({ key, text }) => [key, text]));
  return new Set(entries.filter(({ key, text }) => texts.has(key) && !leftOut.has(key) && now.get(key) === text).map(({ key }) => key));
}

// A file of i18next with files_other alone does not say whether that is the plural files or a string of its own.
// These are the keys that would be plurals.
export const mayBePlurals = ({ id }: FileFormat, { entries }: FileStrings): string[] =>
  id === "i18next" ? entries.flatMap(({ key }) => (key.length > 6 && key.endsWith("_other") ? [key.slice(0, -6)] : [])) : [];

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
