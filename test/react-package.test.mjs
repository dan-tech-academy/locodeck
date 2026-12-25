// The npm package @locodeck/react (packages/react): how it shows messages, where it gets its strings from,
// what a server and a browser render, and what the page's side of editing lets through (packages/react/EDITING.md).
// Runs without the server of the other suites: the address of the strings and the window of locodeck are
// played here, on ports of their own.
//
// Messages, strings and the search for the string behind a text need nothing but `npm ci` in the root. What
// renders with React is skipped without the packages of packages/react (npm ci --prefix packages/react), and
// what needs a browser is skipped without Playwright too.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fileFormat } from "../worker/formats/index.ts";
import { formatIcu, validateIcu } from "../worker/icu.ts";
import { createFinder, namespacesIn, rewrite } from "../packages/react/src/find.ts";
import { fill, parse, show } from "../packages/react/src/icu.ts";
import { createStore } from "../packages/react/src/store.ts";
import { addressesOf, chainOf, flat } from "../packages/react/src/strings.ts";

const PACKAGE = new URL("../packages/react/", import.meta.url);
const inPackage = createRequire(new URL("package.json", PACKAGE));
const load = (require, name) => {
  try {
    return require(name);
  } catch {
    return null;
  }
};
const React = load(inPackage, "react");
const NO_REACT = !React && "needs the packages of packages/react (npm ci --prefix packages/react)";
const playwright = load(createRequire(import.meta.url), "playwright");
const NO_BROWSER = NO_REACT || (!playwright && "needs Playwright and its Chromium (npm install --no-save playwright && npx playwright install chromium)");

// ---------- messages ----------

const words = (pieces) => pieces.map((piece) => (typeof piece === "string" ? piece : String(piece[0] ?? ""))).join("");
function format(text, values = {}, language = "en", timeZone = "UTC") {
  const message = parse(text);
  // spaces that do not break differ between versions of Intl
  return words(message ? show(message, values, { language, timeZone }) : fill(text, values)).replace(/[\u00a0\u202f]/g, " ");
}

test("plurals, ordinals and selects show the case that the language wants, one inside another", () => {
  const files = "{n, plural, one {# plik} few {# pliki} many {# plików} other {# pliku}}";
  assert.deepEqual([1, 3, 5, 22, 1.5].map((n) => format(files, { n }, "pl")), ["1 plik", "3 pliki", "5 plików", "22 pliki", "1,5 pliku"]);
  assert.equal(format("{n, plural, other {# tệp}}", { n: 12345 }, "vi"), "12.345 tệp");
  const place = "{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}";
  assert.deepEqual([1, 2, 3, 11, 21].map((n) => format(place, { n })), ["1st", "2nd", "3rd", "11th", "21st"]);
  const guests = "{n, plural, offset:1 =0 {Nobody} =1 {{host}} one {{host} and # guest} other {{host} and # guests}}";
  assert.deepEqual([0, 1, 2, 3].map((n) => format(guests, { n, host: "Ana" })), ["Nobody", "Ana", "Ana and 1 guest", "Ana and 2 guests"]);
  const nested = "{who, select, she {{n, plural, one {her file} other {her # files}}} other {{n, plural, one {their file} other {their # files}}}}";
  assert.equal(format(nested, { who: "she", n: 2 }), "her 2 files");
  assert.equal(format(nested, { who: "they", n: 1 }), "their file");
  // a select inside a plural still knows the number
  assert.equal(format("{n, plural, other {{who, select, she {# of hers} other {#}}}}", { n: 4, who: "she" }), "4 of hers");
});

test("numbers, dates and times take the usual styles and skeletons", () => {
  const day = new Date(Date.UTC(2026, 11, 3, 15, 4, 5));
  for (const [text, value, language, shown] of [
    ["{x}", 1234.5, "de", "1234.5"],
    ["{x, number}", 1234.5, "de", "1.234,5"],
    ["{x, number, integer}", 1234.5, "en", "1,235"],
    ["{x, number, percent}", 0.256, "en", "26%"],
    ["{x, number, ::percent .0}", 0.256, "en", "25.6%"],
    ["{x, number, ::currency/EUR}", 12, "de", "12,00 €"],
    ["{x, number, ::currency/USD .}", 12.4, "en", "$12"],
    ["{x, number, ::currency/CAD unit-width-narrow}", 12, "en", "$12.00"],
    ["{x, number, ::.00}", 1.005, "en", "1.01"],
    ["{x, number, ::.0#}", 2, "en", "2.0"],
    ["{x, number, ::@@#}", 1234.5, "en", "1,230"],
    ["{x, number, ::compact-short}", 12_300, "en", "12K"],
    ["{x, number, ::KK}", 2_000_000, "en", "2 million"],
    ["{x, number, ::group-off}", 12_300, "en", "12300"],
    ["{x, number, ::+!}", 5, "en", "+5"],
    ["{x, number, ::unit/kilometer-per-hour}", 80, "en", "80 km/h"],
    ["{x, number, ::measure-unit/length-meter unit-width-full-name}", 3, "en", "3 meters"],
    ["{x, number, ::scale/0.01 currency/USD}", 1999, "en", "$19.99"],
    ["{x, number, ::000}", 7, "en", "007"],
    ["{x, date, short}", day, "en", "12/3/26"],
    ["{x, date, medium}", day, "en", "Dec 3, 2026"],
    ["{x, date, full}", day, "vi", "Thứ Năm, 3 tháng 12, 2026"],
    ["{x, date, ::MMMd}", day.toISOString(), "en", "Dec 3"],
    ["{x, time, short}", day, "en", "3:04 PM"],
    ["{x, time, ::Hmm}", day.getTime(), "en", "15:04"],
    // a part that is not known is left out alone
    ["{x, number, ::sign-accounting-always currency/USD}", 5, "en", "$5.00"],
    ["{x, number, ::.0 weird}", 1234.5, "en", "1,234.5"],
    // with nothing known the value shows as it is, and a date in the medium style
    ["{x, number, ::weird}", 1234.5, "en", "1234.5"],
    ["{x, number, ::currency/EURO}", 5, "en", "5"],
    ["{x, number}", "many", "en", "many"],
    ["{x, date, ::QQQ}", day, "en", "Dec 3, 2026"],
    ["{x, date}", "some day", "en", "some day"],
    ["{x, spellout}", 5, "en", "5"],
    ["{x, number}", 5, "not a language", "5"],
  ]) {
    assert.equal(format(text, { x: value }, language), shown.replace(/[\u00a0\u202f]/g, " "), `${text} in ${language}`);
  }
  assert.equal(format("{x, time, short}", { x: day }, "en", "Asia/Ho_Chi_Minh"), "10:04 PM");
});

test("an apostrophe means what it means in locodeck", () => {
  const values = { name: "Ana", n: 1 };
  // the same as in the Worker, which reads l'{name} as an apostrophe and a placeholder
  for (const text of [
    "l'{name}",
    "L'{ name } est là, l'ami",
    "File '{name}' not found",
    "100% '#' # {name}",
    "Use '{' to start",
    "Press '}' to close {name}",
    "'{''{' for {name}",
    "{n, plural, one {'{' # '#'} other {'}'}}",
    "{n, plural, one {'{name}' has # file} other {'{name}' has # files}}",
    "{{name}} %{name} ${name}",
    "{ {name} }",
    "{'name'}",
    "{ }",
  ]) {
    validateIcu(text);
    assert.equal(format(text, values), formatIcu(text, values, "en"), text);
  }
  for (const [text, shown] of [
    ["It''s {name}''s", "It's Ana's"],
    ["Use '{' and '}' around {name}", "Use { and } around Ana"],
    ["It''s '{{' for l'{name}", "It's {{ for l'Ana"],
    ["Write '{name}' or '{}'", "Write 'Ana' or {}"],
    // ICU's own quotes, where nothing else works out
    ["a '{word' {name}", "a {word Ana"],
  ]) {
    assert.equal(format(text, values), shown, text);
  }
});

test("a broken message shows its text, and a value that is missing its name", () => {
  assert.equal(format("{n, plural, one {x} {name}", { name: "Ana" }), "{n, plural, one {x} Ana");
  assert.equal(format("{n, plural, one {x}}", { n: 1 }), "{n, plural, one {x}}");
  assert.equal(format("Hi {name", {}), "Hi {name");
  assert.equal(format("Hi {name}, {n, number}"), "Hi {name}, {n}");
  assert.equal(format("{n, plural, one {# file} other {# files}}"), "{n} files");
  assert.equal(format("{who, select, she {her} other {their}}"), "their");
  assert.equal(format("{toString} {constructor}"), "{toString} {constructor}");
  const deep = "{a, select, other {".repeat(50_000);
  const start = performance.now();
  assert.equal(format(deep), deep);
  assert.equal(format("{a, plural, one {".repeat(200) + "'".repeat(50_000)).length, 200 * 17 + 25_000 * 2);
  assert.ok(performance.now() - start < 2000, "and takes no time");
});

// ---------- strings ----------

