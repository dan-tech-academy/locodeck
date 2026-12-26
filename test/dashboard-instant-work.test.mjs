// How the pages that somebody works on beside the strings feel: glossary, checks, files, delivery, memory, the
// ways to connect, the calls of the API and the plan. They open at once and without a gap, and what is changed
// there shows before the server has it. The API is slowed down here, since over a fast one nobody would see it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { call } from "./strings-api.mjs";
import { SKIP, newWorld, open, until } from "./browser-dashboard.mjs";

const TRIP = { "a.buy": { en: "Buy a ticket", vi: "Mua  vé", ja: "切符を買う" }, "b.pay": { en: "Pay {amount}", vi: "Trả tiền" }, "c.late": { en: "Late" } };
const LAG = 400;
const slowly = (page) => page.route(/\/v1\//, (route) => setTimeout(() => route.fallback().catch(() => {}), LAG));

const PLAN = {
  enabled: true,
  plan: { id: "plus", name: "Plus", interval: "month" },
  limits: { words: 100000, monthly_credits: 1000, api_keys_per_project: 5 },
  usage: { words: 1200 },
  credits: { plan_left: 640, plan_allowance: 1000, purchased: 0, period_start: "2026-12-22T09:00:00.000Z", period_end: "2027-01-22T09:00:00.000Z" },
  subscription: { status: "active", plan: "plus", interval: "month", cancel_at_period_end: false, current_period_end: "2027-01-22T09:00:00.000Z" },
  seats: { allowed: 1, used: 0, purchased: 1, for_sale: true },
  portal: true,
};
const usd = (amount) => ({ amount, currency: "usd", interval: "month" });
const PLANS = {
  enabled: true,
  plans: [
    { id: "free", name: "Free", price: usd(0), seat_price: null, yearly: null, words: 20000, monthly_credits: 100, api_keys_per_project: 1 },
    { id: "plus", name: "Plus", price: usd(900), seat_price: usd(900), yearly: null, words: 100000, monthly_credits: 1000, api_keys_per_project: 5 },
  ],
  credit_packs: [],
};
// An instance that sells plans, whose account the test can change: what stands in `plan` is what the API says.
const sells = async (page, plan) => {
  await page.route("**/v1/auth/config", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), billing: true } });
  });
  await page.route("**/v1/billing", (route) => route.fulfill({ json: plan }));
  await page.route("**/v1/billing/plans", (route) => route.fulfill({ json: PLANS }));
};

