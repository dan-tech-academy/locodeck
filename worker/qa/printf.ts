// The placeholders of Android and iOS texts, such as %s, %1$d, %@ and %lld.

// A flag may be a space there, but "20% discount" has one too, so that is not looked for. %(name)s is
// Python's, not one of these, and "%-o" of the Hungarian "20%-os" is none either: a - is about a width. A
// row of 100,000 zeros would take minutes without the limits on what repeats.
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