test("the strings of a file have the keys that locodeck gives them", async () => {
  const entries = [["nav", "Menu"], ["nav.home", "Home"], ["nav.map.open", "Open"], ["pay", "Pay"], ["__proto__.x", "y"]];
  const { data } = await fileFormat("json").write(null, entries.map(([key, en]) => ({ key, texts: { en } })), "en", "en");
  const read = await fileFormat("json").read(data, "en", "en");
  assert.deepEqual([...flat(JSON.parse(data))].sort(), read.entries.map(({ key, text }) => [key, text]).sort());
  assert.deepEqual([...flat(JSON.parse(data))].sort(), entries.sort());
  assert.deepEqual([...flat({ "nav.home": "Home", empty: "" })], [["nav.home", "Home"]]);
});

test("a language falls back to the wider one and then to the ones that are named", () => {
  assert.deepEqual(chainOf("vi-VN", "en-GB"), ["vi-VN", "vi", "en-GB", "en"]);
  assert.deepEqual(chainOf("zh-Hant-TW", ["zh", "en"]), ["zh-Hant-TW", "zh-Hant", "zh", "en"]);
  assert.deepEqual(chainOf("en"), ["en"]);
});

test("a language from the address of a page cannot lead out of the project's folder", () => {
  assert.deepEqual(addressesOf("https://cdn.test/p/abc/", "vi"), ["https://cdn.test/p/abc/vi.json", "https://cdn.test/p/abc/default/vi.json"]);
  assert.deepEqual(addressesOf("https://cdn.test/p/abc", "check out/vi"), ["https://cdn.test/p/abc/check%20out/vi.json"]);
  for (const file of ["../../p/other/vi", "..", "a/../../b/vi", "./vi", "/vi", ""]) assert.deepEqual(addressesOf("https://cdn.test/p/abc", file), [], file);
  assert.deepEqual(addressesOf("https://cdn.test/p/abc", "%2e%2e/vi?x#"), ["https://cdn.test/p/abc/%252e%252e/vi%3Fx%23.json"]);
});

test("a language that is no real one counts as one that is not there", () => {
  assert.deepEqual(chainOf("a-b-c-d-e"), ["a-b-c-d-e", "a-b-c-d", "a-b-c", "a-b", "a"]);
  for (const tag of ["a-b-c-d-e-f", "a-".repeat(500) + "a", "x".repeat(36), "-".repeat(20)]) {
    assert.deepEqual(chainOf(tag), [], tag);
    assert.deepEqual(chainOf(tag, "en"), ["en"], tag);
  }
});

// A page for the store alone: what it asks for, and what it gets
function pageFor(t, files) {
  const asked = [];
  const kept = new Map();
  const listeners = new Map();
  const answers = { files, delay: 0, down: false };
  const add = (name, listener) => listeners.set(name, listener);
  const given = {
    window: { addEventListener: add, removeEventListener() {} },
    document: { visibilityState: "visible", addEventListener: add, removeEventListener() {} },
    localStorage: { getItem: (name) => kept.get(name) ?? null, setItem: (name, value) => kept.set(name, value), removeItem: (name) => kept.delete(name) },
    fetch: async (address, { signal }) => {
      asked.push(address);
      if (answers.down) throw new TypeError("Failed to fetch");
      const file = address.slice("https://cdn.test/p/abc/".length, -".json".length);
      const wait = answers.slow?.[file];
      if (wait) await Promise.race([wait, new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))]);
      return answers.files[file] ? new Response(JSON.stringify(answers.files[file])) : new Response("", { status: 404 });
    },
  };
  for (const [name, value] of Object.entries(given)) {
    const had = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (had ? Object.defineProperty(globalThis, name, had) : delete globalThis[name]));
  }
  return { asked, kept, answers, focus: () => listeners.get("focus")() };
}
const settle = () => new Promise((done) => setTimeout(done, 5));
const text = (shown, key, namespace = "default") => shown.find(namespace, key)?.text;
const FROM = "https://cdn.test/p/abc";

test("the strings of the app show first, newer ones come after and are kept for the next visit", async (t) => {
  const page = pageFor(t, { vi: { pay: "Thanh toán ngay" }, en: { pay: "Pay", only: "Only here" } });
  const options = { from: FROM, language: "vi", fallback: "en", strings: { vi: { pay: "Trả" }, en: { pay: "Pay" } } };
  const store = createStore(options);
  assert.equal(text(store.now(), "pay"), "Trả");
  assert.equal(store.now(), store.first(), "nothing to change after a server rendered the page");
  // it may still come, so its name does not show yet
  assert.equal(store.now().find("default", "only"), null);
  assert.deepEqual(page.asked, [], "nothing is asked before the page is there");
  store.start();
  await settle();
  assert.equal(text(store.now(), "pay"), "Thanh toán ngay");
  assert.deepEqual(store.now().find("default", "only"), { text: "Only here", language: "en" });
  assert.equal(store.now().find("default", "nobody"), undefined);
  assert.equal(text(store.first(), "pay"), "Trả", "what the server rendered stays what it was");

  // a server renders the page again, with something newer
  store.update({ ...options, strings: { ...options.strings } });
  assert.equal(text(store.now(), "pay"), "Thanh toán ngay");
  store.update({ ...options, strings: { ...options.strings, vi: { pay: "Trả luôn" } } });
  assert.equal(text(store.now(), "pay"), "Trả luôn");

  const again = createStore(options);
  assert.equal(text(again.now(), "pay"), "Thanh toán ngay");
  assert.equal(text(again.first(), "pay"), "Trả");
  // a new build of the app brings other strings, and nobody knows which are newer
  assert.equal(text(createStore({ ...options, strings: { ...options.strings, vi: { pay: "Mua" } } }).now(), "pay"), "Mua");
  assert.equal(text(createStore({ ...options, keep: false }).now(), "pay"), "Trả");
  page.kept.set(`locodeck ${FROM}`, "broken");
  assert.equal(text(createStore(options).now(), "pay"), "Trả");
});

test("strings that are the same change nothing, and are asked for once a minute at most", async (t) => {
  const page = pageFor(t, { en: { pay: "Pay" } });
  const store = createStore({ from: FROM, language: "en", strings: { en: { pay: "Pay" } } });
  let shown = 0;
  store.subscribe(() => shown++);
  store.start();
  await settle();
  assert.equal(page.asked.length, 1);
  page.focus();
  page.focus();
  assert.equal(page.asked.length, 1);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
  page.focus();
  page.focus();
  assert.equal(page.asked.length, 2);
  await settle();
  assert.equal(shown, 0);
  assert.equal(page.kept.size, 0, "the app has them already");
});

test("another language takes over when all of it is here, and not when it did not come", async (t) => {
  let arrive;
  const page = pageFor(t, { en: { pay: "Pay" }, vi: { pay: "Trả" }, "checkout/vi": { total: "Tổng" }, "checkout/en": { total: "Total" } });
  const store = createStore({ from: FROM, language: "en", fallback: "en", strings: { en: { pay: "Pay" } }, onError() {} });
  store.need("checkout");
  store.start();
  await settle();
  const seen = [];
  store.subscribe(() => seen.push([store.now().language, store.now().loading, text(store.now(), "pay"), text(store.now(), "total", "checkout")].join()));
  page.answers.slow = { "checkout/vi": new Promise((done) => (arrive = done)) };
  const changed = store.setLanguage("vi");
  await settle();
  arrive();
  await changed;
  assert.deepEqual(seen, ["en,true,Pay,Total", "vi,false,Trả,Tổng"], "never half of it");

  page.answers.down = true;
  await store.setLanguage("ja");
  assert.equal(store.now().language, "vi");
  assert.equal(store.now().loading, false);
  page.answers.down = false;
  page.answers.files.ja = { pay: "支払う" };
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
  page.focus();
  await settle();
  assert.equal(store.now().language, "ja", "it comes with the next look");
  assert.equal(text(store.now(), "total", "checkout"), "Total");
  // back at once, since it is here
  void store.setLanguage("vi");
  assert.equal(store.now().language, "vi");
});

test("a language shows when its own strings are here, and a slow one to fall back to holds up nothing", async (t) => {
  const never = new Promise(() => {});
  const late = [];
  t.mock.method(AbortSignal, "timeout", () => {
    late.push(new AbortController());
    return late.at(-1).signal;
  });
  const page = pageFor(t, { vi: { pay: "Trả" }, en: { pay: "Pay", only: "Only here" } });
  page.answers.slow = { en: never };
  const errors = [];
  const store = createStore({ from: FROM, language: "vi", fallback: "en", onError: ({ message }) => errors.push(message) });
  store.start();
  assert.equal(store.now().loading, true);
  await settle();
  assert.equal(text(store.now(), "pay"), "Trả");
  assert.equal(store.now().loading, false);
  assert.equal(store.now().find("default", "only"), null, "it may still come");

  // the same for a language that somebody chooses
  page.answers.files.ja = { pay: "支払う" };
  await store.setLanguage("ja");
  assert.equal(store.now().language, "ja");

  // a request that hangs ends, and the next look asks again
  for (const one of late) one.abort(new Error("too late"));
  await settle();
  assert.deepEqual(errors, [`The strings of en did not come from ${FROM}: too late`]);
  assert.equal(store.now().find("default", "only"), undefined);
  page.answers.slow = {};
  page.asked.length = 0;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
  page.focus();
  await settle();
  assert.deepEqual(page.asked, [`${FROM}/ja.json`, `${FROM}/en.json`]);
  assert.equal(text(store.now(), "only"), "Only here");
});

