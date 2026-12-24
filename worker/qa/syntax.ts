// A text that no app can read, and one that has more characters than it may have.
import type { Found } from "./findings.ts";
import type { Message, Pair } from "./views.ts";

// The first brace that has no other end.
function looseBrace(text: string): { sign: string; at: number } | null {
  const open: number[] = [];
  for (const { index, 0: sign } of text.matchAll(/[{}]/g)) {
    if (sign === "{") open.push(index);
    else if (open.pop() === undefined) return { sign, at: index };
  }
  return open.length ? { sign: "{", at: open[open.length - 1] } : null;
}

export function checkFault({ text, fault }: Message): Found[] {
  const loose = looseBrace(text);
  if (!loose) return [{ code: "malformed_text", detail: fault }];
  const { sign, at } = loose;
  return [{ code: "malformed_text", detail: sign === "{" ? "A { is never closed" : "A } has no { before it", at: [at, at + 1] }];
}

// The characters as people count them: an emoji of two units is one.
const lengthOf = (text: string) => {
  let pairs = 0;
  for (let i = 0; i < text.length; i++) if ((text.charCodeAt(i) & 0xfc00) === 0xdc00) pairs++;
  return text.length - pairs;
};

// Of a plural the longest form counts, and a placeholder as it is written.
export function checkLength(pairs: Pair[], most: number): Found[] {
  let longest = 0;
  let form = "";
  for (const { view } of pairs) {
    const length = lengthOf(view.text);
    if (length > longest) [longest, form] = [length, view.form];
  }
  if (longest <= most) return [];
  return [{ code: "too_long", detail: `${longest} characters${form ? ` in "${form}"` : ""}, and ${most} is the limit` }];
}
