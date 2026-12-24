// For server components, generateMetadata and any other code on a server: no context and no code for the
// browser. It asks for the strings, since here nobody has them yet.
import type { Key, Keys, Namespace } from "./index.ts";
import { createStore } from "./store.ts";
import type { Options } from "./store.ts";
import { addressesOf, chainOf, DEFAULT, fileOf, parseStrings } from "./strings.ts";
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

type Kept = { at: number; etag: string | null; strings?: Strings };
const kept = new Map<string, Kept>();
// A language can come from the address of a page, so anybody can ask for new ones without end.
const MOST_KEPT = 1000;
// A page does not wait longer than this for its strings
const PATIENCE = 5000;

async function request(address: string, revalidate: number): Promise<Strings | undefined> {
  const last = kept.get(address);
  // Next.js keeps answers itself, and has to see each request to know how long a page is good for
  const next = typeof process !== "undefined" && !!process.env.NEXT_RUNTIME;
  if (!next && last && Date.now() - last.at < revalidate * 1000) return last.strings;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const headers: Record<string, string> = !next && last?.etag ? { "if-none-match": last.etag } : {};
    const answer = await Promise.race([
      fetch(address, { headers, ...(next && { next: { revalidate } }) } as RequestInit),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer")), PATIENCE);
      }),
    ]);
    if (answer.status === 304 && last) {
      last.at = Date.now();
      return last.strings;
    }
    if (!answer.ok && answer.status !== 404) throw new Error(`status ${answer.status}`);
    const strings = answer.ok ? parseStrings(await answer.text()) : undefined;
    if (kept.size >= MOST_KEPT) kept.clear();
    // Next.js takes a look at the clock for something that makes a page different each time
    kept.set(address, { at: next ? 0 : Date.now(), etag: answer.headers.get("etag"), strings });
    return strings;
  } catch (error) {
    if (last) return last.strings;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** The newest strings of a language and of those it falls back to, for `<Locodeck strings={…}>`. */
export async function getStrings(options: ServerOptions & { namespaces?: readonly string[] }): Promise<Files> {
  const { from, language, fallback, strings = {}, namespaces = [DEFAULT], revalidate = 60, onError } = options;
  const files = namespaces.flatMap((namespace) => chainOf(language, fallback).map((tag) => fileOf(namespace, tag)));
  const found = await Promise.all(
    files.map(async (file): Promise<[string, Strings | undefined]> => {
      const own = Object.hasOwn(strings, file) ? strings[file] : undefined;
      if (!from) return [file, own];
      try {
        for (const address of addressesOf(from, file)) {
          const answer = await request(address, revalidate);
          if (answer) return [file, answer];
        }
      } catch (error) {
        const message = `The strings of ${file} did not come from ${from}: ${(error as Error).message}`;
        if (onError) onError(new Error(message));
        else console.warn(`[locodeck] ${message}`);
      }
      return [file, own];
    }),
  );
  return Object.fromEntries(found.filter((entry): entry is [string, Strings] => !!entry[1]));
}

/** `t` for a server component or `generateMetadata`: `const t = await getT({ from, language })` */
export async function getT<N extends Namespace = "default">(options: ServerOptions & { namespace?: N }): Promise<Translate<N>> {
  const { namespace = DEFAULT as N, ...rest } = options;
  const strings = await getStrings({ ...rest, namespaces: [namespace] });
  const store = createStore({ ...rest, from: undefined, strings });
  return translator(store.first(), namespace, store);
}
