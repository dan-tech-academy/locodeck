// The strings of the dashboard: choosing many of them, what can be done with those and how it is taken
// back, tags, the trash, and what each right leaves of it. The rules of choosing and of tags run in Node,
// the pages in Chromium through Playwright, which is no dependency of this repository: without it they
// are skipped.
import "./speak.mjs";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { d1 } from "./local-d1.mjs";
import { BASE, RUN, call, newProject, signUp } from "./strings-api.mjs";

globalThis.location ??= { origin: "https://locodeck.test", hash: "" };
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
const { chooser } = await import("../public/js/views/choose.js");
const { readTags, writeTags, tagProblem, sameTag } = await import("../public/js/views/tags.js");
const { exportName } = await import("../public/js/views/formats.js");
const { byWhom, saysDone, saysRenamed } = await import("../public/js/views/undo.js");
const { parseTagFilter } = await import("../worker/key-tags.ts");

async function launch() {
  let playwright;
  try {
    playwright = createRequire(import.meta.url)("playwright");
  } catch {
    return null;
  }
  return playwright.chromium.launch();
}
const browser = await launch();
after(() => browser?.close());
const SKIP = !browser
  ? "needs Playwright and its Chromium (npm install --no-save playwright && npx playwright install chromium)"
  : !process.env.LOCODECK_TEST_BASE && "needs the test server (run through npm test)";

// ---------- choosing ----------

test("strings are chosen one by one, as a range, all that are shown, and all that are found", () => {
  let rows = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
  const choice = chooser({ idOf: (row) => row.id, shown: () => rows });
  const ids = () => choice.items.map((row) => row.id).sort().join("");
  assert.deepEqual([choice.size, choice.state], [0, "none"]);
  choice.press(rows[1]);
  choice.press(rows[3], true);
  assert.deepEqual([ids(), choice.state], ["bcd", "some"]);
  // a range takes on what its beginning is, upwards too
  choice.press(rows[3]);
  assert.equal(ids(), "bc");
  choice.press(rows[1], true);
  assert.equal(ids(), "", "the range is let go like the string it began with");
  // without a beginning it is one press
  choice.clear();
  choice.press(rows[2], true);
  assert.equal(ids(), "c");
  choice.flipShown();
  assert.deepEqual([ids(), choice.state], ["abcde", "all"]);
  choice.flipShown();
  assert.equal(choice.size, 0);

  choice.takeEverything(2400);
  assert.deepEqual([choice.size, choice.everything, choice.state, choice.has({ id: "never seen" })], [2400, true, "all", true]);
  // one that is let go of leaves the ones on the page
  choice.press(rows[0]);
  assert.deepEqual([ids(), choice.everything, choice.size], ["bcde", false, 4]);
  // and what is gone from the list is not chosen any more
  rows = rows.slice(3);
  choice.keep();
  assert.equal(ids(), "de");

  // everything can be another number by now, which nobody has chosen; of nothing there is no everything
  choice.takeEverything(2400);
  const { turn } = choice;
  choice.recount(2300);
  assert.deepEqual([choice.size, choice.everything, choice.turn], [2300, true, turn]);
  choice.recount(0);
  assert.deepEqual([choice.size, choice.everything, choice.has(rows[0])], [0, false, false]);
  assert.notEqual(choice.turn, turn);
  choice.press(rows[0]);
  choice.recount(5);
  assert.equal(choice.size, 1, "what is chosen one by one is not counted anew");
});

test("a filter by tags reads as the server reads it", () => {
  for (const text of ["ios", "ios,-old,release-*", " ios , , -old ", "a,-a", "-", "--x", "a*b", "IOS,ios"]) {
    const mine = readTags(text);
    // whatever is kept of an address, the server takes
    assert.doesNotThrow(() => parseTagFilter(writeTags(mine) || null), text);
    assert.deepEqual(readTags(writeTags(mine)), mine, text);
  }
  assert.deepEqual(readTags("ios,-old,release-*"), [{ tag: "ios", not: false }, { tag: "old", not: true }, { tag: "release-*", not: false }]);
  assert.deepEqual(readTags("a,-a"), [{ tag: "a", not: true }], "named twice, the last one counts");
  assert.equal(writeTags(readTags("--x,a*b,-")), "");
  assert.equal(readTags(Array.from({ length: 80 }, (_, i) => `t${i}`).join()).length, 50);
  assert.ok(sameTag("Release", "release") && !sameTag("Ä", "ä"));
  assert.deepEqual(["ios", "-ios", "a,b", "a*", "x".repeat(61)].map((tag) => Boolean(tagProblem(tag))), [false, true, true, true, true]);
});

test("files and actions are named in plain words", () => {
  assert.equal(exportName({ format: "json", tag: "vi" }), "vi.json");
  assert.equal(exportName({ format: "arb", tag: "pt-BR", namespace: "" }), "app_pt_BR.arb");
  assert.equal(exportName({ format: "xcstrings", tag: "vi", part: 2 }), "Localizable.2.xcstrings");
  assert.equal(exportName({ format: "csv", tag: "vi", namespace: "checkout" }), "checkout.vi.csv");
  assert.equal(saysDone("approve", 1200), "1,200 texts approved");
  assert.equal(saysDone("delete", 1), "1 string deleted");
  assert.equal(byWhom({ type: "user", name: "Ana" }, true), "You");
  assert.equal(byWhom({ type: "oauth_app", name: "Claude" }), "Claude (connected app)");
  assert.equal(byWhom({ type: "api_key", name: null }), "API key");
  assert.equal(saysRenamed([{ key: "buy_2", renamed_from: "buy" }]), "buy is buy_2 now, as its name was taken");
  assert.equal(saysRenamed([]), "");
});

// ---------- in a browser ----------

let made = 0;
// An owner with a project in English, Vietnamese and Japanese. `texts` are by key, for each language.
async function newWorld(texts, { languages = ["vi", "ja"], tags = {} } = {}) {
  const n = ++made;
  const owner = await signUp(`ana-${n}`);
  const project = await newProject(owner, `strings-${n}`, languages);
  if (texts) await project.write(Object.fromEntries(Object.entries(texts).map(([key, of]) => [key.includes("/") ? key : `default/${key}`, of])));
  for (const [tag, keys] of Object.entries(tags)) await project.ok("POST", "/bulk", { action: "tag", tags: [tag], keys: keys.map((key) => ({ namespace: "default", key })) });
  const join = async (who, permission, held = null) => {
    const user = await signUp(`${who}-${n}`);
    const invite = await call(owner.token, "POST", "/v1/team/invites", { email: user.email, projects: [{ slug: project.slug, permission, languages: held }] });
    assert.equal(invite.status, 201, JSON.stringify(invite.body));
    const { status } = await call(user.token, "POST", `/v1/invites/${invite.body.id}/accept`, { token: new URLSearchParams(invite.body.url.split("?")[1]).get("t") });
    assert.ok(status < 300);
    return user;
  };
  const give = (user, permission, held = null) => call(owner.token, "PUT", `/v1/projects/${project.slug}/members/${user.id}`, { permission, languages: held });
  const texts_ = async (language) => Object.fromEntries((await project.ok("GET", `/translations/matrix?languages=${language}&limit=200`)).data.map((r) => [r.key, r.translations[language]?.text || (language === "en" ? r.base_text : "") || ""]));
  const states = async (language) => Object.fromEntries((await project.ok("GET", `/translations/matrix?languages=${language}&limit=200`)).data.map((r) => [r.key, r.translations[language]?.state]));
  const tagsNow = async () => Object.fromEntries((await project.ok("GET", "/translations/matrix?languages=en&limit=200")).data.map((r) => [r.key, r.tags.join()]));
  const keys = async () => (await project.ok("GET", "/translations/matrix?languages=en&limit=200")).data.map((r) => (r.namespace === "default" ? r.key : `${r.namespace}/${r.key}`)).sort();
  return { owner, project, slug: project.slug, join, give, texts: texts_, states, tagsNow, keys };
}
const TRIP = {
  "a.buy": { en: "Buy ticket", vi: "Mua vé", ja: "切符を買う" },
  "b.pay": { en: "Pay now", vi: "Trả ngay" },
  "c.late": { en: "The bus is late", vi: "Xe buýt trễ", ja: "バスが遅れています" },
  "d.stop": { en: "Next stop" },
};
// `n` strings whose keys and texts begin with `start`, in the source language only
async function imported(world, start, n) {
  for (let from = 0; from < n; from += 400) {
    const data = Object.fromEntries(Array.from({ length: Math.min(400, n - from) }, (_, i) => [`${start}.${String(from + i).padStart(4, "0")}`, `${start} ${from + i}`]));
    await world.project.ok("POST", "/import", { language: "en", format: "flat-json", data });
  }
}
// to the trash with all that a search finds, 500 at the most, as a colleague or `push --prune` does it
const trashed = (world, search) => world.project.ok("POST", "/bulk", { action: "delete", filter: { search } });
const inTrash = async (world, search = "") => (await world.project.ok("GET", `/trash?limit=1&search=${search}`)).total;

// Keeps the first request that fits waiting until `release`; `there` resolves once it has come.
async function holdBack(page, fits) {
  let [arrived, release] = [null, null];
  const there = new Promise((ok) => (arrived = ok));
  const gate = new Promise((ok) => (release = ok));
  let first = true;
  await page.route(
    (url) => fits.test(url.href),
    async (route) => {
      if (first) {
        first = false;
        arrived();
        await gate;
      }
      await route.fallback();
    },
  );
  return { there, release };
}

