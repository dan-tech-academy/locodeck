// gettext's PO files, with their contexts, plurals and notes.
import { Unfit, applyEdits, asDescription, hasCases, invalidFile, newlineOf, reasonOf, refusal } from "../mobile/shared.ts";
import type { Edit, FileEntry, FileStrings, LeftOut, WrittenFile } from "../mobile/shared.ts";
import { err } from "../util.ts";
import { formsFor, headerOf, messageOf, readRule, ruleOf } from "./plural-forms.ts";
import type { PluralRule } from "./plural-forms.ts";
import { leavesFile, noteIn, sourceIn, textIn } from "./types.ts";
import type { Task } from "./types.ts";

// ---------- texts ----------

const ESCAPES: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
const unescape = (s: string) =>
  s.replace(/\\(?:([0-7]{1,3})|x([\da-fA-F]{1,2})|([^]))/g, (_, octal?: string, hex?: string, ch?: string) =>
    ch !== undefined ? ESCAPES[ch] ?? ch : String.fromCharCode(octal ? parseInt(octal, 8) & 0xff : parseInt(hex!, 16)),
  );
const escape = (s: string) =>
  s
    .replace(/[\\"]/g, "\\$&")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "\\r")
    .replace(/[\0-\x1f\x7f]/g, (ch) => `\\${ch.charCodeAt(0).toString(8).padStart(3, "0")}`);

// Stands in a key between the context of an entry and its msgid. gettext itself joins them with U+0004,
// which cannot stand in XML and shows as nothing; this is the sign for it.
const CONTEXT_END = "\u2404";

// ---------- the entries of a file ----------

type Literal = { text: string; start: number; end: number; lines: number };
type PoEntry = {
  // from its first comment to the end of its last line
  start: number;
  end: number;
  msgctxt?: Literal;
  msgid?: Literal;
  plural?: Literal;
  // msgstr is the form 0
  texts: Map<number, Literal>;
  fuzzy: { start: number; end: number } | null;
  isPython: boolean;
  notes: string[];
};

const WORD = /^(msgctxt|msgid_plural|msgid|msgstr(?:\[(\d{1,3})\])?|domain)?[ \t]*("[^]*)$/;
const STRING = /^"[^"\\]*(?:\\[^][^"\\]*)*"$/;

const MAX_ENTRIES = 100_000;
const MAX_TEXT = 1_000_000;

function readEntries(data: string): PoEntry[] {
  const entries: PoEntry[] = [];
  const fresh = (): PoEntry => ({ start: -1, end: 0, texts: new Map(), fuzzy: null, isPython: false, notes: [] });
  // the comments above an entry come before it, blank line or not
  let ahead = fresh();
  let entry = fresh();
  let current: Literal | null = null;
  const finish = () => {
    if (entries.length === MAX_ENTRIES) throw err(400, "validation", `data has more than ${MAX_ENTRIES.toLocaleString("en")} strings. Split it into several files`);
    if (entry.msgid) entries.push(entry);
  };
  for (let at = data[0] === "\uFEFF" ? 1 : 0; at < data.length; ) {
    let next = data.indexOf("\n", at);
    if (next < 0) next = data.length;
    const start = at;
    const raw = data.slice(start, next);
    const line = raw.trim();
    at = next + 1;
    if (!line) continue;
    if (line.startsWith("#")) {
      current = null;
      // #~ is an entry no longer in use, and the comments above go with it
      if (line.startsWith("#~")) {
        ahead = fresh();
        continue;
      }
      if (ahead.start < 0) ahead.start = start;
      if (line.startsWith("#.")) ahead.notes.push(line.slice(2).trim());
      if (line.startsWith("#,")) {
        const flags = line.slice(2).split(",").map((flag) => flag.trim());
        if (flags.includes("fuzzy")) ahead.fuzzy = { start, end: Math.min(at, data.length) };
        ahead.isPython ||= flags.includes("python-format");
      }
      continue;
    }
    const m = WORD.exec(line);
    const literal = m?.[3];
    if (!m || !literal || !STRING.test(literal) || (!m[1] && !current)) throw invalidFile("a valid PO file", data, start);
    const word = m[1];
    const begin = start + raw.indexOf('"');
    const end = begin + literal.length;
    const text = unescape(literal.slice(1, -1));
    if (!word) {
      if (current!.text.length > MAX_TEXT) throw invalidFile("a PO file of texts: a string is too long", data, start);
      current!.text += text;
      current!.end = end;
      current!.lines++;
      entry.end = end;
      continue;
    }
    current = { text, start: begin, end, lines: 1 };
    // an entry starts with its context, or with its msgid when it has none
    if (word === "msgctxt" || (word === "msgid" && (entry.msgid || !entry.msgctxt))) {
      finish();
      entry = ahead.start < 0 ? { ...ahead, start } : ahead;
      ahead = fresh();
    }
    entry.end = end;
    if (word === "msgctxt") entry.msgctxt = current;
    else if (word === "msgid") entry.msgid = current;
    else if (word === "msgid_plural") entry.plural = current;
    else if (word !== "domain") entry.texts.set(Number(m[2] ?? 0), current);
  }
  finish();
  return entries;
}

// an empty context is one too, and the header has none
const keyOf = ({ msgctxt, msgid }: PoEntry): string => (msgctxt ? msgctxt.text + CONTEXT_END + msgid!.text : msgid!.text);
const isPlural = (entry: PoEntry) => entry.plural !== undefined || entry.texts.size > 1;

const FUZZY = "is marked fuzzy";

// Up to 0.4.1 the key of an entry with a context was its msgid alone, and a project can still have its
// translations there. The file does not lack that key, or `push --prune` would delete them.
function hasIn(all: PoEntry[]): (key: string) => boolean {
  const keys = new Set(all.flatMap((entry) => (entry.msgctxt ? [keyOf(entry), entry.msgid!.text] : [keyOf(entry)])));
  return (key) => key !== "" && keys.has(key);
}

function idOf(key: string, newline: string): string {
  const end = key.indexOf(CONTEXT_END);
  return `${end < 0 ? "" : `msgctxt "${escape(key.slice(0, end))}"${newline}`}msgid "${escape(key.slice(end + 1))}"`;
}

// ---------- reading ----------

const GERMANIC = readRule("nplurals=2; plural=(n != 1);");

// The rule for the plurals of a file. One without a header has the forms that its language has, or, as
// gettext takes it, those of English.
function ruleFor(all: PoEntry[], language: string): (forms: number) => PluralRule {
  const header = all.find((entry) => keyOf(entry) === "")?.texts.get(0)?.text ?? "";
  const line = /^Plural-Forms:(.*)$/im.exec(header)?.[1].trim();
  // a template has "nplurals=INTEGER; plural=EXPRESSION;"
  if (line && !line.includes("INTEGER")) {
    let rule: PluralRule | null = null;
    return () => (rule ??= readRule(line));
  }
  const own = ruleOf(language);
  return (forms) => {
    if (forms === own.count) return own;
    if (forms === GERMANIC.count) return GERMANIC;
    throw new Unfit("has plural forms, and the file has no Plural-Forms that tell which is for which number");
  };
}

// A msgid that is the name of a string, home.title, is no text to show. Others are the text in the
// language of the code, which is what gettext shows for an entry without a msgstr.
const isName = (msgid: string) => /^[\w-]+(?:[._:/][\w-]+)+$/.test(msgid);

// What prints the number in a text: %d, %(count)d of Python, or a name in braces
const NUMBER = /%\(\w+\)[di]|%(?:\d{1,2}\$)?l{0,2}[diu]|\{\w*\}/g;
// what stands for it while a message is put together, in which a # is only a character
const COUNT = "\uE000";

// Whether the number of a plural is the %d in its texts, which every other format can print too. One with
// a name keeps that, since the code asks for it, and so does a text that prints several numbers. Where the
// msgid_plural prints none, as when it is only a name, its translations tell.
function countsByD(entry: PoEntry, forms: string[]): boolean {
  if (!entry.plural) return false;
  const printed = entry.plural.text.match(NUMBER) ?? new Set(forms.flatMap((form) => form.match(NUMBER) ?? []));
  if ([...printed].join() !== "%d") return false;
  // the quote before a number would make it a plain character in ICU
  return [entry.plural.text, ...forms].every((text) => text.split("%d").length <= 2 && !/%%|%\d+\$|'%d|\uE000/.test(text));
}

function pluralIn(entry: PoEntry, forms: string[], rule: PluralRule, language: string): { text: string; unused: number[] } {
  if (!countsByD(entry, forms)) {
    const { message, unused } = messageOf(forms, rule, language);
    return { text: message, unused };
  }
  const { message, unused } = messageOf(forms.map((form) => form.replace("%d", COUNT)), rule, language);
  return { text: message.replaceAll(COUNT, "#"), unused };
}

// What an entry says in ICU, or null for a plural that nobody has translated. The empty msgstr of a single
// text clears that text, as it always has.
function textOf(entry: PoEntry, ruleOfFile: (forms: number) => PluralRule, language: string, isBase: boolean): { text: string; unused: number[] } | null {
  const msgid = entry.msgid!.text;
  const texts = [...entry.texts.values()].map((literal) => literal.text);
  if (texts.every((text) => text === "")) {
    if (!isBase || !msgid || isName(msgid)) return isPlural(entry) ? null : { text: "", unused: [] };
    if (!entry.plural) return { text: msgid, unused: [] };
    return { text: pluralIn(entry, [msgid, entry.plural.text], GERMANIC, language).text, unused: [] };
  }
  if (!isPlural(entry)) return { text: texts[0], unused: [] };
  const forms = Array.from({ length: Math.max(...entry.texts.keys()) + 1 }, (_, i) => entry.texts.get(i)?.text ?? "");
  const rule = ruleOfFile(forms.length);
  const missing = forms.findIndex((form, i) => !form && i < rule.count);
  if (missing >= 0) throw new Unfit(`has no text in msgstr[${missing}]`);
  return pluralIn(entry, forms, rule, language);
}

// An entry flagged fuzzy is a guess that nobody has checked, so it is left out, as msgfmt does.
export function readPo(data: string, language: string, isBase: boolean): FileStrings {
  const all = readEntries(data);
  const rule = ruleFor(all, language);
  const entries = new Map<string, FileEntry>();
  const reasons = new Map<string, string>();
  for (const entry of all) {
    const key = keyOf(entry);
    if (key === "") continue;
    try {
      if (entry.fuzzy) throw new Unfit(FUZZY);
      const found = textOf(entry, rule, language, isBase);
      if (!found) throw new Unfit("is not translated");
      const description = asDescription(entry.notes.join("\n"));
      entries.set(key, { key, text: found.text, ...(description ? { description } : {}) });
      reasons.delete(key);
      if (found.unused.length) reasons.set(key, `has a text in msgstr[${found.unused.join("], msgstr[")}], which its Plural-Forms use for no number`);
    } catch (e) {
      if (!entries.has(key)) reasons.set(key, reasonOf(e));
    }
  }
  return { entries: [...entries.values()], unread: [...reasons].map(([key, reason]) => ({ key, reason })), has: hasIn(all) };
}

// ---------- writing ----------

const firstMark = (text: string | undefined) => text?.match(NUMBER)?.[0];

// The text for each form of a plural, or null for a message that gettext has no forms for: a select, an
// offset, a case for one number.
function formsOrNull(text: string, rule: PluralRule, language: string, mark: string): string[] | null {
  try {
    return formsFor(text, rule, language, mark) ?? new Array<string>(rule.count).fill(text);
  } catch (e) {
    reasonOf(e);
    return null;
  }
}

// A plural as a new entry has it: the base language's text for its other form, and the text of each form. Null where
// the text stands as it is, since gettext has no forms for it or for what the base language says.
function pluralOf(source: string, text: string, base: string, rule: PluralRule, language: string): { plural: string; forms: string[] } | null {
  const plural = hasCases(source) ? formsOrNull(source, ruleOf(base), base, "%d")?.at(-1) : undefined;
  const forms = plural === undefined ? null : formsOrNull(text, rule, language, firstMark(plural) ?? "%d");
  return forms && { plural: plural!, forms };
}

/** Whether a new file has this base text beside its translation, which only a plural needs. */
export function showsBasePlural(source: string, text: string, base: string, language: string): boolean {
  try {
    return pluralOf(source, text, base, ruleOf(language), language) !== null;
  } catch {
    // the writer leaves it out, for a reason of its own
    return false;
  }
}

// "text", or a line for each of its lines, as the file has it
function literalOf(text: string, isLong: boolean, newline: string): string {
  const lines = text.split(/(?<=\n)/);
  if (!isLong || lines.length < 2) return `"${escape(text)}"`;
  return ['""', ...lines.map((line) => `"${escape(line)}"`)].join(newline);
}

export function writePo(data: string | null, task: Task): WrittenFile {
  const { strings, language, base } = task;
  const isBase = language === base;
  const file = data ?? `msgid ""\nmsgstr ""\n"MIME-Version: 1.0\\n"\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Content-Transfer-Encoding: 8bit\\n"\n"Language: ${escape(language)}\\n"\n`;
  const newline = newlineOf(file);
  const all = readEntries(file);
  const header = all.find((entry) => keyOf(entry) === "");
  const ruleInFile = ruleFor(all, language);
  const own = ruleOf(language);
  const hasRule = /^Plural-Forms:(?!.*INTEGER)/im.test(header?.texts.get(0)?.text ?? "");
  const ruleHere = (forms: number) => (hasRule || (forms && forms !== own.count) ? ruleInFile(forms) : own);
  const edits: Edit[] = [];
  const gone = new Set<PoEntry>();
  const leftOut: LeftOut[] = [];
  let total = 0;
  let needsRule = false;

  const inFile = new Map(all.map((entry) => [keyOf(entry), entry]));
  // Whether an entry with one text has an ICU message in it, or has to have one: what gettext has no forms
  // for stands so in the files of every language.
  const isMessage = (entry: PoEntry, key: string) => {
    const now = entry.texts.get(0)?.text;
    return hasCases(now || (isBase ? "" : sourceIn(task, key)));
  };
  const confirm = (entry: PoEntry) => {
    if (!entry.fuzzy) return;
    // the flag goes, and the line with it when there is no other
    const { start, end } = entry.fuzzy;
    const line = file.slice(start, end);
    const flags = line.trim().slice(2).split(",").map((flag) => flag.trim()).filter((flag) => flag && flag !== "fuzzy");
    edits.push({ start, end, text: flags.length ? `#, ${flags.join(", ")}${/\r?\n$/.exec(line)?.[0] ?? ""}` : "" });
  };

  for (const [key, entry] of inFile) {
    if (key === "") continue;
    const text = textIn(task, key);
    let now = "";
    let readable = true;
    try {
      now = textOf(entry, ruleInFile, language, isBase)?.text ?? "";
      if (refusal(key, now)) readable = false;
    } catch (e) {
      reasonOf(e);
      readable = false;
    }
    if (!text) {
      if (!task.deleted.has(key) && (!now || !readable || entry.fuzzy || !leavesFile(task, key))) continue;
      // The entry comes from the code. What the project does not have any more goes as a whole.
      if (strings.has(key)) for (const { start, end } of entry.texts.values()) edits.push({ start, end, text: '""' });
      else {
        gone.add(entry);
        edits.push({ start: entry.start, end: entry.end + (/^(?:[ \t]*\r?\n){1,2}/.exec(file.slice(entry.end, entry.end + 80))?.[0].length ?? 0), text: "" });
      }
      continue;
    }
    try {
      if (text !== now) {
        let forms = [text];
        if (isPlural(entry)) {
          const rule = ruleHere(entry.texts.size > 1 ? entry.texts.size : 0);
          const mark = firstMark(entry.plural?.text) ?? firstMark(entry.msgid!.text) ?? "%d";
          forms = formsFor(text, rule, language, mark) ?? new Array<string>(rule.count).fill(text);
          if (entry.isPython && forms.some((form) => /%\d+\$/.test(form))) throw new Unfit("prints its number twice, which Python takes only with a name, such as %(count)d");
          needsRule ||= !hasRule;
        } else if (hasCases(text) && !isMessage(entry, key)) throw new Unfit("is a plural or a select, and one text in the file");
        let last = entry.texts.get(0) ?? null;
        forms.forEach((form, i) => {
          const literal = entry.texts.get(i);
          if (literal && literal.text !== form) edits.push({ start: literal.start, end: literal.end, text: literalOf(form, literal.lines > 1, newline) });
          if (!literal) edits.push({ start: last?.end ?? entry.end, end: last?.end ?? entry.end, text: `${newline}msgstr${isPlural(entry) ? `[${i}]` : ""} "${escape(form)}"` });
          last = literal ?? last;
        });
      }
      confirm(entry);
      total++;
    } catch (e) {
      leftOut.push({ key, language, reason: reasonOf(e) });
    }
  }

  const fresh: string[] = [];
  for (const key of strings.keys()) {
    const text = textIn(task, key);
    if (!text || inFile.has(key)) continue;
    const source = sourceIn(task, key);
    const note = noteIn(task, key);
    try {
      if (key === "") throw new Unfit("has no name, which is the header of a PO file");
      // A message that gettext has no forms for stands as it is, and so it does when only the base language's is one
      let lines = `msgstr "${escape(text)}"`;
      // msgid is the key, which tells the entry, and the base language's text has the other form of it
      const its = pluralOf(source || text, text, base, ruleHere(0), language);
      if (its) {
        lines = [`msgid_plural "${escape(source ? its.plural : key.slice(key.indexOf(CONTEXT_END) + 1))}"`, ...its.forms.map((form, i) => `msgstr[${i}] "${escape(form)}"`)].join(newline);
        needsRule ||= !hasRule;
      }
      fresh.push([...(note ? note.split(/\r?\n/).map((line) => `#. ${line}`.trimEnd()) : []), idOf(key, newline), lines].join(newline));
      total++;
    } catch (e) {
      leftOut.push({ key, language, reason: reasonOf(e) });
    }
  }
  // before the new entries, which begin where the header ends in a file that has nothing else
  if (needsRule) {
    const line = `"Plural-Forms: ${escape(headerOf(own))}\\n"`;
    const literal = header?.texts.get(0);
    const old = literal && /"Plural-Forms:[^"]*"/i.exec(file.slice(literal.start, literal.end));
    if (literal && old) edits.push({ start: literal.start + old.index, end: literal.start + old.index + old[0].length, text: line });
    else if (literal) edits.push({ start: literal.end, end: literal.end, text: newline + line });
    else edits.push({ start: file[0] === "\uFEFF" ? 1 : 0, end: file[0] === "\uFEFF" ? 1 : 0, text: [`msgid ""`, `msgstr ""`, `"Content-Type: text/plain; charset=UTF-8\\n"`, line, "", ""].join(newline) });
  }
  if (fresh.length) {
    // behind the last entry that stays, and before those that are no longer in use
    const last = all.findLast((entry) => !gone.has(entry));
    const at = last?.end ?? all[0]?.start ?? file.trimEnd().length;
    const isLast = !file.slice(at).trim() || (!last && !file.slice(all.at(-1)?.end ?? at).trim());
    const text = fresh.join(newline + newline);
    if (last || !all.length) edits.push({ start: at, end: at, text: (at ? newline + newline : "") + text + (at >= file.length ? newline : "") });
    else edits.push({ start: at, end: at, text: text + newline + (isLast ? "" : newline) });
  }
  const written = applyEdits(file, edits);
  // the blank line before an entry that went is none at the end of a file
  return { data: gone.size && !file.slice(all.at(-1)!.end).trim() ? written.trimEnd() + newline : written, leftOut, total };
}
