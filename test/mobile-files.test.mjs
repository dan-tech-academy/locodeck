// The files of phone apps through the API and the CLI: what goes in, what comes back, and that pull
// changes only the translations in the files an app has. test/mobile-formats.test.mjs has the formats.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const CLI = fileURLToPath(new URL("../cli/bin/locodeck.mjs", import.meta.url));

let token;

async function request(path, { method = "GET", as = token, body } = {}) {
  return fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(as ? { authorization: `Bearer ${as}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function api(path, options) {
  const res = await request(path, options);
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function ok(path, options) {
  const res = await api(path, options);
  assert.ok(res.status < 300, `${options?.method ?? "GET"} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
const post = (path, body, as) => ok(path, { method: "POST", body, ...(as ? { as } : {}) });

// A project in English with these other languages, and a key for the CLI.
async function project(slug, others = ["vi"]) {
  const at = `/v1/projects/${slug}`;
  await post("/v1/projects", { name: slug, slug, base_language: "en" });
  for (const tag of others) await post(`${at}/languages`, { tag });
  const { key } = await post(`${at}/api-keys`, { name: "ci", scopes: "read,write" });
  return {
    slug,
    at,
    key,
    set: (language, data) => post(`${at}/import`, { language, format: "flat-json", data }),
    texts: (language) => ok(`${at}/export?language=${language}&format=flat-json`),
  };
}

// An app's folder with these files and the CLI in it.
function folder(p, format, files) {
  const cwd = mkdtempSync(join(tmpdir(), "locodeck-app-"));
  const write = (name, data) => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), data);
  };
  for (const [name, data] of Object.entries(files)) write(name, data);
  const env = { ...process.env, HOME: cwd, LOCODECK_BASE_URL: BASE, LOCODECK_API_KEY: p.key };
  const run = (...args) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { cwd, env });
      let [stdout, stderr] = ["", ""];
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  const works = async (...args) => {
    const res = await run(...args);
    assert.equal(res.status, 0, `${args.join(" ")}: ${res.stderr}${res.stdout}`);
    return res.stdout;
  };
  return {
    run,
    works,
    write,
    read: (name) => readFileSync(join(cwd, name), "utf8"),
    bytes: (name) => readFileSync(join(cwd, name)),
    has: (name) => existsSync(join(cwd, name)),
    link: (...args) => works("init", "--project", p.slug, "--format", format, ...args),
  };
}

const RES = "app/src/main/res";
const EN_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name" translatable="false">Locodeck</string>

    <!-- the first screen -->
    <string name="hello">Hello, <b>%1$s</b></string>
    <string name="bye">It\\'s over</string>
    <string name="tip" product="tablet">Tap</string>
    <plurals name="files">
        <item quantity="one">%d file</item>
        <item quantity="other">%d files</item>
    </plurals>
</resources>
`;
const VI_XML = `<resources>
    <!-- màn hình đầu -->
    <string name="hello">Chào, <b>%1$s</b></string>
    <string name="gone">Đã bỏ</string>
