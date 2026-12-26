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

// Names, also of namespaces and of keys on a keyboard, which are the same in every language, and what stands in
// capitals: JSON, ID.
const NAMES = /\b(?:locodeck|Markdown|Flat|Free|Plus|Pro|Laravel|Rails|Flutter|React|Excel|Claude Code|Claude|ChatGPT|Codex|Cursor|VS Code|default|checkout|Ctrl|Shift|Enter)\b|\b[A-Z]{2,}\b/g;
// The tags of languages, and the names that the browser has for the languages of the world, in the language of the page and in their own,
// which have no mark either.
const CODES = "af am ar az be bg bn bs ca cs cy da de el en eo es et eu fa fi fil fr ga gl gu he hi hr hu hy id is it ja ka kk km kn ko ky lo lt lv mk ml mn mr ms my nb ne nl nn no pa pl pt ro ru si sk sl sq sr sv sw ta te th tr uk ur uz vi zh zu".split(" ");
const namesOfLanguages = (tag) => {
  const names = new Intl.DisplayNames([tag], { type: "language" });
  const own = (code) => new Intl.DisplayNames([code], { type: "language" }).of(code);
  return new RegExp(CODES.flatMap((code) => [names.of(code), own(code)]).sort((a, b) => b.length - a.length).join("|").replace(/[()]/g, "\\$&"), "gi");
};

// What a page shows or reads out without a mark, and that is a word of the English texts.
async function english(page, tag) {
  const said = await page.evaluate(() => {
    const said = [];
    const hidden = (node) => !node.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true });
    const foreign = (node) => node.closest("code, pre, kbd, samp, .mono, .codebox, script, style, svg, textarea, .call--open .chip, [class^='tok-']") || node.closest("[lang]") !== document.documentElement;
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const at = node.parentElement;
      if (node.data.trim() && !foreign(at) && !hidden(at)) said.push([node.data, `<${at.localName} class="${at.className}">`]);
    }
    for (const at of document.querySelectorAll("[aria-label], [title], [placeholder], [data-tip], [alt], [aria-description], [aria-roledescription], option")) {
      if (foreign(at) || hidden(at)) continue;
      for (const name of ["aria-label", "title", "placeholder", "data-tip", "alt", "aria-description", "aria-roledescription"]) if (at.getAttribute(name)) said.push([at.getAttribute(name), `${name} of <${at.localName}>`]);
    }
    if (!document.querySelector(".calls")) said.push([document.title, "the title"]);
    return said;
  });
  return said.flatMap(([text, where]) => {
    const left = text
      .replace(new RegExp(`${BEGIN}[^${END}]*${END}`, "g"), " ")
      .replace(namesOfLanguages(tag), " ")
      .replace(NAMES, " ")
      // addresses, keys and other things in code
      .replace(/\S*[@/._:\d-]\S*/g, " ");
    const words = wordsOf(left).filter((word) => ENGLISH.has(word) && !CODES.includes(word));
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

// A project with something of everything in it. No word that somebody wrote is one of the English texts.
async function world(name) {
  const w = await newWorld(
    {
      "zorv.buy": { en: "Zorvex {n} tup.", vi: "Zorvex tup", ja: "Zorvex {n}" },
      "zorv.wide": { en: "{n, plural, one {# zorv} other {# zorvs}}", vi: "{n, plural, other {# zorv}}" },
      "zorv.hi": { en: "Zorva plix!", vi: "Zorva  plix" },
      "quom/plim": { en: "Plimbor", vi: "Plimbor" },
      "zorv.gone": { en: "Gontra", vi: "Gontri" },
    },
    { name },
  );
  const { ok } = w.project;
  const mate = await w.join("mikelo", "translate", ["vi"]);
  const helper = await w.join("renzok", "manage");
  await call(w.owner.token, "POST", "/v1/team/invites", { email: `plimsi-${w.slug}@example.com`, projects: [{ slug: w.slug, permission: "read" }] });
  const guest = await signUp(`plimsu-${name}`);
  await call(w.owner.token, "POST", "/v1/team/invites", { email: guest.email, projects: [{ slug: w.slug, permission: "review", languages: ["vi"] }] });
  await ok("PATCH", "/glossary", { set: [{ term: "Zorva", translations: { vi: "Zorvi" } }, { term: "Plimbor", keep: true, note: "Quomza" }] });
  await ok("POST", "/comments", { key: "zorv.buy", language: "vi", text: "Zorv plim?" }, mate.token);
  await ok("POST", "/bulk", { action: "approve", languages: ["ja"], filter: {} });
  await ok("POST", "/bulk", { action: "tag", tags: ["quomtag"], filter: { namespace: "quom" } });
  await ok("POST", "/bulk", { action: "delete", keys: [{ namespace: "default", key: "zorv.gone" }] });
  await ok("POST", "/deliveries", { name: "Quomdel" });
  await ok("POST", "/webhooks", { url: "https://hooks.example.com/zorv", events: ["key.created"] });
  await ok("POST", "/api-keys", { name: "quomkey", scopes: "read,write" });
  await call(w.owner.token, "POST", "/v1/auth/tokens", { name: "zorvpat" });
  const { data } = await ok("GET", "/qa?language=vi");
  const [{ code, detail }] = data.find((it) => it.key === "zorv.hi").issues;
  await ok("PUT", "/qa/ignored", { key: "zorv.hi", language: "vi", code, detail, ignored: true });
  return { ...w, mate, helper, guest };
}

// The Plan page as an account sees it that pays, on an instance that sells plans.
const LIMITS = { free: { words: 20000, monthly_credits: 100, api_keys_per_project: 1 }, plus: { words: 100000, monthly_credits: 1000, api_keys_per_project: 5 }, pro: { words: null, monthly_credits: 10000, api_keys_per_project: null } };
const price = (amount, interval = "month") => ({ amount, currency: "usd", interval });
const PLANS = {
  enabled: true,
  plans: [
    { id: "free", name: "Free", price: price(0), seat_price: null, yearly: null, ...LIMITS.free },
    { id: "plus", name: "Plus", price: price(900), seat_price: price(900), yearly: { price: price(7560, "year"), seat_price: price(7560, "year") }, ...LIMITS.plus },
    { id: "pro", name: "Pro", price: price(2900), seat_price: price(900), yearly: { price: price(24360, "year"), seat_price: price(7560, "year") }, ...LIMITS.pro },
  ],
  credit_packs: [{ id: "prod_pack_5k", credits: 5000, price: price(500, null) }],
};
const paying = (more = {}) => ({
  enabled: true,
  plan: { id: "plus", name: "Plus", interval: "month" },
  limits: LIMITS.plus,
  usage: { words: 99200 },
  credits: { plan_left: 12, plan_allowance: 1000, purchased: 250, period_start: "2026-12-22T09:00:00.000Z", period_end: "2027-01-22T09:00:00.000Z" },
  subscription: { status: "active", plan: "plus", interval: "month", cancel_at_period_end: false, current_period_end: "2027-01-22T09:00:00.000Z", ...more },
  seats: { allowed: 3, used: 2, purchased: 3, for_sale: true },
  portal: true,
});
const sells = (account) => async (page) => {
  await page.route("**/v1/auth/config", async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), billing: true } }));
  await page.route("**/v1/billing/plans", (route) => route.fulfill({ json: PLANS }));
  await page.route("**/v1/billing", (route) => route.fulfill({ json: account }));
};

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

