// The CLI with the files of each format where its tools keep them: push, pull and init, how it tells the format
// and the language of a file, files with many strings, and instances that are older than the format.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sample } from "./file-samples.mjs";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const CLI = fileURLToPath(new URL("../cli/bin/locodeck.mjs", import.meta.url));
let token = "";

async function api(path, { method = "GET", body, as = token } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${text.slice(0, 500)}`);
  return JSON.parse(text);
}
const post = (path, body) => api(path, { method: "POST", body });

// A project in English with these other languages, and a key for the CLI.
async function project(slug, others = ["vi"]) {
  const at = `/v1/projects/${slug}`;
  await post("/v1/projects", { name: slug, slug, base_language: "en" });
  for (const tag of others) await post(`${at}/languages`, { tag });
  const { key } = await post(`${at}/api-keys`, { name: "ci", scopes: "read,write" });
  return {
    slug,
    key,
    set: (language, data, namespace = "default") => post(`${at}/import`, { language, format: "flat-json", data, namespace }),
    remove: (name) => api(`${at}/keys/${name}`, { method: "DELETE" }),
    texts: (language, namespace = "default") => api(`${at}/export?language=${language}&format=flat-json&namespace=${namespace}`),
  };
}

// A folder with these files, and the CLI in it.
function folder({ slug, key }, files, base = BASE) {
  const cwd = mkdtempSync(join(tmpdir(), "locodeck-formats-"));
  const write = (name, data) => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), data);
  };
  for (const [name, data] of Object.entries(files)) write(name, data);
  const env = { ...process.env, HOME: cwd, LOCODECK_BASE_URL: base, LOCODECK_API_KEY: key, LOCODECK_PROJECT: slug };
  const run = (...args) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { cwd, env });
      let [stdout, stderr] = ["", ""];
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  const answer = async (status, args) => {
    const res = await run(...args, "--json");
    assert.equal(res.status, status, `${args.join(" ")}: ${res.stderr}${res.stdout}`);
    return JSON.parse(res.stdout);
  };
  return {
    run,
    write,
    read: (name) => readFileSync(join(cwd, name), "utf8"),
    bytes: (name) => readFileSync(join(cwd, name)),
    has: (name) => existsSync(join(cwd, name)),
    works: (...args) => answer(0, args),
    fails: async (status, ...args) => (await answer(status, args)).error,
  };
}

test("setup: a user", async () => {
  token = (await api("/v1/auth/signup", { method: "POST", as: null, body: { email: "cli-formats@example.com", password: "password123", name: "Formats" } })).token;
});

const stringsdict = (one, other) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<!-- the first screen -->
	<key>hello</key>
	<dict>
		<key>NSStringLocalizedFormatKey</key>
		<string>%#@n@</string>
		<key>n</key>
		<dict>
			<key>NSStringFormatSpecTypeKey</key>
			<string>NSStringPluralRuleType</string>
			<key>NSStringFormatValueTypeKey</key>
			<string>d</string>
${one ? `			<key>one</key>\n			<string>${one}</string>\n` : ""}			<key>other</key>
			<string>${other}</string>
		</dict>
	</dict>
</dict>
</plist>
`;
const xcodeXliff = (language, target) => `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2" version="1.2">
  <file original="App/Localizable.strings" source-language="en" target-language="${language}" datatype="plaintext">
    <header>
      <tool tool-id="com.apple.dt.xcode" tool-name="Xcode" tool-version="16.0" build-num="16A242d"/>
    </header>
    <body>
      <trans-unit id="hello" xml:space="preserve">
        <source>Hello</source>
        <target>${target}</target>
        <note>the first screen</note>
      </trans-unit>
    </body>
  </file>
</xliff>
`;
const resx = (text) => `<?xml version="1.0" encoding="utf-8"?>\n<root>\n  <!-- the first screen -->\n  <data name="hello" xml:space="preserve">\n    <value>${text}</value>\n  </data>\n</root>\n`;
const xml = (text) => `<resources>\n    <!-- the first screen -->\n    <string name="hello">${text}</string>\n</resources>\n`;
const COMPOSE = "composeApp/src/commonMain/composeResources";

// Where the files of a format are: that of the base language, that of Vietnamese, and the one that a pull makes
// for Brazilian Portuguese. `text` is how each language says the string `hello` in the project, and `change`
// what Vietnamese says next, with what that changes in its file.
const TEXT = { en: "Hello", vi: "Chào", "pt-BR": "Olá" };
const COUNTED = { en: "{n, plural, one {%d file} other {%d files}}", vi: "{n, plural, other {%d tệp}}", "pt-BR": "{n, plural, one {%d arquivo} other {%d arquivos}}" };
const FOLDERS = {
  i18next: {
    dir: "public/locales",
    files: { "public/locales/en/default.json": '{\n    "hello": "Hello"\n}\n', "public/locales/vi/default.json": '{\n    "hello": "Chào"\n}\n' },
    fresh: "public/locales/pt-BR/default.json",
  },
  yaml: { dir: "locales", files: { "locales/en.yaml": "# the first screen\nhello: Hello\n", "locales/vi.yaml": "# the first screen\nhello: 'Chào'\n" }, fresh: "locales/pt-BR.yaml" },
  "flat-yaml": { dir: "locales", files: { "locales/en.yml": "# the first screen\nhello: Hello\n", "locales/vi.yml": "hello: Chào # as said\n" }, fresh: "locales/pt-BR.yml" },
  "rails-yaml": {
    dir: "config/locales",
    files: { "config/locales/en.yml": "en:\n  # the first screen\n  hello: Hello\n", "config/locales/vi.yml": "vi:\n  # the first screen\n  hello: Chào\n" },
    fresh: "config/locales/pt-BR.yml",
  },
  properties: {
    dir: "src/main/resources",
    files: { "src/main/resources/messages.properties": "# the first screen\nhello = Hello\n", "src/main/resources/messages_vi.properties": "hello : Chào\n", "src/main/resources/application.properties": "port=80\n" },
    fresh: "src/main/resources/messages_pt_BR.properties",
  },
  resx: { dir: "Resources", files: { "Resources/Strings.resx": resx("Hello"), "Resources/Strings.vi.resx": resx("Chào") }, fresh: "Resources/Strings.pt-BR.resx" },
  "ios-stringsdict": {
    dir: ".",
    files: { "en.lproj/Localizable.stringsdict": stringsdict("%d file", "%d files"), "vi.lproj/Localizable.stringsdict": stringsdict("", "%d tệp") },
    fresh: "pt-BR.lproj/Localizable.stringsdict",
    text: COUNTED,
    change: ["{n, plural, other {%d tập tin}}", "%d tệp", "%d tập tin"],
  },
  "compose-xml": { dir: COMPOSE, files: { [`${COMPOSE}/values/strings.xml`]: xml("Hello"), [`${COMPOSE}/values-vi/strings.xml`]: xml("Chào") }, fresh: `${COMPOSE}/values-pt-rBR/strings.xml` },
  "apple-xliff": {
    dir: ".",
    files: { "en.xcloc/Localized Contents/en.xliff": xcodeXliff("en", "Hello"), "vi.xcloc/Localized Contents/vi.xliff": xcodeXliff("vi", "Chào") },
    fresh: "pt-BR.xliff",
  },
};

for (const [format, { dir, files, fresh, text = TEXT, change = ["Xin chào", "Chào", "Xin chào"] }] of Object.entries(FOLDERS)) {
  test(`${format}: push and pull go through the folders of its tools`, async () => {
    const p = await project(`cli-${format}`, ["vi", "pt-BR"]);
    const app = folder(p, files);
    const link = await app.works("init", "--project", p.slug, "--format", format);
    assert.deepEqual([link.format, link.dir], [format, dir]);

    const [en, vi] = Object.keys(files);
    const pushed = await app.works("push");
    assert.deepEqual(pushed.results.map((r) => [r.language, r.file, r.format, r.inserted]), [["en", join(en), format, 1], ["vi", join(vi), format, 1]]);
    assert.deepEqual([await p.texts("en"), await p.texts("vi")], [{ hello: text.en }, { hello: text.vi }]);

    // nothing differs, so nothing is written, and a language without texts gets no file
    const same = await app.works("pull");
    assert.deepEqual(same.written.map((w) => [w.language, w.changed]), [["en", false], ["vi", false]]);
    assert.ok(!app.has(fresh));

    const [icu, was, now] = change;
    await p.set("vi", { hello: icu });
    await p.set("pt-BR", { hello: text["pt-BR"] });
    const pulled = await app.works("pull");
    assert.deepEqual(pulled.written.map((w) => [w.language, w.file, w.changed]).sort(), [["en", join(en), false], ["pt-BR", join(fresh), true], ["vi", join(vi), true]]);
    assert.equal(app.read(en), files[en]);
    assert.equal(app.read(vi), files[vi].replace(was, now));

    // the new file is one that a push takes
    const again = await app.works("push");
    assert.deepEqual(again.results.map((r) => [r.language, r.unchanged]).sort(), [["en", 1], ["pt-BR", 1], ["vi", 1]]);

    // one file by its name, whose language the name or the folder tells
    const [one] = (await app.works("push", "--file", vi)).results;
    assert.deepEqual([one.language, one.format], ["vi", format]);
    assert.deepEqual((await app.works("pull", "--file", vi)).written.map((w) => [w.language, w.changed]), [["vi", false]]);
    assert.deepEqual((await app.works("push", "--lang", "vi")).results.map((r) => r.language), ["vi"]);
  });
}

test("csv and xlsx: one file for every language, or the .csv files for each that are there", async () => {
  const p = await project("cli-tables", ["vi", "de"]);
  await p.set("en", { hello: "Hello", bye: "Bye" });
  await p.set("vi", { hello: "Chào" });
  for (const format of ["csv", "xlsx"]) {
    const app = folder(p, {});
    assert.equal((await app.works("init", "--project", p.slug, "--format", format)).dir, "locales");
    const file = join("locales", `translations.${format}`);
    assert.deepEqual((await app.works("pull")).written.map((w) => [w.language, w.file, w.changed]), [[null, file, true]]);
    const before = app.bytes(file);
    assert.equal((await app.works("pull")).written[0].changed, false);
    const pushed = await app.works("push");
    assert.deepEqual(pushed.results.map((r) => [r.language, r.format, r.unchanged, r.left_out?.length ?? 0]), [["en", format, 2, 0], ["de", format, 0, 2], ["vi", format, 1, 1]]);
    assert.deepEqual((await app.works("push", "--lang", "vi")).results.map((r) => r.language), ["vi"]);

    await p.set("de", { hello: "Hallo" });
    await app.works("pull", "--lang", "de");
    assert.notDeepEqual(app.bytes(file), before);
    assert.equal((await app.works("push", "--file", file, "--lang", "de")).results[0].unchanged, 1);
    await p.set("de", { hello: "" });
  }

  // columns that somebody else keeps in the file stay as they are, and a language the project lacks stops the push
  const app = folder(p, { "locales/translations.csv": 'key;en;vi;status\n"hello";Hello;Cũ;done\nbye;Bye;;\n' });
  await app.works("pull", "--format", "csv", "--lang", "vi,en");
  assert.equal(app.read("locales/translations.csv"), 'key;en;vi;status\n"hello";Hello;Chào;done\nbye;Bye;;\n');
  app.write("locales/translations.csv", "key,en,fr\nhello,Hello,Salut\n");
  const lacks = await app.fails(1, "push", "--format", "csv");
  assert.deepEqual([lacks.code, lacks.message.endsWith("languages add fr")], ["unknown_language", true], lacks.message);
  assert.equal((await app.works("push", "--format", "csv", "--lang", "en")).results.length, 1);
  app.write("sheet.csv", "key,text\nhello,Hello\n");
  assert.match((await app.fails(2, "push", "--file", "sheet.csv")).message, /names no language in its first row; pass --lang/);

  // as every version before had them
  const each = folder(p, { "locales/en.csv": "key,text\nhello,Hello\n" });
  await each.works("push", "--format", "csv");
  await each.works("pull", "--format", "csv");
  assert.deepEqual([each.read("locales/vi.csv"), each.has("locales/translations.csv")], ["key,text\nhello,Chào\n", false]);
  await each.works("pull", "--format", "csv", "--file", "out.csv", "--lang", "vi");
  assert.equal(each.read("out.csv"), "key,text\nhello,Chào\n");

  // a key that may only write cannot ask which languages a file has
  const { key } = await post(`/v1/projects/${p.slug}/api-keys`, { name: "writer", scopes: "write" });
  const writer = folder({ slug: p.slug, key }, { "locales/translations.csv": "key,en,vi\nhello,Hello,Chào\n" });
  assert.match((await writer.fails(1, "push", "--format", "csv")).message, /name them with --lang/);
  assert.deepEqual((await writer.works("push", "--format", "csv", "--lang", "en,vi")).results.map((r) => r.unchanged), [1, 1]);
});

test("i18next: files that were pushed as JSON before stay the same with every pull, and take an edit", async () => {
  const p = await project("cli-i18next-later");
  const file = (one, other) => `{\n  "files_one": "{{count}} ${one}",\n  "files_other": "{{count}} ${other}",\n  "hi": "Hi"\n}\n`;
  const app = folder(p, { "locales/en.json": file("file", "files"), "locales/vi.json": '{\n  "files_other": "{{count}} tệp",\n  "hi": "Chào"\n}\n' });
  await app.works("push", "--format", "json");
  await app.works("push", "--format", "i18next");
  assert.deepEqual(Object.keys(await p.texts("en")), ["files", "files_one", "files_other", "hi"]);
  for (let time = 0; time < 3; time++) await app.works("pull", "--format", "i18next");
  assert.deepEqual([app.read("locales/en.json"), app.read("locales/vi.json")], [file("file", "files"), '{\n  "files_other": "{{count}} tệp",\n  "hi": "Chào"\n}\n']);
  assert.match((await app.run("pull", "--format", "i18next")).stdout, /files_one.*form of the plural files/);
  await p.set("en", { files: "{count, plural, one {{count} file} other {{count} documents}}" });
  await app.works("pull", "--format", "i18next");
  assert.equal(app.read("locales/en.json"), file("file", "documents"));
});

test("i18next: a translation keeps its texts where only the base language was pushed as i18next, and goes with the old strings", async () => {
  const p = await project("cli-i18next-half");
  const file = (one, other, hi) => `{\n  "files_one": "{{count}} ${one}",\n  "files_other": "{{count}} ${other}",\n  "hi": "${hi}"\n}\n`;
  const app = folder(p, { "locales/en.json": file("file", "files", "Hi"), "locales/vi.json": file("tệp", "tệp", "Chào") });
  await app.works("push", "--format", "json");
  await app.works("push", "--format", "i18next", "--lang", "en");
  await app.works("pull", "--format", "i18next");
  assert.equal(app.read("locales/vi.json"), file("tệp", "tệp", "Chào"));
  await app.works("push", "--format", "i18next");
  for (const key of ["files_one", "files_other"]) await p.remove(key);
  for (let time = 0; time < 2; time++) await app.works("pull", "--format", "i18next");
  assert.deepEqual([Object.keys(JSON.parse(app.read("locales/en.json"))), JSON.parse(app.read("locales/vi.json")).files_other], [["files_one", "files_other", "hi"], "{{count}} tệp"]);
});

test("i18next: one form alone is the plural that the project has", async () => {
  const p = await project("cli-i18next-alone");
  const app = folder(p, { "locales/en.json": '{\n  "item_one": "An item",\n  "item_other": "Items",\n  "item_title": "Title"\n}\n', "locales/vi.json": '{\n  "item_other": "Mục",\n  "item_title": "Tiêu đề"\n}\n' });
  await app.works("push", "--format", "i18next");
  assert.deepEqual(await p.texts("vi"), { item: "{count, plural, other {Mục}}", item_title: "Tiêu đề" });
  // and the text that says the same stays as somebody wrote it
  await p.set("vi", { item: "Mục" });
  await app.works("pull", "--format", "i18next");
  const { results } = await app.works("push", "--format", "i18next");
  assert.deepEqual([results.map((r) => r.created_keys + r.updated), (await p.texts("vi")).item], [[0, 0], "Mục"]);
  assert.equal(JSON.parse(app.read("locales/vi.json")).item_other, "Mục");
});

test("i18next: a select and an ordinal are no plural that one form alone could belong to", async () => {
  const p = await project("cli-i18next-select");
  const [title, day] = ["{gender, select, male {Mr} other {Mx}}", "{count, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}"];
  await p.set("en", { title, day });
  const data = '{\n  "title_male": "Mr",\n  "title_other": "Mx",\n  "day_other": "Another day"\n}\n';
  const app = folder(p, { "locales/en.json": data });
  await app.works("push", "--format", "i18next", "--lang", "en");
  assert.deepEqual(await p.texts("en"), { title, day, title_male: "Mr", title_other: "Mx", day_other: "Another day" });
});

test("i18next: a pull of a part takes no plural out of the files once the old strings are deleted", async () => {
  const p = await project("cli-i18next-part");
  const file = (one, other, hi) => `{\n  "files_one": "{{count}} ${one}",\n  "files_other": "{{count}} ${other}",\n  "hi": "${hi}"\n}\n`;
  const [en, vi] = [file("file", "files", "Hi"), file("tệp", "tệp", "Chào")];
  const app = folder(p, { "locales/en.json": en, "locales/vi.json": vi });
  for (const format of ["json", "i18next"]) await app.works("push", "--format", format);
  for (const key of ["files_one", "files_other"]) await p.remove(key);
  await api(`/v1/projects/${p.slug}/keys/hi`, { method: "PATCH", body: { tags: ["app"] } });
  for (const only of [["--tag", "app"], []]) {
    await app.works("pull", "--format", "i18next", ...only);
    assert.deepEqual([app.read("locales/en.json"), app.read("locales/vi.json")], [en, vi]);
  }
});

test("i18next: the files of other namespaces, and one file for each language", async () => {
  const p = await project("cli-i18next-names");
  // the name that i18next itself gives a namespace when the app names none
  const app = folder(p, { "public/locales/en/translation.json": '{ "hi": "Hi {{name}}" }', "public/locales/en/shop.json": '{ "cart_one": "{{count}} item", "cart_other": "{{count}} items" }' });
  assert.equal((await app.works("push", "--format", "i18next")).results[0].file, join("public/locales/en/translation.json"));
  await app.works("push", "--format", "i18next", "--namespace", "shop");
  assert.deepEqual([await p.texts("en"), await p.texts("en", "shop")], [{ hi: "Hi {name}" }, { cart: "{count, plural, one {{count} item} other {{count} items}}" }]);
  await p.set("vi", { hi: "Chào {name}" });
  await p.set("vi", { cart: "{count, plural, other {{count} món}}" }, "shop");
  await app.works("pull", "--format", "i18next");
  await app.works("pull", "--format", "i18next", "--namespace", "shop");
  assert.deepEqual(JSON.parse(app.read("public/locales/vi/translation.json")), { hi: "Chào {{name}}" });
  assert.deepEqual(JSON.parse(app.read("public/locales/vi/shop.json")), { cart_other: "{{count}} món" });
  assert.match((await app.fails(2, "push", "--format", "i18next", "--namespace", "blog")).message, /reads public\/locales\/en\/blog\.json/);

  const flat = folder(p, { "locales/en.json": '{ "hi": "Hi {{name}}" }', "locales/notes.json": "{}" });
  assert.equal((await flat.works("init", "--project", p.slug, "--format", "i18next")).dir, "locales");
  assert.deepEqual((await flat.works("push")).results.map((r) => r.file), [join("locales/en.json")]);
  await flat.works("pull");
  assert.deepEqual(JSON.parse(flat.read("locales/vi.json")), { hi: "Chào {{name}}" });
});

test("the format of a file: its extension, the link, and then what is in it", async () => {
  const p = await project("cli-detects");
  const app = folder(p, {
    "a/vi.yml": "vi:\n  a: Một\n",
    "a/vi.yaml": "b.c: Hai\n",
    "a/messages_vi.properties": "c=Ba\n",
    "a/vi.xliff": xcodeXliff("vi", "Chào"),
    "a/vi.xlf": sample("generic.xlf"),
    "a/values-vi/strings.xml": '<resources><string name="d">It\'s</string></resources>',
    "a/values-vi-rVN/strings.xml": '<resources><string name="d">It\\\'s</string></resources>',
    "a/vi.json": '{ "hi_one": "{{count}} a", "hi_other": "{{count}} b" }',
  });
  const formatOf = async (file, ...more) => (await app.works("push", "--file", file, "--lang", "vi", "--dry-run", ...more)).results[0].format;
  const told = {
    "a/vi.yml": "rails-yaml",
    "a/vi.yaml": "flat-yaml",
    "a/messages_vi.properties": "properties",
    "a/vi.xliff": "apple-xliff",
    "a/vi.xlf": "xliff",
    "a/values-vi/strings.xml": "compose-xml",
    "a/values-vi-rVN/strings.xml": "android-xml",
  };
  for (const [file, format] of Object.entries(told)) assert.equal(await formatOf(file), format, file);
  assert.equal(await formatOf("a/vi.yaml", "--format", "yaml"), "yaml");

  // JSON stays JSON, as projects have such files under the names they have there, and a note says what else it can be
  const json = await app.run("push", "--file", "a/vi.json", "--dry-run");
  assert.match(json.stderr, /^note: a\/vi\.json looks like a file of i18next\./m);
  assert.match(json.stderr, /use --format i18next$/m);
  assert.match(json.stdout, /^vi: 2 entries/m);
  assert.doesNotMatch((await app.run("push", "--file", "a/vi.json", "--dry-run", "--format", "json")).stderr, /i18next/);
  await app.works("init", "--project", p.slug, "--format", "i18next", "--dir", "a");
  assert.equal(await formatOf("a/vi.json"), "i18next");
  await app.works("init", "--project", p.slug, "--format", "xliff");
  assert.equal(await formatOf("a/vi.xliff"), "xliff");

  const { message } = await app.fails(2, "init", "--project", p.slug, "--format", "toml");
  assert.ok(message.startsWith("unknown format 'toml' (json, flat-json, csv,") && message.includes("apple-xliff"), message);
  assert.match((await app.fails(2, "push", "--format", "toml")).message, /^unknown format 'toml'/);
});

test("only a name that is a language tells one, not a word at the end of another name", async () => {
  const p = await project("cli-names", ["id", "it", "pt-BR"]);
  const app = folder(p, {
    "locales/en.json": '{"a":"A"}',
    "locales/id.json": '{"a":"Satu"}',
    "locales/pt_BR.json": '{"a":"Um"}',
    "locales/zh_CN.json": '{"a":"一"}',
    "locales/product-id.json": "{}",
    "locales/user_id.json": "{}",
    "locales/got-it.json": "{}",
    "locales/yes-or-no.json": "{}",
    "locales/faq.json": "{}",
    "locales/new.json": "{}",
    "lib/l10n/app_id.arb": '{"b":"Dua"}',
    "src/main/resources/messages.properties": "c=C\n",
    "src/main/resources/messages_id.properties": "c=Tiga\n",
    "src/main/resources/user_id.properties": "c=No\n",
    "src/main/resources/application_dev.properties": "c=No\n",
  });
  const pushed = await app.run("push");
  assert.equal(pushed.status, 0, pushed.stderr);
  assert.deepEqual(pushed.stdout.match(/^[\w-]+(?=:)/gm), ["en", "id", "pt-BR"]);
  // what may be a language that the project lacks is said, and stops nothing
  assert.equal(
    pushed.stderr,
    [
      "note: locales/faq.json is left alone, as 'cli-names' has no language faq",
      "note: locales/got-it.json is left alone, as 'cli-names' has no language got-it",
      "note: locales/new.json is left alone, as 'cli-names' has no language new",
      "note: locales/yes-or-no.json is left alone, as 'cli-names' has no language yes-or-no",
      "note: locales/zh_CN.json is left alone, as 'cli-names' has no language zh-CN. Add it with: locodeck languages add zh-CN",
      "",
    ].join("\n"),
  );
  assert.deepEqual(await p.texts("pt-BR"), { a: "Um" });
  await app.works("pull");
  assert.ok(!app.has("locales/pt-BR.json"), "the file that is there is the one of its language");

  for (const name of ["product-id", "user_id", "got-it", "yes-or-no", "faq", "new"]) assert.match((await app.fails(2, "push", "--file", `locales/${name}.json`)).message, /cannot detect language from filename; pass --lang/, name);
  assert.deepEqual((await app.works("push", "--file", "lib/l10n/app_id.arb")).results.map((r) => r.language), ["id"]);
  assert.deepEqual((await app.works("push", "--format", "properties")).results.map((r) => [r.language, r.file]), [
    ["en", join("src/main/resources/messages.properties")],
    ["id", join("src/main/resources/messages_id.properties")],
  ]);
  assert.match((await app.fails(2, "push", "--file", "src/main/resources/user_id.properties")).message, /no language found/);
  // one that is written as languages are stops the push, with the command that adds it
  app.write("locales/fr-CA.json", "{}");
  assert.match((await app.fails(1, "push", "--format", "json")).message, /not in project 'cli-names': fr-CA\. Add it first: locodeck languages add fr-CA$/);
});

test("--lang without --file takes the files of these languages alone, in every format", async () => {
  const p = await project("cli-lang", ["vi", "de"]);
  const app = folder(p, { "locales/en.json": '{"a":"A"}', "locales/vi.json": '{"a":"Á"}', "locales/de.json": '{"a":"Ä"}', "locales/en.yaml": "b: B", "locales/vi.yaml": "b: Bê" });
  assert.deepEqual((await app.works("push", "--format", "json", "--lang", "en")).results.map((r) => r.language), ["en"]);
  assert.deepEqual([await p.texts("en"), await p.texts("vi")], [{ a: "A" }, {}]);
  assert.deepEqual((await app.works("push", "--format", "json", "--lang", "vi,en")).results.map((r) => r.language), ["en", "vi"]);
  assert.deepEqual((await app.works("push", "--format", "yaml", "--lang", "VI")).results.map((r) => r.language), ["vi"]);
  assert.deepEqual(await p.texts("de"), {});
  assert.match((await app.fails(2, "push", "--format", "json", "--lang", "fr")).message, /^no file for fr in 'locales'$/);
  assert.match((await app.fails(2, "push", "--format", "json", "--prune", "--lang", "vi")).message, /which is not in this push/);
});

test("Java and .NET: another name than the usual one, and a file without a language beside that of the base", async () => {
  const p = await project("cli-bundles");
  const app = folder(p, {
    "Resources/AppResources.resx": resx("Hello"),
    "Resources/AppResources.vi.resx": resx("Chào"),
    "Resources/Images.resx": resx("Picture"),
    "src/main/resources/messages.properties": "a=Hallo\n",
    "src/main/resources/messages_en.properties": "a=A\n",
  });
  assert.deepEqual((await app.works("push", "--format", "resx")).results.map((r) => r.file), [join("Resources/AppResources.resx"), join("Resources/AppResources.vi.resx")]);
  await app.works("push", "--file", "Resources/AppResources.vi.resx");
  const both = await app.run("push", "--format", "properties");
  assert.match(both.stderr, /^note: src\/main\/resources\/messages\.properties is left alone, as src\/main\/resources\/messages_en\.properties has en/m);
  assert.deepEqual((await p.texts("en")).a, "A");
  await app.works("pull", "--format", "properties");
  assert.equal(app.read("src/main/resources/messages.properties"), "a=Hallo\n");
});

test("a large file of a new format goes up part by part, and answers as one", async () => {
  const p = await project("cli-large", ["vi"]);
  const many = Object.fromEntries(Array.from({ length: 4100 }, (_, i) => [`k${i}`, `Text ${i}`]));
  await p.set("en", { old: "Old" });
  const rows = Object.entries(many);
  const app = folder(p, { "locales/en.yaml": `${rows.map(([key, text]) => `${key}: ${text}`).join("\n")}\nnumber: 5\n` });
  const pushed = await app.run("push", "--format", "yaml", "--prune", "--force", "--json");
  assert.equal(pushed.status, 0, pushed.stdout);
  assert.equal(pushed.stderr, "note: locales/en.yaml has more than 2000 strings, so it goes up in 3 parts\n");
  const { results: [one], pruned_keys: pruned } = JSON.parse(pushed.stdout);
  assert.deepEqual([one.total_entries, one.created_keys, one.inserted, one.left_out.map((l) => l.key), pruned], [4100, 4100, 4100, ["number"], ["old"]]);
  assert.ok(!("next_offset" in one));
  assert.deepEqual(await p.texts("en"), many);
  const seen = await app.works("push", "--format", "yaml", "--dry-run");
  assert.deepEqual([seen.results[0].created_keys, seen.results[0].unchanged], [0, 4100]);

  // the languages of a table each go up in parts
  app.write("locales/translations.csv", `key,en,vi\n${rows.map(([key, text]) => `${key},${text},Chữ ${text}`).join("\n")}\n`);
  const table = await app.works("push", "--format", "csv");
  assert.deepEqual(table.results.map((r) => [r.language, r.total_entries, r.unchanged, r.inserted]), [["en", 4100, 4100, 0], ["vi", 4100, 0, 4100]]);
});

// An instance of this version, which answers what `answers` has for a method and the end of a path.
async function instance(version, answers = {}) {
  const asked = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const { pathname, searchParams } = new URL(req.url, "http://instance");
    const name = `${req.method} ${pathname.split("/").at(-1)}`;
    asked.push([name, body ? JSON.parse(body) : Object.fromEntries(searchParams)]);
    const answer = { "GET health": { ok: true, version }, "GET languages": { data: [{ tag: "en", is_base: true }, { tag: "vi" }] }, ...answers }[name] ?? {};
    res.setHeader("content-type", typeof answer === "string" ? "text/plain" : "application/json");
    res.end(typeof answer === "string" ? answer : JSON.stringify(answer));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { asked, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
const STRANGER = { slug: "elsewhere", key: "a-test-key" };

test("a new format on an older instance ends with the version it needs, before anything is sent", async () => {
  const older = await instance("0.9.0");
  try {
    const files = { ...FOLDERS.yaml.files, "locales/translations.csv": "key,en,vi\na,A,Á\n", "table.csv": "key,vi\na,Á\n", "table.xlsx": sample("table.xlsx") };
    const app = folder(STRANGER, files, older.base);
    for (const [args, what] of [
      [["push", "--format", "yaml"], "push with --format yaml"],
      [["pull", "--format", "resx"], "pull with --format resx"],
      [["init", "--project", "elsewhere", "--format", "i18next"], "init with --format i18next"],
      [["push", "--file", "table.xlsx", "--lang", "vi"], "push with --format xlsx"],
      [["push", "--file", "table.csv", "--lang", "vi"], "a CSV file with other columns than key,text (table.csv)"],
      [["push", "--format", "csv"], "push with --format csv"],
    ]) {
      const error = await app.fails(1, ...args);
      assert.equal(error.code, "instance_outdated", args.join(" "));
      assert.equal(error.message, `${what} needs locodeck 0.10.0 or newer, and ${older.base} runs 0.9.0: update the instance first`);
    }
    assert.deepEqual(older.asked.filter(([name]) => name.startsWith("POST")), [], "nothing was sent");
    assert.ok(!app.has(".locodeck.json"));
  } finally {
    older.close();
  }
});

test("the formats of before go to an older instance and come from it as they did", async () => {
  const counts = { language: "en", namespace: "default", total_entries: 1, created_keys: 0, inserted: 0, updated: 1, unchanged: 0 };
  const older = await instance("0.9.0", { "POST import": counts, "GET export": "key,text\na,A\n" });
  try {
    const files = { "locales/en.csv": "key,text\na,A\n", "vi.xliff": xcodeXliff("vi", "Chào"), "values/strings.xml": '<resources><string name="d">It\'s</string></resources>' };
    const app = folder(STRANGER, files, older.base);
    assert.equal((await app.works("push", "--format", "csv")).results[0].updated, 1);
    assert.deepEqual(older.asked.at(-1), ["POST import", { language: "en", format: "csv", namespace: "default", data: "key,text\na,A\n" }]);
    // what Xcode exports went in as any XLIFF, and strings.xml was always one of Android
    await app.works("push", "--file", "vi.xliff");
    assert.equal(older.asked.at(-1)[1].format, "xliff");
    await app.works("push", "--file", "values/strings.xml");
    assert.equal(older.asked.at(-1)[1].format, "android-xml");

    // it writes new files, one for each language, as it cannot write into those that are there
    older.asked.length = 0;
    const pulled = await app.works("pull", "--format", "csv");
    assert.deepEqual(pulled.written, [{ language: "en", file: join("locales/en.csv"), bytes: 13 }, { language: "vi", file: join("locales/vi.csv"), bytes: 13 }]);
    assert.deepEqual(older.asked.map(([name]) => name), ["GET health", "GET languages", "GET export", "GET export"]);
    assert.deepEqual(older.asked.at(-1)[1], { language: "vi", format: "csv", namespace: "default" });
  } finally {
    older.close();
  }
});

test("a pull into files of the first formats changes only what differs, and leaves strings of the app alone", async () => {
  const p = await project("cli-in-place");
  await p.set("en", { "nav.home": "Home", b: "B" });
  await p.set("vi", { "nav.home": "Trang chủ", b: "Bê" });
  const unit = (id, source, target) => `<trans-unit id="${id}"><source>${source}</source><target>${target}</target></trans-unit>\n`;
  const files = {
    json: ["locales/vi.json", '{\n\t"b": "Bê",\n\t"nav": { "home": "Cũ" },\n\t"own": "Riêng"\n}'],
    "flat-json": ["locales/vi.json", '{"nav.home":"Cũ","b":"Bê","own":"Riêng"}\n'],
    csv: ["locales/vi.csv", "\uFEFFkey,text\r\nown,Riêng\r\nnav.home,Cũ\r\nb,Bê\r\n"],
    po: ["locales/vi.po", '# Người dịch\nmsgid ""\nmsgstr ""\n"Language: vi\\n"\n\n# nút đầu\nmsgid "nav.home"\nmsgstr "Cũ"\n\nmsgid "b"\nmsgstr "Bê"\n\nmsgid "own"\nmsgstr "Riêng"\n'],
    xliff: ["locales/vi.xliff", `<xliff version="1.2"><file source-language="en" target-language="vi" original="x"><body>\n<!-- nút đầu -->\n${unit("nav.home", "Home", "Cũ")}${unit("b", "B", "Bê")}${unit("own", "Own", "Riêng")}</body></file></xliff>\n`],
  };
  for (const [format, [name, data]] of Object.entries(files)) {
    const app = folder(p, { [name]: data });
    const pulled = await app.works("pull", "--format", format, "--lang", "vi");
    assert.deepEqual(pulled.written.map((w) => [w.language, w.file, w.changed]), [["vi", join(name), true]], format);
    assert.equal(app.read(name), data.replace("Cũ", "Trang chủ"), format);
    assert.match((await app.run("pull", "--format", format, "--lang", "vi")).stdout, / is up to date$/m);
  }
  // what was deleted in the project goes from every file, so the next push does not bring it back
  const app = folder(p, { "locales/en.json": '{\n  "b": "B",\n  "nav": {\n    "home": "Home"\n  },\n  "own": "Own"\n}\n', "locales/vi.json": '{\n  "nav": {\n    "home": "Trang chủ"\n  },\n  "b": "Bê"\n}\n' });
  await p.remove("b");
  await app.works("pull");
  assert.deepEqual([app.read("locales/en.json"), app.read("locales/vi.json")], ['{\n  "nav": {\n    "home": "Home"\n  },\n  "own": "Own"\n}\n', '{\n  "nav": {\n    "home": "Trang chủ"\n  }\n}\n']);
  await app.works("push");
  await app.works("pull", "--dir", "fresh");
  assert.deepEqual(JSON.parse(app.read("fresh/en.json")), { nav: { home: "Home" }, own: "Own" });
  // these always got a file for each language, also one without a text yet
  const empty = folder(await project("cli-empty"), {});
  await empty.works("pull");
  assert.equal(empty.read("locales/vi.json"), "{}\n");
  const latin = folder(p, { "locales/vi.csv": Buffer.from("key,text\nb,Caf\u00e9\n", "latin1") });
  assert.equal((await latin.fails(1, "pull", "--format", "csv")).code, "encoding");
});
