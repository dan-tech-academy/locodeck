// Finds the strings that a text on the page can come from. No text carries a mark for this: what
// locodeck rendered is known word for word, and what a server rendered is compared with the messages.
import { parse, show } from "./icu.ts";
import type { Message } from "./icu.ts";
import { DEFAULT } from "./strings.ts";

export type Match = {
  namespace: string;
  key: string;
  // the language that the text is in, which is another one where the page falls back
  language: string;
  // whether this page is known to show the string, and not only one with the same words
  seen: boolean;
  // which part of the message it is, where tags cut it into several, and the values that stand in it.
  // -1 when the page alone knows it, and it takes care of its new text itself
  run: number;
  values: Record<string, string>;
};
export type Known = { namespace: string; language: string; texts?: Map<string, string> };

// A place for a value, and null for a tag
type Hole = { name: string; digits: boolean };
type Bit = string | Hole | null;

const TAG = /<\/?[A-Za-z][\w.-]*\s*\/?>/;
const MOST_WAYS = 64;
const MOST_MATCHES = 20;
// A clock on the page says something new each second.
const MOST_SEEN = 5000;

const plain = (text: string) => text.replace(/\s+/g, " ").trim();
const letters = (text: string) => text.replace(/[^\p{L}]/gu, "").length;

// Every way a message can come out: one for each case of its plurals and selects.
function waysOf(message: Message, count = ""): Bit[][] {
  let ways: Bit[][] = [[]];
  const each = (next: Bit[][]) => {
    ways = ways.flatMap((way) => next.map((more) => [...way, ...more])).slice(0, MOST_WAYS);
  };
  for (const part of message) {
    if (typeof part === "string") each([part.split(TAG).flatMap((text, i): Bit[] => (i ? [null, text] : [text]))]);
    else if (!part) each([[{ name: count, digits: true }]]);
    else if (part.cases) each([...part.cases.values()].flatMap((one) => waysOf(one, part.kind === "select" ? count : part.name)));
    else each([[{ name: part.name, digits: !!part.kind }]]);
  }
  return ways;
}

// The parts between the tags, each a list of texts and places for values
function runsOf(way: Bit[]): (string | Hole)[][] {
  const runs: (string | Hole)[][] = [[]];
  for (const bit of way) {
    const run = runs.at(-1)!;
    if (bit === null) runs.push([]);
    else if (typeof bit === "string" && typeof run.at(-1) === "string") run.push(`${run.pop()}${bit}`);
    else if (bit !== "") run.push(bit);
  }
  return runs.map((run) => {
    const tidy = run.map((bit) => (typeof bit === "string" ? bit.replace(/\s+/g, " ") : bit));
    if (typeof tidy[0] === "string") tidy[0] = tidy[0].trimStart();
    const last = tidy.length - 1;
    if (typeof tidy[last] === "string") tidy[last] = tidy[last].trimEnd();
    return tidy.filter((bit) => bit !== "");
  });
}

// The values that make the run into this text, or null. A search from left to right without going back,
// so that no text makes it slow.
function fit(run: (string | Hole)[], text: string): Record<string, string> | null {
  const values: Record<string, string> = {};
  let at = 0;
  for (let i = 0; i < run.length; i++) {
    const bit = run[i];
    if (typeof bit === "string") {
      if (!text.startsWith(bit, at)) return null;
      at += bit.length;
      continue;
    }
    const next = run[i + 1];
    let end = text.length;
    if (typeof next === "string") end = i + 2 === run.length ? (text.endsWith(next) ? end - next.length : -1) : text.indexOf(next, at + 1);
    if (end <= at) return null;
    const value = text.slice(at, end);
    if (bit.digits && !/\p{Nd}/u.test(value)) return null;
    values[bit.name] = value;
    at = end;
  }
  return at === text.length ? values : null;
}

const idOf = ({ namespace, key }: { namespace: string; key: string }) => `${namespace}\n${key}`;