test("the text to fall back to does not show for a moment before the one of the language", async (t) => {
  let arrive;
  const page = pageFor(t, { vi: { pay: "Trả" }, en: { pay: "Pay" } });
  page.answers.slow = { vi: new Promise((done) => (arrive = done)) };
  const store = createStore({ from: FROM, language: "vi", fallback: "en" });
  const seen = [];
  store.subscribe(() => seen.push(text(store.now(), "pay")));
  store.start();
  await settle();
  assert.deepEqual(seen, []);
  arrive();
  await settle();
  assert.deepEqual([...new Set(seen)], ["Trả"]);
});

test("a language that did not come is asked for again when somebody chooses it again", async (t) => {
  const page = pageFor(t, { en: { pay: "Pay" }, vi: { pay: "Trả" } });
  const store = createStore({ from: FROM, language: "en", strings: { en: { pay: "Pay" } }, onError() {} });
  store.start();
  await settle();
  page.answers.down = true;
  await store.setLanguage("vi");
  assert.equal(store.now().language, "en");
  page.answers.down = false;
  page.asked.length = 0;
  await Promise.all([store.setLanguage("vi"), store.setLanguage("vi")]);
  assert.deepEqual(page.asked, [`${FROM}/vi.json`], "two presses are one request");
  assert.equal(store.now().language, "vi");
  await store.setLanguage("vi");
  assert.equal(page.asked.length, 1, "it is here");
});

test("a language that comes with its own strings leaves the page as it is until all of it is here", async (t) => {
  const page = pageFor(t, { vi: { pay: "Trả" }, en: { pay: "Pay" }, "checkout/vi": { total: "Tổng" }, "checkout/en": { total: "Total" } });
  const options = { from: FROM, language: "vi", strings: { vi: { pay: "Trả" } } };
  const store = createStore(options);
  store.need("checkout");
  store.start();
  await settle();
  const seen = [];
  store.subscribe(() => seen.push([store.now().language, text(store.now(), "pay"), text(store.now(), "total", "checkout")].join()));
  // a server rendered the page in another language, and sent the strings of that one alone
  store.update({ ...options, language: "en", strings: { en: { pay: "Pay" } } });
  await store.setLanguage("en");
  assert.deepEqual([...new Set(seen)], ["vi,Trả,Tổng", "en,Pay,Total"]);
  // and back, with nothing but what is here
  page.answers.down = true;
  await store.setLanguage("vi");
  assert.equal(seen.at(-1), "vi,Trả,Tổng");
});

test("strings that a server sends later are compared with the address once more", async (t) => {
  const page = pageFor(t, { en: { pay: "Pay now" } });
  const options = { from: FROM, language: "en", strings: { en: { pay: "Pay" } } };
  const store = createStore(options);
  store.start();
  await settle();
  page.asked.length = 0;
  // a page that Next.js made between the two
  store.update({ ...options, strings: { en: { pay: "Pay soon" } } });
  assert.equal(text(store.now(), "pay"), "Pay soon");
  await settle();
  assert.equal(text(store.now(), "pay"), "Pay now");
  assert.deepEqual(page.asked, [`${FROM}/en.json`]);
  store.update({ ...options, strings: { en: { pay: "Pay soon" } } });
  await settle();
  assert.equal(page.asked.length, 1, "the same ones change nothing");
});

test("another time zone and another language to fall back to show at once", async (t) => {
  const page = pageFor(t, { en: { hi: "Hi" }, de: { hi: "Hallo", bye: "Tschüss" } });
  const options = { from: FROM, language: "vi", timeZone: "UTC", fallback: "en", strings: { vi: { at: "{x, time, short}" } } };
  const store = createStore(options);
  store.start();
  await settle();
  let shown = 0;
  store.subscribe(() => shown++);
  store.update({ ...options, fallback: ["en"] });
  assert.equal(shown, 0, "the same said in another way");
  store.update({ ...options, timeZone: "Asia/Tokyo" });
  assert.deepEqual([shown, store.timeZone], [1, "Asia/Tokyo"]);
  page.asked.length = 0;
  store.update({ ...options, timeZone: "Asia/Tokyo", fallback: "de" });
  assert.equal(store.now().find("default", "hi"), null, "on its way");
  await settle();
  assert.deepEqual(page.asked, [`${FROM}/de.json`]);
  assert.deepEqual(store.now().find("default", "hi"), { text: "Hallo", language: "de" });
});

test("an address that fails leaves the strings of the app, and says so once", async (t) => {
  const page = pageFor(t, {});
  page.answers.down = true;
  const errors = [];
  const store = createStore({ from: FROM, language: "en", strings: { en: { pay: "Pay" } }, onError: ({ message }) => errors.push(message) });
  store.start();
  await settle();
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
  page.focus();
  await settle();
  assert.equal(text(store.now(), "pay"), "Pay");
  assert.equal(store.now().find("default", "gone"), undefined);
  assert.deepEqual(errors, [`The strings of en did not come from ${FROM}: Failed to fetch`]);
});

test("a text that was just edited stays until the address has something newer", async (t) => {
  const page = pageFor(t, { en: { pay: "Pay", buy: "Buy" } });
  const store = createStore({ from: FROM, language: "en" });
  store.start();
  await settle();
  store.edit("default", "en", "pay", "Pay now");
  store.edit("default", "en", "buy", "");
  assert.equal(text(store.now(), "pay"), "Pay now");
  assert.equal(store.now().find("default", "buy"), undefined);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
  page.focus();
  await settle();
  assert.equal(text(store.now(), "pay"), "Pay now", "the address has the old one for a moment");
  page.answers.files.en = { pay: "Pay today", buy: "Buy" };
  t.mock.timers.setTime(Date.now() + 61_000);
  page.focus();
  await settle();
  assert.equal(text(store.now(), "pay"), "Pay today");
});

// ---------- the string behind a text ----------

const keysOf = (finder, words) => finder.find(words).map(({ key }) => key);

test("a text leads to every string it can come from", () => {
  const finder = createFinder();
  const file = (texts, language = "vi", namespace = "default") => ({ namespace, language, texts: new Map(Object.entries(texts)) });
  finder.know([
    file({
      save: "Lưu",
      "form.save": "Lưu",
      hello: "Chào {name}, bạn có {n, plural, =0 {không có tin} other {# tin mới}}",
      terms: "Tôi đồng ý với <a>điều khoản</a> của {shop}",
      only: "{name}",
      price: "{n} đ",
    }),
    file({ save: "Save", help: "Help is on its way" }, "en"),
  ]);
  assert.deepEqual(keysOf(finder, "Lưu"), ["save", "form.save"]);
  assert.deepEqual(keysOf(finder, "  Lưu\n "), ["save", "form.save"]);
  assert.deepEqual(finder.find("Chào Ana, bạn có 12 tin mới").map(({ key, values }) => [key, values]), [["hello", { name: "Ana", n: "12" }]]);
  assert.deepEqual(keysOf(finder, "Chào Ana, bạn có không có tin"), ["hello"]);
  assert.deepEqual(finder.find("điều khoản").map(({ key, run }) => [key, run]), [["terms", 1]]);
  assert.deepEqual(keysOf(finder, "của Ana's"), ["terms"]);
  assert.deepEqual(finder.find("Help is on its way").map(({ language }) => language), ["en"]);
  // what no string says, and what only an open {name} would, is nobody's
  for (const words of ["Save", "Ana", "Lưu ý", "12", "", "Chào Ana, bạn có tin mới"]) assert.deepEqual(keysOf(finder, words), [], words);

  // what the page is known to show comes first, also where the app put two texts together
  finder.seen("Lưu", "default", "form.save", "vi");
  finder.seen("12 đ", "default", "price", "vi");
  assert.deepEqual(finder.find("Lưu").map(({ key, seen }) => [key, seen]), [["form.save", true], ["save", false]]);
  assert.deepEqual(keysOf(finder, "Lưu: 12 đ"), ["form.save", "price"]);
  assert.deepEqual(namespacesIn({ files: { "vi.json": "1", "check/out/vi.json": "2", "check/out/en.json": "3" } }), ["default", "check/out"]);
  for (const index of [null, 5, [], { files: "x" }]) assert.deepEqual(namespacesIn(index), []);
});

test("a new text takes the values that stand on the page, and only when they give all of it", () => {
  const match = (values, run = 0) => ({ namespace: "default", key: "k", language: "en", seen: false, run, values });
  assert.equal(rewrite("Buy it", match({}), "en"), "Buy it");
  assert.equal(rewrite("Bye {name}, {n, plural, one {# day} other {# days}} left", match({ name: "Ana", n: "3" }), "en"), "Bye Ana, 3 days left");
  assert.equal(rewrite("Read our <a>terms</a>", match({}, 1), "en"), "terms");
  assert.equal(rewrite("Bye {name} from {shop}", match({ name: "Ana" }), "en"), null);
  assert.equal(rewrite("Bye {name} from <a>{shop}</a>", match({ name: "Ana" }), "en"), "Bye Ana from ");
  assert.equal(rewrite("{who, select, she {Her} other {Their}} link", match({}), "en"), null);
  assert.equal(rewrite("No link here", match({}, 1), "en"), null);
  assert.equal(rewrite("Read our <a>terms</a>", match({}, -1), "en"), null, "what the page renders itself is left to it");
});

