// Minimal ICU MessageFormat support: simple {var} placeholders and
// one-level {var, plural, one{...} other{...}} blocks (no nesting).
// validateIcu runs at write time so malformed messages are rejected early;
// formatIcu is used by the SDK and by QA tooling.
import { err } from "./util.ts";

// `bodies` are the places in the text of what the cases hold
type PluralBlock = { name: string; start: number; end: number; cases: Record<string, string>; bodies: { start: number; end: number }[] };

// Extract plural blocks with brace matching (regexes alone cannot nest).
export function extractPluralBlocks(text: string): PluralBlock[] {
  const blocks: PluralBlock[] = [];
  const re = /\{\s*([A-Za-z_][\w]*)\s*,\s*plural\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index;
    let i = m.index + m[0].length;
    let depth = 1;
    const cases: Record<string, string> = {};
    const bodies: PluralBlock["bodies"] = [];
    // parse "selector{body}" pairs until the block closes
    while (i < text.length && depth > 0) {
      while (i < text.length && /\s/.test(text[i])) i++;
      const sel = /^([A-Za-z]+|=\d+)\s*\{/.exec(text.slice(i));
      if (!sel) {
        // next closing brace ends the block
        if (text[i] === "}") {
          depth--;
          i++;
          continue;
        }
        throw err(400, "validation", `Malformed plural block for '${m[1]}'`);
      }
      const caseName = sel[1];
      i += sel[0].length;
      depth++;
      const bodyStart = i;
      while (i < text.length && depth > 1) {
        if (text[i] === "{") depth++;
        else if (text[i] === "}") depth--;
        i++;
      }
      if (depth !== 1) throw err(400, "validation", `Unbalanced braces in plural block for '${m[1]}'`);
      cases[caseName] = text.slice(bodyStart, i - 1);
      bodies.push({ start: bodyStart, end: i - 1 });
    }
    if (depth !== 0) throw err(400, "validation", `Unbalanced braces in plural block for '${m[1]}'`);
    blocks.push({ name: m[1], start, end: i, cases, bodies });
  }
  return blocks;
}

export function validateIcu(text: string): void {
  let depth = 0;
  for (const ch of text) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (depth < 0) throw err(400, "validation", "Unbalanced braces in translation text");
  }
  if (depth !== 0) throw err(400, "validation", "Unbalanced braces in translation text");
  for (const b of extractPluralBlocks(text)) {
    if (!("other" in b.cases)) {
      throw err(400, "validation", `Plural block for '${b.name}' must include an 'other' case`);
    }
  }
}

// Placeholder names: simple {var} plus the names that plurals and selects ask for. What stands in
// the cases of those is not looked at: in {who, select, he {He} other {They}}, {He} is a text.
export function extractVars(text: string): string[] {
  const out = new Set<string>();
  // for every open brace, whether it belongs to a plural or a select
  const open: boolean[] = [];
  for (const m of text.matchAll(/\{\s*([A-Za-z_]\w*)\s*(?:\}|,\s*(plural|select|selectordinal)\s*,)|[{}]/g)) {
    if (m[0] === "}") open.pop();
    else if (m[2] || !m[1]) open.push(Boolean(m[2]));
    else if (open.includes(true)) continue;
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

function selectPlural(count: number, langTag: string): string {
  try {
    return new Intl.PluralRules(langTag).select(count);
  } catch {
    return count === 1 ? "one" : "other";
  }
}

// One-level formatting: plural blocks first (with var substitution inside),
// then simple placeholders. # inside a plural case renders the count, and '#' a plain #.
export function formatIcu(text: string, vars: Record<string, unknown>, langTag: string): string {
  let out = text;
  for (const b of extractPluralBlocks(text)) {
    const raw = vars[b.name];
    const count = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(count)) continue;
    const exact = b.cases[`=${count}`];
    const body = exact ?? b.cases[selectPlural(count, langTag)] ?? b.cases["other"] ?? "";
    const rendered = body.replace(/'#'|#/g, (mark) => (mark === "#" ? String(count) : "#")).replace(/\{\s*([A-Za-z_][\w]*)\s*\}/g, (_, n) =>
      vars[n] === undefined ? `{${n}}` : String(vars[n]),
    );
    out = out.slice(0, b.start) + rendered + out.slice(b.end);
  }
  return out.replace(/\{\s*([A-Za-z_][\w]*)\s*\}/g, (_, n) =>
    vars[n] === undefined ? `{${n}}` : String(vars[n]),
  );
}
