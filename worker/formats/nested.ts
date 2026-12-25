// Files whose texts stand in groups of groups: JSON, i18next, YAML and the YAML of Rails. This part
// works out what the strings of a file are and what has to change in it. How a value is written is for
// json.ts and yaml.ts.
import { formsOf } from "../qa.ts";
import { QUANTITIES, Unfit, hasCases, reasonOf, refusal } from "../mobile/shared.ts";
import type { FileStrings, LeftOut } from "../mobile/shared.ts";
import { err } from "../util.ts";
import { pluralFrom, pluralTo, sameText, toIcu } from "./placeholders.ts";
import type { Notation } from "./placeholders.ts";
import { leavesFile, sourceIn, textIn } from "./types.ts";
import type { Task } from "./types.ts";

// ---------- a file ----------

// One value of a file: a text, a group, a list, nothing at all, or something that is no text, with the reason.
export type Value = {
  text?: string;
  members?: Member[];
  items?: Value[];
  empty?: boolean;
  why?: string;
  // for one that stands in another place of the file, as a YAML alias does: the name and the value of that
  // place, and how a text of its own can come here, in place of the alias or beside it, if at all
  shared?: { name: string; origin: Value; own: "replace" | "add" | null };
  // the name by which other places use this one, so that it cannot go
  used?: string;
};
export type Member = { name: string; value: Value };

// A value to write. Null is a place in a list that has no text.
export type Fresh = string | null | { members: [string, Fresh][] } | { items: Fresh[] };

export type Changes = {
  texts: Map<Value, string>;
  gone: Set<Member>;
  // behind `after`, or at the end of the group
  added: { to: Value; after?: Member; name: string; value: Fresh }[];
  appended: { to: Value; value: Fresh }[];
};

export type Dialect = {
  // how placeholders are written, or null where a text is ICU as it stands
  notation: Notation | null;
  // where the forms of a plural stand: in names beside each other (files_one, files_other), or in a group
  plurals: "names" | "group" | null;
  lists: boolean;
  // whether every key is one name, with its dots
  flat: boolean;
};

// ---------- the strings in it ----------

type Part = { value: Value; member: Member | null };
type Unit = { key: string; kind: "text" | "plural" | "ordinal"; text: string; parts: Map<string, Part>; group: Value; inList: boolean; earlier: Member[] };
type Strings = { units: Map<string, Unit>; reasons: Map<string, string>; known: Set<string>; places: Map<string, Value> };

const PLURAL_NAME = /^([^]+)_(zero|one|two|few|many|other)$/;
const ORDINAL_END = "_ordinal";
// longer than any text that a project holds
const MAX_TEXT = 200_000;
const AGAIN = "is in the file more than once, and the last one counts";

// What the project says of its strings. A plural and strings with the names of its forms look alike, files_other
// or other in the group files, and this settles which one stands there.
type Known = {
  isKey: (key: string) => boolean;
  // the plurals with a text in the language, by how the names of their forms begin
  stems: ReadonlyMap<string, string>;
};
const NOTHING: Known = { isKey: () => false, stems: new Map() };

