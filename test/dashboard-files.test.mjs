// Files in and out of the dashboard: what a file is before anything is written, a request for each language
// and each part of it, and what comes out in every format. The pages are driven in Chromium through
// Playwright (test/browser-dashboard.mjs) and are skipped without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FILE_FORMATS } from "../worker/formats/index.ts";
import { call, newProject, signUp } from "./strings-api.mjs";
import { SKIP, newWorld, open, tooSmall, until } from "./browser-dashboard.mjs";
import { looksLike, standIn } from "./stand-in.mjs";

globalThis.document ??= {};
const { FORMATS, GROUPS, exportData, exportName, formatOf } = await import("../public/js/views/formats.js");
const { importFile, lookInto } = await import("../public/js/views/file-in.js");

// ---------- the pure parts ----------

test("the dashboard has every format of the server, each in one group", () => {
  const ours = Object.fromEntries(FORMATS.map((f) => [f.id, [f.ext, Boolean(f.many), Boolean(f.bytes)]]));
  assert.deepEqual(ours, Object.fromEntries([...FILE_FORMATS.values()].map((f) => [f.id, [f.extension, f.holds === "all", f.binary]])));
  assert.equal(new Set(FORMATS.map((f) => f.name)).size, FORMATS.length);
  for (const f of FORMATS) assert.ok(GROUPS.some((g) => g.id === f.group), f.id);
  assert.equal(formatOf("toml").name, "toml", "one that only a newer server knows");
});

test("a file that comes out is named as the apps look for it", () => {
  const names = {
    "i18next vi": "vi.json", "yaml vi": "vi.yaml", "rails-yaml pt-BR": "pt-BR.yml", "properties pt-BR": "messages_pt_BR.properties", "properties en": "messages.properties",
    "resx pt-BR": "Strings.pt-BR.resx", "resx en": "Strings.resx", "csv vi": "vi.csv", "csv ": "translations.csv", "xlsx ": "translations.xlsx", "apple-xliff vi": "vi.xliff", "xcstrings ": "Localizable.xcstrings", "ios-stringsdict vi": "vi.stringsdict",
  };
  for (const [of, name] of Object.entries(names)) {
    const [format, tag] = of.split(" ");
    assert.equal(exportName({ format, tag, base: "en" }), name);
  }
  assert.equal(exportName({ format: "xlsx", namespace: "checkout", part: 2 }), "checkout.2.xlsx");
  assert.equal(exportName({ format: "properties", tag: "vi", namespace: "checkout", base: "en" }), "checkout_vi.properties");
  assert.equal(exportData({ data: "a,b", encoding: "text" }), "a,b");
  assert.equal(exportData({ data: "a,b" }), "a,b");
  assert.deepEqual([...exportData({ data: "UEsDBAD/", encoding: "base64" })], [80, 75, 3, 4, 0, 255]);
});

// fetch, with `answer(body)` for each request; what was sent is in the list
function server(t, answer) {
  const sent = [];
  globalThis.localStorage = { getItem: () => null };
  t.after(() => delete globalThis.localStorage);
  t.mock.method(globalThis, "fetch", async (_url, { body }) => {
    sent.push(JSON.parse(body));
    return Response.json(answer(sent.at(-1)));
  });
  return sent;
}

