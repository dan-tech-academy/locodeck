// The MCP tools that go over many strings, a request of the API after the other: bulk_update, undo_operation
// and create_keys (worker/mcp.ts). They get the API as a function, and answer with counts and a few names, as
// a model reads every word of an answer.

import { stringsAtOnce } from "./operations.ts";
import { encodeKeyCursor } from "./util.ts";

// Calls a route as the tool's caller, and throws a ToolFailure when it refuses.
export type Api = (method: string, path: string, opts?: { query?: Record<string, unknown>; body?: unknown }) => Promise<any>;
export type Args = Record<string, any>;

// A tool ran but could not do what was asked: reported to the model as a tool result with
// isError, so it can correct itself (bad arguments, unknown key, missing permission, ...).
export class ToolFailure extends Error {
  // a plain field, not a constructor parameter property: Node runs this file's tests by stripping the types
  data: unknown;

  constructor(message: string, data?: unknown) {
    super(message);
    this.data = data;
  }
}

export const TEXT_ACTIONS = ["approve", "unapprove", "copy", "clear", "fill", "fix"];
export const STRING_ACTIONS = ["tag", "untag", "move", "delete"];
// One call of a tool makes this many requests of 500 strings each. They fit the D1 calls that a request may
// make on the Workers Free plan (worker/util.ts), and the time a client waits for a tool.
export const BULK_REQUESTS = 2;
export const BULK_STRINGS = 500;
// The model takes seconds for many texts, so a call that fills with AI ends after this many, or after a few
// requests: looking for texts to fill counts once, and filling them twice.
export const FILL_TEXTS = 100;
const FILL_WORK = 4;
// An answer names this many strings and counts the others.
export const NAMED = 20;

type Skipped = { namespace: string; key: string; language?: string; reason: string };
type Bulk = { operation: string | null; matched: number; changed: number; changed_keys?: number; skipped: Skipped[]; undo_until?: string | null };

export const shortened = <T>(list: T[]) => list.slice(0, NAMED);
const counted = ({ skipped, ...rest }: Bulk) => ({ ...rest, skipped_count: skipped.length, skipped: shortened(skipped) });

type ApiError = { code?: string; details?: { retry_after?: number; key?: string; permission?: string } };
const errorOf = (e: unknown): ApiError => (e instanceof ToolFailure && (e.data as { error?: ApiError } | undefined)?.error) || {};

// How long to wait when a request was refused for its rate limit or because the database has too much to do, or
// null for any other error.
function secondsToWait(e: unknown): number | null {
  const { code, details } = errorOf(e);
  return code === "rate_limited" || code === "overloaded" ? (details?.retry_after ?? 10) : null;
}

/**
 * Runs `step` from `cursor` on, until it has nothing left or `more` says that the call has done enough, and
 * answers where to go on. Having to wait on the way ends it there; to any other error, `done` adds
 * what the steps before it did. `begun` is whether a step that fails did something too.
 */
async function goThrough(
  cursor: string | null,
  step: (cursor: string | null) => Promise<string | null>,
  more: (steps: number) => boolean,
  done: () => string,
  begun: () => boolean = () => false,
): Promise<{ next: string | null; wait: number }> {
  let next = cursor;
  for (let steps = 0; ; ) {
    try {
      next = await step(next);
    } catch (e) {
      if ((!steps && !begun()) || !(e instanceof ToolFailure)) throw e;
      const wait = secondsToWait(e);
      if (wait === null) throw new ToolFailure(`${e.message} ${done()}`, e.data);
      return { next, wait };
    }
    if (next === null || !more(++steps)) return { next, wait: 0 };
  }
}

// What the model reads when a call ended before everything was done.
function goOn(tool: string, { next, wait }: { next: string | null; wait: number }, operation: string | null) {
  // a step that has to wait half-way may be the first one, which has no cursor
  if (next === null && !wait) return {};
  const also = [operation && tool === "bulk_update" ? `operation "${operation}"` : "", next === null ? "" : `cursor "${next}"`].filter(Boolean);
  const [last, ...before] = also.reverse();
  return {
    note: `Not all of it is done yet. ${wait ? `Wait ${wait} seconds, then call` : "Call"} ${tool} again with the same arguments${before.map((it) => `, ${it}`).join("")}${last ? ` and ${last}` : ""}.`,
  };
}

