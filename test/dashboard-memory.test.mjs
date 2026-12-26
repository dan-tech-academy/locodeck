// The memory in the dashboard: what it has beside a string, what it filled by itself, what AI read for a text,
// and the page of the account with the translations from files. What needs no page runs in Node, the rest in
// Chromium (test/browser-dashboard.mjs).
import "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, newProject } from "./strings-api.mjs";
import { SKIP, contrast, newWorld, open, tooSmall, until } from "./browser-dashboard.mjs";

globalThis.location ??= { origin: "https://locodeck.test", hash: "" };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { differences } = await import("../public/js/views/matches.js");
const { filesOf } = await import("../public/js/views/memory.js");
const { saysFilled } = await import("../public/js/views/shared.js");
const { whatWasRead } = await import("../public/js/views/string-editor.js");
const { readTmx } = await import("../worker/memory/tmx.ts");

test("what differs between two texts is marked by the word, and nothing of the text is lost", () => {
  const marked = (text, other) => differences(text, other).map((part, i) => (i % 2 ? `[${part}]` : part)).join("");
  assert.equal(marked("Cancel your trip", "Cancel your ticket"), "Cancel your [trip]");
  assert.equal(marked("Cancel this ticket", "Cancel your ticket"), "Cancel [this] ticket");
  // where the other one has more there is a mark without a word
  assert.equal(marked("Cancel ticket", "Cancel your ticket"), "Cancel []ticket");
  assert.equal(marked("Pay by card", "Pay by card or in cash"), "Pay by card[]");
  for (const [text, other] of [["a", ""], ["", "a"], ["one two three", "three two one"], ["{name}, hi!", "Hi {name}"], ["チケットを買う", "チケットを売る"]]) {
    assert.equal(differences(text, other).join(""), text);
  }
});

test("entries that were deleted come back as they were, each under its file", () => {
  const at = "2025-03-01T10:20:30.000Z";
  const entries = [
    { source_language: "en", source: 'A <b>"bus"</b> & {name}', language: "vi", text: "Xe\r\nbuýt \u00a0", file: "a.tmx", updated_at: at },
    { source_language: "de", source: "Fahrschein", language: "vi", text: "Vé", file: "b & c.tmx", updated_at: at },
    { source_language: "en", source: "  Stop  ", language: "ar", text: " محطة ", file: "a.tmx", updated_at: at },
  ];
  const files = filesOf(entries);
  assert.deepEqual(files.map((it) => [it.name, it.count]), [["a.tmx", 2], ["b & c.tmx", 1]]);
  const back = files.flatMap(({ name, data }) => {
    const { units, unread, unformatted } = readTmx(data);
    assert.deepEqual([unread, unformatted], [[], 0]);
    return units.map((unit) => ({ source_language: unit.language, source: unit.source, language: unit.translations[0].language, text: unit.translations[0].text, file: name, updated_at: unit.changed }));
  });
  const sorted = (list) => list.map((it) => JSON.stringify(it)).sort();
  assert.deepEqual(sorted(back), sorted(entries));
  // the server takes 10,000 translations a file
  assert.deepEqual(filesOf(Array.from({ length: 12_000 }, (_, i) => ({ ...entries[0], source: `Bus ${i}` }))).map((it) => it.count), [5000, 5000, 2000]);
});

test("what AI read and what the memory filled is said in a few words", () => {
  const read = { pictures: 2, near: ["home.a", "home.b", "home.c", "home.d"], earlier: false, memory: 1, note: true, about: false, description: false, terms: 0 };
  assert.deepEqual(whatWasRead(read).map((it) => it.say), ["2 pictures", "4 strings near it", "1 from the memory", "the note of the language"]);
  assert.deepEqual(whatWasRead(null), []);
  assert.equal(saysFilled(12, 0, 0), "");
  assert.equal(saysFilled(12, 5, 1), "5 from the memory. 1 text stays missing, as the AI had no answer");
  assert.equal(saysFilled(5, 5, 0), "All from the memory");
});

