// Every file format of the list in worker/formats/index.ts: what is read from a file as its own tools write
// it (test/samples), what a new file looks like to the reader again, and that writing the project's texts
// back changes nothing else. Runs without a server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { FILE_FORMATS, FORMAT_IDS, fileFormat, fromBase64, toBase64 } from "../worker/formats/index.ts";
import { headerOf, ruleOf } from "../worker/formats/plural-forms.ts";
import { openZip, writeZip } from "../worker/formats/zip.ts";
import { formsOf } from "../worker/qa.ts";
import { SAMPLES, sample } from "./file-samples.mjs";

const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);
const byKey = (entries, what) => Object.fromEntries(entries.filter((e) => e[what] !== undefined).map((e) => [e.key, e[what]]));
const reasonsOf = (list) => Object.fromEntries(list.map(({ key, reason }) => [key, reason]));

async function read(id, data, language = "en", base = "en") {
  const file = await fileFormat(id).read(data, language, base);
  return { ...file, texts: byKey(file.entries, "text"), notes: byKey(file.entries, "description"), spaces: byKey(file.entries, "namespace"), reasons: reasonsOf(file.unread) };
}

// Writes a project given as { language: { key: text } } into a file, with notes, namespaces and limits by
// key, and with the file of the base language as `source`.
async function write(id, data, project, languages = ["en"], { base = "en", notes = {}, spaces = {}, limits = {}, source = null, namespace, deleted } = {}) {
  const strings = new Map();
  for (const [language, texts] of Object.entries(project)) {
    for (const [key, text] of Object.entries(texts)) {
      if (!strings.has(key)) strings.set(key, { key, namespace: own(spaces, key), description: own(notes, key), maxLength: own(limits, key), texts: Object.create(null) });
      if (text) strings.get(key).texts[language] = text;
    }
  }
  const file = await fileFormat(id).write(data, [...strings.values()], languages, base, { source, namespace, deleted });
  return { ...file, reasons: reasonsOf(file.leftOut) };
}

const once = (text, part) => assert.equal(text.split(part).length, 2, `${part} is once in the file`);
function replaced(text, from, to) {
  once(text, from);
  return text.replace(from, () => to);
}

// ---------- a sample of every format ----------

// The formats that were here before the others take no notes from a file, or write none into a new one.
const NO_NOTES = ["android-xml", "ios-strings", "xcstrings"];

test("the list of formats is complete, and each says what its files are", () => {
  assert.deepEqual([...FILE_FORMATS.keys()], [...FORMAT_IDS]);
  assert.deepEqual(Object.keys(SAMPLES).sort(), [...FORMAT_IDS].sort());
  for (const [id, format] of FILE_FORMATS) {
    assert.equal(format.id, id);
    assert.match(format.extension, /^[a-z]+$/);
    assert.match(format.contentType, /^(?:text|application)\/[\w.+-]+(?:; charset=utf-8)?$/);
    assert.equal(format.binary, id === "xlsx");
    assert.equal(format.holds, ["csv", "xlsx", "xcstrings"].includes(id) ? "all" : "one");
    assert.equal(typeof format.contents === "function", format.holds === "all");
  }
  assert.throws(() => fileFormat("doc"), /format must be one of: json, flat-json, i18next/);
  assert.throws(() => fileFormat("__proto__"), { status: 400, details: { field: "format" } });
});

for (const [id, { file, language = "en", texts, notes = {}, reasons = {}, change }] of Object.entries(SAMPLES)) {
  test(`${id}: a file of its own tool is read, written anew and changed in place`, async () => {
    const data = sample(file);
    const found = await read(id, data, language);
    assert.deepEqual(found.texts, texts);
    assert.deepEqual(found.notes, notes);
    assert.deepEqual(Object.keys(found.reasons).sort(), Object.keys(reasons).sort());
    for (const [key, reason] of Object.entries(reasons)) assert.match(found.reasons[key], reason, key);
    for (const key of [...Object.keys(texts), ...Object.keys(reasons)]) assert.ok(found.has(key), key);
    assert.ok(!found.has("nothing of the kind"));

    // into a file that is not there yet, which has only the strings with a text
    const filled = Object.fromEntries(Object.entries(texts).filter(([, text]) => text));
    const project = { en: texts, [language]: texts };
    const more = { notes, spaces: found.spaces };
    const fresh = await write(id, null, project, [language], more);
    assert.deepEqual(fresh.reasons, {});
    assert.equal(fresh.total, Object.keys(filled).length);
    const again = await read(id, fresh.data, language);
    assert.deepEqual(again.texts, filled);
    assert.deepEqual(again.reasons, {});
    assert.deepEqual(again.spaces, found.spaces);
    if (!NO_NOTES.includes(id)) assert.deepEqual(again.notes, id === "arb" ? {} : notes);

    // into the file it came from, which has nothing to change
    const same = await write(id, data, project, [language], more);
    assert.deepEqual(same.data, data);
    assert.equal(same.total, Object.keys(filled).length);
    if (!change) return;

    const [key, to, was, now] = change;
    const changed = await write(id, data, { en: { ...texts, [key]: to }, [language]: { ...texts, [key]: to } }, [language], more);
    assert.equal(changed.data, replaced(data, was, now));
    assert.deepEqual(changed.reasons, {});
    assert.equal((await read(id, changed.data, language)).texts[key], to);
  });
}

// ---------- i18next ----------

test("i18next: placeholders are those of ICU, and what ICU cannot say stays as it is or is named", async () => {
  const pairs = {
    "{{name}} and {{name}}": "{name} and {name}",
    "{{ name }}": "{name}",
    "It's {{name}}'s": "It's {name}'s",
    "100% of {{n, number}}": "100% of {n, number}",
    "{{user.name}}": "{user.name}",
    "{{when, datetime}}": "{when, datetime}",
    "مرحبا {{name}} 👩‍🌾": "مرحبا {name} 👩‍🌾",
  };
  for (const [text, icu] of Object.entries(pairs)) {
    const file = await read("i18next", JSON.stringify({ a: text }));
    assert.equal(file.texts.a, icu);
    assert.equal(JSON.parse((await write("i18next", null, { en: { a: file.texts.a } })).data).a, text.replace("{{ name }}", "{{name}}"));
  }
  assert.match((await read("i18next", '{"a":"a {b} c"}')).reasons.a, /single braces/);
  assert.match((await write("i18next", null, { en: { a: "{who, select, he {He} other {They}}" } })).reasons.a, /select/);
  assert.match((await write("i18next", null, { en: { a: "{n, plural, one {{m, plural, one {x} other {y}}} other {z}}" } })).reasons.a, /plural/);
});

test("i18next: a plural is a string of its own, and a name that only looks like one is not", async () => {
  const data = `{
  "reason_spam": "Spam",
  "reason_other": "Something else",
  "file_one": "{{count}} file",
  "file_other": "{{count}} files",
  "file_zero": "No files",
  "day_ordinal_one": "{{count}}st",
  "day_ordinal_other": "{{count}}th",
  "item_other": "{{count}} items"
}
`;
  const file = await read("i18next", data);
  assert.deepEqual(file.texts, {
    reason_spam: "Spam",
    reason_other: "Something else",
    file: "{count, plural, =0 {No files} one {{count} file} other {{count} files}}",
    day: "{count, selectordinal, one {{count}st} other {{count}th}}",
    item: "{count, plural, other {{count} items}}",
  });
  // Russian has forms that English has not, and # is another way to write the number
  const texts = { ...file.texts, file: "{count, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}" };
  const ru = await write("i18next", data, { en: file.texts, ru: texts }, ["ru"]);
  assert.equal(
    ru.data,
    replaced(
      replaced(replaced(data, '"{{count}} file"', '"{{count}} файл"'), '"{{count}} files"', '"{{count}} файла"'),
      '  "file_zero": "No files",\n',
      "",
    ).replace('"{{count}} файл",\n', '"{{count}} файл",\n  "file_few": "{{count}} файла",\n  "file_many": "{{count}} файлов",\n'),
  );
  // a plural that is gone from the project goes with all of its forms
  const less = await write("i18next", data, { en: file.texts, vi: { ...file.texts, day: "" } }, ["vi"]);
  assert.equal(less.data, replaced(data, '  "day_ordinal_one": "{{count}}st",\n  "day_ordinal_other": "{{count}}th",\n', ""));
});

