// .NET resource files (.resx): XML with a <data> for each string. Those with a type are images, sizes and
// the like, which are for the designer of a form.
import { Unfit, applyEdits, asDescription, indentAt, insertBefore, newlineOf, refusal, removeLines } from "../mobile/shared.ts";
import type { Edit, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { err } from "../util.ts";
import { NAMED, XML_LIMITS, decodeEntities, readXml } from "../mobile/xml.ts";
import type { Element } from "../mobile/xml.ts";
import { mergeInto } from "./merge.ts";
import { noteIn } from "./types.ts";
import type { Task } from "./types.ts";
import { NOT_XML, contentEdit, plainText, xmlAttribute, xmlText } from "./xml-text.ts";

type Unit = { key: string; node: Element; value: Element | undefined; comment: Element | undefined; text: string; about: string };

const NEW_FILE = `<?xml version="1.0" encoding="utf-8"?>
<root>
  <resheader name="resmimetype">
    <value>text/microsoft-resx</value>
  </resheader>
  <resheader name="version">
    <value>2.0</value>
  </resheader>
  <resheader name="reader">
    <value>System.Resources.ResXResourceReader, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value>
  </resheader>
  <resheader name="writer">
    <value>System.Resources.ResXResourceWriter, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value>
  </resheader>
</root>
`;

function readUnits(data: string): { root: Element; units: Map<string, Unit>; others: Set<string> } {
  const root = readXml(data, XML_LIMITS).root.nodes[0];
  if (root?.name !== "root") throw err(400, "validation", "data is not a .resx file: it has no <root>");
  const units = new Map<string, Unit>();
  const others = new Set<string>();
  for (const node of root.nodes) {
    if (node.name !== "data") continue;
    const key = decodeEntities(node.attrs.get("name") ?? "", NAMED, true);
    const type = node.attrs.get("type");
    if (node.attrs.has("mimetype") || (type && !type.startsWith("System.String")) || key.startsWith(">>")) {
      others.add(key);
      continue;
    }
    const child = (name: string) => node.nodes.find((n) => n.name === name);
    const value = child("value");
    const comment = child("comment");
    units.set(key, { key, node, value, comment, text: plainText(data, value), about: asDescription(plainText(data, comment)) });
  }
  return { root, units, others };
}

export function readResx(data: string): FileStrings {
  const { units, others } = readUnits(data);
  const file: FileStrings = { entries: [], unread: [], has: (key) => units.has(key) || others.has(key) };
  for (const { key, text, about } of units.values()) {
    const reason = key ? refusal(key, text) : "has no name";
    if (reason) file.unread.push({ key, reason });
    else file.entries.push({ key, text, ...(about ? { description: about } : {}) });
  }
  return file;
}

export function writeResx(data: string | null, task: Task): WrittenFile {
  const file = data ?? NEW_FILE;
  const { root, units, others } = readUnits(file);
  const newline = newlineOf(file);
  const edits: Edit[] = [];
  const first = root.nodes[0];
  const indent = (first && indentAt(file, first.start)) ?? "  ";
  const step = indent || "  ";
  const fresh: string[] = [];
  const isBase = task.language === task.base;

  // puts a text into an element, which can be <value />
  const fill = (node: Element, content: string) => edits.push(contentEdit(file, node, content));

  const { leftOut, total } = mergeInto(task, new Map([...units].map(([key, { text }]) => [key, { text }])), {
    set(key, text) {
      const { node, value } = units.get(key)!;
      const content = xmlText(text, newline);
      if (value) fill(value, content);
      else if (node.open === node.end) fill(node, `${newline}${indent}${step}<value>${content}</value>${newline}${indent}`);
      else edits.push(insertBefore(file, node.nodes[0]?.start ?? node.close, `<value>${content}</value>`, indent + step));
    },
    remove(key) {
      const { node } = units.get(key)!;
      edits.push(removeLines(file, node.start, node.end, node.note, /^<[^!\/?]/));
    },
    add(key, text) {
      if (others.has(key)) throw new Unfit("is not a text in the file");
      const note = noteIn(task, key);
      const lines = [`<data name="${xmlAttribute(key)}" xml:space="preserve">`, `${step}<value>${xmlText(text, newline)}</value>`, ...(note ? [`${step}<comment>${xmlText(note, newline)}</comment>`] : []), "</data>"];
      fresh.push(lines.join(newline + indent));
    },
  });
  // The file of the base language is where the comments are for translators to read. In another one, a
  // comment is somebody's own.
  if (isBase) {
    for (const [key, { node, value, comment, about }] of units) {
      const note = noteIn(task, key);
      if (!note || note === about || NOT_XML.test(note)) continue;
      const content = xmlText(note, newline);
      if (comment) fill(comment, content);
      else if (value) edits.push({ start: value.end, end: value.end, text: `${newline}${indentAt(file, value.start) ?? indent + step}<comment>${content}</comment>` });
      else if (node.nodes.length) edits.push(insertBefore(file, node.close, `<comment>${content}</comment>`, indent + step));
    }
  }
  if (fresh.length) {
    if (root.open === root.end) edits.push({ start: file.lastIndexOf("/", root.end), end: root.end, text: `>${newline}${fresh.map((item) => indent + item + newline).join("")}</root>` });
    else for (const item of fresh) edits.push(insertBefore(file, root.close, item, indent));
  }
  return { data: applyEdits(file, edits), leftOut, total };
}
