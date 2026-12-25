// CSV files with the quoting of RFC 4180: key,text for one language, or a column for each (table.ts).
import { applyEdits, invalidFile, newlineOf } from "../mobile/shared.ts";
import type { Edit, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { err } from "../util.ts";
import { MAX_CELLS, changesFor, columnsOf, contentsOf, headerFor, readTables, tooManyCells } from "./table.ts";
import type { Contents, Deleted, Table } from "./table.ts";
import type { ProjectString } from "./types.ts";

type Cell = { text: string; start: number; end: number; quoted: boolean };
type Csv = { cells: Cell[][]; delimiter: string };

const DELIMITERS = [",", ";", "\t"];

// Every new row is as wide as the file, so a file of empty columns could grow without end
const MAX_WRITTEN = 5_000_000;

// Excel writes ; instead of , in countries that write 1,5 for one and a half. The header tells.
function delimiterOf(data: string): string {
  const header = data.slice(0, 10_000).replace(/"(?:[^"]|"")*"/g, "").split(/[\r\n]/, 1)[0];
  const first = [...header].find((ch) => DELIMITERS.includes(ch));
  return first ?? ",";
}

function readCells(data: string): Csv {
  const delimiter = delimiterOf(data);
  const cells: Cell[][] = [];
  let row: Cell[] = [];
  let count = 0;
  let at = data[0] === "\uFEFF" ? 1 : 0;
  while (at < data.length || row.length) {
    if (++count > MAX_CELLS) throw tooManyCells();
    const start = at;
    let text = "";
    const quoted = data[at] === '"';
    if (quoted) {
      for (let from = at + 1; ; ) {
        const quote = data.indexOf('"', from);
        if (quote < 0) throw invalidFile("a valid CSV file: a quote is never closed", data, start);
        text += data.slice(from, quote);
        at = quote + 1;
        if (data[at] !== '"') break;
        text += '"';
        from = at + 1;
      }
    }
    const rest = at;
    while (at < data.length && data[at] !== delimiter && data[at] !== "\n" && data[at] !== "\r") at++;
    text += data.slice(rest, at);
    row.push({ text, start, end: at, quoted });
    if (data[at] === delimiter) {
      at++;
      // a delimiter at the end of the file has an empty cell behind it
      if (at < data.length) continue;
      row.push({ text: "", start: at, end: at, quoted: false });
    }
    cells.push(row);
    row = [];
    at += data.startsWith("\r\n", at) ? 2 : 1;
  }
  return { cells, delimiter };
}

const isBlank = (row: Cell[]) => row.every(({ text }) => !text.trim());

function readTable(data: string): Csv & { table: Table } {
  const { cells, delimiter } = readCells(data);
  while (cells.length && isBlank(cells[0])) cells.shift();
  const table: Table = { rows: cells.map((row) => row.map(({ text }) => text)) };
  if (!columnsOf(table.rows[0])) throw err(400, "validation", "data must start with a row that names its columns: key,text or key,description,en,vi");
  return { cells, delimiter, table };
}

// a blank file is one without strings
const tablesOf = (data: string): Table[] => (data.replace("\uFEFF", "").trim() ? [readTable(data).table] : []);
export const readCsv = (data: string, language: string): FileStrings => readTables(tablesOf(data), language);
export const csvContents = (data: string): Contents => contentsOf(tablesOf(data));

export function writeCsv(data: string | null, strings: ProjectString[], languages: string[], base: string, unnamed: string, deleted: Deleted = []): WrittenFile {
  const file = data ?? `${headerFor(strings, languages).join(",")}\n`;
  const { cells, delimiter, table } = readTable(file);
  const newline = newlineOf(file);
  const encode = (text: string, quoted = false) => (quoted || text.includes(delimiter) || /["\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const { changes, leftOut, total } = changesFor([table], strings, languages, base, unnamed, deleted);
  const [{ cells: changed, rows, gone, width }] = changes;
  const edits: Edit[] = [];
  const before = Math.max(...(function* () { for (const row of table.rows) yield row.length; })());
  if (rows.length * width + cells.length * (width - before) > MAX_WRITTEN) {
    throw err(413, "too_large", `The file would have more than ${MAX_WRITTEN.toLocaleString("en")} cells. Take out its empty columns, or export fewer strings`);
  }
  cells.forEach((row, i) => {
    if (gone.has(i)) {
      edits.push({ start: row[0].start, end: cells[i + 1]?.[0].start ?? file.length, text: "" });
      return;
    }
    const texts = changed.get(i);
    // a row gets every cell up to the new columns, so that all are of one length
    const more = width > before && !isBlank(row) ? Array.from({ length: width - row.length }, (_, k) => texts?.get(row.length + k) ?? "") : [];
    for (const [at, text] of texts ?? []) {
      const cell = row[at];
      if (cell) edits.push({ start: cell.start, end: cell.end, text: encode(text, cell.quoted) });
      else if (width === before) more[at - row.length] = text;
    }
    const { end } = row[row.length - 1];
    if (more.length) edits.push({ start: end, end, text: Array.from(more, (text) => delimiter + encode(text ?? "")).join("") });
  });
  const lines = rows.map((row) => Array.from({ length: width }, (_, i) => encode(row[i] ?? "")).join(delimiter) + newline).join("");
  if (lines) edits.push({ start: file.length, end: file.length, text: (/[\r\n]$/.test(file) || gone.has(cells.length - 1) ? "" : newline) + lines });
  return { data: applyEdits(file, edits), leftOut, total };
}

// The texts of one language in a new file, as key,text. A string stands in it once for each namespace it is in.
export const writeKeyText = (strings: ProjectString[], language: string, base: string): WrittenFile =>
  writeCsv("key,text\n", strings.map(({ key, texts }) => ({ key, texts })), [language], base, "default");