test("the server is asked what a file is, in the way that the file needs", async (t) => {
  const languages = [{ tag: "en", language: "en" }, { tag: "fr", language: null }];
  const sent = server(t, (body) =>
    body.file_name?.endsWith(".XLSX") || body.format === "xcstrings"
      ? { dry_run: true, format: body.format || "xlsx", file_languages: languages, total_entries: 3 }
      : { dry_run: true, format: body.format || "json", file_languages: null, total_entries: 3, ...(body.language ? { inserted: 1, updated: 2, unchanged: 0, next_offset: null } : {}) },
  );
  // JSON goes as what it holds, for one language, and a workbook as its bytes, without one
  assert.deepEqual(await lookInto("app", new File(['\uFEFF{"a":"b"}'], "vi.json"), { language: "vi" }), { format: "json", languages: null, total: 3, counts: { inserted: 1, updated: 2, skipped: 0 } });
  assert.deepEqual(sent.pop(), { dry_run: true, file_name: "vi.json", language: "vi", namespace: "default", offset: 0, data: { a: "b" } });
  assert.deepEqual(await lookInto("app", new File([Uint8Array.of(80, 75, 3, 4, 0, 255)], "Texts.XLSX"), { language: "vi" }), { format: "xlsx", languages, total: 3, counts: null });
  assert.deepEqual(sent.pop(), { dry_run: true, file_name: "Texts.XLSX", namespace: "default", offset: 0, data: "UEsDBAD/" });
  // a format that somebody chose stands in place of the name
  await lookInto("app", new File(['{"strings":{}}'], "texts.json"), { format: "xcstrings", language: "vi", namespace: "shop", createKeys: false });
  assert.deepEqual(sent.pop(), { dry_run: true, format: "xcstrings", namespace: "shop", offset: 0, create_keys: false, data: '{"strings":{}}' });
  // a table with a column of texts and no language is asked about once more, for one
  sent.length = 0;
  assert.equal((await lookInto("app", new File(["key,text\na,b"], "strings.csv"), { language: "vi" })).counts.updated, 2);
  assert.deepEqual(sent.map((b) => b.language), [undefined, "vi"]);

  // what cannot go is said without asking
  sent.length = 0;
  await assert.rejects(lookInto("app", new File(["{ nope"], "en.json"), { language: "en" }), /^Error: en\.json is not valid JSON\.$/);
  await assert.rejects(lookInto("app", new File([Uint8Array.of(107, 61, 233)], "en.properties"), { language: "en" }), /not in UTF-8/);
  await assert.rejects(lookInto("app", new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.po"), { language: "en" }), /larger than 10 MB/);
  assert.equal(sent.length, 0);
});

test("a file goes in language by language and part by part, and adds up what came of it", async (t) => {
  let only = null;
  const sent = server(t, ({ language, offset }) => {
    if (only) return { total_entries: 1, inserted: 1, updated: 0, unchanged: 0, created_keys: 1, ...only };
    const last = offset === 4000;
    return { total_entries: 4500, inserted: last ? 400 : 2000, updated: 0, unchanged: 0, created_keys: language === "en" ? (last ? 400 : 2000) : 0, skipped: last ? 100 : 0, left_out: language === "vi" ? [{ key: "days", language, reason: "has no other" }] : [], next_offset: last ? null : offset + 2000 };
  });
  const steps = [];
  const file = new File(["key,en,vi"], "all.csv");
  const sum = await importFile("app", file, { format: "csv", tags: ["en", "vi"], total: 4500, going: () => true, onStep: (part) => steps.push(Math.round(part * 100)) });
  assert.deepEqual(sent.map((b) => `${b.language} ${b.offset}`), ["en 0", "en 2000", "en 4000", "vi 0", "vi 2000", "vi 4000"]);
  assert.deepEqual([sum.languages, sum.total_entries, sum.inserted, sum.created_keys, sum.skipped, sum.left_out.length], [2, 4400, 8800, 4400, 100, 1]);
  assert.deepEqual(steps, [22, 44, 50, 72, 94, 100]);
  // it stops where the page was left
  assert.equal(await importFile("app", file, { format: "csv", tags: ["en"], going: () => false }), null);
  // a server that takes a file in one request says nothing of a next part, and one that stands still is not asked for ever
  for (only of [{}, { next_offset: 0 }]) {
    sent.length = 0;
    await importFile("app", file, { format: "csv", tags: ["en"], going: () => true });
    assert.equal(sent.length, 1);
  }
});

// ---------- in a browser ----------

const TEXTS = { "home.buy": { en: "Buy ticket", vi: "Mua vé" }, "home.seat": { en: "Seat", vi: "Ghế" } };
const file = (name, content) => ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(content) });
const choose = (s, given) => s.page.locator("[data-chooser]").setInputFiles(given);
const says = (s) => s.page.locator(".look__says");
const submit = (s) => s.page.locator('[data-in] [type="submit"]');
const save = async (s) => {
  const [download] = await Promise.all([s.page.waitForEvent("download"), s.page.locator("[data-save]").click()]);
  const parts = [];
  for await (const part of await download.createReadStream()) parts.push(part);
  return [download.suggestedFilename(), Buffer.concat(parts)];
};

