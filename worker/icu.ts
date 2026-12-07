// Minimal ICU MessageFormat support: simple {var} placeholders and
// one-level {var, plural, one{...} other{...}} blocks (no nesting).
// validateIcu runs at write time so malformed messages are rejected early;
// formatIcu is used by the SDK and by QA tooling.
import { err } from "./util.ts";

type PluralBlock = { name: string; start: number; end: number; cases: Record<string, string> };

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
    }
    if (depth !== 0) throw err(400, "validation", `Unbalanced braces in plural block for '${m[1]}'`);
    blocks.push({ name: m[1], start, end: i, cases });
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

// Placeholder names: simple {var} plus plural variable names.
export function extractVars(text: string): string[] {
  const out = new Set<string>();
  const pluralRanges = extractPluralBlocks(text).map((b) => [b.start, b.end]);
  const re = /\{\s*([A-Za-z_][\w]*)\s*\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const inPlural = pluralRanges.some(([s, e]) => m!.index >= s && m!.index < e);
    if (!inPlural) out.add(m[1]);
  }
  for (const b of extractPluralBlocks(text)) out.add(b.name);
  return [...out].sort();
}

function selectPlural(count: number, langTag: string): string {
  try {
    return new Intl.PluralRules(langTag).select(count);
  } catch {
    return count === 1 ? "one" : "other";
  }
}

// One-level formatting: plural blocks first (with var substitution inside),
// then simple placeholders. '#' inside a plural case renders the count.
export function formatIcu(text: string, vars: Record<string, unknown>, langTag: string): string {
  let out = text;
  for (const b of extractPluralBlocks(text)) {
    const raw = vars[b.name];
    const count = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(count)) continue;
    const exact = b.cases[`=${count}`];
    const body = exact ?? b.cases[selectPlural(count, langTag)] ?? b.cases["other"] ?? "";
    const rendered = body.replace(/#/g, String(count)).replace(/\{\s*([A-Za-z_][\w]*)\s*\}/g, (_, n) =>
      vars[n] === undefined ? `{${n}}` : String(vars[n]),
    );
    out = out.slice(0, b.start) + rendered + out.slice(b.end);
  }
  return out.replace(/\{\s*([A-Za-z_][\w]*)\s*\}/g, (_, n) =>
    vars[n] === undefined ? `{${n}}` : String(vars[n]),
  );
}