// ---------- in a browser ----------

const LONG = "Choose how many tickets you want to buy, check the date and the time of your trip, and pay by card or in cash at any station before you get on the bus.";
// A project, and another one of the same owner whose texts are in the memory.
async function twoProjects(texts, before, languages = ["vi", "ar"]) {
  const world = await newWorld(texts, { languages });
  const other = await newProject(world.owner, `before-${world.slug.slice(0, 8)}`, languages);
  await other.write(Object.fromEntries(Object.entries(before).map(([key, of]) => [`default/${key}`, of])));
  return { ...world, other };
}
const BEFORE = {
  a: { en: "Cancel your trip", vi: "Hủy chuyến đi", ar: "إلغاء رحلتك" },
  b: { en: "Cancel your ticket?", vi: "Hủy vé của bạn?", ar: "هل تريد إلغاء تذكرتك؟" },
  c: { en: "Cancel your tickets", vi: "Hủy các vé của bạn", ar: "إلغاء تذاكرك" },
  d: { en: "Cancel your order", vi: "Hủy đơn hàng", ar: "إلغاء طلبك" },
  e: { en: "Cancel this ticket", vi: "Hủy vé này", ar: "إلغاء هذه التذكرة" },
  f: { en: LONG.replace("by card or in cash", "by card"), vi: "Chọn số vé bạn muốn mua, kiểm tra ngày và giờ của chuyến đi, rồi thanh toán bằng thẻ tại bất kỳ bến nào trước khi lên xe buýt.", ar: "اختر عدد التذاكر التي تريد شراءها، وتحقق من تاريخ ووقت رحلتك، وادفع بالبطاقة في أي محطة قبل الصعود إلى الحافلة." },
};
const top = (box) => box.locator("textarea").evaluate((node) => Math.round(node.getBoundingClientRect().top));

test("the memory stands beside the string, best first: one press takes a text, one more brings back what was there", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await twoProjects({ "a.cancel": { en: "Cancel your ticket", vi: "Hủy" }, "b.none": { en: "Central station" }, "c.long": { en: LONG } }, BEFORE);
  let letGo;
  const gate = new Promise((ok) => (letGo = ok));
  const s = await open(world.owner, world.slug, "/translations?langs=vi", {
    before: (page) => page.route("**/memory?*", async (route) => { await gate; await route.fallback(); }),
  });
  const box = await s.write("a.cancel", "vi");
  const [at, save] = [await top(box), await box.locator("[type=submit]").boundingBox()];
  letGo();
  await box.locator(".match").first().waitFor();
  assert.deepEqual([await top(box), (await box.locator("[type=submit]").boundingBox()).y], [at, save.y], "what comes late moves neither the field nor the buttons");
  assert.equal(await box.locator(".match").count(), 5);
  const scores = (await s.texts(".match__score")).map((t) => parseInt(t, 10));
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  assert.ok(scores[0] >= 90 && scores[0] < 100);
  assert.match(await box.locator(".match").first().innerText(), /Hủy vé của bạn\?[\s\S]*Cancel your ticket\?[\s\S]*before-/);

  await box.locator(".match").first().click();
  assert.equal(await box.locator("textarea").inputValue(), "Hủy vé của bạn?");
  assert.equal(await box.locator(".match").first().getAttribute("aria-pressed"), "true");
  await box.locator(".match").nth(1).click();
  await box.locator(".match").nth(1).click();
  assert.equal(await box.locator("textarea").inputValue(), "Hủy", "what was there before the first of them");
  // it is an edit like any other
  await box.locator(".match").nth(1).click();
  await s.page.keyboard.press("Control+z");
  assert.notEqual(await box.locator("textarea").inputValue(), "Hủy các vé của bạn");
  // by keyboard too
  await box.locator(".match").nth(1).focus();
  await s.page.keyboard.press("Enter");
  await s.page.keyboard.press("Control+Enter");
  assert.equal(await until(async () => (await world.texts("vi"))["a.cancel"], (text) => text !== "Hủy"), "Hủy các vé của bạn");

  const none = await s.write("b.none", "vi");
  await s.page.waitForLoadState("networkidle");
  assert.ok(await none.locator("[data-matches]").isHidden(), "nothing is said when there is nothing");
  const one = await s.write("c.long", "vi");
  await one.locator(".match").waitFor();
  assert.equal(await one.locator(".match").count(), 1);
  assert.equal(await one.locator(".match__source mark").count(), 1, "the place of the words that it lacks");
  await s.close();
});