test("i18next and rails-yaml: a translation has every form of its language, also when it is one text", async () => {
  const en = { files: "{count, plural, one {A file} other {Files}}", nth: "{count, selectordinal, one {#st} other {#th}}" };
  const names = { de: ["one", "other"], pl: ["one", "few", "many", "other"], vi: ["other"] };
  for (const [language, forms] of Object.entries(names)) {
    for (const text of ["Dateien", "{count, plural, other {Dateien}}"]) {
      const { data, reasons } = await write("i18next", null, { en, [language]: { files: text } }, [language]);
      assert.deepEqual([JSON.parse(data), reasons], [Object.fromEntries(forms.map((form) => [`files_${form}`, "Dateien"])), {}], language);
      assert.deepEqual(Object.keys((await read("i18next", data, language)).texts), ["files"], language);
      const rails = await write("rails-yaml", null, { en: { files: en.files }, [language]: { files: text } }, [language]);
      assert.equal(rails.data, `${language}:\n  files:\n${forms.map((form) => `    ${form}: "Dateien"\n`).join("")}`);
    }
  }
  // one that is there already gets only what it lacks
  const old = '{\n  "files_one": "Datei",\n  "files_other": "Alt"\n}\n';
  assert.equal((await write("i18next", old, { en, de: { files: "Dateien" } }, ["de"])).data, old.replace("Datei", "Dateien").replace("Alt", "Dateien"));
  assert.deepEqual(JSON.parse((await write("i18next", null, { en, sv: { nth: "{count, selectordinal, other {#.}}" } }, ["sv"])).data), { nth_ordinal_one: "{{count}}.", nth_ordinal_other: "{{count}}." });
});

test("i18next: a plural and strings with the names of its forms do not get in each other's way", async () => {
  // as after a push of the file as JSON, and one more as i18next
  const data = '{\n  "files_one": "{{count}} file",\n  "files_other": "{{count}} files",\n  "hi": "Hi"\n}\n';
  const en = { files_one: "{{count}} file", files_other: "{{count}} files", hi: "Hi", files: "{count, plural, one {{count} file} other {{count} files}}" };
  const same = await write("i18next", data, { en });
  assert.equal(same.data, data);
  assert.deepEqual(Object.keys(same.reasons), ["files_one", "files_other"]);
  assert.match(same.reasons.files_one, /^is a string of its own here and has the name of a form of the plural files\. Delete one of the two$/);
  const edited = await write("i18next", data, { en: { ...en, files: en.files.replace("files}", "documents}") } });
  assert.equal(edited.data, replaced(data, "{{count}} files", "{{count}} documents"));
  assert.deepEqual(JSON.parse((await write("i18next", null, { en })).data), { hi: "Hi", files_one: "{{count}} file", files_other: "{{count}} files" });
  // without the plural they are strings like any other
  const { files, ...others } = en;
  assert.deepEqual(await write("i18next", data, { en: others }), { data, leftOut: [], total: 3, reasons: {} });
  // and a text is no plural, whatever its name
  const plain = await write("i18next", data, { en: { ...others, files: "Files" } });
  assert.deepEqual([JSON.parse(plain.data), plain.reasons], [{ ...others, files: "Files" }, {}]);
  // a form that stands alone in the file is there once
  const alone = await write("i18next", '{"files_one":"mine"}', { en: { files } });
  assert.deepEqual([alone.data, Object.keys(alone.reasons)], ['{"files_one":"mine"}', ["files"]]);
});

test("i18next and Rails: a plural without a text in a language leaves the strings with the names of its forms", async () => {
  const files = "{count, plural, one {{count} file} other {{count} files}}";
  const de = '{\n  "files_one": "{{count}} Datei",\n  "files_other": "{{count}} Dateien",\n  "hi": "Hallo"\n}\n';
  const texts = { en: { files, files_one: "{{count}} file", files_other: "{{count}} files", hi: "Hi" }, de: { files_one: "{{count}} Datei", files_other: "{{count}} Dateien", hi: "Hallo" } };
  assert.deepEqual(await write("i18next", de, texts, ["de"]), { data: de, leftOut: [], total: 3, reasons: {} });
  assert.deepEqual(JSON.parse((await write("i18next", null, texts, ["de"])).data), texts.de);
  const one = '{\n  "item_other": "Mục",\n  "item_title": "Tiêu đề"\n}\n';
  assert.equal((await write("i18next", one, { en: { item: "{count, plural, one {An item} other {Items}}", item_other: "Items", item_title: "Title" }, vi: { item_other: "Mục", item_title: "Tiêu đề" } }, ["vi"])).data, one);
  const rails = 'de:\n  files:\n    one: "Datei"\n    other: "Dateien"\n';
  assert.equal((await write("rails-yaml", rails, { en: { files, "files.one": "a file", "files.other": "files" }, de: { "files.one": "Datei", "files.other": "Dateien" } }, ["de"])).data, rails);
});

test("i18next and Rails: a plural that an export leaves out keeps its forms, also once strings with their names are deleted", async () => {
  const file = '{\n  "files_one": "{{count}} file",\n  "files_other": "{{count}} files",\n  "hi": "Hi"\n}\n';
  const old = gone("files_one", "files_other");
  assert.equal((await write("i18next", file, { en: { hi: "Hi" } }, ["en"], old)).data, file);
  assert.equal((await write("i18next", file, { en: { files: "", hi: "Hi" } }, ["en"], gone("files_other"))).data, file);
  const rails = 'en:\n  files:\n    one: "a file"\n    other: "files"\n  hi: "Hi"\n';
  assert.equal((await write("rails-yaml", rails, { en: { hi: "Hi" } }, ["en"], gone("files.one", "files.other"))).data, rails);
  // and it goes as a whole once it is deleted itself
  assert.deepEqual(JSON.parse((await write("i18next", file, { en: { hi: "Hi" } }, ["en"], gone("files", "files_other"))).data), { hi: "Hi" });
});

test("i18next: a file with many names that end in _other is read in a moment", async () => {
  const names = Array.from({ length: 20_000 }, (_, i) => [`k${i}_other`, "Text"]);
  const others = Array.from({ length: 20_000 }, (_, i) => [`k${i}${i % 2 ? "_title" : "0title"}`, "Text"]);
  const started = Date.now();
  const { texts } = await read("i18next", JSON.stringify(Object.fromEntries([...names, ...others])), "vi");
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  // k1_title stands beside k1_other, so that one is a string of its own
  assert.deepEqual([texts.k0, texts.k0_other, texts.k1, texts.k1_other], ["{count, plural, other {Text}}", undefined, undefined, "Text"]);
});

test("i18next: what the first file says stays in the second one", async () => {
  // i18next shows cart_zero for the number 0, and read again it would be a form of the plural
  const cart = { cart: "{count, plural, one {# item} other {# items}}", cart_zero: "Your cart is empty" };
  const empty = await write("i18next", '{"cart_zero":"Your cart is empty"}', { en: cart });
  assert.deepEqual([empty.data, empty.reasons], ['{"cart_zero":"Your cart is empty"}', { cart: "is a plural, and its form cart_zero is a string of its own in the file" }]);
  // the forms of a plural keep their names beside keys that begin with one
  const { data } = await write("i18next", null, { en: { files: "{count, plural, one {A file} other {Files}}", "files_one.title": "Title" } });
  assert.deepEqual(JSON.parse(data), { files_one: "A file", files_other: "Files", "files_one.title": "Title" });
  // a place in a list takes a text or a group
  const list = await write("i18next", '{"l": [null, "A"]}', { en: { "l[0]": "First", "l[0].f": "Below", "l[1]": "A" } });
  assert.deepEqual([JSON.parse(list.data), Object.keys(list.reasons)], [{ l: ["First", "A"] }, ["l[0].f"]]);
  // Latvian says "zero" for 10 as well
  const none = { en: { files: "{count, plural, =0 {None} one {# file} other {# files}}" }, lv: { files: "{count, plural, =0 {Nav} zero {# failu} one {# fails} other {# faili}}" }, ar: { files: "{count, plural, =0 {None} other {#}}" } };
  assert.match((await write("i18next", null, none, ["lv"])).reasons.files, /=0/);
  assert.equal(JSON.parse((await write("i18next", null, none, ["en"])).data).files_zero, "None");
  assert.equal(JSON.parse((await write("i18next", null, none, ["ar"])).data).files_zero, "None");
});

// ---------- YAML ----------

