// The checks of a text: what an app cannot show, and what differs from the base text where it should not.
// Each kind of check has a file of its own in worker/qa/. Nothing here needs the Worker, so that the
// dashboard can check a text while somebody types it.
import { extractVars, otherCases, unknownForms, validateIcu } from "./icu.ts";
import { DEFAULT_SEVERITIES, type Edit, type Finding, type Found, type QaCode, type Severities } from "./qa/findings.ts";
import { checkForms, missingForms } from "./qa/forms.ts";
import { checkTags } from "./qa/markup.ts";
import { checkNumbers } from "./qa/numbers.ts";
import { checkPlaceholders, type Placed } from "./qa/placeholders.ts";
import { putsPercentFirst } from "./qa/languages.ts";
import { printfArgs } from "./qa/printf.ts";
import { checkBrackets, checkEnd, checkOpening } from "./qa/punctuation.ts";
import { checkReading, type Mistake } from "./qa/reading.ts";
import { checkLinks, checkSigns } from "./qa/signs.ts";
import { checkEdges, checkLines, checkSpaces, checkTrimmed } from "./qa/spaces.ts";
import { checkFault, checkLength } from "./qa/syntax.ts";
import { HEAD, isAlone, messageOf, rangeOf, viewFor, viewsOf, type Pair, type View } from "./qa/views.ts";
import { checkCase, checkRepeats, checkTerms, type QaTerm } from "./qa/words.ts";
import { withoutInlineTags } from "./tags.ts";
import { ApiError } from "./util.ts";

export { DEFAULT_SEVERITIES, type Finding, type QaCode, type Severities, type Severity } from "./qa/findings.ts";
export { formsOf } from "./qa/forms.ts";
export { PRINTF, printfArgs, printfIn } from "./qa/printf.ts";
export type { Mistake } from "./qa/reading.ts";
export type { QaTerm } from "./qa/words.ts";

export type CheckInput = {
  // the base text; it is not looked at when `text` is the base text itself
  source: string;
  text: string;
  // Language tags as they are stored. A text in the base language gets the checks that need no other text.
  language: string;
  baseLanguage: string;
  // the most characters that the string may have
  maxLength?: number | null;
  // the glossary in the language of the text
  terms?: QaTerm[];
  // what AI found when it read this very text (worker/proofread.ts)
  read?: Mistake[];
  // what the project chose, and over that what it chose for the language
  severities?: Severities;
  // whether somebody said that a finding is none
  isIgnored?: (finding: { code: string; detail: string }) => boolean;
};

// One mistake can be all over a long text. Those that somebody ignored do not count toward the others.
const MOST_OF_A_CODE = 20;

export function checkText(input: CheckInput): Finding[] {
  const byCode = new Map<QaCode, Placement[]>();
  for (const it of findAll(input)) {
    const same = byCode.get(it.code);
    if (same) same.push(it);
    else byCode.set(it.code, [it]);
  }
  const out: Finding[] = [];
  for (const [code, all] of byCode) {
    const severity = input.severities?.[code] ?? DEFAULT_SEVERITIES[code];
    if (severity === "off") continue;
    const fix = fixFor(input, code, all, byCode);
    let [open, ignored] = [0, 0];
    for (const { detail, form, at } of all) {
      if ((input.isIgnored?.({ code, detail }) ? ignored++ : open++) >= MOST_OF_A_CODE) continue;
      out.push({ code, severity, detail, ...(form && { form }), ...(at && { at }), ...(fix !== undefined && { fix }) });
    }
  }
  return out;
}

// ---------- fixes ----------

