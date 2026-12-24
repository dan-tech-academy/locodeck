// Minimal ICU MessageFormat support: simple {var} placeholders and one-level
// {var, plural, one{...} other{...}} and {var, selectordinal, ...} blocks (no nesting), with an
// offset:1 too. A {var, select, ...} is checked and never formatted.
// validateIcu runs at write time so malformed messages are rejected early;
// formatIcu does what the SDK does in the browser (public/sdk/locodeck.js): change both together.
import { withoutInlineTags } from "./tags.ts";
import { err } from "./util.ts";

// `bodies` are the places in the text of what the cases hold, in its order
export type Block = {
  kind: "plural" | "selectordinal" | "select";
  name: string;
  offset: number;
  start: number;
  end: number;
  cases: Record<string, string>;
  bodies: { name: string; start: number; end: number }[];
};

// ---------- apostrophes ----------

// ICU reads '{' as a plain brace. Most apps do not: l'{name} and File '{name}' not found have a
// placeholder in them. So an apostrophe is an apostrophe wherever the braces work out that way. Only
// in a text where they do not are quotes looked for, and only those that hold signs: a word in
// '{name' is more likely a placeholder that lost its brace, which is what the check is there to find.
const QUOTES = /''|'[{}](?:[^'\w\u0080-\uffff]|'')*'(?!')/g;