// The filter as it was meant. An empty text is refused here, as the lists that fill reads pass it over, and every
// key would fit. Null stands for a field that is not given, as in all tools; a filter with nothing else in
// it does not say that every key is meant.
function filterOf(filter: Args | undefined): Args | undefined {
  if (!filter) return undefined;
  const given = Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== null && value !== undefined));
  const says: Args = { namespace: /\S/, q: /\S/, search: /\S/, tag: /[^\s,]/, state: /[^\s,]/, comments: /\S/ };
  const empty = Object.keys(says).find((field) => field in given && !says[field].test(given[field]));
  if (empty) throw new ToolFailure(`filter.${empty} is empty. Leave it out to look at keys whatever theirs is; {} means every key of the project`);
  if (Object.keys(filter).length && !Object.keys(given).length) throw new ToolFailure("Every field of filter is null. Give one a value, or pass {} for every key of the project");
  if (Object.keys(given).length && !given.missing && !Object.keys(says).some((field) => field in given)) {
    throw new ToolFailure("The filter narrows nothing: languages only says where state, missing, search and comments look. Add one of its other fields, or pass {} for every key of the project");
  }
  return given;
}

// What takes away what an app shows, or writes over it: delete whichever way the keys are picked, and the others
// where a filter picks them, as the caller may not know how many that finds.
const WHAT_IT_DOES: Record<string, (n: number, texts: number) => string> = {
  delete: (n) => `This would delete ${keysOf(n)}`,
  move: (n) => `This would move ${keysOf(n)} to another namespace`,
  clear: (n, texts) => `This would empty ${textsOf(texts)} of ${keysOf(n)}`,
  copy: (n, texts) => `This would write ${textsOf(texts)} of ${keysOf(n)}, over those that are there`,
};
const keysOf = (n: number) => (n === 1 ? "1 key" : `${n} keys`);
const textsOf = (n: number) => (n === 1 ? "1 text" : `${n} texts`);
const takesConfirm = ({ action, filter, only_missing }: Args) => action === "delete" || (filter && action in WHAT_IT_DOES && !only_missing);