</resources>
`;

test("mobile files setup: a user", async () => {
  const signup = await api("/v1/auth/signup", { method: "POST", as: null, body: { email: "mobile@example.com", password: "password123", name: "Mobile" } });
  assert.equal(signup.status, 201);
  token = signup.body.token;
});

test("an import reads what it can and names the rest", async () => {
  const p = await project("mobile-api");
  const res = await post(`${p.at}/import`, { language: "en", format: "android-xml", data: EN_XML });
  assert.deepEqual(res, {
    language: "en",
    namespace: "default",
    total_entries: 3,
    created_keys: 3,
    inserted: 3,
    updated: 0,
    unchanged: 0,
    left_out: [{ key: "tip", language: "en", reason: "differs by product" }],
  });
  assert.deepEqual(await p.texts("en"), {
    hello: "Hello, <b>%1$s</b>",
    bye: "It's over",
    files: "{count, plural, one {%d file} other {%d files}}",
  });

  // a string the file has in another form is not one the file lacks
  await p.set("en", { app_name: "Locodeck", tip: "Tap", old: "Old" });
  const dry = await post(`${p.at}/import`, { language: "en", format: "android-xml", data: EN_XML, dry_run: true });
  assert.deepEqual(dry.absent_keys, ["old"]);
  assert.equal(dry.left_out.length, 1);

  const broken = await api(`${p.at}/import`, { method: "POST", body: { language: "en", format: "android-xml", data: "<resources><string" } });
  assert.equal(broken.status, 400);
  assert.match(broken.body.error.message, /not valid XML \(line 1\)/);
  const wrong = await api(`${p.at}/import`, { method: "POST", body: { language: "en", format: "ios-strings", data: {} } });
  assert.match(wrong.body.error.message, /must be a string/);
  const unknown = await api(`${p.at}/import`, { method: "POST", body: { language: "en", format: "yaml", data: "" } });
  assert.match(unknown.body.error.message, /json, flat-json, csv, po, xliff, android-xml, ios-strings, xcstrings, arb/);

  const issues = async () => (await ok(`${p.at}/qa?language=vi&missing=0`)).data.flatMap((row) => row.issues.map((i) => `${i.code} ${i.detail}`));
  await p.set("vi", { hello: "Chào", files: "{count, plural, other {# tệp}}" });
  assert.deepEqual(await issues(), ["missing_placeholder %1$s is missing", "missing_tag <b> is missing"]);
});

test("the descriptions of a Flutter file go to the keys that have none", async () => {
  const p = await project("mobile-arb-notes");
  const long = "é".repeat(1200);
  // more keys than one statement describes
  const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`many${i}`, `Text ${i}`]));
  await p.set("en", { bare: "Bare", own: "Own", ...many });
  const own = await api(`${p.at}/keys/own`, { method: "PATCH", body: { description: "Written by hand" } });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  const arb = JSON.stringify({
    "@@locale": "en",
    bare: "Bare",
    "@bare": { description: "  Said \"in\" the file  ", placeholders: {} },
    own: "Own",
    "@own": { description: "From the file" },
    fresh: "Fresh",
    "@fresh": { description: long },
    plain: "Plain",
    "@plain": { description: 5 },
    broken: "{x",
    "@broken": { description: "Its text is left out" },
    ...Object.fromEntries(Object.entries(many).flatMap(([key, text]) => [[key, text], [`@${key}`, { description: `About ${key}` }]])),
  });
  const descriptions = async () => {
    const found = {};
    for (let cursor = ""; cursor !== null; ) {
      const page = await ok(`${p.at}/keys?limit=200${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      for (const { key, description } of page.data) found[key] = description;
      cursor = page.next_cursor ?? null;
    }
    return found;
  };
  const before = await descriptions();
  assert.equal(before.bare, "");

  const dry = await post(`${p.at}/import`, { language: "en", format: "arb", data: arb, dry_run: true });
  assert.equal(dry.created_keys, 2);
  assert.deepEqual(await descriptions(), before);

  const res = await post(`${p.at}/import`, { language: "en", format: "arb", data: arb });
  assert.deepEqual([res.created_keys, res.unchanged, res.left_out.map((item) => item.key)], [2, 302, ["broken"]]);
  const after = await descriptions();
  assert.deepEqual(
    { bare: after.bare, own: after.own, fresh: after.fresh, plain: after.plain },
    { bare: 'Said "in" the file', own: "Written by hand", fresh: `${long.slice(0, 999)}…`, plain: "" },
  );
  for (const key of Object.keys(many)) assert.equal(after[key], `About ${key}`);

  // one that is there stays, whatever the next file says, and a key that is not created gets none
  await post(`${p.at}/import`, { language: "vi", format: "arb", create_keys: false, data: { bare: "Trần", "@bare": { description: "Khác" }, other: "Khác", "@other": { description: "Khác" } } });
  assert.deepEqual(await descriptions(), after);
});