test("a hostile text or message does not hold up the search", () => {
  const finder = createFinder();
  const texts = new Map(Array.from({ length: 200 }, (_, i) => [`k${i}`, `aa ${"{x} a ".repeat(40)}${i}`]));
  finder.know([{ namespace: "default", language: "en", texts }]);
  const start = performance.now();
  finder.find(`aa ${"a ".repeat(20_000)}!`);
  finder.know([{ namespace: "default", language: "en", texts: new Map([["k", "{a, plural, one {x} other {y}}".repeat(40)]]) }]);
  assert.ok(performance.now() - start < 2000);
});

// ---------- React on a server ----------

const src = (file) => import(new URL(`src/${file}`, PACKAGE));

test("a server renders the strings of the app, with elements in them and without a request", { skip: NO_REACT }, async (t) => {
  const { Locodeck, T, useT } = await src("index.ts");
  const { renderToString } = inPackage("react-dom/server");
  const h = React.createElement;
  t.mock.method(globalThis, "fetch", () => assert.fail("a server asks for nothing here"));
  const strings = {
    vi: {
      pay: "Trả {n, number, ::currency/EUR}",
      terms: "Đọc <a>điều khoản</a><br>của <b>{shop}</b> <i>nhé</i>",
      broken: "{n, plural, one {x}",
      line: "<br>một</br>",
      both: "<a>một <b>hai</a>",
    },
    en: { help: "Help" },
    "checkout/vi": { total: "Tổng" },
  };
  const Page = () => {
    const t = useT();
    const checkout = useT("checkout");
    return h("p", { title: t("pay", { n: 12 }) }, t("help"), "|", checkout("total"), "|", t("nobody"), "|", t("broken", { n: 1 }));
  };
  const html = (...children) => renderToString(h(Locodeck, { language: "vi-VN", fallback: "en", strings, onError() {} }, ...children)).replaceAll("<!-- -->", "").replaceAll("\u00a0", " ");
  assert.equal(html(h(Page)), '<p title="Trả 12,00 €">Help|Tổng|nobody|{n, plural, one {x}</p>');
  const components = { a: h("a", { href: "/terms" }), b: h("b", null, "own"), br: h("br") };
  assert.equal(html(h(T, { id: "terms", values: { shop: "<b>&" }, components })), 'Đọc <a href="/terms">điều khoản</a><br/>của <b>&lt;b&gt;&amp;</b> &lt;i&gt;nhé&lt;/i&gt;');
  // what a translator broke does not end the page
  assert.equal(html(h(T, { id: "line", components })), "<br/>một");
  assert.equal(html(h(T, { id: "both", components })), '<a href="/terms">một <b>own</b>hai</a>');
  assert.equal(html(h(T, { id: "total", ns: "checkout" })), "Tổng");
  assert.throws(() => renderToString(h(Page)), /No <Locodeck> around/);
});

