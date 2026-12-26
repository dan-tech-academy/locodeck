// Every file format through the import and export routes: a sample goes into a project and comes back, and the
// fields of a request that are about files: file_name, offset, several languages, base64, length limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileFormat } from "../worker/formats/index.ts";
import { SAMPLES, sample } from "./file-samples.mjs";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
let token = "";

async function api(path, { method = "GET", body, raw = body === undefined ? undefined : JSON.stringify(body), as = token } = {}) {
  const headers = { ...(as ? { authorization: `Bearer ${as}` } : {}), ...(raw === undefined ? {} : { "content-type": "application/json" }) };
  const res = await fetch(BASE + path, { method, headers, body: raw });
  const bytes = Buffer.from(await res.arrayBuffer());
  const text = bytes.toString("utf8");
  const isJson = res.headers.get("content-type")?.startsWith("application/json");
  return { status: res.status, headers: res.headers, bytes, text, body: isJson ? JSON.parse(text) : text };
}
async function ok(path, options) {
  const res = await api(path, options);
  assert.ok(res.status < 300, `${path}: ${res.status} ${res.text.slice(0, 500)}`);
  return res.body;
}

async function project(slug, others = []) {
  const at = `/v1/projects/${slug}`;
  await ok("/v1/projects", { method: "POST", body: { name: slug, slug, base_language: "en" } });
  for (const tag of others) await ok(`${at}/languages`, { method: "POST", body: { tag } });
  const rows = async (language) => {
    const all = [];
    for (let cursor = ""; cursor !== null; ) {
      const page = await ok(`${at}/translations?language=${language}&limit=200${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      all.push(...page.data);
      cursor = page.next_cursor ?? null;
    }
    return all;
  };
  return {
    at,
    rows,
    load: (body, as) => ok(`${at}/import`, { method: "POST", body, as }),
    refused: async (path, body) => {
      const { status, body: answer } = await api(`${at}/${path}`, { method: "POST", body });
      return [status, answer.error?.code, answer.error?.details, answer.error?.message];
    },
    write: (body, as) => ok(`${at}/export`, { method: "POST", body, as }),
    // the texts of a language by key, without the strings that have none
    texts: (language) => ok(`${at}/export?language=${language}&format=flat-json`),
    set: (language, texts) => ok(`${at}/import`, { method: "POST", body: { language, format: "flat-json", data: texts } }),
  };
}
const filled = (texts) => Object.fromEntries(Object.entries(texts).filter(([, text]) => text));

test("setup: a user", async () => {
  const signup = await api("/v1/auth/signup", { method: "POST", as: null, body: { email: "format-routes@example.com", password: "password123", name: "Formats" } });
  assert.equal(signup.status, 201);
  token = signup.body.token;
});

for (const [id, { file, language = "en", texts, notes = {}, reasons = {}, change }] of Object.entries(SAMPLES)) {
  test(`${id}: a file goes into a project by its name and comes back as it was`, async () => {
    const data = id === "xlsx" ? sample(file).toString("base64") : sample(file);
    const p = await project(`format-${id}`, language === "en" ? [] : [language]);
    if (language !== "en") await p.set("en", filled(texts));

    // the name with a folder, as a file dropped with its folder has one
    const named = await p.load({ language, file_name: `app/${file}`, data });
    assert.equal(named.format, id);
    assert.equal(named.total_entries, Object.keys(texts).length);
    assert.deepEqual((named.left_out ?? []).map(({ key }) => key).sort(), Object.keys(reasons).sort());
    for (const left of named.left_out ?? []) assert.deepEqual([left.language, reasons[left.key].test(left.reason)], [language, true], left.reason);
    assert.deepEqual(await p.texts(language), filled(texts));
    const described = Object.fromEntries((await p.rows(language)).filter((row) => row.description).map((row) => [row.key, row.description]));
    assert.deepEqual(described, notes);
    const again = await p.load({ language, format: id, data });
    assert.deepEqual([again.unchanged, again.created_keys, again.updated], [Object.keys(texts).length, 0, 0]);

    // into the file it came from
    const back = await p.write({ language, format: id, data });
    assert.deepEqual([back.format, back.language, back.namespace, back.encoding], [id, language, null, id === "xlsx" ? "base64" : "text"]);
    assert.deepEqual([back.total_entries, back.left_out], [Object.keys(filled(texts)).length, []]);
    assert.equal(back.data, data);

    // a new file, whose texts another project takes
    const res = await api(`${p.at}/export?language=${language}&format=${id}&download=1`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition"), new RegExp(`^attachment; filename="format-${id}-${language}\\.[a-z]+"$`));
    const other = await project(`format-${id}-new`, language === "en" ? [] : [language]);
    const fresh = await other.load({ language, format: id, data: id === "xlsx" ? res.bytes.toString("base64") : res.text });
    assert.deepEqual(fresh.left_out ?? [], []);
    assert.deepEqual(await other.texts(language), filled(texts));

    if (!change) return;
    const [key, to, was, now] = change;
    await p.set(language, { [key]: to });
    const changed = await p.write({ language, format: id, data });
    assert.equal(changed.data, data.replace(was, () => now));
    assert.deepEqual(changed.left_out, []);
  });
}

test("a file name that tells nothing is refused, and a format that is named counts", async () => {
  const p = await project("format-names");
  for (const body of [{ file_name: "texts.doc", data: "a" }, { file_name: "vi", data: "a" }, { data: "a" }]) {
    const [status, code, details] = await p.refused("import", { language: "en", ...body });
    assert.deepEqual([status, code, details], [400, "validation", { field: "format" }], JSON.stringify(body));
  }
  // JSON as an object, which only has its content to go by
  assert.equal((await p.load({ language: "en", file_name: "en.json", data: { hi: "Hi {{name}}" } })).format, "i18next");
  assert.deepEqual(await p.texts("en"), { hi: "Hi {name}" });
  const named = await p.load({ language: "en", file_name: "en.json", format: "json", data: { nav: { hi: "Hi" } } });
  assert.deepEqual([named.format, named.created_keys], ["json", 1]);
  assert.equal((await p.load({ language: "en", file_name: "config/locales/en.yml", data: "en:\n  a: A\n" })).format, "rails-yaml");
  assert.equal((await p.load({ language: "en", file_name: "src/commonMain/composeResources/values/strings.xml", data: "<resources><string name=\"b\">B</string></resources>" })).format, "compose-xml");
});

test("an import goes on from an offset, and a file with too many strings is refused without one", async () => {
  const p = await project("format-offset");
  const many = Object.fromEntries(Array.from({ length: 4100 }, (_, i) => [`k${i}`, `Text ${i}`]));
  const data = `${Object.entries(many).map(([key, text]) => `${key}: ${text}`).join("\n")}\nnumber: 5\n`;
  const [status, , , message] = await p.refused("import", { language: "en", format: "yaml", data });
  assert.deepEqual([status, /max 2000.*offset/.test(message)], [400, true], message);
  assert.deepEqual(await p.rows("en"), []);

  // a dry run counts each part, and names what the whole file has and has not
  await p.set("en", { k0: "Before", old: "Old" });
  const seen = await p.load({ language: "en", format: "yaml", data, offset: 0, dry_run: true });
  assert.deepEqual([seen.total_entries, seen.next_offset, seen.created_keys, seen.updated, seen.new_keys.length, seen.absent_keys], [4100, 2000, 1999, 1, 1999, ["old"]]);

  // what is written goes in smaller parts, so that others get their turn at the database
  const parts = [];
  for (let offset = 0; offset !== null; offset = parts.at(-1).next_offset) parts.push(await p.load({ language: "en", format: "yaml", data, offset }));
  assert.deepEqual(
    parts.map((part) => [part.total_entries, part.next_offset, part.created_keys, part.inserted, part.updated, part.left_out]),
    [
      [4100, 500, 499, 499, 1, [{ key: "number", language: "en", reason: parts[0].left_out[0].reason }]],
      ...Array.from({ length: 7 }, (_, i) => [4100, 1000 + 500 * i, 500, 500, 0, []]),
      [4100, null, 100, 100, 0, []],
    ],
  );
  assert.deepEqual(await p.texts("en"), { ...many, old: "Old" });
  const past = await p.load({ language: "en", format: "yaml", data, offset: 5000 });
  assert.deepEqual([past.next_offset, past.unchanged], [null, 0]);
  // a small file with an offset answers next_offset too, and one without never does
  assert.equal((await p.load({ language: "en", format: "json", data: { a: "A" }, offset: 0 })).next_offset, null);
  assert.ok(!("next_offset" in (await p.load({ language: "en", format: "json", data: { a: "A" } }))));
  for (const offset of [-1, 1.5, "0"]) {
    const bad = await p.refused("import", { language: "en", format: "json", data: { a: "A" }, offset });
    assert.deepEqual(bad.slice(0, 3), [400, "validation", { field: "offset" }]);
  }
});

test("a dry run names the languages of a file, before one is chosen and with one", async () => {
  const p = await project("format-languages", ["vi", "pt-BR"]);
  const csv = 'key,en,vi,pt_BR,fr\nhi,Hi,Chào,Olá,Salut\nbye,Bye,,Tchau,\n';
  const languages = [{ tag: "en", language: "en" }, { tag: "vi", language: "vi" }, { tag: "pt_BR", language: "pt-BR" }, { tag: "fr", language: null }];
  assert.deepEqual(await p.load({ file_name: "table.csv", data: csv, dry_run: true }), { dry_run: true, format: "csv", file_languages: languages, total_entries: 2 });
  assert.deepEqual(await p.rows("en"), []);
  const one = await p.load({ language: "vi", format: "csv", data: csv, dry_run: true });
  assert.deepEqual([one.file_languages, one.total_entries, one.new_keys, one.left_out], [languages, 1, ["hi"], [{ key: "bye", language: "vi", reason: "is not translated" }]]);

  const xlsx = await p.load({ file_name: "table.xlsx", data: sample("table.xlsx").toString("base64"), dry_run: true });
  assert.deepEqual([xlsx.format, xlsx.file_languages.slice(0, 2)], ["xlsx", languages.slice(0, 2)]);
  const catalog = await p.load({ file_name: "Localizable.xcstrings", data: sample("Localizable.xcstrings"), dry_run: true });
  assert.deepEqual([catalog.format, catalog.file_languages[0]], ["xcstrings", { tag: "en", language: "en" }]);
  assert.equal((await p.load({ language: "en", format: "arb", data: { hi: "Hi" }, dry_run: true })).file_languages, null);
  // the old kind of table says no language
  assert.deepEqual((await p.load({ format: "csv", data: "key,text\nhi,Hi\n", dry_run: true })).file_languages, []);

  // only a dry run goes without a language, and only for a file that can have several
  assert.deepEqual((await p.refused("import", { format: "csv", data: csv })).slice(0, 3), [400, "validation", { field: "language" }]);
  assert.deepEqual((await p.refused("import", { format: "yaml", data: "a: A", dry_run: true })).slice(0, 3), [400, "validation", { field: "language" }]);
  // it names what is in the project, which a key that may only write must not learn
  const { key } = await ok(`${p.at}/api-keys`, { method: "POST", body: { name: "writer", scopes: "write" } });
  assert.equal((await api(`${p.at}/import`, { method: "POST", as: key, body: { format: "csv", data: csv, dry_run: true } })).status, 403);
});

test("a file with every language, with some of them, and with one", async () => {
  const p = await project("format-several", ["vi", "de"]);
  await p.set("en", { hi: "Hi", bye: "Bye" });
  await p.set("vi", { hi: "Chào" });
  await p.set("de", { hi: "Hallo", bye: "Tschüss" });
  const get = async (query) => (await api(`${p.at}/export?format=csv${query}`)).text;
  assert.equal(await get("&language=vi"), "key,text\nhi,Chào\n");
  assert.equal(await get(""), "key,en,de,vi\nbye,Bye,Tschüss,\nhi,Hi,Hallo,Chào\n");
  assert.equal(await get("&language=vi,de"), "key,vi,de\nbye,,Tschüss\nhi,Chào,Hallo\n");
  assert.equal(await get("&language=vi&language=de"), await get("&language=vi,de"));

  const all = await p.write({ format: "csv" });
  assert.deepEqual([all.language, all.data], [null, await get("")]);
  const some = await p.write({ format: "csv", language: ["de", "vi"], data: 'key,vi,note\n"hi",Cũ,mine\n' });
  assert.deepEqual([some.language, some.data], [["de", "vi"], 'key,vi,note,de\n"hi",Chào,mine,Hallo\nbye,,,Tschüss\n']);
  // one tag stays key,text unless the file that is there says otherwise
  assert.equal((await p.write({ format: "csv", language: "vi" })).data, "key,text\nhi,Chào\n");
  assert.equal((await p.write({ format: "csv", language: "vi", data: "key,en,vi\nhi,Hi,Cũ\n" })).data, "key,en,vi\nhi,Hi,Chào\n");
  // a workbook has the same rows
  const book = await p.write({ format: "xlsx", language: ["en", "vi"] });
  assert.equal(book.encoding, "base64");
  const read = await p.load({ format: "xlsx", data: book.data, dry_run: true });
  assert.deepEqual(read.file_languages.map(({ tag }) => tag), ["en", "vi"]);
  const catalog = JSON.parse((await p.write({ format: "xcstrings", language: ["de"] })).data);
  assert.deepEqual(Object.keys(catalog.strings.hi.localizations).sort(), ["de", "en"]);

  for (const [format, language] of [["json", ["vi", "de"]], ["yaml", null], ["csv", []], ["csv", [1]], ["xlsx", ["vi", ""]]]) {
    assert.deepEqual((await p.refused("export", { format, ...(language ? { language } : {}) })).slice(0, 2), [400, "validation"], `${format} ${language}`);
  }
  assert.equal((await api(`${p.at}/export?format=json&language=vi,de`)).status, 400);
  assert.equal((await api(`${p.at}/export?format=csv&language=vi,fr`)).status, 404);
});

test("a string that has gone from the file of the base language goes from the others, in every format that has one each", async () => {
  const p = await project("format-source", ["vi"]);
  await p.set("en", { keep: "Keep" });
  await p.set("vi", { keep: "Giữ" });
  const files = {
    json: ['{\n  "keep": "Keep"\n}\n', '{\n  "keep": "Cũ",\n  "gone": "Bỏ"\n}\n', '{\n  "keep": "Giữ"\n}\n'],
    yaml: ["keep: Keep\n", "keep: Cũ # as said\ngone: Bỏ\n", "keep: Giữ # as said\n"],
    properties: ["keep=Keep\n", "keep=Cũ\ngone=Bỏ\n", "keep=Giữ\n"],
    po: ['msgid "keep"\nmsgstr "Keep"\n', 'msgid "gone"\nmsgstr "Bỏ"\n\nmsgid "keep"\nmsgstr "Cũ"\n', 'msgid "keep"\nmsgstr "Giữ"\n'],
  };
  for (const [format, [source, data, after]] of Object.entries(files)) {
    assert.equal((await p.write({ language: "vi", format, data, source })).data, after, format);
    // without it the string may be one that nobody has pushed yet
    assert.ok((await p.write({ language: "vi", format, data })).data.includes("Bỏ"), format);
  }
  assert.match((await p.refused("export", { language: "vi", format: "yaml", data: "a: A", source: "a: [" }))[3], /source, the file of the base language/);
});

test("a string that was deleted in the project leaves every file, also that of the base language, but for phone apps", async () => {
  const p = await project("format-deleted", ["vi"]);
  await p.set("en", { a: "A", old: "Old", z: "Z" });
  await p.set("vi", { a: "Á", old: "Cũ", z: "Dét" });
  const unit = (id, source, target) => `<trans-unit id="${id}"><source>${source}</source>${target ? `<target>${target}</target>` : ""}</trans-unit>\n`;
  const xliff = (units) => `<xliff version="1.2"><file source-language="en" original="app"><body>\n${units}</body></file></xliff>\n`;
  const resx = (items) => `<root>\n${items.map(([name, text]) => `  <data name="${name}" xml:space="preserve">\n    <value>${text}</value>\n  </data>\n`).join("")}</root>\n`;
  // the file as it is, and what is left: "mine" is a string of the code that nobody has pushed yet
  const files = {
    json: ['{\n\t"old": "Old",\n\t"a": "A",\n\t"mine": "Mine",\n\t"z": "Z"\n}\n', '{\n\t"a": "A",\n\t"mine": "Mine",\n\t"z": "Z"\n}\n'],
    i18next: ['{\n  "a": "A",\n  "z": "Z",\n  "old": "Old"\n}\n', '{\n  "a": "A",\n  "z": "Z"\n}\n'],
    yaml: ["a: A # first\nold: Old\nmine: Mine\nz: Z\n", "a: A # first\nmine: Mine\nz: Z\n"],
    properties: ["a=A\nold=Old\nmine=Mine\nz=Z\n", "a=A\nmine=Mine\nz=Z\n"],
    resx: [resx([["a", "A"], ["old", "Old"], ["z", "Z"]]), resx([["a", "A"], ["z", "Z"]])],
    po: ['msgid "a"\nmsgstr "A"\n\n#: app.c:3\nmsgid "old"\nmsgstr "Old"\n\nmsgid "z"\nmsgstr "Z"\n', 'msgid "a"\nmsgstr "A"\n\nmsgid "z"\nmsgstr "Z"\n'],
    xliff: [xliff(unit("a", "A") + unit("old", "Old") + unit("z", "Z")), xliff(unit("a", "A") + unit("z", "Z"))],
    csv: ['key,text\n"old",Old\na,A\nmine,Mine\nz,Z', "key,text\na,A\nmine,Mine\nz,Z"],
  };
  const before = {};
  for (const [format, [data]] of Object.entries(files)) before[format] = (await p.write({ language: "en", namespace: "default", format, data })).data;
  for (const [format, [data]] of Object.entries(files)) assert.equal(before[format], data, `${format}: nothing is deleted yet`);
  await ok(`${p.at}/keys/old`, { method: "DELETE" });
  for (const [format, [data, after]] of Object.entries(files)) assert.equal((await p.write({ language: "en", namespace: "default", format, data })).data, after, format);

  // the last row of a table, one of every language, and rows of another namespace with the same key
  assert.equal((await p.write({ language: "en", namespace: "default", format: "csv", data: "key,text\na,A\nz,Z\nold,Old" })).data, "key,text\na,A\nz,Z\n");
  assert.equal((await p.write({ namespace: "default", format: "csv", data: "key,en,vi\nold,Old,Cũ\na,A,\n" })).data, "key,en,vi\na,A,Á\nz,Z,Dét\n");
  assert.equal((await p.write({ format: "csv", data: "key,namespace,en\nold,web,Mine\nold,default,Old\n", language: "en" })).data.split("\n").filter((row) => row.startsWith("old")).join(), "old,web,Mine");
  const { data: workbook } = await fileFormat("xlsx").write(null, [{ key: "a", texts: { en: "A" } }, { key: "old", texts: { en: "Old" } }, { key: "z", texts: { en: "Z" } }], ["en"], "en");
  const written = await p.write({ language: ["en"], namespace: "default", format: "xlsx", data: Buffer.from(workbook).toString("base64") });
  assert.deepEqual((await fileFormat("xlsx").read(new Uint8Array(Buffer.from(written.data, "base64")), "en")).entries.map((e) => e.key), ["a", "z"]);
  // a translation goes at once, also while the file of the base language still has the string
  assert.equal((await p.write({ language: "vi", namespace: "default", format: "yaml", data: "a: Á\nold: Cũ\nz: Dét\n", source: "a: A\nold: Old\nz: Z\n" })).data, "a: Á\nz: Dét\n");
  // an app whose code names a string is not built without it
  const android = '<resources>\n    <string name="a">A</string>\n    <string name="old">Old</string>\n    <string name="z">Z</string>\n</resources>\n';
  assert.equal((await p.write({ language: "en", namespace: "default", format: "android-xml", data: android })).data, android);
  // strings that are asked for by their names change only themselves
  assert.ok((await p.write({ language: "en", format: "yaml", keys: [{ key: "a", namespace: "default" }], data: "a: X\nold: Old\n" })).data.includes("old: Old"));
  // one that came back, or that was made anew, stays
  await p.set("en", { old: "New" });
  assert.equal((await p.write({ language: "en", namespace: "default", format: "yaml", data: "a: A\nold: Old\nz: Z\n" })).data, "a: A\nold: New\nz: Z\n");
});

test("the name that a string had leaves the files as well: renamed, moved, moved back, and deleted for good", async () => {
  const p = await project("format-former-names");
  const pull = async (data, namespace = "default") => (await p.write({ language: "en", namespace, format: "json", data: JSON.stringify(data) })).data;
  await p.set("en", { a: "A", b: "B", c: "C" });
  await ok(`${p.at}/keys/a`, { method: "PATCH", body: { key: "a2" } });
  assert.equal(await pull({ a: "A", b: "B", mine: "M" }), '{"b":"B","mine":"M","a2":"A","c":"C"}');
  const { operation } = await ok(`${p.at}/bulk`, { method: "POST", body: { action: "move", filter: { search: "b" }, namespace: "web" } });
  assert.equal(await pull({ a2: "A", b: "B", c: "C" }), '{"a2":"A","c":"C"}');
  assert.equal(await pull({ b: "B" }, "web"), '{"b":"B"}');
  await ok(`${p.at}/operations/${operation}/undo`, { method: "POST", body: {} });
  assert.equal(await pull({ b: "B", mine: "M" }, "web"), '{"mine":"M"}');
  assert.equal(await pull({ a2: "A", b: "B", c: "C" }), '{"a2":"A","b":"B","c":"C"}');
  await ok(`${p.at}/keys/c`, { method: "DELETE" });
  assert.equal((await ok(`${p.at}/trash`, { method: "DELETE", body: { all: true } })).deleted, 1);
  assert.equal(await pull({ a2: "A", b: "B", c: "C" }), '{"a2":"A","b":"B"}');
  // a name that is in use again is a name like any other
  await p.set("en", { a: "Again" });
  assert.equal(await pull({ a: "A", b: "B" }), '{"a":"Again","b":"B","a2":"A"}');
  // one that comes back from the trash under another name
  await ok(`${p.at}/keys/b`, { method: "DELETE" });
  const [{ id }] = (await ok(`${p.at}/trash`)).data;
  await ok(`${p.at}/trash/restore`, { method: "POST", body: { ids: [id], key: "b2" } });
  assert.equal(await pull({ a: "Again", b: "B", a2: "A" }), '{"a":"Again","a2":"A","b2":"B"}');
  // in a file of all namespaces a name goes when no string has it, whatever the export picks
  await ok(`${p.at}/keys/a`, { method: "PATCH", body: { namespace: "web" } });
  await ok(`${p.at}/keys/a2`, { method: "PATCH", body: { key: "a3", tags: ["shown"] } });
  const { data } = await p.write({ language: "en", format: "json", tag: "shown", data: '{"a":"Again","a2":"A"}' });
  assert.equal(data, '{"a":"Again","a3":"A"}');
});

test("a name that a string had leaves a file where it has no text too, so that no push makes it again", async () => {
  const p = await project("format-former-empty", ["vi"]);
  await p.set("en", { old: "Old", z: "Z" });
  await ok(`${p.at}/keys/old`, { method: "PATCH", body: { key: "new" } });
  await p.set("vi", { z: "Dét" });
  const xliff = (units) => `<xliff version="1.2"><file source-language="en" target-language="vi" original="app"><body>\n${units}</body></file></xliff>\n`;
  const z = '<trans-unit id="z"><source>Z</source><target>Dét</target></trans-unit>\n';
  const files = {
    json: ['{\n  "old": "",\n  "mine": "",\n  "z": "Dét"\n}\n', '{\n  "mine": "",\n  "z": "Dét"\n}\n'],
    i18next: ['{\n  "old": "",\n  "z": "Dét"\n}\n', '{\n  "z": "Dét"\n}\n'],
    yaml: ['old: ""\nmine: ""\nz: Dét\n', 'mine: ""\nz: Dét\n'],
    properties: ["old=\nmine=\nz=Dét\n", "mine=\nz=Dét\n"],
    po: ['msgid "old"\nmsgstr ""\n\nmsgid "mine"\nmsgstr ""\n\nmsgid "z"\nmsgstr "Dét"\n', 'msgid "mine"\nmsgstr ""\n\nmsgid "z"\nmsgstr "Dét"\n'],
    xliff: [xliff(`<trans-unit id="old"><source>Old</source></trans-unit>\n${z}`), xliff(z)],
    csv: ["key,text\nold,\nz,Dét\n", "key,text\nz,Dét\n"],
  };
  for (const [format, [data, after]] of Object.entries(files)) {
    const written = (await p.write({ language: "vi", namespace: "default", format, data })).data;
    assert.equal(written, after, format);
    assert.deepEqual((await p.load({ language: "vi", format, data: written, dry_run: true })).new_keys?.filter((key) => key === "old") ?? [], [], format);
  }
});

test("a pull and a push with nothing edited between them change no text and take back no approval", async () => {
  const p = await project("format-same", ["vi"]);
  const en = { beds: "{n, plural, one {# bed for {who}} other {# beds for {who}}}", hello: "Hello {name}", done: "100% done" };
  const vi = { beds: "{n, plural, other {# luống cho {who}}}", hello: "Chào {name}", done: "Xong 100%" };
  await p.set("en", en);
  for (const [key, text] of Object.entries(vi)) await ok(`${p.at}/translations`, { method: "PUT", body: { key, language: "vi", text, state: "reviewed" } });
  const states = async () => (await p.rows("vi")).map((row) => [row.key, row.text, row.state]);
  const before = await states();
  assert.deepEqual(before.map((row) => row[2]), ["reviewed", "reviewed", "reviewed"]);
  for (const format of Object.keys(SAMPLES)) {
    for (const [language, texts] of [["en", en], ["vi", vi]]) {
      const { data, left_out } = await p.write({ language, format });
      const { updated, unchanged } = await p.load({ language, format, data });
      assert.deepEqual([updated, unchanged], [0, Object.keys(texts).length - new Set(left_out.map(({ key }) => key)).size], `${format}, ${language}`);
    }
  }
  assert.deepEqual(await states(), before);
  // what somebody did change goes in, next to one that says the same
  const edited = await p.load({ language: "vi", format: "i18next", data: { beds_other: "{{count}} luống của {{who}}", hello: "Chào {{name}}" } });
  assert.deepEqual([edited.updated, edited.unchanged], [1, 1]);
  assert.equal((await p.texts("vi")).beds, "{count, plural, other {{count} luống của {who}}}");
});

test("the length limit of a string comes from the file, for whoever may edit, and goes back into it", async () => {
  const p = await project("format-limits", ["vi"]);
  await p.set("en", { a: "A", b: "B", c: "C" });
  const unit = (id, limit, text) => `<trans-unit id="${id}"${limit}><source>${text}</source><target>${text}</target></trans-unit>`;
  const file = (limits) => `<xliff version="1.2"><file source-language="en" target-language="vi" original="a"><body>\n${limits}\n</body></file></xliff>\n`;
  const data = file([unit("a", ' maxwidth="12" size-unit="char"', "A"), unit("b", ' maxwidth="80" size-unit="pixel"', "B"), unit("c", "", "C")].join("\n"));
  const limits = async () => Object.fromEntries((await ok(`${p.at}/keys`)).data.map((k) => [k.key, k.max_length]));
  await p.load({ language: "vi", format: "xliff", data });
  assert.deepEqual(await limits(), { a: 12, b: null, c: null });

  // another one takes its place, and with only_missing only where there is none
  const longer = data.replace('"12"', '"20"').replace('id="c"', 'id="c" maxwidth="9" size-unit="char"');
  await p.load({ language: "vi", format: "xliff", data: longer, only_missing: true });
  assert.deepEqual(await limits(), { a: 12, b: null, c: 9 });
  await p.load({ language: "vi", format: "xliff", data: longer, dry_run: true });
  assert.deepEqual(await limits(), { a: 12, b: null, c: 9 });
  await p.load({ language: "vi", format: "xliff", data: longer });
  assert.deepEqual(await limits(), { a: 20, b: null, c: 9 });
  // a file that states none takes none away
  await p.load({ language: "en", format: "json", data: { a: "A" } });
  assert.equal((await limits()).a, 20);

  await ok(`${p.at}/keys/a`, { method: "PATCH", body: { max_length: 30 } });
  const back = await p.write({ language: "vi", format: "xliff", data: longer });
  assert.equal(back.data, longer.replace('"20"', '"30"'));
  assert.match((await p.write({ language: "vi", format: "xliff" })).data, /<trans-unit id="a" maxwidth="30" size-unit="char">/);

  // somebody who may only translate brings texts alone
  const invited = await api("/v1/auth/signup", { method: "POST", as: null, body: { email: "format-translator@example.com", password: "password123", name: "Translator" } });
  const invite = await ok("/v1/team/invites", { method: "POST", body: { email: "format-translator@example.com", projects: [{ slug: "format-limits", permission: "translate", languages: ["vi"] }] } });
  await ok(`/v1/invites/${invite.id}/accept`, { method: "POST", as: invited.body.token, body: { token: new URLSearchParams(invite.url.split("?")[1]).get("t") } });
  const theirs = await p.load({ language: "vi", format: "xliff", data: data.replace("<target>C<", "<target>Xê<") }, invited.body.token);
  assert.equal(theirs.updated, 1);
  assert.deepEqual(await limits(), { a: 30, b: null, c: 9 });
});

test("data over 10 MB answers 413, and data of the wrong kind 400", async () => {
  const p = await project("format-size");
  const large = "x".repeat(10 * 1024 * 1024 + 1);
  for (const body of [{ format: "json", data: `{"a":"${large}"}` }, { format: "yaml", data: large }, { format: "android-xml", data: large }, { format: "xlsx", data: Buffer.from(large).toString("base64") }]) {
    assert.deepEqual((await p.refused("import", { language: "en", ...body })).slice(0, 2), [413, "too_large"], body.format);
  }
  assert.deepEqual((await p.refused("export", { language: "en", format: "properties", data: large })).slice(0, 2), [413, "too_large"]);
  assert.deepEqual((await p.refused("import", { language: "en", format: "xlsx", data: "not base64!" })).slice(0, 2), [400, "validation"]);
  assert.match((await p.refused("import", { language: "en", format: "xlsx", data: {} }))[3], /base64/);
  assert.match((await p.refused("import", { language: "en", format: "resx", data: {} }))[3], /must be a string/);
  // an object with too many groups in each other is refused for that, whatever it measures
  for (const depth of [102, 3000]) {
    const { status, body } = await api(`${p.at}/import`, { method: "POST", raw: `{"language":"en","format":"json","data":${'{"a":'.repeat(depth)}"x"${"}".repeat(depth)}}` });
    assert.deepEqual([status, body.error.code, /100 deep/.test(body.error.message)], [400, "validation", true], String(depth));
  }
  assert.match((await p.refused("import", { language: "en", format: "toml", data: "" }))[3], /format must be one of: json, .*apple-xliff/);
});

// What clients from before the other formats send, and all that they got for it. Fields may come on top.
test("requests as earlier clients send them keep their answers", async () => {
  const p = await project("format-earlier", ["vi"]);
  const holds = (answer, fields) => assert.deepEqual(Object.fromEntries(Object.keys(fields).map((name) => [name, answer[name]])), fields);
  const counts = (total, created, inserted, updated, unchanged) => ({ total_entries: total, created_keys: created, inserted, updated, unchanged });

  holds(await p.load({ language: "en", format: "json", data: { nav: { home: "Home" }, bye: "Bye" } }), { language: "en", namespace: "default", ...counts(2, 2, 2, 0, 0) });
  holds(await p.load({ language: "en", format: "flat-json", data: '{"nav.home":"Home","bye":"Goodbye"}' }), counts(2, 0, 0, 1, 1));
  holds(await p.load({ language: "vi", format: "csv", data: 'key,text\nnav.home,"Trang chủ"\nbye,\n' }), counts(2, 0, 2, 0, 0));
  holds(await p.load({ language: "vi", format: "po", data: 'msgid ""\nmsgstr ""\n"Language: vi\\n"\n\nmsgid "bye"\nmsgstr "Tạm biệt"\n' }), { ...counts(1, 0, 0, 1, 0), left_out: [] });
  const xliff = '<xliff version="1.2"><file source-language="en" target-language="vi"><body><trans-unit id="bye"><source>Bye</source><target>Hẹn gặp lại</target></trans-unit><trans-unit id="nav.home"><source>Home</source></trans-unit></body></file></xliff>';
  holds(await p.load({ language: "vi", format: "xliff", data: xliff }), { ...counts(1, 0, 0, 1, 0), left_out: [{ key: "nav.home", language: "vi", reason: "has no <target>" }] });

  const get = async (query) => {
    const res = await api(`${p.at}/export?language=vi${query}`);
    return [res.headers.get("content-type"), res.text];
  };
  assert.deepEqual(await get(""), ["application/json; charset=utf-8", '{\n  "bye": "Hẹn gặp lại",\n  "nav": {\n    "home": "Trang chủ"\n  }\n}\n']);
  assert.deepEqual(await get("&format=flat-json"), ["application/json; charset=utf-8", '{\n  "bye": "Hẹn gặp lại",\n  "nav.home": "Trang chủ"\n}\n']);
  assert.deepEqual(await get("&format=csv"), ["text/csv; charset=utf-8", "key,text\nbye,Hẹn gặp lại\nnav.home,Trang chủ\n"]);
  assert.equal((await get("&format=po"))[0], "text/plain; charset=utf-8");
  assert.equal((await get("&format=xliff"))[0], "application/xliff+xml; charset=utf-8");
  const chosen = await p.write({ language: "vi", format: "csv", keys: [{ key: "bye" }] });
  holds(chosen, { format: "csv", language: "vi", namespace: null, data: "key,text\nbye,Hẹn gặp lại\n", total_entries: 1, left_out: [] });

  // a text that is no ICU message refuses the whole file, by its name
  for (const [format, data] of [["json", { bye: "{x", other: "Other" }], ["csv", "key,text\nother,Other\nbye,{x\n"]]) {
    const [status, code, details] = await p.refused("import", { language: "en", format, data });
    assert.deepEqual([status, code, details.key], [400, "validation", "bye"], format);
  }
  assert.ok(!("other" in (await p.texts("en"))));
  assert.match((await p.refused("import", { language: "en", format: "csv", data: "name,value\n" }))[3], /start with a row that names its columns: key,text/);
  assert.equal((await p.refused("import", { language: "en", format: "json", data: "[1" }))[3], "data is not valid JSON");
});