test("a match in a language from right to left reads that way, and nothing stands outside on a small phone", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await twoProjects({ "a.cancel": { en: "Cancel your ticket" }, "c.long": { en: LONG } }, BEFORE);
  const s = await open(world.owner, world.slug, "/translations?langs=ar", { width: 320, height: 640, touch: true });
  for (const key of ["a.cancel", "c.long"]) {
    const box = await s.write(key, "ar");
    await box.locator(".match").first().waitFor();
    assert.equal(await box.locator(".match [lang=ar]").first().evaluate((node) => getComputedStyle(node).direction), "rtl");
    assert.equal(await box.locator(".match__source").first().evaluate((node) => getComputedStyle(node).direction), "ltr");
    assert.deepEqual((await tooSmall(s.page)).filter((it) => !/^(a|c)\./.test(it)), []);
    await s.page.keyboard.press("Escape");
  }
  await s.close();
});

test("a new string is filled from what was approved before, and says so", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await twoProjects({ "a.one": { en: "One" } }, { x: { en: "Where to?", vi: "Đi đâu?" } }, ["vi"]);
  await world.other.ok("POST", "/translations/review", { namespace: "default", key: "x", language: "vi", action: "approve" });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  await s.page.getByRole("button", { name: "New string" }).click();
  await s.page.locator(".newrow textarea").first().fill("Where to?");
  await s.page.keyboard.press("Control+Enter");
  await s.page.locator(".cell__text").filter({ hasText: "Đi đâu?" }).waitFor();
  const key = await s.page.locator(".srow[data-id]").filter({ hasText: "Đi đâu?" }).locator('[data-nav="pick"]').getAttribute("aria-label");
  const box = await s.write(key, "vi");
  await box.getByRole("button", { name: "History" }).click();
  await box.locator(".hist li").first().waitFor();
  assert.match(await s.text(".hist"), /Đi đâu\? Memory, /);
  await s.close();
});

test("the history of a text of AI says what was read for it, and pictures what AI saw in them", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ "a.buy": { en: "Buy", vi: "Mua" } }, { languages: ["vi"] });
  // a white picture of one point
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  for (const name of ["shop.png", "map.png", "new.png"]) {
    const res = await fetch(`${process.env.LOCODECK_TEST_BASE}/v1/projects/${world.slug}/keys/a.buy/screenshots?namespace=default&filename=${name}`, { method: "POST", headers: { authorization: `Bearer ${world.owner.token}`, "content-type": "image/png" }, body: png });
    assert.equal(res.status, 201);
  }
  const s = await open(world.owner, world.slug, "/translations?langs=vi", {
    before: async (page) => {
      await page.route("**/translations/history?*", (route) =>
        route.fulfill({ json: { data: [
          { id: "2", old_text: null, new_text: "Mua", actor_type: "machine", actor_name: null, created_at: new Date().toISOString(), context: { model: "anthropic/claude-sonnet-5.6", pictures: 1, near: ["a.pay", "a.stop"], earlier: false, memory: 0, note: true, about: true, description: false, terms: 1 } },
        ] } }));
      await page.route("**/screenshots?*", async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        for (const it of body.data || []) it.seen = { "shop.png": "A large button under the timetable.", "map.png": "", "new.png": null }[it.filename];
        await route.fulfill({ response: res, json: body });
      });
    },
  });
  const box = await s.write("a.buy", "vi");
  await box.getByRole("button", { name: "History" }).click();
  await box.locator(".hist__read").waitFor();
  assert.match(await box.locator("li", { has: s.page.locator(".hist__read") }).innerText(), /AI \(Claude Sonnet 5\.6\), /);
  assert.deepEqual(await s.texts(".hist__read > span"), ["1 picture", "2 strings near it", "1 word of the glossary", "the note of the language", "about the app"]);
  await s.page.keyboard.press("Escape");
  await s.row("a.buy").getByRole("button", { name: /^More/ }).click();
  await s.page.getByRole("menuitem", { name: /Pictures/ }).click();
  await s.page.locator(".shot__seen").first().waitFor();
  assert.deepEqual((await s.texts(".shot__seen")).sort(), ["A large button under the timetable.", "This text is not in it"], "nothing is said of a picture that nobody read yet");
  await s.close();
});

