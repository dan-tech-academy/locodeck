// A text as the app shows it. Of a plural or a select people see one case at a time, so the checks look at
// each of them with all that stands around it, and say in which one something is wrong.
import { extractVars, messageBlocks, selectPlural, validateIcu, type Block } from "../icu.ts";
import { inlineTags } from "../tags.ts";
import { ApiError } from "../util.ts";
import { formsOf, typeOf } from "./forms.ts";
import { readCode, type Code } from "./code.ts";

export type Message = {
  text: string;
  language: string;
  // none where the text cannot be read
  blocks: Block[];
  // what is wrong with a text that no app can show, or ""
  fault: string;
  // whether it has placeholders such as %{name}
  named: boolean;
};

// One text that people see.
export type View = Code & {
  // the case it is for, or "" when the text has none
  form: string;
  kind: "" | "form" | "case";
  // the plural or select that the case belongs to
  of: string;
  // the numbers that lead to it; none for a select and for a form that no number leads to
  numbers: number[];
  // where each part of it stands in the text
  parts: { at: number; start: number }[];
};

// What people see in one case, with the base text for the same case; null where there is no base text.
export type Pair = {
  view: View;
  base: View | null;
  // the numbers and names that lead to it
  values: Map<string, string | number>;
};

// What stands in <x id="1" equiv-text="{{ name }}"/> is no part of the message. Spaces take its place, so
// that everything else stays where it is.
function withBlankTags(text: string): string {
  if (!text.includes("<") || !/[{}]/.test(text)) return text;
  let out = "";
  let at = 0;
  for (const tag of inlineTags(text)) {
    if (!/[{}]/.test(tag[0])) continue;
    out += text.slice(at, tag.index) + " ".repeat(tag[0].length);
    at = tag.index + tag[0].length;
  }
  return out + text.slice(at);
}

// what every plural and select begins with
export const HEAD = /,\s*(?:plural|select)/;

export function messageOf(text: string, language: string, named: boolean): Message {
  if (!/[{}]/.test(text)) return { text, language, blocks: [], fault: "", named };
  const message = withBlankTags(text);
  try {
    validateIcu(message);
    return { text, language, blocks: HEAD.test(message) ? messageBlocks(message) : [], fault: "", named };
  } catch (e) {
    if (e instanceof ApiError) return { text, language, blocks: [], fault: e.message, named };
    throw e;
  }
}

// ---------- the cases of a text ----------

// The case to show, and the value that leads the base text to its own case for it.
type Choice = { block: Block; name: string; numbers: number[]; value: string | number };

// What the numbers in a text about files are for a form that only fractions lead to, such as the Polish "other"
const FRACTION = 1.5;
// and for the French, Spanish, Italian and Portuguese "many"
const MILLION = 1_000_000;

function choicesOf(message: Message): Choice[] {
  const choices: Choice[] = [];
  let next = 0;
  for (const [i, block] of message.blocks.entries()) {
    const forms = formsOf(message.language)[typeOf(block)];
    for (const { name, start, end } of block.bodies) {
      // the cases of a plural inside of this one are looked at one by one, with this one around them
      next = i + 1;
      while (next < message.blocks.length && message.blocks[next].start < start) next++;
      if (next < message.blocks.length && message.blocks[next].end <= end) continue;
      if (block.kind === "select") choices.push({ block, name, numbers: [], value: name });
      else if (/^=\d+$/.test(name)) choices.push({ block, name, numbers: [Number(name.slice(1))], value: Number(name.slice(1)) });
      else {
        const numbers = (forms.get(name) ?? []).map((n) => n + block.offset).filter((n) => !(`=${n}` in block.cases));
        // the number for the base text: 1 has a form of its own there
        const one = 1 + block.offset;
        const value = numbers.includes(one) ? one : (numbers.at(-1) ?? outOfReach(name, block, message.language));
        choices.push({ block, name, numbers, value });
      }
    }
  }
  return choices;
}

function outOfReach(name: string, { kind, offset }: Block, language: string): number {
  if (name === "one") return 1 + offset;
  return (selectPlural(MILLION, language, kind) === name ? MILLION : FRACTION) + offset;
}

// Whether a form is for one number alone, so that people may write it as a word: "one seat". The numbers of
// a form are listed up to 200, so a 101 has others after it. A form that is never shown needs none either.
export const isAlone = ({ kind, form, numbers }: View): boolean =>
  kind === "form" && (numbers.length === 1 ? numbers[0] <= 100 : !numbers.length && form !== "other");

// A long text with many cases would be read once for each. This many characters are enough for any text of
// an app; of one with more, the first cases are looked at.
const MOST_CHARS = 300_000;