test("getT asks for the strings of a server component, and keeps them for a minute", { skip: NO_REACT }, async (t) => {
  const { getStrings, getT } = await src("server.ts");
  const asked = [];
  const answers = { vi: { hello: "Chào {name}" }, "checkout/vi": { total: "Tổng" } };
  let down = false;
  t.mock.method(globalThis, "fetch", async (address, { headers }) => {
    asked.push([address.slice(FROM.length), headers["if-none-match"]]);
    if (down) throw new Error("down");
    const strings = answers[address.slice(FROM.length + 1, -5)];
    if (!strings) return new Response("", { status: 404 });
    const etag = `"${JSON.stringify(strings).length}"`;
    return headers["if-none-match"] === etag ? new Response(null, { status: 304 }) : new Response(JSON.stringify(strings), { headers: { etag } });
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const options = { from: FROM, language: "vi", strings: { vi: { hello: "Xin chào {name}", old: "Cũ" } }, onError() {} };
  assert.equal((await getT(options))("hello", { name: "Ana" }), "Chào Ana");
  assert.equal((await getT({ ...options, namespace: "checkout" }))("total"), "Tổng");
  await getT(options);
  assert.deepEqual(asked, [["/vi.json", undefined], ["/checkout/vi.json", undefined]]);
  t.mock.timers.setTime(Date.now() + 61_000);
  assert.equal((await getT(options))("hello", { name: "Ana" }), "Chào Ana");
  assert.deepEqual(asked.at(-1), ["/vi.json", `"${JSON.stringify(answers.vi).length}"`], "with the ETag it has");
  down = true;
  t.mock.timers.setTime(Date.now() + 61_000);
  assert.equal((await getT(options))("hello", { name: "Ana" }), "Chào Ana", "the last ones when the address is down");
  assert.equal((await getT({ ...options, from: `${FROM}/new` }))("hello", { name: "Ana" }), "Xin chào Ana", "those of the app when there are none");
  down = false;
  // with what the app has and the address does not, as in the browser
  assert.deepEqual(await getStrings({ ...options, language: "vi-VN", namespaces: ["default", "checkout"] }), { vi: { ...options.strings.vi, ...answers.vi }, "checkout/vi": answers["checkout/vi"] });
  assert.deepEqual(await getStrings({ ...options, strings: undefined }), { vi: answers.vi });
  assert.equal((await getT({ language: "vi", strings: options.strings }))("old"), "Cũ", "without an address there is no request");
});

// An address for server components, of its own for each test, since what it says is remembered
function addressFor(t, files) {
  const from = `https://cdn.test/p/${t.name.replace(/\W+/g, "-")}`;
  const asked = [];
  const answers = { files, how: () => {} };
  const fetch = async (address, options) => {
    const file = address.slice(from.length + 1, -".json".length);
    asked.push(file);
    const other = await answers.how(file, options);
    if (other) return other;
    return answers.files[file] ? Response.json(answers.files[file]) : new Response("", { status: 404 });
  };
  t.mock.method(globalThis, "fetch", fetch);
  return { from, asked, answers, take: () => asked.splice(0) };
}

test("texts that the app has and the address does not have yet show on a server too", { skip: NO_REACT }, async (t) => {
  const { getStrings, getT } = await src("server.ts");
  const { from } = addressFor(t, { en: { nav: { home: "Start" } } });
  const strings = { en: { "nav.home": "Home", nav: { map: "Map" }, constructor: "Built" } };
  assert.deepEqual(await getStrings({ from, language: "en", strings }), { en: { "nav.home": "Start", "nav.map": "Map", constructor: "Built" } });
  const s = await getT({ from, language: "en", strings });
  assert.deepEqual([s("nav.home"), s("nav.map"), s("nobody")], ["Start", "Map", "nobody"]);
});

test("a server gets an error and not the names of the texts when the address fails and nobody has them", { skip: NO_REACT }, async (t) => {
  const { getStrings, getT } = await src("server.ts");
  const { from, answers } = addressFor(t, { en: { title: "Find your bus" }, "checkout/en": { total: "Total" } });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const errors = [];
  const options = { from, language: "vi", fallback: "en", onError: ({ message }) => errors.push(message) };
  const failing = (...files) => (answers.how = (file) => files.includes(file) && new Response("", { status: 503 }));
  const says = (error) => error.message.startsWith(`The strings of vi did not come from ${from}: status 503.`) && error.message.includes("Pass the strings of your app as `strings`");

  // a language to fall back to is enough, and so are the strings of the app
  failing("vi");
  assert.equal((await getT(options))("title"), "Find your bus");
  assert.deepEqual(errors.splice(0), [`The strings of vi did not come from ${from}: status 503`]);
  failing("vi", "en", "checkout/vi", "checkout/en");
  await assert.rejects(getT({ ...options, namespace: "checkout" }), /did not come/);
  assert.equal((await getT({ ...options, namespace: "checkout", strings: { "checkout/en": { total: "Sum" } } }))("total"), "Sum");
  await assert.rejects(getT({ ...options, namespace: "checkout", strings: { en: { title: "Bus" }, "checkout/en": {} } }), /did not come/);
  // what it said before is still there
  t.mock.timers.setTime(Date.now() + 61_000);
  assert.equal((await getT(options))("title"), "Find your bus");
  // and one namespace without its texts is enough to say no
  await assert.rejects(getStrings({ ...options, namespaces: ["default", "checkout"] }), /checkout/);

  // nothing at all, also where it was known that a language is not there
  const { from: other } = { from: `${from}-2` };
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
  assert.equal((await getT({ ...options, from: other }))("title"), "title", "a language that is not there is no failure");
  t.mock.timers.setTime(Date.now() + 61_000);
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  await assert.rejects(getT({ ...options, from: other }), (error) => says({ message: error.message.replace(other, from) }));
});

test("a page waits five seconds for its strings, also when an answer stops halfway", { skip: NO_REACT }, async (t) => {
  const { getT } = await src("server.ts");
  const { from, answers } = addressFor(t, {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  answers.how = () => new Response(new ReadableStream({ start: (body) => body.enqueue(new TextEncoder().encode('{"a":')) }));
  const errors = [];
  let done;
  const waiting = getT({ from, language: "en", strings: { en: { a: "A" } }, onError: ({ message }) => errors.push(message) }).then((s) => (done = s("a")));
  await new Promise(setImmediate);
  t.mock.timers.tick(4900);
  await new Promise(setImmediate);
  assert.equal(done, undefined);
  t.mock.timers.tick(200);
  await waiting;
  assert.equal(done, "A");
  assert.deepEqual(errors, [`The strings of en did not come from ${from}: no answer`]);
});

test("a language that somebody made up costs a server no request", { skip: NO_REACT }, async (t) => {
  const { getT } = await src("server.ts");
  const { from, take } = addressFor(t, { en: { title: "Find your bus" } });
  assert.equal((await getT({ from, language: "a-".repeat(500) + "a", fallback: "en" }))("title"), "Find your bus");
  assert.deepEqual(take(), ["en"]);
  assert.equal((await getT({ from, language: "x".repeat(36) }))("title"), "title");
  assert.deepEqual(take(), []);
});

test("in Next.js every page has a request, and a language that is not there is asked for once a minute", { skip: NO_REACT }, async (t) => {
  const { getT } = await src("server.ts");
  const { from, take, answers } = addressFor(t, { vi: { title: "Tìm xe" } });
  const had = process.env.NEXT_RUNTIME;
  process.env.NEXT_RUNTIME = "nodejs";
  t.after(() => (had === undefined ? delete process.env.NEXT_RUNTIME : (process.env.NEXT_RUNTIME = had)));
  let time = performance.now();
  t.mock.method(performance, "now", () => time);
  // Next.js renders a page anew for each view when its code asks for the time in this way
  t.mock.method(Date, "now", () => assert.fail("Date.now() in Next.js"));
  const options = [];
  answers.how = (_, given) => void options.push(given);

  // the App Router: its own fetch has to hear of what a page is made of
  fetch.__nextPatched = true;
  const view = async (language, fallback) => ((await getT({ from, language, fallback }))("title"), take());
  assert.deepEqual((await view("vi-VN")).sort(), ["default/vi-VN", "vi", "vi-VN"]);
  assert.deepEqual(options[0].next, { revalidate: 60 });
  assert.equal(options[0].signal, undefined);
  assert.deepEqual(await view("vi-VN"), ["vi"]);
  assert.deepEqual(await view("ja"), ["ja", "default/ja"]);
  assert.deepEqual(await view("ja"), ["ja"], "a page without a request would never be made again");
  time += 61_000;
  assert.deepEqual((await view("vi-VN")).sort(), ["default/vi-VN", "vi", "vi-VN"]);

  // the pages router keeps nothing itself
  delete fetch.__nextPatched;
  assert.deepEqual(await view("vi-VN"), []);
  time += 61_000;
  assert.deepEqual((await view("vi-VN")).sort(), ["default/vi-VN", "vi", "vi-VN"]);
  assert.deepEqual(await view("vi-VN"), []);
});

test("languages that somebody made up do not push out the strings that are kept", { skip: NO_REACT }, async (t) => {
  const { getT } = await src("server.ts");
  const { from, answers } = addressFor(t, { en: { title: "Find your bus" } });
  await getT({ from, language: "en" });
  for (let i = 0; i < 600; i++) await getT({ from, language: `x${i}` });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
  answers.how = () => new Response("", { status: 503 });
  assert.equal((await getT({ from, language: "en" }))("title"), "Find your bus");
});

// ---------- in a browser ----------

// Two origins as in real life: the site with its strings, and locodeck with the window. A third one is
// somebody else.
const STRINGS = {
  "en.json": { title: "Find your bus", pay: "Pay {amount, number, ::currency/EUR}", search: "Search stops", close: "Close", again: "Close", terms: "Read the <a>terms</a> of {shop}", server: "Rendered by a server for {name}" },
  "vi.json": { title: "Tìm xe buýt", pay: "Trả {amount, number, ::currency/EUR}", search: "Tìm trạm", close: "Đóng", again: "Đóng" },
  "checkout/en.json": { total: "Total" },
  "checkout/vi.json": { total: "Tổng cộng" },
};
// Another project, for a page that has two
const OTHERS = { "en.json": { help: "Ask the driver", title: "Another title", close: "Close" } };
const APP = `
  import { StrictMode, useState } from "react";
  import { createRoot, hydrateRoot } from "react-dom/client";
  import { Locodeck, T, useLanguage, useT } from "./src/index.ts";
  function Page() {
    const t = useT();
    const { language, loading, setLanguage } = useLanguage();
    window.texts = [...(window.texts ?? []), t("title")];
    return <main>
      <h1>{t("title")}</h1>
      <button id="pay" disabled onClick={() => (window.paid = true)}>{t("pay", { amount: 12 })}</button>
      <input placeholder={t("search")} />
      <button id="close" aria-label={t("close")}><svg width="24" height="24"><rect width="24" height="24" /></svg></button>
      <p id="terms"><T id="terms" values={{ shop: "Ana & Co" }} components={{ a: <a href="/terms" /> }} /></p>
      <p id="both">{\`\${t("close")}: \${t("title")}\`}</p>
      <p id="total"><Total /></p>
      <p id="server" dangerouslySetInnerHTML={{ __html: "Rendered by a server for Ana" }} />
      <p id="foreign">Nobody translates this</p>
      <a id="leave" href="/left">{t("again")}</a>
      <button id="vi" onClick={() => setLanguage(language === "vi" ? "en" : "vi")}>vi</button>
      <output>{language}{loading ? " loading" : ""}</output>
    </main>;
  }
  const Total = () => useT("checkout")("total");
  function Beside() {
    const t = useT();
    return <><p id="help">{t("help")}</p><p id="same">{t("title")}</p></>;
  }
  const { strings, editing, hydrate, beside, from = location.origin + "/p/abc" } = window.setup;
  const appWith = (beside) => <StrictMode>
    <Locodeck from={from} language="en" strings={strings} editing={editing}><Page /></Locodeck>
    {beside && <Locodeck from={location.origin + beside} language="en" editing={editing}><Beside /></Locodeck>}
  </StrictMode>;
  const app = appWith(beside);
  window.alone = () => window.root.render(appWith(null));
  window.errors = [];
  const root = document.getElementById("root");
  if (hydrate) hydrateRoot(root, app, { onRecoverableError: (error) => window.errors.push(String(error)) });
  else window.root = createRoot(root), window.root.render(app);
`;
// Plays the window: it says that it is ready, keeps what it is told, and answers when a test says so.
const WINDOW = `<!doctype html><title>Window</title><script>
  window.told = [];
  window.sites = [];
  addEventListener("message", ({ data, origin, source }) => {
    if (source !== opener) return;
    told.push(data);
    sites.push(origin);
    if (location.pathname === "/edit") source.postMessage({ locodeck: "got", version: 1 }, origin);
  });
  opener?.postMessage({ locodeck: "ready", version: 1 }, "*");
  window.answer = (answer) => opener.postMessage({ locodeck: "changed", version: 1, ...answer }, sites.at(-1));
</script>`;

const servers = [];
const requests = [];
let browser;
let site;
let instance;
let stranger;
let scripts;

async function serve(answer) {
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://x");
    const { status = 200, headers = {}, body = "" } = answer(pathname, request, searchParams) ?? { status: 404 };
    response.writeHead(status, headers).end(body);
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return server.address().port;
}

before(async () => {
  if (NO_BROWSER) return;
  const { build } = await import("esbuild");
  const { outputFiles } = await build({
    stdin: { contents: APP, resolveDir: new URL(".", PACKAGE).pathname, loader: "jsx" },
    bundle: true,
    splitting: true,
    format: "esm",
    outdir: "/out",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"development"' },
    write: false,
  });
  scripts = new Map(outputFiles.map(({ path, text }) => [path.replace("/out", ""), text]));
  const html = { "content-type": "text/html" };
  instance = `http://localhost:${await serve((path) => (path === "/edit" || path === "/elsewhere" ? { headers: html, body: WINDOW } : null))}`;
  stranger = `http://127.0.0.1:${await serve(() => ({ headers: html, body: WINDOW }))}`;
  site = `http://127.0.0.1:${await serve((path, request, query) => {
    requests.push({ path, etag: request.headers["if-none-match"] });
    if (scripts.has(path)) return { headers: { "content-type": "text/javascript" }, body: scripts.get(path) };
    if (path === "/style.css") return { headers: { "content-type": "text/css" }, body: "* { border: 3px solid red !important; display: block !important } ::backdrop { background: black !important }" };
    if (/^\/p\/(abc|def)\//.test(path)) {
      const all = path.startsWith("/p/abc/") ? STRINGS : OTHERS;
      const strings = path.endsWith("/index.json") ? { files: Object.fromEntries(Object.keys(all).map((name) => [name, "hash"])) } : all[path.slice(7)];
      if (!strings) return null;
      const body = JSON.stringify(strings);
      const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
      const headers = { "content-type": "application/json", etag, "cache-control": "public, max-age=15" };
      return request.headers["if-none-match"] === etag ? { status: 304, headers } : { headers, body };
    }
    const setup = JSON.parse(query.get("setup") ?? "{}");
    return {
      headers: { ...html, ...(query.has("coop") && { "cross-origin-opener-policy": "same-origin" }), ...(query.has("csp") && { "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'" }) },
      body: `<!doctype html><html lang="en"><meta charset="utf-8"><title>Site</title>${query.has("style") ? '<link rel="stylesheet" href="/style.css">' : ""}<div id="root">${setup.html ?? ""}</div>
        <script>window.setup = ${JSON.stringify(setup)}</script><script type="module" src="/stdin.js"></script></html>`,
    };
  })}`;
  browser = await playwright.chromium.launch();
});
after(async () => {
  await browser?.close();
  for (const server of servers) server.close();
});

async function visit(t, setup = {}, { query = "", context, ...options } = {}) {
  context ??= await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  t.after(() => context.close());
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  await page.goto(`${site}/?setup=${encodeURIComponent(JSON.stringify({ editing: instance, ...setup }))}${query}`);
  await page.locator("h1").waitFor();
  return { page, context, problems };
}
const marksIn = (page) =>
  page.evaluate(() => {
    const layer = document.querySelector("locodeck-marks")?.shadowRoot.firstChild;
    if (!layer) return null;
    const [drawn, , bar] = layer.children;
    return { count: drawn.firstChild?.childElementCount ?? 0, label: drawn.textContent, line: bar.textContent };
  });
// Holds Alt and moves over an element until it is marked, as a hand does while the code for it arrives
async function mark(page, selector, position = { x: 20, y: 12 }) {
  await page.keyboard.down("Alt");
  for (let i = 0; !(await marksIn(page))?.count; i++) {
    assert.ok(i < 100, `${selector} has no mark`);
    await page.hover(selector, { position: { x: position.x + (i % 2), y: position.y }, force: true });
    await page.waitForTimeout(30);
  }
}
// The same, and then presses it; gives the window that opens
async function press(page, selector, position) {
  await mark(page, selector, position);
  const opened = page.context().waitForEvent("page");
  await page.click(selector, { position, force: true });
  await page.keyboard.up("Alt");
  const window = await opened;
  await window.waitForFunction(() => window.told?.length);
  return window;
}
const told = (window) => window.evaluate(() => window.told.at(-1));

test("the first render is the server's, and newer strings follow without a mismatch", { skip: NO_BROWSER }, async (t) => {
  const old = { en: { ...STRINGS["en.json"], title: "Find a bus" }, "checkout/en": STRINGS["checkout/en.json"] };
  const context = await browser.newContext();
  const { page } = await visit(t, { strings: old }, { context });
  const html = await page.evaluate(() => document.getElementById("root").innerHTML.replace("Find your bus", "Find a bus"));
  await page.waitForFunction(() => document.querySelector("h1").textContent === "Find your bus");
  // the second visit has them from the start, also while the network is down
  await page.route("**/p/abc/**", (route) => route.abort());
  await page.reload();
  await page.locator("h1").waitFor();
  assert.deepEqual([...new Set(await page.evaluate(() => window.texts))], ["Find your bus"]);

  const second = await visit(t, { strings: old, hydrate: true, html: html.replaceAll("Find your bus", "Find a bus") }, { context });
  await second.page.waitForFunction(() => document.querySelector("h1").textContent === "Find your bus");
  assert.deepEqual([...new Set(await second.page.evaluate(() => window.texts))], ["Find a bus", "Find your bus"]);
  assert.deepEqual(await second.page.evaluate(() => window.errors), []);
  assert.deepEqual(second.problems, []);
});

test("the browser asks with the ETag it has, and another language comes in one piece", { skip: NO_BROWSER }, async (t) => {
  const { page } = await visit(t);
  await page.waitForFunction(() => document.querySelector("#total").textContent === "Total");
  requests.length = 0;
  await page.reload();
  await page.locator("h1").waitFor();
  await page.waitForLoadState("networkidle");
  const strings = requests.filter(({ path }) => path.startsWith("/p/abc/"));
  assert.deepEqual(strings.map(({ path }) => path).sort(), ["/p/abc/checkout/en.json", "/p/abc/en.json"]);
  assert.ok(strings.every(({ etag }) => etag), "each with its ETag");
  await page.evaluate(() => {
    window.seen = [];
    new MutationObserver(() => window.seen.push(document.querySelector("h1").textContent + "|" + document.querySelector("#total").textContent)).observe(document.body, { subtree: true, characterData: true, childList: true });
  });
  await page.click("#vi");
  await page.waitForFunction(() => document.querySelector("output").textContent === "vi");
  assert.deepEqual([...new Set(await page.evaluate(() => window.seen))], ["Find your bus|Total", "Tìm xe buýt|Tổng cộng"]);
});

test("Alt marks the text under the pointer, and the code for it comes with the first Alt", { skip: NO_BROWSER }, async (t) => {
  requests.length = 0;
  const { page, problems } = await visit(t, {}, { query: "&style&csp" });
  await page.hover("h1");
  assert.ok(!requests.some(({ path }) => path.includes("editing")), "not before");
  await mark(page, "h1");
  assert.ok(requests.some(({ path }) => path.includes("editing")));
  // the marks are what they are on every page, whatever it says about every element
  const look = await page.evaluate(() => {
    const host = document.querySelector("locodeck-marks");
    const box = host.shadowRoot.firstChild.firstChild.firstChild.firstChild;
    const { borderTopWidth, position } = getComputedStyle(box);
    const { left, top, height } = box.getBoundingClientRect();
    return { borderTopWidth, position, host: getComputedStyle(host).borderTopWidth, takes: document.elementFromPoint(left + 20, top + height / 2).localName };
  });
  assert.deepEqual(look, { borderTopWidth: "0px", position: "absolute", host: "0px", takes: "h1" });
  for (const [selector, label, position] of [
    ["h1", "title", { x: 20, y: 20 }],
    ["#pay", "pay"],
    ["input", "search"],
    ["#close", "close  +1"],
    ["#terms a", "terms", { x: 10, y: 8 }],
    ["#both", "close  +2", { x: 20, y: 10 }],
    ["#total", "total", { x: 10, y: 10 }],
    ["#server", "server", { x: 20, y: 10 }],
  ]) {
    await page.hover(selector, { position, force: true });
    await page.waitForFunction((label) => document.querySelector("locodeck-marks")?.shadowRoot.firstChild.firstChild.textContent === label, label).catch(async () => assert.equal((await marksIn(page))?.label, label, selector));
  }
  await page.hover("#foreign", { position: { x: 20, y: 10 } });
  await page.waitForTimeout(100);
  assert.equal((await marksIn(page)).count, 0, "nobody's text has no mark");
  await page.hover("h1");
  await page.keyboard.up("Alt");
  await page.waitForFunction(() => !document.querySelector("locodeck-marks"));
  assert.deepEqual(problems, []);
});

test("a press tells the window which string it was, and the new text shows at once", { skip: NO_BROWSER }, async (t) => {
  const { page, problems } = await visit(t);
  await page.waitForFunction(() => document.querySelector("#total").textContent === "Total");
  const window = await press(page, "#pay");
  assert.deepEqual(await told(window), {
    locodeck: "edit",
    version: 1,
    project: `${site}/p/abc`,
    language: "en",
    languages: ["en"],
    strings: [{ namespace: "default", key: "pay", language: "en", where: "text", seen: true }],
  });
  assert.deepEqual(await window.evaluate(() => window.sites), [site], "the browser says which site asks");
  assert.equal(await page.evaluate(() => window.paid), undefined, "the page did not get the press");
  await window.evaluate(() => answer({ namespace: "default", key: "pay", language: "en", text: "Buy for {amount, number, ::currency/EUR}" }));
  await page.waitForFunction(() => document.querySelector("#pay").textContent === "Buy for €12.00");

  // the next press goes to the same window, a link is not followed, and all strings with the text are named
  await page.keyboard.down("Alt");
  await page.click("#leave");
  await page.keyboard.up("Alt");
  await window.waitForFunction(() => window.told.length === 2);
  await page.waitForTimeout(800);
  assert.equal(page.context().pages().length, 2, "a window that answers stays the only one");
  assert.equal(new URL(page.url()).pathname, "/");
  assert.deepEqual((await told(window)).strings.map(({ key }) => key), ["close", "again"]);
  // in an attribute, and what a server rendered, with the value that stands there
  await window.evaluate(() => answer({ namespace: "default", key: "close", language: "en", text: "Shut" }));
  await page.waitForFunction(() => document.querySelector("#close").getAttribute("aria-label") === "Shut");
  assert.equal(await page.textContent("#leave"), "Close");
  await page.keyboard.down("Alt");
  await page.click("#server", { position: { x: 20, y: 10 } });
  await page.keyboard.up("Alt");
  await window.waitForFunction(() => window.told.length === 3);
  await window.evaluate(() => answer({ namespace: "default", key: "server", language: "en", text: "For {name}, by a server" }));
  await page.waitForFunction(() => document.querySelector("#server").textContent === "For Ana, by a server");
  await page.keyboard.down("Alt");
  await page.click("#terms a");
  await page.keyboard.up("Alt");
  await window.waitForFunction(() => window.told.length === 4);
  await window.evaluate(() => answer({ namespace: "default", key: "terms", language: "en", text: "Mind the <a>rules</a> of {shop}" }));
  await page.waitForTimeout(150);
  assert.equal(await page.innerHTML("#terms"), 'Mind the <a href="/terms">rules</a> of Ana &amp; Co');
  assert.deepEqual(problems, []);
});

test("the page takes nothing but new texts of what was pressed, from the window it opened", { skip: NO_BROWSER }, async (t) => {
  const { page } = await visit(t);
  const showing = (title) => page.waitForFunction((title) => document.querySelector("h1").textContent === title, title);
  for (const title of ["Tìm xe buýt", "Find your bus"]) {
    await page.click("#vi");
    await showing(title);
  }
  const window = await press(page, "h1", { x: 20, y: 20 });
  const bad = { locodeck: "changed", version: 1, namespace: "default", key: "title", language: "en", text: "Hacked" };
  const unchanged = async (why) => {
    await page.waitForTimeout(80);
    assert.equal(await page.textContent("h1"), "Find your bus", why);
    assert.equal(await page.textContent("#total"), "Total", why);
  };
  // from the page itself, from a frame of a stranger, and from a frame of locodeck's own origin
  await page.evaluate((bad) => window.postMessage(bad, "*"), bad);
  await unchanged("the page itself");
  for (const origin of [stranger, instance]) {
    await page.evaluate((src) => new Promise((done) => {
      const frame = document.createElement("iframe");
      frame.onload = done;
      frame.src = src;
      document.body.append(frame);
    }), `${origin}/elsewhere`);
    const frame = page.frames().find((one) => one.url() === `${origin}/elsewhere`);
    await frame.evaluate((bad) => parent.postMessage(bad, "*"), bad);
    await unchanged(`a frame of ${origin}`);
  }
  // from the window: a string that nobody pressed, another language, and what is no text
  for (const other of [{ namespace: "checkout", key: "total" }, { language: "vi" }, { text: { toString: "x" } }, { text: undefined }, { namespace: ["default"] }]) {
    await window.evaluate((message) => opener.postMessage(message, "*"), { ...bad, ...other });
    await unchanged(JSON.stringify(other));
  }
  // a script in the page presses nothing
  await page.evaluate(() => {
    const button = document.querySelector("#pay");
    const { left, top } = button.getBoundingClientRect();
    for (const name of ["pointerdown", "pointerup"]) button.dispatchEvent(new PointerEvent(name, { bubbles: true, altKey: true, clientX: left + 20, clientY: top + 10 }));
  });
  await page.waitForTimeout(80);
  assert.equal(await window.evaluate(() => window.told.length), 1);
  // once the window shows somebody else's page, it neither says nor hears anything, though it still knows its opener
  await window.evaluate((address) => void (location.href = address), `${stranger}/elsewhere`);
  await window.waitForURL(`${stranger}/elsewhere`);
  assert.ok(await window.evaluate((bad) => (opener.postMessage(bad, "*"), opener.postMessage({ locodeck: "ready" }, "*"), true), bad));
  await unchanged("a stranger in the window");
  assert.deepEqual(await window.evaluate(() => window.told), [], "the stranger hears nothing");
  const next = page.context().waitForEvent("page");
  await page.keyboard.down("Alt");
  await page.click("#total", { position: { x: 10, y: 10 } });
  await page.keyboard.up("Alt");
  // the page asks the one it has first, and nobody answers there
  const fresh = await next;
  await fresh.waitForFunction(() => window.told?.length);
  assert.deepEqual(await window.evaluate(() => window.told), [], "the stranger hears nothing");
  assert.equal((await told(fresh)).strings[0].key, "total");
  // the text in a language that the page did not show is not there later either
  await page.click("#vi");
  await showing("Tìm xe buýt");
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), [`locodeck ${site}/p/abc`], "the page keeps strings and no more");
});

test("a page that opens another one gets no hold of its texts", { skip: NO_BROWSER }, async (t) => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const evil = await context.newPage();
  await evil.goto(`${stranger}/elsewhere`);
  const opened = context.waitForEvent("page");
  await evil.evaluate((address) => void (window.victim = open(address)), `${site}/?setup=${encodeURIComponent(JSON.stringify({ editing: instance }))}`);
  const page = await opened;
  await page.locator("h1").waitFor();
  await page.keyboard.press("Alt");
  await page.waitForTimeout(200);
  await evil.evaluate(() => {
    for (const locodeck of ["ready", "changed"]) victim.postMessage({ locodeck, namespace: "default", key: "title", language: "en", text: "Hacked" }, "*");
  });
  await page.waitForTimeout(100);
  assert.equal(await page.textContent("h1"), "Find your bus");
  assert.deepEqual(await evil.evaluate(() => window.told), []);
});

test("keys choose a text without a mouse", { skip: NO_BROWSER }, async (t) => {
  const { page } = await visit(t);
  await page.waitForFunction(() => document.querySelector("#total").textContent === "Total");
  await page.focus("#close");
  await page.keyboard.press("Alt+Shift+KeyE");
  const label = (text) => page.waitForFunction((text) => document.querySelector("locodeck-marks")?.shadowRoot.firstChild.firstChild.textContent === text, text);
  await label("close  +1");
  await page.keyboard.press("ArrowDown");
  await label("terms");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("ArrowLeft");
  await label("search");
  assert.match(await page.evaluate(() => document.querySelector("locodeck-marks").shadowRoot.querySelector("[aria-live]").textContent), /^Search stops, search$/);
  const opened = page.context().waitForEvent("page");
  await page.keyboard.press("Enter");
  const window = await opened;
  await window.waitForFunction(() => window.told?.length);
  assert.equal((await told(window)).strings[0].where, "placeholder");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("locodeck-marks"));
  assert.equal(await page.evaluate(() => document.activeElement.id), "close", "the page has its focus back");
});

