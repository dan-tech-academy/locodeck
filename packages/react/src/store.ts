// The strings that a page has, and where they come from: those that came with the app, a copy kept from
// the last visit, and the newest ones from the project's address. No React in here.
import { chainOf, DEFAULT, addressesOf, fileOf, flat, parseStrings, sameTexts } from "./strings.ts";
import type { Files } from "./strings.ts";

export type Options = {
  /** The address of the project's strings. Without one, only those that came with the app show. */
  from?: string;
  /** Such as `vi` or `vi-VN`, which falls back to `vi`. */
  language: string;
  /** The languages for a text that `language` does not have, in this order. */
  fallback?: string | readonly string[];
  /** The strings that come with the app: `{ vi, en }`, and `{ "checkout/vi": … }` for a namespace. */
  strings?: Files;
  /** For dates and times. Without one, a server and a browser can show two different ones. */
  timeZone?: string;
  /** `false` keeps no copy of the newest strings in the browser for the next visit. */
  keep?: boolean;
  /** Gets strings that did not come and texts that are no message. Without it, the console does. */
  onError?: (error: Error) => void;
};

export type Found = { text: string; language: string };

// What the page shows at one moment. It never changes: a new one takes its place.
export type Shown = {
  readonly language: string;
  readonly languages: string[];
  // whether the strings of the language are on their way and nothing of them is here yet
  readonly loading: boolean;
  // null when the text may still come, undefined when nobody has it
  readonly find: (namespace: string, key: string) => Found | null | undefined;
  // what was made for it, such as the t of each namespace
  readonly made: Map<string, unknown>;
};

export type Seen = (text: string, namespace: string, key: string, language: string) => void;

export type Store = ReturnType<typeof createStore>;

const MINUTE = 60_000;
// An answer that takes longer than this does not come any more.
const PATIENCE = 10_000;

type Texts = Map<string, string>;
type Arrival = { file: string; raw?: string; texts?: Texts; error?: Error };

// Tells apart the strings of two builds of the app
function printOf(value: unknown): string {
  const text = JSON.stringify(value) ?? "";
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return `${text.length}.${hash}`;
}