test("an export into the app's file changes only what differs, and a read key is enough", async () => {
  const p = await project("mobile-export");
  await post(`${p.at}/import`, { language: "en", format: "android-xml", data: EN_XML });
  await p.set("vi", { hello: "Xin chào, <b>%1$s</b>", files: "{count, plural, other {# tệp}}" });
  const reader = (await post(`${p.at}/api-keys`, { name: "reader", scopes: "read" })).key;
  const writer = (await post(`${p.at}/api-keys`, { name: "writer", scopes: "write" })).key;

  const same = await post(`${p.at}/export`, { language: "en", format: "android-xml", data: EN_XML }, reader);
  assert.deepEqual(same, { format: "android-xml", language: "en", namespace: null, data: EN_XML, total_entries: 3, left_out: [] });

  const vi = await post(`${p.at}/export`, { language: "vi", format: "android-xml", data: VI_XML, namespace: "default" }, reader);
  assert.equal(
    vi.data,
    `<resources>
    <!-- màn hình đầu -->
    <string name="hello">Xin chào, <b>%1$s</b></string>
    <string name="gone">Đã bỏ</string>
    <plurals name="files">
        <item quantity="other">%d tệp</item>
    </plurals>
</resources>
`,
  );
  // the file of the base language tells that the string left the code
  const clean = await post(`${p.at}/export`, { language: "vi", format: "android-xml", data: VI_XML, source: EN_XML }, reader);
  assert.equal(clean.data, vi.data.replace('    <string name="gone">Đã bỏ</string>\n', ""));

  const at = (body, as) => api(`${p.at}/export`, { method: "POST", body, as });
  assert.equal((await at({ language: "vi", format: "arb" }, writer)).status, 403);
  assert.equal((await at({ language: "vi", format: "arb" }, null)).status, 401);
  assert.match((await at({ language: "vi", format: "csv", data: "key,text" })).body.error.message, /data is only for the formats of phone apps/);
  assert.match((await at({ format: "android-xml" })).body.error.message, /language/);
  assert.equal((await at({ format: "xcstrings", language: "fr" })).status, 404);
  assert.match((await at({ language: "vi", format: "android-xml", data: VI_XML, source: "<resources>" })).body.error.message, /source, the file of the base language, is not valid XML/);
  assert.match((await at({ language: "vi", format: "ios-strings", data: " ".repeat(10_000_001) })).body.error.message, /data is too large/);

  // GET writes a new file; a catalog holds every language when none is named
  const file = await request(`${p.at}/export?language=vi&format=ios-strings&download=1`);
  assert.equal(file.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(file.headers.get("content-disposition"), 'attachment; filename="mobile-export-vi.strings"');
  assert.equal(await file.text(), '"hello" = "Xin chào, <b>%1$s</b>";\n');
  const catalog = await request(`${p.at}/export?format=xcstrings&download=1`);
  assert.equal(catalog.headers.get("content-disposition"), 'attachment; filename="mobile-export.xcstrings"');
  const { strings } = await catalog.json();
  assert.deepEqual(Object.keys(strings.hello.localizations), ["en", "vi"]);
  assert.equal(strings.files.localizations.vi.variations.plural.other.stringUnit.value, "%lld tệp");
  assert.equal((await api(`${p.at}/export?format=arb`)).status, 400);
});

test("CLI: an Android app pushes and pulls its resource folders", async () => {
  const p = await project("mobile-android", ["vi", "pt-BR", "zh-Hant", "id"]);
  const app = folder(p, "android-xml", {
    [`${RES}/values/strings.xml`]: EN_XML,
    [`${RES}/values-vi/strings.xml`]: VI_XML.replace('    <string name="gone">Đã bỏ</string>\n', ""),
    [`${RES}/values-pt-rBR/strings.xml`]: '<resources>\n    <string name="hello">Olá, <b>%1$s</b></string>\n</resources>\n',
    [`${RES}/values-night/colors.xml`]: "<resources/>",
    [`${RES}/values-v21/strings.xml`]: "<resources/>",
  });
  await app.link();
  assert.equal(JSON.parse(app.read(".locodeck.json")).dir, RES);

  assert.deepEqual((await app.works("push")).split("\n"), [
    "en: 3 entries, 3 new keys, 3 inserted, 0 updated, 0 unchanged",
    "  left out: tip (en): differs by product",
    "pt-BR: 1 entries, 0 new keys, 1 inserted, 0 updated, 0 unchanged",
    "vi: 1 entries, 0 new keys, 1 inserted, 0 updated, 0 unchanged",
    "",
  ]);

  // the files hold the project's texts already, and a language without texts gets no file
  const before = [app.read(`${RES}/values/strings.xml`), app.read(`${RES}/values-vi/strings.xml`)];
  const first = await app.works("pull");
  assert.match(first, /values\/strings\.xml is up to date/);
  assert.match(first, /id: no texts for .*values-in\/strings\.xml yet/);
  assert.deepEqual([app.read(`${RES}/values/strings.xml`), app.read(`${RES}/values-vi/strings.xml`)], before);
  assert.ok(!app.has(`${RES}/values-in`));

  await p.set("vi", { bye: "Hết rồi" });
  await p.set("zh-Hant", { hello: "你好，<b>%1$s</b>" });
  await p.set("id", { bye: "Sudah selesai" });
  await app.works("pull");
  assert.equal(app.read(`${RES}/values-vi/strings.xml`), before[1].replace("</resources>", '    <string name="bye">Hết rồi</string>\n</resources>'));
  assert.match(app.read(`${RES}/values-b+zh+Hant/strings.xml`), /<string name="hello">你好，<b>%1\$s<\/b><\/string>/);
  assert.match(app.read(`${RES}/values-in/strings.xml`), /Sudah selesai/);

  // a string deleted from the code leaves the project, and then every language's file
  app.write(`${RES}/values/strings.xml`, EN_XML.replace("    <string name=\"bye\">It\\'s over</string>\n", ""));
  assert.match(await app.works("push", "--prune", "--missing"), /deleted 1 key not in en:\n {2}bye\n/);
  await app.works("pull");
  assert.equal(app.read(`${RES}/values-vi/strings.xml`), before[1]);
  assert.ok(app.read(`${RES}/values/strings.xml`).includes('name="tip"'), "the base file keeps what the project has no place for");

  // the base language alone, as a workflow pushes it before it fills what is missing
  assert.match(await app.works("push", "--lang", "en"), /^en: 2 entries, 0 new keys/);

  // a broken file is named, and nothing is written
  app.write(`${RES}/values-vi/strings.xml`, "<resources>\n<string>");
  const broken = await app.run("push");
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /error: .*values-vi\/strings\.xml: data is not valid XML/);
});