test("Alt + Shift + E types its letter in a field, and only elsewhere starts to choose", { skip: NO_BROWSER }, async (t) => {
  const { page } = await visit(t);
  await page.evaluate(() => document.querySelector("main").insertAdjacentHTML("beforeend", '<textarea></textarea><p id="free" contenteditable>x</p>'));
  const session = await page.context().newCDPSession(page);
  for (const field of ["input", "textarea", "#free"]) {
    await page.focus(field);
    await page.keyboard.type("ann");
    // as a Polish keyboard on a Mac sends it
    for (const type of ["keyDown", "keyUp"]) await session.send("Input.dispatchKeyEvent", { type, modifiers: 9, code: "KeyE", key: "Ę", ...(type === "keyDown" && { text: "Ę" }) });
    await page.waitForTimeout(250);
    await page.keyboard.type("a");
    assert.match(await page.$eval(field, (it) => it.value ?? it.textContent), /annĘa/, field);
    assert.equal(await marksIn(page), null, field);
  }
  await page.focus("#close");
  await page.keyboard.press("Alt+Shift+KeyE");
  await page.waitForFunction(() => document.querySelector("locodeck-marks"));
});

test("the placeholder of a large field is a text like others, and what stands in the field is not", { skip: NO_BROWSER }, async (t) => {
  const { page } = await visit(t);
  // as a server renders it
  await page.evaluate(() => document.querySelector("main").insertAdjacentHTML("beforeend", '<textarea placeholder="Search stops">Close</textarea>'));
  await page.keyboard.press("Alt+Shift+KeyE");
  const label = (text) => page.waitForFunction((text) => document.querySelector("locodeck-marks")?.shadowRoot.firstChild.firstChild.textContent === text, text);
  await label("title");
  // the last one on the page, and then the link before it
  for (const text of ["search", "close  +1"]) {
    await page.keyboard.press("ArrowLeft");
    await label(text).catch(async () => assert.equal((await marksIn(page)).label, text));
  }
  await page.keyboard.press("ArrowRight");
  await label("search");
  const opened = page.context().waitForEvent("page");
  await page.keyboard.press("Enter");
  const window = await opened;
  await window.waitForFunction(() => window.told?.length);
  assert.deepEqual((await told(window)).strings.map(({ key, where }) => [key, where]), [["search", "placeholder"]]);
  await window.evaluate(() => answer({ namespace: "default", key: "search", language: "en", text: "Find a stop" }));
  await page.waitForFunction(() => document.querySelector("textarea").placeholder === "Find a stop");
  assert.equal(await page.inputValue("textarea"), "Close");
});

