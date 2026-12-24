// How messages are read: which ones are refused, their placeholders, what is formatted from them in
// the Worker (worker/icu.ts) and in the browser (public/sdk/locodeck.js), and what the checks say
// about them (worker/qa.ts). Runs without a server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { extractPluralBlocks, extractVars, formatIcu, otherCases, usableAnswer, validateIcu } from "../worker/icu.ts";
import { qaPair } from "../worker/qa.ts";

// Locodeck.t of the SDK, for a text and its values in a language. The page it runs in is empty.
const page = { window: {}, document: { getElementById: () => ({}) }, Intl };
vm.runInNewContext(readFileSync(new URL("../public/sdk/locodeck.js", import.meta.url), "utf8"), page);
function inBrowser(text, vars, language) {
  page.window.Locodeck.init({ baseUrl: "https://locodeck.test", project: "p", apiKey: "k", language, edit: false });
  return page.window.Locodeck.t("key", text, vars);
}

// The text with its values, the same from both.
function format(text, vars, language = "en") {
  const out = formatIcu(text, vars, language);
  assert.equal(inBrowser(text, vars, language), out, `the SDK formats ${text} like the Worker`);
  return out;
}

const refused = (text, message) => assert.throws(() => validateIcu(text), { status: 400, code: "validation", message }, text);

// Texts of apps that quote nothing and of apps that do, with the placeholders they have and what they
// print. Whoever has them in a project counts on that, so none of it may change.
const VALUES = { name: "Ana", count: 2, n: 1, min: 5, file: "x.txt" };
const LONG_STANDING = [
  ["", [], ""],
  ["Hello {name}", ["name"], "Hello Ana"],
  ["l'{name}", ["name"], "l'Ana"],
  ["L'{ name } est là, l'ami", ["name"], "L'Ana est là, l'ami"],
  ["File '{name}' not found", ["name"], "File 'Ana' not found"],
  ["'{name}' and '{file}'", ["file", "name"], "'Ana' and 'x.txt'"],
  ["Don't open '{file}', {name}", ["file", "name"], "Don't open 'x.txt', Ana"],
  ["dell'{name} e l'{file}", ["file", "name"], "dell'Ana e l'x.txt"],
  ["It''s {name}'s", ["name"], "It''s Ana's"],
  ["''{name}''", ["name"], "''Ana''"],
  ["'{'{name}'}'", ["name"], "'{'Ana'}'"],
  ["Use '{' and '}' around {name}", ["name"], "Use '{' and '}' around Ana"],
  ["Write '{name}' or '{}'", ["name"], "Write 'Ana' or '{}'"],
  ["{{name}} %{name} ${name}", ["name"], "{Ana} %Ana $Ana"],
  ["{0} of {1}", [], "{0} of {1}"],
  ["{ }", [], "{ }"],
  ["{'name'}", [], "{'name'}"],
  ["{user.name} {name}", ["name"], "{user.name} Ana"],
  ["{name, number} {when, date, short}", [], "{name, number} {when, date, short}"],
  ["{ {name} }", ["name"], "{ Ana }"],
  ["' { ' {name} } '", ["name"], "' { ' Ana } '"],
  ["100% '#' # {name}", ["name"], "100% '#' # Ana"],
  ["{count, plural, one {# file} other {# files}}", ["count"], "2 files"],
  ["{count,plural,one{# file}other{# files}}", ["count"], "2 files"],
  ["{ count , plural , =2 {both} other {#} } of {name}", ["count", "name"], "both of Ana"],
  ["{count, plural, =2 {l'{name}} other {l'ami}}", ["count", "name"], "l'Ana"],
  ["{count, plural, one {'{name}' has # file} other {'{name}' has # files}}", ["count", "name"], "'Ana' has 2 files"],
  ["{n, plural, one {'#'# of l'{name}} other {#}}", ["n", "name"], "#1 of l'Ana"],
  ["{n, plural, one {{name}: '{' '}'} other {{file}}}", ["file", "n", "name"], "Ana: '{' '}'"],
  ["{n, plural, one {a} few {b} many {c} two {d} zero {e} other {f}}", ["n"], "a"],
  ["{n, plural, ein {x} other {y}}", ["n"], "y"],
  ["{gone, plural, one {# x} other {# y}} {name}", ["gone", "name"], "{gone, plural, one {# x} other {# y}} Ana"],
  ["{n, plural}", [], "{n, plural}"],
  ["{n, plural, other {'{'} few {'}'} one {x}}", ["n"], "x"],
  ["{who, select, he {He} other {They}} {name}", ["name", "who"], "{who, select, he {He} other {They}} Ana"],
  ["{who,select,he{He likes {name}}other{They like '{name}'}}", ["name", "who"], "{who,select,he{He likes Ana}other{They like 'Ana'}}"],
  ["{who, select, a_1 {x}, other {y}} l'{name}", ["name", "who"], "{who, select, a_1 {x}, other {y}} l'Ana"],
  ["{who, select, il {l'{name}} other {{count, plural, other {# x}}}}", ["count", "name", "who"], "{who, select, il {l'Ana} other {2 x}}"],
  ["{g, select}", [], "{g, select}"],
  ["{gone, selectordinal, один {#-й} other {#-й}} l'{name}", ["gone", "name"], "{gone, selectordinal, один {#-й} other {#-й}} l'Ana"],
];

