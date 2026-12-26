// The languages of what the Worker writes for people: its emails and the public pages. The texts are the
// files the app reads too (public/locales/), in English as a part of the Worker and in the other languages as
// static files, so that no number of languages makes the Worker larger. What it answers to programs is English.
import { BASE, firstOfHeader, isLanguage, pickFromHeader } from "../public/js/languages.js";
import { speak, useTexts } from "../public/js/i18n.js";
import common from "../public/locales/common/en.json" with { type: "json" };
import emails from "../public/locales/emails/en.json" with { type: "json" };
import site from "../public/locales/site/en.json" with { type: "json" };
import type { Bindings } from "./types.ts";

export type Texts = Record<string, string>;

const ENGLISH = { common, emails, site } satisfies Record<string, Texts>;
export type Namespace = keyof typeof ENGLISH;

// What nobody draws in a language of its own is English.
useTexts(BASE, { ...common, ...site });

// A deployment brings new files and starts new isolates, so what was read once holds.
const read = new Map<string, Texts>();

// A language without its file, or a file that cannot be read now, leaves English.
async function own(env: Bindings, namespace: string, language: string): Promise<Texts> {
  const path = `/locales/${namespace}/${language}.json`;
  const known = read.get(path);
  if (known) return known;
  try {
    const res = await env.ASSETS.fetch(new Request(`https://assets.invalid${path}`));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const texts = await res.json<Texts>();
    read.set(path, texts);
    return texts;
  } catch (e) {
    console.error(JSON.stringify({ level: "error", message: "texts of a language could not be read", path, error: e instanceof Error ? e.message : String(e) }));
    return {};
  }
}

async function textsOf(env: Bindings, namespaces: Namespace[], language: string): Promise<Texts> {
  const english = namespaces.map((namespace): Texts => ENGLISH[namespace]);
  const others = language === BASE ? [] : await Promise.all(namespaces.map((namespace) => own(env, namespace, language)));
  return Object.assign({}, ...english, ...others);
}

/**
 * What another language has of the texts of the pages in site/, whose English is in the pages themselves
 * (worker/pages/words.ts). Nothing for English.
 */
export async function pageTexts(env: Bindings, namespaces: string[], language: string): Promise<Texts[]> {
  return language === BASE ? [] : Promise.all(namespaces.map((namespace) => own(env, namespace, language)));
}

/** What `write` makes of the texts of a namespace and those that everything shares, in `language`, or in English where that is null or unknown. */
export async function inLanguage<T>(env: Bindings, namespace: Namespace, language: string | null, write: () => T): Promise<T> {
  const tag = language && isLanguage(language) ? language : BASE;
  return speak(tag, await textsOf(env, ["common", namespace], tag), write);
}

type Asking = { header(name: string): string | undefined };

/** The language to answer a request in, or null where it asks for none that locodeck speaks. */
export const languageOf = (request: Asking): string | null => pickFromHeader(request.header("accept-language"));

/**
 * The language of whoever sends a request, to keep with their account: only the one they ask for first. Somebody
 * who reads French, and English too, is a reader of French on the day that locodeck speaks it.
 */
export const ownLanguageOf = (request: Asking): string | null => firstOfHeader(request.header("accept-language"));
