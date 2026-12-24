// QA checks comparing base text against a target translation.
import { CATEGORIES, countedBlocks, extractVars, otherCases, unknownForms, validateIcu } from "./icu.ts";
import { withoutInlineTags } from "./tags.ts";
import { ApiError } from "./util.ts";

export type QaIssue = { code: string; detail: string };

// Placeholders of Android and iOS texts, such as %s, %1$d, %@ and %lld. A flag may be a space there,
// but "20% discount" has one too, so that is not looked for. %(name)s is Python's, not one of these, and
// "%-o" of the Hungarian "20%-os" is none either: a - is about a width. A row of 100,000 zeros would take
// minutes without the limits on what repeats.
export const PRINTF = /%%|%(?!\([^\s()]+\)|-[a-zA-Z])(?:(\d{1,3})\$)?[-+#0,(]{0,6}(?:\d{1,4}|\*)?(?:\.\d{1,4})?(?:hh|h|ll|l|q|z|t|j|L)?([@sSdDiuUxXoOfFeEgGcCaApb])/g;

// The placeholders, each with the number of the value it prints, which is its place when it names none.
// What an app puts there has to fit, so the kind counts too: a whole number, a decimal, a text.
export function printfIn(text: string): [arg: string, written: string][] {
  const out: [string, string][] = [];
  let next = 1;
  for (const m of text.matchAll(PRINTF)) {
    if (!m[2] || (!m[1] && /\d/.test(text[m.index - 1] ?? ""))) continue; // %% and "50%off"
    const kind = /[diux]/i.test(m[2]) ? "d" : /[fega]/i.test(m[2]) ? "f" : m[2].toLowerCase();
    out.push([`${m[1] ? Number(m[1]) : next++} ${kind}`, m[0]]);
  }
  return out;
}
export const printfArgs = (text: string) => new Map(printfIn(text));

// The same of a message, null when its plurals cannot be read.
function messageArgs(text: string): Map<string, string> | null {
  try {
    return printfArgs(otherCases(text));
  } catch (e) {
    if (e instanceof ApiError) return null;
    throw e;
  }
}

// What is wrong with a message that no app can show, or null.
function faultOf(text: string): string | null {
  try {
    validateIcu(text);
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.message;
    throw e;
  }
}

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

// The forms that the language needs and a plural or an ordinal of the text lacks, unless every number
// of the form has a case of its own, as =1 is all there is to the English "one".
function missingForms(text: string, langTag: string): string[] {
  const forms = formsOf(langTag);
  const missing = new Set<string>();
  for (const { kind, cases, offset } of countedBlocks(text)) {
    for (const [form, numbers] of forms[kind === "plural" ? "cardinal" : "ordinal"]) {
      if (!(form in cases) && !numbers.every((n) => `=${n + offset}` in cases)) missing.add(form);
    }
  }
  return CATEGORIES.filter((form) => missing.has(form));
}

// `langTag` is the language of the target.
export function qaPair(sourceText: string, targetText: string, langTag: string): QaIssue[] {
  const issues: QaIssue[] = [];
  if (sourceText && targetText === "") {
    issues.push({ code: "empty_target", detail: "Source has text but target is empty" });
    return issues;
  }
  if (!sourceText || !targetText) return issues;
  // what stands in <x id="1" equiv-text="{{ name }}"/> is no part of the message
  const source = withoutInlineTags(sourceText);
  const target = withoutInlineTags(targetText);

  const fault = faultOf(target);
  if (fault) issues.push({ code: "malformed_text", detail: fault });

  const sv = extractVars(source);
  const tv = extractVars(target);
  for (const v of sv) {
    if (!tv.includes(v)) issues.push({ code: "missing_placeholder", detail: `{${v}}` });
  }
  for (const v of tv) {
    if (!sv.includes(v)) issues.push({ code: "extra_placeholder", detail: `{${v}}` });
  }

  if (printfArgs(source).size || printfArgs(target).size) {
    const wanted = messageArgs(source);
    const got = messageArgs(target);
    // of a plural that cannot be read, no case can be compared
    if (wanted && got) {
      for (const [arg, detail] of wanted) if (!got.has(arg)) issues.push({ code: "missing_placeholder", detail });
      for (const [arg, detail] of got) if (!wanted.has(arg)) issues.push({ code: "extra_placeholder", detail });
    }
  }

  if (!fault) {
    for (const detail of unknownForms(target)) issues.push({ code: "unknown_plural_form", detail });
    for (const detail of missingForms(target, langTag)) issues.push({ code: "missing_plural_form", detail });
  }

  const countBraces = (s: string) => (s.match(/\{/g) ?? []).length - (s.match(/\}/g) ?? []).length;
  if (countBraces(source) !== countBraces(target)) {
    issues.push({ code: "brace_mismatch", detail: "Brace structure differs from source" });
  }

  const trailing = (s: string) => /\s$/.test(s);
  if (trailing(sourceText) !== trailing(targetText)) {
    issues.push({
      code: "trailing_space_mismatch",
      detail: trailing(sourceText) ? "Target missing trailing whitespace of source" : "Target has trailing whitespace the source does not",
    });
  }

  if (source.length > 0 && target.length > source.length * 5 + 40) {
    issues.push({ code: "length_outlier", detail: `Target ${target.length} chars vs source ${source.length}` });
  }
  return issues;
}