test("a text that was fine stays fine, with its placeholders and what it prints", () => {
  for (const [text, vars, printed] of LONG_STANDING) {
    assert.doesNotThrow(() => validateIcu(text), text);
    assert.deepEqual(extractVars(text), vars, text);
    assert.equal(format(text, VALUES), printed, text);
  }
});

test("a text with braces or plurals that do not work out is refused", () => {
  for (const text of ["{name", "name}", "}{", "l'{name", "File '{name' not found", "L'{name est l'ami de {name}", "Use '{"]) {
    refused(text, "Unbalanced braces in translation text");
  }
  refused("{n, plural, one {x}}", "Plural block for 'n' must include an 'other' case");
  for (const text of ["{n, plural, один {x} other {y}}", "{n, plural, one {x}, other {y}}", "{n, plural, one other {y}}", "{n, plural, offset:x other {y}}", "{n, plural, other {y} z}"]) {
    refused(text, "Malformed plural block for 'n'");
  }
});

test("a select and an ordinal need an other case, like a plural", () => {
  refused("{g, select, male {he} female {she}}", "Select block for 'g' must include an 'other' case");
  refused("{n, selectordinal, one {#st}}", "Selectordinal block for 'n' must include an 'other' case");
  // also inside another one
  refused("{n, plural, other {{g, select, male {his} female {her}}}}", /^Select block for 'g'/);
  validateIcu("{g, select, male {{n, plural, one {his file} other {his files}}} other {{n, plural, other {their files}}}}");
});

test("a plural with an offset: # and the form are about what is left, an exact case is about the number", () => {
  const text = "{n, plural, offset:1 =0 {no one} one {you} other {you and # more}}";
  validateIcu(text);
  assert.deepEqual(extractVars(text), ["n"]);
  assert.deepEqual([0, 1, 2, 3].map((n) => format(text, { n })), ["no one", "you and 0 more", "you", "you and 2 more"]);
  const polish = "{n, plural, offset: 2 =2 {Ty i Ala} one {# osoba} few {# osoby} many {# osób} other {# osoby}}";
  assert.deepEqual([2, 3, 4, 7].map((n) => format(polish, { n }, "pl")), ["Ty i Ala", "1 osoba", "2 osoby", "5 osób"]);
  assert.equal(extractPluralBlocks(text)[0].offset, 1);
});

test("a quoted brace is a brace where the braces do not work out otherwise", () => {
  for (const [text, vars, printed] of [
    ["Use '{' to start", [], "Use { to start"],
    ["Press '}' to close {name}", ["name"], "Press } to close Ana"],
    ["It''s '{{' for l'{name}", ["name"], "It's {{ for l'Ana"],
    ["'{''{' for {name}", ["name"], "{'{ for Ana"],
    ["{n, plural, one {'{' # '#'} other {'}'}}", ["n"], "{ 1 #"],
    ["{n, plural, offset:1 one {'{#' #} other {# '{' '#' {name}}}", ["n", "name"], "0 { # Ana"],
  ]) {
    validateIcu(text);
    assert.deepEqual(extractVars(text), vars, text);
    assert.equal(format(text, VALUES), printed, text);
  }
  // the parts of a message are those of the text itself, with its quotes
  const text = "'{' {n, plural, one {'{'} other {'}' #}}";
  const [block] = extractPluralBlocks(text);
  assert.deepEqual(block.cases, { one: "'{'", other: "'}' #" });
  assert.equal(text.slice(block.start, block.end), "{n, plural, one {'{'} other {'}' #}}");
  assert.deepEqual(block.bodies.map((body) => text.slice(body.start, body.end)), ["'{'", "'}' #"]);
  assert.equal(otherCases(text), "'{' '}' %d");
});

test("every plural of a text is filled in", () => {
  const text = "{a, plural, one {# cat} other {# cats}} and {b, plural, one {# dog} other {# dogs}}";
  assert.equal(format(text, { a: 2, b: 1 }), "2 cats and 1 dog");
  assert.equal(format(text, { a: 1 }), "1 cat and {b, plural, one {# dog} other {# dogs}}");
  assert.equal(format("{g, select, a {{n, plural, one {# x} other {# xs}}} other {{n, plural, one {# y} other {# ys}}}}", { n: 2 }), "{g, select, a {2 xs} other {2 ys}}");
});

