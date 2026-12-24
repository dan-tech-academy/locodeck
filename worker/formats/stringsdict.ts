// iOS and macOS .stringsdict files: a property list with the plurals of an app.
import { QUANTITIES, Unfit, applyEdits, asDescription, indentAt, insertBefore, newlineOf, reasonOf, refusal, removeLines } from "../mobile/shared.ts";
import type { Edit, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { err } from "../util.ts";
import { XML_LIMITS, readXml } from "../mobile/xml.ts";
import type { Element } from "../mobile/xml.ts";
import { fromMessage, numbered, toMessage, typeIn } from "./apple-format.ts";
import type { AppleFormat } from "./apple-format.ts";
import { mergeInto } from "./merge.ts";
import type { Current } from "./merge.ts";
import { noteIn, sourceIn } from "./types.ts";
import type { Task } from "./types.ts";
import { contentEdit, plainText, xmlText } from "./xml-text.ts";

const FORMAT = "NSStringLocalizedFormatKey";
const RULE = "NSStringFormatSpecTypeKey";
const PLURAL = "NSStringPluralRuleType";
const TYPE = "NSStringFormatValueTypeKey";
const OTHER_RULES: Record<string, string> = {
  NSStringVariableWidthRuleType: "differs by the width of the screen, not by a number",
  NSStringDeviceSpecificRuleType: "differs by device, not by a number",
};

const NEW_FILE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
</dict>
</plist>
`;

// A <key> with the value behind it
type Member = { name: Element; value: Element };
type Unit = { member: Member; message: AppleFormat | null; text: string | null; why?: string; note: string };

function readFile(data: string): { root: Element; units: Map<string, Unit> } {
  if (data.startsWith("bplist")) throw err(400, "validation", "data is a binary property list. Convert it first: plutil -convert xml1 Localizable.stringsdict");
  const plist = readXml(data, XML_LIMITS).root.nodes[0];
  const root = plist?.nodes[0];
  if (plist?.name !== "plist" || root?.name !== "dict") throw err(400, "validation", "data is not a .stringsdict file: it has no <plist> with a <dict>");
  const units = new Map<string, Unit>();
  for (const [key, member] of membersOf(data, root)) {
    const { note } = member.name;
    const isAbove = note && indentAt(data, note.start) !== null && /^[ \t]*\r?\n[ \t]*$/.test(data.slice(note.end, member.name.start));
    const unit: Unit = { member, message: null, text: null, note: isAbove ? asDescription(data.slice(note.start + 4, note.end - 3)) : "" };
    try {
      unit.message = messageOf(data, member.value);
      const text = toMessage(unit.message);
      const reason = refusal(key, text);
      if (reason) throw new Unfit(reason);
      unit.text = text;
    } catch (e) {
      unit.why = reasonOf(e);
    }
    units.set(key, unit);
  }
  return { root, units };
}

function membersOf(data: string, dict: Element): Map<string, Member> {
  const members = new Map<string, Member>();
  for (let i = 0; i < dict.nodes.length; i += 2) {
    const [name, value] = [dict.nodes[i], dict.nodes[i + 1]];
    if (name.name !== "key" || !value) throw err(400, "validation", `data is not a property list: a <dict> has a <${name.name}> without a <key>`);
    members.set(plainText(data, name), { name, value });
  }
  return members;
}

function messageOf(data: string, value: Element): AppleFormat {
  if (value.name !== "dict") throw new Unfit("is no plural");
  const members = membersOf(data, value);
  const other = Object.keys(OTHER_RULES).find((rule) => members.has(rule));
  if (other) throw new Unfit(OTHER_RULES[other]);
  const format = members.get(FORMAT);
  if (format?.value.name !== "string") throw new Unfit(`has no ${FORMAT}`);
  const variables: AppleFormat["variables"] = new Map();
  for (const [name, { value: inner }] of members) {
    if (name === FORMAT) continue;
    const parts = inner.name === "dict" ? membersOf(data, inner) : new Map<string, Member>();
    const rule = parts.has(RULE) ? plainText(data, parts.get(RULE)!.value) : null;
    if (rule !== PLURAL) throw new Unfit(rule && OTHER_RULES[rule] ? OTHER_RULES[rule] : `has the variable ${name}, which is no plural`);
    const type = parts.get(TYPE);
    const forms = new Map([...parts].filter(([part]) => part !== RULE && part !== TYPE).map(([part, member]) => [part, plainText(data, member.value)]));
    variables.set(name, { type: type ? plainText(data, type.value) : null, forms });
  }
  return { format: plainText(data, format.value), variables };
}

export function readStringsdict(data: string): FileStrings {
  const { units } = readFile(data);
  const file: FileStrings = { entries: [], unread: [], has: (key) => units.has(key) };
  for (const [key, { text, why, note }] of units) {
    if (text === null) file.unread.push({ key, reason: why! });
    else file.entries.push({ key, text, ...(note ? { description: note } : {}) });
  }
  return file;
}

// ---------- writing ----------

type Tree = [string, string | Tree][];

export function writeStringsdict(data: string | null, task: Task): WrittenFile {
  const file = data ?? NEW_FILE;
  const { root, units } = readFile(file);
  const newline = newlineOf(file);
  const edits: Edit[] = [];
  const fresh: string[] = [];
  const first = root.nodes[0];
  const indent = (first && indentAt(file, first.start)) ?? "\t";
  const step = indent || "\t";
  let inSource: Map<string, Unit> | null = null;
  const sourceUnit = (key: string) => {
    if (!inSource) {
      try {
        inSource = task.source === null ? new Map() : readFile(task.source).units;
      } catch (e) {
        throw err(400, "validation", reasonOf(e).replace(/^data/, "source, the file of the base language,"));
      }
    }
    return inSource.get(key)?.message ?? null;
  };

  const linesOf = (tree: Tree, pad: string): string[] =>
    tree.flatMap(([name, value]) => {
      const key = `${pad}<key>${xmlText(name, newline)}</key>`;
      return typeof value === "string" ? [key, `${pad}<string>${xmlText(value, newline)}</string>`] : [key, `${pad}<dict>`, ...linesOf(value, pad + step), `${pad}</dict>`];
    });
  const inOrder = (forms: Map<string, string>) => QUANTITIES.filter((q) => forms.has(q));
  // puts members before `next`, or at the end of the dictionary
  const insert = (dict: Element, tree: Tree, next?: Element) => {
    const at = next?.start ?? dict.close;
    const before = dict.nodes[0];
    const pad = (before && indentAt(file, before.start)) ?? (indentAt(file, dict.start) ?? "") + step;
    if (dict.open === dict.end) edits.push(contentEdit(file, dict, newline + linesOf(tree, pad).join(newline) + newline + (indentAt(file, dict.start) ?? "")));
    else for (const line of linesOf(tree, pad)) edits.push(insertBefore(file, at, line.slice(pad.length), pad));
  };
  const drop = ({ name, value }: Member) => edits.push(removeLines(file, name.start, value.end, name.note, /^<[^!\/?]/));

  // The project's text as the variables of the file. The name of a number and what prints it come from the
  // file, the one of the base language, or the text itself.
  const convert = (key: string, text: string, now: AppleFormat | null): AppleFormat => {
    const near = [now, sourceUnit(key)].filter((message) => message !== null);
    const typeOf = (name: string): string => {
      for (const message of near) {
        const variable = message.variables.get(name);
        const type = variable && (variable.type || [...variable.forms.values()].map(typeIn).find(Boolean));
        if (type) return type;
      }
      return "lld";
    };
    const positionOf = (name: string) => {
      const token = now && [now.format, ...[...now.variables.values()].flatMap(({ forms }) => [...forms.values()])].join(" ").match(new RegExp(`%(\\d+\\$)#@${name}@`));
      return token ? token[1] : "";
    };
    const count = (name: string) => `%${positionOf(name)}${typeOf(name)}`;
    const base = sourceIn(task, key);
    let message = fromMessage(text, count);
    if (!message) {
      // one text for every number
      const names = [...((now ?? fromMessage(base, count))?.variables.keys() ?? [])];
      if (names.length !== 1) throw new Unfit("has no plural, and belongs into a .strings file");
      message = { format: `%#@${names[0]}@`, variables: new Map([[names[0], { type: null, forms: new Map([["other", text]]) }]]) };
    }
    if (now) {
      // the variables that the file numbers stay numbered
      const place = (part: string) => part.replace(/%#@([^@]*)@/g, (_, name: string) => `%${positionOf(name)}#@${name}@`);
      message.format = place(message.format);
      for (const variable of message.variables.values()) for (const [q, form] of variable.forms) variable.forms.set(q, place(form));
    }
    // The app gives its values in the order that the file has now, or that of the base language. Its code
    // does not change when somebody writes the text the other way round.
    message = numbered(message, now ?? sourceUnit(key) ?? fromMessage(base, count));
    for (const [name, variable] of message.variables) variable.type = typeOf(name);
    return message;
  };
  const treeOf = ({ type, forms }: { type: string | null; forms: Map<string, string> }): Tree => [
    [RULE, PLURAL],
    [TYPE, type ?? "lld"],
    ...inOrder(forms).map((q): [string, string] => [q, forms.get(q)!]),
  ];

  const inFile = new Map([...units].map(([key, { text, why }]): [string, Current] => [key, { text, why }]));
  const { leftOut, total } = mergeInto(task, inFile, {
    set(key, text) {
      const { member, message: now, why } = units.get(key)!;
      if (!now || why) throw new Unfit(why ?? "is no plural");
      const wanted = convert(key, text, now);
      const members = membersOf(file, member.value);
      // every text is made before the first edit, so that a string is changed whole or not at all
      linesOf([["", wanted.format], ...[...wanted.variables].map(([name, variable]): [string, Tree] => [name, treeOf(variable)])], "");
      const setText = (element: Element, from: string, to: string) => {
        if (from !== to) edits.push(contentEdit(file, element, xmlText(to, newline)));
      };
      setText(members.get(FORMAT)!.value, now.format, wanted.format);
      for (const [name, variable] of now.variables) {
        const forms = wanted.variables.get(name)?.forms;
        if (!forms) {
          drop(members.get(name)!);
          continue;
        }
        const { value: dict } = members.get(name)!;
        const parts = membersOf(file, dict);
        for (const [quantity, form] of variable.forms) {
          if (forms.has(quantity)) setText(parts.get(quantity)!.value, form, forms.get(quantity)!);
          else drop(parts.get(quantity)!);
        }
        for (const quantity of inOrder(forms).filter((q) => !variable.forms.has(q))) {
          const next = QUANTITIES.slice(QUANTITIES.indexOf(quantity)).find((q) => variable.forms.has(q) && forms.has(q));
          insert(dict, [[quantity, forms.get(quantity)!]], next ? parts.get(next)!.name : undefined);
        }
      }
      for (const [name, variable] of wanted.variables) if (!now.variables.has(name)) insert(member.value, [[name, treeOf(variable)]]);
    },
    remove: (key) => drop(units.get(key)!.member),
    add(key, text) {
      const { format, variables } = convert(key, text, null);
      const note = noteIn(task, key).replace(/--/g, "- -").replace(/-$/, "- ");
      const lines = linesOf([[key, [[FORMAT, format], ...[...variables].map(([name, variable]): [string, Tree] => [name, treeOf(variable)])]]], indent);
      fresh.push(...(note ? [`${indent}<!-- ${note} -->`] : []), ...lines);
    },
  });
  if (fresh.length) {
    if (root.open === root.end) edits.push(contentEdit(file, root, newline + fresh.map((line) => line + newline).join("")));
    else for (const line of fresh) edits.push(insertBefore(file, root.close, line.slice(indent.length), indent));
  }
  return { data: applyEdits(file, edits), leftOut, total };
}
