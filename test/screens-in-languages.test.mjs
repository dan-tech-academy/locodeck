// Every screen of the dashboard in every language but English, in Chromium: what stands on it has to come from
// the texts of that language. Each text of the language files is marked by two characters nobody sees, so what
// has no mark is either what somebody wrote, a name, or English that was left in the code. Needs Playwright
// (test/browser-dashboard.mjs).
import { NAMESPACES, textsOf } from "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { LANGUAGES } from "../public/js/languages.js";
import { messageParts } from "../public/js/i18n.js";
import { SKIP, newWorld, open } from "./browser-dashboard.mjs";
import { BASE, call, signUp } from "./strings-api.mjs";

const [BEGIN, END] = ["\u2063", "\u2064"];

// A text with its words marked, and its places and tags left as they are.
function marked(message) {
  const quoted = (text) => text.replace(/'/g, "''").replace(/[{}#]+/g, "'$&'");
  const write = (parts) =>
    parts
      .map((part) => {
        if (part === null) return "#";
        if (typeof part === "string") return part.replace(/<\/?\w+>|[^<]+|</g, (piece) => (/^<\/?\w/.test(piece) ? piece : BEGIN + quoted(piece) + END));
        if (!part.kind) return `{${part.name}}`;
        return `{${part.name}, ${part.kind}, ${Object.entries(part.cases).map(([key, own]) => `${key} {${write(own)}}`).join(" ")}}`;
      })
      .join("");
  return write(messageParts(message));
}
const literals = (parts) => parts.flatMap((part) => (typeof part === "string" ? [part] : part?.cases ? Object.values(part.cases).flatMap(literals) : []));
const wordsOf = (text) => text.toLowerCase().match(/\p{L}[\p{L}’']+/gu) ?? [];

const others = Object.keys(LANGUAGES).filter((tag) => tag !== "en");
const APP = NAMESPACES.filter((name) => ["common", "app", "errors"].includes(name));
const ENGLISH = new Set(APP.flatMap((name) => Object.values(textsOf(name, "en"))).flatMap((text) => literals(messageParts(text)).flatMap(wordsOf)));

// Names, which are the same in every language, and what stands in capitals: JSON, ID, the tag of a language.
const NAMES = /\b(?:locodeck|Markdown|Flat|Free|Plus|Pro|Laravel|Rails|Flutter|Excel)\b|\b[A-Z]{2,}\b/g;
// The names that the browser has for the languages of the world, which have no mark either.
const CODES = "af am ar az be bg bn bs ca cs cy da de el en eo es et eu fa fi fil fr ga gl gu he hi hr hu hy id is it ja ka kk km kn ko ky lo lt lv mk ml mn mr ms my nb ne nl nn no pa pl pt ro ru si sk sl sq sr sv sw ta te th tr uk ur uz vi zh zu".split(" ");
const namesOfLanguages = (tag) => {
  const names = new Intl.DisplayNames([tag], { type: "language" });
  return new RegExp(CODES.map((code) => names.of(code)).sort((a, b) => b.length - a.length).join("|").replace(/[()]/g, "\\$&"), "gi");
};

// What a page shows or reads out without a mark, and that is a word of the English texts.
async function english(page, tag) {
  const said = await page.evaluate(() => {
    const said = [];
    const hidden = (node) => !node.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
    const foreign = (node) => node.closest("code, pre, kbd, samp, .mono, script, style, svg, textarea, [class^='tok-']") || node.closest("[lang]") !== document.documentElement;
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const at = node.parentElement;
      if (node.data.trim() && !foreign(at) && !hidden(at)) said.push([node.data, `<${at.localName} class="${at.className}">`]);
    }
    for (const at of document.querySelectorAll("[aria-label], [title], [placeholder], [data-tip], [alt], [aria-description], [aria-roledescription], option")) {
      if (foreign(at) || hidden(at)) continue;
      for (const name of ["aria-label", "title", "placeholder", "data-tip", "alt", "aria-description", "aria-roledescription"]) if (at.getAttribute(name)) said.push([at.getAttribute(name), `${name} of <${at.localName}>`]);
    }
    said.push([document.title, "the title"]);
    return said;
  });
  return said.flatMap(([text, where]) => {
    const left = text
      .replace(new RegExp(`${BEGIN}[^${END}]*${END}`, "g"), " ")
      .replace(namesOfLanguages(tag), " ")
      .replace(NAMES, " ")
      // addresses, keys and other things in code
      .replace(/\S*[@/._:\d-]\S*/g, " ");
    const words = wordsOf(left).filter((word) => ENGLISH.has(word));
    return words.length ? [`${words.join(" ")}: “${text.replaceAll(BEGIN, "").replaceAll(END, "").replace(/\s+/g, " ").trim().slice(0, 120)}” in ${where}`] : [];
  });
}

/** A page whose texts of `tag` are marked. */
const openMarked = (user, slug, path, tag, more = {}) =>
  open(user, slug, path, {
    language: tag,
    ...more,
    before: async (page) => {
      await page.route(`**/locales/*/${tag}.json`, async (route) => {
        const name = /locales\/(\w+)\//.exec(route.request().url())[1];
        await route.fulfill({ json: Object.fromEntries(Object.entries(textsOf(name, tag)).map(([key, text]) => [key, marked(text)])) });
      });
      await more.before?.(page);
    },
  });

const settled = async (page) => {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));
};

