// The plural forms of a language, and those that a text lacks or has too many of.
import { CATEGORIES, countedBlocks, type Block } from "../icu.ts";
import type { Found } from "./findings.ts";
import type { Message } from "./views.ts";

// Each form with the numbers that take it, for plurals and for ordinals
type Forms = { cardinal: Map<string, number[]>; ordinal: Map<string, number[]> };
// by language, since a page of checks asks for the same one over and over
const formsKept = new Map<string, Forms>();
const MAX_FORMS_KEPT = 500;

// The forms that a language has. Only whole numbers up to 200 count: they reach every form that people
// meet, and leave out the French, Spanish, Italian and Portuguese "many", which is for millions.
export function formsOf(langTag: string): Forms {
  const kept = formsKept.get(langTag);
  if (kept) return kept;
  const forms: Forms = { cardinal: new Map(), ordinal: new Map() };
  try {
    // for a language it has no rules for, the runtime would answer with those of another one
    if (Intl.PluralRules.supportedLocalesOf(langTag).length) {
      for (const type of ["cardinal", "ordinal"] as const) {
        const rules = new Intl.PluralRules(langTag, { type });
        for (let n = 0; n <= 200; n++) {
          const form = rules.select(n);
          forms[type].set(form, [...(forms[type].get(form) ?? []), n]);
        }
      }
    }
  } catch {
    // a tag that Intl does not take, such as one that names a variant twice, needs no form
  }
  if (formsKept.size >= MAX_FORMS_KEPT) formsKept.clear();
  formsKept.set(langTag, forms);
  return forms;
}

export const typeOf = ({ kind }: Block) => (kind === "selectordinal" ? "ordinal" : "cardinal");

// The forms that the language needs and a plural or an ordinal lacks, unless every number of the form has a
// case of its own, as =1 is all there is to the English "one".
function formsMissingIn(block: Block, langTag: string): string[] {
  const forms = formsOf(langTag)[typeOf(block)];
  const { cases, offset } = block;
  return CATEGORIES.filter((form) => forms.has(form) && !(form in cases) && !forms.get(form)!.every((n) => `=${n + offset}` in cases));
}

// The same for all of a text, each form once.
export function missingForms(text: string, langTag: string): string[] {
  const missing = new Set(countedBlocks(text).flatMap((block) => formsMissingIn(block, langTag)));
  return CATEGORIES.filter((form) => missing.has(form));
}

export function checkForms({ text, blocks }: Message, langTag: string): Found[] {
  const found: Found[] = [];
  const counted = blocks.filter((block) => block.kind !== "select");
  for (const block of counted) {
    const of = counted.length > 1 ? ` of ${block.name}` : "";
    const missing = formsMissingIn(block, langTag);
    const unknown = Object.keys(block.cases).filter((name) => !CATEGORIES.includes(name) && !/^=\d+$/.test(name));
    const forms = formsOf(langTag)[typeOf(block)];
    const known = CATEGORIES.filter((form) => forms.has(form) || form === "other").map((form) => `"${form}"`);
    for (const name of unknown) {
      const body = block.bodies.find((it) => it.name === name);
      // the name stands before the brace of its text
      const start = body ? text.lastIndexOf(name, body.start - 1) : -1;
      const at: [number, number] | undefined = start < 0 ? undefined : [start, start + name.length];
      found.push({
        code: "unknown_plural_form",
        detail: `"${name}" is no plural form${of}. This language has ${known.join(", ")}`,
        at,
        // "eins {# Datei} other {# Dateien}" can only mean the one form that is missing
        edits: at && unknown.length === 1 && missing.length === 1 ? [{ start: at[0], end: at[1], text: missing[0] }] : undefined,
      });
    }
    for (const form of missing) {
      const numbers = forms.get(form)!;
      found.push({ code: "missing_plural_form", detail: `The form "${form}"${of} is missing, for ${listOf(numbers)}` });
    }
  }
  return found;
}

// "1, 21, 31 and more"
export function listOf(numbers: number[]): string {
  if (numbers.length <= 3) return numbers.join(numbers.length === 2 ? " and " : ", ");
  return `${numbers.slice(0, 3).join(", ")} and more`;
}