// Goes to an address and writes down each frame: whether the next page is there, and whether anything on it is
// only a shape of what comes.
const follow = (page, hash) =>
  page.evaluate(
    (hash) =>
      new Promise((done) => {
        const old = document.querySelector(".page > .view:not([inert])");
        const start = performance.now();
        const frames = [];
        location.hash = hash;
        const look = () => {
          const now = document.querySelector(".page > .view:not([inert])");
          const at = Math.round(performance.now() - start);
          frames.push({ at, isNew: now !== old, isEmpty: !now || !now.textContent.trim() || Boolean(now.querySelector(".bone, .bones")) });
          const came = frames.find((f) => f.isNew)?.at;
          if (at > 6000 || (came !== undefined && at - came > 700)) return done(frames);
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
    hash,
  );
const firstNew = (frames) => frames.find((f) => f.isNew)?.at;
const gaps = (frames) => frames.filter((f) => f.isEmpty).length;

test("each of these pages opens without a gap, and at once when it was open before", { skip: SKIP, timeout: 120_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("PATCH", "/glossary", { set: [{ term: "ticket", translations: { vi: "vé" } }] });
  await world.project.ok("POST", "/deliveries", {});
  const s = await open(world.owner, world.slug, "", { motion: true, before: async (page) => (await sells(page, PLAN), await slowly(page)) });
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  // the page that it starts from is whole
  await page.waitForFunction(() => !document.querySelector(".page .bone, .page .bones"));
  const at = (path) => `#/p/${world.slug}${path}`;
  const pages = { glossary: at("/glossary"), checks: at("/checks"), files: at("/io"), delivery: at("/delivery"), connect: "#/developers", api: "#/api", memory: "#/memory", plan: "#/billing" };
  for (const [name, hash] of Object.entries(pages)) assert.equal(gaps(await follow(page, hash)), 0, `${name} opens first with a gap`);
  for (const [name, hash] of Object.entries(pages)) {
    const frames = await follow(page, hash);
    assert.ok(firstNew(frames) < 100, `${name} opens again after ${firstNew(frames)} ms`);
    assert.equal(gaps(frames), 0, `${name} opens again with a gap`);
  }
  await s.close();
});

test("what somebody else changed comes into the glossary beside a form that is being filled in", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("PATCH", "/glossary", { set: [{ term: "ticket", translations: { vi: "vé" } }] });
  const s = await open(world.owner, world.slug, "/glossary", { motion: true, before: slowly });
  const { page } = s;
  await page.locator(".word").waitFor();
  await follow(page, "#/team");
  await world.project.ok("PATCH", "/glossary", { set: [{ term: "platform" }] });
  await page.evaluate((hash) => (location.hash = hash), `#/p/${world.slug}/glossary`);
  await page.locator(".view:not([inert]) [data-new]").click();
  await page.locator('[data-make] [name="term"]').fill("carriage");
  await page.locator(".word", { hasText: "platform" }).waitFor();
  assert.equal(await page.locator('[data-make] [name="term"]').inputValue(), "carriage");
  assert.equal(await page.evaluate(() => document.activeElement.name), "term", "and the keyboard is where it was");
  await s.close();
});

test("a plan opens with what it was and moves to what it is, but not on the way back from paying", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  const plan = structuredClone(PLAN);
  const s = await open(world.owner, world.slug, "", { motion: true, before: async (page) => (await sells(page, plan), await slowly(page)) });
  const { page } = s;
  await page.locator('.tube[data-tag="vi"]').waitFor();
  await follow(page, "#/billing");
  const left = () => page.locator('.view:not([inert]) [data-gauge="credits"] [data-n]').innerText();
  assert.equal(await left(), "640");
  await follow(page, "#/team");
  plan.credits.plan_left = 90;
  const water = page.locator('.view:not([inert]) [data-gauge="credits"] .wave');
  s.asked.length = 0;
  const frames = await follow(page, "#/billing");
  assert.ok(firstNew(frames) < 100, `${firstNew(frames)}`);
  const same = await water.elementHandle();
  assert.equal(await until(left, (n) => n === "90"), "90");
  assert.ok(await same.evaluate((node) => node.isConnected), "the water is the same one, so it moves to its new level");
  assert.deepEqual(s.asked.filter((a) => a === "GET /billing"), ["GET /billing"], "it is asked for once");

  await follow(page, "#/team");
  plan.credits.purchased = 5000;
  await page.evaluate(() => (location.hash = "#/billing?checkout=co_1"));
  await page.locator('.view:not([inert]) [data-gauge="credits"]').waitFor();
  assert.equal(await left(), "5,090", "what was kept is not shown first");
  await s.close();
});

// ---------- changes ----------

const BROKEN = { status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "internal", message: "Something went wrong" } }) };
const FEW = 60;

// From a press or a key until the first frame in which `isDone` holds, measured in the page.
const took = async (page, act, isDone, arg) => {
  await page.evaluate(
    ([isDone, arg]) => {
      const is = new Function("arg", `return (${isDone})(arg)`);
      window.took = null;
      const from = (e) => {
        if (window.took !== null) return;
        const look = () => (is(arg) ? (window.took = performance.now() - e.timeStamp) : requestAnimationFrame(look));
        requestAnimationFrame(look);
      };
      for (const type of ["keydown", "click"]) addEventListener(type, from, { capture: true, once: true });
    },
    [String(isDone), arg],
  );
  await act();
  await page.waitForFunction(() => window.took !== null);
  return Math.round(await page.evaluate(() => window.took));
};
// What the server says to the writes of `path` from now on: what `answer(route)` does with each.
const writes = (page, path, answer) => page.route((url) => url.pathname.endsWith(path), (route) => (route.request().method() === "GET" ? route.fallback() : answer(route)));

