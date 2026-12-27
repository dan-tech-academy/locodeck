// Texts in the language of the page. They stand in public/locales/<namespace>/<language>.json as ICU
// messages: {name}, {n, plural, one {# string} other {# strings}}, {kind, select, …}, '{' for a brace that
// is one and '' for an apostrophe before a brace. This module knows one language at a time. It has none until one is set and throws when it is
// asked for a text before that, so no module can keep a text from the moment it was loaded: the Worker draws
// pages in every language with the same modules. Anything else that is wrong with a text is said in the
// console and shows as well as it can, since a page with a flaw is better than none.
import { esc, html, raw } from "./ui/markup.js";
import { BASE, directionOf, isLanguage, pickLanguage } from "./languages.js";

let now = null;

/** Speaks `language` from here on. `texts` are by key, each with what English has where the language has none. */
export function useTexts(language, texts) {
  now = { language, texts };
}

/** Runs `draw` in another language. It must not wait for anything: others may be drawn meanwhile. */
export function speak(language, texts, draw) {
  const before = now;
  now = { language, texts };
  try {
    return draw();
  } finally {
    now = before;
  }
}

function spoken() {
  if (!now) throw new Error("A text was asked for before there was a language. Ask for it when it is shown, not when the module loads.");
  return now;
}

export const language = () => spoken().language;

/** Whether there is a language yet: a page can be read and used before its texts for the script are here. */
export const speaks = () => Boolean(now);

// English numbers are written as in the US and dates as in Britain ("21 January 2026"), as locodeck always did.
export const numberLocale = () => (language() === "en" ? "en-US" : language());
export const dateLocale = () => (language() === "en" ? "en-GB" : language());

// One formatter for each language and set of options: making one takes longer than using it.
const made = new Map();
export function formatter(Kind, locale, options) {
  const key = `${Kind.name} ${locale} ${JSON.stringify(options)}`;
  if (!made.has(key)) made.set(key, new Kind(locale, options));
  return made.get(key);
}

// ---------- reading a message ----------

// A message is a list of literal texts, null for the # of a plural, and arguments { name, kind, cases }.
const read = new Map();

function parse(text) {
  if (read.has(text)) return read.get(text);
  let at = 0;
  const fail = (why) => new Error(`${why} at ${at} of the text: ${text}`);
  const take = (pattern) => {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (found) at = pattern.lastIndex;
    return found;
  };
  const message = (counted) => {
    const parts = [];
    let plain = "";
    const flush = () => {
      if (plain) parts.push(plain);
      plain = "";
    };
    while (at < text.length && text[at] !== "}") {
      const quoted = take(/'(?:([{}#][^']*)|)'/y);
      if (quoted) plain += quoted[1] ?? "'";
      else if (text[at] === "{") {
        flush();
        parts.push(argument());
      } else if (counted && text[at] === "#") {
        flush();
        parts.push(null);
        at++;
      } else plain += text[at++];
    }
    flush();
    return parts;
  };
  const argument = () => {
    const [, name, kind, end] = take(/\{\s*(\w+)\s*(?:,\s*(plural|select)\s*)?([,}])/y) ?? [];
    if (!name || Boolean(kind) !== (end === ",")) throw fail("No argument");
    if (!kind) return { name };
    const cases = {};
    while (!take(/\s*\}/y)) {
      const label = take(/\s*(=\d+|\w+)\s*\{/y);
      if (!label) throw fail("No case");
      cases[label[1]] = message(kind === "plural");
      if (text[at++] !== "}") throw fail("No end of a case");
    }
    if (!cases.other) throw fail("No case for other");
    return { name, kind, cases };
  };
  const parts = message(false);
  if (at < text.length) throw fail("A brace too many");
  read.set(text, parts);
  return parts;
}

/** A message as a list of its literal texts and its arguments { name, kind, cases }. */
export const messageParts = parse;

// ---------- filling it in ----------

const complain = (why) => console.error(`i18n: ${why}`);

const shown = (value) => (typeof value === "number" ? formatter(Intl.NumberFormat, numberLocale()).format(value) : value);

// Literal texts as they are, and each value in a list of one, so nobody looks for tags in what somebody typed.
function fill(parts, values, key, count = null) {
  return parts.flatMap((part) => {
    if (part === null) return [[shown(count)]];
    if (typeof part === "string") return [part];
    const { name, kind, cases } = part;
    if (!Object.hasOwn(values, name)) complain(`${key} needs {${name}}`);
    const value = values[name] ?? "";
    if (!kind) return [[shown(value)]];
    if (kind === "select") return fill(Object.hasOwn(cases, value) ? cases[value] : cases.other, values, key, count);
    const n = Number(value);
    return fill(cases[`=${n}`] ?? cases[formatter(Intl.PluralRules, language()).select(n)] ?? cases.other, values, key, n);
  });
}