// No model runs here: copying the source text stands in for it, which can be undone as well. `meanwhile`
// hears of each request and may answer it otherwise.
async function standIn(page, world, meanwhile = () => null) {
  const sent = [];
  await page.route("**/translate", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const other = await meanwhile(sent.length, body);
    if (other) return route.fulfill(other);
    const { language, namespace, limit = 100, skip_keys = [], operation } = body;
    const missing = async (size) => world.project.ok("GET", `/translations/matrix?languages=${language}&missing=1&namespace=${namespace}&count=1&limit=${size}`);
    const keys = body.keys || (await missing(200)).data.map((r) => r.key).filter((key) => !skip_keys.includes(key)).slice(0, limit);
    const done = keys.length ? await world.project.ok("POST", "/bulk", { action: "copy", from: "en", languages: [language], only_missing: true, keys: keys.map((key) => ({ namespace, key })), ...(operation ? { operation } : {}) }) : { changed: 0, operation: null };
    return route.fulfill({ json: { namespace, translated: done.changed, failed_keys: [], deferred_keys: [], remaining_missing: (await missing(1)).total, operation: done.operation } });
  });
  return sent;
}
const refusal = (code, message, details, status) => ({ status, json: { error: { code, message, details } } });

const many = (n, vi = 0) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k.${String(i).padStart(4, "0")}`, { en: `Text ${i}`, ...(i < vi ? { vi: `Chữ ${i}` } : {}) }]));

async function open(user, slug, path = "/translations", { width = 1280, height = 900, touch = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", serviceWorkers: "block", hasTouch: touch, isMobile: touch, acceptDownloads: true });
  await context.addInitScript((token) => localStorage.setItem("locodeck_token", token), user.token);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  const asked = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  // a refusal that a test is about is an error of the network, and none of the page
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  page.on("request", (r) => r.url().includes("/v1/") && asked.push(`${r.method()} ${r.url().split(/\/v1/)[1]}`));
  await page.goto(`${BASE}/#/p/${slug}${path}`);
  if (path.startsWith("/translations")) await page.locator(".srow[data-id] :is(.cell, .src__text), .state").first().waitFor();
  const text = async (sel) => (await page.locator(sel).last().innerText()).replace(/\s+/g, " ").trim();
  const row = (key) => page.locator(".srow[data-id]").filter({ has: page.getByRole("checkbox", { name: key, exact: true }) });
  const self = {
    page,
    asked,
    text,
    row,
    box: (key) => page.getByRole("checkbox", { name: key, exact: true }),
    chosen: () => page.locator('.srow[aria-selected="true"] [data-nav="pick"]').evaluateAll((all) => all.map((b) => b.getAttribute("aria-label"))),
    count: async () => ((await page.locator(".dock").isVisible()) ? text(".dock__n") : ""),
    // the loud button of the open panel once it says how many
    loud: async (says) => {
      const btn = page.locator(".asks [type=submit]");
      await btn.filter({ hasText: says }).and(page.locator(":enabled")).waitFor();
      return btn;
    },
    act: (id) => page.locator(`[data-act="${id}"]`).click(),
    // the newest message, once it says this
    message: async (says) => {
      const toast = page.locator(".toast:not(.is-leaving)").filter({ hasText: says }).last();
      await toast.waitFor();
      return (await toast.innerText()).replace(/\s+/g, " ").trim();
    },
    undo: async (back) => {
      await page.locator(".toast:not(.is-leaving) [data-toast-action]").last().click();
      return self.message(back);
    },
    focused: () => page.evaluate(() => document.activeElement.getAttribute("aria-label") || document.activeElement.textContent.trim()),
    async close() {
      await context.close();
      assert.deepEqual(errors, []);
    },
  };
  return self;
}

test("one string, a range, all that are shown and all that are found are chosen, and the choice lasts while the list grows", { skip: SKIP }, async () => {
  const world = await newWorld(many(230, 40));
  const s = await open(world.owner, world.slug);
  assert.deepEqual(s.asked.filter((r) => /\/(tags|operations|bulk|trash)|count=1/.test(r)), [], "nothing is asked for before somebody chooses");
  await s.box("k.0001").click();
  assert.equal(await s.count(), "1 chosen");
  await s.box("k.0004").click({ modifiers: ["Shift"] });
  assert.deepEqual(await s.chosen(), ["k.0001", "k.0002", "k.0003", "k.0004"]);
  assert.equal(await s.page.evaluate(() => String(getSelection())), "", "a range marks no text");
  const top = s.page.locator('[data-action="pick-shown"]');
  assert.equal(await top.getAttribute("aria-checked"), "mixed");

  // more strings come in, and what was chosen stays so
  await s.page.locator("[data-more]").scrollIntoViewIfNeeded();
  await s.row("k.0150").waitFor();
  assert.equal(await s.count(), "4 chosen");
  // all that are shown now; and the ones that are not, with their number
  await s.page.reload();
  await s.row("k.0000").waitFor();
  await top.click();
  assert.equal(await s.count(), "100 chosen");
  await s.page.getByRole("button", { name: "Choose all 230" }).click();
  assert.equal(await s.count(), "All 230 chosen");
  assert.equal(s.asked.filter((r) => r.includes("count=1")).length, 1);
  await s.page.locator("[data-more]").scrollIntoViewIfNeeded();
  await s.row("k.0150").waitFor();
  assert.equal(await s.box("k.0150").getAttribute("aria-checked"), "true", "what comes in later is chosen too");
  // one that is let go of leaves the ones that are on the page
  const shown = await s.page.locator(".srow[data-id]").count();
  await s.box("k.0150").click();
  assert.equal(await s.count(), `${shown - 1} chosen`);

  // another filter is another list
  await s.page.locator('[data-filter="missing"]').click();
  await s.page.locator(".dock").waitFor({ state: "hidden" });
  assert.equal(await top.getAttribute("aria-checked"), "false");
  await s.close();
});

test("choosing works with the keyboard, and the focus stays where one expects it", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug);
  const { page } = s;
  const { keyboard } = page;
  await page.getByRole("searchbox", { name: "Search strings" }).focus();
  await keyboard.press("ArrowDown");
  await keyboard.press("Home");
  assert.equal(await s.focused(), "a.buy");
  await keyboard.press("Space");
  assert.equal(await s.count(), "1 chosen");
  assert.equal(await page.evaluate(() => document.activeElement.ariaChecked), "true");
  await keyboard.press("ArrowDown");
  await keyboard.press("ArrowDown");
  await keyboard.press("Shift+Space");
  assert.deepEqual(await s.chosen(), ["a.buy", "b.pay", "c.late"]);
  assert.equal(await s.focused(), "c.late");
  // Tab leads from the list into the bar, and Escape puts away first the question and then the choice
  await keyboard.press("Tab");
  assert.equal(await s.focused(), "Approve");
  await keyboard.press("Enter");
  await s.loud("Approve 5");
  assert.equal(await s.focused(), "JA, 日本語");
  await keyboard.press("Space");
  await s.loud("Approve 3");
  await keyboard.press("Escape");
  assert.equal(await s.focused(), "Approve");
  await keyboard.press("Enter");
  await s.loud("Approve 5");
  await keyboard.press("Tab");
  await keyboard.press("Tab");
  assert.equal(await s.focused(), "Approve 5");
  await keyboard.press("Enter");
  assert.equal(await s.message("approved"), "5 texts approved Undo");
  await page.waitForFunction(() => document.activeElement !== document.body);
  assert.deepEqual(await world.states("vi"), { "a.buy": "reviewed", "b.pay": "reviewed", "c.late": "reviewed", "d.stop": undefined });
  // the message can be answered without the mouse
  await keyboard.press("Control+z");
  await s.message("5 texts back");
  assert.equal((await world.states("vi"))["a.buy"], "translated");
  await page.locator("[data-act]").first().focus();
  await keyboard.press("Escape");
  await page.locator(".dock").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest(".strings"))), true);
  await s.close();
});

test("texts are approved, sent back, copied and cleared, each with its number before and its way back", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug);
  await s.page.locator('[data-action="pick-shown"]').click();
  const pick = (tag) => s.page.locator(`.asks [data-to] [data-tag="${tag}"]`).click();

  await s.act("approve");
  await pick("ja");
  await (await s.loud("Approve 3")).click();
  await s.message("3 texts approved");
  assert.equal(await s.count(), "4 chosen", "the same strings can be worked on");
  await s.act("approve");
  await s.page.getByRole("button", { name: "Send back 3" }).click();
  await s.message("3 texts sent back");
  assert.equal((await world.states("vi"))["a.buy"], "translated");
  await s.undo("3 texts back");
  assert.equal((await world.states("vi"))["a.buy"], "reviewed");

  // copying fills what is empty, and says what it would replace before it does
  await s.act("copy");
  await (await s.loud("Copy 3")).waitFor();
  await s.page.getByRole("switch", { name: "Empty ones only" }).click();
  await s.loud("Copy 8");
  assert.equal(await s.text(".asks [data-warn]"), "5 texts are replaced");
  await s.page.getByRole("switch", { name: "Empty ones only" }).click();
  await (await s.loud("Copy 3")).click();
  await s.message("3 texts copied");
  assert.deepEqual(await world.texts("ja"), { "a.buy": "切符を買う", "b.pay": "Pay now", "c.late": "バスが遅れています", "d.stop": "Next stop" });
  await s.undo("3 texts back");
  assert.equal((await world.texts("ja"))["d.stop"], "");

  await s.act("clear");
  await (await s.loud("Clear 5 texts")).click();
  await s.message("5 texts cleared");
  assert.deepEqual(Object.values(await world.texts("vi")), ["", "", "", ""]);
  // what somebody wrote since stays, and it is said
  await world.project.ok("PUT", "/translations", { namespace: "default", key: "a.buy", language: "vi", text: "Mua vé ngay" });
  assert.equal(await s.undo("4 texts back"), "4 texts back 1 was changed since, so it stays");
  assert.equal((await world.texts("vi"))["a.buy"], "Mua vé ngay");
  await s.close();
});