test("CLI: a workflow's push and pull keep translations of strings the project could not take", async () => {
  const p = await project("mobile-ci");
  const en = `${RES}/values/strings.xml`;
  const vi = `${RES}/values-vi/strings.xml`;
  const open = '    <string name="open">Type { to open</string>\n';
  const translated = '<resources>\n    <string name="hello">Chào</string>\n    <string name="tip">Chạm</string>\n    <string name="open">Mở</string>\n</resources>\n';
  const app = folder(p, "android-xml", { [en]: EN_XML.replace("</resources>", `${open}</resources>`), [vi]: translated });
  await app.link();
  const sync = async () => {
    await app.works("push", "--lang", "en");
    await app.works("push", "--missing", "--prune");
    return app.works("pull");
  };
  assert.match(await sync(), /values-vi\/strings\.xml is up to date/);
  assert.equal(app.read(vi), translated);

  // once one of them leaves the code, its translation goes
  app.write(en, EN_XML);
  await sync();
  assert.equal(app.read(vi), translated.replace('    <string name="open">Mở</string>\n', ""));
});

test("CLI: values next to a folder of the base language stops push and pull", async () => {
  const p = await project("mobile-two-bases");
  await p.set("en", { hello: "Hello" });
  const files = { [`${RES}/values/strings.xml`]: VI_XML, [`${RES}/values-en/strings.xml`]: EN_XML };
  const app = folder(p, "android-xml", files);
  await app.link();
  for (const command of ["push", "pull"]) {
    const res = await app.run(command);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /values\/strings\.xml and .*values-en\/strings\.xml would both be en, the base language/);
  }
  for (const [name, data] of Object.entries(files)) assert.equal(app.read(name), data);
  assert.deepEqual(await p.texts("en"), { hello: "Hello" });
  assert.match(await app.works("push", "--file", `${RES}/values-en/strings.xml`), /^en: 3 entries/);
});