test("an ordinal is filled in by the forms that count places", () => {
  const text = "{n, selectordinal, =4 {Last} one {#st} two {#nd} few {#rd} other {#th}} stop";
  assert.deepEqual([1, 2, 3, 4, 11, 22].map((n) => format(text, { n })), ["1st stop", "2nd stop", "3rd stop", "Last stop", "11th stop", "22nd stop"]);
  assert.equal(format("{n, selectordinal, offset:1 one {#st} other {#th}}", { n: 2 }), "1st");
});

test("an empty case prints nothing", () => {
  assert.equal(format("{n, plural, =0 {} other {# new}}", { n: 0 }), "");
  assert.equal(format("Bus{n, plural, one {} other {es}}", { n: 1 }), "Bus");
});

test("reading a long hostile text takes no time", () => {
  for (const text of ["{a,select,b{".repeat(8000) + "}}".repeat(8000), "{a,plural,other{".repeat(6000) + "}}".repeat(6000), "'{".repeat(50_000), "''{".repeat(30_000), `{a,select,${"b ".repeat(50_000)}{x}}`, "<x ".repeat(30_000), `<x${' a="{"'.repeat(15_000)}`, '<g id="1">'.repeat(10_000), "</g>".repeat(25_000)]) {
    const start = performance.now();
    qaPair(text, text, "ar");
    usableAnswer(text, text);
    assert.ok(performance.now() - start < 2000, `${text.slice(0, 20)} took ${Math.round(performance.now() - start)} ms`);
  }
});

// ---------- machine translation ----------

test("an answer of the model that no app could show counts as none", () => {
  for (const text of ["Xin chào {name}", "{n, plural, =0 {không} one {một} other {# xe}}", "l'{name}"]) assert.equal(usableAnswer(text, text), text);
  for (const text of [undefined, "", "{name", "{count, plural, one {%d x} other}", "{n, plural, eins {x} other {y}}", "{n, plural, one {x} andere {y}}", "{n, selectordinal, erste {x} other {y}}", "{g, select, er {x} sie {y}}"]) {
    assert.equal(usableAnswer(text, "Hello"), "", String(text));
  }
  // the tags have to be those of the source, in any order
  const source = 'Hi <g id="1">you</g> <x id="2"/>';
  assert.equal(usableAnswer('<x id="2"/> <g id="1">bạn</g> ơi', source), '<x id="2"/> <g id="1">bạn</g> ơi');
  for (const text of ["Chào bạn", 'Chào <g id="1">bạn</g> <x id="2"/ >', 'Chào <g id="1">bạn <x id="2"/>', 'Chào <g id="1">bạn</g> <x id="3"/>']) {
    assert.equal(usableAnswer(text, source), "", text);
  }
  assert.equal(usableAnswer('Chào <x id="1"/>', "Hi"), "");
});

// ---------- checks ----------

const found = (source, target, language) => qaPair(source, target, language).map((issue) => `${issue.code} ${issue.detail}`);

test("a check of a text that cannot be read says so, whichever side it is on", () => {
  const stops = "{count, plural, one {%d stop} other {%d stops}}";
  assert.deepEqual(found(stops, "{count, plural, one {%d x} other}", "vi"), ["malformed_text Malformed plural block for 'count'"]);
  assert.deepEqual(found("{count, plural, one {%d x} other}", stops, "en"), []);
  // the other checks go on
  assert.deepEqual(found("{name} has %d", "{name có", "vi"), [
    "malformed_text Unbalanced braces in translation text",
    "missing_placeholder {name}",
    "missing_placeholder %d",
    "brace_mismatch Brace structure differs from source",
  ]);
  assert.deepEqual(found(stops, "{count, plural, one {%d x}}", "vi"), ["malformed_text Plural block for 'count' must include an 'other' case", "missing_placeholder %d"]);
  assert.deepEqual(found("{g, select, a {x} other {y}}", "{g, select, a {x}}", "vi"), ["malformed_text Select block for 'g' must include an 'other' case"]);
});

