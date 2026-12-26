// The texts of locodeck in all its languages (public/locales/): every one is whole, is used, and gets what
// it asks for, and none stands in the code instead. What somebody writes in English is written in the other
// languages in the same change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { NAMESPACES, textsOf } from "./speak.mjs";
import { readCode } from "./hardcoded.mjs";
import { BASE, LANGUAGES, pickFromHeader, pickLanguage } from "../public/js/languages.js";
import { hasText, language, listOf, messageParts, rich, speak, t } from "../public/js/i18n.js";
import { html } from "../public/js/ui/dom.js";

const ROOT = new URL("../", import.meta.url);
const files = (folder, kinds) =>
  readdirSync(new URL(folder, ROOT), { recursive: true }).filter((name) => kinds.test(name)).map((name) => `${folder}${name.replaceAll("\\", "/")}`);
const read = (file) => readFileSync(new URL(file, ROOT), "utf8");
const dashboard = files("public/js/", /\.js$/);

// Files whose texts are not in public/locales/ yet, or never will be: what the API and the agents of
// people read is English, and so are the examples of code.
const ENGLISH_ONLY = new Set(["public/js/agent-prompt.js", "public/js/openapi.js"]);
const NOT_YET = new Set(["landing", "legal", "pricing"].map((name) => `public/js/views/${name}.js`));
// What stands in the code all the same: names of languages, and what a page says that has no texts.
const FINE = {
  "app.js": ["locodeck did not load.", "Load it again"],
  "i18n.js": ["… at … of the text: …", "A text was asked for before there was a language. Ask for it when it is shown, not when the module loads."],
  "languages.js": Object.values(LANGUAGES),
  "ui/dom.js": ["Ctrl"],
  // code and names
  "snippets.js": ["Claude Code", "Bearer <token>", "Welcome", "languages add fr"],
  "views/api-reference.js": ["Basics", "One of"],
  "views/bring.js": ["Files"],
  "views/memory.js": ["Files"],
  "views/developers.js": ["… ms", "通知する", "停留所一覧", "空席あり", "きっぷ", "Chuyến tới", "Remind me", "Nhắc tôi"],
  "views/formats.js": ["Flat JSON", "Flat YAML", "String Catalog", "Localizable", "Strings"],
  "views/shared.js": ["Welcome"],
  "views/string-editor.js": ["Gemma 4"],
  // somebody is greeted in many languages at once
  "views/auth.js": ["Hello,", "Chào", "Hallo", "Bonjour", "{name}"],
  "views/invites.js": ["Hello,", "Hallo", "Bonjour"],
  // the terminal as it looks
  "views/device.js": ["Waiting for the decision...", "$ locodeck login --project …", "Check that the page shows the code", "Approved", "Denied", "Expired"],
  // examples of what to type
  "views/bulk.js": ["checkout"],
  "views/delivery.js": ["https://example.com"],
  "views/new-project.js": ["project"],
  "views/settings.js": ["https://example.com/hook"],
  "views/team.js": ["name@example.com"],
  "views/translations.js": ["home.buy"],
};

const others = Object.keys(LANGUAGES).filter((tag) => tag !== BASE);
const english = Object.fromEntries(NAMESPACES.map((name) => [name, textsOf(name, BASE)]));

// What a message asks for and draws: { name: kinds }, and its tags in order.
function shapeOf(message) {
  const asks = {};
  const tags = [];
  const look = (parts, inCase) => {
    for (const part of parts) {
      if (typeof part === "string") tags.push(...(part.match(/<\/?\w+>/g) ?? []));
      else if (part) {
        (asks[part.name] ??= new Set()).add(part.kind ?? "value");
        for (const inner of Object.values(part.cases ?? {})) look(inner, true);
      }
    }
  };
  look(messageParts(message));
  return { asks, tags: [...new Set(tags)].sort() };
}
function pluralsOf(message) {
  const found = [];
  const look = (parts) => {
    for (const part of parts) {
      if (typeof part !== "object" || !part?.cases) continue;
      if (part.kind === "plural") found.push(Object.keys(part.cases));
      Object.values(part.cases).forEach(look);
    }
  };
  look(messageParts(message));
  return found;
}

test("a key stands in one namespace, and the files are in order", () => {
  const seen = new Map();
  for (const [name, texts] of Object.entries(english)) {
    for (const key of Object.keys(texts)) {
      assert.ok(!seen.has(key), `${key} is in ${seen.get(key)} and in ${name}`);
      seen.set(key, name);
      assert.match(key, /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9_-]+)+$/);
    }
    for (const tag of Object.keys(LANGUAGES)) {
      const keys = Object.keys(textsOf(name, tag));
      assert.deepEqual(keys, [...keys].sort(), `${name}/${tag}.json is not sorted by key`);
    }
  }
});

for (const tag of others) {
  test(`${LANGUAGES[tag]} has every text, with the same places and tags in it`, () => {
    const needed = new Intl.PluralRules(tag).resolvedOptions().pluralCategories;
    for (const [name, texts] of Object.entries(english)) {
      const own = textsOf(name, tag);
      assert.deepEqual(Object.keys(texts).filter((key) => !own[key]), [], `${name}/${tag}.json lacks texts`);
      assert.deepEqual(Object.keys(own).filter((key) => !Object.hasOwn(texts, key)), [], `${name}/${tag}.json has texts that English has not`);
      for (const [key, text] of Object.entries(texts)) {
        const [from, to] = [shapeOf(text), shapeOf(own[key])];
        assert.deepEqual(Object.keys(to.asks).sort(), Object.keys(from.asks).sort(), `${key} has other places in ${tag}: ${own[key]}`);
        assert.deepEqual(to.tags, from.tags, `${key} has other tags in ${tag}: ${own[key]}`);
        for (const cases of pluralsOf(own[key])) assert.deepEqual(needed.filter((c) => !cases.includes(c)), [], `${key} lacks a plural form in ${tag}`);
      }
    }
  });
}