test("a file shows its format, its language and what would change, and only then goes in", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const s = await open(world.owner, world.slug, "/io");
  const asked = await standIn(s.page, "import", looksLike("json", { inserted: 1, updated: 1 }));
  await choose(s, file("vi.json", '{"home":{"buy":"Mua ngay","gate":"Cổng"}}'));
  await until(() => s.focused(), (now) => now === "Import as Tiếng Việt");
  assert.equal(await s.focused(), "Import as Tiếng Việt", "Enter is all that is left");
  assert.equal(await s.page.locator("[data-format-of]").getAttribute("aria-label"), "Format: JSON");
  assert.match(await says(s).innerText(), /2 strings\s*1 new\s*1 changed/);
  assert.deepEqual(asked.map((b) => [b.dry_run, b.file_name, b.language]), [[true, "vi.json", "vi"]]);
  assert.equal((await world.texts("vi"))["home.buy"], "Mua vé", "nothing is written yet");

  // another language is looked at anew, and what was said of the one before goes
  await s.page.locator('[data-in-langs] [data-tag="ja"]').focus();
  await s.page.keyboard.press("Enter");
  await until(async () => asked.length, (n) => n === 2);
  assert.equal(asked[1].language, "ja");
  assert.equal(await submit(s).innerText(), "Import as 日本語");
  await says(s).getByText("2 strings").waitFor();
  assert.equal(await s.page.evaluate(() => document.activeElement.dataset.tag), "ja", "the keyboard stays where it was");
  await s.page.locator('[data-in-langs] [data-tag="vi"]').click();
  // another namespace too
  await s.page.locator('[data-in] [name="namespace"]').fill("shop");
  await s.page.locator('[data-in] [name="namespace"]').blur();
  await until(async () => asked.at(-1).namespace, (n) => n === "shop");
  await s.page.locator('[data-in] [name="namespace"]').fill("default");
  await submit(s).click();
  await s.page.locator(".tally").waitFor();
  const sent = asked.at(-1);
  assert.deepEqual([sent.format, sent.language, sent.namespace, sent.dry_run, sent.file_name], ["json", "vi", "default", undefined, undefined]);
  assert.equal(await s.focused(), "2 strings in");
  assert.deepEqual(await world.texts("vi"), { "home.buy": "Mua ngay", "home.seat": "Ghế", "home.gate": "Cổng" });
  await s.close();
});