test("yaml: comments, order and quotes stay, and what is new or gone changes nothing else", async () => {
  const data = sample("nested.yaml");
  const { texts } = await read("yaml", data);
  const { "tips[0]": _, ...left } = texts;
  const changed = await write("yaml", data, { en: { ...left, "tips[0]": texts["tips[0]"], "nav.new": "No", "shed.door.lock": "a: b" } });
  assert.equal(changed.data, `${replaced(data, "'Beds & borders, it''s all here'\n", "'Beds & borders, it''s all here'\n    new: \"No\"\n")}shed:\n    door:\n        lock: "a: b"\n`);
  // a string without a text goes with the comment behind it, and what stands above others stays
  const gone = await write("yaml", data, { en: texts, vi: { ...texts, hello: "", title: "" } }, ["vi"]);
  assert.equal(gone.data, replaced(data, 'title: Garden diary\nhello: "Good morning, {name}!"   # shown before noon\n', ""));
  const first = await write("yaml", data, { en: texts, vi: { ...texts, "nav.home": "", "nav.beds": "" } }, ["vi"]);
  assert.equal(first.data, replaced(data, "nav:\n    # the first page\n    home: Home\n    beds: 'Beds & borders, it''s all here'\n", ""));
  const lines = await write("yaml", data, { en: { ...texts, help: "One\n\nTwo" } });
  assert.equal(lines.data, replaced(data, "help: |\n    Water early.\n\n    Don't water at noon: it burns.\n", "help: |-\n    One\n\n    Two\n"));
});

