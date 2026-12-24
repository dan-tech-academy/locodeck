// Which strings of a project stand near one another in its app, judged by their keys: what surrounds a text
// tells a translator what it means. Pure, so that any list of strings will do.

// At most so many for each string
const MOST_NEAR = 8;
// A namespace with few strings is one screen or two, so all of it is near, whatever the keys are.
const ONE_SCREEN = 20;

// The parts of a key: "checkout.payTitle" has checkout, pay and Title, "t_012" has t and 012.
const partsOf = (key: string) => key.match(/\p{Lu}?[\p{Ll}\p{Lo}\p{M}]+|\p{Lu}+(?!\p{Ll})|\p{N}+/gu) ?? [];

// the numbers in keys count: t_9 comes before t_10
const inOrder = new Intl.Collator("en", { numeric: true });

function shared(a: string[], b: string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

// For each of the keys that are asked for, the strings that stand near it: those whose keys share the longest
// beginning with it, and of these the closest ones on both sides, in the order of the keys. `strings` are
// those of one namespace. A key that shares its beginning with no other has none.
export function nearStrings<T extends { key: string; text: string }>(strings: T[], keys: string[], most = MOST_NEAR): Map<string, T[]> {
  const sorted = strings
    .filter(({ text }) => text.trim())
    .map((it) => ({ it, parts: partsOf(it.key) }))
    .sort((a, b) => compareParts(a.parts, b.parts) || (a.it.key < b.it.key ? -1 : 1));
  const places = new Map(sorted.map(({ it }, i) => [it.key, i]));
  const least = sorted.length <= ONE_SCREEN ? 0 : 1;
  const near = new Map<string, T[]>();
  for (const key of keys) {
    const at = places.get(key);
    if (at === undefined) continue;
    const { parts } = sorted[at];
    const beside = (i: number) => (i >= 0 && i < sorted.length ? shared(parts, sorted[i].parts) : -1);
    // the strings are in order, so the ones that share most are those next to it
    let from = at;
    let to = at;
    while (to - from < most) {
      const before = beside(from - 1);
      const after = beside(to + 1);
      if (Math.max(before, after) < least) break;
      if (before > after || (before === after && at - from < to - at)) from--;
      else to++;
    }
    near.set(key, sorted.slice(from, to + 1).filter((_, i) => from + i !== at).map(({ it }) => it));
  }
  return near;
}

// The order of keys in which strings that belong together stand side by side.
export const compareKeys = (a: string, b: string) => compareParts(partsOf(a), partsOf(b)) || (a < b ? -1 : a > b ? 1 : 0);

function compareParts(a: string[], b: string[]): number {
  const n = shared(a, b);
  return n < a.length && n < b.length ? inOrder.compare(a[n], b[n]) || (a[n] < b[n] ? -1 : 1) : a.length - b.length;
}