// A text that is open to be written, with what is beside it, and the strings that are chosen.
async function lookAtText(who, slug, tag) {
  const s = await openMarked(who, slug, "/translations", tag, { mayFail: true });
  const { page } = s;
  const left = [];
  const look = async (where) => {
    await settled(page);
    left.push(...(await english(page, tag)).map((line) => [line, where]));
  };
  await s.row("zorv.buy").locator('[data-nav="vi"]').click();
  const box = page.locator(".cell--open");
  const text = box.locator("textarea").first();
  await text.waitFor();
  await look("an open text and its comments");
  await box.locator('[data-do="history"]').click();
  await look("the history of a text");
  // what cannot be stored is refused in a sentence of the server
  await text.fill("Zorv {n");
  await look("a text with a mistake");
  await text.press("Control+Enter");
  await look("a text that was refused");
  await text.fill("Zorv {n} tup.");
  await text.press("Escape");
  await page.locator('.srow[data-id] [role="checkbox"]').first().click();
  await look("a chosen string");
  for await (const door of opened(page)) await look(`a chosen string, ${door}`);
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
  const says = LANGUAGES[tag];
  test(`every screen of the dashboard speaks ${says}`, { skip: SKIP }, async () => {
    const w = await world(`plomek-${tag}`);
    const own = (user, ...addresses) => lookAt(user, w.slug, addresses, tag);
    const found = await Promise.all([
      own(w.owner, "", "/translations", "/checks"),
      own(w.owner, "/glossary", "/trash", "/io", "/delivery", "#/projects", "#/projects/new"),
      own(w.owner, "/settings", "#/team", "#/invites", "#/developers", "#/api", "#/memory"),
      own(w.owner, "#/notifications", "#/sign-in", "#/delete-account", "#/device", "#/edit", "#/nowhere"),
    ]);
    // people who may do less, and somebody who is not in yet
    found.push(
      ...(await Promise.all([
        own(w.mate, "", "/translations", "/glossary", "/settings", "/io", "#/team"),
        own(w.guest, "#/projects", "#/invites", "", "#/notifications"),
        own({ token: "" }, "#/login", "#/signup", "#/forgot", "#/reset?token=zorv", "#/continue", "#/authorize/zorv", "#/device", "#/invites/zorv?t=zorv", "#/nowhere"),
        lookAt(w.owner, w.slug, ["#/billing", "#/team", "#/projects"], tag, { before: sells(paying()) }),
        lookAt(w.owner, w.slug, ["#/billing"], tag, { before: sells(paying({ cancel_at_period_end: true })) }),
      ])),
    );
    assert.deepEqual(told(found.flat()), []);
  });

  test(`a text that is open and strings that are chosen speak ${says}`, { skip: SKIP }, async () => {
    const w = await world(`plomok-${tag}`);
    assert.deepEqual(told(await lookAtText(w.owner, w.slug, tag)), []);
  });
}
