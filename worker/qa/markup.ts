// The tags of a text: those of HTML, the inline elements of XLIFF, and those of web apps, such as <0> and
// <link>.
import { INLINE, attributeNames } from "../tags.ts";
import type { Edit, Found } from "./findings.ts";
import { escaped } from "./placeholders.ts";
import type { Pair, View } from "./views.ts";

type Tag = {
  name: string;
  // what the same tag of the other text has as well: a number of an inline element of XLIFF counts
  id: string;
  kind: "open" | "close" | "alone";
  written: string;
  start: number;
  end: number;
};

const words = (list: string) => new Set(list.split(" "));
const HTML = words(
  "a abbr address article aside b bdi bdo big blockquote body br button caption center cite code col dd del details dfn div dl dt em figcaption figure font footer form h1 h2 h3 h4 h5 h6 " +
    "head header hr html i img input ins kbd label li main mark nav nobr ol option p pre q s samp section select small span strike strong sub summary sup table tbody td textarea tfoot th thead time tr tt u ul var video wbr",
);
// without an end tag
const VOID = words("br hr img input wbr");
// HTML takes these without their end tag
const LOOSE = words("p li td tr th dt dd option tbody thead tfoot");

function tagOf(written: string, start: number): Tag | null {
  const m = /^<(\/?)([A-Za-z][\w.:-]*|\d+)([^]*?)(\/?)>$/.exec(written);
  if (!m) return null;
  const lower = m[2].toLowerCase();
  const name = HTML.has(lower) ? lower : m[2];
  // </br> is one more way to write <br>
  const kind = VOID.has(name) || m[4] ? "alone" : m[1] ? "close" : "open";
  const number = INLINE.has(name) && m[3] && attributeNames(m[3]).includes("id") ? /\bid\s*=\s*["']([^"']*)/.exec(m[3])?.[1] : undefined;
  return { name, id: number === undefined ? name : `${name} ${number}`, kind, written, start, end: start + written.length };
}

// The tags among what looks like one. "Usage: move <file>" has none: nothing closes it, and HTML does not
// know it. `also` are the names that count because the other text has them as tags.
function tagsOf({ tokens }: View, also?: Set<string>): Tag[] {
  const all = tokens.flatMap(({ kind, written, start }) => (kind === "tag" ? (tagOf(written, start) ?? []) : []));
  if (!all.length) return all;
  const closed = new Set(all.filter(({ kind }) => kind !== "open").map(({ name }) => name));
  return all.filter(({ name }) => HTML.has(name) || closed.has(name) || also?.has(name));
}

type Fault = { id: string; detail: string; tag: Tag };

// The tags that are not closed, not opened, or closed in the wrong order.
// `loose` are those that may stay open.
function faultsOf(tags: Tag[], loose: Set<string>): Fault[] {
  const faults: Fault[] = [];
  const open: Tag[] = [];
  const waiting = new Map<string, number>();
  const count = (name: string, by: number) => waiting.set(name, (waiting.get(name) ?? 0) + by);
  // the end tags that are still to come, to tell a wrong order from a tag that is never closed
  const ahead = new Map<string, number>();
  for (const { kind, name } of tags) if (kind === "close") ahead.set(name, (ahead.get(name) ?? 0) + 1);
  // those that were closed before their turn, whose own end tag is still to come
  const early = new Map<string, number>();
  const unclosed = (tag: Tag) => loose.has(tag.name) || faults.push({ id: `<${tag.name}>`, detail: `${tag.written} is not closed`, tag });
  for (const tag of tags) {
    const { kind, name } = tag;
    if (kind === "alone") continue;
    if (kind === "open") {
      open.push(tag);
      count(name, 1);
      continue;
    }
    ahead.set(name, ahead.get(name)! - 1);
    if (early.get(name)) {
      early.set(name, early.get(name)! - 1);
      continue;
    }
    if (!waiting.get(name)) {
      faults.push({ id: `</${name}>`, detail: `${tag.written} has no <${name}> before it`, tag });
      continue;
    }
    for (;;) {
      const last = open.pop()!;
      count(last.name, -1);
      if (last.name === name) break;
      if ((ahead.get(last.name) ?? 0) > (waiting.get(last.name) ?? 0)) {
        early.set(last.name, (early.get(last.name) ?? 0) + 1);
        if (!loose.has(last.name)) faults.push({ id: `<${last.name}><${name}>`, detail: `<${last.name}> and <${name}> are closed in the wrong order`, tag });
      } else unclosed(last);
    }
  }
  open.forEach(unclosed);
  return faults;
}

function byId<T extends { id: string }>(list: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const it of list) {
    const same = out.get(it.id);
    if (same) same.push(it);
    else out.set(it.id, [it]);
  }
  return out;
}