export async function bulkUpdate(api: Api, path: string, args: Args): Promise<Record<string, unknown>> {
  // a language that is named twice would be filled again and again, as a cursor names its language
  const languagesOnce = args.languages?.filter((tag: string, i: number, all: string[]) => all.findIndex((other) => other.toLowerCase() === tag.toLowerCase()) === i);
  const a: Args = { ...args, languages: languagesOnce, filter: filterOf(args.filter) };
  const onTexts = TEXT_ACTIONS.includes(a.action);
  if (onTexts && !a.languages) throw new ToolFailure(`${a.action} needs languages: the ones whose texts it changes`);
  if (a.new_namespace != null && a.action !== "move") throw new ToolFailure(`new_namespace goes with move only, and ${a.action} was asked for`);
  if (!a.keys === !a.filter) throw new ToolFailure("Pass either keys or filter; an empty filter, {}, means every key of the project");
  const { action, languages, from, only_missing, tags, keys, filter, codes } = a;
  if (!codes === (action === "fix")) throw new ToolFailure(codes ? "codes goes with fix" : "fix needs codes: the checks of run_qa whose findings it puts right");
  if (action === "fill" && (filter?.state || filter?.comments || filter?.languages)) {
    throw new ToolFailure("fill writes only where its languages have no text: leave state, comments and languages out of the filter");
  }
  if (action === "fill" && !a.dry_run) return fillWithAi(api, path, a);
  let request: Args = { action, languages, from, only_missing, codes, tags, namespace: a.new_namespace, keys, filter };
  if (action === "fill") {
    // The AI would write where copying the base texts into the empty places would. A search finds an empty
    // text by its key or its base text only.
    const { data } = await api("GET", `${path}/languages`);
    const base = data.find((l: { is_base: boolean }) => l.is_base)?.tag;
    request = { ...request, action: "copy", from: base, only_missing: true, filter: filter && { ...filter, missing: undefined, languages: filter.search ? [base] : undefined } };
  }
  const all: Required<Bulk> = { operation: a.operation ?? null, matched: 0, changed: 0, changed_keys: 0, skipped: [], undo_until: null };
  const add = (res: Args) => {
    for (const name of ["matched", "changed", "changed_keys"] as const) all[name] += res[name];
    all.skipped.push(...res.skipped);
  };
  if (a.dry_run && action === "fix") {
    // it checks every text that it counts, so it takes as many calls as the fix itself
    const look = async (cursor: string | null) => {
      const res = await api("POST", `${path}/bulk`, { body: { ...request, cursor, dry_run: true } });
      add(res);
      return res.next_cursor;
    };
    const end = await goThrough(a.cursor ?? null, look, (steps) => steps < BULK_REQUESTS, () => "Nothing was changed.");
    const { operation, undo_until, ...seen } = counted(all) as Args;
    return { action, dry_run: true, ...seen, next_cursor: end.next, ...goOn("bulk_update", end, null) };
  }
  if (a.dry_run) {
    // The AI goes over its texts bit by bit, so fill may name more keys than one request to copy takes.
    const most = action === "fill" && keys ? stringsAtOnce(languages.length) : BULK_STRINGS;
    for (let from = 0; from < (keys?.length ?? 1); from += most) {
      add(await api("POST", `${path}/bulk`, { body: { ...request, keys: keys?.slice(from, from + most), dry_run: true } }));
    }
    const { operation, undo_until, ...seen } = counted(all) as Args;
    return { action, dry_run: true, ...seen };
  }

  if (takesConfirm(a) && !a.confirm) {
    // a key that may only write cannot count, and named the keys itself
    const would = await api("POST", `${path}/bulk`, { body: { ...request, dry_run: true } }).catch((e) => {
      const { code, details } = errorOf(e);
      if (!keys || code !== "forbidden" || details?.permission) throw e;
      return { changed: keys.length, changed_keys: keys.length };
    });
    if (!would.changed) {
      add(would);
      return { action, ...counted(all), next_cursor: null };
    }
    throw new ToolFailure(`${WHAT_IT_DOES[action](would.changed_keys, would.changed)}. Nothing was changed. Tell the user the number, and call bulk_update again with confirm: true when that is what they want`);
  }

  const step = async (cursor: string | null) => {
    const res = await api("POST", `${path}/bulk`, { body: { ...request, cursor, operation: all.operation } });
    add(res);
    all.operation = res.operation ?? all.operation;
    all.undo_until = res.undo_until ?? all.undo_until;
    return res.next_cursor;
  };
  const end = await goThrough(a.cursor ?? null, step, (steps) => steps < BULK_REQUESTS, () => soFar(all));
  return { action, ...counted(all), next_cursor: end.next, ...goOn("bulk_update", end, all.operation) };
}

const soFar = ({ changed, operation }: Bulk) =>
  operation ? `Before that, ${changed} were changed: undo_operation with operation "${operation}" takes them back.` : "Nothing was changed before that.";

type Group = { language: string; namespace: string; keys: string[]; next: string | null };

// The next empty texts of one language and one namespace, which is what a translation request takes, and where
// to go on after them. With names, `at` counts the texts that are done; with a filter it is the language
// and the cursor of its list.
async function nextGroup(api: Api, path: string, a: Args, at: string | null, most: number): Promise<Group> {
  const languages: string[] = a.languages;
  if (a.keys) {
    const names = (a.keys as Args[]).map(({ key, namespace = "default" }) => ({ key, namespace }));
    names.sort((x, y) => (x.namespace < y.namespace ? -1 : x.namespace > y.namespace ? 1 : 0));
    const texts = languages.flatMap((language) => names.map((name) => ({ language, ...name })));
    const from = Number(at ?? 0);
    const first = texts[from];
    if (!first) throw new ToolFailure("Invalid cursor");
    const rest = texts.slice(from, from + most);
    const other = rest.findIndex((text) => text.language !== first.language || text.namespace !== first.namespace);
    const keys = rest.slice(0, other < 0 ? rest.length : other).map((text) => text.key);
    const next = from + keys.length;
    return { language: first.language, namespace: first.namespace, keys, next: next < texts.length ? String(next) : null };
  }
  const [language, cursor] = at === null ? [languages[0], ""] : at.split(":");
  const place = languages.indexOf(language);
  if (place < 0) throw new ToolFailure("Invalid cursor");
  const { q, search, tag, namespace } = a.filter as Args;
  const query = { languages: language, missing: "1", q, search, tag, namespace, limit: most, cursor };
  const { data, next_cursor } = await api("GET", `${path}/translations/matrix`, { query });
  const rows = data as { namespace: string; key: string; base_text: string | null }[];
  const first = rows[0]?.namespace ?? "default";
  const same = rows.filter((row) => row.namespace === first);
  const more: string | null = same.length < rows.length ? encodeKeyCursor(first, same[same.length - 1].key) : next_cursor;
  const following = languages[place + 1];
  return {
    language,
    namespace: first,
    // without a base text there is nothing to translate
    keys: same.filter((row) => row.base_text).map((row) => row.key),
    next: more ? `${language}:${more}` : following ? `${following}:` : null,
  };
}

