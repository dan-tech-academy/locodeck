// What the server says in sentences, in the language of the page: what the API refuses, what the checks find
// and why a string of a file was left out. The server writes English, for programs and for people alike.
// public/locales/errors/en.json has its sentences with the parts that change as {name}: the one that fits what
// came is shown as it reads in this language. A sentence that is not there shows as it came.
//
// Three names mean something. {why} is a sentence of its own ("Text of 'title': {why}"), and {rest} is one about
// the file without its first word, "data". A name of COUNTS is a number that the server wrote as "20,000".
import { BASE } from "./languages.js";
import { hasText, language, messageParts, readTexts, startLanguage, t } from "./i18n.js";

const plain = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Finds the text of `english` ({ key: message }) that a sentence is made of, as { key, values }, or null. */
export function sentenceFinder(english) {
  const known = Object.entries(english).map(([key, message]) => {
    const parts = messageParts(message);
    const names = parts.flatMap((part) => (typeof part === "string" ? [] : [part.name]));
    const fits = new RegExp(`^${parts.map((part) => (typeof part === "string" ? plain(part) : "([\\s\\S]*?)")).join("")}$`);
    return { key, names, fits, own: parts.filter((part) => typeof part === "string").join("").length };
  });
  known.sort((a, b) => b.own - a.own);
  // The one with the most words of its own, since another can fit by its open parts alone. The words of a
  // sentence inside it count as well.
  const best = (sentence) => {
    let found = null;
    for (const { key, names, fits, own } of known) {
      if (found && found.own >= own && !names.includes("why")) continue;
      const match = fits.exec(sentence);
      if (!match) continue;
      const values = Object.fromEntries(names.map((name, i) => [name, match[i + 1]]));
      const all = own + (values.why ? (best(values.why)?.own ?? 0) : 0);
      if (!found || all > found.own) found = { key, values, own: all };
    }
    return found;
  };
  return (sentence) => {
    const found = best(sentence);
    return found && { key: found.key, values: found.values };
  };
}

export const COUNTS = new Set(["left", "max", "monthly", "n", "used"]);

let finder = null;
let find = null;

/** Loads what said() needs. A view waits for it together with what it shows. */
export async function loadSentences() {
  const tag = language();
  if (tag === BASE) return;
  finder ??= readTexts(BASE, ["errors"]).then(sentenceFinder);
  try {
    const [found, texts] = await Promise.all([finder, readTexts(tag, ["errors"])]);
    find = found;
    // the page can have got another language by now, which brings its own
    if (language() === tag) startLanguage(tag, texts);
  } catch {
    // English until somebody asks again
    finder = null;
  }
}

/** A sentence of the server in the language of the page, once loadSentences() is done. */
export function said(sentence) {
  const found = language() === BASE || !sentence ? null : find?.(sentence);
  if (!found || !hasText(found.key)) return sentence;
  const values = Object.entries(found.values).map(([name, value]) => {
    if (name === "why") return [name, said(value)];
    if (name === "rest") return [name, said(`data ${value}`).replace(/^data /, "")];
    return [name, COUNTS.has(name) && /^\d{1,3}(,\d{3})+$/.test(value) ? Number(value.replaceAll(",", "")) : value];
  });
  return t(found.key, Object.fromEntries(values));
}

/** The same for one that comes on its own, such as the message of an error. */
export async function inOwnWords(sentence) {
  await loadSentences();
  return said(sentence);
}