// Every menu and every small window that a button of the page opens, one after the other.
async function* opened(page) {
  const doors = page.locator('[aria-haspopup]:visible:not([disabled]), [aria-expanded="false"]:visible:not([disabled])');
  const names = await doors.evaluateAll((nodes) => nodes.map((node, i) => (node.dataset.door = i, node.getAttribute("aria-label") || node.textContent.trim())));
  const seen = new Set();
  for (const [i, name] of names.entries()) {
    // the rows of a list open the same menus
    const kind = name.replace(/⁤.*$/s, "");
    if (seen.has(kind)) continue;
    seen.add(kind);
    const door = page.locator(`[data-door="${i}"]`);
    if (!(await door.isVisible())) continue;
    await door.click();
    await page.waitForTimeout(150);
    yield name.replaceAll(BEGIN, "").replaceAll(END, "");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
  }
}

async function world(name) {
  const made = await newWorld(
    {
      "zorv.buy": { en: "Zorvex {n} tup.", vi: "Zorvex tup", ja: "Zorvex {n}" },
      "zorv.wide": { en: "{n, plural, one {# zorv} other {# zorvs}}", vi: "{n, plural, other {# zorv}}" },
      "zorv.hi": { en: "Zorva" },
      "quom/plim": { en: "Plimbor", vi: "Plimbor" },
      "zorv.gone": { en: "Gontra" },
      "zorv.gone2": { en: "Gontru" },
    },
    { name },
  );
  const { project, owner, join, slug } = made;
  const mate = await join("mikelo", "translate", ["vi"]);
  await project.ok("PATCH", "/keys/tags", {}).catch(() => {});
  await project.ok("POST", "/comments", { namespace: "default", key: "zorv.buy", language: "vi", text: "Zorv plim?" }, mate.token);
  await project.ok("PATCH", "/glossary", { set: [{ term: "Zorva", translations: { vi: "Zorvi" } }, { term: "Plimbor", never: true }] }).catch((e) => console.log(String(e).slice(0, 200)));
  return { ...made, mate, slug, owner };
}

// The pages at these addresses, one after the other in a window of its own, with everything they open.
async function lookAt(who, slug, addresses, tag, more) {
  const s = await openMarked(who, slug, "", tag, { mayFail: true, ...more });
  const { page } = s;
  const left = [];
  for (const [i, address] of addresses.entries()) {
    const where = address || "the project";
    await page.goto(`${BASE}/?page=${i}${address.startsWith("#") ? address : `#/p/${slug}${address}`}`);
    await page.locator("h1").first().waitFor();
    await settled(page);
    left.push(...(await english(page, tag)).map((line) => [line, where]));
    for await (const door of opened(page)) left.push(...(await english(page, tag)).map((line) => [line, `${where}, ${door}`]));
  }
  await s.close();
  return left;
}

// Each text once, with the first places it stands at.
function told(found) {
  const places = new Map();
  for (const [line, where] of found) places.set(line, [...new Set([...(places.get(line) ?? []), where])]);
  return [...places].map(([line, where]) => `${line} at ${where.slice(0, 2).join(" and at ")}`);
}

for (const tag of others) {
  test(`every screen of the dashboard speaks ${LANGUAGES[tag]}`, { skip: SKIP }, async () => {
    const w = await world(`plomek-${tag}`);
    const parts = [
      ["", "/translations", "/checks"],
      ["/glossary", "/trash", "/io", "/delivery", "#/projects", "#/projects/new"],
      ["/settings", "#/team", "#/invites", "#/developers", "#/api", "#/memory"],
      ["#/notifications", "#/sign-in", "#/delete-account", "#/device", "#/edit", "#/nowhere"],
    ];
    const found = await Promise.all(parts.map((addresses) => lookAt(w.owner, w.slug, addresses, tag)));
    assert.deepEqual(told(found.flat()), []);
  });
}