async function fillWithAi(api: Api, path: string, a: Args): Promise<Record<string, unknown>> {
  const all: Bulk = { operation: a.operation ?? null, matched: 0, changed: 0, skipped: [] };
  let fromMemory = 0;
  let limits: Args = {};
  let deferred = 0;
  let work = 0;
  const step = async (cursor: string | null) => {
    const { language, namespace, keys, next } = await nextGroup(api, path, a, cursor, FILL_TEXTS - all.matched);
    work++;
    if (!keys.length) return next;
    work += 2;
    const ask = (names: string[]) => {
      const body = { language, namespace, keys: names, only_missing: true, limit: FILL_TEXTS, operation: all.operation };
      return api("POST", `${path}/translate`, { body });
    };
    const translate = (names: string[]) =>
      ask(names).catch((e) => {
        // One string can be too much for the model, and would stop every call that comes to it. When the
        // others fail without it too, the model is down.
        const { code, details } = errorOf(e);
        const others = names.filter((key) => key !== details?.key);
        if (code !== "mt_unavailable" || !others.length || others.length === names.length) throw e;
        all.skipped.push({ namespace, key: details!.key!, language, reason: "failed" });
        return ask(others);
      });
    all.matched += keys.length;
    let known = false;
    const count = (res: Args) => {
      known = res.from_memory > 0 && res.from_memory === res.translated;
      all.operation = res.operation ?? all.operation;
      all.changed += res.translated;
      fromMemory += res.from_memory;
      all.skipped.push(...res.failed_keys.map((key: string) => ({ namespace, key, language, reason: "failed" })));
      limits = { mt_quota: res.mt_quota, credits: res.credits };
      return res.deferred_keys;
    };
    let left: string[] = count(await translate(keys));
    // Where only the memory gave something, AI may have been refused. Asked again for the rest, for which the
    // memory has nothing, it says why.
    if (left.length && known) left = count(await translate(left));
    deferred += left.length;
    return next;
  };
  const more = () => !deferred && work < FILL_WORK && all.matched < FILL_TEXTS;
  const end = await goThrough(a.cursor ?? null, step, more, () => soFar(all), () => all.changed > 0);
  const answer = { action: "fill", ...counted(all), from_memory: fromMemory, deferred_count: deferred, ...limits };
  if (!deferred) return { ...answer, next_cursor: end.next, ...goOn("bulk_update", end, all.operation) };
  // what is left does not fit today's limit or the owner's credits, so going on now would be refused
  return {
    ...answer,
    next_cursor: null,
    note: "The rest does not fit today's machine translation limit (mt_quota) or the AI credits of the project's owner (credits). Tell the user, and fill again later without a cursor.",
  };
}