test("a word of the glossary is added, changed and deleted before the server has it", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("PATCH", "/glossary", { set: [{ term: "platform", note: "Where a train stops" }, { term: "ticket", translations: { vi: "vé" } }] });
  const stored = async () => (await world.project.ok("GET", "/glossary")).data;
  const s = await open(world.owner, world.slug, "/glossary", { motion: true, before: slowly });
  const { page } = s;
  const words = () => page.locator(".word .word__term").allInnerTexts();
  const has = (term) => [...document.querySelectorAll(".word .word__term")].some((x) => x.textContent === term);
  await page.locator(".word").first().waitFor();

  await page.locator("[data-new]").click();
  await page.locator('[data-make] [name="term"]').fill("seat");
  await page.locator('[data-make] [name="in:vi"]').fill("ghế");
  assert.ok((await took(page, () => page.keyboard.press("Enter"), has, "seat")) < FEW);
  assert.deepEqual(await words(), ["platform", "seat", "ticket"], "it stands where it belongs");
  assert.equal(await page.locator('[data-make] [name="term"]').inputValue(), "", "and the form is there for the next one");
  assert.equal(await page.evaluate(() => document.activeElement.name), "term");
  // changed while it is still on its way: it is the same word for the server
  const row = await page.locator(".word", { hasText: "seat" }).elementHandle();
  await page.getByRole("button", { name: "Edit seat" }).click();
  await page.locator('.word [name="note"]').fill("One for each person");
  const changed = await took(page, () => page.keyboard.press("Enter"), () => [...document.querySelectorAll(".word .t-label")].some((x) => x.textContent === "One for each person"));
  assert.ok(changed < FEW, `${changed}`);
  const all = await until(stored, (list) => list.some((e) => e.note === "One for each person"));
  assert.deepEqual(all.map((e) => [e.term, e.note]), [["platform", "Where a train stops"], ["seat", "One for each person"], ["ticket", ""]]);
  assert.ok(await row.evaluate((node) => node.isConnected), "its line is the same one all along");

  // never translated, which clears what it was
  await page.getByRole("button", { name: "Edit ticket" }).click();
  await page.locator(".word [data-keep]").click();
  assert.ok((await took(page, () => page.locator('.word [type="submit"]').click(), () => [...document.querySelectorAll(".word:not(.is-open)")].some((x) => /ticket.*Never translated/s.test(x.textContent)))) < FEW);

  await page.getByRole("button", { name: "More for platform" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.waitForTimeout(400);
  const gone = await took(page, () => page.getByRole("menuitem", { name: "Sure?" }).click(), () => ![...document.querySelectorAll(".word .word__term")].some((x) => x.textContent === "platform"));
  assert.ok(gone < FEW, `${gone}`);
  assert.equal(await s.focused(), "Edit seat", "the keyboard is at the next one");
  assert.deepEqual((await until(stored, (list) => list.length === 2)).map((e) => [e.term, e.keep, e.translations]), [["seat", false, { vi: "ghế" }], ["ticket", true, {}]]);
  await s.close();
});

test("a word that was not stored is in its form again with all that was typed, and can be saved from there", { skip: SKIP, timeout: 90_000 }, async () => {
  for (const [name, fail] of [["the server fails", (route) => route.fulfill(BROKEN)], ["there is no network", (route) => route.abort()]]) {
    const world = await newWorld(TRIP);
    await world.project.ok("PATCH", "/glossary", { set: [{ term: "platform", note: "Where a train stops" }] });
    const stored = async () => (await world.project.ok("GET", "/glossary")).data.map((e) => [e.term, e.note]);
    const s = await open(world.owner, world.slug, "/glossary", { motion: true, mayFail: true, before: slowly });
    const { page } = s;
    let isDown = true;
    await writes(page, "/glossary", (route) => setTimeout(() => (isDown ? fail(route) : route.continue()), LAG));
    await page.locator(".word").first().waitFor();

    // a change: the line shows what is stored, and the form is there again
    await page.getByRole("button", { name: "Edit platform" }).click();
    await page.locator('.word [name="note"]').fill("Where people wait");
    await page.keyboard.press("Enter");
    await page.locator(".word:not(.is-open)", { hasText: "Where people wait" }).waitFor();
    await page.locator(".word.is-open .oops:not([hidden])").waitFor();
    assert.equal(await page.locator('.word [name="note"]').inputValue(), "Where people wait", name);
    assert.deepEqual(await stored(), [["platform", "Where a train stops"]]);
    isDown = false;
    await page.locator('.word [type="submit"]').click();
    assert.deepEqual(await until(stored, ([[, note]]) => note === "Where people wait"), [["platform", "Where people wait"]]);

    // a new one, while the next is being typed: neither is lost
    isDown = true;
    await page.locator("[data-new]").click();
    await page.locator('[data-make] [name="term"]').fill("seat");
    await page.locator('[data-make] [name="in:vi"]').fill("ghế");
    await page.keyboard.press("Enter");
    await page.keyboard.type("window");
    await page.locator(".word.is-open .oops:not([hidden])").waitFor();
    assert.deepEqual([await page.locator('.word.is-open [name="term"]').inputValue(), await page.locator('.word.is-open [name="in:vi"]').inputValue()], ["seat", "ghế"]);
    assert.equal(await page.locator('[data-make] [name="term"]').inputValue(), "window");
    assert.ok(await page.evaluate(() => document.activeElement.closest("[data-make]")), "and nobody is taken away from what they type");
    isDown = false;
    await page.locator('.word.is-open [type="submit"]').click();
    await until(stored, (list) => list.length === 2);
    // with nothing typed since, it is back in the form it came from
    isDown = true;
    await page.locator('[data-make] [name="term"]').press("Enter");
    await page.locator("[data-make] .oops:not([hidden])").waitFor();
    assert.equal(await page.locator('[data-make] [name="term"]').inputValue(), "window");
    assert.deepEqual(await page.locator(".word:not(.is-open) .word__term").allInnerTexts(), ["platform", "seat"]);

    // one that is still there says so
    await page.locator("[data-new]").click();
    await page.getByRole("button", { name: "More for seat" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.waitForTimeout(400);
    await page.getByRole("menuitem", { name: "Sure?" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".word").length === 1);
    await s.message("Still there: seat");
    assert.deepEqual(await page.locator(".word .word__term").allInnerTexts(), ["platform", "seat"]);
    await s.close();
  }
});

test("a word that fails once its page is left is said, and goes out again from there", { skip: SKIP, timeout: 60_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("PATCH", "/glossary", { set: [{ term: "platform" }] });
  const s = await open(world.owner, world.slug, "/glossary", { motion: true, mayFail: true, before: slowly });
  const { page } = s;
  let isDown = true;
  await writes(page, "/glossary", (route) => setTimeout(() => (isDown ? route.abort() : route.continue()), LAG));
  await page.locator("[data-new]").click();
  await page.locator('[data-make] [name="term"]').fill("seat");
  await page.keyboard.press("Enter");
  await page.evaluate(() => (location.hash = "#/memory"));
  await s.message("Not saved: seat");
  isDown = false;
  await page.locator(".toast [data-toast-action]").click();
  const words = await until(async () => (await world.project.ok("GET", "/glossary")).data, (list) => list.length === 2);
  assert.deepEqual(words.map((e) => e.term), ["platform", "seat"]);
  await s.close();
});

const tmx = (units) => `<tmx version="1.4"><header srclang="en" datatype="plaintext" segtype="sentence" o-tmf="x" adminlang="en" creationtool="t" creationtoolversion="1"/><body>${units.map(([en, vi]) => `<tu><tuv xml:lang="en"><seg>${en}</seg></tuv><tuv xml:lang="vi"><seg>${vi}</seg></tuv></tu>`).join("")}</body></tmx>`;

test("entries of the memory leave at once, are not there when it opens again, and stand in their place when it failed", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  await call(world.owner.token, "POST", "/v1/memory/import", { name: "trains.tmx", data: tmx([["Bus", "Xe buýt"], ["Platform", "Sân ga"], ["Seat", "Ghế"], ["Ticket", "Vé"]]) });
  const stored = async () => (await call(world.owner.token, "GET", "/v1/memory?limit=200")).body.data.map((it) => it.source).sort();
  const s = await open(world.owner, world.slug, "#/memory", { motion: true, mayFail: true, before: slowly });
  const { page } = s;
  let how = null;
  await writes(page, "/memory", (route) => setTimeout(() => (how ? how(route) : route.continue()), LAG));
  const lines = () => page.locator(".memo:not([inert])").count();
  await page.locator(".memo [data-pick]").nth(3).waitFor();
  const before = await page.locator(".memo:not([inert])").allInnerTexts();
  const choose = async () => {
    for (const i of [1, 2]) await page.locator(".memo:not([inert]) [data-pick]").nth(i).click();
  };
  const press = () => page.locator('[data-do="drop"]').click();
  const fewer = () => document.querySelectorAll(".memo:not([inert])").length === 2;

  for (const fail of [(route) => route.fulfill(BROKEN), (route) => route.abort()]) {
    how = fail;
    await choose();
    const ms = await took(page, press, fewer);
    assert.ok(ms < FEW, `${ms}`);
    await page.locator('.toast--error [role="alert"], .toast--error').first().waitFor();
    await until(lines, (n) => n === 4);
    assert.deepEqual(await page.locator(".memo:not([inert])").allInnerTexts(), before, "each where it was");
    assert.equal((await stored()).length, 4);
    await page.locator(".toast [data-toast-close]").first().click();
  }

  how = null;
  await choose();
  assert.ok((await took(page, press, fewer)) < FEW);
  assert.equal(await page.locator(".toast--success").count(), 0, "nothing says that they are deleted before they are");
  // the page is left and opened again while they are on their way
  await page.evaluate(() => (location.hash = "#/"));
  await s.message("2 translations deleted");
  await page.evaluate(() => (location.hash = "#/memory"));
  await page.locator(".memo").first().waitFor();
  assert.equal(await lines(), 2, "they are not there for a moment either");
  assert.equal((await stored()).length, 2);
  await s.close();
});

test("an ignored finding is brought back at once, and is ignored again when that failed", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  const { data } = await world.project.ok("GET", "/qa?language=vi");
  const all = data.flatMap(({ key, issues }) => issues.filter(({ code }) => code !== "empty_target").map(({ code, detail }) => ({ key, code, detail })));
  for (const it of all) await world.project.ok("PUT", "/qa/ignored", { ...it, language: "vi", ignored: true });
  const s = await open(world.owner, world.slug, "/checks", { motion: true, mayFail: true, before: slowly });
  const { page } = s;
  let isDown = true;
  await writes(page, "/qa/ignored", (route) => setTimeout(() => (isDown ? route.fulfill(BROKEN) : route.continue()), LAG));
  await page.getByRole("button", { name: `${all.length} ignored` }).click();
  await page.locator(".kept").nth(all.length - 1).waitFor();
  const one = () => page.locator('.kept:not([inert]) [data-do="back"]').first().click();
  const fewer = (n) => document.querySelectorAll(".kept:not([inert])").length === n;
  assert.ok((await took(page, one, fewer, all.length - 1)) < FEW);
  await s.message("Still ignored");
  await page.waitForFunction((n) => document.querySelectorAll(".kept:not([inert])").length === n, all.length);
  isDown = false;
  assert.ok((await took(page, one, fewer, all.length - 1)) < FEW);
  const found = await until(async () => (await world.project.ok("GET", "/qa?language=vi")).data.flatMap((it) => it.issues).filter((it) => !it.ignored && it.code !== "empty_target"), (list) => list.length === 1);
  assert.equal(found.length, 1);
  await s.close();
});

test("an address has its new name and settings at once, and its form is there again when they were not stored", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("POST", "/deliveries", {});
  const stored = async () => (await world.project.ok("GET", "/deliveries")).data[0];
  const s = await open(world.owner, world.slug, "/delivery", { motion: true, mayFail: true, before: slowly });
  const { page } = s;
  let how = null;
  const bodies = [];
  await page.route(/\/deliveries\/[^/]+$/, (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    bodies.push(route.request().postDataJSON());
    setTimeout(() => (how ? how(route) : route.continue()), LAG);
  });
  const change = page.locator('[data-do="change"]');
  const form = page.locator("form.goes");
  const named = (name) => document.querySelector(".delivery h2").textContent === name && !document.querySelector("form.goes");
  const name = async () => page.locator(".delivery h2").innerText();
  const first = await name();

  await change.click();
  await form.locator('[name="name"]').fill("Phone");
  const ms = await took(page, () => page.keyboard.press("Enter"), named, "Phone");
  assert.ok(ms < FEW, `${ms}`);
  assert.equal(await s.focused(), "Change");
  assert.equal((await until(stored, (d) => d.name === "Phone")).name, "Phone");

  for (const [tried, fail] of [["Tablet", (route) => route.fulfill(BROKEN)], ["Watch", (route) => route.abort()]]) {
    how = fail;
    await change.click();
    await form.locator('[name="name"]').fill(tried);
    await form.locator('[data-flip="automatic"]').click();
    await form.locator('[type="submit"]').click();
    await page.waitForFunction((name) => document.querySelector(".delivery h2").textContent === name, tried);
    await form.locator(".oops:not([hidden])").waitFor();
    assert.equal(await name(), "Phone", "the page says what is stored");
    assert.equal(await form.locator('[name="name"]').inputValue(), tried);
    assert.equal(await form.locator('[data-flip="automatic"]').getAttribute("aria-checked"), "false");
    await page.keyboard.press("Escape");
  }
  // the next change goes out while one before it fails, and takes that along
  let isFirst = true;
  how = (route) => (isFirst ? ((isFirst = false), route.fulfill(BROKEN)) : route.continue());
  await change.click();
  await form.locator('[name="name"]').fill("Watch");
  await page.keyboard.press("Enter");
  await change.click();
  await form.locator('[data-flip="automatic"]').click();
  await form.locator('[type="submit"]').click();
  const now = await until(stored, (d) => !d.automatic);
  assert.deepEqual([now.name, now.automatic], ["Watch", false]);
  assert.deepEqual(bodies.slice(-2), [{ name: "Watch" }, { automatic: false, name: "Watch" }]);
  assert.equal(await form.count(), 0);
  assert.notEqual(first, "Watch");
  await s.close();
});

