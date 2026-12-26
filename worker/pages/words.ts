// The pages of site/ in other languages. A page is written once, in English. What people read of it is
// taken apart into texts, one for each title, paragraph, item and cell, which stand like any other text in
// public/locales/ (docs/translations.md): what menus and lists need of every page in `pages`, and the rest
// of a page in the namespace of its kind. scripts/site-texts.mjs writes the English files.
//
// The key of a text has its page, its section and a fingerprint of the English words. So an English text
// that changes is a new text: its old translation goes, and the page shows the English until there is
// another. What the page says is never an old version of itself.
//
// These texts are Markdown and no messages: a brace in one is a brace. A block of code is no text: commands,
// files, prompts and answers are the same in every language.
import type { Texts } from "../i18n.ts";
import { parseBlocks, parseFront, pieces, toMarkdown, type Block } from "./markdown.ts";

// The lines of the front matter that people read; the others are dates, names and addresses.
const FRONT = ["title", "description", "heading", "label", "summary", "cost", "ours", "theirs"];
// A cell that holds nothing but code, a whole number or a dash reads the same in every language. An amount
// and a number with a comma do not.
const READ = /\p{L}{2}|\d[.,]\d|[$€]\d/u;

/** A fingerprint of a text: FNV-1a over its UTF-16 units, in 7 letters and digits. */
export function markOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(36).padStart(7, "0");
}

/** The namespace the text of a page stands in, by the page's file: "docs/cli.md" is in `docs`. */
export const namespaceOf = (file: string): string => file.split("/")[0];
const nameOf = (file: string): string => file.split("/")[1].replace(/\.md$/, "");

type Say = (key: string, text: string) => string;

function frontIn(file: string, meta: Record<string, string>, say: Say): Record<string, string> {
  const start = `${namespaceOf(file)}.${nameOf(file)}`;
  return Object.fromEntries(Object.entries(meta).map(([name, value]) => [name, FRONT.includes(name) ? say(`${start}.${name}`, value) : value]));
}

function blocksIn(file: string, body: string, say: Say): Block[] {
  let section = "intro";
  const words = (text: string) => (READ.test(text.replace(/`[^`]*`/g, "")) ? say(`${nameOf(file)}.${section}`, text) : text);
  return parseBlocks(body).map((block): Block => {
    switch (block.type) {
      case "heading":
        if (block.level === 2) section = block.id;
        return { ...block, inline: words(block.inline) };
      case "text":
      case "note":
        return { ...block, inline: words(block.inline) };
      case "list":
        return { ...block, items: block.items.map(words) };
      case "table":
        return { ...block, head: block.head.map(words), rows: block.rows.map((row) => row.map(words)) };
      case "code":
        return block;
    }
  });
}

/** Every text of a page in English, by its key: those of the namespace `pages`, and those of its kind. */
export function textsOfPage(file: string, source: string): { pages: Texts; own: Texts } {
  const { meta, body } = parseFront(source);
  const found = { pages: {} as Texts, own: {} as Texts };
  const into = (texts: Texts): Say => (start, text) => {
    const key = `${start}.${markOf(text)}`;
    if ((texts[key] ?? text) !== text) throw new Error(`site/${file}: two texts have the key ${key}`);
    return (texts[key] = text);
  };
  frontIn(file, meta, into(found.pages));
  blocksIn(file, body, into(found.own));
  return found;
}

// What a text holds that is the same in every language: its code, where its links lead, and the settings.
function fixedIn(text: string): string {
  const parts = pieces(text);
  const inner = parts.flatMap((part) => (part.type === "link" ? part.label : [part]));
  return JSON.stringify([
    inner.flatMap((part) => (part.type === "code" ? [part.text] : [])).sort(),
    parts.flatMap((part) => (part.type === "link" ? [part.href] : [])).sort(),
    // in their order, as one opens what another closes
    text.match(/\{\{[#^/]?SITE_\w+\}\}/g) ?? [],
  ]);
}

// What a line is read as: text, or a list where it starts with "2. ", as a heading may.
const kindsIn = (line: string): string => parseBlocks(line).map((block) => (block.type === "list" ? `list ${block.start}` : block.type)).join();

/**
 * Whether a translation can stand where the English text does: it is one line that is read the same way, with the
 * same code, links and settings in it. Translations are written elsewhere, and none may break a page or lead
 * somewhere else.
 */
export function fits(english: string, own: string): boolean {
  try {
    return !/[\r\n\u2028\u2029]/.test(own) && kindsIn(own) === kindsIn(english) && fixedIn(own) === fixedIn(english);
  } catch {
    // markup that no page may have
    return false;
  }
}

const inTexts = (texts: Texts): Say => (start, text) => {
  const key = `${start}.${markOf(text)}`;
  if (!texts[key] || fits(text, texts[key])) return texts[key] || text;
  console.error(JSON.stringify({ level: "error", message: "a translation does not fit the page, so it shows in English", key }));
  return text;
};

/** The front matter of a page in the language of `texts`. */
export const frontInWords = (file: string, meta: Record<string, string>, texts: Texts): Record<string, string> => frontIn(file, meta, inTexts(texts));
/** The Markdown of a page in the language of `texts`. */
export const bodyInWords = (file: string, body: string, texts: Texts): string => toMarkdown(blocksIn(file, body, inTexts(texts)));

/** The places of a page that links lead to, in order. They are the English ones in every language. */
export const placesOf = (body: string): string[] => parseBlocks(body).flatMap((block) => (block.type === "heading" ? [block.id] : []));