test("a table goes in for the languages that it has and that somebody leaves on", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const languages = [{ tag: "en", language: "en" }, { tag: "vi_VN", language: "vi" }, { tag: "ja", language: "ja" }, { tag: "fr", language: null }];
  const s = await open(world.owner, world.slug, "/io");
  const looks = looksLike("csv", { total: 4500, languages });
  const asked = await standIn(s.page, "import", looks);
  // every part of the file is stood in for, as none of it goes into the project
  await s.page.route("**/import", async (route) => {
    const body = route.request().postDataJSON();
    if (body.dry_run) return route.fallback();
    asked.push(body);
    return route.fulfill({ json: { format: "csv", language: body.language, total_entries: 4500, inserted: 500, updated: 0, unchanged: 1000, created_keys: 0, next_offset: body.offset < 4000 ? body.offset + 2000 : null } });
  });
  await choose(s, file("translations.csv", "key,en,vi_VN,ja,fr\nhome.buy,Buy,Mua,買う,Acheter\n"));
  await until(() => submit(s).innerText(), (now) => now === "Import 3 languages");
  assert.equal(await submit(s).innerText(), "Import 3 languages");
  assert.match(await s.page.locator("[data-in]").innerText(), /4,500 strings[\s\S]*Not in this project: Français/);
  assert.equal(asked[0].language, undefined);
  await s.page.locator('[data-in-langs] [data-tag="en"]').click();
  assert.equal(await submit(s).innerText(), "Import 2 languages");
  await submit(s).click();
  await s.page.locator(".tally").waitFor();
  const sent = asked.filter((b) => !b.dry_run);
  assert.deepEqual(sent.map((b) => `${b.language} ${b.offset}`).sort(), ["ja 0", "ja 2000", "ja 4000", "vi 0", "vi 2000", "vi 4000"]);
  assert.match(await s.text(".tally"), /3,000 new|new 3,000/);
  await s.page.locator("[data-reset]").click();

  // with none left on there is nothing to import
  await choose(s, file("translations.csv", "key,en,vi_VN,ja,fr\n"));
  await until(() => submit(s).innerText(), (now) => now === "Import 3 languages");
  for (const tag of ["en", "vi", "ja"]) await s.page.locator(`[data-in-langs] [data-tag="${tag}"]`).click();
  assert.equal(await submit(s).isDisabled(), true);
  await s.close();
});

test("a format can be chosen when the name tells none, and changed when it tells a wrong one", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const s = await open(world.owner, world.slug, "/io");
  let down = true;
  await s.page.route("**/import", (route) => {
    const { file_name: name } = route.request().postDataJSON();
    if (name === "down.json" && down) return route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Not now." } } });
    if (name && name !== "down.json") return route.fulfill({ status: 400, json: { error: { code: "validation", message: "Cannot tell the format", details: { field: "format" } } } });
    return route.fallback();
  });
  await choose(s, file("texts", "home.buy=Mua ngay"));
  await s.page.getByText("Which format is it?").waitFor();
  assert.equal(await submit(s).isDisabled(), true);
  assert.equal(await s.page.locator("[data-in] .oops").isVisible(), false);
  await until(() => s.focused(), (now) => now === "Choose the format");
  await s.page.keyboard.press("Enter");
  await s.page.getByRole("menuitem", { name: /^PO/ }).waitFor();
  assert.equal(await s.page.getByRole("menuitem").count(), FORMATS.length);
  // this file is none, and the server says so
  await s.page.getByRole("menuitem", { name: /^PO/ }).click();
  await s.page.locator("[data-in] .oops").waitFor();
  assert.equal(await submit(s).isDisabled(), true);
  assert.equal(await s.focused(), "Format: PO");
  await s.page.keyboard.press("Enter");
  assert.match(await s.focused(), /^PO/, "the list opens at the one that is chosen");
  await s.page.keyboard.press("Escape");

  // JSON in a file that is named otherwise
  await choose(s, file("texts.txt", '{"home.buy":"Mua ngay"}'));
  await s.page.getByText("Which format is it?").waitFor();
  await s.page.locator("[data-format-of]").click();
  await s.page.getByRole("menuitem", { name: /^Flat JSON/ }).click();
  await says(s).getByText("1 string", { exact: true }).waitFor();
  assert.equal(await submit(s).isDisabled(), true, "nothing says which language it is");
  await s.page.locator('[data-in-langs] [data-tag="vi"]').click();
  await submit(s).click();
  await s.page.locator(".tally").waitFor();
  assert.equal((await world.texts("vi"))["home.buy"], "Mua ngay");

  // a server that is not there for a moment is asked again
  await standIn(s.page, "import", looksLike("json", { total: 1 }));
  await s.page.route("**/import", (route) => (down ? route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "Not now." } } }) : route.fallback()));
  await choose(s, file("vi.json", '{"home":{"buy":"Mua"}}'));
  await s.page.locator("[data-in] .oops").getByText("Not now.").waitFor();
  down = false;
  await submit(s).click();
  await until(() => submit(s).innerText(), (now) => now === "Import as Tiếng Việt");
  assert.equal(await submit(s).innerText(), "Import as Tiếng Việt");
  await s.close();
});

