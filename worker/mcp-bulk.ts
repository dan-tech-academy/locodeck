// The MCP tools that go over many strings, a request of the API after the other: bulk_update and
// undo_operation (worker/mcp.ts). They get the API as a function, and answer with counts and a few names, as
// a model reads every word of an answer.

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

export const TEXT_ACTIONS = ["approve", "unapprove", "copy", "clear", "fill"];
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

type ApiError = { code?: string; details?: { retry_after?: number; key?: string } };
const errorOf = (e: unknown): ApiError => (e instanceof ToolFailure && (e.data as { error?: ApiError } | undefined)?.error) || {};

// How long to wait when a request was refused for its rate limit, or null for any other error.
function secondsToWait(e: unknown): number | null {
  const { code, details } = errorOf(e);
  return code === "rate_limited" ? (details?.retry_after ?? 10) : null;
}

/**
 * Runs `step` from `cursor` on, until it has nothing left or `more` says that the call has done enough, and
 * answers where to go on. A rate limit that is met on the way ends it there; to any other error, `done` adds
 * what the steps before it did.
 */
async function goThrough(
  cursor: string | null,
  step: (cursor: string | null) => Promise<string | null>,
  more: (steps: number) => boolean,
  done: () => string,
): Promise<{ next: string | null; wait: number }> {
  let next = cursor;
  for (let steps = 0; ; ) {
    try {
      next = await step(next);
    } catch (e) {
      if (!steps || !(e instanceof ToolFailure)) throw e;
      const wait = secondsToWait(e);
      if (wait === null) throw new ToolFailure(`${e.message} ${done()}`, e.data);
      return { next, wait };
    }
    if (next === null || !more(++steps)) return { next, wait: 0 };
  }
}

// What the model reads when a call ended before everything was done.
const goOn = (tool: string, { next, wait }: { next: string | null; wait: number }, operation: string | null) =>
  next === null
    ? {}
    : {
        note: `Not all of it is done yet. ${wait ? `Wait ${wait} seconds, as the rate limit is reached, then call` : "Call"} ${tool} again with the same arguments${operation && tool === "bulk_update" ? `, operation "${operation}"` : ""} and cursor "${next}".`,
      };

export async function bulkUpdate(api: Api, path: string, a: Args): Promise<Record<string, unknown>> {
  const onTexts = TEXT_ACTIONS.includes(a.action);
  if (onTexts && !a.languages) throw new ToolFailure(`${a.action} needs languages: the ones whose texts it changes`);
  if (!a.keys === !a.filter) throw new ToolFailure("Pass either keys or filter; an empty filter, {}, means every key of the project");
  const { action, languages, from, only_missing, tags, keys, filter } = a;
  if (action === "fill" && (filter?.state || filter?.languages)) {
    throw new ToolFailure("fill writes only where its languages have no text: leave state and languages out of the filter");
  }
  if (action === "fill" && !a.dry_run) return fillWithAi(api, path, a);
  let request: Args = { action, languages, from, only_missing, tags, namespace: a.new_namespace, keys, filter };
  if (action === "fill") {
    // The AI would write where copying the base texts into the empty places would. A search finds an empty
    // text by its key or its base text only.
    const { data } = await api("GET", `${path}/languages`);
    const base = data.find((l: { is_base: boolean }) => l.is_base)?.tag;
    request = { ...request, action: "copy", from: base, only_missing: true, filter: filter && { ...filter, missing: undefined, languages: [base] } };
  }
  if (a.dry_run) {
    const { operation, next_cursor, undo_until, ...seen } = await api("POST", `${path}/bulk`, { body: { ...request, dry_run: true } });
    return { ...counted(seen), action };
  }

  const all: Required<Bulk> = { operation: a.operation ?? null, matched: 0, changed: 0, changed_keys: 0, skipped: [], undo_until: null };
  const step = async (cursor: string | null) => {
    const res = await api("POST", `${path}/bulk`, { body: { ...request, cursor, operation: all.operation } });
    for (const name of ["matched", "changed", "changed_keys"] as const) all[name] += res[name];
    all.skipped.push(...res.skipped);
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
  let limits: Args = {};
  let deferred = 0;
  let work = 0;
  const step = async (cursor: string | null) => {
    const { language, namespace, keys, next } = await nextGroup(api, path, a, cursor, FILL_TEXTS - all.matched);
    work++;
    if (!keys.length) return next;
    work += 2;
    const translate = (names: string[]) => {
      const body = { language, namespace, keys: names, only_missing: true, limit: FILL_TEXTS, operation: all.operation };
      return api("POST", `${path}/translate`, { body });
    };
    const res = await translate(keys).catch((e) => {
      // One string can be too much for the model, and would stop every call that comes to it. When the
      // others fail without it too, the model is down.
      const { code, details } = errorOf(e);
      const others = keys.filter((key) => key !== details?.key);
      if (code !== "mt_unavailable" || !others.length || others.length === keys.length) throw e;
      all.skipped.push({ namespace, key: details!.key!, language, reason: "failed" });
      return translate(others);
    });
    all.operation = res.operation ?? all.operation;
    all.matched += keys.length;
    all.changed += res.translated;
    all.skipped.push(...res.failed_keys.map((key: string) => ({ namespace, key, language, reason: "failed" })));
    deferred += res.deferred_keys.length;
    limits = { mt_quota: res.mt_quota, credits: res.credits };
    return next;
  };
  const more = () => !deferred && work < FILL_WORK && all.matched < FILL_TEXTS;
  const end = await goThrough(a.cursor ?? null, step, more, () => soFar(all));
  const answer = { action: "fill", ...counted(all), deferred_count: deferred, ...limits };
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
    const { data } = await api("GET", `${path}/operations`);
    const operations = data.map(({ id, ...rest }: { id: string }) => ({ operation: id, ...rest }));
    return { operations: shortened(operations), note: operations.length ? "Nothing was undone. Pass the operation to take back." : "Nothing was done with many keys here in the last 24 hours." };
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