test("strings are tagged, moved and deleted, and what cannot be is told in plain words", { skip: SKIP }, async () => {
  const world = await newWorld({ ...TRIP, "shop/a.buy": { en: "Buy" } }, { tags: { ios: ["a.buy"] } });
  const s = await open(world.owner, world.slug);
  await s.page.locator(".srow[data-id]").first().waitFor();
  for (const key of ["b.pay", "c.late"]) await s.box(key).click();
  await s.box("a.buy").first().click();

  await s.act("tag");
  const field = s.page.getByRole("combobox", { name: "Tags" });
  // those of the project are offered, and a new one can be typed
  await s.page.getByRole("option", { name: "ios" }).click();
  await s.loud("Tag 2");
  await field.pressSequentially("release-2.1");
  await (await s.loud("Tag 3")).click();
  await s.message("3 strings tagged");
  assert.deepEqual(await world.tagsNow(), { "a.buy": "", "b.pay": "ios,release-2.1", "c.late": "ios,release-2.1", "d.stop": "" }, "the one in the other namespace is told apart");
  await s.act("tag");
  await field.pressSequentially("ios,");
  await s.page.getByRole("button", { name: "Take off 3" }).click();
  await s.message("3 strings untagged");
  await s.undo("3 strings back");
  assert.equal((await world.tagsNow())["b.pay"], "ios,release-2.1");

  await s.act("move");
  await s.page.locator('[data-space="shop"]').click();
  await s.loud("Move 2");
  assert.equal(await s.text(".asks [data-warn]"), "1 name is taken there");
  await (await s.loud("Move 2")).click();
  assert.equal(await s.message("2 strings moved"), "2 strings moved a.buy stays, as shop has a string of that name Undo");
  assert.deepEqual(await world.keys(), ["a.buy", "d.stop", "shop/a.buy", "shop/b.pay", "shop/c.late"]);
  await s.undo("2 strings back");

  await s.act("delete");
  await (await s.loud("Delete 3 strings")).click();
  assert.equal(await s.message("3 strings deleted"), "3 strings deleted In the trash for 30 days Undo");
  await s.page.locator(".dock").waitFor({ state: "hidden" });
  assert.deepEqual(await world.keys(), ["d.stop", "shop/a.buy"]);
  await s.undo("3 strings back");
  assert.equal((await world.keys()).length, 5);
  await s.row("b.pay").waitFor();
  await s.close();
});

test("thousands of strings go through as one action that shows how far it is, can be stopped, and is found again", { skip: SKIP }, async () => {
  const world = await newWorld(null);
  for (let from = 0; from < 1200; from += 400) await world.project.ok("POST", "/import", { language: "en", format: "flat-json", data: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`k.${String(from + i).padStart(4, "0")}`, `Text ${from + i}`])) });
  const s = await open(world.owner, world.slug);
  const sent = [];
  let release = null;
  await s.page.route("**/bulk", async (route) => {
    const body = route.request().postDataJSON();
    if (!body.dry_run) {
      sent.push(body);
      // the second request waits until the test has looked
      if (sent.length === 2 && !release) await new Promise((ok) => (release = ok));
    }
    await route.continue();
  });
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.page.getByRole("button", { name: "Choose all 1,200" }).click();
  await s.act("tag");
  await s.page.getByRole("combobox", { name: "Tags" }).fill("big");
  await (await s.loud("Tag 1,200")).click();
  const meter = s.page.getByRole("progressbar", { name: "Tagging" });
  await s.page.waitForFunction(() => document.querySelector(".dock [data-of]").textContent === "500 of 1,200");
  assert.deepEqual([await meter.getAttribute("aria-valuenow"), await meter.getAttribute("aria-valuemax")], ["500", "1200"]);
  await s.page.getByRole("button", { name: "Stop" }).click();
  release();
  assert.equal(await s.message("1,000 strings tagged"), "1,000 strings tagged Stopped before the rest Undo");
  assert.equal(sent.length, 2);
  assert.deepEqual([sent[0].filter, sent[0].operation, Boolean(sent[1].operation), Boolean(sent[1].cursor)], [{}, undefined, true, true]);

  // the message is gone, the action is not
  await s.page.reload();
  await s.row("k.0000").waitFor();
  await s.page.getByRole("button", { name: "Last actions" }).click();
  const surface = s.page.getByRole("dialog", { name: "Last actions" });
  assert.equal((await surface.locator(".did__say").first().innerText()).replace(/\s+/g, " "), "1,000 strings tagged You, just now");
  await surface.getByRole("button", { name: "Undo" }).first().click();
  await s.message("1,000 strings back");
  await surface.getByText("Undone").first().waitFor();
  assert.deepEqual((await world.project.ok("GET", "/tags")).data, []);
  await s.close();
});

test("while the list and the trash are on their way, their shapes stand there and nothing can be pressed", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce", serviceWorkers: "block" });
  await context.addInitScript((token) => localStorage.setItem("locodeck_token", token), world.owner.token);
  for (const [path, late] of [["/translations", "**/translations/matrix**"], ["/trash", "**/trash**"]]) {
    const page = await context.newPage();
    let release;
    const held = new Promise((ok) => (release = ok));
    await page.route((url) => url.pathname.startsWith("/v1/") && new RegExp(late.replaceAll("**", "")).test(url.pathname), async (route) => (await held, route.continue()));
    await page.goto(`${BASE}/#/p/${world.slug}${path}`);
    // the tools come before the rows, and the shapes stay under them
    if (path === "/translations") await page.locator('[data-action="tags"]').waitFor();
    await page.locator(".bone").first().waitFor();
    assert.equal(await page.locator('[data-nav="pick"], [data-pick], .dock:visible').count(), 0, path);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, path);
    release();
    await page.locator(".bone").first().waitFor({ state: "detached" });
    await page.close();
  }
  await context.close();
});

test("only the empty ones are filled, as one action, and it ends when the credits do", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug);
  // no model runs here: copying the source text stands in for it, which can be undone as well
  const sent = [];
  let broke = false;
  await s.page.route("**/translate", async (route) => {
    const { language, namespace, keys, only_missing, operation } = route.request().postDataJSON();
    sent.push({ language, keys, only_missing, operation });
    if (broke) return route.fulfill({ status: 402, json: { error: { code: "plan_limit", message: "2 credits are needed, and 1 is left.", details: { limit: "credits" } } } });
    const { body } = await call(world.owner.token, "POST", `/v1/projects/${world.slug}/bulk`, { action: "copy", from: "en", languages: [language], only_missing: true, keys: keys.map((key) => ({ namespace, key })), ...(operation ? { operation } : {}) });
    return route.fulfill({ json: { translated: body.changed, failed_keys: [], deferred_keys: [], remaining_missing: 0, operation: body.operation, credits: { spent: 2, plan_left: 1240, purchased: 0 } } });
  });
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.act("fill");
  await (await s.loud("Fill 3")).click();
  await s.message("3 texts filled");
  assert.deepEqual(sent.map(({ operation, ...rest }) => [rest.language, rest.keys.join(), rest.only_missing, Boolean(operation)]), [["ja", "b.pay,d.stop", true, false], ["vi", "d.stop", true, true]]);
  await s.undo("3 texts back");
  broke = true;
  await s.act("fill");
  await (await s.loud("Fill 3")).click();
  const said = await s.message("credits");
  assert.match(said, /2 credits are needed, and 1 is left\./);
  assert.equal(sent.length, 3, "what stopped one language stops the others");
  await s.close();
});

test("the chosen strings, or all that a filter finds, come out as a file", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP, { tags: { ios: ["a.buy", "b.pay"] } });
  const s = await open(world.owner, world.slug);
  const file = async (press) => {
    const [download] = await Promise.all([s.page.waitForEvent("download"), press()]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    return [download.suggestedFilename(), Buffer.concat(chunks).toString()];
  };
  await s.box("a.buy").click();
  await s.box("d.stop").click();
  await s.act("export");
  await s.page.locator('.asks [data-format="flat-json"]').click();
  await s.page.locator('.asks [data-lang] [data-tag="vi"]').click();
  const [name, data] = await file(async () => (await s.loud("Export 2")).click());
  assert.deepEqual([name, JSON.parse(data)], ["vi.json", { "a.buy": "Mua vé" }]);
  await s.close();

  // the page of files has the same tags and states, and the command says them
  await world.project.ok("POST", "/bulk", { action: "approve", languages: ["vi"], keys: [{ namespace: "default", key: "a.buy" }] });
  const f = await open(world.owner, world.slug, "/io");
  await f.page.locator('[data-out-langs] [data-tag="vi"]').click();
  await f.page.locator('[data-state="reviewed"]').click();
  await f.page.getByRole("button", { name: "Tags" }).click();
  await f.page.getByRole("button", { name: /^ios/ }).click();
  await f.page.keyboard.press("Escape");
  await f.page.waitForFunction(() => document.querySelector("[data-body]").textContent.includes("Mua vé") && !document.querySelector("[data-body]").textContent.includes("Trả ngay"));
  assert.equal(await f.page.locator("[data-command] [data-copy]").getAttribute("data-copy"), `locodeck pull --project ${world.slug} --lang vi --tag=ios --state reviewed`);
  await f.close();
});

