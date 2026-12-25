// For server components, generateMetadata and any other code on a server: no context and no code for the
// browser. It asks for the strings, since here nobody has them yet.
import * as React from "react";
import type { Key, Keys, Namespace } from "./index.ts";
import { createStore } from "./store.ts";
import type { Options } from "./store.ts";
import { addressesOf, chainOf, DEFAULT, fileOf, flat, parseStrings } from "./strings.ts";
import type { Files, Strings } from "./strings.ts";
import { translator } from "./translate.ts";
import type { Translate } from "./translate.ts";

export type { Files, Strings } from "./strings.ts";
export type { Components, RichValues, Translate, Values } from "./translate.ts";
export type { Key, Keys, Namespace };

export type ServerOptions = Omit<Options, "keep"> & {
  /** How old the strings may be, in seconds. 60 unless it is given. */
  revalidate?: number;
};

// Not every server has it.
declare const process: { env: Record<string, string | undefined> } | undefined;

// Without strings, the address said that it has none.
type Kept = { at: number; etag: string | null; strings?: Strings };
const kept = new Map<string, Kept>();
// A language can come from the address of a page, so anybody can ask for new ones without end.
const MOST_KEPT = 1000;
// A page does not wait longer than this for a file
const PATIENCE = 5000;

const onNext = () => typeof process !== "undefined" && !!process.env.NEXT_RUNTIME;
// The App Router of Next.js keeps answers itself, and has to see each request to know how long a page is
// good for. Its pages router keeps none. In the first one React comes without effects. Where this package
// is not bundled it has them, but then the fetch of Next.js is there.
const inAppRouter = () => onNext() && (!("useEffect" in React) || "__nextPatched" in fetch);

// To Next.js, a page that reads Date.now() is another one each time. This clock does not count as that.
const now = () => (onNext() ? performance.timeOrigin + performance.now() : Date.now());

function fresh(address: string, revalidate: number): Kept | undefined {
  const last = kept.get(address);
  return last && now() - last.at < revalidate * 1000 ? last : undefined;
}

function keep(address: string, answer: Kept) {
  // languages that somebody made up go first
  if (kept.size >= MOST_KEPT) for (const [other, { strings }] of kept) if (!strings) kept.delete(other);
  if (kept.size >= MOST_KEPT) kept.clear();
  kept.set(address, answer);
}

// The strings at an address, or undefined when it has none. An error when it did not say.
async function request(address: string, revalidate: number): Promise<Strings | undefined> {
  const inApp = inAppRouter();
  const known = fresh(address, revalidate);
  // that a file is not there is the one answer that Next.js does not keep
  if (known && !(inApp && known.strings)) return known.strings;

  const last = kept.get(address);
  const load = async (): Promise<Kept> => {
    const headers: Record<string, string> = !inApp && last?.etag ? { "if-none-match": last.etag } : {};
    // The signal ends the connection too. To Next.js, one means that each part of a page asks for itself.
    const answer = await fetch(address, { headers, ...(onNext() ? { next: { revalidate } } : { signal: AbortSignal.timeout(PATIENCE) }) } as RequestInit);
    if (answer.status === 304 && last) return { ...last, at: now() };
    if (answer.status === 404) return { at: now(), etag: null };
    if (!answer.ok) throw new Error(`status ${answer.status}`);
    const strings = parseStrings(await answer.text());
    return { at: now(), etag: answer.headers.get("etag"), strings };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("no answer")), PATIENCE);
  });
  try {
    const answer = await Promise.race([load(), late]);
    keep(address, answer);
    return answer.strings;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The newest strings of a language and of those it falls back to, for `<Locodeck strings={…}>`. It throws
 * when the address does not answer and there is no text in any other place. Next.js then keeps the page it
 * has, and a build fails, where both would store a page without its texts.
 */
export async function getStrings(options: ServerOptions & { namespaces?: readonly string[] }): Promise<Files> {
  const { from, language, fallback, strings = {}, namespaces = [DEFAULT], revalidate = 60, onError } = options;
  const languages = chainOf(language, fallback);

  const load = async (file: string): Promise<{ newest?: Strings; failed?: string }> => {
    const addresses = from ? addressesOf(from, file) : [];
    try {
      for (const address of addresses) {
        const newest = await request(address, revalidate);
        if (newest) return { newest };
      }
      return {};
    } catch (error) {
      const newest = addresses.map((address) => kept.get(address)?.strings).find(Boolean);
      if (newest) return { newest };
      const failed = `The strings of ${file} did not come from ${from}: ${(error as Error).message}`;
      if (onError) onError(new Error(failed));
      else console.warn(`[locodeck] ${failed}`);
      return { failed };
    }
  };

  // Next.js keeps a page for good when it saw no request for it, so there always is one.
  const all = from ? namespaces.flatMap((namespace) => languages.flatMap((tag) => addressesOf(from, fileOf(namespace, tag)))) : [];
  const known = all.map((address) => fresh(address, revalidate));
  if (inAppRouter() && known.every((last) => last && !last.strings)) kept.delete(all[0]);

  const found = await Promise.all(
    namespaces.map(async (namespace) => {
      const files = await Promise.all(
        languages.map(async (tag) => {
          const file = fileOf(namespace, tag);
          return { file, own: Object.hasOwn(strings, file) ? strings[file] : undefined, ...(await load(file)) };
        }),
      );
      const failed = files.find((file) => file.failed)?.failed;
      if (failed && !files.some(({ own, newest }) => flat(own ?? {}).size || flat(newest ?? {}).size)) {
        throw new Error(`${failed}. Pass the strings of your app as \`strings\`, and they show when this happens.`);
      }
      return files.flatMap(({ file, own, newest }): [string, Strings][] => {
        // the app can have texts that the address does not have yet
        const both = own && newest ? Object.fromEntries([...flat(own), ...flat(newest)]) : (newest ?? own);
        return both ? [[file, both]] : [];
      });
    }),
  );
  return Object.fromEntries(found.flat());
}

/** `t` for a server component or `generateMetadata`: `const t = await getT({ from, language })` */
export async function getT<N extends Namespace = "default">(options: ServerOptions & { namespace?: N }): Promise<Translate<N>> {
  const { namespace = DEFAULT as N, ...rest } = options;
  const strings = await getStrings({ ...rest, namespaces: [namespace] });
  const store = createStore({ ...rest, from: undefined, strings });
  return translator(store.first(), namespace, store);
}