// "</ b>" and "< b >", as translation tools write them, are no tags to a browser.
function spacedTags(text: string, tags: Tag[]): Edit[] {
  const names = [...new Set(tags.map(({ name }) => escaped(name)))].sort((a, b) => b.length - a.length);
  if (!names.length || names.length > 50 || !text.includes("<")) return [];
  const pattern = new RegExp(`<\\s{0,3}(/?)\\s{0,3}(${names.join("|")})\\s{0,3}(/?)\\s{0,3}>`, "g");
  return [...text.matchAll(pattern)]
    .filter(([written]) => /^<\s|^<\/\s/.test(written))
    .map((m) => ({ start: m.index, end: m.index + m[0].length, text: `<${m[1]}${m[2]}${m[3]}>` }));
}

// What makes the tags of a text those of the base text, where they differ in one way only.
function repairsOf(view: View, tags: Tag[], wanted: Tag[], base: View): Edit[] | undefined {
  const spaced = spacedTags(view.text, wanted);
  if (spaced.length) return spaced;
  // the same tags in the same places, one of them written wrong: "<b>Save<b>"
  if (tags.length === wanted.length) {
    const other = tags.flatMap((tag, i) => (tag.id === wanted[i].id && tag.kind === wanted[i].kind ? [] : [{ start: tag.start, end: tag.end, text: wanted[i].written, was: tag, is: wanted[i] }]));
    // one tag, or both ends of one, in the place of another
    const names = new Set(other.map(({ was, is }) => `${was.name} ${is.name}`));
    if (names.size === 1 || other.every(({ was, is }) => was.name === is.name)) return other;
    return undefined;
  }
  // the end tag at the end of the text is all that is missing
  const last = wanted.at(-1);
  if (tags.length === wanted.length - 1 && last?.kind === "close" && last.end === base.text.length && tags.every((tag, i) => tag.id === wanted[i].id && tag.kind === wanted[i].kind)) {
    return [{ start: view.text.length, end: view.text.length, text: last.written }];
  }
  return undefined;
}

export function checkTags({ view, base }: Pair): Found[] {
  if (!view.text.includes("<") && !base?.text.includes("<")) return [];
  const wanted = base ? tagsOf(base) : [];
  const names = new Set(wanted.map(({ name }) => name));
  const tags = tagsOf(view, names);
  if (!tags.length && !wanted.length) return [];
  // a text that is only a part of a sentence may be broken on purpose
  const known = byId(faultsOf(wanted, LOOSE));
  // where the base text closes each <p>, the app may count on it
  const closed = new Set(wanted.filter(({ kind }) => kind === "close").map(({ name }) => name));
  const faults = faultsOf(tags, new Set([...LOOSE].filter((name) => !closed.has(name)))).filter(({ id }) => !known.get(id)?.pop());
  const found: Found[] = [];
  let edits: Edit[] | undefined;
  let looked = !base;
  const repairs = () => {
    if (!looked && base) edits = repairsOf(view, tags, wanted, base);
    looked = true;
    return edits;
  };
  for (const { detail, tag } of faults) found.push({ code: "broken_tag", detail, at: [tag.start, tag.end], edits: repairs() });
  if (!base) return found;

  // one mistake is enough: what is not closed or opened is not reported as missing too
  const broken = new Set(faults.map(({ tag }) => tag.name));
  const starts = (list: Tag[]) => byId(list.filter(({ kind, name }) => kind !== "close" && !broken.has(name)));
  const have = starts(tags);
  const need = starts(wanted);
  for (const [id, same] of need) {
    if ((have.get(id)?.length ?? 0) < same.length) found.push({ code: "missing_tag", detail: `${same[0].written} is missing`, edits: repairs() });
  }
  for (const [id, same] of have) {
    const times = need.get(id)?.length ?? 0;
    if (same.length <= times) continue;
    const { written, start, end } = same[times];
    found.push({ code: "extra_tag", detail: `${written} is not in the base text${times ? " that often" : ""}`, at: [start, end], edits: repairs() });
  }
  return found;
}