test("the settings hold a note for each language and what the memory gives and gets", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld({ "a.buy": { en: "Buy", vi: "Mua" } });
  const reader = await world.join("rea", "view");
  const notes = { vi: "", ja: "Use です and ます." };
  const sent = [];
  // the notes of a server that has them
  const noted = async (page) => {
    await page.route(`**/v1/projects/${world.slug}`, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = await res.json();
      for (const l of body.languages) l.note = notes[l.tag] ?? "";
      return route.fulfill({ response: res, json: body });
    });
    await page.route("**/languages/*", async (route) => {
      const body = route.request().postDataJSON();
      if (route.request().method() !== "PATCH" || body.note === undefined) return route.fallback();
      sent.push([route.request().url().split("/").at(-1), body.note]);
      return route.fulfill({ json: { ok: true } });
    });
  };
  const s = await open(world.owner, world.slug, "/settings", { before: noted });
  const field = s.page.getByLabel("Tiếng Việt", { exact: true });
  await field.waitFor();
  for (const colorScheme of ["light", "dark"]) {
    await s.page.emulateMedia({ colorScheme });
    const least = await contrast(s.page, "form.note textarea", "::placeholder");
    assert.ok(least >= 4.5, `what a note can say, ${colorScheme}: ${least.toFixed(2)}`);
  }
  await field.fill("Say “bạn”.");
  await s.page.locator('[data-note="vi"] [type=submit]').click();
  await until(() => sent.length, Boolean);
  assert.deepEqual(sent, [["vi", "Say “bạn”."]]);
  await s.page.locator('[data-note="vi"] [type=submit]').waitFor({ state: "hidden" });
  // what is typed and not saved is kept when the page is left
  await s.page.getByLabel("日本語", { exact: true }).fill("Short.");
  await s.page.evaluate(() => (location.hash = "#/projects"));
  await until(() => sent.length, (n) => n === 2);
  assert.deepEqual(sent[1], ["ja", "Short."]);

  await s.page.goBack();
  const flip = (name) => s.page.getByRole("switch", { name });
  await flip("Fills what was approved before").click();
  await flip("Gives its texts to other projects").click();
  const now = await until(() => world.project.ok("GET", ""), (it) => !it.memory_fill && !it.shares_memory);
  assert.deepEqual([now.memory_fill, now.shares_memory], [false, false]);
  await s.close();

  // whoever may not change them reads those that are there; without notes there is no such tile
  const r = await open(reader, world.slug, "/settings", { before: noted });
  await r.page.locator(".set__notes").waitFor();
  assert.equal(await r.text(".set__notes .notes"), "JA 日本語 Use です and ます.");
  assert.equal(await r.page.locator(".set__notes textarea, [data-memory], [data-checks]").count(), 0);
  await r.close();
});

