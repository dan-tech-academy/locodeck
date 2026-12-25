// Tables of texts, which CSV files and Excel workbooks hold: a row for each string, and in the first row
// the names of the columns: key, namespace, description, and a language tag for each language. A file of
// one language can call its column "text" instead.
import { Unfit, asDescription, reasonOf, refusal } from "../mobile/shared.ts";
import type { FileEntry, FileStrings, LeftOut } from "../mobile/shared.ts";
import { err } from "../util.ts";
import { plainTag } from "./types.ts";
import type { ProjectString } from "./types.ts";

// More cells than this are no table of texts, and each costs memory
export const MAX_CELLS = 500_000;
export const tooManyCells = () => err(400, "validation", `data has more than ${MAX_CELLS.toLocaleString("en")} cells. Split it into several files`);

export type Table = {
  // rows can have gaps, and be shorter than the first
  rows: string[][];
  // why a cell has no text to take, by row and column
  odd?: Map<string, string>;
};

const NAMES = ["key", "namespace", "description", "text"] as const;
type Columns = Record<(typeof NAMES)[number], number> & { languages: Map<string, { tag: string; at: number }>; width: number };

const TAG = /^[a-z]{2,3}(?:[-_][a-z\d]{2,8})*$/i;

export function columnsOf(header: string[] | undefined): Columns | null {
  const columns: Columns = { key: -1, namespace: -1, description: -1, text: -1, languages: new Map(), width: header?.length ?? 0 };
  header?.forEach((cell, at) => {
    const tag = cell.trim();
    const name = NAMES.find((n) => n === tag.toLowerCase());
    if (name) {
      if (columns[name] < 0) columns[name] = at;
    } else if (TAG.test(tag) && !columns.languages.has(plainTag(tag))) columns.languages.set(plainTag(tag), { tag, at });
  });
  return columns.key < 0 ? null : columns;
}

const languagesIn = (tables: Table[]): string[] => {
  const all = new Map(tables.flatMap(({ rows }) => [...(columnsOf(rows[0])?.languages ?? [])]));
  return [...all.values()].map(({ tag }) => tag);
};

const idOf = (key: string, namespace: string | undefined) => JSON.stringify([namespace || "default", key]);
const cellOf = (row: string[], at: number) => (at < 0 ? "" : row[at] ?? "");

// What a file says before anybody has chosen a language: the tags of those it has, and how many strings
export type Contents = { languages: string[]; total: number };

export function contentsOf(tables: Table[]): Contents {
  const all = new Set<string>();
  for (const { rows } of tables) {
    const { key, namespace } = columnsOf(rows[0])!;
    rows.forEach((row, i) => i && cellOf(row, key) && all.add(idOf(cellOf(row, key), cellOf(row, namespace).trim())));
  }
  return { languages: languagesIn(tables), total: all.size };
}

const AGAIN = "is in more than one row, and the last one counts";

// The strings in one language. The texts are as they stand: whether a project can take them is for index.ts.
export function readTables(tables: Table[], language: string): FileStrings {
  const keys = new Set<string>();
  const entries = new Map<string, FileEntry>();
  const reasons = new Map<string, FileStrings["unread"][number]>();
  let found = !tables.length;
  for (const { rows, odd } of tables) {
    const columns = columnsOf(rows[0])!;
    const own = columns.languages.get(plainTag(language));
    const at = own?.at ?? columns.text;
    if (at < 0) continue;
    found = true;
    rows.forEach((row, i) => {
      const key = cellOf(row, columns.key);
      if (!i || !key || row.every((cell) => !cell?.trim())) return;
      const namespace = cellOf(row, columns.namespace).trim();
      // a row that names no namespace is in the one that the import names
      const id = JSON.stringify([namespace, key]);
      const description = asDescription(cellOf(row, columns.description));
      // an empty cell under "text" clears a text, as key,text files have always done
      const why = odd?.get(`${i},${at}`) ?? (row[at] === undefined || (own && !row[at]) ? "is not translated" : null);
      const reason = why ?? (entries.has(id) || reasons.has(id) ? AGAIN : null);
      keys.add(key);
      if (reason) reasons.set(id, { key, reason });
      if (why) entries.delete(id);
      else entries.set(id, { key, text: row[at], ...(namespace ? { namespace } : {}), ...(description ? { description } : {}) });
    });
  }
  if (!found) throw err(400, "validation", `data has no column for ${language}. Its columns with texts are: ${languagesIn(tables).join(", ") || "none"}`);
  return { entries: [...entries.values()], unread: [...reasons.values()], has: (key) => keys.has(key) };
}

// ---------- writing ----------

// What to change in a table: cells of the rows that are there, by row and column, rows for its end, and the
// rows of strings that were deleted.
export type TableChanges = { cells: Map<number, Map<number, string>>; rows: string[][]; gone: Set<number>; width: number };

// What was deleted in the project, by its name and namespace
export type Deleted = readonly { key: string; namespace: string }[];