test("a workbook goes in and comes out as its bytes, and shows as a table", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  const bytes = Buffer.from([80, 75, 3, 4, 0, 255, 13, 10]);
  const s = await open(world.owner, world.slug, "/io");
  const taken = await standIn(s.page, "import", looksLike("xlsx", { languages: [{ tag: "vi", language: "vi" }] }));
  await choose(s, file("texts.xlsx", bytes));
  await until(() => submit(s).innerText(), (now) => now === "Import as Tiếng Việt");
  assert.equal(taken[0].data, bytes.toString("base64"));

  const asked = await standIn(s.page, "export", (body) =>
    body.format === "xlsx"
      ? { format: "xlsx", encoding: "base64", data: bytes.toString("base64"), total_entries: 2, left_out: [] }
      : { format: "csv", encoding: "text", data: 'key,en,vi,ja\nhome.buy,"Buy ""a"" ticket,\nnow",Mua vé,\nhome.seat,Seat,Ghế,\n', total_entries: 2, left_out: [] },
  );
  await s.page.locator('[data-kind="table"]').click();
  await s.page.locator(".cells td").first().waitFor();
  assert.deepEqual(await s.page.locator(".cells tr").evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent))), [["key", "en", "vi", "ja"], ["home.buy", 'Buy "a" ticket,\nnow', "Mua vé", ""], ["home.seat", "Seat", "Ghế", ""]]);
  assert.deepEqual(asked.map((b) => [b.format, b.language]), [["csv", undefined]], "all languages, read as CSV");
  const [name, data] = await save(s);
  assert.equal(name, "translations.xlsx");
  assert.deepEqual(data, bytes);
  assert.equal(await s.page.locator("[data-command] [data-copy]").getAttribute("data-copy"), `locodeck pull --project ${world.slug} --format xlsx`);

  // some of the languages, and one at least
  await s.page.locator('[data-format="csv"]').click();
  await s.page.locator('[data-out-langs] [data-tag="en"]').click();
  await until(async () => asked.at(-1).language, (l) => String(l) === "vi,ja" || String(l) === "ja,vi");
  assert.deepEqual([...asked.at(-1).language].sort(), ["ja", "vi"]);
  await s.page.locator('[data-out-langs] [data-tag="ja"]').click();
  await s.page.locator('[data-out-langs] [data-tag="vi"]').click();
  assert.equal(await s.page.locator('[data-out-langs] [data-tag="vi"]').getAttribute("aria-pressed"), "true");
  assert.equal(await s.text("[data-file]"), "vi.csv");
  assert.equal(await s.page.locator("[data-command] [data-copy]").getAttribute("data-copy"), `locodeck pull --project ${world.slug} --lang vi --format csv`);
  await until(async () => s.text("[data-body]"), (text) => text.includes("Mua vé"));
  // back to a format with one language
  await s.page.locator('[data-kind="other"]').click();
  assert.equal(await s.text("[data-out-langs] [aria-pressed=true]"), "JA");
  assert.equal(await s.text("[data-file]"), "ja.po");
  await until(async () => s.text("[data-body]"), (text) => text.includes("msgid"));
  assert.match(await s.text("[data-body]"), /msgid/);
  await s.close();
});

