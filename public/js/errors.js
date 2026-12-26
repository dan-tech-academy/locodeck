// What the API refuses, in the language of the page. The API writes English, for programs and for people
// alike. public/locales/errors/en.json has its sentences with the parts that change as {name}: the one that
// fits what came is shown as it reads in this language. A sentence that is not there shows as it came.
import { BASE } from "./languages.js";
import { language, loadTexts, messageParts, t } from "./i18n.js";

const plain = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Finds the text of `english` ({ key: message }) that a sentence is made of, as { key, values }, or null. */
export function sentenceFinder(english) {
  const known = Object.entries(english).map(([key, message]) => {
    const parts = messageParts(message);
    const names = parts.flatMap((part) => (typeof part === "string" ? [] : [part.name]));
    const fits = new RegExp(`^${parts.map((part) => (typeof part === "string" ? plain(part) : "([\\s\\S]*?)")).join("")}$`);
    return { key, names, fits, said: parts.filter((part) => typeof part === "string").join("").length };
  });
  // the one with the most words of its own first, since another can fit by its open parts alone
  known.sort((a, b) => b.said - a.said);
  return (sentence) => {
    for (const { key, names, fits } of known) {
      const found = fits.exec(sentence);
      if (found) return { key, values: Object.fromEntries(names.map((name, i) => [name, found[i + 1]])) };
    }
    return null;
  };
}

let finder = null;
export async function inOwnWords(sentence) {
  if (language() === BASE) return sentence;
  try {
    finder ??= fetch(`/locales/errors/${BASE}.json`).then((res) => res.json()).then(sentenceFinder);
    const [find] = await Promise.all([finder, loadTexts("errors")]);
    const found = find(sentence);
    return found ? t(found.key, found.values) : sentence;
  } catch {
    finder = null;
    return sentence;
  }
}