test("tags stand under a key, filter the list with one press, and the address keeps the filter", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP, { tags: { ios: ["a.buy", "b.pay"], "release-2.0": ["b.pay"], "release-2.1": ["c.late"] } });
  const s = await open(world.owner, world.slug);
  const shown = () => s.page.locator('.srow[data-id] [data-nav="pick"]').evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")).join());
  const become = (keys) => s.page.waitForFunction((want) => [...document.querySelectorAll('.srow[data-id] [data-nav="pick"]')].map((b) => b.getAttribute("aria-label")).join() === want, keys);
  await s.row("a.buy").getByRole("button", { name: "Only ios" }).click();
  await become("a.buy,b.pay");
  assert.match(s.page.url(), /\?tag=ios$/);
  assert.equal(await s.row("b.pay").getByRole("button", { name: "Only ios" }).getAttribute("aria-pressed"), "true");

  // several, a start that some share, and without
  await s.page.getByRole("button", { name: "Tags", exact: true }).click();
  const surface = s.page.getByRole("dialog", { name: "Tags" });
  await surface.getByRole("searchbox").fill("release-");
  await surface.getByRole("button", { name: "release-*", exact: true }).click();
  await become("a.buy,b.pay,c.late");
  await surface.getByRole("button", { name: "Without release-2.0" }).click();
  await become("a.buy,c.late");
  await s.page.keyboard.press("Escape");
  assert.equal(await s.focused(), "Tags");
  assert.equal(decodeURIComponent(s.page.url().split("tag=")[1]), "ios,release-*,-release-2.0");
  // the address opens the same list, and each part of it can be let go
  const link = s.page.url().split("/translations")[1];
  await s.close();
  const again = await open(world.owner, world.slug, `/translations${link}`);
  assert.deepEqual(await again.page.locator('.srow[data-id] [data-nav="pick"]').evaluateAll((all) => all.map((b) => b.getAttribute("aria-label"))), ["a.buy", "c.late"]);
  await again.page.getByRole("button", { name: "Only ios, let go" }).click();
  await again.row("a.buy").waitFor({ state: "detached" });
  assert.equal(await again.focused(), "Search strings");
  assert.equal(await shown().catch(() => "closed"), "closed");
  // a new string gets the tag that the list is held to
  await again.page.goto(`${BASE}/#/p/${world.slug}/translations?tag=ios`);
  await again.row("a.buy").waitFor();
  await again.page.getByRole("button", { name: "New string" }).click();
  await again.page.locator('.newrow [name="key"]').fill("e.new");
  await again.page.getByRole("button", { name: "Add", exact: true }).click();
  await again.row("e.new").waitFor();
  assert.equal((await world.tagsNow())["e.new"], "ios");
  await again.close();
});

test("a string gets and loses tags on its own form, and a tag is renamed and taken off everywhere", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP, { tags: { ios: ["a.buy", "b.pay"], android: ["b.pay"] } });
  const s = await open(world.owner, world.slug);
  const { page } = s;
  await s.row("a.buy").getByRole("button", { name: "More for a.buy" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const field = page.getByRole("combobox", { name: "Tags" });
  await field.pressSequentially("and");
  await page.getByRole("option", { name: "android" }).waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Take off ios" }).click();
  await field.fill("-no");
  await page.keyboard.press("Enter");
  assert.equal(await s.text(".tagfield .oops"), "A tag cannot start with a hyphen.");
  await field.fill("Web");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await s.row("a.buy").getByRole("button", { name: "Only Web" }).waitFor();
  assert.equal((await world.tagsNow())["a.buy"], "android,Web");

  await page.getByRole("button", { name: "Tags", exact: true }).click();
  const surface = page.getByRole("dialog", { name: "Tags" });
  await surface.getByRole("button", { name: "Rename Web, or take it off" }).click();
  await page.keyboard.type("website");
  await page.keyboard.press("Enter");
  await surface.getByRole("button", { name: /^website/ }).waitFor();
  await s.row("a.buy").getByRole("button", { name: "Only website" }).waitFor();
  // taking one off everywhere can be undone like any other action
  await surface.getByRole("button", { name: "Rename android, or take it off" }).click();
  await surface.getByRole("button", { name: "Take off 2" }).click();
  await s.message("2 strings untagged");
  assert.deepEqual((await world.project.ok("GET", "/tags")).data, [{ tag: "ios", keys: 1 }, { tag: "website", keys: 1 }]);
  await s.undo("2 strings back");
  assert.equal((await world.tagsNow())["b.pay"], "android,ios");
  await s.close();
});

test("a deleted string goes to the trash, with a way back in the message", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug);
  await s.row("b.pay").getByRole("button", { name: "More for b.pay" }).click();
  await s.page.getByRole("menuitem", { name: "Delete" }).click();
  assert.equal(await s.message("In the trash"), "In the trash b.pay Undo");
  await s.row("b.pay").waitFor({ state: "detached" });
  assert.equal(await s.focused(), "More for c.late");
  assert.equal((await world.project.ok("GET", "/trash")).total, 1);
  await s.undo("1 string back");
  await s.row("b.pay").waitFor();
  assert.equal((await world.texts("vi"))["b.pay"], "Trả ngay");
  await s.close();
});

test("the trash says what was deleted, by whom and how long it stays, and gives it back", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP, { tags: { ios: ["a.buy"] } });
  await world.project.ok("POST", "/bulk", { action: "delete", keys: Object.keys(TRIP).map((key) => ({ namespace: "default", key })) });
  // its name is somebody else's by now
  await world.project.write({ "default/a.buy": { en: "Buy now" } });
  const s = await open(world.owner, world.slug);
  await s.page.getByRole("link", { name: "Trash" }).click();
  await s.page.locator(".gone[data-id]").nth(3).waitFor();
  const item = (key) => s.page.locator(".gone[data-id]").filter({ has: s.page.getByRole("button", { name: `Restore ${key}` }) });
  const said = (await item("a.buy").innerText()).replace(/\s+/g, " ");
  for (const part of ["30 days", "a.buy", "Buy ticket", "ios", "ana-", "just now", "en", "ja", "vi"]) assert.ok(said.includes(part), `${part}: ${said}`);

  await item("a.buy").getByRole("button", { name: "Restore a.buy" }).click();
  assert.equal(await s.message("1 string back"), "1 string back a.buy is a.buy_2 now, as its name was taken");
  assert.deepEqual(await world.keys(), ["a.buy", "a.buy_2"]);
  // several, found by a search
  await s.page.getByRole("searchbox", { name: "Search the trash" }).fill("the bus");
  await item("b.pay").waitFor({ state: "detached" });
  assert.equal(await s.page.locator(".gone[data-id]").count(), 1);
  await s.page.getByRole("searchbox", { name: "Search the trash" }).fill("");
  await item("b.pay").waitFor();
  await s.page.locator('[data-action="pick-shown"]').click();
  assert.equal(await s.count(), "3 chosen");
  await s.box("d.stop").click();
  await s.page.locator('[data-do="restore"]').click();
  await s.message("2 strings back");
  assert.deepEqual(await world.keys(), ["a.buy", "a.buy_2", "b.pay", "c.late"]);

  // for good asks once, and what is empty says so
  await s.box("d.stop").click();
  await s.page.locator('[data-do="purge"]').click();
  assert.equal(await s.text('[data-do="purge"]'), "Delete 1?");
  assert.equal((await world.project.ok("GET", "/trash")).total, 1, "one press deletes nothing");
  await s.page.waitForTimeout(400);
  await s.page.locator('[data-do="purge"]').click();
  await s.message("1 string deleted for good");
  await s.page.getByText("Nothing in the trash").waitFor();
  assert.equal(await s.page.locator("[data-empty]").isVisible(), false);
  await s.close();
});

test("the trash is emptied by whoever manages, and only to read for whoever may not edit", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("POST", "/bulk", { action: "delete", keys: [{ namespace: "default", key: "a.buy" }, { namespace: "default", key: "b.pay" }] });
  const user = await world.join("linh", "translate");
  const look = async () => {
    const s = await open(user, world.slug, "/trash");
    await s.page.locator(".gone[data-id]").first().waitFor();
    const n = (sel) => s.page.locator(sel).count();
    const found = { rows: await n(".gone[data-id]"), boxes: await n("[data-pick]"), restore: await n("[data-restore]"), purge: await n('[data-do="purge"]'), empty: await n("[data-empty]") };
    await s.close();
    return found;
  };
  assert.deepEqual(await look(), { rows: 2, boxes: 0, restore: 0, purge: 0, empty: 0 });
  await world.give(user, "edit");
  assert.deepEqual(await look(), { rows: 2, boxes: 2, restore: 2, purge: 0, empty: 0 });
  await world.give(user, "manage");
  assert.deepEqual(await look(), { rows: 2, boxes: 2, restore: 2, purge: 1, empty: 1 });
  const s = await open(user, world.slug, "/trash");
  await s.page.locator("[data-empty]").click();
  assert.equal(await s.text("[data-empty]"), "Delete 2?");
  await s.page.waitForTimeout(400);
  await s.page.locator("[data-empty]").click();
  await s.message("2 strings deleted for good");
  await s.page.getByText("Nothing in the trash").waitFor();
  await s.close();
});

// ---------- while it goes on, others work and one types on ----------

test("what goes for good is what the question counted, whatever is typed or comes into the trash meanwhile", { skip: SKIP }, async () => {
  const world = await newWorld(null);
  await imported(world, "keep", 30);
  await imported(world, "old", 230);
  await trashed(world, "keep");
  await trashed(world, "old");
  const s = await open(world.owner, world.slug, "/trash?q=old");
  const { page } = s;
  const purge = page.locator('[data-do="purge"]');
  const search = page.getByRole("searchbox", { name: "Search the trash" });
  const all = async (n) => {
    await page.locator('[data-action="pick-shown"]').click();
    await page.getByRole("button", { name: `Choose all ${n}` }).click();
    assert.equal(await s.count(), `All ${n} chosen`);
  };
  // the question stands on its button until the second press, which a double click is not
  const press = async (btn, asks) => {
    await btn.click();
    await btn.filter({ hasText: asks }).waitFor();
    await page.waitForTimeout(400);
    await btn.click();
  };
  await page.locator(".gone[data-id]").nth(49).waitFor();

  // everything that the search found comes back, and nothing else, though it finds something else by now
  await all(230);
  const held = await holdBack(page, /\/trash\?limit=200/);
  await page.locator('[data-do="restore"]').click();
  await held.there;
  await search.fill("");
  await page.waitForFunction(() => document.querySelector("[data-hits]").textContent === "260");
  held.release();
  await s.message("230 strings back");
  assert.deepEqual([await inTrash(world, "old"), await inTrash(world, "keep")], [0, 30]);

  // the same for those that go for good, and strings that somebody else deletes meanwhile stay
  await trashed(world, "old");
  await search.fill("old");
  await page.waitForFunction(() => document.querySelector("[data-hits]").textContent === "230");
  await all(230);
  await imported(world, "older", 20);
  await trashed(world, "older");
  await press(purge, "Delete 230?");
  await search.fill("");
  await s.message("230 strings deleted for good");
  assert.deepEqual([await inTrash(world, "older"), await inTrash(world, "keep"), await inTrash(world)], [20, 30, 50]);

  // emptying it takes what is there when it asks
  await page.waitForFunction(() => document.querySelector("[data-hits]").textContent === "50" && document.querySelectorAll(".gone[data-id]").length === 50);
  await imported(world, "late", 5);
  await trashed(world, "late");
  await press(page.locator("[data-empty]"), "Delete 50?");
  await s.message("50 strings deleted for good");
  assert.deepEqual([await inTrash(world), await inTrash(world, "late")], [5, 5]);
  await page.locator(".gone[data-id]").nth(4).waitFor();
  await s.close();
});