test("two <Locodeck> on a page share the marks, the keys and the window", { skip: NO_BROWSER }, async (t) => {
  const { page, problems } = await visit(t, { beside: "/p/def" });
  await page.waitForFunction(() => document.querySelector("#help").textContent === "Ask the driver");
  const at = { x: 10, y: 8 };
  const label = async (selector, text) => {
    await page.hover(selector, { position: at, force: true });
    await page.waitForFunction((text) => document.querySelector("locodeck-marks")?.shadowRoot.firstChild.firstChild.textContent === text, text).catch(async () => assert.equal((await marksIn(page))?.label, text, selector));
    assert.deepEqual([(await marksIn(page)).count, await page.locator("locodeck-marks").count()], [1, 1], selector);
  };
  const window = await press(page, "#help", at);
  const about = async () => (({ project, strings }) => [project.slice(site.length), strings.map(({ key }) => key).join()])(await told(window));
  assert.deepEqual(await about(), ["/p/def", "help"]);
  await window.evaluate(() => answer({ namespace: "default", key: "help", language: "en", text: "Ask someone" }));
  await page.waitForFunction(() => document.querySelector("#help").textContent === "Ask someone");

  // both projects have a text with this key, and one with these words
  await page.keyboard.down("Alt");
  await label("#help", "help");
  await label("h1", "title");
  await label("#leave", "close  +1");
  await page.click("h1", { position: at });
  await page.keyboard.up("Alt");
  await window.waitForFunction(() => window.told.length === 2);
  assert.deepEqual(await about(), ["/p/abc", "title"]);
  await window.evaluate(() => {
    answer({ namespace: "default", key: "help", language: "en", text: "Hacked" });
    answer({ namespace: "default", key: "title", language: "en", text: "Find it" });
  });
  await page.waitForFunction(() => document.querySelector("h1").textContent === "Find it");
  assert.deepEqual([await page.textContent("#same"), await page.textContent("#help")], ["Another title", "Ask someone"]);

  // the arrows go through the texts of both, and one Escape ends it
  await page.focus("#leave");
  await page.keyboard.press("Alt+Shift+KeyE");
  for (const [key, text] of [[null, "close  +1"], ["ArrowDown", "help"], ["ArrowDown", "title"], ["ArrowUp", "help"]]) {
    if (key) await page.keyboard.press(key);
    await page.waitForFunction((text) => document.querySelector("locodeck-marks")?.shadowRoot.firstChild.firstChild.textContent === text, text).catch(async () => assert.equal((await marksIn(page))?.label, text));
  }
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("locodeck-marks"));
  await page.waitForTimeout(100);
  assert.equal(await page.locator("locodeck-marks").count(), 0);

  // the one that stays goes on
  await page.evaluate(() => window.alone());
  await page.waitForFunction(() => !document.querySelector("#help"));
  await mark(page, "h1");
  assert.equal((await marksIn(page)).label, "title");
  await page.keyboard.up("Alt");
  assert.deepEqual(problems, []);

  // the same project twice: a new text shows in both
  const { page: twice } = await visit(t, { beside: "/p/abc" });
  await twice.waitForFunction(() => document.querySelector("#same").textContent === "Find your bus");
  const other = await press(twice, "#same", at);
  await other.evaluate(() => answer({ namespace: "default", key: "title", language: "en", text: "Find it" }));
  await twice.waitForFunction(() => document.querySelector("#same").textContent === "Find it" && document.querySelector("h1").textContent === "Find it");
});