function stringsOf(root: Value, dialect: Dialect, language: string, { isKey, stems }: Known = NOTHING): Strings {
  const { notation } = dialect;
  const units = new Map<string, Unit>();
  const reasons = new Map<string, string>();
  const known = new Set<string>();
  const places = new Map<string, Value>();

  const add = (key: string, kind: Unit["kind"], parts: Unit["parts"], group: Value, inList: boolean) => {
    // of a name that stands twice the last one counts, and the ones before it go with it
    const before = units.get(key);
    const earlier = before ? [...before.earlier, ...[...before.parts.values()].flatMap(({ member }) => member ?? [])] : [];
    if (before) reasons.set(key, AGAIN);
    known.add(key);
    try {
      for (const part of parts.values()) if ((part.value.text?.length ?? 0) > MAX_TEXT) throw new Unfit("is too long for a text");
      let text = parts.get("other")?.value.text ?? "";
      if (kind === "text") text = notation ? toIcu(notation, text) : text;
      else text = pluralFrom(notation!, new Map([...parts].map(([name, part]) => [name, part.value.text!])), language, kind === "ordinal");
      const reason = refusal(key, text);
      if (reason) throw new Unfit(reason);
      if (reasons.get(key) !== AGAIN) reasons.delete(key);
      units.set(key, { key, kind, text, parts, group, inList, earlier });
    } catch (e) {
      units.delete(key);
      reasons.set(key, reasonOf(e));
    }
  };
  const single = (value: Value, member: Member | null) => new Map([["other", { value, member }]]);

  // The members of a group that are the forms of one plural, each by its category. All of them have to be
  // texts, and one of them "other", which every language has.
  const pluralsIn = (group: Value, prefix: string) => {
    const found = new Map<string, Map<string, Part>>();
    const names = new Map(group.members!.map((m) => [m.name, m]));
    for (const member of names.values()) {
      const [, base, category] = PLURAL_NAME.exec(member.name) ?? [];
      if (!base) continue;
      if (!found.has(base)) found.set(base, new Map());
      found.get(base)!.set(category, { value: member.value, member });
    }
    const all = new Map<string, { key: string; kind: Unit["kind"]; parts: Map<string, Part> }>();
    let sorted: string[] | undefined;
    // Whether another name than `base`_other begins like it. In order they stand together.
    const hasBeside = (base: string): boolean => {
      sorted ??= [...names.keys()].sort();
      let [low, high] = [0, sorted.length];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle] < `${base}_`) low = middle + 1;
        else high = middle;
      }
      return sorted.slice(low, low + 2).some((name) => name.startsWith(`${base}_`) && name !== `${base}_other`);
    };
    const isPlural = (base: string, parts: Map<string, Part>): boolean => {
      const other = parts.get("other")?.value.text;
      if (other === undefined || [...parts.values()].some((part) => part.value.text === undefined)) return false;
      if (isKey(`${prefix}${base}_other`) && !stems.has(prefix + base)) return false;
      if (parts.size > 1 || base.endsWith(ORDINAL_END) || isKey(prefix + base) || /\{\{-?\s*count\b/.test(other)) return true;
      // Alone it is a plural in a language with one form, unless it is the last of a row: reason_spam, reason_other
      return [...formsOf(language).cardinal.keys()].join() === "other" && !hasBeside(base);
    };
    const taken = (name: string) => names.get(name)?.value.text !== undefined;
    for (const [base, parts] of found) {
      if (taken(base) || base.endsWith(ORDINAL_END) || !isPlural(base, parts)) continue;
      all.set(base, { key: prefix + base, kind: "plural", parts });
    }
    for (const [full, parts] of found) {
      const base = full.slice(0, -ORDINAL_END.length);
      if (!full.endsWith(ORDINAL_END) || !base || taken(full) || !isPlural(full, parts)) continue;
      // the ordinal has the name for itself, unless the plural or a text has it already
      const name = all.has(base) || taken(base) || isKey(prefix + full) ? full : base;
      all.set(name, { key: prefix + name, kind: "ordinal", parts });
    }
    const first = new Map([...all.values()].map((plural) => [[...plural.parts.values()][0].member!, plural]));
    const members = new Set([...all.values()].flatMap((plural) => [...plural.parts.values()].map((part) => part.member!)));
    return { first, members };
  };

  const isPluralGroup = (key: string, members: Member[]) =>
    members.some((m) => m.name === "other") &&
    members.every((m) => QUANTITIES.includes(m.name) && m.value.text !== undefined) &&
    !(isKey(`${key}.other`) && !stems.has(key));

  const visit = (value: Value, key: string, member: Member | null, group: Value, inList: boolean) => {
    known.add(key);
    places.set(key, value);
    if (value.text !== undefined) return add(key, "text", single(value, member), group, inList);
    if (value.members) {
      if (dialect.flat) return void reasons.set(key, "is a group of strings, and this format has none");
      if (dialect.plurals === "group" && isPluralGroup(key, value.members)) {
        for (const m of value.members) known.add(`${key}.${m.name}`);
        return add(key, "plural", new Map(value.members.map((m) => [m.name, { value: m.value, member: m }])), value, inList);
      }
      return walk(value, `${key}.`, inList);
    }
    if (value.items && dialect.lists) return value.items.forEach((item, i) => visit(item, `${key}[${i}]`, null, value, true));
    if (value.items) reasons.set(key, "is a list");
    else if (value.why) reasons.set(key, value.why);
    else if (value.empty && member) reasons.set(key, "has no text");
  };
  const walk = (group: Value, prefix: string, inList: boolean) => {
    const plurals = dialect.plurals === "names" ? pluralsIn(group, prefix) : null;
    for (const member of group.members!) {
      const plural = plurals?.first.get(member);
      if (plural) add(plural.key, plural.kind, plural.parts, group, inList);
      if (plurals?.members.has(member)) known.add(prefix + member.name);
      else visit(member.value, prefix + member.name, member, group, inList);
    }
  };
  walk(root, "", false);
  return { units, reasons, known, places };
}