test("a project without strings shows what a dropped file is, and can get its language with it", { skip: SKIP, timeout: 60_000 }, async () => {
  const owner = await signUp("bring");
  const project = await newProject(owner, "bring", ["vi"]);
  const s = await open(owner, project.slug, "");
  await s.page.locator('[data-bring="file"]').waitFor();
  let failing = true;
  await standIn(s.page, "import", looksLike("json"));
  await s.page.route("**/import", (route) => (failing && !route.request().postDataJSON().dry_run ? route.fulfill({ status: 500, json: { error: { code: "internal", message: "Something broke." } } }) : route.fallback()));
  // dropped anywhere on the page
  await s.page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['{"home":{"buy":"Kaufen","seat":"Platz"}}'], "de.json"));
    document.querySelector(".page").dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  });
  const go = s.page.locator("[data-go]");
  await until(() => go.innerText(), (now) => now === "Import as Deutsch");
  assert.deepEqual(await s.page.locator("[data-in-langs] [data-tag]").evaluateAll((all) => all.map((b) => [b.dataset.tag, b.ariaPressed])), [["de", "true"], ["en", "false"], ["vi", "false"]]);
  assert.deepEqual((await project.ok("GET", "")).languages.map((l) => l.tag).sort(), ["en", "vi"], "nothing is added yet");
  await go.click();
  await s.page.locator('[data-bring="file"] .oops').getByText("Something broke.").waitFor();
  assert.equal(await go.innerText(), "Import as Deutsch", "the file is still there");
  failing = false;
  await go.click();
  await s.message("2 strings in");
  const { languages } = await project.ok("GET", "");
  assert.deepEqual(languages.map((l) => l.tag).sort(), ["de", "en", "vi"]);
  await s.close();
});

test("strings that were chosen come out in one table with the languages of the page", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TEXTS);
  await world.project.ok("POST", "/comments", { namespace: "default", key: "home.buy", language: "vi", text: "One" });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  const asked = await standIn(s.page, "export", () => ({ format: "xlsx", encoding: "base64", data: "UEsDBA==", total_entries: 1, left_out: [] }));
  await s.page.locator('[data-filter="talk"]').click();
  await until(() => s.page.locator(".srow[data-id]").count(), (n) => n === 1);
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.page.locator('[data-act="export"]').click();
  await s.page.locator('.asks [data-kind="table"]').click();
  assert.deepEqual(await s.page.locator(".asks [data-lang] [aria-pressed=true]").evaluateAll((all) => all.map((b) => b.dataset.tag)), ["en", "vi"]);
  await s.page.locator('.asks [data-lang] [data-tag="ja"]').click();
  await s.page.locator('.asks [data-lang] [data-tag="en"]').click();
  const [download] = await Promise.all([s.page.waitForEvent("download"), s.page.locator('.asks [type="submit"]').click()]);
  assert.equal(download.suggestedFilename(), "translations.xlsx");
  assert.deepEqual([asked[0].format, [...asked[0].language].sort(), asked[0].keys], ["xlsx", ["ja", "vi"], [{ namespace: "default", key: "home.buy" }]]);
  await s.close();
});

test("the page of files has room on every screen, with a file in it too", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TEXTS, { languages: ["vi", "ja", "de", "fr", "pt-BR", "zh-Hans"] });
  for (const width of [320, 390, 768, 1280, 1440]) {
    const s = await open(world.owner, world.slug, "/io", { width, height: 800, touch: width < 800 });
    await standIn(s.page, "import", looksLike("csv", { total: 1200, languages: ["en", "vi", "ja", "de", "fr", "pt-BR", "zh-Hans", "ko"].map((tag) => ({ tag, language: tag === "ko" ? null : tag })) }));
    await choose(s, file(`translations-of-the-app-${"and-its-website-".repeat(4)}2026.csv`, "key,en\n"));
    await until(() => submit(s).innerText(), (now) => now === "Import 7 languages");
    for (const { id } of GROUPS) {
      await s.page.locator(`[data-kind="${id}"]`).click();
      if (width < 800) assert.deepEqual(await tooSmall(s.page), [], `${width} px, ${id}`);
      else assert.ok(await s.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width} px, ${id}`);
    }
    await s.close();
  }
});