export function createStore(options: Options) {
  const { from } = options;
  let { language: wanted, strings: bundled = {} } = options;
  let language = wanted;

  // ---------- the texts of a file ----------

  const newest = new Map<string, Texts>();
  // texts that the person at the page has just changed, with what stood there before
  const edits = new Map<string, Map<string, { text: string; before?: string }>>();
  const merged = new Map<string, Texts | undefined>();

  // A copy says which strings of the app it is newer than. When a new build brings other ones, nobody
  // knows which are newer, and the copy goes.
  const keptAt = `locodeck ${from}`;
  let kept: Record<string, [print: string, raw: string] | undefined> = {};
  if (from && options.keep !== false && typeof window !== "undefined") {
    try {
      kept = Object(JSON.parse(localStorage.getItem(keptAt) ?? "{}"));
    } catch {
      // no storage, or somebody else's data in it
    }
  }

  const ofApp = (files: Files, file: string): Texts | undefined => (Object.hasOwn(files, file) ? flat(files[file]) : undefined);

  function textsOf(file: string): Texts | undefined {
    if (merged.has(file)) return merged.get(file);
    const own = ofApp(bundled, file);
    if (!newest.has(file) && kept[file]) {
      try {
        const [print, raw] = kept[file];
        if (print === printOf(bundled[file])) newest.set(file, flat(parseStrings(raw)));
      } catch {
        // a broken copy is no copy
      }
    }
    const layers = [own, newest.get(file)].filter((texts) => texts !== undefined);
    let all: Texts | undefined = layers.length > 1 ? new Map([...layers[0], ...layers[1]]) : layers[0];
    if (edits.has(file)) {
      all = new Map(all);
      for (const [key, { text }] of edits.get(file)!) text ? all.set(key, text) : all.delete(key);
    }
    merged.set(file, all);
    return all;
  }

  // ---------- what is shown ----------

  // the files that an answer came for, each with whether it was one or a failure
  const settled = new Map<string, boolean>();
  const namespaces = new Set<string>();
  const listeners = new Set<() => void>();
  let busy = !!from;
  // whether somebody asked for a text that may still come
  let missed = false;

  // whether any of the namespaces, or each of them, has something in the language itself
  const has = (tag: string, texts: (file: string) => Texts | undefined, each = false) => {
    const own = chainOf(tag);
    const inOne = (namespace: string) => own.some((language) => texts(fileOf(namespace, language)));
    return each ? [...namespaces].every(inOne) : [...namespaces].some(inOne);
  };

  function snapshot(texts: (file: string) => Texts | undefined, waits: (file: string) => boolean): Shown {
    const languages = chainOf(language, options.fallback);
    return {
      language,
      languages,
      loading: busy && (wanted !== language || !has(language, texts)),
      made: new Map(),
      find(namespace, key) {
        let coming = false;
        for (const tag of languages) {
          const file = fileOf(namespace, tag);
          const text = texts(file)?.get(key);
          if (text) return { text, language: tag };
          coming ||= waits(file);
        }
        if (!coming) return undefined;
        missed = true;
        return null;
      },
    };
  }

  const waits = (file: string) => !!from && !settled.has(file);
  const publish = () => {
    missed = false;
    now = snapshot(textsOf, waits);
    for (const listener of [...listeners]) listener();
  };

  const add = (files: Files) => {
    for (const file of Object.keys(files)) namespaces.add(file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : DEFAULT);
  };
  add(bundled);
  if (!namespaces.size) namespaces.add(DEFAULT);

  // What the server rendered, which has the strings of the app alone. The first render in a browser has
  // to say the same, and the copy of the last visit comes right after it.
  const app = bundled;
  const first = snapshot((file) => ofApp(app, file), () => !!from);
  let now = first;
  if (Object.keys(kept).length) publish();

  // ---------- asking for newer ones ----------

  const told = new Set<string>();
  function report(message: string) {
    if (told.has(message)) return;
    told.add(message);
    if (options.onError) options.onError(new Error(message));
    else console.warn(`[locodeck] ${message}`);
  }

  // The browser itself sends the ETag of the answer it has, and takes that one when nothing changed.
  async function request(file: string): Promise<Arrival> {
    try {
      // for the whole answer and not only for its beginning; a browser without it waits
      const signal = AbortSignal.timeout?.(PATIENCE);
      for (const address of addressesOf(from!, file)) {
        const answer = await fetch(address, { cache: "no-cache", credentials: "omit", signal });
        if (answer.status === 404) continue;
        if (!answer.ok) throw new Error(`status ${answer.status}`);
        const raw = await answer.text();
        return { file, raw, texts: flat(parseStrings(raw)) };
      }
      return { file };
    } catch (error) {
      return { file, error: error as Error };
    }
  }

  const asking = new Map<string, Promise<Arrival>>();
  function ask(file: string): Promise<Arrival> {
    let answer = asking.get(file);
    if (!answer) {
      answer = request(file).finally(() => asking.delete(file));
      asking.set(file, answer);
    }
    return answer;
  }

  // Takes what came in, and says whether it changes a text
  function take({ file, raw, texts, error }: Arrival): boolean {
    settled.set(file, !error);
    if (error) report(`The strings of ${file} did not come from ${from}: ${error.message}`);
    if (!texts) return false;
    const before = textsOf(file);
    for (const [key, edit] of edits.get(file) ?? []) {
      // the address has something newer than what the edit changed, maybe the edit itself
      if (texts.get(key) !== edit.before) edits.get(file)!.delete(key);
    }
    newest.set(file, texts);
    merged.delete(file);
    const own = ofApp(bundled, file);
    const copy: [string, string] | undefined = sameTexts(own, texts) ? undefined : [printOf(bundled[file]), raw!];
    if (copy?.join() !== kept[file]?.join()) {
      if (copy) kept[file] = copy;
      else delete kept[file];
      stale = true;
    }
    return !sameTexts(before, textsOf(file));
  }

  let stale = false;
  function keep() {
    if (options.keep === false || !stale) return;
    stale = false;
    try {
      if (Object.keys(kept).length) localStorage.setItem(keptAt, JSON.stringify(kept));
      else localStorage.removeItem(keptAt);
    } catch {
      // full or not allowed: the next visit starts with the strings of the app
    }
  }

  let asked = 0;

  // Asks for files. Those of the language itself show together, so that no text changes twice. The ones it
  // falls back to come in behind them, and a slow one of these holds up nothing. Done when the language is
  // here, or with `all` when every file is.
  async function bring(files: string[], all = false): Promise<void> {
    if (!from) return;
    const own = filesOf(namespaces, []);
    const first = Promise.all(files.filter((file) => own.includes(file)).map(ask));
    const rest = Promise.all(files.filter((file) => !own.includes(file)).map(ask));
    show(await first);
    const behind = rest.then((arrivals) => arrivals.length && show(arrivals));
    if (all || language !== wanted) await behind;
  }

  function show(arrivals: Arrival[]) {
    const changed = arrivals.map(take).some(Boolean);
    keep();
    const needed = filesOf(namespaces);
    if (needed.every((file) => settled.has(file))) busy = false;
    // when the new language did not come, the old one stays until it does
    const turn = language !== wanted && (has(wanted, textsOf, true) || needed.every((file) => settled.get(file)));
    if (turn) language = wanted;
    if (turn || changed || missed || now.loading) publish();
    // nothing to tell anybody, but from here on a text that is not there will not come either
    else if (now === first) now = snapshot(textsOf, waits);
  }

  const filesOf = (names: Iterable<string>, fallback = options.fallback) => [...names].flatMap((namespace) => chainOf(wanted, fallback).map((tag) => fileOf(namespace, tag)));
  // the same without those that are here
  const missing = (names: Iterable<string>) => filesOf(names).filter((file) => !settled.get(file));

  function refresh() {
    if (document.visibilityState !== "visible" || Date.now() - asked < MINUTE) return;
    asked = Date.now();
    void bring(filesOf(namespaces));
  }

  function setLanguage(to: string): Promise<void> {
    // one that did not come is asked for again
    if (to === wanted && to === language) return Promise.resolve();
    wanted = to;
    // at once when its strings are here, or when there is nowhere to get them from
    const here = !from || has(to, textsOf, true);
    if (here) language = to;
    busy = !!from;
    publish();
    const brought = bring(missing(namespaces));
    return here ? Promise.resolve() : brought;
  }

  return {
    from,
    get timeZone() {
      return options.timeZone;
    },
    first: () => first,
    now: () => now,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    report,
    setLanguage,

    // Says that a part of the page shows texts of this namespace.
    need(namespace: string) {
      namespaces.add(namespace);
      // the first ones wait for start, which asks for all of them together
      const files = asked ? missing([namespace]).filter((file) => !settled.has(file)) : [];
      if (files.length) void bring(files);
    },

    // Runs while the page is there, and returns what ends it.
    start() {
      asked = Date.now();
      void bring(missing(namespaces));
      window.addEventListener("focus", refresh);
      document.addEventListener("visibilitychange", refresh);
      return () => {
        window.removeEventListener("focus", refresh);
        document.removeEventListener("visibilitychange", refresh);
      };
    },

    // New values of what the app says
    update(next: Options) {
      const files = next.strings ?? {};
      const changed = Object.keys(files).filter((file) => !sameTexts(ofApp(bundled, file), ofApp(files, file)));
      const other = changed.length || next.timeZone !== options.timeZone || `${next.fallback}` !== `${options.fallback}`;
      options = next;
      // What is not among them any more stays: the page shows the language it had until the next one is here.
      bundled = { ...bundled, ...files };
      add(files);
      for (const file of changed) {
        // A server rendered the page again. Its strings are newer than those from when the page was opened,
        // and still can be older than the address, so that one is asked again.
        newest.delete(file);
        merged.delete(file);
        settled.delete(file);
      }
      if (!other) return;
      publish();
      if (asked) void bring(missing(namespaces));
    },

    // ---------- for editing ----------

    seen: undefined as Seen | undefined,
    // Shows the page once more and tells which string each text comes from.
    watch(seen: Seen) {
      this.seen = seen;
      publish();
    },
    // Gets the strings of more namespaces than the page asked for.
    async more(names: string[]) {
      for (const name of names) namespaces.add(name);
      await bring(missing(namespaces), true);
    },
    // Every text that is here, by the languages the page looks in
    known: () => [...namespaces].flatMap((namespace) => now.languages.map((tag) => ({ namespace, language: tag, texts: textsOf(fileOf(namespace, tag)) }))),
    edit(namespace: string, tag: string, key: string, text: string) {
      const file = fileOf(namespace, tag);
      const changes = edits.get(file) ?? new Map();
      const before = changes.has(key) ? changes.get(key)!.before : (newest.get(file) ?? ofApp(bundled, file))?.get(key);
      edits.set(file, changes.set(key, { text, before }));
      merged.delete(file);
      publish();
    },
  };
}