// The text with every finding of a code put right, or undefined. The checks have the last word: nothing of
// the code may be left, and no other code may have more to say than before.
function fixFor(input: CheckInput, code: QaCode, all: Placement[], before: Map<QaCode, Placement[]>): string | undefined {
  if (!all.every(({ edits }) => edits?.length)) return undefined;
  // Findings share their lists, which put right all of them at once. A long text has thousands of each.
  const lists = new Set(all.flatMap(({ edits }) => edits!));
  const fixed = edited(input.text, [...lists].flat());
  if (fixed === null || fixed === input.text) return undefined;
  const after = new Map<QaCode, number>();
  // what AI found of this code is put right with it
  const read = input.read?.filter((it) => it.code !== code);
  for (const it of findAll({ ...input, text: fixed, read })) after.set(it.code, (after.get(it.code) ?? 0) + 1);
  if (after.has(code)) return undefined;
  for (const [other, times] of after) if (times > (before.get(other)?.length ?? 0)) return undefined;
  return fixed;
}

// null when two of them want different things in one place.
function edited(text: string, edits: Edit[]): string | null {
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  let last: Edit | undefined;
  for (const edit of sorted) {
    // the same one, from two cases of a plural that share this part of the text
    if (last && last.start === edit.start && last.end === edit.end && last.text === edit.text) continue;
    if (last && (edit.start < last.end || edit.start === last.start)) return null;
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
    last = edit;
  }
  return out + text.slice(at);
}

// ---------- the checks ----------

// A finding with its places in the text as it is stored, and the lists of edits that put it right.
type Placement = Omit<Found, "note" | "edits"> & { form?: string; edits?: Edit[][] };
const asPlaced = ({ note: _, edits, ...it }: Found): Placement => ({ ...it, edits: edits && [edits] });

function findAll({ source, text, language, baseLanguage, maxLength, terms, read }: CheckInput): Placement[] {
  const isBase = language === baseLanguage;
  const hasSource = !isBase && source.trim() !== "";
  if (!text.trim()) {
    const blank = text ? "There are only spaces" : isBase ? "There is no text" : "There is no translation";
    return hasSource || isBase ? [{ code: "empty_target", detail: blank }] : [];
  }

  const named = hasNamedPercent(hasSource ? source : text, baseLanguage);
  const target = messageOf(text, language, named);
  const base = hasSource ? messageOf(source, baseLanguage, named) : null;
  const pairs: Pair[] = viewsOf(target).map(({ view, values }) => ({ view, values, base: base && viewFor(base, values) }));
  const out: Placement[] = [];
  if (target.fault) out.push(...checkFault(target).map(asPlaced));
  else {
    if (target.blocks.length) out.push(...checkForms(target, language).map(asPlaced));
    if (base?.fault) out.push(...checkBraces(target, base));
  }
  if (isBase) out.push(...checkTrimmed(text).map(asPlaced));
  if (read?.length) out.push(...checkReading(text, read).map(asPlaced));
  if (maxLength) out.push(...checkLength(pairs, maxLength).map(asPlaced));

  const found: Placed[] = base ? checkPlaceholders(base, target, pairs) : [];
  // the brace that "{name" lacks is what makes the text unreadable
  const lost = target.fault && found.find(({ found: it }) => it.code === "missing_placeholder" && it.edits)?.found;
  if (lost) for (const it of out) if (it.code === "malformed_text") it.edits = [lost.edits!];
  // the words of a plural that cannot be read are not to be told from its syntax
  const hasWords = !(target.fault && HEAD.test(text)) && !(base?.fault && HEAD.test(source));
  for (const pair of pairs) {
    const { view } = pair;
    const add = (list: Found[]) => {
      for (const it of list) found.push({ view, found: it });
    };
    if (!view.text.trim()) {
      // "=0 {}" is an app that shows nothing for none
      if (!isAlone(view) && pair.base?.text.trim()) add([{ code: "empty_target", detail: "There is no text" }]);
      continue;
    }
    add(checkTags(pair));
    if (!hasWords) continue;
    add(checkEdges(pair, language));
    add(checkSpaces(pair, language));
    add(checkLines(pair));
    add(checkCase(pair, baseLanguage, language));
    add(checkNumbers(pair, language));
    add(checkEnd(pair, baseLanguage, language));
    add(checkOpening(pair, language));
    add(checkBrackets(pair, language));
    add(checkSigns(pair, baseLanguage, language));
    add(checkLinks(pair, language));
    add(checkRepeats(pair, language));
    if (terms) add(checkTerms(pair, terms, language));
    if (pair.base && isMuchLonger(view.text, pair.base.text)) add([{ code: "length_outlier", detail: "More than 5 times as long as the base text" }]);
  }
  out.push(...placed(found, pairs));
  return out;
}