test("a check names the plural forms that a language needs and a translation lacks", () => {
  const source = "{n, plural, one {# file} other {# files}}";
  const forms = (target, language, from = source) => found(from, target, language);
  const two = "{n, plural, one {# a} other {# b}}";
  assert.deepEqual(forms(two, "pl"), ["missing_plural_form few", "missing_plural_form many"]);
  assert.deepEqual(forms(two, "ru-RU"), ["missing_plural_form few", "missing_plural_form many"]);
  assert.deepEqual(forms(two, "ar"), ["zero", "two", "few", "many"].map((form) => `missing_plural_form ${form}`));
  assert.deepEqual(forms(two, "cy"), ["zero", "two", "few", "many"].map((form) => `missing_plural_form ${form}`));
  // Czech has many for decimals and French, Spanish, Italian and Portuguese for millions only
  assert.deepEqual(forms(two, "cs"), ["missing_plural_form few"]);
  for (const language of ["en", "de", "fr", "es", "it", "pt", "pt-BR"]) assert.deepEqual(forms(two, language), [], language);
  assert.deepEqual(forms("{n, plural, other {# b}}", "ja"), []);
  assert.deepEqual(forms("{n, plural, other {# b}}", "en"), ["missing_plural_form one"]);
  // a language that no one has rules for
  assert.deepEqual(forms("{n, plural, other {# b}}", "xx"), []);
  assert.deepEqual(forms("{n, plural, other {# b}}", "de-1996-1996"), []);

  // a form whose every number has a case of its own is not missing
  assert.deepEqual(forms("{n, plural, =1 {one} other {# b}}", "en"), []);
  assert.deepEqual(forms("{n, plural, =1 {one} other {# b}}", "fr"), ["missing_plural_form one"]);
  assert.deepEqual(forms("{n, plural, =0 {none} =1 {one} other {# b}}", "fr"), []);
  assert.deepEqual(forms("{n, plural, =1 {one} few {# b} many {# c} other {# d}}", "ru"), ["missing_plural_form one"]);
  // with an offset, the number of the case is that much higher
  assert.deepEqual(forms("{n, plural, offset:1 =1 {you} other {# b}}", "en"), ["missing_plural_form one"]);
  assert.deepEqual(forms("{n, plural, offset:1 =2 {you and one} other {# b}}", "en"), []);

  // ordinals have forms of their own, and a plural counts also where the source has none
  assert.deepEqual(forms("{n, selectordinal, one {#st} other {#th}}", "en", "{n}"), ["missing_plural_form two", "missing_plural_form few"]);
  assert.deepEqual(forms("{n, selectordinal, other {#.}}", "de", "{n}"), []);
  assert.deepEqual(forms("{n, plural, other {# b}} {m, plural, other {# c}}", "en", "{n} {m}"), ["missing_plural_form one"]);
});

test("what stands in a tag of XLIFF is no part of the message", () => {
  const icu = (end) => `Updated <x id="ICU" equiv-text="{minutes, plural, =0 {just now} other {{{minutes}} minutes ago}}"/>${end}`;
  assert.deepEqual(found(icu(""), icu(""), "ru"), []);
  validateIcu('Hi <x id="INTERPOLATION" equiv-text="{{ &apos;}&apos; }}"/>');
  refused('Hi <x id="1" equiv-text="{"/> {', "Unbalanced braces in translation text");
  // a translation tool may shorten the tag, and move it to the end
  assert.deepEqual(found('Hi <x id="1" equiv-text="{{ name }}, %d"/> you', 'You, hi <x id="1"/>', "en"), []);
  // a plural beside a tag is still looked at
  const stops = "{n, plural, one {# stop} other {# stops}}";
  assert.deepEqual(found(`<x id="1"/>${stops}`, `<x id="1"/>${stops}`, "pl"), ["missing_plural_form few", "missing_plural_form many"]);
});

test("a check names a plural form that no language has", () => {
  assert.deepEqual(found("{n, plural, one {# file} other {# files}}", "{n, plural, eins {# Datei} other {# Dateien}}", "de"), ["unknown_plural_form eins", "missing_plural_form one"]);
  assert.deepEqual(found("{n, plural, =0 {no} one {# file} other {# files}}", "{n, plural, =0 {no} other {# files}}", "vi"), []);
  assert.deepEqual(found("{n}", "{n, selectordinal, один {#-й} other {#-й}}", "ru"), ["unknown_plural_form один"]);
});

test("placeholders count wherever they stand: in the cases of a plural or outside of it", () => {
  const source = "{who} sent you {n, plural, one {a ticket} other {# tickets}}";
  assert.deepEqual(found(source, "{n, plural, other {{who} gửi bạn # vé}}", "vi"), []);
  assert.deepEqual(found(source, "{n, plural, other {Bạn có # vé}}", "vi"), ["missing_placeholder {who}"]);
  assert.deepEqual(found("{n, plural, one {{who} left} other {# left}}", "{n, plural, other {# đã đi}}", "vi"), ["missing_placeholder {who}"]);
  // {He} is a text and no placeholder
  assert.deepEqual(found("{who, select, he {He} other {They}} left", "{who, select, he {Anh} other {Họ}} đã đi", "vi"), []);
});