test("nothing uses a dash that reads as written by a machine", () => {
  for (const name of NAMESPACES) for (const tag of Object.keys(LANGUAGES)) for (const [key, text] of Object.entries(textsOf(name, tag))) assert.doesNotMatch(text, /[—–]/, `${key} in ${tag}`);
});

test("the code asks for texts that are there, and gives them what they need", () => {
  const all = Object.assign({}, ...Object.values(english));
  const wrong = [];
  for (const file of dashboard) {
    for (const { line, key, values, rich: draws } of readCode(read(file)).asked) {
      const at = `${file}:${line}`;
      if (!Object.hasOwn(all, key)) {
        wrong.push(`${at}: no text ${key}`);
        continue;
      }
      const { asks, tags } = shapeOf(all[key]);
      if (tags.length && !draws) wrong.push(`${at}: ${key} has tags, so it takes rich()`);
      if (!values) continue;
      const needs = [...Object.keys(asks), ...new Set(tags.map((tag) => tag.replace(/[<>/]/g, "")))];
      for (const name of needs) if (!values.includes(name)) wrong.push(`${at}: ${key} needs ${name}`);
      for (const name of values) if (!needs.includes(name)) wrong.push(`${at}: ${key} has no place for ${name}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("every text is used", () => {
  const code = [...dashboard, ...files("worker/", /\.ts$/)].map(read).join("\n");
  const named = new Set(code.match(/(?<=["'`])[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)+(?=["'`])/g));
  // `plan.per.${interval}` stands for all that begin so
  const begun = [...new Set(code.match(/(?<=`)[a-z][A-Za-z0-9]*\.(?:[A-Za-z0-9_-]+\.)*(?:[A-Za-z0-9_-]+)?(?=\$\{)/g))];
  const unused = Object.entries(english)
    .filter(([name]) => name !== "errors")
    .flatMap(([, texts]) => Object.keys(texts))
    .filter((key) => !named.has(key) && !begun.some((start) => key.startsWith(start)));
  assert.deepEqual(unused, []);
});

test("no text of the dashboard stands in its code", () => {
  const left = dashboard
    .filter((file) => !ENGLISH_ONLY.has(file) && !NOT_YET.has(file))
    .flatMap((file) => readCode(read(file)).found.filter(({ text }) => !FINE[file.slice("public/js/".length)]?.includes(text.trim())).map(({ line, text }) => `${file}:${line}: ${text}`));
  assert.deepEqual(left, []);
});

test("t() and rich() fill a text in", () => {
  const texts = {
    "x.hi": "Hi {name}",
    "x.n": "{n, plural, =0 {none} one {# string} other {# strings}} of {all}",
    "x.kind": "{kind, select, key {the key} other {something}}",
    "x.link": "Read <a>the <b>docs</b></a> of {app}",
    "x.brace": "Write '{name}' and it''s done",
  };
  speak("en", texts, () => {
    assert.equal(t("x.hi", { name: "<b>" }), "Hi <b>");
    assert.equal(t("x.n", { n: 1, all: 1234 }), "1 string of 1,234");
    assert.equal(t("x.n", { n: 1200, all: "2" }), "1,200 strings of 2");
    assert.equal(t("x.n", { n: 0, all: 0 }), "none of 0");
    assert.equal(t("x.kind", { kind: "key" }), "the key");
    assert.equal(t("x.kind", { kind: "toString" }), "something");
    assert.equal(t("x.brace"), "Write {name} and it's done");
    assert.equal(String(rich("x.link", { app: "<i>", a: (s) => html`<a href="/">${s}</a>`, b: (s) => html`<b>${s}</b>` })), 'Read <a href="/">the <b>docs</b></a> of &lt;i&gt;');
    // what somebody typed never counts as a tag of the text
    assert.equal(String(rich("x.hi", { name: "<a>x</a>" })), "Hi &lt;a&gt;x&lt;/a&gt;");
    assert.equal(String(rich("x.hi", { name: html`<b>x</b>` })), "Hi <b>x</b>");
    assert.equal(listOf(["a", "b", "c"]), "a, b, and c");
  });
  speak("vi", { ...texts, "x.n": "{n, plural, other {# chuỗi}} / {all}" }, () => {
    assert.equal(t("x.n", { n: 1200, all: 3400 }), "1.200 chuỗi / 3.400");
    assert.equal(listOf(["a", "b"], "disjunction"), "a hoặc b");
  });
  assert.equal(language(), "en", "the language before is back");
});

test("a text that is wrong shows as well as it can, and says so in the console", (it) => {
  const said = it.mock.method(console, "error", () => {});
  speak("en", { "x.hi": "Hi {name}", "x.broken": "Hi {name", "x.tag": "<a>x</a>" }, () => {
    assert.equal(t("x.none"), "x.none");
    assert.equal(t("x.hi"), "Hi ");
    assert.equal(t("x.broken"), "Hi {name");
    assert.equal(String(rich("x.tag")), "x");
    assert.equal(hasText("x.none"), false);
  });
  assert.ok(said.mock.callCount() >= 4);
});

test("the first language somebody asks for that locodeck speaks", () => {
  assert.equal(pickLanguage(["fr", "vi-VN", "en"]), "vi");
  assert.equal(pickLanguage(["EN-gb"]), "en");
  assert.equal(pickLanguage(["fr", "", undefined]), null);
  assert.equal(pickFromHeader("fr, en;q=0.5, vi;q=0.8"), "vi");
  assert.equal(pickFromHeader("vi;q=0, *"), null);
  assert.equal(pickFromHeader(undefined), null);
});
