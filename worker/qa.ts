// QA checks comparing base text against a target translation.
import { extractVars } from "./icu.ts";

export type QaIssue = { code: string; detail: string };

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