// %{name} is a placeholder of its own, but not where a percent sign stands before its number.
const hasNamedPercent = (text: string, language: string) => text.includes("%{") && !putsPercentFirst(language);

const isMuchLonger = (text: string, base: string) => text.length > base.length * 5 + 40;

// Of the cases of a text, what was found in several ones once, each with its place in the text. What only
// some of them have is said with the name of the case.
function placed(found: Placed[], pairs: Pair[]): Placement[] {
  if (pairs.length === 1 && !pairs[0].view.parts.length) return found.map(({ found: it }) => asPlaced(it));
  const groups = new Map<string, Placed[]>();
  // the findings of a view share their lists, and still do afterwards
  const moved = new Map<Edit[], Edit[]>();
  const inText = (view: View, edits: Edit[]): Edit[] => {
    let own = moved.get(edits);
    if (!own) {
      own = edits.map(({ start, end, text }) => {
        const [from, to] = rangeOf(view, start, end);
        return { start: from, end: to, text };
      });
      moved.set(edits, own);
    }
    return own;
  };
  for (const { view, found: it } of found) {
    const at = it.at && view ? rangeOf(view, ...it.at) : it.at;
    const edits = it.edits && view ? inText(view, it.edits) : it.edits;
    const id = `${it.code}\n${it.detail}\n${at ?? ""}`;
    const own = { view, found: { ...it, at, edits } };
    const group = groups.get(id);
    if (group) group.push(own);
    else groups.set(id, [own]);
  }
  // a case for one number may say less than the others: "one seat"
  const full = new Set(pairs.map(({ view }) => view).filter((view) => !isAlone(view)));
  const out: Placement[] = [];
  for (const group of groups.values()) {
    const views = new Set(group.map(({ view }) => view));
    const { note: _, edits: __, ...first } = group[0].found;
    const edits = group.every(({ found }) => found.edits) ? group.map(({ found }) => found.edits!) : undefined;
    const mayLack = first.code === "missing_placeholder" || first.code === "missing_number";
    if (views.has(null) || views.size === pairs.length || (mayLack && full.size && [...full].every((view) => views.has(view)))) {
      out.push({ ...first, edits });
      continue;
    }
    // one place is one finding, and what is missing is missing in each of them
    for (const { view, found: it } of first.at ? group.slice(0, 1) : group) out.push({ ...first, ...inCase(view!, it), edits: first.at ? edits : it.edits && [it.edits] });
  }
  return out;
}

const inCase = ({ kind, form }: View, { detail, note }: Found) => ({ detail: `${detail} in the ${kind} "${form}"${note ? `, ${note}` : ""}`, form });

// Of two texts that have braces, one can be read and the other cannot.
function checkBraces(target: { text: string }, base: { text: string }): Placement[] {
  const open = ({ text }: { text: string }) => (text.match(/\{/g) ?? []).length - (text.match(/\}/g) ?? []).length;
  return open(target) === open(base) ? [] : [{ code: "brace_mismatch", detail: "The base text has a brace without its other end, and this text does not" }];
}

// ---------- what decides whether an answer of AI can be stored ----------

export type QaIssue = { code: string; detail: string };

// The placeholders of a message by what they print, null when its plurals cannot be read.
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

// `langTag` is the language of the target. People get the findings of checkText.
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