test("a site is on the list and off it at once, and both are taken back when they failed", { skip: SKIP, timeout: 90_000 }, async () => {
  const world = await newWorld(TRIP);
  await world.project.ok("POST", "/deliveries", {});
  await world.project.ok("POST", "/sites", { origin: "https://shop.example" });
  const stored = async () => (await world.project.ok("GET", "/sites")).data.map((it) => it.origin);
  const s = await open(world.owner, world.slug, "/delivery", { motion: true, mayFail: true, before: slowly });
  const { page } = s;
  let isDown = false;
  await writes(page, "/sites", (route) => setTimeout(() => (isDown ? route.abort() : route.continue()), LAG));
  const shown = () => page.locator("[data-site]:not([inert]) b").allInnerTexts();
  const has = ([site, is]) => Boolean(document.querySelector(`[data-site="${site}"]:not([inert])`)) === is;
  await page.locator("[data-site]").waitFor();

  await page.locator("[data-site-new]").click();
  await page.locator('[name="origin"]').fill("app.example");
  assert.ok((await took(page, () => page.keyboard.press("Enter"), has, ["https://app.example", true])) < FEW);
  assert.deepEqual(await until(stored, (list) => list.length === 2), ["https://app.example", "https://shop.example"]);
  assert.ok((await took(page, () => page.getByRole("button", { name: "Remove app.example" }).click(), has, ["https://app.example", false])) < FEW);
  assert.equal(await s.focused(), "Remove shop.example");
  assert.deepEqual(await until(stored, (list) => list.length === 1), ["https://shop.example"]);

  isDown = true;
  await page.getByRole("button", { name: "Remove shop.example" }).click();
  await s.message("Still there: shop.example");
  assert.deepEqual(await shown(), ["https://shop.example"]);
  await page.locator("[data-site-new]").click();
  await page.locator('[name="origin"]').fill("other.example");
  await page.keyboard.press("Enter");
  await page.locator(".sites .oops:not([hidden])").waitFor();
  assert.deepEqual(await shown(), ["https://shop.example"]);
  assert.equal(await page.locator('[name="origin"]').inputValue(), "https://other.example");
  isDown = false;
  await page.keyboard.press("Enter");
  assert.deepEqual(await until(stored, (list) => list.length === 2), ["https://other.example", "https://shop.example"]);
  await s.close();
});