test("two fingers held on a touch screen mark every text, and a tap picks one", { skip: NO_BROWSER }, async (t) => {
  const { page } = await visit(t, {}, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.waitForFunction(() => document.querySelector("#total").textContent === "Total");
  const session = await page.context().newCDPSession(page);
  const touch = (type, ...points) => session.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  // a pinch is no hold
  await touch("touchStart", [100, 300], [200, 300]);
  await touch("touchMove", [60, 300], [240, 300]);
  await page.waitForTimeout(700);
  await touch("touchEnd");
  assert.equal(await marksIn(page), null);
  await touch("touchStart", [100, 300], [200, 300]);
  await page.waitForFunction(() => document.querySelector("locodeck-marks")?.shadowRoot.firstChild.firstChild.firstChild?.childElementCount > 5);
  await touch("touchEnd");
  assert.equal((await marksIn(page)).line, "Tap a textDone");
  const opened = page.context().waitForEvent("page");
  await page.tap("#leave");
  const window = await opened;
  await window.waitForFunction(() => window.told?.length);
  assert.deepEqual((await told(window)).strings.map(({ key }) => key), ["close", "again"]);
  await page.locator("locodeck-marks button").tap();
  await page.waitForFunction(() => !document.querySelector("locodeck-marks"));
});

test("editing={false} turns all of it off, and so does an end of the app", { skip: NO_BROWSER }, async (t) => {
  requests.length = 0;
  const { page } = await visit(t, { editing: false });
  await page.keyboard.down("Alt");
  await page.hover("h1");
  await page.waitForTimeout(200);
  assert.ok(!requests.some(({ path }) => path.includes("editing")));
  assert.equal(await marksIn(page), null);

  const { page: wrong } = await visit(t, { editing: "no address" });
  const warned = wrong.waitForEvent("console", { predicate: (message) => message.text().includes("Editing did not start") });
  await wrong.keyboard.press("Alt");
  await warned;

  const { page: other } = await visit(t);
  await mark(other, "h1");
  await other.evaluate(() => window.root.unmount());
  await other.waitForTimeout(100);
  assert.equal(await marksIn(other), null);
});

test("a site that keeps its windows apart is told why nothing happens", { skip: NO_BROWSER }, async (t) => {
  const { page } = await visit(t, {}, { query: "&coop" });
  const warned = page.waitForEvent("console", { predicate: (message) => message.text().includes("same-origin-allow-popups"), timeout: 10_000 });
  await mark(page, "h1");
  await page.click("h1", { position: { x: 20, y: 12 } });
  await warned;
});

// ---------- the package ----------

test("the package needs React and nothing else, and is public", () => {
  const manifest = JSON.parse(readFileSync(new URL("package.json", PACKAGE), "utf8"));
  assert.equal(manifest.name, "@locodeck/react");
  assert.deepEqual(manifest.dependencies ?? {}, {});
  assert.deepEqual(manifest.peerDependencies, { react: "^18.0.0 || ^19.0.0" });
  assert.deepEqual(manifest.publishConfig, { access: "public" });
  // TypeScript without "exports", as moduleResolution node10 is
  for (const [name, { types }] of Object.entries(manifest.exports).filter(([, to]) => to.types)) {
    const file = name === "." ? manifest.types : manifest.typesVersions["*"][name.slice(2)][0];
    assert.equal(file, types, name);
  }
  const used = ["icu", "store", "strings", "translate", "index", "server", "editing", "find", "marks"].flatMap((name) =>
    [...readFileSync(new URL(`src/${name}.ts`, PACKAGE), "utf8").matchAll(/from "([^"]+)"/g)].map(([, from]) => from),
  );
  assert.deepEqual([...new Set(used)].filter((from) => !from.startsWith("./")), ["react"]);
  for (const file of ["README.md", "EDITING.md"]) assert.doesNotMatch(readFileSync(new URL(file, PACKAGE), "utf8"), /[\u2013\u2014]/, file);
});

test("what npm gets: one entry for the browser, one for servers, and types that know the keys", { skip: NO_REACT }, async (t) => {
  const folder = fileURLToPath(PACKAGE);
  execFileSync("npm", ["run", "--silent", "build"], { cwd: folder, stdio: ["ignore", "ignore", "inherit"] });
  const built = new URL("dist/", PACKAGE);
  const code = new Map(readdirSync(built).flatMap((name) => (name.endsWith(".js") ? [[name, readFileSync(new URL(name, built), "utf8")]] : [])));
  const reached = (name, found = new Set()) => {
    if (!found.has(name)) for (const [, next] of [found.add(name), code.get(name)][1].matchAll(/from "\.\/([^"]+)"/g)) reached(next, found);
    return [...found];
  };
  assert.deepEqual([...code].filter(([, text]) => text.startsWith('"use client"')).map(([name]) => name), ["index.js"]);
  assert.ok(!reached("server.js").some((name) => /useState|createContext|"use client"/.test(code.get(name))), "no code for the browser on a server");
  const editing = [...code.keys()].find((name) => name.startsWith("editing"));
  assert.ok(!reached("index.js").includes(editing) && code.get("index.js").includes(`import("./${editing}")`));

  const trial = mkdtempSync(join(tmpdir(), "locodeck-types-"));
  t.after(() => rmSync(trial, { recursive: true, force: true }));
  writeFileSync(join(trial, "en.json"), JSON.stringify({ nav: { home: "Home" }, "nav.map": "Map", pay: "Pay" }));
  writeFileSync(join(trial, "checkout.json"), JSON.stringify({ total: "Total" }));
  writeFileSync(
    join(trial, "keys.tsx"),
    `import { useT, T, type Key } from "@locodeck/react";
import { getT } from "@locodeck/react/server";
import type en from "./en.json";
import type checkout from "./checkout.json";
declare module "@locodeck/react" { interface Keys { default: typeof en; checkout: typeof checkout } }
export const keys: Key[] = ["nav.home", "nav.map", "pay"];
export const t = useT(), c = useT("checkout"), s = await getT({ language: "en" });
export const texts: string[] = [t("nav.home"), c("total"), s("pay", { n: 1, when: new Date() })];
export const some = [<T id="pay" values={{ shop: <b /> }} components={{ a: <a href="/" /> }} />, <T id="total" ns="checkout" />];
// @ts-expect-error
t("nav.hme");
// @ts-expect-error
c("pay");
// @ts-expect-error
useT("chekout");
// @ts-expect-error
s("total");
// @ts-expect-error
export const none = <T id="total" />;
// @ts-expect-error
export const other = <T id="pay" ns="checkout" />;
`,
  );
  const types = join(inPackage.resolve("@types/react/package.json"), "..");
  const at = (name) => [fileURLToPath(new URL(name, PACKAGE))];
  const paths = { "@locodeck/react": at("dist/index.d.ts"), "@locodeck/react/server": at("dist/server.d.ts"), react: [join(types, "index.d.ts")], "react/jsx-runtime": [join(types, "jsx-runtime.d.ts")] };
  const compilerOptions = { strict: true, noEmit: true, target: "es2022", module: "esnext", moduleResolution: "bundler", jsx: "react-jsx", types: [], paths };
  writeFileSync(join(trial, "tsconfig.json"), JSON.stringify({ compilerOptions, files: ["keys.tsx"] }));
  const { status, stdout } = spawnSync("npx", ["tsc", "-p", trial], { cwd: folder, encoding: "utf8" });
  assert.equal(status, 0, stdout);
});