export function createFinder() {
  const seen = new Map<string, Map<string, Match>>();
  let whole = new Map<string, Match[]>();
  let holed: { run: (string | Hole)[]; weight: number; match: Match }[] = [];
  const found = new Map<string, Match[]>();

  function learn(namespace: string, language: string, key: string, text: string) {
    const message = parse(text);
    const match = (run: number): Match => ({ namespace, key, language, seen: false, run, values: {} });
    const put = (words: string, run: number) => {
      const same = whole.get(words) ?? [];
      if (!same.some((one) => idOf(one) === idOf(match(run)))) whole.set(words, [...same, match(run)]);
    };
    // as it is written: for a text whose tags nobody turned into elements, and one that is no message
    if (!message || TAG.test(text)) put(plain(text), 0);
    for (const way of message ? waysOf(message) : []) {
      runsOf(way).forEach((run, i) => {
        const words = run.filter((bit) => typeof bit === "string").join("");
        if (run.length === 1 && words) put(words, i);
        // {name} alone would be every text there is
        else if (letters(words) > 1) holed.push({ run, weight: words.length, match: match(i) });
      });
    }
  }

  return {
    // What the page shows, told by the t of each part
    seen(text: string, namespace: string, key: string, language: string) {
      const words = plain(text);
      if (!words) return;
      const same = seen.get(words) ?? new Map<string, Match>();
      if (same.get(idOf({ namespace, key }))?.language === language) return;
      seen.set(words, same.set(idOf({ namespace, key }), { namespace, key, language, seen: true, run: -1, values: {} }));
      if (seen.size > MOST_SEEN) seen.delete(seen.keys().next().value!);
      found.clear();
    },

    // Every string that could be on the page, by the languages it looks in
    know(files: Known[]) {
      whole = new Map();
      holed = [];
      found.clear();
      const had = new Set<string>();
      for (const { namespace, language, texts } of files) {
        for (const [key, text] of texts ?? []) {
          const id = idOf({ namespace, key });
          if (!had.has(id)) learn(namespace, language, key, text);
          had.add(id);
        }
      }
      holed.sort((a, b) => b.weight - a.weight);
    },

    // The strings behind a text, the likely ones first
    find(text: string): Match[] {
      const words = plain(text);
      if (!words) return [];
      const known = found.get(words);
      if (known) return known;
      const out = [...(seen.get(words)?.values() ?? [])];
      const add = (match: Match) => {
        const same = out.findIndex((one) => idOf(one) === idOf(match));
        if (same < 0) out.push(match);
        // the same string, and now also which part of it
        else out[same] = { ...match, seen: out[same].seen };
      };
      whole.get(words)?.forEach(add);
      if (!out.length) {
        // a text that the app put together from several: `${t("total")}: ${sum}`
        const parts = [...seen].filter(([part]) => letters(part) && part.length > 1 && words.includes(part));
        for (const [part, matches] of parts.sort(([a], [b]) => words.indexOf(a) - words.indexOf(b))) {
          if (!parts.some(([other]) => other !== part && other.includes(part))) matches.forEach(add);
        }
      }
      if (!out.length) {
        for (const { run, match } of holed) {
          const values = fit(run, words);
          if (values) add({ ...match, values });
        }
      }
      found.set(words, out.slice(0, MOST_MATCHES));
      return found.get(words)!;
    },
  };
}

// The names of the values in a message, or of those alone that choose between cases
const namesIn = (message: Message, choosing = false): string[] =>
  message.flatMap((part) =>
    part && typeof part !== "string" ? [...(part.cases || !choosing ? [part.name] : []), ...[...(part.cases?.values() ?? [])].flatMap((one) => namesIn(one, choosing))] : [],
  );

// The same part of a new message with the values that stand on the page, or null when they do not
// give it all.
export function rewrite(text: string, { run, values }: Match, language: string): string | null {
  const message = parse(text);
  if (!message || run < 0) return run ? null : text;
  const gone = (names: string[]) => names.filter((name) => !Object.hasOwn(values, name));
  if (gone(namesIn(message, true)).length) return null;
  const all = show(message, values, { language })
    .map((piece) => (typeof piece === "string" ? piece : String(piece[0])))
    .join("");
  const words = all.split(new RegExp(TAG, "g"))[run];
  return words === undefined || gone(namesIn(message)).some((name) => words.includes(`{${name}}`)) ? null : words;
}

// The namespaces that an index.json lists
export function namespacesIn(index: unknown): string[] {
  const files = (index as { files?: unknown } | null)?.files;
  if (!files || typeof files !== "object") return [];
  return [...new Set(Object.keys(files).map((file) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : DEFAULT)))];
}
