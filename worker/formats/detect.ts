// Tells the format of a file from its name and, where several formats share an extension, from what is in it.
// A guess that is wrong is no harm to a person who sees it before the import, so where a file says nothing
// the plain format of its extension is the answer.
import { hasCases } from "../mobile/shared.ts";
import type { FormatId } from "./index.ts";
import { parseJson } from "./json.ts";
import { sameTag } from "./types.ts";

const BY_EXTENSION: Record<string, FormatId | ((data: string, name: string, languages: string[]) => FormatId)> = {
  json: jsonFormat,
  yaml: yamlFormat,
  yml: yamlFormat,
  xml: xmlFormat,
  xliff: xliffFormat,
  xlf: xliffFormat,
  properties: "properties",
  resx: "resx",
  csv: "csv",
  xlsx: "xlsx",
  po: "po",
  // a template of gettext, with the texts of the base language
  pot: "po",
  strings: "ios-strings",
  stringsdict: "ios-stringsdict",
  xcstrings: "xcstrings",
  arb: "arb",
};

// `name` can have folders before it. `languages` are the tags of the project's languages. Null when the name
// tells nothing.
export function formatOfFile(name: string, data: string, languages: string[]): FormatId | null {
  const extension = /\.([a-z]+)$/i.exec(name.trim())?.[1].toLowerCase() ?? "";
  const format = Object.hasOwn(BY_EXTENSION, extension) ? BY_EXTENSION[extension] : null;
  return typeof format === "function" ? format(data, name, languages) : format;
}

function jsonFormat(data: string): FormatId {
  let root: unknown;
  try {
    root = parseJson(data);
  } catch {
    // what is wrong with it is for the reader to say
    return "json";
  }
  const isGroup = (value: unknown): value is object => value !== null && typeof value === "object";
  if (!isGroup(root)) return "json";
  const rest: object[] = [root];
  while (rest.length) {
    const group = Object.entries(rest.pop()!);
    const names = new Set(group.filter(([, value]) => typeof value === "string").map(([name]) => name));
    for (const [name, value] of group) {
      if (isGroup(value)) rest.push(value);
      if (typeof value !== "string") continue;
      // {{name}} can also be the end of a form in ICU: other {{name}}
      if (/\{\{[^{}]+\}\}|\$t\(/.test(value) && !hasCases(value)) return "i18next";
      const stem = name.endsWith("_other") ? name.slice(0, -"_other".length) : "";
      if (stem && ["zero", "one", "two", "few", "many"].some((form) => names.has(`${stem}_${form}`))) return "i18next";
    }
  }
  const texts = Object.entries(root);
  return texts.some(([name]) => name.includes(".")) && texts.every(([, value]) => typeof value === "string") ? "flat-json" : "json";
}

const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
// A tag of three letters is too often a word, such as nav, so only a language of the project counts there
const isLanguage = (tag: string, languages: string[]): boolean => {
  if (languages.some((language) => sameTag(language, tag))) return true;
  if (!/^[a-z]{2}(?:[-_][a-z\d]{2,8})*$/i.test(tag)) return false;
  try {
    return LANGUAGES.of(tag.replace(/_/g, "-")) !== undefined;
  } catch {
    return false;
  }
};

// A name at the start of a line, and what follows it there
const ROOT = /^(["']?)([^\s"'#%][^"':\n]{0,200})\1[ \t]{0,20}:(?=\s|$)([^\n]*)$/gm;
// nothing, an anchor or a comment: the value is in the lines below
const OPENS_GROUP = /^(?:&\S+\s*)?(?:#[^\n]*)?$/;

// In a file of Rails, the names at the start of a line are languages with a group each.
function yamlFormat(data: string, _name: string, languages: string[]): FormatId {
  const roots = [...data.replace(/^\uFEFF/, "").matchAll(ROOT)].map(([, , name, value]) => ({ name, isGroup: OPENS_GROUP.test(value.trim()) }));
  if (roots.length && roots.every(({ name, isGroup }) => isGroup && isLanguage(name, languages))) return "rails-yaml";
  return roots.some(({ name }) => name.includes(".")) && !roots.some(({ isGroup }) => isGroup) ? "flat-yaml" : "yaml";
}

// What Xcode writes: its name as the tool, the units of plurals, and the files that it takes texts from
const APPLE = [
  /\btool-id\s*=\s*["']com\.apple\./,
  /\bid\s*=\s*"[^"]*(?:\|==\||:dict\/:string")/,
  /\boriginal\s*=\s*"[^"]*\.(?:strings|stringsdict|xcstrings|storyboard|xib|plist)"/,
];
function xliffFormat(data: string): FormatId {
  return APPLE.some((sign) => sign.test(data)) ? "apple-xliff" : "xliff";
}

function xmlFormat(data: string, name: string): FormatId {
  if (/<(?:[\w-]+:)?xliff[\s>]/.test(data.slice(0, 5000))) return xliffFormat(data);
  if (/(?:^|[/\\])composeResources[/\\]/.test(name)) return "compose-xml";
  // Android takes no ' in a text that is neither escaped nor in quotes. In Compose it is a character like others.
  for (const [, text] of data.matchAll(/<(?:string|item)\b[^<>]*>([^<]*)</g)) if (/(?<!\\)'/.test(text.replace(/"[^"]*"/g, ""))) return "compose-xml";
  return "android-xml";
}
