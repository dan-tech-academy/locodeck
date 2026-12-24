// The placeholders of a text against those of its base text, in every case that people can see.
import type { Token } from "./code.ts";
import type { Edit, Found } from "./findings.ts";
import { listOf } from "./forms.ts";
import { printfIn } from "./printf.ts";
import { isAlone, namesIn, viewFor, viewsOf, type Message, type Pair, type View } from "./views.ts";

// Each placeholder that a view shows: what it is, however it is written, and where it stands.
type Hole = { id: string; written: string; start: number; end: number };

// {count}, {{count}} and %(count)s print the number of a plural just as # does.
const nameOf = (id: string) => id.replace(/^(?:%?\{+|%\()|(?:\}+|\)[a-zA-Z])$/g, "");

// `count` names the only plural around, or is "". Where the text prints one whole number, as the %d in a
// text of a phone app, that is the number of the plural.
function holesOf(view: View, count: string): Hole[] {
  const holes: Hole[] = [];
  const printf: Token[] = [];
  let unnamed = 0;
  for (const token of view.tokens) {
    const { kind, id, written, start, end } = token;
    if (kind === "printf") printf.push(token);
    else if (kind === "count") holes.push({ id, written, start, end });
    else if (kind === "hole") {
      const name = nameOf(id);
      // the app fills in one {} after the other
      const own = name === "" ? `{} ${++unnamed}` : count && name === count ? `{${count}}` : id;
      holes.push({ id: own, written, start, end });
    }
  }
  if (!printf.length) return holes;
  const args = printfIn(printf.map(({ written }) => written).join(" "));
  const whole = args.filter(([arg]) => arg.endsWith(" d"));
  for (const [i, [arg, written]] of args.entries()) {
    const id = count && whole.length === 1 && arg === whole[0][0] ? `{${count}}` : `%${arg}`;
    holes.push({ id, written, start: printf[i].start, end: printf[i].end });
  }
  return holes;
}

/** Whether a case of a plural prints its number. */
export const printsCount = (view: View): boolean => holesOf(view, view.of).some(({ id }) => id === `{${view.of}}`);

export const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