function partsOf(key, values) {
  const { texts } = spoken();
  if (!Object.hasOwn(texts, key)) {
    complain(`no text ${key}`);
    return [key];
  }
  try {
    return fill(parse(texts[key]), values, key);
  } catch (err) {
    complain(`${key}: ${err.message}`);
    return [texts[key]];
  }
}

export const hasText = (key) => Object.hasOwn(spoken().texts, key);

/** The text of a key as plain text, which `html` escapes like any other. */
export function t(key, values = {}) {
  return partsOf(key, values)
    .map((part) => (typeof part === "string" ? part : part[0]))
    .join("");
}

/**
 * The text of a key as markup. A value can be markup, and a function in `values` draws the part of the text
 * between its tags: rich("x", { a: (words) => html`<a href="/docs">${words}</a>` }) for "Read <a>the docs</a>".
 */
export function rich(key, values = {}) {
  const open = [{ tag: "", out: "" }];
  for (const part of partsOf(key, values)) {
    if (typeof part !== "string") {
      open.at(-1).out += String(html`${part[0]}`);
      continue;
    }
    let at = 0;
    for (const { 0: written, 1: closing, 2: tag, index } of part.matchAll(/<(\/?)(\w+)>/g)) {
      open.at(-1).out += esc(part.slice(at, index));
      at = index + written.length;
      if (!closing) open.push({ tag, out: "" });
      else if (open.at(-1).tag === tag && typeof values[tag] === "function") {
        const { out } = open.pop();
        open.at(-1).out += String(values[tag](raw(out)));
      } else complain(`${key} has <${tag}>, which nothing draws or which does not close in order`);
    }
    open.at(-1).out += esc(part.slice(at));
  }
  if (open.length > 1) complain(`${key} does not close <${open.at(-1).tag}>`);
  return raw(open.map(({ out }) => out).join(""));
}

/** "a, b and c", or with `type` "disjunction" "a, b or c". */
export const listOf = (words, type = "conjunction") => formatter(Intl.ListFormat, language(), { type }).format(words);

// ---------- in the browser ----------

const CHOSEN = "locodeck_language";
const UNTOLD = "locodeck_language_untold";

const kept = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // without storage the choice lasts until the page is closed
    }
  },
};

const chosen = () => (isLanguage(kept.get(CHOSEN)) ? kept.get(CHOSEN) : null);

/** The language to talk to whoever reads in, on a page that has none of its own: chosen here, else asked for by the browser. */
export const readerLanguage = () => chosen() ?? pickLanguage(navigator.languages ?? [navigator.language]) ?? BASE;

/**
 * What the browser asks for first, or null where locodeck does not speak that one. Somebody who asks for French,
 * and then for English, reads English here for now, and is no reader of English to their account.
 */
export const browserLanguage = () => pickLanguage([navigator.languages?.[0] ?? navigator.language]);

/** The one to keep with an account that begins here. */
export const ownLanguage = () => chosen() ?? browserLanguage();

/** Keeps a choice. `told` is whether the account of whoever is signed in has it already. */
export function keepLanguage(tag, { told = false } = {}) {
  kept.set(CHOSEN, tag);
  kept.set(UNTOLD, told ? null : "1");
}

/**
 * A link out of a public page in another language says which: /?language=vi#/signup. It holds for whoever has
 * not chosen a language here, until their account says another, and goes out of the address.
 */
export function takeLanguage() {
  const url = new URL(location.href);
  const said = url.searchParams.get("language");
  if (said === null) return;
  if (isLanguage(said) && !isLanguage(kept.get(CHOSEN))) keepLanguage(said, { told: true });
  url.searchParams.delete("language");
  history.replaceState(history.state, "", url);
}
export const isUntold = () => kept.get(UNTOLD) === "1";

const files = new Map();
function file(namespace, tag) {
  const path = `/locales/${namespace}/${tag}.json`;
  if (!files.has(path)) {
    const texts = fetch(path).then((res) => (res.ok ? res.json() : Promise.reject(new Error(`${path} answered ${res.status}`))));
    texts.catch(() => files.delete(path));
    files.set(path, texts);
  }
  return files.get(path);
}

/** The texts of these namespaces in `tag`. What the language lacks is there in English. */
export async function readTexts(tag, namespaces) {
  const all = await Promise.all(
    namespaces.map(async (namespace) => {
      const own = tag === BASE ? {} : file(namespace, tag).catch((err) => (console.warn(err), {}));
      const [english, others] = await Promise.all([file(namespace, BASE), own]);
      return { ...english, ...others };
    }),
  );
  return Object.assign({}, ...all);
}

/** Makes this a page in `tag` with these texts, beside the ones it has in that language already. */
export function startLanguage(tag, texts) {
  if (now?.language === tag) Object.assign(now.texts, texts);
  else useTexts(tag, texts);
  const root = document.documentElement;
  // the browser works out the styles of the whole page anew when one of these is set, also to what it is already
  for (const [name, value] of [["lang", tag], ["dir", directionOf(tag)]]) if (root[name] !== value) root[name] = value;
}
