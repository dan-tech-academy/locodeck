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
