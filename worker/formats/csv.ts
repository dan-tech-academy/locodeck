// CSV files with the quoting of RFC 4180. parseCsv and serializeCsv take and give key,text, as the import
// and export have always done; readCsv and writeCsv know a column for each language, and write into the
// file that is there.
import { applyEdits, invalidFile, newlineOf } from "../mobile/shared.ts";
import type { Edit, FileStrings, WrittenFile } from "../mobile/shared.ts";
import { err } from "../util.ts";
import type { Entry } from "./json.ts";
import { MAX_CELLS, changesFor, columnsOf, headerFor, languagesIn, readTables, tooManyCells } from "./table.ts";
import type { Table } from "./table.ts";
import type { ProjectString } from "./types.ts";

export function serializeCsv(entries: Entry[]): string {
  const esc = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = entries.map((e) => `${esc(e.key)},${esc(e.text)}`);
  return `key,text\n${lines.join("\n")}\n`;
}

export function parseCsv(data: string): Entry[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    pushField();
    rows.push(row);
    row = [];
  };
  while (i < data.length) {
    const c = data[i];
    if (inQuotes) {
      if (c === '"') {
        if (data[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      pushField();
    } else if (c === "\n") {
      pushRow();
    } else if (c === "\r") {
      // skip, \n handles row end
    } else {
      field += c;
    }
    i++;
  }
  if (field !== "" || row.length > 0) pushRow();

  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  if (header[0] !== "key" || header[1] !== "text") {
    throw err(400, "validation", "CSV must start with header row: key,text");
  }
  const out: Entry[] = [];
  for (const r of rows.slice(1)) {
    if (r.length < 2 || r[0] === "") continue;
    out.push({ key: r[0], text: r[1] ?? "" });
  }
  return out;
}


// ---------- tables with several languages, and changes in place ----------

type Cell = { text: string; start: number; end: number; quoted: boolean };
type Csv = { cells: Cell[][]; delimiter: string };

const DELIMITERS = [",", ";", "\t"];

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

export const readCsv = (data: string, language: string): FileStrings => readTables([readTable(data).table], language);
export const csvLanguages = (data: string): string[] => languagesIn([readTable(data).table]);

export function writeCsv(data: string | null, strings: ProjectString[], languages: string[], base: string): WrittenFile {
  const file = data ?? `${headerFor(strings, languages, true).join(",")}\n`;
  const { cells, delimiter, table } = readTable(file);
  const newline = newlineOf(file);
  const encode = (text: string, quoted = false) => (quoted || text.includes(delimiter) || /["\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const { changes, leftOut, total } = changesFor([table], strings, languages, base, { text: () => {}, single: true });
  const [{ cells: changed, rows, width }] = changes;
  const edits: Edit[] = [];
  const before = Math.max(...(function* () { for (const row of table.rows) yield row.length; })());
  cells.forEach((row, i) => {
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
  if (lines) edits.push({ start: file.length, end: file.length, text: (/[\r\n]$/.test(file) ? "" : newline) + lines });
  return { data: applyEdits(file, edits), leftOut, total };
}
