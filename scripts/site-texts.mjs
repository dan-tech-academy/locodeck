// The texts of the pages in site/, as the files other languages are made from (worker/pages/words.ts):
// public/locales/<pages, docs, formats, features, compare, blog>/en.json. Run it after a page changed; a test
// compares the files with the pages and says so. In the other languages it takes out what no page has any
// more, and says how many texts each still lacks. It puts the texts of every file in the order of their keys.
//
//   node scripts/site-texts.mjs
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { LANGUAGES, BASE } from "../public/js/languages.js";
import { KIND_IDS, PATHS } from "../worker/pages/library.ts";
import { namespaceOf, textsOfPage } from "../worker/pages/words.ts";

const ROOT = new URL("../", import.meta.url);

/** The English texts of all pages, by namespace, sorted by key. */
export function siteTexts() {
  const found = Object.fromEntries(["pages", ...KIND_IDS].map((namespace) => [namespace, {}]));
  for (const { file } of PATHS) {
    const { pages, own } = textsOfPage(file, readFileSync(new URL(`site/${file}`, ROOT), "utf8"));
    Object.assign(found.pages, pages);
    Object.assign(found[namespaceOf(file)], own);
  }
  return Object.fromEntries(Object.entries(found).map(([namespace, texts]) => [namespace, sorted(texts)]));
}
const sorted = (texts) => Object.fromEntries(Object.keys(texts).sort().map((key) => [key, texts[key]]));

function write() {
  for (const [namespace, english] of Object.entries(siteTexts())) {
    mkdirSync(new URL(`public/locales/${namespace}/`, ROOT), { recursive: true });
    for (const tag of Object.keys(LANGUAGES)) {
      const file = new URL(`public/locales/${namespace}/${tag}.json`, ROOT);
      const has = tag === BASE ? english : existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
      const texts = sorted(Object.fromEntries(Object.entries(has).filter(([key]) => key in english)));
      writeFileSync(file, `${JSON.stringify(texts, null, 2)}\n`);
      const lacks = Object.keys(english).length - Object.keys(texts).length;
      console.log(`${namespace} ${tag}: ${Object.keys(texts).length} texts${lacks ? `, ${lacks} missing` : ""}`);
    }
  }
}

// The texts of the app and the emails are written in their files. A pull puts a text that is new behind the others.
function order() {
  const folder = new URL("public/locales/", ROOT);
  for (const name of readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".json"))) {
    const file = new URL(name, folder);
    writeFileSync(file, `${JSON.stringify(sorted(JSON.parse(readFileSync(file, "utf8"))), null, 2)}\n`);
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  write();
  order();
}
