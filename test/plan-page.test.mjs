// The Plan page (public/js/views/billing.js) in a browser: what its buttons ask before they charge a
// card, and how it waits when Polar's word, or the server's, is late or lost. The page comes from the
// test server; each test answers the billing requests itself, and moves the page's clock. It needs
// Chromium through Playwright, which is no dependency of this repository: without it every test here
// is skipped.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const BASE = process.env.LOCODECK_TEST_BASE;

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
const SKIP = !browser ? "needs Playwright and its Chromium (npm install --no-save playwright && npx playwright install chromium)" : !BASE && "needs the test server (run through npm test)";

const usd = (amount, interval = "month") => ({ amount, currency: "usd", interval });
const LIMITS = {
  free: { words: 20000, monthly_credits: 100, api_keys_per_project: 1 },
  plus: { words: 100000, monthly_credits: 1000, api_keys_per_project: 5 },
  pro: { words: null, monthly_credits: 10000, api_keys_per_project: null },
};
const NAMES = { free: "Free", plus: "Plus", pro: "Pro" };
const PLANS = {
  enabled: true,
  plans: [
    { id: "free", name: "Free", price: usd(0), seat_price: null, yearly: null, ...LIMITS.free },
    { id: "plus", name: "Plus", price: usd(900), seat_price: usd(900), yearly: { price: usd(7560, "year"), seat_price: usd(7560, "year") }, ...LIMITS.plus },
    { id: "pro", name: "Pro", price: usd(2900), seat_price: usd(900), yearly: { price: usd(24360, "year"), seat_price: usd(7560, "year") }, ...LIMITS.pro },
  ],
  credit_packs: [{ id: "prod_pack_5k", credits: 5000, price: usd(500, null) }],
};
const RENEWAL = "2027-12-22T09:00:00.000Z";

// An account as GET /v1/billing answers it. `next` is what its subscription renews as, when not as it is.
const account = ({ plan = "plus", interval = "year", seats = 0, bought = 0, left = 640, next = {} } = {}) => ({
  enabled: true,
  plan: { id: plan, name: NAMES[plan], interval },
  limits: LIMITS[plan],
  usage: { words: 1200 },
  credits: { plan_left: left, plan_allowance: LIMITS[plan].monthly_credits, purchased: bought, period_start: "2026-12-22T09:00:00.000Z", period_end: "2027-01-22T09:00:00.000Z" },
  subscription: { status: "active", plan, interval, cancel_at_period_end: false, current_period_end: RENEWAL, ...next },
  seats: { allowed: seats, used: 0, purchased: seats, for_sale: true },
  portal: true,
});

// The answer to a request that never arrives, and one whose body breaks off.
const LOST = Symbol("lost");
const CUT = Symbol("cut");

let token;
// The page of an account. `world.account` is what the API says of it, and `world.answers` holds the
// answers to the next requests that change something, in turn.
async function open(world, query = "") {
  token ??= await signUp();
  const context = await browser.newContext({ reducedMotion: "reduce", serviceWorkers: "block" });
  await context.addInitScript((value) => localStorage.setItem("locodeck_token", value), token);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.install();
  const sent = [];
  const say = (route, value) => {
    if (value === LOST) return route.abort("connectionreset");
    if (value === CUT) return route.fulfill({ status: 200, contentType: "application/json", body: '{"changed":tr' });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(value) });
  };
  await page.route("**/v1/billing/plans", (route) => say(route, PLANS));
  await page.route("**/v1/billing", (route) => say(route, world.account));
  for (const path of ["checkout", "seats"]) {
    await page.route(`**/v1/billing/${path}`, (route) => {
      sent.push(route.request().postDataJSON());
      return say(route, world.answers.shift());
    });
  }
  await page.goto(`${BASE}/#/billing${query}`);
  await page.locator("[data-do]").waitFor();
  return {
    page,
    sent,
    note: () => page.locator("[data-note]").innerText().then((text) => text.replace(/\s+/g, " ").trim()),
    toasts: () => page.locator(".toast__title").allInnerTexts(),
    plan: () => page.locator('[data-do] [data-action="plan"]').first(),
    // a press, and the time after which a second one is an answer
    async press(button) {
      await button.click();
      await page.clock.runFor(400);
    },
    async seats(count) {
      await page.locator('input[name="seats"]').fill(String(count));
      const submit = page.locator("[data-update-seats]");
      await this.press(submit);
      await submit.click();
    },
    // the page's next question about the account, 3 seconds later, and what it does with the answer
    async asksAgain() {
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/v1/billing");
      await page.clock.runFor(3000);
      await answered;
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
    },
    close: () => context.close(),
  };
}