/** `isPlural` tells the plurals of the project: files_other alone is one of them, or a string of its own. */
export function readNested(root: Value, dialect: Dialect, language: string, isPlural = NOTHING.isKey): FileStrings {
  const { units, reasons, known } = stringsOf(root, dialect, language, { ...NOTHING, isKey: isPlural });
  return {
    entries: [...units.values()].map(({ key, text }) => ({ key, text })),
    unread: [...reasons].map(([key, reason]) => ({ key, reason })),
    has: (key) => known.has(key),
  };
}

// ---------- what is to change ----------

const copyOf = (value: Value) => `is a copy of &${value.shared!.name} in the file, which says something else`;

// Every form that the language has. For one file an app asks for files_one, and where that is missing it
// does not take files_other.
function allForms(forms: ReadonlyMap<string, string>, language: string, ordinal: boolean): Map<string, string> {
  const names = formsOf(language)[ordinal ? "ordinal" : "cardinal"].keys();
  return new Map([...[...names].map((name): [string, string] => [name, forms.get("other")!]), ...forms]);
}

// How the names of the forms begin, up to _one and _other
const stemOf = (key: string, ordinal: boolean) => (ordinal && !key.endsWith(ORDINAL_END) ? key + ORDINAL_END : key);

// The plurals that the file is to have, by their stems: without a text in its language there is none, and what
// stands under the names of the forms belongs to other strings. One that the file has no place for is none here.
function stemsOf({ notation, plurals }: Dialect, { strings, language, base }: Task): Map<string, string> {
  const stems = new Map<string, string>();
  if (!notation || !plurals) return stems;
  const byName = plurals === "names";
  for (const [key, texts] of strings) {
    const [text, source] = [texts[language] ?? "", texts[base] ?? ""];
    if (!text || !hasCases(source || text)) continue;
    try {
      const plural = pluralTo(notation, text, language, byName) ?? pluralTo(notation, source, base, byName);
      if (plural) stems.set(byName ? stemOf(key, plural.ordinal) : key, key);
    } catch (e) {
      reasonOf(e);
    }
  }
  return stems;
}

// The names of the forms in the order that people write them
const inOrder = (names: Iterable<string>) => [...names].sort((a, b) => QUANTITIES.indexOf(a) - QUANTITIES.indexOf(b));