test("strings that came into the trash in the same moment go only when the question counted them", { skip: SKIP }, async () => {
  const world = await newWorld(null);
  await imported(world, "old", 60);
  await trashed(world, "old");
  const s = await open(world.owner, world.slug, "/trash");
  await s.page.locator(".gone[data-id]").nth(49).waitFor();
  // as if two requests had deleted them in the same thousandth of a second
  await imported(world, "twin", 40);
  await trashed(world, "twin");
  const { id } = d1(`SELECT id FROM projects WHERE slug = '${world.slug}'`)[0];
  d1(`UPDATE trashed_keys SET deleted_at = (SELECT MIN(deleted_at) FROM trashed_keys WHERE project_id = '${id}') WHERE project_id = '${id}'`);
  await s.page.locator("[data-empty]").click();
  await s.page.locator("[data-empty]").filter({ hasText: /^Delete \d+\?$/ }).waitFor();
  const asked = Number((await s.text("[data-empty]")).match(/\d+/)[0]);
  assert.ok(asked >= 60 && asked <= 100, String(asked));
  await s.page.waitForTimeout(400);
  await s.page.locator("[data-empty]").click();
  await s.message(`${asked} strings deleted for good`);
  assert.equal(await inTrash(world), 100 - asked);
  await s.close();
});

test("two buttons that delete for good keep to their own strings, and only the one pressed last asks", { skip: SKIP }, async () => {
  const world = await newWorld(null);
  await imported(world, "old", 300);
  await trashed(world, "old");
  const s = await open(world.owner, world.slug, "/trash");
  const { page } = s;
  const [empty, purge] = [page.locator("[data-empty]"), page.locator('[data-do="purge"]')];
  await page.locator(".gone[data-id]").nth(49).waitFor();
  await page.locator("[data-pick]").nth(2).click();
  // while everything is counted, one chosen string is to go
  const held = await holdBack(page, /\/trash\?limit=200/);
  await empty.click();
  await held.there;
  await purge.click();
  await purge.filter({ hasText: "Delete 1?" }).waitFor();
  const read = page.waitForResponse(/\/trash\?limit=200/);
  held.release();
  await read;
  await page.waitForFunction(() => !document.querySelector("[data-empty]").disabled);
  assert.equal(await empty.evaluate((btn) => btn.classList.contains("is-armed")), false);
  await page.waitForTimeout(400);
  assert.equal(await s.text('[data-do="purge"]'), "Delete 1?");
  await purge.click();
  await s.message("1 string deleted for good");
  assert.equal(await inTrash(world), 299);
  // the other way round the first question is over
  await page.locator("[data-pick]").nth(2).click();
  await purge.click();
  await purge.filter({ hasText: "Delete 1?" }).waitFor();
  await empty.evaluate((btn) => btn.click());
  await empty.filter({ hasText: "Delete 299?" }).waitFor();
  assert.equal(await s.text('[data-do="purge"]'), "Delete for good");
  assert.equal(await inTrash(world), 299);
  await s.close();
});

test("filling and exporting all that a search found holds to that search, whatever is typed meanwhile", { skip: SKIP }, async () => {
  const world = await newWorld(null, { languages: ["vi"] });
  await imported(world, "aaa", 210);
  await imported(world, "zzz", 210);
  const s = await open(world.owner, world.slug, "/translations?q=aaa");
  const { page } = s;
  const search = page.getByRole("searchbox", { name: "Search strings" });
  const begins = (keys) => [...new Set(keys.map((key) => key.slice(0, 3)))].join();
  const all = async (act) => {
    await page.locator('[data-action="pick-shown"]').click();
    await page.getByRole("button", { name: "Choose all 210" }).click();
    await s.act(act);
  };
  const other = async (press) => {
    const held = await holdBack(page, /matrix\?.*limit=200/);
    await press();
    await held.there;
    await search.fill("");
    await page.waitForURL((url) => !url.href.includes("q="));
    held.release();
  };
  const exported = [];
  page.on("request", (r) => r.url().endsWith("/export") && exported.push(...r.postDataJSON().keys.map((k) => k.key)));
  await all("export");
  await other(async () => (await s.loud("Export 210")).click());
  await s.message("Saved");
  assert.deepEqual([begins(exported), exported.length], ["aaa", 210]);

  await search.fill("aaa");
  await page.waitForFunction(() => document.querySelector("[data-hits]:not([hidden])")?.textContent === "100+");
  const sent = await standIn(page, world);
  await all("fill");
  await other(async () => (await s.loud("Fill 210")).click());
  await s.message("210 texts filled");
  assert.equal(begins(sent.flatMap((b) => b.keys)), "aaa");
  assert.equal((await world.project.ok("GET", "/translations/matrix?languages=vi&missing=1&count=1&limit=1")).total, 210);
  await s.close();
});

test("a string whose form is open stays with what was typed, whatever takes it out of the list", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?missing=1&langs=ja");
  const { page } = s;
  const note = page.locator(".srow .newrow [name=description]");
  const edit = async (key) => {
    await s.row(key).getByRole("button", { name: `More for ${key}` }).click();
    await page.getByRole("menuitem", { name: "Edit" }).click();
  };
  await edit("b.pay");
  await note.fill("On the button at the end of the checkout");
  // an action on many: both have a text now, and the list is of those that have none
  await page.locator('[data-action="pick-shown"]').click();
  await s.act("copy");
  await (await s.loud("Copy 2")).click();
  await s.message("2 texts copied");
  await s.box("d.stop").waitFor({ state: "detached" });
  assert.equal(await note.inputValue(), "On the button at the end of the checkout");
  // an undo, a colleague, and another filter
  await s.undo("2 texts back");
  await s.box("d.stop").waitFor();
  assert.equal(await note.inputValue(), "On the button at the end of the checkout");
  await world.project.write({ "default/b.pay": { ja: "払う" } });
  await s.box("d.stop").click();
  await s.act("tag");
  await page.locator(".asks").getByRole("combobox", { name: "Tags" }).fill("web");
  // what left the list is not chosen any more, whether its form keeps it on the page or not
  await (await s.loud("Tag 1")).click();
  await s.message("1 string tagged");
  await page.locator('[data-filter="done"]').click();
  await s.box("d.stop").waitFor({ state: "detached" });
  assert.equal(await note.inputValue(), "On the button at the end of the checkout");
  // and it can still be saved
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.locator(".srow .newrow").waitFor({ state: "detached" });
  assert.equal((await world.project.ok("GET", "/keys?limit=50")).data.find((k) => k.key === "b.pay").description, "On the button at the end of the checkout");
  // a form in which nothing was typed holds no list back
  await page.locator('[data-filter="all"]').click();
  await s.box("a.buy").waitFor();
  await edit("a.buy");
  await page.locator('[data-filter="missing"]').click();
  await s.box("a.buy").waitFor({ state: "detached" });
  await s.close();
});

test("a string that only stays for its form is not chosen along with the list, nor counted as found", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug);
  const { page } = s;
  await s.row("a.buy").getByRole("button", { name: "More for a.buy" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const note = page.locator(".srow .newrow [name=description]");
  await note.fill("Written with care");
  await page.getByRole("searchbox").first().fill("next");
  await s.box("b.pay").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector("[data-hits]").textContent === "1");
  await page.getByRole("searchbox").first().fill("");
  await s.box("c.late").waitFor();
  await page.locator('[data-filter="missing"]').click();
  await s.box("c.late").waitFor({ state: "detached" });
  const top = page.locator('[data-action="pick-shown"]');
  assert.equal(await top.getAttribute("aria-label"), "Choose all 2 shown");
  await top.click();
  assert.equal(await top.getAttribute("aria-checked"), "true");
  assert.equal(await s.count(), "2 chosen");
  await s.act("delete");
  await (await s.loud("Delete 2 strings")).click();
  await s.message("2 strings deleted");
  assert.deepEqual(await world.keys(), ["a.buy", "c.late"]);
  assert.equal(await note.inputValue(), "Written with care");
  await s.close();
});

test("a button does what it said, or says what it would do now", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug, "/translations?langs=vi");
  const { page } = s;
  // while a text that was typed is on its way, somebody chooses more
  await s.box("a.buy").click();
  await s.act("delete");
  const one = await s.loud("Delete 1 string");
  await s.row("d.stop").locator('.slot[data-tag="vi"] button.cell').click();
  await page.keyboard.type("Trạm kế tiếp");
  const held = await holdBack(page, /\/translations$/);
  await one.click();
  await held.there;
  await s.box("b.pay").click();
  await s.box("c.late").click();
  held.release();
  const three = await s.loud("Delete 3 strings");
  assert.deepEqual(await world.keys(), ["a.buy", "b.pay", "c.late", "d.stop"]);
  await three.click();
  await s.message("3 strings deleted");
  assert.deepEqual(await world.keys(), ["d.stop"]);
  // another list lets go of the choice at once, also while it is being read
  await s.box("d.stop").click();
  await s.act("delete");
  await s.loud("Delete 1 string");
  const list = await holdBack(page, /matrix\?/);
  await page.locator('[data-filter="missing"]').click();
  await list.there;
  await page.locator(".dock").waitFor({ state: "hidden" });
  list.release();
  // others add strings after the number was read
  await imported(world, "old", 110);
  await page.locator('[data-filter="all"]').click();
  await s.row("d.stop").waitFor();
  await page.getByRole("searchbox").first().fill("old");
  await s.row("d.stop").waitFor({ state: "detached" });
  await s.box("old.0099").waitFor();
  await page.locator('[data-action="pick-shown"]').click();
  await page.getByRole("button", { name: "Choose all 110" }).click();
  await s.act("delete");
  const loud = await s.loud("Delete 110 strings");
  await imported(world, "older", 20);
  await loud.click();
  await s.loud("Delete 130 strings");
  assert.equal(await s.count(), "All 130 chosen");
  assert.equal((await world.project.ok("GET", "/translations/matrix?languages=en&count=1&limit=1")).total, 131);
  await loud.click();
  await s.message("130 strings deleted");
  await s.close();
});