test("CLI: an iOS app keeps its .strings files, UTF-16 ones too", async () => {
  const p = await project("mobile-ios");
  const utf16 = (text) => Buffer.from(`\uFEFF${text}`, "utf16le");
  const app = folder(p, "ios-strings", {
    "App/en.lproj/Localizable.strings": '/* Title */\n"N/A" = "Not \\"there\\"";\n"%@ left" = "%@ left";\n',
    "App/vi.lproj/Localizable.strings": utf16('/* Tiêu đề */\n"N/A" = "Không có";\n'),
    "App/vi.lproj/InfoPlist.strings": 'NSCameraUsageDescription = "Quét mã";\n',
    "App/Base.lproj/Main.storyboard": "",
  });
  assert.match((await app.run("push", "--project", p.slug, "--format", "ios-strings")).stderr, /no files found: ios-strings reads en\.lproj\/Localizable\.strings/);
  await app.link("--dir", "App");
  await app.works("push");
  assert.deepEqual(await p.texts("vi"), { "N/A": "Không có" });

  const vi = app.bytes("App/vi.lproj/Localizable.strings");
  assert.match(await app.works("pull", "--lang", "vi"), /vi\.lproj\/Localizable\.strings is up to date/);
  assert.deepEqual(app.bytes("App/vi.lproj/Localizable.strings"), vi);
  await p.set("vi", { "%@ left": "Còn %@" });
  await app.works("pull");
  assert.deepEqual(app.bytes("App/vi.lproj/Localizable.strings"), utf16('/* Tiêu đề */\n"N/A" = "Không có";\n"%@ left" = "Còn %@";\n'));

  // another file of the app, in a namespace of its own
  const plist = ["--file", "App/vi.lproj/InfoPlist.strings", "--namespace", "plist"];
  await app.works("push", ...plist);
  await post(`${p.at}/import`, { language: "vi", format: "flat-json", namespace: "plist", data: { NSCameraUsageDescription: "Quét mã vé" } });
  await app.works("pull", ...plist);
  assert.equal(app.read("App/vi.lproj/InfoPlist.strings"), 'NSCameraUsageDescription = "Quét mã vé";\n');
});