// Each text that people can see, with the values that lead to it.
export function viewsOf(message: Message): { view: View; values: Map<string, string | number> }[] {
  const { text, blocks } = message;
  if (!blocks.length) return [{ view: whole(message), values: new Map() }];
  const seen = new Set<string>();
  const out: { view: View; values: Map<string, string | number> }[] = [];
  const most = Math.max(2, Math.floor(MOST_CHARS / (text.length + blocks.length * 8)));
  for (const choice of choicesOf(message)) {
    if (out.length >= most) break;
    const values = new Map([[choice.block.name, choice.value]]);
    const forced = new Map([[choice.block, choice.name]]);
    for (const around of blocks) {
      if (around.start >= choice.block.start) break;
      const body = around.bodies.find(({ start, end }) => start <= choice.block.start && choice.block.end <= end);
      if (!body) continue;
      forced.set(around, body.name);
      if (!values.has(around.name)) values.set(around.name, around.kind === "select" ? body.name : Number(body.name.slice(1)) || FRACTION);
    }
    const view = show(message, values, forced);
    view.form = choice.name;
    view.kind = choice.block.kind === "select" ? "case" : "form";
    view.of = choice.block.name;
    view.numbers = choice.numbers;
    const id = `${view.of}\n${view.form}\n${view.text}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ view, values });
  }
  return out.length ? out : [{ view: show(message, new Map()), values: new Map() }];
}

// The text that people see for some values.
export function viewFor(message: Message, values: Map<string, string | number>): View {
  return message.blocks.length ? show(message, values) : whole(message);
}

const whole = ({ text, named }: Message): View => ({ ...readCode(text, [], named), form: "", kind: "", of: "", numbers: [], parts: [] });

function caseOf(block: Block, values: Map<string, string | number>, language: string): string {
  const value = values.get(block.name);
  if (value !== undefined) {
    if (block.kind === "select") {
      if (Object.hasOwn(block.cases, String(value))) return String(value);
    } else if (typeof value === "number") {
      if (Object.hasOwn(block.cases, `=${value}`)) return `=${value}`;
      const form = formFor(value - block.offset, language, block);
      if (Object.hasOwn(block.cases, form)) return form;
    }
  }
  return "other";
}

// The rules of a language are slow to make, and the numbers that count are few.
const formKept = new Map<string, string>();
function formFor(n: number, language: string, block: Block): string {
  const id = `${language} ${block.kind} ${n}`;
  let form = formKept.get(id);
  if (form === undefined) {
    form = selectPlural(n, language, block.kind);
    if (formKept.size >= 2000) formKept.clear();
    formKept.set(id, form);
  }
  return form;
}

function show({ text, blocks, language, named }: Message, values: Map<string, string | number>, forced?: Map<Block, string>): View {
  let out = "";
  const parts: View["parts"] = [];
  // where a # prints a number, and the name of that number
  const counts: { at: number; name: string }[] = [];
  // the chosen cases that are open here, the innermost last
  const open: { end: number; after: number; count: string }[] = [];
  let at = 0;
  const take = (end: number) => {
    if (end <= at) return;
    const count = open.at(-1)?.count;
    if (count) for (const m of text.slice(at, end).matchAll(/'#'|#/g)) if (m[0] === "#") counts.push({ at: out.length + m.index, name: count });
    parts.push({ at: out.length, start: at });
    out += text.slice(at, end);
    at = end;
  };
  const close = (before: number) => {
    while (open.length && open[open.length - 1].end <= before) {
      take(open[open.length - 1].end);
      at = open.pop()!.after;
    }
  };
  for (const block of blocks) {
    close(block.start);
    // it stands in a case that is not shown
    if (block.start < at) continue;
    take(block.start);
    const name = forced?.get(block) ?? caseOf(block, values, language);
    const body = block.bodies.findLast((it) => it.name === name) ?? block.bodies.at(-1);
    at = body ? body.start : block.end;
    if (body) open.push({ end: body.end, after: block.end, count: block.kind === "select" ? (open.at(-1)?.count ?? "") : block.name });
  }
  close(text.length);
  take(text.length);
  if (!parts.length) parts.push({ at: 0, start: at });
  return { ...readCode(out, counts, named), form: "", kind: "", of: "", numbers: [], parts };
}

// ---------- places ----------

// Where a character of a view stands in the text.
function placeOf({ parts }: View, at: number): number {
  if (!parts.length) return at;
  let low = 0;
  let high = parts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (parts[mid].at <= at) low = mid;
    else high = mid - 1;
  }
  return parts[low].start + at - parts[low].at;
}

// The same for a stretch of it. What comes after a character stays with it, so that a mark at the end of a
// plural form goes into that form.
export function rangeOf(view: View, start: number, end: number): [number, number] {
  if (start === end) {
    const at = start ? placeOf(view, start - 1) + 1 : placeOf(view, 0);
    return [at, at];
  }
  return [placeOf(view, start), placeOf(view, end - 1) + 1];
}

// The names of all placeholders, plurals and selects in a text, whatever case they stand in.
export const namesIn = ({ text }: Message): Set<string> => new Set(extractVars(withBlankTags(text)));