test("of everything that is chosen, a string shows it wherever it stands", { skip: SKIP }, async () => {
  const world = await newWorld({ "default/title": { en: "Title" } });
  await imported(world, "a.title", 130);
  // a link opens a string that the search finds too, but not on its first page
  const s = await open(world.owner, world.slug, "/translations?langs=vi&q=title&open=default");
  const { page } = s;
  await s.row("title").waitFor();
  await page.keyboard.press("Escape");
  await page.locator('[data-action="pick-shown"]').click();
  await page.getByRole("button", { name: "Choose all 131" }).click();
  await s.box("title").waitFor();
  assert.equal(await s.box("title").getAttribute("aria-checked"), "true");
  await s.act("delete");
  const loud = await s.loud("Delete 131 strings");
  // the number is read once more on the press: when that fails, the button can be pressed again
  let refused = 0;
  await page.route(/\/bulk$/, (route) => (refused++ ? route.fallback() : route.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"internal","message":"Something broke"}}' })));
  await loud.focus();
  await page.keyboard.press("Enter");
  await page.getByText("Something broke").waitFor();
  assert.equal(await loud.isEnabled(), true);
  assert.equal(await loud.evaluate((btn) => btn === document.activeElement), true);
  // and when it changed, the keyboard is still on the button that says the new one
  await imported(world, "b.title", 9);
  await page.keyboard.press("Enter");
  const more = await s.loud("Delete 140 strings");
  assert.equal(await more.evaluate((btn) => btn === document.activeElement), true);
  await page.keyboard.press("Enter");
  await s.message("140 strings deleted");
  assert.deepEqual(await world.keys(), []);
  await s.close();
});

test("the surface of tags shows what was pressed at once, also while a text is being stored", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP, { tags: { ios: ["a.buy", "b.pay"], web: ["c.late"] } });
  const s = await open(world.owner, world.slug);
  const { page } = s;
  const surface = page.getByRole("dialog", { name: "Tags" });
  const pressed = () => surface.locator(".tagrow").evaluateAll((all) => all.map((r) => `${r.dataset.name} ${r.querySelector("[data-with]").getAttribute("aria-pressed")} ${r.querySelector("[data-without]").getAttribute("aria-pressed")}`));
  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await surface.getByRole("button", { name: /^ios/ }).click();
  assert.deepEqual(await pressed(), ["ios true false", "web false false"]);
  await s.row("c.late").waitFor({ state: "detached" });
  await surface.getByRole("button", { name: "Without web" }).click();
  assert.deepEqual(await pressed(), ["ios true false", "web false true"]);
  await surface.getByRole("button", { name: /^ios/ }).click();
  assert.deepEqual(await pressed(), ["ios false false", "web false true"]);
  await s.row("d.stop").waitFor();
  await page.keyboard.press("Escape");

  // two presses while the open text is on its way to the server: both count
  const held = await holdBack(page, /\/translations$/);
  await s.row("d.stop").locator('.slot[data-tag="vi"] button.cell').click();
  await s.row("d.stop").locator("textarea").fill("Trạm kế tiếp");
  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await held.there;
  await surface.getByRole("button", { name: /^ios/ }).click();
  await surface.getByRole("button", { name: "Without web" }).click();
  assert.deepEqual(await pressed(), ["ios true false", "web false false"]);
  held.release();
  await s.row("d.stop").waitFor({ state: "detached" });
  assert.deepEqual(await pressed(), ["ios true false", "web false false"]);
  assert.match(page.url(), /\?tag=ios$/);
  assert.equal((await world.texts("vi"))["d.stop"], "Trạm kế tiếp");
  await s.close();
});

test("filling all gaps says what it did with a way back: at the end, when it is stopped, and when it breaks off", { skip: SKIP }, async () => {
  const world = await newWorld(Object.fromEntries(Object.entries(many(60)).map(([key, of]) => [key, of])), { languages: ["ja", "vi"] });
  const gaps = async () => (await world.project.ok("GET", "/stats")).languages.filter((l) => !l.is_base).map((l) => l.total_keys - l.translated);
  const s = await open(world.owner, world.slug);
  const { page } = s;
  let then = () => null;
  const sent = await standIn(page, world, (n, body) => then(n, body));
  await page.locator('[data-action="fill-all"]').click();
  assert.equal(await s.message("texts filled"), "120 texts filled Undo");
  assert.deepEqual(await gaps(), [0, 0]);
  await s.undo("120 texts back");
  assert.deepEqual(await gaps(), [60, 60]);
  await page.getByRole("button", { name: "Fill 120 missing" }).waitFor();

  // stopped during the second request, which is still answered
  let release = null;
  let from = sent.length;
  then = (n) => (n === from + 2 ? new Promise((ok) => (release = () => ok(null))) : null);
  await page.locator('[data-action="fill-all"]').click();
  while (!release) await page.waitForTimeout(20);
  await page.locator('[data-action="stop"]').click();
  release();
  assert.equal(await s.message("texts filled"), "24 texts filled Stopped before the rest Undo");
  await s.undo("24 texts back");

  // the credits end after the first request
  await page.getByRole("button", { name: "Fill 120 missing" }).waitFor();
  from = sent.length;
  then = (n) => (n > from + 1 ? refusal("plan_limit", "2 credits are needed, and 1 is left.", { limit: "credits" }, 402) : null);
  await page.locator('[data-action="fill-all"]').click();
  await s.message("2 credits are needed, and 1 is left.");
  assert.equal(sent.length, from + 2, "what stopped one language stops the others");
  await page.locator(".toast").filter({ hasText: "12 texts filled" }).locator("[data-toast-action]").click();
  await s.message("12 texts back");
  assert.deepEqual(await gaps(), [60, 60]);
  await s.close();

  // the project's page fills with the same words, also when it is left meanwhile
  const p = await open(world.owner, world.slug, "");
  from = 0;
  then = (n) => (n === 2 ? new Promise((ok) => (release = () => ok(null))) : null);
  release = null;
  await standIn(p.page, world, (n, body) => then(n, body));
  await p.page.locator('.tube[data-tag="vi"] [data-action="fill"]').click();
  while (!release) await p.page.waitForTimeout(20);
  await p.page.locator('.rail a[href$="/io"]').click();
  await p.page.locator("[data-save]").waitFor();
  release();
  assert.equal(await p.message("texts filled"), "24 texts filled Stopped before the rest Undo");
  await p.undo("24 texts back");
  assert.deepEqual(await gaps(), [60, 60]);
  await p.close();
});

test("deleting all that a search finds asks for the number of now, and a delete that fails lets go of nothing", { skip: SKIP }, async () => {
  const world = await newWorld(null);
  await imported(world, "old", 520);
  const s = await open(world.owner, world.slug, "/translations?q=old");
  const { page } = s;
  await page.locator('[data-action="pick-shown"]').click();
  await page.getByRole("button", { name: "Choose all 520" }).click();
  await imported(world, "older", 80);
  await s.act("delete");
  const loud = await s.loud("Delete 600 strings");
  assert.equal(await s.count(), "All 600 chosen");
  // nothing is gone, so all of it stays chosen
  let n = 0;
  let broken = (i) => i === 1;
  await page.route("**/bulk", (route) => (!route.request().postDataJSON().dry_run && broken(++n) ? route.abort() : route.fallback()));
  await loud.click();
  await s.message("Didn’t delete");
  await page.waitForFunction(() => !document.querySelector("[data-loading]:not([hidden])"));
  assert.equal(await s.count(), "All 600 chosen");
  // it breaks off after 500: the rest is still chosen
  n = 0;
  broken = (i) => i === 2;
  await s.act("delete");
  await (await s.loud("Delete 600 strings")).click();
  await s.message("Stopped before the rest");
  await page.waitForFunction(() => document.querySelector(".dock [data-n]").textContent === "All 100");
  broken = () => false;
  await page.locator(".toast").filter({ hasText: "500 strings deleted" }).locator("[data-toast-action]").click();
  await s.message("500 strings back");
  assert.equal((await world.project.ok("GET", "/translations/matrix?languages=en&count=1&limit=1")).total, 600);

  // one by one the same
  await page.locator("[data-over]").click();
  for (const key of ["old.0001", "old.0002"]) await s.box(key).click();
  await s.act("delete");
  const two = await s.loud("Delete 2 strings");
  broken = () => true;
  await two.click();
  await s.message("Didn’t delete");
  await page.waitForFunction(() => !document.querySelector("[data-loading]:not([hidden])"));
  assert.deepEqual(await s.chosen(), ["old.0001", "old.0002"]);
  broken = () => false;
  await s.act("delete");
  await (await s.loud("Delete 2 strings")).click();
  await s.message("2 strings deleted");
  await page.locator(".dock").waitFor({ state: "hidden" });
  await s.close();
});