async function signUp() {
  const email = `plan-page-${randomBytes(4).toString("hex")}@example.com`;
  const res = await fetch(`${BASE}/v1/auth/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", name: "Plan page" }),
  });
  assert.equal(res.status, 201);
  return (await res.json()).token;
}

const has = async (read, text, message) => {
  for (let i = 0; i < 50; i++) {
    const now = await read();
    if (now.includes(text)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`${message ?? "the page"} should say ${JSON.stringify(text)}, not ${JSON.stringify(await read())}`);
};

test("a change that charges the card asks first, one for the renewal says from when, and keeping the plan asks nothing", { skip: SKIP }, async () => {
  const world = { account: account({ interval: "month", seats: 2 }), answers: [{ changed: true, effective: "now" }] };
  const p = await open(world);
  await p.page.locator('[data-look="pro"]').first().click();
  await p.press(p.plan());
  assert.equal(await p.plan().innerText(), "Charge the card now?");
  assert.deepEqual(p.sent, [], "nothing is sent yet");
  // pressing anywhere else takes the question back
  await p.press(p.page.locator('[data-interval="year"]'));
  assert.equal(await p.plan().innerText(), "Switch to Pro");
  await p.press(p.plan());
  await p.plan().click();
  await has(p.note, "Switching to Pro");
  assert.deepEqual(p.sent, [{ product: "pro", interval: "year", expected: "now", seats: 2 }]);
  world.account = account({ plan: "pro", seats: 2 });
  await p.asksAgain();
  await has(p.toasts, "You are on Pro");
  assert.equal(await p.note(), "");

  // the way back waits for the renewal, and is called off with one press
  world.answers = [{ changed: true, effective: "next_period" }, { changed: true, effective: "keep" }];
  await p.page.locator('[data-look="plus"]').first().click();
  await p.press(p.plan());
  assert.equal(await p.plan().innerText(), "From 22 December 2027?");
  await p.plan().click();
  await has(p.toasts, "Plus from 22 December 2027");
  await p.page.locator('[data-look="pro"]').first().click();
  assert.equal(await p.plan().innerText(), "Keep Pro");
  await p.plan().click();
  await has(p.toasts, "Pro stays");
  assert.match(await p.page.locator("[data-do]").innerText(), /^Your plan, renews 22 Dec 2027$/);
  assert.deepEqual(p.sent.slice(1).map((body) => body.expected), ["next_period", "keep"]);
  await p.close();
});

test("seats whose answer was lost are waited for until the account has that many, whatever else changes", { skip: SKIP }, async () => {
  const world = { account: account({ seats: 1 }), answers: [LOST] };
  const p = await open(world);
  await p.seats(3);
  await has(p.toasts, "Not confirmed yet");
  assert.equal(await p.note(), "Adding 2 seats");
  // credits spent meanwhile, and a seat added on another page
  for (const change of [{ seats: 1, left: 200 }, { seats: 2, left: 200 }]) {
    world.account = account(change);
    await p.asksAgain();
    assert.equal(await p.note(), "Adding 2 seats", JSON.stringify(change));
  }
  world.account = account({ seats: 3, left: 200 });
  await p.asksAgain();
  await has(p.toasts, "2 seats added");
  assert.equal(await p.note(), "");
  await p.close();
});

test("a seat change that succeeds ends the wait for one whose answer was lost", { skip: SKIP }, async () => {
  const world = { account: account({ seats: 1 }), answers: [LOST, { seats: { allowed: 2, used: 0, purchased: 2 } }] };
  const p = await open(world);
  await p.seats(3);
  await has(p.note, "Adding 2 seats");
  await p.seats(2);
  await has(p.toasts, "1 seat added");
  assert.equal(await p.note(), "");
  // also when it succeeds after the page stopped asking
  world.answers = [LOST, { seats: { allowed: 1, used: 0, purchased: 1 } }];
  world.account = account({ seats: 2 });
  await p.seats(4);
  await has(p.note, "Adding 2 seats");
  for (let i = 0; i < 10; i++) await p.asksAgain();
  await has(p.note, "Polar has not confirmed it yet.");
  await p.seats(1);
  await has(p.toasts, "1 seat removed");
  assert.equal(await p.note(), "");
  assert.deepEqual(p.sent.map((body) => [body.expected, body.seats]), [[1, 3], [1, 2], [2, 4], [2, 1]]);
  await p.close();
});

test("on the way back from payment the page waits 30 seconds for what was bought, and then again when asked to", { skip: SKIP }, async () => {
  const world = { account: account({ bought: 100 }), answers: [] };
  const p = await open(world, "?checkout=co_1");
  await has(p.note, "Confirming your payment");
  assert.equal(new URL(p.page.url()).hash, "#/billing", "a reload does not wait again");
  // credits spent meanwhile are no payment
  world.account = account({ bought: 100, left: 12 });
  for (let i = 0; i < 9; i++) {
    await p.asksAgain();
    assert.equal(await p.note(), "Confirming your payment", `after ${3 * (i + 1)} seconds`);
  }
  await p.asksAgain();
  await has(p.note, "Polar has not confirmed it yet.");
  await p.page.locator('[data-action="check"]').click();
  await has(p.note, "Confirming your payment");
  world.account = account({ bought: 5100, left: 12 });
  await p.asksAgain();
  await has(p.toasts, "Payment confirmed");
  assert.equal(await p.note(), "");
  await p.close();
});

test("a seat change made while a payment is waited for is not taken for it", { skip: SKIP }, async () => {
  const world = { account: account({ seats: 1 }), answers: [{ seats: { allowed: 2, used: 0, purchased: 2 } }] };
  const p = await open(world, "?checkout=co_2");
  await has(p.note, "Confirming your payment");
  await p.seats(2);
  await has(p.toasts, "1 seat added");
  world.account = account({ seats: 2 });
  await p.asksAgain();
  assert.equal(await p.note(), "Confirming your payment");
  assert.deepEqual(await p.toasts(), ["1 seat added"]);
  world.account = account({ seats: 2, bought: 5000 });
  await p.asksAgain();
  await has(p.toasts, "Payment confirmed");
  await p.close();
});

test("a plan kept or changed for the renewal while a payment is waited for is not taken for it", { skip: SKIP }, async () => {
  const cases = [
    ["keep", { plan: "pro", next: { plan: "plus" } }, { plan: "pro" }],
    ["next_period", { plan: "pro" }, { plan: "pro", next: { plan: "plus" } }],
  ];
  for (const [effective, before, after] of cases) {
    const world = { account: account(before), answers: [{ changed: true, effective }] };
    const p = await open(world, "?checkout=co_3");
    await has(p.note, "Confirming your payment");
    if (effective === "next_period") await p.page.locator('[data-look="plus"]').first().click();
    await p.press(p.plan());
    if (effective === "next_period") await p.plan().click();
    await has(p.toasts, effective === "keep" ? "Pro stays" : "Plus from 22 December 2027");
    assert.deepEqual(p.sent.map((body) => body.expected), [effective]);
    world.account = account(after);
    await p.asksAgain();
    assert.equal(await p.note(), "Confirming your payment", effective);
    world.account = account({ ...after, bought: 5000 });
    await p.asksAgain();
    await has(p.toasts, "Payment confirmed");
    await p.close();
  }
});

test("a switch that is charged at once is waited for when its answer is lost or breaks off, and no other", { skip: SKIP }, async () => {
  for (const answer of [LOST, CUT]) {
    const world = { account: account(), answers: [answer] };
    const p = await open(world);
    await p.page.locator('[data-look="pro"]').first().click();
    await p.press(p.plan());
    await p.plan().click();
    await has(p.toasts, "Not confirmed yet", String(answer.description));
    assert.equal(await p.note(), "Switching to Pro");
    world.account = account({ plan: "pro" });
    await p.asksAgain();
    await has(p.toasts, "You are on Pro");
    assert.equal((await p.toasts()).some((text) => text.startsWith("Still on")), false);
    await p.close();
  }

  // a change called off charges nothing, so nothing is waited for, but neither did nothing change
  const p = await open({ account: account({ plan: "pro", next: { plan: "plus" } }), answers: [LOST] });
  await p.plan().click();
  await has(p.toasts, "Not confirmed yet");
  assert.equal(await p.note(), "");
  await p.close();
});