// Placeholders that lost a brace or got a space, as people and translation tools write them: "{name",
// "{ {name} }", "% s", "s%". Null unless the text has as many that look like this one as it lacks.
function repairsOf(text: string, written: string, times: number): Edit[] | null {
  let pattern = "";
  if (/^%?\{/.test(written)) {
    const name = written.replace(/^%?[{\s]+|[}\s]+$/g, "");
    const word = escaped(name).replace(/\s+/g, "\\s{1,9}");
    if (name) pattern = `[%％]?(?:[{｛]\\s{0,3}){1,3}${word}(?![\\p{L}\\p{N}_])(?:\\s{0,3}[}｝]){0,3}|(?<![\\p{L}\\p{N}_])${word}(?:\\s{0,3}[}｝]){1,3}`;
  } else if (written.startsWith("%")) {
    const [, place, rest] = /^%(?:(\d+)\$)?(.*)$/.exec(written) ?? [];
    if (rest) pattern = `[%％]\\s{0,2}${place ? `${place}\\s{0,2}[$＄]\\s{0,2}` : ""}${escaped(rest)}(?![\\p{L}\\p{N}])${place ? "" : `|(?<![\\p{L}\\p{N}%])${escaped(rest)}[%％]`}`;
  }
  if (!pattern) return null;
  const found = [...text.matchAll(new RegExp(pattern, "giu"))].filter((m) => m[0] !== written);
  return found.length === times ? found.map((m) => ({ start: m.index, end: m.index + m[0].length, text: written })) : null;
}

// "{Name}" and "{{name}}" are the same but for how they are written
const letters = (written: string) => written.toLowerCase().replace(/[^\p{L}\p{N}@]/gu, "");

// "%5i" in Turkish is "5%" with an ending
function isPercent(written: string, source: string): boolean {
  const number = /^%(\d+)[a-zA-Z]$/.exec(written)?.[1];
  return !!number && [`${number}%`, `${number} %`].some((it) => source.includes(it));
}

// "%2d$" was meant to be "%2$d"
const withDollar = (text: string, end: number, meant: string) => (/^%\d+\$/.test(meant) && text[end] === "$" ? end + 1 : end);

export type Placed = { view: View | null; found: Found };

export function checkPlaceholders(source: Message, target: Message, pairs: Pair[]): Placed[] {
  const counted = new Set([...source.blocks, ...target.blocks].filter(({ kind }) => kind !== "select").map(({ name }) => name));
  const count = counted.size === 1 ? [...counted][0] : "";
  const shown = pairs.map(({ view, base, values }) => ({ view, values, holes: holesOf(view, count), wanted: holesOf(base!, count) }));
  if (!source.blocks.length && !target.blocks.length && shown.every(({ holes, wanted }) => !holes.length && !wanted.length)) return [];

  // What the app has for this text, whichever case the base text prints it in. A plural or a select asks
  // for its value by name too.
  const known = new Map<string, string>();
  const know = ({ id, written }: { id: string; written: string }) => known.has(id) || known.set(id, written);
  for (const { wanted } of shown) wanted.forEach(know);
  if (source.blocks.length) for (const { view } of viewsOf(source)) holesOf(view, count).forEach(know);
  const asks = (message: Message) => (message.blocks.length ? [...namesIn(message)].filter((name) => message.blocks.some((block) => block.name === name)) : []);
  for (const name of asks(source)) know({ id: `{${name}}`, written: `{${name}}` });
  const got = new Set([...shown.flatMap(({ holes }) => holes.map(({ id }) => id)), ...asks(target).map((name) => `{${name}}`)]);

  const missing = new Map([...known].filter(([id]) => !got.has(id)));
  const extra = new Map<string, string>();
  for (const { holes } of shown) for (const { id, written } of holes) if (!known.has(id) && !isPercent(written, source.text)) extra.set(id, written);

  const out: Placed[] = [];
  const add = (view: View | null, found: Found) => out.push({ view, found });

  // %d and %s that changed places print the wrong values, or stop the app
  const kinds = (ids: Iterable<string>) => [...ids].map((id) => id.replace(/^%\d+/, "%")).sort().join();
  if (missing.size > 1 && [...missing.keys()].every((id) => /^%\d/.test(id)) && kinds(missing.keys()) === kinds(extra.keys())) {
    const placed = [...missing].map(([id, written]) => (written.includes("$") ? written : `%${parseInt(id.slice(1))}$${written.slice(1)}`));
    add(null, {
      code: "missing_placeholder",
      detail: `${[...missing.values()].join(" and ")} changed places. In a new order they are written ${placed.join(" and ")}`,
    });
    return out;
  }

  // Which of the missing ones each of the others was meant to be: the one with the same letters, or the
  // only one that is left.
  const meant = new Map<string, string>();
  const left = new Map(missing);
  for (const [id, written] of extra) {
    const same = [...left].filter(([, it]) => letters(it) === letters(written));
    if (same.length !== 1) continue;
    meant.set(id, same[0][1]);
    left.delete(same[0][0]);
  }
  const unclear = [...extra.keys()].filter((id) => !meant.has(id));
  if (left.size === 1 && unclear.length === 1) {
    const [[id, written]] = left;
    meant.set(unclear[0], written);
    left.delete(id);
  }
  // "{n, plural, one {# file other {# files}}" lacks a brace of its own, and no placeholder
  const clear = meant.size === extra.size && !(target.fault && source.blocks.length);

  const lost = [...left.values()];
  for (const { view, holes } of shown) {
    const repairs = [...new Set(lost)].map((written) => repairsOf(view.text, written, lost.filter((it) => it === written).length));
    const edits =
      clear && !repairs.includes(null) && extra.size + repairs.length
        ? [...holes.filter(({ id }) => meant.has(id)).map(({ id, start, end }) => ({ start, end: withDollar(view.text, end, meant.get(id)!), text: meant.get(id)! })), ...repairs.flatMap((it) => it ?? [])]
        : undefined;
    for (const { id, written, start, end } of holes) {
      if (extra.has(id)) add(view, { code: "extra_placeholder", detail: `${written} is not in the base text`, at: [start, end], edits });
    }
    for (const written of missing.values()) add(view, { code: "missing_placeholder", detail: `${written} is missing`, edits });
  }
  for (const name of asks(target)) {
    if (!known.has(`{${name}}`)) add(null, { code: "extra_placeholder", detail: `{${name}} is not in the base text` });
  }

  for (const { view, values, holes, wanted } of shown) {
    const own = new Set(holes.map(({ id }) => id));
    const needed = new Map(wanted.map((hole) => [hole.id, hole]));
    const number = view.kind === "form" ? `{${view.of}}` : "";
    // "One seat" says its number without it, and is wrong for the 21 seats that Russian counts in the same form.
    if (number && !own.has(number)) {
      needed.delete(number);
      if (!isAlone(view)) {
        const other = viewFor(source, new Map([...values, [view.of, view.numbers.at(-1) ?? values.get(view.of)!]]));
        const hole = holesOf(other, count).find(({ id }) => id === number);
        if (hole) needed.set(number, hole);
      }
    }
    // what stands in another case, and is needed in this one too
    for (const { id, written } of needed.values()) {
      if (own.has(id) || !got.has(id)) continue;
      const note = id === number && view.numbers.length > 1 ? `which stands for ${listOf(view.numbers)}` : undefined;
      add(view, { code: "missing_placeholder", detail: `${written} is missing`, note });
    }
    // where %d prints a value, a percent sign is written twice, and one alone can stop the app
    if (source.text.includes("%%") && wanted.some(({ written }) => written.startsWith("%")) && !view.plain.includes("%%")) {
      const edits = [...view.plain.matchAll(/%/g)].map(({ index }) => ({ start: index, end: index + 1, text: "%%" }));
      if (edits.length) add(view, { code: "missing_placeholder", detail: "A percent sign is written %% in this text", at: [edits[0].start, edits[0].end], edits });
    }
  }
  return out;
}
