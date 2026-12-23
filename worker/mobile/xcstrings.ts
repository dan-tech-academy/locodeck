// Xcode string catalogs (.xcstrings): one JSON file with the strings of an app in every language.
import { err } from "../util.ts";
import { editMembers, jsonStyle, member, readJson } from "./json-text.ts";
import type { JsonMember, JsonStyle, JsonTree, JsonValue } from "./json-text.ts";
import { QUANTITIES, Unfit, applyEdits, pluralForms, pluralMessage, reasonOf, refusal } from "./shared.ts";
import type { Edit, FileStrings, LeftOut, Strings, Unread, WrittenFile } from "./shared.ts";

type Catalog = { root: JsonValue; source: string; strings: JsonValue };

const plainTag = (tag: string) => tag.toLowerCase().replace(/_/g, "-");
const sameTag = (a: string, b: string) => plainTag(a) === plainTag(b);

function readCatalog(data: string): Catalog {
  const root = readJson(data);
  const strings = member(root, "strings");
  const source = member(root, "sourceLanguage")?.text;
  if (!strings?.members || !source) throw err(400, "validation", "data is not an Xcode string catalog: it has no sourceLanguage or no strings");
  return { root, source, strings };
}

const forTranslation = (entry: JsonMember, data: string) => {
  const flag = member(entry.value, "shouldTranslate");
  return entry.key !== "" && !(flag && data.slice(flag.start, flag.end) === "false");
};

const localizationOf = (entry: JsonValue, tag: string) => member(entry, "localizations")?.members?.findLast((m) => sameTag(m.key, tag));

type Unit = { value: JsonValue; text: string; state: JsonValue | undefined };
// What a localization holds: one text, or the forms of a plural
type Content = { text: string; unit?: Unit; forms?: Map<string, Unit>; plural?: JsonValue };

// The text of a localization, null when Xcode marks it as still to be translated.
function readContent(localization: JsonValue, isSource: boolean): Content | null {
  const unitOf = (holder: JsonValue): Unit => {
    const unit = member(holder, "stringUnit");
    const value = member(unit, "value");
    if (value?.text === undefined) throw new Unfit("has no plain text");
    return { value, text: value.text, state: member(unit, "state") };
  };
  const isNew = (unit: Unit) => !isSource && unit.state?.text === "new";
  if (member(localization, "substitutions")) throw new Unfit("has substitutions");
  const variations = member(localization, "variations");
  if (!variations) {
    const unit = unitOf(localization);
    return isNew(unit) ? null : { text: unit.text, unit };
  }
  const plural = member(variations, "plural");
  if (!plural?.members || variations.members!.length > 1) throw new Unfit("differs by device");
  const forms = new Map(plural.members.map((m) => [m.key, unitOf(m.value)]));
  if ([...forms.values()].some(isNew)) return null;
  return { text: pluralMessage(new Map([...forms].map(([q, unit]) => [q, unit.text]))), forms, plural };
}

export function readXcstrings(data: string, language: string): FileStrings {
  const { source, strings } = readCatalog(data);
  const isSource = sameTag(language, source);
  const entries = new Map<string, string>();
  const unread: Unread[] = [];
  for (const entry of strings.members!) {
    if (!forTranslation(entry, data)) continue;
    const { key } = entry;
    try {
      const localization = localizationOf(entry.value, language)?.value;
      const text = localization ? readContent(localization, isSource)?.text : undefined;
      // a string without a text in the source language is its own key
      const found = text ?? (isSource ? key : undefined);
      if (found === undefined) continue;
      const reason = refusal(key, found);
      if (reason) throw new Unfit(reason);
      entries.set(key, found);
    } catch (e) {
      unread.push({ key, reason: reasonOf(e) });
    }
  }
  const all = new Set(strings.members!.map((m) => m.key));
  return { entries: [...entries].map(([key, text]) => ({ key, text })), unread, has: (key) => all.has(key) };
}

// ---------- writing ----------

const XCODE: JsonStyle = { newline: "\n", indent: "  ", colon: " : " };
const COUNT = "%lld";

const unitTree = (text: string): JsonTree => [["stringUnit", [["state", "translated"], ["value", text]]]];

function contentTree(text: string): JsonTree {
  const forms = pluralForms(text, COUNT, "iOS");
  if (!forms) return unitTree(text);
  const plural = QUANTITIES.filter((q) => forms.has(q)).sort();
  return [["variations", [["plural", plural.map((q): [string, JsonTree] => [q, unitTree(forms.get(q)!)])]]]];
}

const emptyCatalog = (base: string) => `{
  "sourceLanguage" : ${JSON.stringify(base)},
  "strings" : {

  },
  "version" : "1.0"
}`;

