// Excel workbooks (.xlsx) with a table of texts in one or more sheets (table.ts).
import { Unfit, applyEdits, indentAt } from "../mobile/shared.ts";
import type { Edit, FileStrings, LeftOut } from "../mobile/shared.ts";
import { NAMED, XML_LIMITS, decodeEntities, readXml } from "../mobile/xml.ts";
import type { Element } from "../mobile/xml.ts";
import { err } from "../util.ts";
import { MAX_CELLS, changesFor, columnsOf, contentsOf, headerFor, readTables, tooManyCells } from "./table.ts";
import type { Contents, Deleted, Table, TableChanges } from "./table.ts";
import type { ProjectString } from "./types.ts";
import { contentEdit, plainText, xmlText } from "./xml-text.ts";
import { openZip, writeZip } from "./zip.ts";
import type { Zip } from "./zip.ts";

// ---------- texts ----------

// Excel writes a character that XML does not have as _x0007_, and _x005F_ for the _ of a text that looks so
const unescape = (text: string) => text.replace(/_x([\da-fA-F]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
const escape = (text: string) =>
  text.replace(/_(?=x[\da-fA-F]{4}_)/g, "_x005F_").replace(/[\0-\x08\x0b-\x1f\ufffe\uffff]/g, (ch) => `_x${ch.charCodeAt(0).toString(16).padStart(4, "0").toUpperCase()}_`);

const MAX_CELL_TEXT = 32_767;
const TOO_LONG = `has more than ${MAX_CELL_TEXT.toLocaleString("en")} characters, which is what a cell of Excel holds`;
function checkText(text: string): void {
  if (text.length > MAX_CELL_TEXT) throw new Unfit(TOO_LONG);
  xmlText(escape(text), "\n");
}

const nameOf = (node: Element) => node.name.slice(node.name.indexOf(":") + 1);
const childrenOf = (node: Element | undefined, name: string) => (node?.nodes ?? []).filter((n) => nameOf(n) === name);
const attribute = (node: Element, name: string) => decodeEntities(node.attrs.get(name) ?? "", NAMED, true);

// The text of an <si> or <is>: its own, or that of its parts in one format each. What is in <rPh> tells how
// to read Japanese signs, and is not part of it.
function richText(data: string, node: Element): string {
  const texts = [...childrenOf(node, "t"), ...childrenOf(node, "r").flatMap((run) => childrenOf(run, "t"))];
  return unescape(texts.map((t) => plainText(data, t)).join(""));
}

// ---------- sheets ----------

// a cell with a text in it is up to four elements
const LIMITS = { depth: XML_LIMITS.depth, elements: 1_000_000 };
// Many cells can name one shared text, so a small file can stand for more text than anybody could read
const MAX_LENT_TEXT = 20_000_000;

type Row = { node: Element; number: number; cells: Map<number, Element> };
// `formulas` are the cells that Excel works out, by row and column
type Sheet = Table & { path: string; data: string; root: Element; body: Element; lines: Row[]; formulas: string[] };
type Workbook = { zip: Zip; sheets: Sheet[] };

const columnNumber = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
function columnName(at: number): string {
  let name = "";
  for (let n = at + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

const resolve = (target: string) => (target.startsWith("/") ? target.slice(1) : `xl/${target}`).replace(/[^\/]+\/\.\.\//g, "");

async function readWorkbook(bytes: Uint8Array): Promise<Workbook> {
  const zip = openZip(bytes);
  const [book, relations] = [await zip.text("xl/workbook.xml"), await zip.text("xl/_rels/workbook.xml.rels")];
  if (book === null || relations === null) throw err(400, "validation", "data is not a workbook of Excel (.xlsx)");
  const targets = new Map(childrenOf(readXml(relations, LIMITS).root.nodes[0], "Relationship").map((node) => [attribute(node, "Id"), { type: attribute(node, "Type"), path: resolve(attribute(node, "Target")) }]));

  const shared: string[] = [];
  const strings = [...targets.values()].find(({ type }) => type.endsWith("/sharedStrings"));
  const sharedText = strings && (await zip.text(strings.path));
  if (sharedText) for (const item of childrenOf(readXml(sharedText, LIMITS).root.nodes[0], "si")) shared.push(richText(sharedText, item));

  const sheets: Sheet[] = [];
  const left = { cells: MAX_CELLS, lent: MAX_LENT_TEXT };
  for (const list of childrenOf(readXml(book, LIMITS).root.nodes[0], "sheets")) {
    for (const node of childrenOf(list, "sheet")) {
      const id = [...node.attrs].find(([name]) => name.endsWith(":id"))?.[1] ?? "";
      const target = targets.get(id);
      const data = target?.type.endsWith("/worksheet") ? await zip.text(target.path) : null;
      if (!target || data === null) continue;
      const root = readXml(data, LIMITS).root.nodes[0];
      const [body] = childrenOf(root, "sheetData");
      if (!body) continue;
      const sheet = readSheet(target.path, data, root, body, shared, left);
      if (columnsOf(sheet.rows[0])) sheets.push(sheet);
    }
  }
  if (!sheets.length) throw err(400, "validation", "data has no sheet with the names of its columns in the first row: key, then one for each language, such as en and vi");
  return { zip, sheets };
}

function readSheet(path: string, data: string, root: Element, body: Element, shared: string[], left: { cells: number; lent: number }): Sheet {
  const rows: string[][] = [];
  const odd = new Map<string, string>();
  const lines: Row[] = [];
  const formulas: string[] = [];
  let number = 0;
  for (const node of childrenOf(body, "row")) {
    number = Number(node.attrs.get("r")) || number + 1;
    const cells = new Map<number, Element>();
    const texts: string[] = [];
    let at = -1;
    for (const cell of childrenOf(node, "c")) {
      if (--left.cells < 0) throw tooManyCells();
      const letters = /^[A-Z]{1,3}/.exec(cell.attrs.get("r") ?? "")?.[0];
      at = letters ? columnNumber(letters) : at + 1;
      cells.set(at, cell);
      const type = cell.attrs.get("t");
      const [value] = childrenOf(cell, "v");
      const isFormula = childrenOf(cell, "f").length > 0;
      let text = "";
      if (type === "inlineStr") text = childrenOf(cell, "is").map((node) => richText(data, node)).join("");
      else if (value) {
        text = plainText(data, value);
        if (type === "s") {
          text = shared[Number(text)] ?? "";
          left.lent -= text.length <= MAX_CELL_TEXT ? text.length : 0;
          if (left.lent < 0) throw err(413, "too_large", `data has cells with more than ${MAX_LENT_TEXT.toLocaleString("en")} characters of text. Split the workbook into several files`);
        }
        else if (type === "b") text = text === "1" ? "TRUE" : "FALSE";
        else if (type === "str") text = unescape(text);
      }
      if (type === "e") odd.set(`${rows.length},${at}`, `has the error ${text} in its cell`);
      else if (text.length > MAX_CELL_TEXT) odd.set(`${rows.length},${at}`, TOO_LONG);
      else if (text) texts[at] = text;
      // a formula stays what it is: its text can be read, and only Excel can change it
      if (isFormula && type !== "e") formulas.push(`${rows.length},${at}`);
    }
    // blank rows above the header are passed over
    if (!rows.length && !texts.some((text) => text?.trim())) continue;
    lines.push({ node, number, cells });
    rows.push(texts);
  }
  return { path, data, root, body, rows, odd, lines, formulas };
}

export const readXlsx = async (data: Uint8Array, language: string): Promise<FileStrings> => readTables((await readWorkbook(data)).sheets, language);
export const xlsxContents = async (data: Uint8Array): Promise<Contents> => contentsOf((await readWorkbook(data)).sheets);

// ---------- writing ----------

const cellTree = (prefix: string, ref: string, style: string | null, text: string) =>
  `<${prefix}c r="${ref}"${style ? ` s="${style}"` : ""} t="inlineStr"><${prefix}is><${prefix}t xml:space="preserve">${xmlText(escape(text), "\n")}</${prefix}t></${prefix}is></${prefix}c>`;

function editSheet({ data, root, body, lines }: Sheet, { cells: changed, rows, gone, width }: TableChanges): string {
  const edits: Edit[] = [];
  const prefix = body.name.slice(0, body.name.indexOf(":") + 1);
  const styleOf = (cell: Element | undefined) => cell?.attrs.get("s") ?? null;
  // a new cell looks as the one before it in the row, and a new row as the last one
  const near = (cells: Map<number, Element>, at: number) => styleOf(cells.get(at) ?? cells.get(Math.max(-1, ...[...cells.keys()].filter((n) => n < at))));

  for (const [index, texts] of changed) {
    const { node, number, cells } = lines[index];
    const news: [number, string][] = [];
    for (const [at, text] of texts) {
      const cell = cells.get(at);
      if (!cell) news.push([at, cellTree(prefix, `${columnName(at)}${number}`, near(cells, at), text)]);
      else {
        const ref = attribute(cell, "r") || `${columnName(at)}${number}`;
        const style = styleOf(cell);
        edits.push({ start: cell.start, end: cell.end, text: text ? cellTree(prefix, ref, style, text) : `<${prefix}c r="${ref}"${style ? ` s="${style}"` : ""}/>` });
      }
    }
    if (!news.length) continue;
    news.sort(([a], [b]) => a - b);
    if (node.open === node.end) {
      edits.push(contentEdit(data, node, news.map(([, cell]) => cell).join("")));
      continue;
    }
    for (const [at, cell] of news) {
      const next = [...cells].find(([n]) => n > at)?.[1];
      edits.push({ start: next?.start ?? node.close, end: next?.start ?? node.close, text: cell });
    }
    // which columns the row has, as a hint that is wrong now
    const spans = /\s+spans="[^"]*"/.exec(data.slice(node.start, node.open));
    if (spans) edits.push({ start: node.start + spans.index, end: node.start + spans.index + spans[0].length, text: "" });
  }

  // the row stays empty, as others can be named by their numbers in the file
  for (const index of gone) edits.push({ start: lines[index].node.start, end: lines[index].node.end, text: "" });

  const last = lines[lines.length - 1];
  const fresh = rows.map((row, i) => {
    const number = last.number + 1 + i;
    const style = (at: number) => (lines.length > 1 ? styleOf(last.cells.get(at)) : null);
    const cells = row.flatMap((text, at) => (text ? [cellTree(prefix, `${columnName(at)}${number}`, style(at), text)] : []));
    return `<${prefix}row r="${number}">${cells.join("")}</${prefix}row>`;
  });
  if (fresh.length) {
    const indent = indentAt(data, last.node.start);
    edits.push({ start: last.node.end, end: last.node.end, text: fresh.map((row) => (indent ? `\n${indent}` : "") + row).join("") });
  }
  const [dimension] = childrenOf(root, "dimension");
  const range = /ref="([A-Z]+\d+):?[^"]*"/.exec(dimension ? data.slice(dimension.start, dimension.open) : "");
  if (range && dimension) {
    const at = dimension.start + range.index;
    edits.push({ start: at, end: at + range[0].length, text: `ref="${range[1]}:${columnName(Math.max(width, 1) - 1)}${last.number + rows.length}"` });
  }
  return applyEdits(data, edits);
}

export async function writeXlsx(data: Uint8Array | null, strings: ProjectString[], languages: string[], base: string, unnamed: string, deleted: Deleted = []): Promise<{ data: Uint8Array; leftOut: LeftOut[]; total: number }> {
  if (!data?.length) {
    const header = headerFor(strings, languages);
    const { changes, leftOut, total } = changesFor([{ rows: [header] }], strings, languages, base, unnamed, deleted, checkText);
    return { data: await newWorkbook(header, changes[0].rows), leftOut, total };
  }
  const { zip, sheets } = await readWorkbook(data);
  for (const { odd, formulas } of sheets) for (const cell of formulas) odd!.set(cell, "is worked out by a formula in the file");
  const { changes, leftOut, total } = changesFor(sheets, strings, languages, base, unnamed, deleted, checkText);
  const texts = new Map<string, string>();
  sheets.forEach((sheet, i) => {
    if (changes[i].cells.size || changes[i].rows.length || changes[i].gone.size) texts.set(sheet.path, editSheet(sheet, changes[i]));
  });
  return { data: texts.size ? await zip.replace(texts) : data, leftOut, total };
}

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function newWorkbook(header: string[], rows: string[][]): Promise<Uint8Array> {
  // The second style is a text, whatever it looks like: "=1+1" or 007 stay so when a person edits them.
  // The third is that in bold, for the names of the columns, which stay in sight.
  const rowTree = (row: string[], i: number) => `<row r="${i + 1}">${Array.from({ length: header.length }, (_, at) => (row[at] ? cellTree("", `${columnName(at)}${i + 1}`, i ? "1" : "2", row[at]) : `<c r="${columnName(at)}${i + 1}" s="1"/>`)).join("")}</row>`;
  const files: [string, string][] = [
    [
      "[Content_Types].xml",
      `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${TYPE}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/></Types>`,
    ],
    ["_rels/.rels", `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<workbook xmlns="${MAIN}" xmlns:r="${RELATIONS}"><sheets><sheet name="Translations" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${RELATIONS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${RELATIONS}/styles" Target="styles.xml"/></Relationships>`,
    ],
    [
      "xl/styles.xml",
      `<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    ],
    [
      "xl/worksheets/sheet1.xml",
      `<worksheet xmlns="${MAIN}"><dimension ref="A1:${columnName(header.length - 1)}${rows.length + 1}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${header.length}" width="40" customWidth="1"/></cols><sheetData>${[header, ...rows].map(rowTree).join("")}</sheetData></worksheet>`,
    ],
  ];
  return writeZip(new Map(files.map(([name, text]) => [name, XML + text])));
}