const tmx = (units) => Buffer.from(`<tmx version="1.4"><header srclang="en" datatype="plaintext" segtype="sentence" o-tmf="x" adminlang="en" creationtool="t" creationtoolversion="1"/><body>${units.map(([en, vi]) => `<tu><tuv xml:lang="en"><seg>${en}</seg></tuv><tuv xml:lang="vi"><seg>${vi}</seg></tuv></tu>`).join("")}</body></tmx>`);
const inMemory = async (owner) => (await call(owner.token, "GET", "/v1/memory?limit=200")).body;

test("translations of other tools come in as files, are found and deleted, and come back", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld({ "a.buy": { en: "Buy", vi: "Mua" } }, { languages: ["vi"] });
  await world.project.ok("POST", "/translations/review", { namespace: "default", key: "a.buy", language: "vi", action: "approve" });
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  await s.page.locator(".rail__me").click();
  await s.page.getByRole("menuitem", { name: "Memory" }).click();
  await s.page.getByText("Bring what you translated before").waitFor();
  const send = (...files) => s.page.setInputFiles("[data-files]", files.map(([name, units]) => ({ name, mimeType: "text/xml", buffer: tmx(units) })));
  await send(["trains.tmx", [["Platform", "Sân ga"], ["Return ticket", "Vé khứ hồi"], ["Empty", ""], ["Bad", "Hỏng {"]]]);
  await s.page.locator(".brought").waitFor();
  assert.equal(await s.text(".brought .tally"), "new 2");
  assert.deepEqual(await s.texts(".brought__out li"), ["1 is empty", "1 has braces or plurals that no app can read"]);
  assert.equal(await s.page.locator("[data-replace]").count(), 0);
  // what is there stays, until somebody wants the texts of the file
  await send(["buses.tmx", [["Return ticket", "Vé hai chiều"], ["Bus", "Xe buýt"]]]);
  await s.page.locator(".brought h2").filter({ hasText: "buses.tmx" }).waitFor();
  assert.equal(await s.text(".brought .tally"), "new 1 there already 1");
  assert.equal((await inMemory(world.owner)).data.find((it) => it.source === "Return ticket").text, "Vé khứ hồi");
  await s.page.locator("[data-replace]").click();
  await until(() => s.text(".brought .tally"), (text) => /changed/.test(text));
  assert.equal(await s.text(".brought .tally"), "new 0 changed 1 there already 1");
  await until(() => s.text("[data-full]"), (text) => text === "3 of 50,000");
  assert.equal(await s.text("[data-full]"), "3 of 50,000");

  // a file that cannot be read says why, and those before it are in
  await s.page.setInputFiles("[data-files]", [
    { name: "one.tmx", mimeType: "text/xml", buffer: tmx([["Map", "Bản đồ"]]) },
    { name: "two.tmx", mimeType: "text/xml", buffer: Buffer.from("no xml") },
  ]);
  await s.page.locator(".brought .oops").filter({ hasText: "two.tmx" }).waitFor();
  assert.equal(await s.text(".brought .tally"), "new 1");
  await s.page.getByRole("button", { name: "Close" }).click();
  assert.equal(await s.page.locator(".brought").count(), 0);

  await s.page.getByLabel("Search the memory").fill("vé");
  await until(() => s.page.locator(".memo").count(), (n) => n === 1);
  await s.page.locator('.memo [data-pick]').click();
  const before = await inMemory(world.owner);
  await s.page.locator('[data-do="drop"]').click();
  await s.message("1 translation deleted");
  assert.equal((await inMemory(world.owner)).total, 3);
  await s.undo("1 translation back");
  await until(() => s.page.locator(".memo").count(), (n) => n === 1);
  const plain = ({ data }) => data.map(({ source, text, file }) => `${source}|${text}|${file}`).sort();
  assert.deepEqual(plain(await inMemory(world.owner)), plain(before));
  await s.page.getByLabel("Search the memory").fill("");
  await until(() => s.page.locator(".memo").count(), (n) => n === 4);

  // everything approved goes out as one file
  await s.page.locator("[data-out]").click();
  const [file] = await Promise.all([s.page.waitForEvent("download"), s.page.getByRole("menuitem", { name: "Everything approved" }).click()]);
  assert.equal(file.suggestedFilename(), "memory.tmx");
  const { units } = readTmx(readFileSync(await file.path()));
  assert.deepEqual(units.map((it) => it.source).sort(), ["Bus", "Buy", "Map", "Platform", "Return ticket"]);
  await s.close();
});