test("CLI: a string catalog goes through in every language at once", async () => {
  const p = await project("mobile-catalog", ["vi"]);
  const unit = (value, state = "translated") => ({ stringUnit: { state, value } });
  const catalog = {
    sourceLanguage: "en",
    strings: { Hello: {}, "%lld files": { localizations: { vi: unit("%lld tệp") } }, Brand: { shouldTranslate: false } },
    version: "1.0",
  };
  const app = folder(p, "xcstrings", { "Localizable.xcstrings": JSON.stringify(catalog, null, 2) });
  await app.link();
  const pushed = JSON.parse(await app.works("push", "--json"));
  assert.deepEqual(pushed.results.map((r) => [r.language, r.total_entries]), [["en", 2], ["vi", 1]]);
  assert.match(await app.works("pull"), /Localizable\.xcstrings is up to date/);

  await p.set("vi", { Hello: "Xin chào", "%lld files": "" });
  const pulled = JSON.parse(await app.works("pull", "--json"));
  assert.deepEqual(pulled.written.map((w) => [w.language, w.file, w.changed]), [[null, "Localizable.xcstrings", true]]);
  const { strings } = JSON.parse(app.read("Localizable.xcstrings"));
  assert.deepEqual(strings, { Hello: { localizations: { vi: unit("Xin chào") } }, "%lld files": {}, Brand: { shouldTranslate: false } });

  // a language the project does not have stops the push before it writes anything
  catalog.strings.Hello = { localizations: { fr: unit("Bonjour") } };
  app.write("Localizable.xcstrings", JSON.stringify(catalog));
  const res = await app.run("push");
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not in project 'mobile-catalog': fr\. Add it first: locodeck languages add fr/);
  await app.works("push", "--lang", "en");
});

test("CLI: a Flutter app keeps its metadata, and a new language follows the names it has", async () => {
  const p = await project("mobile-flutter", ["vi", "pt-BR"]);
  const en = '{\n  "@@locale": "en",\n  "hello": "Hello {name}",\n  "@hello": {\n    "placeholders": {"name": {}}\n  },\n  "count": "{n, plural, one{1 #} other{{n} left}}"\n}\n';
  const app = folder(p, "arb", { "lib/l10n/intl_en.arb": en, "lib/l10n/intl_vi.arb": '{\n  "hello": "Chào {name}"\n}\n' });
  await app.link();
  await app.works("push");
  assert.deepEqual(await p.texts("en"), { hello: "Hello {name}", count: "{n, plural, one{1 '#'} other{{n} left}}" });
  assert.match(await app.works("pull"), /intl_en\.arb is up to date/);
  assert.equal(app.read("lib/l10n/intl_en.arb"), en);

  await p.set("pt-BR", { hello: "Olá {name}", count: "{n, plural, other {# restantes}}" });
  await app.works("pull");
  assert.equal(app.read("lib/l10n/intl_pt_BR.arb"), '{\n  "@@locale": "pt_BR",\n  "count": "{n, plural, other {{n} restantes}}",\n  "hello": "Olá {name}"\n}\n');
});

test("CLI: the folder of a link is for its own format, and a file in another encoding stays as it is", async () => {
  const p = await project("mobile-dirs");
  await p.set("en", { hello: "Hello" });
  await p.set("vi", { hello: "Chào" });
  const app = folder(p, "json", {});
  await app.link();
  await app.works("pull", "--format", "android-xml", "--lang", "vi");
  assert.match(app.read(`${RES}/values-vi/strings.xml`), /Chào/);
  assert.ok(!app.has("locales"));

  const latin = Buffer.from('<?xml version="1.0" encoding="iso-8859-1"?>\n<resources>\n    <!-- \u00e9cran -->\n</resources>\n', "latin1");
  app.write(`${RES}/values/strings.xml`, latin);
  for (const command of ["push", "pull"]) {
    const res = await app.run(command, "--format", "android-xml", "--lang", "en");
    assert.equal(res.status, 1);
    assert.match(res.stderr, /values\/strings\.xml is not in UTF-8 or UTF-16/);
  }
  assert.deepEqual(app.bytes(`${RES}/values/strings.xml`), latin);
});

test("CLI: pull --file writes one file of any format where it is named", async () => {
  const p = await project("mobile-pull-file");
  await p.set("vi", { "a.b": "Chào" });
  const app = folder(p, "json", {});
  await app.link();
  await app.works("pull", "--file", "messages.json", "--lang", "vi");
  assert.deepEqual(JSON.parse(app.read("messages.json")), { a: { b: "Chào" } });
  assert.equal((await app.run("pull", "--file", "messages.json")).status, 2, "the name does not tell the language");
  assert.ok(!app.has("locales"));
});
