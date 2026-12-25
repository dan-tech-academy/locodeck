// The plurals of a .stringsdict file, which Xcode also puts into the XLIFF it exports: a format such as
// "%#@files@ in %#@folders@", and the forms of each variable in it. In ICU they are the plurals of one
// message, and the name of a variable is the name of its number.
import { messageBlocks, validateIcu } from "../icu.ts";
import { QUANTITIES, Unfit, hasCases } from "../mobile/shared.ts";

export type Variable = {
  // what prints its number, without the %: d, ld, lu ...
  type: string | null;
  forms: Map<string, string>;
};
export type AppleFormat = { format: string; variables: Map<string, Variable> };

const VARIABLE = /%(?:(\d+)\$)?#@([^@]*)@/g;
const WORD = /^\w+$/;
// deeper than anybody nests a plural, and it ends a variable that stands in itself
const MAX_NESTED = 4;
const MAX_TEXT = 100_000;

export function toMessage({ format, variables }: AppleFormat): string {
  let left = MAX_TEXT;
  const expand = (text: string, depth: number): string =>
    text.replace(VARIABLE, (_, _position, name: string) => {
      const variable = variables.get(name);
      if (!variable) throw new Unfit(`uses the variable ${name}, which the file does not define`);
      if (!WORD.test(name)) throw new Unfit(`has a variable with the name "${name}", which cannot be the name of a placeholder`);
      if (depth === MAX_NESTED) throw new Unfit("has plurals nested too deep, or one inside itself");
      if (!variable.forms.has("other")) throw new Unfit(`has no form "other" for ${name}`);
      const odd = [...variable.forms.keys()].find((q) => !QUANTITIES.includes(q));
      if (odd !== undefined) throw new Unfit(`has the form "${odd}", which is none of a plural`);
      const forms = QUANTITIES.filter((q) => variable.forms.has(q)).map((q) => {
        const form = variable.forms.get(q)!;
        validateIcu(form.replace(VARIABLE, ""));
        const body = expand(form.replace(/#(?!@)/g, "'#'"), depth + 1);
        if ((left -= body.length) < 0) throw new Unfit("has plurals that stand for too much text");
        return `${q} {${body}}`;
      });
      return `{${name}, plural, ${forms.join(" ")}}`;
    });
  const message = expand(format, 0);
  // a quoted brace in one form can find a partner in another
  const back = fromMessage(message, () => "%d");
  if (!back) throw new Unfit("has no plural");
  const plain = (text: string) => text.replace(VARIABLE, "%#@$2@");
  if (plain(back.format) !== plain(format) || [...back.variables].some(([name, { forms }]) => [...forms].some(([q, form]) => plain(form) !== plain(variables.get(name)!.forms.get(q) ?? "")))) {
    throw new Unfit("has quoted braces that cannot be told from those of a plural");
  }
  return message;
}

// The other way round, or null for a text without a plural. `count` tells what prints the number of a
// variable.
export function fromMessage(message: string, count: (name: string) => string): AppleFormat | null {
  if (!hasCases(message)) return null;
  const variables = new Map<string, Variable>();
  const convert = (text: string, printed: string | null, depth: number): string => {
    let out = "";
    let at = 0;
    const plain = (part: string) => part.replace(/'#'|#/g, (m) => (printed === null ? m : m === "#" ? printed : "#"));
    for (const { kind, name, offset, start, end, cases } of messageBlocks(text)) {
      // it stands in the one before, whose forms are converted below
      if (start < at) continue;
      if (kind !== "plural") throw new Unfit("has a select, which a .stringsdict file has no place for");
      if (offset) throw new Unfit("has a plural with an offset, which a .stringsdict file has no place for");
      if (depth === MAX_NESTED) throw new Unfit("has plurals nested too deep");
      const forms = new Map<string, string>();
      for (const [quantity, body] of Object.entries(cases)) {
        if (!QUANTITIES.includes(quantity)) throw new Unfit(`has a case for ${quantity}, which a .stringsdict file has no place for`);
        forms.set(quantity, convert(body, count(name), depth + 1));
      }
      const known = variables.get(name);
      if (known && JSON.stringify([...known.forms]) !== JSON.stringify([...forms])) throw new Unfit(`has two plurals for ${name}, and a .stringsdict file has one place for each number`);
      variables.set(name, { type: null, forms });
      out += `${plain(text.slice(at, start))}%#@${name}@`;
      at = end;
    }
    return out + plain(text.slice(at));
  };
  const format = convert(message, null, 0);
  return { format, variables };
}

// What takes a value in a text: %@, %1$@, %d ... and a variable. Not %%.
const VALUE = /%(?:%|(?:(\d+)\$)?(?:#@([^@]*)@|[-+ #0]*\d*(?:\.\d+)?(?:hh|h|ll|l|q|z|t|j|L)?[@dDiuUxXoOfFeEgGcCsSpaA]))/g;

// The values of a message in the order in which the app gives them, by the text in the base language.
// A variable stands under its name, others are null.
function valuesOf({ format, variables }: AppleFormat): (string | null)[] {
  const values: (string | null)[] = [];
  const seen = new Set<string>();
  const walk = (text: string) => {
    for (const m of text.matchAll(VALUE)) {
      if (m[0] === "%%") continue;
      const name = m[2] ?? null;
      if (name === null && m[1]) continue;
      if (name !== null && seen.has(name)) continue;
      if (name !== null) seen.add(name);
      if (m[1]) values[Number(m[1]) - 1] = name;
      else if (values.length < 100) values.push(name);
      if (name !== null) for (const m2 of [...(variables.get(name)?.forms.values() ?? [])]) for (const inner of m2.matchAll(VARIABLE)) if (!seen.has(inner[2])) walk(inner[0]);
    }
  };
  walk(format);
  return values;
}

// Where a language has the values in another order than the base language, its variables say which value
// each of them takes: %2$#@folders@.
export function numbered(message: AppleFormat, base: AppleFormat | null): AppleFormat {
  if (!base) return message;
  const [own, wanted] = [valuesOf(message), valuesOf(base)];
  if (own.every((name, i) => name === (wanted[i] ?? null) || (name !== null && !wanted.includes(name)))) return message;
  if (own.includes(null)) throw new Unfit("has its values in another order than the base language. Number its placeholders, such as %1$@");
  const place = (text: string, name: string | null) =>
    text
      .replace(VARIABLE, (all, position: string | undefined, inner: string) => (position || !wanted.includes(inner) ? all : `%${wanted.indexOf(inner) + 1}$#@${inner}@`))
      .replace(/%(?=(?:hh|h|ll|l|q|z|t|j)?[diu])/g, name !== null && wanted.includes(name) ? `%${wanted.indexOf(name) + 1}$` : "%");
  return {
    format: place(message.format, null),
    variables: new Map([...message.variables].map(([name, { type, forms }]) => [name, { type, forms: new Map([...forms].map(([q, form]) => [q, place(form, name)])) }])),
  };
}

// The type of the number that a form prints: ld for %ld and %1$ld
export const typeIn = (form: string): string | null => /%(?:\d+\$)?[-+ 0]*\d*((?:hh|h|ll|l|q|z|t|j)?[diuxXo])/.exec(form)?.[1] ?? null;