// What stands in a quote is no syntax. These characters, which no text has, take the place of the
// mark itself and of { } # ' in it, one for one, so that places in the text stay the same.
const HIDDEN = ["\uFDD0", "\uFDD1", "\uFDD2", "\uFDD3", "\uFDD4"];
const SHOWN = ["", "{", "}", "#", "'"];
const hide = (sign: string) => HIDDEN[SHOWN.indexOf(sign)];
const hideQuotes = (text: string) =>
  text.replace(QUOTES, (quote) =>
    quote === "''" ? hide("") + hide("'") : hide("") + quote.slice(1, -1).replace(/''/g, hide("") + hide("'")).replace(/[{}#]/g, hide) + hide(""),
  );
const showQuotes = (text: string) => text.replace(/[\uFDD0-\uFDD4]/g, (mark) => SHOWN[HIDDEN.indexOf(mark)]);

// The text as it is to be read: as it stands, or with its quotes hidden where only that works out.
function readable(text: string): string {
  if (!/'[{}]/.test(text) || worksOut(text)) return text;
  const hidden = hideQuotes(text);
  return worksOut(hidden) ? hidden : text;
}

function worksOut(read: string): boolean {
  try {
    checkBlocks(read, ["plural"]);
    return true;
  } catch {
    return false;
  }
}

// ---------- blocks ----------

const HEAD = /\{\s*([A-Za-z_]\w*)\s*,\s*(plural|selectordinal|select)\s*,(?:\s*offset:\s*(\d+))?/y;

// Every plural and select of a text, also those inside another one, in one pass over the braces
// (regexes alone cannot nest). What the cases hold is cut from `text`, which `read` stands for.
// Only a plural has to be well formed: odd names in the others have always been let through.
function blocksOf(read: string, text = read): Block[] {
  const blocks: Block[] = [];
  // the braces open here, each with the block it begins and the case it holds
  const open: { block: Block | null; within: Block | null; caseName: string; start: number }[] = [];
  let from = 0;
  for (const m of read.matchAll(/[{}]/g)) {
    const at = m.index;
    const within = open.at(-1)?.block ?? null;
    const label = within ? read.slice(from, at).trim() : "";
    from = at + 1;
    if (m[0] === "}") {
      if (within?.kind === "plural" && label) throw malformed(within);
      const closed = open.pop();
      if (closed?.block) closed.block.end = from;
      if (closed?.within) {
        closed.within.cases[closed.caseName] = text.slice(closed.start, at);
        closed.within.bodies.push({ name: closed.caseName, start: closed.start, end: at });
      }
      continue;
    }
    if (within?.kind === "plural" && !/^(?:[A-Za-z]+|=\d+)$/.test(label)) throw malformed(within);
    HEAD.lastIndex = at;
    const head = HEAD.exec(read);
    let block: Block | null = null;
    if (head) {
      block = { kind: head[2] as Block["kind"], name: head[1], offset: Number(head[3] ?? 0), start: at, end: read.length, cases: {}, bodies: [] };
      blocks.push(block);
      from = HEAD.lastIndex;
    }
    open.push({ block, within, caseName: label.split(/[\s,]+/).pop()!, start: at + 1 });
  }
  const left = open.find(({ block }) => block?.kind === "plural")?.block;
  if (left) throw err(400, "validation", `Unbalanced braces in plural block for '${left.name}'`);
  return blocks;
}

const malformed = (block: Block) => err(400, "validation", `Malformed plural block for '${block.name}'`);

function checkBlocks(read: string, kinds: Block["kind"][]): void {
  let depth = 0;
  for (const ch of read) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (depth < 0) break;
  }
  if (depth !== 0) throw err(400, "validation", "Unbalanced braces in translation text");
  for (const b of blocksOf(read)) {
    if (kinds.includes(b.kind) && !("other" in b.cases)) {
      throw err(400, "validation", `${b.kind[0].toUpperCase()}${b.kind.slice(1)} block for '${b.name}' must include an 'other' case`);
    }
  }
}

export function validateIcu(text: string): void {
  checkBlocks(readable(withoutInlineTags(text)), ["plural", "selectordinal", "select"]);
}

export function extractPluralBlocks(text: string): Block[] {
  return blocksOf(readable(text), text).filter((b) => b.kind === "plural");
}

// Every plural, ordinal and select of a text, in its order; one inside another comes after it.
export function messageBlocks(text: string): Block[] {
  return blocksOf(readable(text), text);
}

// The blocks that choose by a number: plurals and ordinals.
export function countedBlocks(text: string): Block[] {
  const message = withoutInlineTags(text);
  return blocksOf(readable(message), message).filter((b) => b.kind !== "select");
}

// the forms that a number can lead to, in the order of CLDR
export const CATEGORIES = ["zero", "one", "two", "few", "many", "other"];

// The names in plurals and ordinals that no number leads to, such as a translated "eins".
export function unknownForms(text: string): string[] {
  const names = countedBlocks(text).flatMap((b) => Object.keys(b.cases));
  return [...new Set(names)].filter((name) => !CATEGORIES.includes(name) && !/^=\d+$/.test(name));
}

// Placeholder names: simple {var}, also in the cases of plurals and selects, plus the names that these
// ask for. A case that is one word is a text: {He} in {who, select, he {He} other {They}}.
export function extractVars(text: string): string[] {
  const out = new Set<string>();
  // for every open brace, whether it belongs to a plural or a select
  const open: boolean[] = [];
  for (const m of readable(text).matchAll(/\{\s*([A-Za-z_]\w*)\s*(?:\}|,\s*(plural|select|selectordinal)\s*,)|[{}]/g)) {
    if (m[0] === "}") open.pop();
    else if (m[2] || !m[1]) open.push(Boolean(m[2]));
    else if (open.at(-1)) continue;
    if (m[1]) out.add(m[1]);
  }
  return [...out].sort();
}

// The text with each plural replaced by its "other" case, which every language has.
export function otherCases(text: string): string {
  let out = "";
  let at = 0;
  for (const b of extractPluralBlocks(text)) {
    if (b.start < at) continue;
    out += text.slice(at, b.start) + (b.cases["other"] ?? "").replace(/'#'|#/g, (mark) => (mark === "#" ? "%d" : "#"));
    at = b.end;
  }
  return out + text.slice(at);
}

export function selectPlural(count: number, langTag: string, kind: Block["kind"]): string {
  try {
    return new Intl.PluralRules(langTag, { type: kind === "plural" ? "cardinal" : "ordinal" }).select(count);
  } catch {
    return count === 1 ? "one" : "other";
  }
}

type Values = Record<string, string | number>;

// What a message shows, by the values it gets: of every plural, ordinal and select the case they lead to,
// also of one inside another. A # that prints a number stands there as {count}, or as {count-1} with an
// offset, with a space before it, so that $# does not turn into the ${count} of a template.
export function showing(text: string, langTag: string): (values: Values) => string {
  const read = readable(text);
  const blocks = blocksOf(read);
  const caseOf = ({ kind, name, offset, cases }: Block, values: Values): string => {
    const value = values[name];
    const led = kind === "select" ? String(value) : Object.hasOwn(cases, `=${value}`) ? `=${value}` : selectPlural(Number(value) - offset, langTag, kind);
    return Object.hasOwn(cases, led) ? led : "other";
  };
  const show = (values: Values, start: number, end: number, number: string): string => {
    const plain = (from: number, to: number) =>
      number ? read.slice(from, to).replace(/'#'|#/g, (mark) => (mark === "#" ? number : "#")) : read.slice(from, to);
    let out = "";
    let at = start;
    for (const b of blocks) {
      if (b.start < at || b.start >= end) continue;
      const led = caseOf(b, values);
      const body = b.bodies.findLast(({ name }) => name === led);
      const inside = b.kind === "select" ? number : ` {${b.name}${b.offset ? `-${b.offset}` : ""}}`;
      out += plain(at, b.start) + (body ? show(values, body.start, body.end, inside) : "");
      at = b.end;
    }
    return out + plain(at, end);
  };
  return (values) => show(values, 0, read.length, "");
}

const fillVars = (text: string, vars: Record<string, unknown>) =>
  text.replace(/\{\s*([A-Za-z_][\w]*)\s*\}/g, (_, n) => (vars[n] === undefined ? `{${n}}` : String(vars[n])));

// One-level formatting: plurals and ordinals first (with var substitution inside), then simple
// placeholders. An exact case is about the number itself. The form and #, which prints it, are about
// what the offset leaves of it. '#' is a plain #.
export function formatIcu(text: string, vars: Record<string, unknown>, langTag: string): string {
  const read = readable(text);
  let out = "";
  let at = 0;
  for (const b of blocksOf(read)) {
    const raw = vars[b.name];
    const count = typeof raw === "number" ? raw : Number(raw);
    // one inside another is left as it is
    if (b.kind === "select" || b.start < at || !Number.isFinite(count)) continue;
    const rest = count - b.offset;
    const body = b.cases[`=${count}`] ?? b.cases[selectPlural(rest, langTag, b.kind)] ?? b.cases["other"] ?? "";
    out += read.slice(at, b.start) + fillVars(body.replace(/'#'|#/g, (mark) => (mark === "#" ? String(rest) : "#")), vars);
    at = b.end;
  }
  out = fillVars(out + read.slice(at), vars);
  return read === text ? out : showQuotes(out);
}