export function writeXcstrings(data: string | null, strings: Strings, languages: string[], base: string): WrittenFile {
  const file = data ?? emptyCatalog(base);
  const { root, source, strings: object } = readCatalog(file);
  const style = jsonStyle(file, root) ?? XCODE;
  const edits: Edit[] = [];
  const leftOut: LeftOut[] = [];
  let total = 0;

  // each language as the catalog writes it already, pt-BR where the project says pt-br
  const spelling = new Map([[plainTag(source), source]]);
  for (const entry of object.members!) for (const m of member(entry.value, "localizations")?.members ?? []) spelling.set(plainTag(m.key), m.key);
  const spelled = (language: string) => spelling.get(plainTag(language)) ?? language;

  // the text of a string that is in the file already, in one language
  const update = (entry: JsonMember, language: string, add: [string, JsonTree][], remove: Set<JsonMember>) => {
    const text = strings.get(entry.key)?.[language];
    const isSource = sameTag(language, source);
    if (!forTranslation(entry, file)) {
      if (text && entry.key) throw new Unfit("is not for translation in the file");
      return;
    }
    const localization = localizationOf(entry.value, language);
    if (!localization) {
      if (!text) return;
      if (!(isSource && text === entry.key)) add.push([spelled(language), contentTree(text)]);
      total++;
      return;
    }
    if (!text) {
      if (isSource || !strings.has(entry.key)) return;
      let now: Content | null = null;
      try {
        now = readContent(localization.value, isSource);
      } catch {
        // what cannot be read is not in the project either
      }
      if (now?.text && !refusal(entry.key, now.text)) remove.add(localization);
      return;
    }
    const now = readContent(localization.value, isSource);
    if (now?.text === text) {
      total++;
      return;
    }
    const setText = (unit: Unit, to: string) => {
      if (unit.text === to) return;
      edits.push({ start: unit.value.start, end: unit.value.end, text: JSON.stringify(to) });
      if (unit.state && unit.state.text !== "translated") edits.push({ start: unit.state.start, end: unit.state.end, text: '"translated"' });
    };
    const forms = pluralForms(text, COUNT, "iOS");
    if (forms && now?.forms) {
      for (const [quantity, unit] of now.forms) if (forms.has(quantity)) setText(unit, forms.get(quantity)!);
      const gone = new Set(now.plural!.members!.filter((m) => !forms.has(m.key)));
      const more = QUANTITIES.filter((q) => forms.has(q) && !now.forms!.has(q)).map((q): [string, JsonTree] => [q, unitTree(forms.get(q)!)]);
      // root, strings, the string, localizations, the language, variations, plural
      edits.push(...editMembers(now.plural!, 6, style, { remove: gone, add: more, sorted: true }));
    } else if (!forms && now?.unit) {
      setText(now.unit, text);
    } else {
      remove.add(localization);
      add.push([localization.key, contentTree(text)]);
    }
    total++;
  };

  for (const entry of object.members!) {
    const add: [string, JsonTree][] = [];
    const remove = new Set<JsonMember>();
    for (const language of languages) {
      try {
        update(entry, language, add, remove);
      } catch (e) {
        leftOut.push({ key: entry.key, language, reason: reasonOf(e) });
      }
    }
    const localizations = entry.value.members?.findLast((m) => m.key === "localizations");
    if (!localizations) {
      if (add.length) edits.push(...editMembers(entry.value, 2, style, { add: [["localizations", add]], sorted: true }));
    } else if (remove.size && !add.length && remove.size === localizations.value.members!.length) {
      edits.push(...editMembers(entry.value, 2, style, { remove: new Set([localizations]) }));
    } else edits.push(...editMembers(localizations.value, 3, style, { remove, add, sorted: true }));
  }

  // The strings that are new to the file, each with its text in the base language too. Xcode deletes
  // a string that no code uses, unless its state says that a person added it.
  const inFile = new Set(object.members!.map((m) => m.key));
  const fresh: [string, JsonTree][] = [];
  for (const [key, texts] of strings) {
    if (inFile.has(key)) continue;
    const wanted = languages.filter((language) => texts[language]);
    const localizations: [string, JsonTree][] = [];
    const leave = (language: string, e: unknown) => leftOut.push({ key, language, reason: reasonOf(e) });
    const put = (language: string) => {
      const tree = contentTree(texts[language]);
      if (!(sameTag(language, source) && texts[language] === key)) localizations.push([spelled(language), tree]);
    };
    if (!wanted.length) continue;
    try {
      if (texts[base]) put(base);
    } catch (e) {
      for (const language of wanted) leave(language, e);
      continue;
    }
    for (const language of wanted) {
      try {
        if (language !== base) put(language);
        total++;
      } catch (e) {
        leave(language, e);
      }
    }
    localizations.sort(([a], [b]) => (a < b ? -1 : 1));
    const entry: [string, JsonTree][] = [["extractionState", "manual"]];
    if (localizations.length) entry.push(["localizations", localizations]);
    fresh.push([key, entry]);
  }
  edits.push(...editMembers(object, 1, style, { add: fresh, sorted: true }));
  return { data: applyEdits(file, edits), leftOut, total };
}