test("an action that is undone from another page brings that page up to date, and what is typed there stays", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug);
  const { page } = s;
  const go = (path) => page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}${path}`);
  // the trash still shows what is not in it any more
  for (const key of ["a.buy", "b.pay"]) await s.box(key).click();
  await s.act("delete");
  await (await s.loud("Delete 2 strings")).click();
  await s.message("2 strings deleted");
  await page.getByRole("link", { name: "Trash" }).click();
  await page.locator(".gone[data-id]").nth(1).waitFor();
  await s.undo("2 strings back");
  await page.getByText("Nothing in the trash").waitFor();

  // the strings page, drawn anew since, with a text that is being typed
  await go("/translations");
  await s.box("a.buy").click();
  await s.act("clear");
  await (await s.loud("Clear 2")).click();
  await s.message("2 texts cleared");
  await go("/glossary");
  await page.locator(".view").getByRole("heading", { name: "Glossary" }).waitFor();
  await go("/translations");
  await s.row("d.stop").locator('.slot[data-tag="vi"] button.cell').click();
  const area = s.row("d.stop").locator("textarea");
  await area.fill("Trạm kế tiếp");
  await area.press("End");
  assert.match(await s.row("a.buy").locator('.slot[data-tag="vi"]').innerText(), /Missing/);
  // from the keyboard's shortcut one would leave the text, so the button is pressed without taking the focus
  await page.locator(".toast [data-toast-action]").last().evaluate((btn) => btn.click());
  await s.message("2 texts back");
  await s.row("a.buy").locator('.slot[data-tag="vi"]').getByText("Mua vé").waitFor();
  assert.equal(await area.inputValue(), "Trạm kế tiếp");

  // and the figures of the project's page
  await page.keyboard.press("Control+Enter");
  await page.locator(".cell--open").waitFor({ state: "detached" });
  await s.box("c.late").click();
  await s.act("clear");
  await (await s.loud("Clear 2")).click();
  await s.message("2 texts cleared");
  await go("");
  await page.locator('.tube[data-tag="ja"]').getByText("Fill 3").waitFor();
  await s.undo("2 texts back");
  await page.locator('.tube[data-tag="ja"]').getByText("Fill 2").waitFor();
  // which begins otherwise as long as there are no strings
  await go("/translations");
  await s.box("a.buy").waitFor();
  await page.locator('[data-action="pick-shown"]').click();
  await s.act("delete");
  await (await s.loud("Delete 4 strings")).click();
  await s.message("4 strings deleted");
  await go("");
  await page.locator(".first").waitFor();
  await s.undo("4 strings back");
  await page.locator('.tube[data-tag="ja"]').getByText("Fill 2").waitFor();
  // and the figures of all projects
  await go("/translations");
  await s.box("a.buy").waitFor();
  await page.locator('[data-action="pick-shown"]').click();
  await s.act("delete");
  await (await s.loud("Delete 4 strings")).click();
  await s.message("4 strings deleted");
  await page.evaluate(() => (location.hash = "#/projects"));
  await page.locator(".proj").getByText("No strings yet").waitFor();
  await s.undo("4 strings back");
  await page.locator(".proj .proj__n").waitFor();
  await s.close();
});

test("a text that is typed in a chosen string is stored before the string goes, and comes back with it", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug);
  await s.box("d.stop").click();
  await s.act("delete");
  await s.loud("Delete 1 string");
  await s.row("d.stop").locator('.slot[data-tag="vi"] button.cell').click();
  await s.row("d.stop").locator("textarea").fill("Trạm kế tiếp");
  await (await s.loud("Delete 1 string")).click();
  await s.message("1 string deleted");
  await s.box("d.stop").waitFor({ state: "detached" });
  await s.undo("1 string back");
  assert.equal((await world.texts("vi"))["d.stop"], "Trạm kế tiếp");
  // the same where it is cleared: what goes back is what was typed last
  await s.box("a.buy").click();
  await s.act("clear");
  await s.loud("Clear 2");
  await s.row("a.buy").locator('.slot[data-tag="vi"] button.cell').click();
  await s.row("a.buy").locator("textarea").fill("Mua vé ngay");
  await (await s.loud("Clear 2")).click();
  await s.message("2 texts cleared");
  assert.equal((await world.texts("vi"))["a.buy"], "");
  await s.undo("2 texts back");
  assert.equal((await world.texts("vi"))["a.buy"], "Mua vé ngay");
  await s.close();
});

test("a double click on Undo is one undo, and it leaves the open question and the keyboard's place alone", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const s = await open(world.owner, world.slug);
  const { page } = s;
  await page.locator('[data-action="pick-shown"]').click();
  await s.act("clear");
  await (await s.loud("Clear 5 texts")).click();
  await s.message("5 texts cleared");
  // meanwhile the next question is open, with a name that was typed
  await s.act("move");
  await page.locator(".asks [name=namespace]").fill("checkout");
  await s.loud("Move 4");
  await page.locator("[data-toast-action]").last().dblclick();
  await s.message("5 texts back");
  await page.waitForTimeout(500);
  assert.equal(s.asked.filter((r) => r.includes("/undo")).length, 1);
  assert.deepEqual((await page.locator(".toast:not(.is-leaving)").allInnerTexts()).map((t) => t.trim()), ["5 texts back"]);
  assert.equal(await page.locator(".asks [name=namespace]").inputValue(), "checkout");
  await (await s.loud("Move 4")).click();
  await s.message("4 strings moved");

  // from the keyboard, and answered before the message is gone
  await page.locator("[data-toast-action]").last().focus();
  await page.keyboard.press("Enter");
  await s.message("4 strings back");
  await page.waitForTimeout(500);
  assert.equal(await s.focused(), "Approve");
  await s.close();
});

test("once everything that was chosen has left the list, nothing is chosen, a new string neither", { skip: SKIP }, async () => {
  const world = await newWorld(Object.fromEntries(Object.entries(many(120)).map(([key, of]) => [`shop/${key}`, of])));
  const s = await open(world.owner, world.slug, "/translations?namespace=shop");
  const { page } = s;
  // the first question for the number is refused for being one too many at the moment
  let refused = 0;
  await page.route(/count=1/, (route) => (refused++ ? route.fallback() : route.fulfill(refusal("rate_limited", "Too many requests.", { retry_after: 1 }, 429))));
  await page.locator('[data-action="pick-shown"]').click();
  await page.getByRole("button", { name: "Choose all 120" }).click();
  await s.act("move");
  await page.locator(".asks [name=namespace]").fill("other");
  await (await s.loud("Move 120")).click();
  await s.message("120 strings moved");
  await page.getByText("No match").waitFor();
  await page.waitForTimeout(300);
  assert.equal(await s.count(), "");
  await page.getByRole("button", { name: "New string" }).click();
  await page.locator('.newrow [name="key"]').fill("fresh");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await s.box("fresh").waitFor();
  assert.deepEqual([await s.box("fresh").getAttribute("aria-checked"), await page.locator('[data-action="pick-shown"]').getAttribute("aria-checked")], ["false", "false"]);
  await s.close();
});

test("whoever loses the right in the middle of an action hears what was done until then", { skip: SKIP }, async () => {
  const world = await newWorld(null);
  await imported(world, "k", 700);
  const mia = await world.join("mia", "edit");
  const s = await open(mia, world.slug);
  let n = 0;
  await s.page.route("**/bulk", async (route) => {
    if (!route.request().postDataJSON().dry_run && ++n === 2) await world.give(mia, "translate");
    await route.fallback();
  });
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.page.getByRole("button", { name: "Choose all 700" }).click();
  await s.act("delete");
  await (await s.loud("Delete 700 strings")).click();
  assert.match(await s.message("You can’t do that now"), /You can translate here\./);
  // taking it back needs the right that is gone, so it is not offered; whoever manages finds it in the last actions
  assert.equal(await s.message("500 strings deleted"), "500 strings deleted Stopped before the rest. In the trash for 30 days");
  const { id } = (await world.project.ok("GET", "/operations")).data[0];
  assert.equal((await call(mia.token, "POST", `/v1/projects/${world.slug}/operations/${id}/undo`, {})).status, 403);
  await s.page.locator('.srow[data-id] [data-nav="pick"]').first().waitFor();
  assert.equal(await s.page.locator('[data-act="delete"]').count(), 0);
  assert.equal(await s.page.locator(".toast--error").count(), 1);
  await s.close();
});

test("filling asks only for what is empty, also in more languages than the list shows side by side", { skip: SKIP }, async () => {
  const languages = ["ar", "cs", "da", "de", "es", "fi", "fr", "hu", "it", "ja", "ko", "pl"];
  const world = await newWorld({ ...many(60), "shop/k.0005": { en: "Text 5" } }, { languages });
  await world.project.ok("POST", "/bulk", { action: "copy", from: "en", languages, filter: {} });
  await world.project.ok("POST", "/bulk", { action: "clear", languages: ["pl"], keys: [{ namespace: "default", key: "k.0005" }] });
  const s = await open(world.owner, world.slug, "/translations?langs=ar");
  const sent = await standIn(s.page, world);
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.act("fill");
  for (const tag of languages.slice(1)) await s.page.locator(`.asks [data-to] [data-tag="${tag}"]`).click();
  await (await s.loud("Fill 1")).click();
  await s.message("1 text filled");
  assert.deepEqual(sent.map((b) => [b.language, b.namespace, b.keys]), [["pl", "default", ["k.0005"]]]);
  await s.close();
});

test("the tags surface offers only what can be done, and a tag filter shows no figures of the whole project", { skip: SKIP }, async () => {
  const world = await newWorld(null);
  await imported(world, "k", 600);
  await world.project.ok("POST", "/bulk", { action: "tag", tags: ["old"], keys: [{ namespace: "default", key: "k.0001" }] });
  const s = await open(world.owner, world.slug, "/translations?tag=gone");
  const { page } = s;
  const surface = page.getByRole("dialog", { name: "Tags" });
  const figures = () => page.locator(".tools .count").evaluateAll((all) => all.filter((x) => x.getClientRects().length).map((x) => x.textContent));
  // a tag that no string has any more can be let go, and there is nothing to rename
  assert.deepEqual(await figures(), []);
  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await surface.locator('[data-name="old"] [data-edit]').waitFor();
  assert.equal(await surface.locator('[data-name="gone"] [data-edit]').count(), 0);
  await surface.locator('[data-name="gone"] [data-with]').click();
  await s.row("k.0000").waitFor();
  assert.deepEqual(await figures(), ["600", "1,200", "0", "0"]);
  await page.keyboard.press("Escape");

  // one action at a time, and it says so
  await page.locator('[data-action="pick-shown"]').click();
  await page.getByRole("button", { name: "Choose all 600" }).click();
  await s.act("tag");
  await page.locator(".asks").getByRole("combobox", { name: "Tags" }).fill("big");
  const loud = await s.loud("Tag 600");
  const held = await holdBack(page, /\/bulk$/);
  await loud.click();
  await held.there;
  await page.getByRole("button", { name: "Tags", exact: true }).click();
  await surface.getByRole("button", { name: "Rename old, or take it off" }).click();
  await surface.getByRole("button", { name: "Take off 1" }).click();
  await s.message("Still tagging");
  held.release();
  await s.message("600 strings tagged");
  await surface.getByRole("button", { name: "Take off 1" }).click();
  await s.message("1 string untagged");
  await s.close();
});

// ---------- rights ----------

test("the strings pages have nothing that a right does not allow", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const user = await world.join("linh", "view");
  // the ones in the middle are held to Vietnamese, but for whoever edits
  const seen = {
    view: ["export", { fill: 0, fresh: 0, add: 0, menu: "Copy key,Pictures" }],
    translate: ["fill,fix,copy,clear,export", { fill: 1, fresh: 0, add: 0, menu: "Copy key,Pictures" }],
    review: ["approve,fill,fix,copy,clear,export", { fill: 1, fresh: 0, add: 0, menu: "Copy key,Pictures" }],
    edit: ["approve,fill,fix,tag,move,copy,clear,delete,export", { fill: 1, fresh: 1, add: 0, menu: "Copy key,Edit,Pictures,Delete" }],
    manage: ["approve,fill,fix,tag,move,copy,clear,delete,export", { fill: 1, fresh: 1, add: 1, menu: "Copy key,Edit,Pictures,Delete" }],
  };
  for (const [right, [acts, parts]] of Object.entries(seen)) {
    await world.give(user, right, { translate: ["vi"], review: ["vi"] }[right]);
    const s = await open(user, world.slug);
    const n = (sel) => s.page.locator(sel).count();
    await s.box("a.buy").click();
    assert.equal((await s.page.locator("[data-act]").evaluateAll((all) => all.map((b) => b.dataset.act))).join(), acts, right);
    await s.page.locator('[data-nav="more"]').first().click();
    const menu = (await s.page.getByRole("menuitem").allInnerTexts()).map((t) => t.trim()).join();
    await s.page.keyboard.press("Escape");
    assert.deepEqual({ fill: await n('[data-action="fill-all"]'), fresh: await n('[data-action="new"]'), add: await n('[aria-label="Add language"]'), menu }, parts, right);
    await s.close();
  }
});

test("a translator of Vietnamese reads the other languages and cannot type in them", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const linh = await world.join("linh", "translate", ["vi"]);
  const s = await open(linh, world.slug);
  const { page } = s;
  const cell = (key, tag) => s.row(key).locator(`.slot[data-tag="${tag}"]`);
  // a text of somebody else opens in full with its history, and a gap of somebody else for its comments
  await cell("a.buy", "ja").locator("button.cell").click();
  await cell("a.buy", "ja").locator(".paper--read").waitFor();
  assert.equal(await page.locator(".cell--open :is(textarea, input)").count(), 0);
  await page.getByRole("button", { name: "History" }).click();
  await page.locator(".cell--open .hist li").first().waitFor();
  await page.keyboard.press("Escape");
  await cell("b.pay", "ja").locator("button.cell").click();
  await cell("b.pay", "ja").locator(".paper--read").getByText("No text yet").waitFor();
  assert.equal(await page.locator(".cell--open :is(textarea, input)").count(), 0);
  await s.row("a.buy").locator('[data-nav="text"]').click();
  await page.locator(".src .paper--read").waitFor();

  // their own language they write, and nobody asks them to approve it
  await cell("d.stop", "vi").locator("button.cell").click();
  const area = cell("d.stop", "vi").locator("textarea");
  await area.waitFor();
  assert.equal(await page.locator('[data-do="approve"]:visible').count(), 0);
  await area.fill("Trạm kế tiếp");
  await page.keyboard.press("Control+Enter");
  await page.locator(".cell--open").waitFor({ state: "detached" });
  assert.equal((await world.texts("vi"))["d.stop"], "Trạm kế tiếp");

  // many at once offers only their language
  await page.locator('[data-action="pick-shown"]').click();
  await s.act("clear");
  assert.deepEqual(await page.locator(".asks [data-to] [data-tag]").evaluateAll((all) => all.map((b) => b.dataset.tag)), ["vi"]);
  await (await s.loud("Clear 4 texts")).click();
  await s.message("4 texts cleared");
  assert.equal((await world.texts("ja"))["a.buy"], "切符を買う");
  // pictures are to look at
  await s.row("a.buy").locator('[data-nav="more"]').click();
  await page.getByRole("menuitem", { name: "Pictures" }).click();
  await page.getByRole("dialog", { name: "Pictures" }).getByText("No pictures yet").waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Pictures" }).locator("input:visible, .shot--add:visible").count(), 0);
  await s.close();
});

test("an action that is refused by now draws the page as it is now", { skip: SKIP }, async () => {
  const world = await newWorld(TRIP);
  const mia = await world.join("mia", "review");
  const s = await open(mia, world.slug);
  await s.page.locator('[data-action="pick-shown"]').click();
  await s.act("approve");
  const loud = await s.loud("Approve 5");
  await world.give(mia, "translate", ["vi"]);
  await loud.click();
  assert.match(await s.message("You can’t do that now"), /You can translate Vietnamese here\./);
  await s.page.locator('[data-action="pick-shown"][aria-checked="false"]').waitFor();
  await s.box("a.buy").click();
  assert.equal(await s.page.locator('[data-act="approve"]').count(), 0);
  // nothing of the page before is in the way
  await s.act("clear");
  await (await s.loud("Clear 1 text")).click();
  await s.message("1 text cleared");
  await s.close();
});

// ---------- a phone ----------

test("on a phone everything is large enough to press, and the bar takes the place of the rail", { skip: SKIP }, async () => {
  const long = `settings.notifications.${"preferences_".repeat(8)}end`;
  const world = await newWorld({ ...TRIP, [long]: { en: "A key that is long" } }, { tags: { ios: ["a.buy"], [`tag-${"x".repeat(56)}`]: ["a.buy"] } });
  const s = await open(world.owner, world.slug, "/translations", { width: 390, height: 844, touch: true });
  const { page } = s;
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const small = (sel) => page.locator(sel).evaluateAll((all) => all.filter((b) => b.getClientRects().length).map((b) => [b.getAttribute("aria-label") || b.textContent.trim(), b.offsetWidth, b.offsetHeight]).filter(([, w, h]) => w < 44 || h < 44));
  await s.box("a.buy").tap();
  assert.equal(await s.count(), "1 chosen");
  assert.equal(await page.locator(".rail").isVisible(), false);
  assert.deepEqual(await small('[data-nav="pick"], [data-action="pick-shown"], .dock button'), []);
  assert.equal(await wide(), 0);
  // what the bar has no room for is in a menu
  assert.deepEqual((await page.locator(".dock .act:visible").allInnerTexts()).map((t) => t.trim()), ["Approve", "Fill", "Fix", "More"]);
  for (const name of ["Tag", "Move", "Copy from", "Clear", "Export", "Delete"]) {
    await page.locator("[data-more-acts]").tap();
    await page.getByRole("menuitem", { name }).tap();
    await page.locator(".asks").waitFor();
    assert.equal(await wide(), 0, name);
    assert.deepEqual(await small(".asks button:not(.switch)"), [], name);
    const dock = await page.locator(".dock").boundingBox();
    assert.ok(dock.y >= 0 && dock.y + dock.height <= 844, `${name}: ${JSON.stringify(dock)}`);
  }
  await (await s.loud("Delete 1 string")).tap();
  await s.message("1 string deleted");
  await page.locator(".rail").waitFor();
  await page.goto(`${BASE}/#/p/${world.slug}/trash`);
  await page.locator(".gone[data-id]").waitFor();
  assert.equal(await wide(), 0);
  assert.deepEqual(await small(".gone button, .tools button"), []);
  await page.locator("[data-restore]").tap();
  await s.message("1 string back");
  await s.close();
});