test("yaml: other ends of lines and a byte order mark stay, and words of YAML 1.1 are quoted", async () => {
  const data = '\uFEFFtitle: "One" # first\r\ngroup:\r\n  a: A\r\n';
  const { texts } = await read("yaml", data);
  assert.deepEqual(texts, { title: "One", "group.a": "A" });
  const changed = await write("yaml", data, { en: { ...texts, "group.b": "B", title: "Two" } });
  assert.equal(changed.data, '\uFEFFtitle: "Two" # first\r\ngroup:\r\n  a: A\r\n  b: "B"\r\n');
  for (const word of ["yes", "No", "on", "null", "~", "12", "1:30", "0x1f", "1e3", "2026-01-01", "", " a", "- a", "a: b", "a #b", "@a", "`a", "%a", "*a", "&a", "!a", "|", ">", "a\tb", "\u0085"]) {
    const file = await write("yaml", "a: plain\n", { en: { a: word || "x" } });
    assert.equal((await read("yaml", file.data)).texts.a, word || "x");
    if (word) assert.match(file.data, /^a: "/, word);
  }
});

test("yaml: an alias is read as the text it stands for, and gets its own when the project says something else", async () => {
  const data = `base: &base
  ok: OK
  no: "No way"
page:
  <<: *base
  title: Page
other: *base
word: &w Same
again: *w
`;
  const { texts } = await read("yaml", data);
  assert.deepEqual(texts, { "base.ok": "OK", "base.no": "No way", "page.title": "Page", "page.ok": "OK", "page.no": "No way", "other.ok": "OK", "other.no": "No way", word: "Same", again: "Same" });
  assert.equal((await write("yaml", data, { en: texts })).data, data);
  const own = await write("yaml", data, { en: { ...texts, "page.ok": "Fine", again: "Other", "other.ok": "Not here" } });
  assert.equal(own.data, replaced(replaced(data, "  title: Page\n", "  title: Page\n  ok: Fine\n"), "again: *w", "again: Other"));
  assert.match(own.reasons["other.ok"], /copy of &base/);
  // what others take over cannot go
  assert.match((await write("yaml", data, { en: texts, vi: { ...texts, word: "" } }, ["vi"])).reasons.word, /&w/);
});

test("yaml: a file that is none, or has more than one document, is refused with a reason", async () => {
  for (const [data, reason] of [
    ["a: 1\n---\nb: 2\n", /several YAML documents/],
    ["- a\n- b\n", /group of texts/],
    ["just a text", /group of texts/],
    ["a: [1, 2", /not valid YAML \(line \d+\)/],
    ["a: 'open", /not valid YAML/],
    ["a: b: c", /not valid YAML/],
  ]) {
    await assert.rejects(read("yaml", data), (e) => e.status === 400 && reason.test(e.message), data);
    await assert.rejects(write("yaml", data, { en: { a: "x" } }), { status: 400 });
  }
  assert.match((await read("yaml", "a: *nobody\nb: !ruby/object x\nc: &c {d: *c}\n")).reasons.a, /nobody/);
});

test("rails-yaml: the language is the root, placeholders and forms are those of Ruby", async () => {
  await assert.rejects(read("rails-yaml", "en:\n  a: A\n", "vi"), /no texts for vi.*this one has en/);
  assert.deepEqual((await read("rails-yaml", "pt-BR:\n  a: A\n", "pt_br")).texts, { a: "A" });
  const project = { en: { a: "{count, plural, one {# bed} other {# beds}}", b: "Hi {name}, {n, number}%" }, ru: { a: "{count, plural, one {# грядка} few {# грядки} many {# грядок} other {# грядки}}", b: "100% {name}" } };
  const added = await write("rails-yaml", "# all\nen:\n  a: A\n", project, ["ru"]);
  assert.equal(added.data, '# all\nen:\n  a: A\nru:\n  a:\n    one: "%{count} грядка"\n    few: "%{count} грядки"\n    many: "%{count} грядок"\n    other: "%{count} грядки"\n  b: "100% %{name}"\n');
  assert.deepEqual((await read("rails-yaml", added.data, "ru")).texts, { a: project.ru.a.replaceAll("#", "{count}"), b: project.ru.b });
  // a percent sign is one, except before a brace, where %% stands for it
  const signs = { en: { a: "Hi {name}, {n, number}%", b: "100% %{name}" } };
  const { data } = await write("rails-yaml", null, signs);
  assert.equal(data, 'en:\n  a: "Hi %{name}, %<n>d%"\n  b: "100% %%%{name}"\n');
  assert.deepEqual((await read("rails-yaml", data)).texts, signs.en);
  assert.match((await write("rails-yaml", null, { en: { a: "{who, select, he {He} other {They}}" } })).reasons.a, /select/);
});

test("a group that goes leaves its name to a text, and what cannot go is named", async () => {
  const project = { en: { nav: "Menu", "nav.home": "Home" }, vi: { nav: "Trình đơn" } };
  assert.equal((await write("json", '{\n  "nav": { "home": "Nhà" }\n}\n', project, ["vi"])).data, '{\n  "nav": "Trình đơn"\n}\n');
  assert.equal((await write("yaml", "nav:\n  home: Nhà\n", project, ["vi"])).data, 'nav: "Trình đơn"\n');
  // a plural that is an alias has no text of its own to lose
  const data = sample("rails.yml").replace("en:", "vi:");
  const { texts } = await read("rails-yaml", data, "vi");
  const less = await write("rails-yaml", data, { en: texts, vi: { ...texts, shrubs: "" } }, ["vi"]);
  assert.equal(less.data, data);
  assert.match(less.reasons.shrubs, /copy of &plants/);
  // a text that i18next has no place for leaves the others of its group alone
  const odd = await write("i18next", "{}", { en: { a: "{who, select, he {x} other {y}}", b: "{when, date, short}" } });
  assert.deepEqual([JSON.parse(odd.data), Object.keys(odd.reasons)], [{}, ["a", "b"]]);
});

// ---------- .properties and .resx ----------

test("properties: as Java reads them, and a string goes with its comment", async () => {
  const data = "# top\n\na=1\n\n# one\na = 2\n\n  b : \\u00e9\\\n   x\n# about c\nc\n\\#d=\\=\n";
  const { texts, notes } = await read("properties", data);
  assert.deepEqual(texts, { a: "2", b: "éx", c: "", "#d": "=" });
  assert.deepEqual(notes, { a: "one", c: "about c" });
  const gone = await write("properties", data, { en: texts, vi: { ...texts, a: "", b: "ü" } }, ["vi"]);
  assert.equal(gone.data, "# top\n\n\n\n  b : \\u00FC\n# about c\nc\n\\#d=\\=\n");
  const fresh = await write("properties", "a: 1", { en: { a: "1", " k=:": " v\\\t\r", new: "x" } }, ["en"], { notes: { new: "first\nsecond" } });
  assert.equal(fresh.data, "a: 1\n\\ k\\=\\:: \\ v\\\\\\t\\r\n# first\n# second\nnew: x\n");
  assert.equal((await read("properties", fresh.data)).texts[" k=:"], " v\\\t\r");
  await assert.rejects(read("properties", "a=1\nb=\\u12"), (e) => e.status === 400 && /line 2/.test(e.message));
});

test("resx: the comment is the description, and what is for the designer is left alone", async () => {
  const data = sample("Resources.resx").replace(/\n/g, "\r\n");
  const { texts, notes } = await read("resx", data);
  assert.equal(texts.Help, "Water early.\nDon't water at noon & <rest>.");
  assert.ok(!("Leaf" in texts) && !(">>button.Name" in texts));
  const other = await write("resx", data, { en: { ...texts, Leaf: "x", Help: "One\nTwo" } }, ["en"], { notes: { ...notes, Hello: "At any time" } });
  assert.equal(other.data, replaced(replaced(data, "<comment>Shown before noon</comment>", "<comment>At any time</comment>"), "Water early.\r\nDon't water at noon &amp; &lt;rest&gt;.", "One\r\nTwo"));
  assert.match(other.reasons.Leaf, /not a text/);
  // a comment in another language's file is somebody's own
  assert.equal((await write("resx", data, { en: texts, vi: texts }, ["vi"], { notes: { Hello: "At any time" } })).data, data);
  const gone = await write("resx", data, { en: texts, vi: { ...texts, Hello: "" } }, ["vi"]);
  assert.ok(!gone.data.includes("Good morning") && gone.data.includes('name="Help"'));
  assert.match((await write("resx", null, { en: { a: "bell \u0007" } })).reasons.a, /U\+0007/);
  await assert.rejects(read("resx", "<resources/>"), /no <root>/);
});

// ---------- tables ----------

test("csv: several languages, in the columns and with the signs that the file has", async () => {
  const data = 'key;en;"vi"\r\na;"x; y";\r\nb;B;"Bê"\r\n';
  assert.deepEqual(await fileFormat("csv").contents(data), { languages: ["en", "vi"], total: 2 });
  const vi = await read("csv", data, "vi");
  assert.deepEqual([vi.texts, vi.reasons], [{ b: "Bê" }, { a: "is not translated" }]);
  await assert.rejects(read("csv", data, "ja"), /no column for ja.*en, vi/);
  const more = await write("csv", data, { en: { a: "x; y", b: "B", c: "C" }, vi: { a: "x", c: "=1;2" }, ja: { b: "日" } }, ["en", "vi", "ja"]);
  assert.equal(more.data, 'key;en;"vi";ja\r\na;"x; y";x;\r\nb;B;"";日\r\nc;C;"=1;2";\r\n');
  assert.equal(more.total, 6);

  // one language, as it always was: a list of one is a table that can get others
  const one = { vi: { a: "1,2", b: 'x"y' } };
  assert.equal((await write("csv", null, one, "vi", { spaces: { a: "web" }, notes: { a: "First" } })).data, 'key,text\na,"1,2"\nb,"x""y"\n');
  assert.equal((await write("csv", null, one, ["vi"])).data, 'key,vi\na,"1,2"\nb,"x""y"\n');
  const twice = await read("csv", "key,text\na,First\nb,\nc\n  \na,A\n", "vi");
  assert.deepEqual([twice.texts, twice.reasons], [{ a: "A", b: "" }, { a: "is in more than one row, and the last one counts", c: "is not translated" }]);
  assert.equal((await write("csv", "key,vi\na,First\na,A\n", { vi: { a: "Á" } }, ["vi"])).data, "key,vi\na,First\na,Á\n");
  assert.deepEqual((await read("csv", " \n", "vi")).texts, {});
  assert.equal((await write("csv", "key,text\na,A\n", { vi: { a: "Á" } }, ["vi"])).data, "key,text\na,Á\n");

  await assert.rejects(read("csv", 'key,en\na,"open'), (e) => e.status === 400 && /never closed \(line 2\)/.test(e.message));
  await assert.rejects(read("csv", "name,en\na,b\n"), /names its columns/);
  const spaces = { a: "web" };
  assert.equal((await write("csv", null, { en: { a: "A", b: "B" } }, ["en"], { spaces })).data, "key,namespace,en\na,web,A\nb,default,B\n");
  assert.match((await write("csv", "key,en\n", { en: { a: "A" } }, ["en"], { spaces })).reasons.a, /namespace web/);
  // a file that names no namespace has the strings of the one that is asked for
  assert.equal((await write("csv", "key,en\na,Old\n", { en: { a: "A" } }, ["en"], { spaces, namespace: "web" })).data, "key,en\na,A\n");
});

const partsOf = async (data) => {
  const zip = openZip(data);
  return Object.fromEntries(await Promise.all(zip.names.map(async (name) => [name, await zip.text(name)])));
};

test("xlsx: only the cells that differ change in a workbook, and each text is a text", async () => {
  const data = new Uint8Array(sample("table.xlsx"));
  assert.deepEqual(await fileFormat("xlsx").contents(data), { languages: ["en", "vi"], total: 5 });
  const [en, vi] = [await read("xlsx", data), await read("xlsx", data, "vi")];
  assert.deepEqual(vi.texts, { hello: "Chào {name}!", plants: "{count, plural, other {# cây}}", sum: "=1+1", year: "2026" });
  assert.deepEqual(vi.reasons, { quote: "is not translated" });
  const project = { en: en.texts, vi: { ...vi.texts, quote: "=A1&<b> _x0041_ \u0007" }, ja: { hello: "おはよう" } };
  const { spaces } = en;
  const changed = await write("xlsx", data, project, ["en", "vi"], { spaces });
  assert.deepEqual(changed.reasons, {});
  const [before, after] = [await partsOf(data), await partsOf(changed.data)];
  const { "xl/worksheets/sheet1.xml": old, ...rest } = before;
  const { "xl/worksheets/sheet1.xml": now, ...others } = after;
  assert.deepEqual(others, rest);
  const cell = '<c r="E4" t="inlineStr"><is><t xml:space="preserve">=A1&amp;&lt;b&gt; _x005F_x0041_ _x0007_</t></is></c>';
  once(now, cell);
  assert.equal(now.replace(cell, ""), old);
  assert.equal((await read("xlsx", changed.data, "vi")).texts.quote, project.vi.quote);

  // a language and a string that are new to it
  const more = await write("xlsx", data, { ...project, en: { ...en.texts, new: "New" } }, ["en", "vi", "ja"], { spaces });
  assert.deepEqual((await read("xlsx", more.data, "ja")).texts, { hello: "おはよう" });
  assert.equal((await read("xlsx", more.data)).texts.new, "New");
  assert.match((await write("xlsx", data, { en: { hello: "x".repeat(32_768) } })).reasons.hello, /32,767/);
  // the same texts make the same file
  assert.deepEqual((await write("xlsx", null, project)).data, (await write("xlsx", null, project)).data);
});

const sheetOf = (rows, shared = null) =>
  writeZip(
    new Map([
      ["xl/workbook.xml", '<workbook xmlns:r="r"><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>'],
      ["xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="/xl/s.xml"/>${shared ? '<Relationship Id="rId2" Type="x/sharedStrings" Target="t.xml"/>' : ""}</Relationships>`],
      ...(shared ? [["xl/t.xml", `<sst>${shared}</sst>`]] : []),
      ["xl/s.xml", `<worksheet><sheetData>${rows}</sheetData></worksheet>`],
    ]),
  );

test("xlsx: shared strings, formulas and errors are read as Excel shows them", async () => {
  const data = await sheetOf(
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
      '<row r="3"><c r="A3" t="inlineStr"><is><t>rich</t></is></c><c r="B3" t="s"><v>2</v></c></row>' +
      '<row r="4"><c t="str"><v>f</v></c><c t="str"><f>A1&amp;"x"</f><v>keyx</v></c></row>' +
      '<row r="5"><c r="A5" t="str"><v>bad</v></c><c r="B5" t="e"><v>#REF!</v></c></row>',
    '<si><t>key</t></si><si><t>ja</t></si><si><r><t xml:space="preserve">日本 </t></r><r><rPr><b/></rPr><t>語</t></r><rPh sb="0" eb="1"><t>ニホン</t></rPh></si>',
  );
  const file = await read("xlsx", data, "ja");
  assert.deepEqual(file.texts, { rich: "日本 語", f: "keyx" });
  assert.match(file.reasons.bad, /#REF!/);
  const changed = await write("xlsx", data, { ja: { rich: "x", f: "y", bad: "z" } }, ["ja"]);
  assert.match(changed.reasons.f, /formula/);
  assert.match(changed.reasons.bad, /#REF!/);
  assert.deepEqual((await read("xlsx", changed.data, "ja")).texts, { rich: "x", f: "keyx" });
});

// ---------- PO ----------

test("po: the forms that a new file has are those of CLDR, for every language", () => {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  let count = 0;
  for (const a of letters) for (const b of letters) for (const c of ["", ...letters]) {
    const forms = [...formsOf(a + b + c).cardinal];
    if (!forms.length) continue;
    count++;
    const rule = ruleOf(a + b + c);
    assert.equal(rule.count, forms.length, a + b + c);
    const order = ["zero", "one", "two", "few", "many", "other"].filter((name) => forms.some(([form]) => form === name));
    for (const [form, numbers] of forms) for (const n of numbers) assert.equal(order[rule.indexOf(n)], form, `${a + b + c} ${n}`);
  }
  assert.ok(count > 200);
  assert.equal(headerOf(ruleOf("en")), "nplurals=2; plural=(n != 1);");
  assert.equal(headerOf(ruleOf("ja")), "nplurals=1; plural=0;");
});

const po = (header, forms, more = "") => `msgid ""\nmsgstr "Content-Type: text/plain; charset=UTF-8\\n"\n${header ? `"Plural-Forms: ${header}\\n"\n` : ""}\n${more}msgid "%d bed"\nmsgid_plural "%d beds"\n${forms.map((form, i) => `msgstr[${i}] "${form}"\n`).join("")}`;
const bed = async (header, forms, language) => {
  const { texts, reasons } = await read("po", po(header, forms), language);
  return texts["%d bed"] ?? reasons["%d bed"];
};

test("po: the rule of the file counts where it is not that of the language", async () => {
  const two = "nplurals=2; plural=(n != 1);";
  assert.equal(await bed(two, ["A", "B"], "vi"), "{count, plural, =1 {A} other {B}}");
  assert.equal(await bed("nplurals=2; plural=n>1;", ["A", "B"], "fr"), "{count, plural, one {A} other {B}}");
  // French has "one" for 0 too, and this file has not
  assert.equal(await bed(two, ["A", "B"], "fr"), "{count, plural, =1 {A} other {B}}");
  assert.equal(await bed("nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n != 0 ? 1 : 2);", ["A", "B", "C"], "lv"), "{count, plural, =0 {C} one {A} other {B}}");
  assert.equal(await bed("", ["A", "B"], "en"), "{count, plural, one {A} other {B}}");
  assert.equal(await bed("", ["A", "B", "C"], "ru"), "{count, plural, one {A} few {B} many {C} other {C}}");
  assert.match(await bed("", ["A", "B", "C"], "en"), /no Plural-Forms/);
  assert.match(await bed("nplurals=2; plural=n%2;", ["A", "B"], "en"), /another rule/);
  assert.match(await bed("nplurals=3; plural=n==1?0:1;", ["A", "", "C"], "en"), /msgstr\[1\]/);
  for (const wrong of ["nplurals=2; plural=n;", "nplurals=2; plural=n/0;", "nplurals=2; plural=n(", "nplurals=2; plural=process.exit();", "nplurals=2; plural=;", `nplurals=1; plural=${"(".repeat(400)}0${")".repeat(400)};`]) {
    assert.match(await bed(wrong, ["A", "B"], "en"), /Plural-Forms/, wrong);
  }
  // whatever the file says about a number is written back into the form for it
  for (const language of ["vi", "fr", "ru", "en"]) {
    const data = po(two, ["A", "B"]);
    const { texts } = await read("po", data, language);
    assert.equal((await write("po", data, { en: {}, [language]: texts }, [language])).data, data);
    const changed = await write("po", data, { en: {}, [language]: { "%d bed": texts["%d bed"].replace("{B}", "{# x}") } }, [language]);
    assert.equal(changed.data, replaced(data, '"B"', '"%d x"'));
  }
  assert.match((await write("po", po(two, ["A", "B"]), { fr: { "%d bed": "{count, plural, one {X} other {Y}}" } }, ["fr"])).reasons["%d bed"], /no place for/);
});

test("po: contexts, notes, the fuzzy flag and the header", async () => {
  const data = sample("messages.po");
  const { texts } = await read("po", data, "ru");
  const checked = await write("po", data, { en: {}, ru: { ...texts, Frost: "Мороз", "Not yet": "Уже" } }, ["ru"]);
  assert.equal(checked.data, replaced(replaced(data, '#, fuzzy\nmsgid "Frost"\nmsgstr "Мороз?"', 'msgid "Frost"\nmsgstr "Мороз"'), 'msgid "Not yet"\nmsgstr ""', 'msgid "Not yet"\nmsgstr "Уже"'));
  // a new plural brings the rule of the language along, and stands before what is no longer in use
  const project = { en: { beds: "{count, plural, one {# bed} other {# beds}}" }, vi: { beds: "{count, plural, other {# luống}}", "menu\u2404Cut": "Cắt" } };
  const old = 'msgid ""\nmsgstr ""\n"Language: vi\\n"\n\n#~ msgid "Gone"\n#~ msgstr "x"\n';
  const added = await write("po", old, project, ["vi"], { notes: { beds: "In a garden" } });
  assert.equal(
    added.data,
    replaced(old, '"Language: vi\\n"\n', '"Language: vi\\n"\n"Plural-Forms: nplurals=1; plural=0;\\n"\n\n#. In a garden\nmsgid "beds"\nmsgid_plural "%d beds"\nmsgstr[0] "%d luống"\n\nmsgctxt "menu"\nmsgid "Cut"\nmsgstr "Cắt"\n'),
  );
  // in the base language the msgid is the text, unless it is a name
  assert.deepEqual((await read("po", 'msgid "Open"\nmsgstr ""\n\nmsgid "menu.open"\nmsgstr ""\n')).texts, { Open: "Open", "menu.open": "" });
  await assert.rejects(read("po", 'msgid "a"\nmsgstr "x\n'), (e) => e.status === 400 && /line 2/.test(e.message));
  const python = '#, python-format\nmsgid "%(n)d bed"\nmsgid_plural "%(n)d beds"\nmsgstr[0] ""\nmsgstr[1] ""\n';
  assert.match((await write("po", python, { en: { "%(n)d bed": "{n, plural, one {# of # bed} other {# beds}}" } })).data, /msgstr\[0\] "%\(n\)d of %\(n\)d bed"/);
});

const gone = (...keys) => ({ deleted: keys.map((key) => ({ key, namespace: "default" })) });

test("po: a string that is new takes the place of the last one, whatever follows it", async () => {
  const project = { en: { a: "A", neu: "New" }, vi: { a: "Á", neu: "Mới" } };
  for (const newline of ["\n", "\r\n"]) {
    for (const [last, rest] of [["\n", ""], ["", ""], ["\n", '\n#~ msgid "past"\n#~ msgstr "x"\n'], ["\n", '#~ msgid "past"\n#~ msgstr "x"\n'], ["\n", "\n# the end\n"], ["\n", "\n\n# the end"]]) {
      const data = `msgid ""\nmsgstr ""\n"Language: vi\\n"\n\nmsgid "a"\nmsgstr "Á"\n\nmsgid "old"\nmsgstr "Cũ"${last}${rest}`.replaceAll("\n", newline);
      const written = await write("po", data, project, ["vi"], gone("old"));
      const found = await read("po", written.data, "vi");
      assert.deepEqual([found.texts, found.reasons], [project.vi, {}], JSON.stringify(rest));
      for (const line of rest.split("\n").filter(Boolean)) once(written.data, line);
      if (rest) assert.match(written.data, /"Mới"(?:\r?\n){2,3}#/);
      else assert.ok(written.data.endsWith(`"Mới"${newline}`), JSON.stringify(written.data));
    }
  }
  // the only entry of a file
  assert.equal((await write("po", '# top\nmsgid "old"\nmsgstr "Cũ"\n', { vi: { neu: "Mới" } }, ["vi"], gone("old"))).data, 'msgid "neu"\nmsgstr "Mới"\n');
});

test("po: the number of a plural is a # here, and a message that gettext has no forms for stands as it is", async () => {
  const texts = {
    files: "{count, plural, one {# file} other {# files}}",
    zero: "{n, plural, =0 {none} one {# file} other {# files}}",
    who: "{who, select, she {her file} other {their file}}",
    more: "{n, plural, offset:1 one {you and # more} other {you and # others}}",
  };
  const fresh = await write("po", null, { en: texts });
  assert.deepEqual(fresh.reasons, {});
  assert.deepEqual((await read("po", fresh.data)).texts, texts);
  once(fresh.data, 'msgid "files"\nmsgid_plural "%d files"\nmsgstr[0] "%d file"\nmsgstr[1] "%d files"');
  assert.equal((await write("po", fresh.data, { en: texts })).data, fresh.data);
  // a translation needs no case for 0 to go into the file, and one text of a message changes in its place
  const vi = { files: "{count, plural, other {# tệp}}", zero: "{n, plural, other {# tệp}}", who: "{who, select, other {tệp}}" };
  const theirs = await write("po", null, { en: texts, vi }, ["vi"]);
  assert.deepEqual([theirs.reasons, (await read("po", theirs.data, "vi")).texts], [{}, vi]);
  assert.deepEqual((await read("po", (await write("po", theirs.data, { en: texts, vi: { ...vi, zero: texts.zero } }, ["vi"])).data, "vi")).texts, { ...vi, zero: texts.zero });
  // a msgid_plural that is only a name, as one gets whose string has no text in the base language
  const nameless = await write("po", null, { en: { cats: "" }, de: { cats: "{count, plural, one {# Katze} other {# Katzen}}" } }, ["de"]);
  once(nameless.data, 'msgid_plural "cats"\nmsgstr[0] "%d Katze"');
  assert.equal((await read("po", nameless.data, "de")).texts.cats, "{count, plural, one {# Katze} other {# Katzen}}");
  // the number has a name in the code, there are several, or a quote before it would hide it
  const kept = async (one, other) => (await read("po", `msgid "k"\nmsgid_plural "${other}"\nmsgstr[0] "${one}"\nmsgstr[1] "${other}"\n`)).texts.k;
  assert.equal(await kept("%(n)d bed", "%(n)d beds"), "{count, plural, one {%(n)d bed} other {%(n)d beds}}");
  assert.equal(await kept("%d bed in %d", "%d beds in %d"), "{count, plural, one {%d bed in %d} other {%d beds in %d}}");
  assert.equal(await kept("a bed", "%d beds"), "{count, plural, one {a bed} other {# beds}}");
  assert.equal(await kept("#1 of %d", "all of %d"), "{count, plural, one {'#'1 of #} other {all of #}}");
});

// ---------- JSON and tables ----------

test("json: a name that stands twice goes as a whole", async () => {
  assert.equal((await write("json", '{"a":"1","a":"2","b":"3"}', { en: { b: "3" } }, ["en"], gone("a"))).data, '{"b":"3"}');
  assert.equal((await write("json", '{\n  "a": "1",\n  "b": "3",\n  "a": "2"\n}\n', { en: { b: "3" } }, ["en"], gone("a"))).data, '{\n  "b": "3"\n}\n');
});

test("json: the file of the base language is asked for its names alone", async () => {
  const project = { en: { a: "A" }, vi: { a: "Á" } };
  const source = '{"version":3,"list":["x"],"a":"A","b":{"c":"C"}}';
  // "old" has left the code, and nobody has pushed "b.c" yet
  assert.equal((await write("json", '{"a":"Cũ","old":"x","b":{"c":"Xê"}}', project, ["vi"], { source })).data, '{"a":"Á","b":{"c":"Xê"}}');
  for (const wrong of ["[]", "{", '"a"']) await assert.rejects(write("json", '{"a":"x"}', project, ["vi"], { source: wrong }), /source, the file of the base language/);
});

test("a file with groups is none of a flat format, and nothing is written into it", async () => {
  const project = { en: { b: "B", "home.title": "T2" } };
  await assert.rejects(write("flat-json", '{"b":"B","home":{"title":"T"}}', project), (e) => e.status === 400 && /groups/.test(e.message));
  await assert.rejects(write("flat-yaml", "b: B\nhome:\n  title: T\n", project), (e) => e.status === 400 && /groups/.test(e.message));
  // what it leaves alone may be anything else
  assert.equal((await write("flat-json", '{"b":"X","version":3}', { en: { b: "B" } })).data, '{"b":"B","version":3}');
});

// ---------- XLIFF ----------

test("xliff: a file changes in its targets, and the source is not taken for a translation", async () => {
  const data = sample("generic.xlf");
  const { texts } = await read("xliff", data, "vi");
  const changed = await write("xliff", data, { en: { new: "New" }, vi: { ...texts, open: "Mở", new: "Mới" } }, ["vi"], { notes: { new: "a note" } });
  assert.equal(
    changed.data,
    replaced(
      replaced(data, "<source>Open</source>\n", "<source>Open</source>\n        <target>Mở</target>\n"),
      "    </body>",
      '      <trans-unit id="new">\n        <source>New</source>\n        <target>Mới</target>\n        <note>a note</note>\n      </trans-unit>\n    </body>',
    ),
  );
  assert.equal((await write("xliff", data, { en: texts, vi: { ...texts, help: "" } }, ["vi"])).data, replaced(data, "        <target>Luống &amp; viền</target>\n", ""));
  // the texts of the language that it is translated from
  assert.equal((await read("xliff", data)).texts.help, "Beds & borders");
  await assert.rejects(write("xliff", data, { en: texts }), /the file for vi/);
});

test("apple-xliff: the units of a plural, the states and the files that Xcode exported", async () => {
  const data = sample("xcode.xliff");
  const { texts } = await read("apple-xliff", data, "ru");
  const project = {
    ...texts,
    Frost: "Холод",
    "Not yet": "Уже",
    Tap: "x",
    Unknown: "y",
    "%d in beds": "{beds, plural, one {На одной грядке} other {На # грядках}}: {plants, plural, one {# растение} other {# растений}}",
  };
  const changed = await write("apple-xliff", data, { en: {}, ru: project }, ["ru"]);
  const wanted = [
    ['<target state="needs-review-l10n">Мороз</target>', '<target state="translated">Холод</target>'],
    ["<source>Not yet</source>\n", '<source>Not yet</source>\n        <target state="translated">Уже</target>\n'],
    // the app gives the plants first
    ["<target>%#@plants@ на %#@beds@</target>", '<target>%2$#@beds@: %1$#@plants@</target>'],
    ["<target>одной грядке</target>", "<target>На одной грядке</target>"],
    ["<target>%d грядках</target>", "<target>На %2$d грядках</target>"],
    ["<target>%d растение</target>", "<target>%1$d растение</target>"],
    ["<target>%d растения</target>", "<target>%1$d растений</target>"],
  ].reduce((text, [from, to]) => replaced(text, from, to), data);
  assert.equal(changed.data, wanted);
  assert.match(changed.reasons.Tap, /device/);
  assert.match(changed.reasons.Unknown, /not in the file/);
  assert.equal((await read("apple-xliff", data)).texts["%lld plants"], "{count, plural, one {%lld plant} few {%lld plants} many {%lld plants} other {%lld plants}}");
  await assert.rejects(write("apple-xliff", data, { en: texts }), /the file for ru/);
});

// ---------- phone apps ----------

test("compose-xml: quotes and white space are characters, and only \\n, \\t, \\u and \\\\ are escapes", async () => {
  const data = (content) => `<resources>\n    <string name="a">${content}</string>\n</resources>\n`;
  for (const [content, text] of [
    ['It\'s "so"', 'It\'s "so"'],
    ["It\\'s", "It\\'s"],
    [" a  b ", " a  b "],
    ["a\\nb\\tc\\u0041", "a\nb\tcA"],
    ["\\\\n", "\\n"],
    ["100% <b>of</b> %1$s", "100% of %1$s"],
    ["<![CDATA[<b>x</b>]]>", "<b>x</b>"],
    ["@string/other", "@string/other"],
  ]) {
    assert.equal((await read("compose-xml", data(content))).texts.a, text);
    assert.equal((await write("compose-xml", data(content), { en: { a: text } })).data, data(content));
    assert.equal((await read("compose-xml", (await write("compose-xml", null, { en: { a: text } })).data)).texts.a, text);
  }
  const { data: file, reasons } = await write("compose-xml", null, { en: { "a.b": "x", n: "{count, plural, one {# bed} other {# of # beds}}" } });
  assert.match(reasons["a.b"], /no name that Compose takes/);
  assert.match(file, /<item quantity="other">%1\$d of %1\$d beds<\/item>/);
});

test("ios-stringsdict: several and nested variables keep the numbers that the app gives them", async () => {
  const data = sample("Localizable.stringsdict");
  const { texts } = await read("ios-stringsdict", data);
  const turned = "In {beds, plural, one {one bed} other {# beds}}: {plants, plural, one {# plant} other {# plants}}";
  const base = await write("ios-stringsdict", data, { en: { ...texts, "%d in beds": turned } });
  once(base.data, "<string>In %2$#@beds@: %1$#@plants@</string>");
  once(base.data, "<string>%2$ld beds</string>");
  const ja = await write("ios-stringsdict", null, { en: texts, ja: { "%d in beds": "{beds, plural, other {#か所}}に{plants, plural, other {#本}}", plain: "x" } }, ["ja"], { source: data });
  once(ja.data, "<string>%2$#@beds@に%1$#@plants@</string>");
  once(ja.data, "<string>%2$ldか所</string>");
  assert.match(ja.reasons.plain, /belongs into a \.strings file/);

  const nested = { en: { deep: "{a, plural, one {one {b, plural, one {x} other {%d y}}} other {%d {b, plural, one {x} other {%d y}}}}" } };
  const file = await write("ios-stringsdict", null, nested);
  assert.deepEqual((await read("ios-stringsdict", file.data)).texts, nested.en);
  const itself = replaced(file.data, "<string>%d y</string>", "<string>%#@a@</string>");
  assert.match((await read("ios-stringsdict", itself)).reasons.deep, /inside itself/);
  assert.match((await write("ios-stringsdict", null, { en: { a: "{who, select, he {He} other {They}}" } })).reasons.a, /select/);
  assert.match((await write("ios-stringsdict", null, { en: { a: "{n, plural, =1 {A} other {B}}" } })).reasons.a, /case for =1/);
  await assert.rejects(read("ios-stringsdict", "bplist00..."), /plutil/);
});

// ---------- what holds for all of them ----------

test("a string that two namespaces have goes in once, and the other is named", async () => {
  const strings = [
    { key: "a", namespace: "web", texts: { en: "Web" } },
    { key: "a", namespace: "default", texts: { en: "Default" } },
    { key: "a", namespace: "same", texts: { en: "Default" } },
  ];
  for (const [id, format] of FILE_FORMATS) {
    if (id === "ios-stringsdict") continue;
    const { data, leftOut } = await format.write(null, strings, ["en"], "en");
    const { entries } = await format.read(data, "en", "en");
    if (id === "xliff") {
      assert.deepEqual([byKey(entries, "text"), leftOut], [{ "web:a": "Web", "default:a": "Default", "same:a": "Default" }, []]);
      const inPlace = await format.write((await write(id, null, { en: { b: "B" } })).data, strings, ["en"], "en");
      assert.deepEqual(byKey((await format.read(inPlace.data, "en", "en")).entries, "text"), { b: "B", a: "Default" });
      continue;
    }
    if (["csv", "xlsx"].includes(id)) {
      assert.deepEqual([entries.map(({ namespace, text }) => [namespace, text]), leftOut], [[["web", "Web"], ["default", "Default"], ["same", "Default"]], []]);
      continue;
    }
    assert.deepEqual(entries.map(({ text }) => text), ["Default"], id);
    assert.deepEqual(leftOut.map(({ key, language }) => [key, language]), [["a", "en"]], id);
    assert.match(leftOut[0].reason, /namespaces default and web/);
  }
});

test("a blank file is a new one, and the file of the base language tells what is gone", async () => {
  for (const [id, format] of FILE_FORMATS) {
    if (format.binary || id === "ios-stringsdict" || id === "ios-strings") continue;
    const fresh = await write(id, null, { en: { a: "A" } });
    assert.equal((await write(id, "\uFEFF\n", { en: { a: "A" } })).data, `\uFEFF${fresh.data}`, id);
  }
  for (const id of ["i18next", "yaml", "properties", "resx", "compose-xml", "json", "flat-json", "flat-yaml", "xliff"]) {
    const project = { en: { a: "A", b: "B" }, vi: { a: "Á", b: "Bê" } };
    const [en, vi] = [await write(id, null, project), await write(id, null, project, ["vi"])];
    const less = await write(id, null, { en: { a: "A" } });
    // `b` is in neither the project nor the file of the base language any more
    const { data } = await write(id, vi.data, { en: { a: "A" }, vi: { a: "Á" } }, ["vi"], { source: less.data });
    assert.deepEqual((await read(id, data, "vi")).texts, { a: "Á" }, id);
    // there it is, and the project does not know it: it stays
    const kept = await write(id, vi.data, { en: { a: "A" }, vi: { a: "Á" } }, ["vi"], { source: en.data });
    assert.equal(kept.data, vi.data, id);
  }
  await assert.rejects(write("yaml", "a: b\n", { en: { a: "A" }, vi: { a: "B" } }, ["vi"], { source: "- x" }), /^Error: source, the file of the base language,|source, the file/);
});

test("data of the wrong kind, too much of it, and too many languages are refused", async () => {
  const over = "x".repeat(10 * 1024 * 1024 + 1);
  for (const [id, format] of FILE_FORMATS) {
    const wrong = format.binary ? "text" : new Uint8Array(3);
    await assert.rejects(format.read(wrong, "en", "en"), { status: 400 }, id);
    await assert.rejects(format.write(wrong, [], ["en"], "en"), { status: 400 }, id);
    await assert.rejects(format.read(format.binary ? new Uint8Array(over.length) : over, "en", "en"), { status: 413 }, id);
    if (format.holds === "one") await assert.rejects(format.write(null, [], ["en", "vi"], "en"), /holds one language/, id);
  }
  const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
  assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
  assert.throws(() => fromBase64("not base64!"), { status: 400 });
  assert.throws(() => fromBase64("A".repeat(16_000_000)), { status: 413 });
});

test("names of Object.prototype are keys like any other in every format", async () => {
  const names = ["__proto__", "constructor", "toString", "__proto__.polluted", "a.__proto__"];
  for (const [id] of FILE_FORMATS) {
    const plural = "{count, plural, one {# x} other {# y}}";
    const texts = Object.fromEntries(names.map((name) => [name, id === "ios-stringsdict" ? plural : `Text of ${name}`]));
    const { data, reasons, total } = await write(id, null, { en: texts });
    const found = await read(id, data);
    for (const name of names) {
      const isThere = Object.hasOwn(found.texts, name);
      assert.notEqual(isThere, Object.hasOwn(reasons, name), `${id}: ${name} is there or named`);
      if (isThere && id !== "ios-stringsdict") assert.equal(found.texts[name], texts[name], id);
    }
    assert.equal(total, Object.keys(found.texts).length, id);
    assert.equal({}.polluted, undefined);
  }
});

// ---------- hostile files ----------

// Every one of these is refused, or read, in a moment.
async function inTime(what, work) {
  const from = performance.now();
  await work();
  const took = Math.round(performance.now() - from);
  assert.ok(took < 3000, `${what} took ${took} ms`);
}
const refused = (id, data, reason = /./) => assert.rejects(read(id, data), (e) => [400, 413].includes(e.status) && reason.test(e.message), id);
const SIZE = 9_500_000;
const fill = (part, size = SIZE) => part.repeat(Math.floor(size / part.length));

test("a file of 10 MB of one sign ends in a moment in every format, and never in a crash", async () => {
  for (const [id, format] of FILE_FORMATS) {
    if (format.binary) continue;
    for (const part of [" ", "\n", '"', "\\", "{", "[", "a", "a=b\n", "- "]) {
      await inTime(`${id} of ${JSON.stringify(part)}`, async () => {
        try {
          await read(id, fill(part));
        } catch (e) {
          assert.ok([400, 413].includes(e.status), `${id} of ${JSON.stringify(part)}: ${e.stack}`);
        }
      });
    }
  }
});

test("groups and elements that stand in each other without end are refused", async () => {
  for (const id of ["json", "flat-json", "i18next", "xcstrings", "arb"]) {
    await inTime(id, () => refused(id, `${fill('{"a":', SIZE / 2)}1${"}".repeat(SIZE / 10)}`));
    await inTime(id, () => refused(id, `{"a":${fill("[", SIZE / 2)}${fill("]", SIZE / 2)}}`));
  }
  for (const id of ["yaml", "flat-yaml", "rails-yaml"]) {
    await inTime(id, () => refused(id, `en: ${fill("[")}`, /deep/));
    await inTime(id, () => refused(id, `en: ${fill("{a: ")}`, /deep/));
    await inTime(id, () => refused(id, Array.from({ length: 2000 }, (_, i) => `${" ".repeat(i)}en:`).join("\n"), /deep/));
  }
  const around = {
    resx: ["<root>", "</root>"],
    "android-xml": ["<resources>", "</resources>"],
    "compose-xml": ["<resources>", "</resources>"],
    "ios-stringsdict": ["<plist><dict>", "</dict></plist>"],
    xliff: ["<xliff><file><body>", "</body></file></xliff>"],
    "apple-xliff": ["<xliff><file><body>", "</body></file></xliff>"],
  };
  for (const [id, [head, tail]] of Object.entries(around)) {
    await inTime(id, () => refused(id, `${head}${fill("<a>")}`, /deep/));
    await inTime(id, () => refused(id, `${head}${fill("<a/>")}${tail}`, /elements/));
  }
});

test("aliases and entities that stand for each other are not written out", async () => {
  const names = [..."abcdefghijklmnopqrst"];
  const lists = names.map((name, i) => `${name}: &${name} [${i ? Array(9).fill(`*${names[i - 1]}`).join(", ") : "x"}]`).join("\n");
  const groups = names.map((name, i) => `${name}: &${name} {${i ? `l: *${names[i - 1]}, r: *${names[i - 1]}` : "x: y"}}`).join("\n");
  const merges = `a: &a {${Array.from({ length: 1000 }, (_, i) => `k${i}: v`).join(", ")}}\n${Array.from({ length: 1000 }, (_, i) => `m${i}: {<<: *a}`).join("\n")}\n`;
  for (const data of [lists, groups, merges]) await inTime("aliases", () => refused("yaml", data, /aliases that stand for too much/));
  await inTime("an alias in itself", async () => assert.match((await read("yaml", "a: &a\n  b: *a\n  c: C\n")).reasons["a.b"], /copy of &a/));

  const entities = names.map((name, i) => `<!ENTITY ${name} "${i ? `&${names[i - 1]};`.repeat(9) : "x".repeat(100)}">`).join("");
  const doctype = (root) => `<!DOCTYPE ${root} [${entities}]>`;
  for (const id of ["android-xml", "compose-xml"]) {
    await inTime(id, async () => assert.match((await read(id, `${doctype("resources")}<resources><string name="a">&t;</string></resources>`)).reasons.a, /&t;/));
  }
  // the others know no entities but those of XML, and keep the name of one
  await inTime("resx", async () => assert.equal((await read("resx", `${doctype("root")}<root><data name="a"><value>&t;</value></data></root>`)).texts.a, "&t;"));
});

test("too many strings, cells and forms are refused", async () => {
  const many = (line, count = 200_001) => Array.from({ length: count }, (_, i) => line(i));
  await inTime("json", () => refused("json", `{${many((i) => `"k${i}":"v"`).join(",")}}`, /200,000 values/));
  await inTime("i18next", () => refused("i18next", `{${many((i) => `"k${i}":"v"`).join(",")}}`, /200,000 values/));
  await inTime("yaml", () => refused("yaml", many((i) => `k${i}: v`).join("\n"), /too large/));
  await inTime("properties", () => refused("properties", many((i) => `k${i}=v`).join("\n"), /100,000 strings/));
  await inTime("po", () => refused("po", many((i) => `msgid "k${i}"\nmsgstr "v"\n`).join("\n"), /100,000 strings/));
  await inTime("csv", () => refused("csv", `key,en\na${fill(",")}`, /500,000 cells/));
  await inTime("csv", () => refused("csv", `key,en\na,"${fill('""')}`, /never closed/));
  await inTime("plural forms", async () => assert.match(await bed(`nplurals=2; plural=${"n+".repeat(100_000)}n;`, ["A", "B"], "en"), /Plural-Forms/));
  // each new row of a table is as wide as its first one
  const strings = { en: Object.fromEntries(many((i) => [`k${i}`, "v"], 2000)) };
  for (const width of [60_000, 490_000]) {
    await inTime("a wide table", () => assert.rejects(write("csv", `key,en${",".repeat(width)}\n`, strings), (e) => e.status === 413 && /5,000,000 cells/.test(e.message)));
  }
  assert.equal((await write("csv", `key,en${",".repeat(100)}\n`, strings)).total, 2000);
  // with no file there, the reason is the number of strings and not how the file is written
  const plurals = { en: Object.fromEntries(many((i) => [`k${i}`, "{count, plural, one {a} other {b}}"], 30_000)) };
  await assert.rejects(write("rails-yaml", null, plurals), (e) => e.status === 400 && /too many strings for one YAML file/.test(e.message));
  await inTime("a long text", async () => assert.match((await read("i18next", JSON.stringify({ a: fill("{{x}} ") }))).reasons.a, /too long/));
});

// A ZIP file as anybody can write it: `size` and `crc` are what it says, true or not.
function rawZip(files) {
  const [bodies, list] = [[], []];
  let at = 0;
  for (const { name, packed, size, crc = 0, method = 8, flags = 0, offset } of files) {
    const path = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(path.length, 26);
    const item = Buffer.alloc(46);
    item.writeUInt32LE(0x02014b50, 0);
    item.writeUInt16LE(flags, 8);
    item.writeUInt16LE(method, 10);
    item.writeUInt32LE(crc, 16);
    item.writeUInt32LE(packed.length, 20);
    item.writeUInt32LE(size, 24);
    item.writeUInt16LE(path.length, 28);
    item.writeUInt32LE(offset ?? at, 42);
    bodies.push(head, path, packed);
    list.push(item, path);
    at += 30 + path.length + packed.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...bodies, directory, end]));
}

test("xlsx: a ZIP that unpacks without end, lies about its sizes or is damaged is refused", async () => {
  const name = "xl/workbook.xml";
  const zeros = deflateRawSync(Buffer.alloc(200 * 1024 * 1024));
  await inTime("a bomb", () => refused("xlsx", rawZip([{ name, packed: zeros, size: 200 * 1024 * 1024 }]), /too large once unpacked/));
  await inTime("a bomb that says it is small", () => refused("xlsx", rawZip([{ name, packed: zeros, size: 100 }]), /size/));
  await inTime("one that says it is large", () => refused("xlsx", rawZip([{ name, packed: deflateRawSync("<a/>"), size: 1_000_000 }]), /size/));
  await inTime("the wrong sum", () => refused("xlsx", rawZip([{ name, packed: deflateRawSync("<a/>"), size: 4, crc: 1 }]), /damaged/));
  await inTime("no deflate", () => refused("xlsx", rawZip([{ name, packed: Buffer.from("nothing of the kind"), size: 4 }]), /damaged/));
  await inTime("a password", () => refused("xlsx", rawZip([{ name, packed: Buffer.alloc(4), size: 4, flags: 1 }]), /password/));
  await inTime("another way of packing", () => refused("xlsx", rawZip([{ name, packed: Buffer.alloc(4), size: 4, method: 12 }]), /not known here/));
  await inTime("an entry outside", () => refused("xlsx", rawZip([{ name, packed: Buffer.alloc(4), size: 4, offset: 0x7fffffff }]), /not where/));
  await inTime("one name twice", () => refused("xlsx", rawZip(["a", "a"].map((same) => ({ name: same, packed: Buffer.alloc(0), size: 0 }))), /one name/));
  await inTime("no workbook", () => refused("xlsx", rawZip([{ name: "a.txt", packed: Buffer.alloc(0), size: 0 }]), /not a workbook/));
  await inTime("cut off", () => refused("xlsx", new Uint8Array(sample("table.xlsx")).subarray(0, 5000), /cut off/));
  await inTime("no ZIP", () => refused("xlsx", new Uint8Array(SIZE), /no ZIP/));
  await inTime("an old workbook", () => refused("xlsx", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, ...new Array(600).fill(0)]), /\.xls file/));
  // a cell can be anywhere, and what is before it takes no memory
  const far = await sheetOf('<row r="1"><c r="A1" t="str"><v>key</v></c><c r="XFD1" t="str"><v>en</v></c></row><row r="1048576"><c r="A1048576" t="str"><v>k</v></c><c r="XFD1048576" t="str"><v>far</v></c></row>');
  await inTime("far cells", async () => assert.deepEqual((await read("xlsx", far)).texts, { k: "far" }));
  const cells = await sheetOf(`<row r="1"><c r="A1" t="str"><v>key</v></c><c r="B1" t="str"><v>en</v></c></row>${'<row><c t="str"><v>k</v></c><c><v>1</v></c></row>'.repeat(260_000)}`);
  await inTime("many cells", () => refused("xlsx", cells, /elements|cells/));
  // one text that many cells name
  const lent = (count, text) =>
    sheetOf(`<row><c t="str"><v>key</v></c><c t="str"><v>en</v></c></row>${Array.from({ length: count }, (_, i) => `<row><c t="str"><v>k${i}</v></c><c t="s"><v>0</v></c></row>`).join("")}`, `<si><t>${text}</t></si>`);
  const long = await lent(2000, "{x} ".repeat(1_000_000));
  await inTime("a text longer than a cell", async () => {
    const { entries, unread } = await read("xlsx", long);
    assert.deepEqual([entries.length, unread.length, unread[0].reason], [0, 2000, "has more than 32,767 characters, which is what a cell of Excel holds"]);
  });
  const many = await lent(2000, "{x} ".repeat(8000));
  await inTime("many long texts", () => refused("xlsx", many, /20,000,000 characters/));
});

test("2,000 strings go into a file and out of it in a moment", async () => {
  const texts = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`key_${i}`, `{count, plural, one {# bed ${i}} other {# beds, it's "${i}"}}`]));
  for (const [id] of FILE_FORMATS) {
    if (id === "ios-strings") continue;
    await inTime(id, async () => {
      const { data, total } = await write(id, null, { en: texts });
      assert.equal(total, 2000, id);
      const found = await read(id, data);
      assert.equal(found.entries.length, 2000, id);
      assert.deepEqual((await write(id, data, { en: texts })).data, data, id);
    });
  }
});
