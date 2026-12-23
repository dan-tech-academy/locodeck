// QA checks comparing base text against a target translation.
import { extractVars, otherCases } from "./icu.ts";

export type QaIssue = { code: string; detail: string };

// Placeholders of Android and iOS texts, such as %s, %1$d, %@ and %lld. A flag may be a space there,
// but "20% discount" has one too, so that is not looked for. %(name)s is Python's, not one of these.
const PRINTF = /%%|%(?!\([^\s()]+\))(?:(\d+)\$)?[-+#0,(]*(?:\d+|\*)?(?:\.\d+)?(?:hh|h|ll|l|q|z|t|j|L)?([@sSdDiuUxXoOfFeEgGcCaApb])/g;

// The placeholders by the number of the value they print, which is their place when they name none.
// What an app puts there has to fit, so the kind counts too: a whole number, a decimal, a text.
function printfArgs(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let next = 1;
  for (const m of text.matchAll(PRINTF)) {
    if (!m[2] || (!m[1] && /\d/.test(text[m.index - 1] ?? ""))) continue; // %% and "50%off"
    const kind = /[diux]/i.test(m[2]) ? "d" : /[fega]/i.test(m[2]) ? "f" : m[2].toLowerCase();
    out.set(`${m[1] ? Number(m[1]) : next++} ${kind}`, m[0]);
  }
  return out;
}

export function qaPair(source: string, target: string): QaIssue[] {
  const issues: QaIssue[] = [];
  if (source && target === "") {
    issues.push({ code: "empty_target", detail: "Source has text but target is empty" });
    return issues;
  }
  if (!source || !target) return issues;

  const sv = extractVars(source);
  const tv = extractVars(target);
  for (const v of sv) {
    if (!tv.includes(v)) issues.push({ code: "missing_placeholder", detail: `{${v}}` });
  }
  for (const v of tv) {
    if (!sv.includes(v)) issues.push({ code: "extra_placeholder", detail: `{${v}}` });
  }

  if (printfArgs(source).size || printfArgs(target).size) {
    const wanted = printfArgs(otherCases(source));
    const got = printfArgs(otherCases(target));
    for (const [arg, detail] of wanted) if (!got.has(arg)) issues.push({ code: "missing_placeholder", detail });
    for (const [arg, detail] of got) if (!wanted.has(arg)) issues.push({ code: "extra_placeholder", detail });
  }

  const countBraces = (s: string) => (s.match(/\{/g) ?? []).length - (s.match(/\}/g) ?? []).length;
  if (countBraces(source) !== countBraces(target)) {
    issues.push({ code: "brace_mismatch", detail: "Brace structure differs from source" });
  }

  const trailing = (s: string) => /\s$/.test(s);
  if (trailing(source) !== trailing(target)) {
    issues.push({
      code: "trailing_space_mismatch",
      detail: trailing(source) ? "Target missing trailing whitespace of source" : "Target has trailing whitespace the source does not",
    });
  }

  if (source.length > 0 && target.length > source.length * 5 + 40) {
    issues.push({ code: "length_outlier", detail: `Target ${target.length} chars vs source ${source.length}` });
  }
  return issues;
}