export function changesFor(root: Value, dialect: Dialect, task: Task): { changes: Changes; leftOut: LeftOut[]; total: number } {
  const { notation } = dialect;
  const { strings, language, base } = task;
  // the texts would stand beside the groups, and nothing would read both
  if (dialect.flat && root.members!.some((m) => m.value.members?.length)) {
    throw err(400, "validation", "data has groups of strings, and this format has none. Name the format that has them, or take the file away to begin a new one");
  }
  const stems = stemsOf(dialect, task);
  const isKey = (key: string) => strings.has(key);
  const { units, reasons, known, places } = stringsOf(root, dialect, language, { isKey, stems });
  const changes: Changes = { texts: new Map(), gone: new Set(), added: [], appended: [] };
  const leftOut: LeftOut[] = [];
  const leave = (key: string, reason: string) => leftOut.push({ key, language, reason });
  let total = 0;
  const written = (text: string) => (notation ? notation.write(text, false) : text);
  const platform = notation?.platform ?? "";

  // What the file is to say in the place of a text or of the forms of a plural
  const partsFor = (unit: Unit, text: string): Map<string, string> => {
    const plural = notation && pluralTo(notation, text, language, dialect.plurals === "names");
    if (unit.kind === "text") {
      if (plural) throw new Unfit("is a plural, and one text in the file");
      return new Map([["other", written(text)]]);
    }
    if (!plural) return allForms(new Map([["other", notation!.write(text, true)]]), language, unit.kind === "ordinal");
    if (plural.ordinal !== (unit.kind === "ordinal")) throw new Unfit(`counts in another way than it does in the file`);
    return allForms(plural.forms, language, plural.ordinal);
  };

  // Texts that another place of the file lends: where that place is to say something else in the end, they
  // get one of their own.
  const lent: { unit: Unit; part: Part; wanted: string }[] = [];
  const update = (unit: Unit, want: Map<string, string>) => {
    const { parts, group } = unit;
    const added = inOrder(want.keys()).filter((name) => !parts.has(name));
    if (group.shared && (added.length || [...parts.keys()].some((name) => !want.has(name)))) throw new Unfit(copyOf(group));
    let last: Member | undefined;
    for (const [name, part] of parts) {
      const wanted = want.get(name);
      if (wanted === undefined) changes.gone.add(part.member!);
      else if (part.value.shared) lent.push({ unit, part, wanted });
      else if (!sameText(notation, part.value.text!, wanted, unit.kind !== "text")) changes.texts.set(part.value, wanted);
      if (wanted !== undefined && part.member) last = part.member;
    }
    const [stem] = dialect.plurals === "names" && added.length ? PLURAL_NAME.exec([...parts.values()][0].member!.name)!.slice(1) : [];
    for (const name of added) {
      const before = inOrder([...parts.keys(), name]).slice(0, -1);
      const after = before.slice(0, before.indexOf(name) + 1 || undefined).findLast((other) => parts.has(other) && want.has(other));
      changes.added.push({ to: group, after: (after && parts.get(after)!.member) || last, name: stem === undefined ? name : `${stem}_${name}`, value: want.get(name)! });
    }
  };

  for (const unit of units.values()) {
    const { key, parts } = unit;
    const text = textIn(task, key);
    try {
      if (text) {
        const current = () => new Map([...parts].map(([name, part]) => [name, part.value.text!]));
        update(unit, text === unit.text ? current() : partsFor(unit, text));
        total++;
      } else if ((unit.text || task.deleted.has(key)) && leavesFile(task, key) && (reasons.get(key) ?? AGAIN) === AGAIN) {
        if (unit.inList) throw new Unfit("has no text, and the items of a list keep their places");
        const used = [...parts.values()].find((part) => part.value.used)?.value.used;
        if (used) throw new Unfit(`has no text, and other strings of the file use it as &${used}`);
        // an alias can go, and what a group takes over from another one cannot
        const lentBy = [...parts.values()].find(({ value: { shared } }) => shared && shared.own !== "replace")?.value.shared;
        if (lentBy) throw new Unfit(`has no text, and is a copy of &${lentBy.name} in the file`);
        for (const member of [...unit.earlier, ...[...parts.values()].map((part) => part.member!)]) changes.gone.add(member);
      }
    } catch (e) {
      leave(key, reasonOf(e));
    }
  }
  const named = new Set<string>();
  const goes = new Set([...changes.gone].map((m) => m.value));
  for (const { unit, part, wanted } of lent) {
    const { origin, own } = part.value.shared!;
    if (!goes.has(origin) && sameText(notation, changes.texts.get(origin) ?? origin.text!, wanted, unit.kind !== "text")) continue;
    if (own === "replace") changes.texts.set(part.value, wanted);
    else if (own === "add" && !unit.group.shared) changes.added.push({ to: unit.group, name: part.member!.name, value: wanted });
    else if (!named.has(unit.key)) {
      named.add(unit.key);
      total--;
      leave(unit.key, copyOf(part.value));
    }
  }

  // ---------- the strings that are new to the file ----------

  const lists = dialect.lists && !dialect.flat ? listsOf(task) : new Map<string, List>();
  const groups = new Set([...strings.keys()].flatMap((key) => [...key.matchAll(/\./g)].map((m) => key.slice(0, m.index))));
  const flat =
    dialect.flat || (root.members!.length > 0 && root.members!.some((m) => m.name.includes(".")) && root.members!.every((m) => m.value.text !== undefined));
  const byName = new Map<Value, Map<string, Member>>();
  const namesOf = (group: Value) => {
    if (!byName.has(group)) byName.set(group, new Map((group.members ?? []).map((m) => [m.name, m])));
    return byName.get(group)!;
  };
  // an empty place that got a text is none any more
  const isGroup = (value: Value) => value.members !== undefined || (value.empty === true && !changes.texts.has(value));
  // The group or list of the file that a key belongs into, and what is left of the key there
  const placeOf = (key: string): { at: Value; rest: string } => {
    let at = root;
    let rest = key;
    while (!flat) {
      let next: Value | undefined;
      let length = 0;
      if (at.items) {
        const [head, index] = /^\[(\d{1,4})\]\.?/.exec(rest) ?? [];
        next = head ? at.items[Number(index)] : undefined;
        if (!next || (next.text === undefined && !isGroup(next) && !next.items)) return { at, rest };
        if (next.text !== undefined) throw new Unfit("belongs into a list that has a text in its place");
        length = next.items ? head!.length - (head!.endsWith(".") ? 1 : 0) : head!.length;
      } else {
        for (let end = rest.length; end > 0 && !next; end--) {
          if (rest[end] !== "." && rest[end] !== "[") continue;
          const found = namesOf(at).get(rest.slice(0, end))?.value;
          if (found && (rest[end] === "." ? isGroup(found) : dialect.lists && found.items)) {
            next = found;
            length = rest[end] === "." ? end + 1 : end;
          }
        }
      }
      if (!next) break;
      if (next.shared) throw new Unfit(copyOf(next));
      at = next;
      rest = rest.slice(length);
    }
    return { at, rest };
  };

  const fresh = new Map<Value, Entry[]>();
  const refused = new Set<string>();
  for (const key of strings.keys()) {
    const text = textIn(task, key);
    if (!text || units.has(key)) continue;
    try {
      const plural = dialect.plurals === "names" ? stems.get(PLURAL_NAME.exec(key)?.[1] ?? "") : undefined;
      if (plural !== undefined) throw new Unfit(`is a string of its own here and has the name of a form of the plural ${plural}. Delete one of the two`);
      const inFile = places.get(key);
      if (known.has(key) && !(inFile?.empty && !inFile.shared && !reasons.get(key)?.startsWith(AGAIN))) throw new Unfit(reasons.get(key) ?? "is a group of other strings in the file");
      const list = [...key.matchAll(INDEX)].map((m) => key.slice(0, m.index)).find((name) => lists.get(name)?.missing !== undefined);
      if (list !== undefined && !known.has(list)) {
        if (!refused.has(list)) leave(list, `has no text for item ${lists.get(list)!.missing}, and a list is written whole`);
        refused.add(list);
        continue;
      }
      const source = sourceIn(task, key);
      const own = notation && pluralTo(notation, text, language, dialect.plurals === "names");
      // the base language's text says how the app asks for it: with a count or without
      if (own && source && !hasCases(source)) throw new Unfit(`is a plural, and one text in ${base}`);
      const counted = own || (notation && hasCases(source) ? pluralTo(notation, source, base, dialect.plurals === "names") : null);
      let forms: Map<string, string> | null = null;
      // the names that count as its forms when the file is read again, also those that the language has no use for
      let formNames: string[] = [];
      if (counted) {
        const all = allForms(own ? own.forms : new Map([["other", notation!.write(text, true)]]), language, counted.ordinal);
        const stem = `${stemOf(key, counted.ordinal).slice(key.length)}_`;
        if (dialect.plurals === "names") formNames = QUANTITIES.map((name) => stem + name);
        if (dialect.plurals === "names" && key.endsWith("]") && lists.has(key.slice(0, key.lastIndexOf("[")))) throw new Unfit(`is a plural in a list, which ${platform} has no place for`);
        if (dialect.plurals === "group" && groups.has(key)) throw new Unfit(`is a plural and the beginning of other keys, which ${platform} has no place for`);
        forms = new Map(inOrder(all.keys()).map((name) => [dialect.plurals === "group" ? name : stem + name, all.get(name)!]));
      }
      if (inFile?.empty && !forms) changes.texts.set(inFile, written(text));
      else {
        const { at, rest } = inFile?.empty && dialect.plurals === "group" ? { at: inFile, rest: "" } : placeOf(key);
        const held = formNames.map((name) => namesOf(at).get(rest + name)).find((member) => member && !changes.gone.has(member));
        if (held) throw new Unfit(`is a plural, and its form ${held.name} is a string of its own in the file`);
        const entry = { key, rest, text: forms ? "" : written(text), forms };
        if (!fresh.has(at)) fresh.set(at, []);
        fresh.get(at)!.push(entry);
      }
      total++;
    } catch (e) {
      leave(key, reasonOf(e));
    }
  }
  for (const [at, entries] of fresh) {
    // what the group or list is called, up to where the rest of each key begins
    const start = entries[0].key.slice(0, entries[0].key.length - entries[0].rest.length);
    const taken = new Set((at.members ?? []).filter((m) => !changes.gone.has(m)).map((m) => m.name));
    const tree = grow(entries, dialect.plurals === "group", (name) => (flat ? "text" : taken.has(name) ? "text" : lists.has(start + name) ? "list" : "group"));
    if (!at.items) {
      for (const [name, value] of tree) changes.added.push({ to: at, name, value });
      continue;
    }
    // new items have to follow those that are there
    const items = new Map(tree.map(([name, value]) => [Number(name), value]));
    let next = at.items.length;
    for (; items.has(next); next++) changes.appended.push({ to: at, value: items.get(next)! });
    for (const { key, rest } of entries) {
      const index = Number(/^\[(\d+)\]/.exec(rest)?.[1]);
      if (index >= at.items.length && index < next) continue;
      total--;
      leave(key, "has no place in the list of the file");
    }
  }
  return { changes, leftOut, total };
}

