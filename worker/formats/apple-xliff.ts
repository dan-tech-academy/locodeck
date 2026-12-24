// The XLIFF that Xcode exports for translators and takes back (Product > Export Localizations). It has a
// <file> for each file of the app, and splits a plural into a unit for each form:
//   KEY|==|plural.one                  from a string catalog
//   /KEY:dict/files:dict/one:dict/:string    from a .stringsdict file, whose format is a unit too
// Xcode passes over a unit that it did not export, so a string that the file does not have is left out.
import { QUANTITIES, Unfit, applyEdits, asDescription, pluralMessage, pluralOf, reasonOf, refusal } from "../mobile/shared.ts";
import type { Edit, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { XML_LIMITS } from "../mobile/xml.ts";
import { fromMessage, numbered, toMessage, typeIn } from "./apple-format.ts";
import type { AppleFormat } from "./apple-format.ts";
import { mergeInto } from "./merge.ts";
import type { Current } from "./merge.ts";
import { noteIn, sameTag, sourceIn } from "./types.ts";
import type { Task } from "./types.ts";
import { dropTarget, readUnits, sideOf, sideToWrite, targetEdits } from "./xliff.ts";
import type { Side, XliffFile, XliffUnit } from "./xliff.ts";
import { plainText, xmlAttribute, xmlText } from "./xml-text.ts";

const FORMAT = "NSStringLocalizedFormatKey";
const CATALOG = /^([^]*)\|==\|([^]*)$/;
const DICTIONARY = /^\/([^]+):dict\/(?:NSStringLocalizedFormatKey|([^\/]+):dict\/([^\/]+)):dict\/:string$/;

// The units of one string. `kind` tells what the parts are by name: the forms of a plural, or for "format"
// the format under its own name and each form as "files/one".
type Group = { key: string; kind: "text" | "plural" | "format"; original: string; parts: Map<string, XliffUnit>; why?: string };

function groupsOf(units: XliffUnit[]): Group[] {
  const groups = new Map<string, Group>();
  for (const unit of units) {
    const { original } = unit.file;
    const catalog = CATALOG.exec(unit.key);
    const dictionary = catalog ? null : DICTIONARY.exec(unit.key);
    const key = catalog?.[1] ?? dictionary?.[1] ?? unit.key;
    if (!key) continue;
    const kind = catalog ? "plural" : dictionary ? "format" : "text";
    const id = JSON.stringify([original, kind, key]);
    let group = groups.get(id);
    if (!group) groups.set(id, (group = { key, kind, original, parts: new Map() }));
    if (catalog) {
      const [form] = /(?<=^plural\.)\w+$/.exec(catalog[2]) ?? [];
      if (form && QUANTITIES.includes(form)) group.parts.set(form, unit);
      else group.why ??= catalog[2].startsWith("device") ? "differs by device" : catalog[2].startsWith("substitutions") ? "has substitutions" : `has the variation ${catalog[2]}`;
    } else group.parts.set(dictionary ? (dictionary[2] ? `${dictionary[2]}/${dictionary[3]}` : FORMAT) : "", unit);
  }
  return [...groups.values()];
}

// The text of a string on one side, or null when it is not translated there
function textOf(data: string, { kind, parts, why }: Group, side: Side): string | null {
  if (why) throw new Unfit(why);
  const texts = new Map<string, string>();
  for (const [name, unit] of parts) {
    const node = side === "both" ? unit.target ?? unit.source : unit[side];
    if (!node || (side !== "source" && node.attrs.get("state") === "new")) {
      if (side !== "both" || !unit.source) return null;
    }
    const element = node && !(side === "both" && node.attrs.get("state") === "new") ? node : unit.source!;
    if (element.nodes.length) throw new Unfit(`has a <${element.nodes[0].name}> in its text`);
    texts.set(name, plainText(data, element));
  }
  // a form that Xcode asks for and nobody has written
  if (kind !== "text" && [...texts.values()].some((text) => !text)) return null;
  if (kind === "text") return texts.get("")!;
  if (kind === "plural") return pluralMessage(texts);
  return toMessage(formatOf(texts));
}

function formatOf(texts: Map<string, string>): AppleFormat {
  if (!texts.has(FORMAT)) throw new Unfit(`has no ${FORMAT}`);
  const variables: AppleFormat["variables"] = new Map();
  for (const [name, text] of texts) {
    if (name === FORMAT) continue;
    const [variable, form] = name.split("/");
    if (!variables.has(variable)) variables.set(variable, { type: null, forms: new Map() });
    variables.get(variable)!.forms.set(form, text);
  }
  return { format: texts.get(FORMAT)!, variables };
}

// The strings by key. An app can have one key in several files. The plural of a .stringsdict file counts
// before the text for the same key in the .strings file, as in the app; else the first does, and one with
// the same source text goes with it. `others` are left alone.
type Unit = Group & { along: Group[]; others: Group[] };
function readFile(data: string): { files: XliffFile[]; units: Map<string, Unit> } {
  const { files, units: all } = readUnits(data, XML_LIMITS);
  const units = new Map<string, Unit>();
  const sourceOf = (group: Group) => [...group.parts].map(([name, { source }]) => `${name}\n${plainText(data, source)}`).join("\n");
  const groups = groupsOf(all);
  for (const group of [...groups.filter((g) => g.kind === "format"), ...groups.filter((g) => g.kind !== "format")]) {
    const first = units.get(group.key);
    if (!first) units.set(group.key, { ...group, along: [], others: [] });
    else if (first.kind === group.kind && sourceOf(first) === sourceOf(group)) first.along.push(group);
    // the text beside a plural is never shown
    else if (first.kind !== "format" || group.kind !== "text") first.others.push(group);
  }
  // in the order of the file
  return { files, units: new Map(groups.map((group) => [group.key, units.get(group.key)!])) };
}

// Xcode's own words for a string without a comment
const NO_COMMENT = /^No comment provided by engineer\.?$/;
const notesOf = ({ parts }: Group) => asDescription([...new Set([...parts.values()].map(({ notes }) => notes))].filter((note) => note && !NO_COMMENT.test(note)).join("\n"));

export function readAppleXliff(data: string, language: string, base: string): FileStrings {
  const { files, units } = readFile(data);
  const side = sideOf(files, language, sameTag(language, base));
  const file: FileStrings = { entries: [], unread: [], has: (key) => units.has(key) };
  for (const [key, unit] of units) {
    try {
      const text = textOf(data, unit, side);
      if (text === null) throw new Unfit("is not translated");
      const reason = refusal(key, text);
      if (reason) throw new Unfit(reason);
      const description = notesOf(unit);
      file.entries.push({ key, text, ...(description ? { description } : {}) });
      const other = unit.others[0] ?? unit.along.find((group) => textOf(data, group, side) !== text);
      if (other) throw new Unfit(`has another text in ${other.original}, and the one in ${unit.original} is taken`);
    } catch (e) {
      file.unread.push({ key, reason: reasonOf(e) });
    }
  }
  return file;
}

// ---------- writing ----------

// The parts that a text needs, by name. `now` has the texts of the file, and `base` is the text in the
// base language.
function partsOf(kind: Group["kind"], text: string, now: Map<string, string>, base: string): Map<string, string> {
  if (kind === "text") {
    if (pluralOf(text, "%lld", "a text of the app")) throw new Unfit("is a plural, and one text in the file");
    return new Map([["", text]]);
  }
  if (kind === "plural") {
    const type = [...now.values()].map(typeIn).find(Boolean) ?? "lld";
    return pluralOf(text, `%${type}`, "Xcode")?.forms ?? new Map([["other", text]]);
  }
  const old = now.size ? formatOf(now) : null;
  const typeOf = (name: string) => [...(old?.variables.get(name)?.forms.values() ?? [])].map(typeIn).find(Boolean) ?? "lld";
  const count = (name: string) => `%${typeOf(name)}`;
  const reference = old ?? fromMessage(base, count);
  let message = fromMessage(text, count);
  if (!message) {
    const [name, another] = reference?.variables.keys() ?? [];
    if (!name || another) throw new Unfit("has no plural, and is one in the file");
    message = { format: `%#@${name}@`, variables: new Map([[name, { type: null, forms: new Map([["other", text]]) }]]) };
  }
  const { format, variables } = numbered(message, reference);
  return new Map([[FORMAT, format], ...[...variables].flatMap(([name, { forms }]) => [...forms].map(([form, body]): [string, string] => [`${name}/${form}`, body]))]);
}

const idOf = (kind: Group["kind"], key: string, name: string) => {
  if (kind === "text") return key;
  if (kind === "plural") return `${key}|==|plural.${name}`;
  const [variable, form] = name.split("/");
  return name === FORMAT ? `/${key}:dict/${FORMAT}:dict/:string` : `/${key}:dict/${variable}:dict/${form}:dict/:string`;
};

const inOrder = (names: Iterable<string>) => [...names].sort((a, b) => QUANTITIES.indexOf(a.split("/").pop()!) - QUANTITIES.indexOf(b.split("/").pop()!));

export function writeAppleXliff(data: string | null, task: Task): WrittenFile {
  return data === null ? newFile(task) : intoFile(data, task);
}

function intoFile(file: string, task: Task): WrittenFile {
  const { files, units } = readFile(file);
  const side = sideToWrite(files, task.language, task.language === task.base);
  const isSource = side === "both";
  const hasStates = [...units.values()].some(({ parts }) => [...parts.values()].some(({ target }) => target?.attrs.has("state")));
  const edits: Edit[] = [];

  const setGroup = (group: Group, text: string) => {
    const now = new Map([...group.parts].map(([name, unit]) => [name, plainText(file, unit.source)]));
    const wanted = partsOf(group.kind, text, now, sourceIn(task, group.key));
    const missing = [...wanted.keys()].filter((name) => !group.parts.has(name));
    // Xcode exports the forms that the language has. Another one has no unit, and no number needs it.
    const isPlural = group.kind !== "text";
    if (missing.some((name) => !isPlural || !group.parts.has(name.replace(/[^\/]+$/, "other")))) throw new Unfit("has a plural that the file has no units for");
    const changes: Edit[] = [];
    for (const [name, unit] of group.parts) {
      const to = wanted.get(name) ?? wanted.get(name.replace(/[^\/]+$/, "other"));
      if (to === undefined) throw new Unfit("lacks a plural that the file has units for");
      const node = unit.target ?? (isSource ? unit.source : undefined);
      if (node && !node.nodes.length && plainText(file, node) === to && !(unit.target && node.attrs.get("state") === "new")) continue;
      changes.push(...targetEdits(file, unit, xmlText(to, "\n"), hasStates || group.original.endsWith(".xcstrings") ? "translated" : null));
    }
    const last = group.parts.get(inOrder(group.parts.keys()).pop()!)!;
    for (const name of missing) {
      const { source } = group.parts.get(name.replace(/[^\/]+$/, "other"))!;
      const indent = /[ \t]*$/.exec(file.slice(0, last.node.start).slice(-200))![0];
      const lines = unitLines(idOf(group.kind, group.key, name), plainText(file, source), wanted.get(name)!, last.notes, hasStates);
      changes.push({ start: last.node.end, end: last.node.end, text: lines.map((line) => `\n${indent}${line}`).join("") });
    }
    edits.push(...changes);
  };

  const inFile = new Map<string, Current>();
  for (const [key, unit] of units) {
    try {
      inFile.set(key, { text: textOf(file, unit, side) });
    } catch (e) {
      inFile.set(key, { text: null, why: reasonOf(e) });
    }
  }
  const { leftOut, total } = mergeInto(task, inFile, {
    set(key, text) {
      const unit = units.get(key)!;
      if (unit.why) throw new Unfit(unit.why);
      for (const group of [unit, ...unit.along]) setGroup(group, text);
    },
    remove(key) {
      const unit = units.get(key)!;
      for (const group of [unit, ...unit.along]) for (const { target } of group.parts.values()) if (target) edits.push(dropTarget(file, target));
    },
    add() {
      throw new Unfit("is not in the file, and Xcode takes only the strings that it has exported");
    },
  });
  return { data: applyEdits(file, edits), leftOut, total };
}

const unitLines = (id: string, source: string, target: string, note: string, hasState: boolean): string[] => [
  `<trans-unit id="${xmlAttribute(id)}" xml:space="preserve">`,
  `  <source>${xmlText(source, "\n")}</source>`,
  `  <target${hasState ? ' state="translated"' : ""}>${xmlText(target, "\n")}</target>`,
  note ? `  <note>${xmlText(note, "\n")}</note>` : "  <note/>",
  "</trans-unit>",
];

// A file as Xcode would export it from a string catalog. The plurals whose numbers have names of their own
// are those of a .stringsdict file.
function newFile(task: Task): WrittenFile {
  const { language, base } = task;
  const units: Record<"Localizable.xcstrings" | "Localizable.stringsdict", string[]> = { "Localizable.xcstrings": [], "Localizable.stringsdict": [] };
  const { leftOut, total } = mergeInto(task, new Map(), {
    set() {},
    remove() {},
    add(key, text) {
      const source = sourceIn(task, key) || text;
      const isPlural = fromMessage(source, () => "%lld") ?? fromMessage(text, () => "%lld");
      const kind = !isPlural ? "text" : isPlural.variables.size === 1 && isPlural.variables.has("count") ? "plural" : "format";
      const from = partsOf(kind, source, new Map(), source);
      const to = partsOf(kind, text, new Map(), source);
      const lines = inOrder(to.keys()).flatMap((name) => {
        const origin = from.get(name) ?? from.get(name.replace(/[^\/]+$/, "other"));
        if (origin === undefined) throw new Unfit(`has another plural than in ${base}`);
        return unitLines(idOf(kind, key, name), origin, to.get(name)!, noteIn(task, key), kind !== "format");
      });
      units[kind === "format" ? "Localizable.stringsdict" : "Localizable.xcstrings"].push(...lines);
    },
  });
  const files = Object.entries(units).filter(([name, lines]) => lines.length || name === "Localizable.xcstrings");
  const body = files.map(
    ([name, lines]) => `  <file original="${name}" source-language="${xmlAttribute(base)}" target-language="${xmlAttribute(language)}" datatype="plaintext">
    <header>
      <tool tool-id="com.apple.dt.xcode" tool-name="Xcode" tool-version="15.0" build-num="15A240d"/>
    </header>
    <body>
${lines.map((line) => `      ${line}\n`).join("")}    </body>
  </file>
`,
  );
  const data = `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="1.2" xsi:schemaLocation="urn:oasis:names:tc:xliff:document:1.2 http://docs.oasis-open.org/xliff/v1.2/os/xliff-core-1.2-strict.xsd">
${body.join("")}</xliff>
`;
  return { data, leftOut, total };
}