export async function undoOperation(api: Api, path: string, a: Args): Promise<Record<string, unknown>> {
  if (!a.operation) {
    // the list of all ends after 50 and this one after 20: the caller's own are never lost behind those of others
    const [all, own] = await Promise.all([api("GET", `${path}/operations`), api("GET", `${path}/operations`, { query: { mine: "1" } })]);
    const first = own.data.slice(0, NAMED / 2);
    const others = all.data.filter(({ id }: { id: string }) => !first.some((o: { id: string }) => o.id === id));
    const data = [...first, ...others.slice(0, NAMED - first.length)].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
    const operations = data.map(({ id, ...rest }: { id: string }) => ({ operation: id, ...rest }));
    return { operations, note: operations.length ? "Nothing was undone. Pass the operation to take back." : "Nothing was done with many keys here in the last 24 hours." };
  }
  const all = { undone: 0, kept: 0, renamed: [] as { namespace: string; key: string; renamed_from: string }[] };
  const step = async (cursor: string | null) => {
    const res = await api("POST", `${path}/operations/${encodeURIComponent(a.operation)}/undo`, { body: { cursor } });
    all.undone += res.undone;
    all.kept += res.kept;
    for (const { namespace, key, renamed_from } of res.renamed ?? []) all.renamed.push({ namespace, key, renamed_from });
    return res.next_cursor;
  };
  const end = await goThrough(a.cursor ?? null, step, (steps) => steps < BULK_REQUESTS, () => `Before that, ${all.undone} were taken back. Call it again for the rest.`);
  return {
    operation: a.operation,
    undone: all.undone,
    kept: all.kept,
    renamed_count: all.renamed.length,
    renamed: shortened(all.renamed),
    next_cursor: end.next,
    ...goOn("undo_operation", end, null),
  };
}

// A request for each, and one for their texts.
export const KEYS_AT_ONCE = 20;

// Creates keys one after the other. One that is there already stays as it is, and an error on the way ends it with
// what was created until then.
export async function createKeys(api: Api, path: string, a: Args): Promise<Record<string, unknown>> {
  const wanted = (a.keys as Args[]).map(({ namespace, tags, ...rest }) => ({ ...rest, namespace: namespace || a.namespace || "default", tags: tags ?? a.tags })) as Args[];
  const nameOf = ({ namespace, key }: Args) => ({ namespace, key });
  const twice = wanted.find((k, i) => wanted.findIndex((other) => other.key === k.key && other.namespace === k.namespace) !== i);
  if (twice) throw new ToolFailure(`keys names '${twice.key}' in '${twice.namespace}' twice`);
  const created: Args[] = [];
  const existing: Args[] = [];
  let problem: ToolFailure | null = null;
  for (const { key, namespace, description, max_length, tags } of wanted) {
    try {
      await api("POST", `${path}/keys`, { body: { key, namespace, description, max_length, tags } });
      created.push({ namespace, key });
    } catch (e) {
      if (!(e instanceof ToolFailure)) throw e;
      if (errorOf(e).code === "conflict" && !(errorOf(e).details as Args | undefined)?.limit) {
        existing.push({ namespace, key });
        continue;
      }
      if (!created.length) throw e;
      problem = e;
      break;
    }
  }
  const isNew = (k: Args) => created.some((it) => it.key === k.key && it.namespace === k.namespace);
  const texts = wanted.filter((k) => k.text && isNew(k));
  let unwritten: string | null = null;
  if (texts.length) {
    try {
      const { data } = await api("GET", `${path}/languages`);
      const language = data.find((l: { is_base: boolean }) => l.is_base).tag;
      await api("PUT", `${path}/translations/batch`, { body: { items: texts.map(({ key, namespace, text }) => ({ key, namespace, language, text })) } });
    } catch (e) {
      if (!(e instanceof ToolFailure)) throw e;
      unwritten = e.message;
    }
  }
  const left = wanted.filter((k) => !isNew(k) && !existing.some((it) => it.key === k.key && it.namespace === k.namespace));
  const notes = [
    ...(existing.length ? ["Those in existing were there before and are as they were: change them with update_key and set_translations."] : []),
    ...(problem ? [`It stopped before those in left: ${problem.message}`] : []),
    ...(unwritten ? [`The new keys have no base text yet: ${unwritten} Write them with set_translations.`] : []),
  ];
  return {
    created_count: created.length,
    created,
    existing: existing.map(nameOf),
    ...(left.length ? { left: left.map(nameOf) } : {}),
    ...(notes.length ? { note: notes.join(" ") } : {}),
  };
}