const hasNamespace = ({ namespace }: ProjectString) => Boolean(namespace) && namespace !== "default";

export function headerFor(strings: ProjectString[], languages: string[]): string[] {
  const texts = strings.filter((s) => languages.some((language) => s.texts[language]));
  return ["key", ...(texts.some(hasNamespace) ? ["namespace"] : []), ...(texts.some((s) => asDescription(s.description)) ? ["description"] : []), ...languages];
}

// The changes that put the project's texts into some tables. Strings that are new go into the first one.
// `unnamed` is the namespace of a row that names none. `checkText` throws an Unfit for a text that no cell
// can hold.
export function changesFor(
  tables: Table[],
  strings: ProjectString[],
  languages: string[],
  base: string,
  unnamed: string,
  deleted: Deleted,
  checkText: (text: string) => void = () => {},
): { changes: TableChanges[]; leftOut: LeftOut[]; total: number } {
  const leftOut: LeftOut[] = [];
  let total = 0;
  const all = tables.map(({ rows, odd }) => ({ rows, odd, columns: columnsOf(rows[0])!, changes: { cells: new Map(), rows: [], gone: new Set(), width: 0 } as TableChanges }));
  const places = new Map<string, { table: (typeof all)[number]; row: number }>();
  const gone = new Set(deleted.map(({ key, namespace }) => idOf(key, namespace)));
  for (const { key, namespace } of strings) gone.delete(idOf(key, namespace));
  for (const table of all) {
    table.changes.width = Math.max(table.columns.width, ...(function* () { for (const row of table.rows) yield row.length; })());
    table.rows.forEach((row, i) => {
      // of two rows the last one counts, as it does for the reader
      if (!i) return;
      const id = idOf(cellOf(row, table.columns.key), cellOf(row, table.columns.namespace).trim() || unnamed);
      if (gone.has(id)) table.changes.gone.add(i);
      else places.set(id, { table, row: i });
    });
  }
  const set = (table: (typeof all)[number], row: number, at: number, text: string) => {
    if (!table.changes.cells.has(row)) table.changes.cells.set(row, new Map());
    table.changes.cells.get(row)!.set(at, text);
  };
  // the column of a language, which can be a new one
  const columnFor = ({ columns, changes, ...table }: (typeof all)[number], language: string): number => {
    const own = columns.languages.get(plainTag(language))?.at;
    if (own !== undefined) return own;
    if (columns.text >= 0 && languages.length === 1) return columns.text;
    const at = changes.width++;
    columns.languages.set(plainTag(language), { tag: language, at });
    set({ columns, changes, ...table }, 0, at, language);
    return at;
  };

  for (const string of strings) {
    const { key, texts } = string;
    const wanted = languages.filter((language) => texts[language]);
    const leave = (language: string, e: unknown) => leftOut.push({ key, language, reason: reasonOf(e) });
    const fits = (language: string): boolean => {
      try {
        checkText(texts[language]);
        return true;
      } catch (e) {
        leave(language, e);
        return false;
      }
    };
    const target = places.get(idOf(key, string.namespace)) ?? null;
    if (!target) {
      const [table] = all;
      try {
        checkText(key);
        if ((string.namespace || "default") !== unnamed && table.columns.namespace < 0) throw new Unfit(`is in the namespace ${string.namespace}, and the file has no column for that`);
      } catch (e) {
        for (const language of wanted) leave(language, e);
        continue;
      }
      const fitting = wanted.filter(fits);
      if (!fitting.length) continue;
      const row: string[] = [];
      row[table.columns.key] = key;
      if (table.columns.namespace >= 0) row[table.columns.namespace] = string.namespace || "default";
      if (table.columns.description >= 0) row[table.columns.description] = asDescription(string.description);
      for (const language of fitting) row[columnFor(table, language)] = texts[language];
      table.changes.rows.push(row);
      total += fitting.length;
      continue;
    }
    const { table, row } = target;
    const now = table.rows[row];
    const note = asDescription(string.description);
    if (note && table.columns.description >= 0 && asDescription(cellOf(now, table.columns.description)) !== note) set(table, row, table.columns.description, note);
    for (const language of languages) {
      const text = texts[language];
      if (!text) {
        const at = table.columns.languages.get(plainTag(language))?.at ?? (languages.length === 1 ? table.columns.text : -1);
        if (language !== base && cellOf(now, at) && !table.odd?.has(`${row},${at}`) && !refusal(key, cellOf(now, at))) set(table, row, at, "");
        continue;
      }
      if (!fits(language)) continue;
      const at = columnFor(table, language);
      const why = table.odd?.get(`${row},${at}`);
      if (cellOf(now, at) !== text) {
        if (why) {
          leave(language, new Unfit(why));
          continue;
        }
        set(table, row, at, text);
      }
      total++;
    }
  }
  return { changes: all.map(({ changes }) => changes), leftOut, total };
}