test("everything in the memory is deleted only after a question with its number, which counts anew", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(null, { languages: ["vi"] });
  const bring = (from, n, name) => call(world.owner.token, "POST", "/v1/memory/import", { name, data: String(tmx(Array.from({ length: n }, (_, i) => [`Bus ${from + i}`, `Xe ${from + i}`]))) });
  await bring(0, 260, "a.tmx");
  const s = await open(world.owner, world.slug, "#/memory");
  await s.page.locator(".memo").first().waitFor();
  const top = s.page.locator('[data-action="pick-shown"]');
  await top.click();
  await s.page.getByRole("button", { name: "Choose all 260" }).click();
  const btn = s.page.locator('[data-do="drop"]');
  await btn.click();
  await btn.filter({ hasText: "Delete 260?" }).waitFor();
  await bring(1000, 5, "b.tmx");
  await s.page.waitForTimeout(400);
  await btn.click();
  await btn.filter({ hasText: "Delete 265?" }).waitFor();
  assert.equal((await inMemory(world.owner)).total, 265);
  await s.page.waitForTimeout(400);
  await btn.click();
  await s.message("265 translations deleted");
  assert.equal((await inMemory(world.owner)).total, 0);
  await s.page.getByText("Bring what you translated before").waitFor();

  // all that a search finds is not everything, and can be taken back
  await bring(0, 120, "a.tmx");
  await call(world.owner.token, "POST", "/v1/memory/import", { name: "c.tmx", data: String(tmx([["Station", "Ga"]])) });
  await s.page.reload();
  await s.page.getByLabel("Search the memory").fill("xe");
  await until(() => s.text("[data-hits]"), (n) => n === "120");
  await s.page.locator(".memo").first().waitFor();
  await top.click();
  await s.page.getByRole("button", { name: "Choose all 120" }).click();
  await btn.click();
  await s.message("120 translations deleted");
  assert.deepEqual((await inMemory(world.owner)).data.map((it) => it.source), ["Station"]);
  await s.undo("120 translations back");
  assert.equal((await inMemory(world.owner)).total, 121);
  await s.close();
});

test("the memory fits a small phone, and every target takes a finger", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(null, { languages: ["vi"] });
  await call(world.owner.token, "POST", "/v1/memory/import", { name: "a file with a very long name that somebody gave it in another tool.tmx", data: String(tmx([["Donaudampfschifffahrtsgesellschaftskapitänsmütze", "Mũ thuyền trưởng"], ["Bus", "Xe"]])) });
  const s = await open(world.owner, world.slug, "#/memory", { width: 320, height: 640, touch: true });
  await s.page.locator(".memo").first().waitFor();
  assert.deepEqual(await tooSmall(s.page), []);
  // what a file brought, with a text that is another one there
  await s.page.setInputFiles("[data-files]", { name: "buses-of-the-city-and-all-around.tmx", mimeType: "text/xml", buffer: tmx([["Bus", "Xe buýt"], ["Broken {", "Hỏng {"]]) });
  await s.page.locator("[data-replace]").waitFor();
  assert.deepEqual(await s.page.locator(".brought").evaluate((tile) => [...tile.querySelectorAll("*")].filter((node) => node.getBoundingClientRect().right > tile.getBoundingClientRect().right - 12).map((node) => node.textContent.trim())), [], "all of it stands in its tile");
  assert.deepEqual(await tooSmall(s.page), []);
  await s.page.locator("[data-pick]").first().click();
  assert.deepEqual(await tooSmall(s.page), []);
  await s.close();
});