test("on the smallest phone there is room for what one searches, and nothing sticks out of its place", { skip: SKIP }, async () => {
  const world = await newWorld(null, { languages: ["vi"] });
  await imported(world, "checkout.title", 130);
  await world.project.ok("POST", "/bulk", { action: "tag", tags: ["ios"], keys: [{ namespace: "default", key: "checkout.title.0000" }] });
  const s = await open(world.owner, world.slug, "/translations", { width: 320, height: 800, touch: true });
  const { page } = s;
  const out = (sel, of = "body") => page.locator(sel).evaluateAll((all, box) => all.filter((b) => b.getClientRects().length && b.getBoundingClientRect().right > b.closest(box).getBoundingClientRect().right).map((b) => b.textContent.trim()), of);
  assert.deepEqual(await out(".tools button"), []);
  await page.getByRole("searchbox", { name: "Search strings" }).fill("checkout.title");
  await page.waitForFunction(() => document.querySelector("[data-hits]:not([hidden])")?.textContent === "100+");
  assert.ok((await page.locator(".tools input").evaluate((input) => input.clientWidth)) >= 88);
  await s.box("checkout.title.0000").tap();
  await page.locator("[data-more-acts]").tap();
  await page.getByRole("menuitem", { name: "Export" }).tap();
  await page.locator(".asks").waitFor();
  assert.deepEqual(await out(".asks button", ".asks"), []);
  await page.locator("[data-over]").tap();
  await s.row("checkout.title.0000").getByRole("button", { name: /^More for/ }).tap();
  await page.getByRole("menuitem", { name: "Edit" }).tap();
  // as it is laid out: while it comes in it is drawn smaller
  assert.ok((await page.locator(".newrow .tagfield__held .chip").evaluate((chip) => chip.offsetHeight)) >= 44);
  await page.goto(`${BASE}/#/p/${world.slug}/settings`);
  await page.getByRole("heading", { name: "Webhooks" }).waitFor();
  assert.deepEqual(await out(".list__top button", ".list__top"), []);
  await s.close();
});