// ---------- keys to groups and lists ----------

const INDEX = /\[(\d{1,4})\](?=$|[.[])/g;

// The lists that the keys of a project name, as days[0]. `missing` is an item that has no text in the
// language, when some others have one.
type List = { missing?: number };

function listsOf(task: Task): Map<string, List> {
  const { strings } = task;
  const found = new Map<string, Map<number, { text: boolean; ends: boolean; goesOn: boolean }>>();
  const groups = new Set<string>();
  for (const key of strings.keys()) {
    for (const m of key.matchAll(/\./g)) groups.add(key.slice(0, m.index));
    for (const m of key.matchAll(INDEX)) {
      const name = key.slice(0, m.index);
      if (!name) continue;
      if (!found.has(name)) found.set(name, new Map());
      const items = found.get(name)!;
      const item = items.get(Number(m[1])) ?? { text: false, ends: false, goesOn: false };
      const ends = m.index + m[0].length === key.length;
      items.set(Number(m[1]), { text: item.text || textIn(task, key) !== "", ends: item.ends || ends, goesOn: item.goesOn || !ends });
    }
  }
  const lists = new Map<string, List>();
  for (const [name, items] of found) {
    // An app reads the items by their place. One place may be empty, as Rails has it before the names of
    // the months. Where the name or an item is a text or a group as well, the keys stay as they are.
    let last = 0;
    for (const index of items.keys()) last = Math.max(last, index);
    if (last > items.size || strings.has(name) || groups.has(name) || [...items.values()].some((item) => item.ends && item.goesOn)) continue;
    const missing = [...items].find(([, item]) => !item.text)?.[0];
    lists.set(name, missing === undefined ? {} : { missing });
  }
  return lists;
}

type Entry = { key: string; rest: string; text: string; forms: Map<string, string> | null };
type Branch = { list: boolean; inner: Map<string, Branch | string> };

// The names on the way to a text. A key can be a text or a group, not both: one that begins another keeps
// its place, and the longer one stands beside it with its dots: {"nav": "...", "nav.map": "..."}. No order
// of the keys changes that, and reading such a file gives the same keys again.
function pathOf(rest: string, kindOf: (name: string, isFirst: boolean) => "text" | "list" | "group"): { name: string; index: boolean }[] {
  const path: { name: string; index: boolean }[] = [];
  let from = 0;
  for (const m of rest.matchAll(/\.|\[(\d{1,4})\](?=$|[.[])/g)) {
    const at = m.index;
    const behindIndex = at === from && path.length > 0 && path[path.length - 1].index;
    if (m[1] !== undefined) {
      // at the start, the list is the one of the file that the rest of the key belongs to
      if (at > 0 && !behindIndex && kindOf(rest.slice(0, at), path.length === 0) !== "list") continue;
      if (at > 0 && behindIndex && kindOf(rest.slice(0, at), false) !== "list") break;
      if (at > from) path.push({ name: rest.slice(from, at), index: false });
      path.push({ name: String(Number(m[1])), index: true });
      from = at + m[0].length;
    } else {
      if (!behindIndex) {
        if (kindOf(rest.slice(0, at), path.length === 0) === "text") break;
        path.push({ name: rest.slice(from, at), index: false });
      }
      from = at + 1;
    }
  }
  if (from < rest.length || !path.length || !path[path.length - 1].index) path.push({ name: rest.slice(from), index: false });
  return path;
}

// The groups and lists for the keys that are new to one group of a file
function grow(entries: Entry[], inGroup: boolean, kindOf: (name: string) => "text" | "list" | "group"): [string, Fresh][] {
  const root: Branch = { list: false, inner: new Map() };
  const texts = new Set(entries.flatMap(({ rest, forms }) => [rest, ...(forms && !inGroup ? [...forms.keys()].map((name) => rest + name) : [])]));
  for (const { rest, text, forms } of entries) {
    // only the names of the group itself can be taken by what the file has
    const path = pathOf(rest, (name, isFirst) => (texts.has(name) ? "text" : isFirst || kindOf(name) === "list" ? kindOf(name) : "group"));
    let node = root;
    const enter = (name: string) => {
      const next = node.inner.get(name);
      if (next && typeof next !== "string") return (node = next);
      const made: Branch = { list: false, inner: new Map() };
      node.inner.set(name, made);
      return (node = made);
    };
    if (forms && inGroup && !rest) {
      for (const [name, form] of forms) root.inner.set(name, form);
      continue;
    }
    const last = path[path.length - 1];
    path.forEach(({ name, index }, i) => {
      if (index) node.list = true;
      if (i < path.length - 1) enter(name);
    });
    if (!forms) node.inner.set(last.name, text);
    else if (inGroup) {
      enter(last.name);
      for (const [name, form] of forms) node.inner.set(name, form);
    } else for (const [name, form] of forms) node.inner.set(last.name + name, form);
  }
  const finish = (value: Branch | string): Fresh => {
    if (typeof value === "string") return value;
    if (!value.list) return { members: [...value.inner].map(([name, inner]): [string, Fresh] => [name, finish(inner)]) };
    let size = 0;
    for (const name of value.inner.keys()) size = Math.max(size, Number(name) + 1);
    return { items: Array.from({ length: size }, (_, i) => (value.inner.has(String(i)) ? finish(value.inner.get(String(i))!) : null)) };
  };
  return [...root.inner].map(([name, value]): [string, Fresh] => [name, finish(value)]);
}
