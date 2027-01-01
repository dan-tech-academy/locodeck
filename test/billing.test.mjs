// Billing (worker/billing.ts, worker/polar.ts) end to end against the second test server, which
// test/run.mjs starts with billing on and with Polar's API pointed at LOCODECK_TEST_POLAR_PORT. This
// file plays Polar on that port with the stand-in in test/polar-stand-in.mjs, which answers product,
// customer, checkout, subscription and customer session requests and records what it received.
// Webhooks are signed with the secret the server was given, as Polar signs them.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  createCheckout,
  creditPacks,
  planPrice,
  polarBaseUrl,
  priceOf,
  productPrice,
  seatPriceOf,
  setSubscriptionSeats,
  switchSubscription,
} from "../worker/polar.ts";
import { STATE, d1 } from "./local-d1.mjs";
import {
  BASE,
  LOG,
  NEXT_PERIOD,
  NO_MAIL_DOMAIN,
  PERIOD,
  SECRET,
  YEAR,
  deliver,
  iso,
  literal,
  logWith,
  periodFrom,
  polar,
  renewed,
  setAccount,
  signature,
  startPolar,
  stopPolar,
  subscription,
  webhook,
} from "./polar-stand-in.mjs";

const ORIGIN = new URL(BASE).origin;
const SKIP = (!STATE || !SECRET || !LOG) && "needs the billing test server, its database, its webhook secret and its log (run through npm test)";
const RUN = randomBytes(4).toString("hex");

after(stopPolar);

// ---------- the API ----------

async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const get = (path, opts) => call("GET", path, opts);
const post = (path, body, opts = {}) => call("POST", path, { ...opts, body });
const patch = (path, body, opts = {}) => call("PATCH", path, { ...opts, body });

async function newUser(name, email = `billing-${name}-${RUN}@example.com`) {
  const res = await post("/v1/auth/signup", { email, password: "password123", name });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { id: res.body.user.id, email, token: res.body.token };
}

const billing = async (user) => {
  const res = await get("/v1/billing", { token: user.token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const checkout = (user, product, headers) => post("/v1/billing/checkout", { product }, { token: user.token, headers });
// a checkout for a plan paid by the month or by the year
const choose = (user, product, interval) => post("/v1/billing/checkout", { product, interval }, { token: user.token });
const requests = (mark) => polar.since(mark).map((r) => `${r.method} ${r.path}`);
const customerPath = (user) => `/v1/customers/external/${user.id}`;

// what every account starts with, beside what it buys
const WELCOME = 1000;
const grantsOf = (user) => d1(`SELECT kind, credits, external_id, note FROM credit_grants WHERE user_id = ${literal(user.id)} AND kind <> 'welcome' ORDER BY created_at, rowid`);

const order = (user, fields = {}) => ({
  id: `order_${randomUUID()}`,
  status: "paid",
  billing_reason: "purchase",
  product_id: "prod_pack_5k",
  net_amount: 500,
  refunded_amount: 0,
  created_at: iso(Date.now()),
  customer: { id: `cus_${user.id}`, external_id: user.id },
  metadata: {},
  ...fields,
});

// A run of the hourly task, and the requests it sent to Polar.
async function hourly() {
  await startPolar();
  const mark = polar.requests.length;
  assert.equal((await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`)).status, 200);
  return polar.since(mark);
}

const ago = (hours) => iso(Date.now() - hours * 3_600_000);
const monthStart = () => {
  const now = new Date();
  return iso(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
};

// ---------- configuration, without the server ----------

test("Polar's address is POLAR_API_URL when set, else its sandbox or production server", () => {
  assert.equal(polarBaseUrl({}), "https://api.polar.sh");
  assert.equal(polarBaseUrl({ POLAR_SERVER: "production" }), "https://api.polar.sh");
  assert.equal(polarBaseUrl({ POLAR_SERVER: " Sandbox " }), "https://sandbox-api.polar.sh");
  assert.equal(polarBaseUrl({ POLAR_SERVER: "sandbox", POLAR_API_URL: "http://127.0.0.1:8790/" }), "http://127.0.0.1:8790");
  assert.equal(polarBaseUrl({ POLAR_API_URL: "  " }), "https://api.polar.sh");
});

test("credit packs and prices are read leniently: a bad entry or price is left out", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  assert.deepEqual([...creditPacks(" prod_a:5000 , prod_b:25000,,")], [["prod_a", 5000], ["prod_b", 25000]]);
  assert.equal(warn.mock.callCount(), 0);
  assert.deepEqual([...creditPacks("prod_a:0,prod_b:-5,prod_c:1.5,prod_d,:100,prod_e:12x")], []);
  assert.equal(warn.mock.callCount(), 6, "each entry left out is logged");
  assert.deepEqual([...creditPacks(undefined)], []);
  const fixed = (fields) => ({ amount_type: "fixed", price_amount: 900, price_currency: "USD", ...fields });
  assert.deepEqual(priceOf({ recurring_interval: "month", prices: [fixed()] }), { amount: 900, currency: "usd", interval: "month" });
  assert.deepEqual(priceOf({ recurring_interval: null, prices: [fixed({ recurring_interval: "year" })] }), { amount: 900, currency: "usd", interval: "year" });
  assert.equal(priceOf({ prices: [{ amount_type: "custom" }, { amount_type: "free" }, fixed({ is_archived: true })] }), null);
  assert.equal(priceOf({ prices: [fixed({ price_amount: -1 }), fixed({ price_currency: "dollars" })] }), null);
  assert.equal(priceOf(null), null);
});

test("a plan's price is its fixed price plus one seat, whether Polar sells it per seat, fixed, or both", (t) => {
  const error = t.mock.method(console, "error", () => {});
  const seat = (amount, fields = {}) => ({
    amount_type: "seat_based",
    price_currency: "USD",
    seat_tiers: { seat_tier_type: "volume", tiers: [{ min_seats: 1, max_seats: null, price_per_seat: amount }], minimum_seats: 1 },
    ...fields,
  });
  const fixed = (amount, fields = {}) => ({ amount_type: "fixed", price_amount: amount, price_currency: "usd", ...fields });
  const month = (amount) => ({ amount, currency: "usd", interval: "month" });
  const prices = (product) => ({ fixed: priceOf(product), seat: seatPriceOf(product) });

  // Plus sold per seat: $9, and $9 a seat
  const plus = { recurring_interval: "month", prices: [seat(900)] };
  assert.deepEqual(prices(plus), { fixed: null, seat: month(900) });
  assert.deepEqual(planPrice(prices(plus)), month(900));
  // Pro at $20 plus $9 a seat: $29, and $9 a seat
  const pro = { recurring_interval: "month", prices: [fixed(2000), seat(900)] };
  assert.deepEqual(planPrice(prices(pro)), month(2900));
  assert.deepEqual(seatPriceOf(pro), month(900));
  // a fixed price alone, as before seats: the price as it is, and no seat price
  const flat = { recurring_interval: "month", prices: [fixed(2900)] };
  assert.deepEqual([planPrice(prices(flat)), seatPriceOf(flat)], [month(2900), null]);
  assert.equal(planPrice({ fixed: null, seat: null }), null);

  // the seat price is the first tier's, of the first seat price that is not archived; the interval
  // comes from the product, or else from the price
  const tiered = seat(0, { seat_tiers: { tiers: [{ min_seats: 11, price_per_seat: 700 }, { min_seats: 1, price_per_seat: 900 }] } });
  assert.deepEqual(seatPriceOf({ recurring_interval: "month", prices: [seat(1, { is_archived: true }), tiered] }), month(900));
  assert.deepEqual(seatPriceOf({ prices: [seat(900, { recurring_interval: "year" })] }), { amount: 900, currency: "usd", interval: "year" });
  assert.equal(seatPriceOf({ prices: [seat(-1), seat(900, { price_currency: "dollars" }), seat(900, { seat_tiers: null })] }), null);
  assert.equal(seatPriceOf(null), null);

  // a fixed price and a seat price that cannot add up show no price, and say why in the log
  assert.equal(planPrice({ fixed: month(2000), seat: { amount: 900, currency: "eur", interval: "month" } }), null);
  assert.equal(planPrice({ fixed: month(2000), seat: { amount: 900, currency: "usd", interval: "year" } }), null);
  assert.equal(error.mock.callCount(), 2);
});

test("a price Polar did not give is asked again after a minute, and a price given is kept for 10 minutes", async (t) => {
  t.mock.method(console, "error", () => {});
  const env = { POLAR_ACCESS_TOKEN: "test-token", POLAR_API_URL: "https://polar.unit.test" };
  let polarAnswers = () => {
    throw new TypeError("fetch failed");
  };
  const fetched = t.mock.method(globalThis, "fetch", async () => polarAnswers());
  const unavailable = (e) => e.status === 502 && e.code === "billing_unavailable";
  const at = Date.UTC(2026, 11, 19);
  await assert.rejects(productPrice(env, "prod_unit", at), unavailable);
  polarAnswers = () =>
    new Response(JSON.stringify({ recurring_interval: "month", prices: [{ amount_type: "fixed", price_amount: 900, price_currency: "usd" }] }));
  await assert.rejects(productPrice(env, "prod_unit", at + 59_999), unavailable);
  assert.equal(fetched.mock.callCount(), 1, "the failure is remembered for a minute");
  const price = { amount: 900, currency: "usd", interval: "month" };
  assert.deepEqual(await productPrice(env, "prod_unit", at + 60_000), price);
  assert.deepEqual(await productPrice(env, "prod_unit", at + 60_000 + 599_999), price);
  assert.equal(fetched.mock.callCount(), 2);
});

test("Polar's pages are followed over https only, unless POLAR_API_URL points at a stand-in", async (t) => {
  t.mock.method(console, "error", () => {});
  let page = "";
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ id: "chk_unit", url: page }), { status: 201 }));
  const request = {
    productId: "prod_plus",
    customerId: "cus_unit",
    userId: "user-1",
    successUrl: "https://locodeck.example/#/billing",
    returnUrl: "https://locodeck.example/#/billing",
    customerIp: null,
  };
  const production = { POLAR_ACCESS_TOKEN: "test-token" };
  page = "https://polar.sh/checkout/chk_unit";
  assert.equal(await createCheckout(production, request), page);
  for (const refused of ["http://polar.sh/checkout/chk_unit", "javascript:alert(1)", "not an address"]) {
    page = refused;
    await assert.rejects(createCheckout(production, request), (e) => e.status === 502, refused);
  }
  page = "http://127.0.0.1:8790/checkout/chk_unit";
  assert.equal(await createCheckout({ ...production, POLAR_API_URL: "http://127.0.0.1:8790" }, request), page);
});

// ---------- plans and prices ----------

// When the first look-up of prices failed: the last test waits until the server stops remembering it.
let pricesFailedAt = 0;

test("plans show no prices while Polar cannot be reached, and ask Polar again only after a minute", { skip: SKIP }, async () => {
  pricesFailedAt = Date.now();
  try {
    // nothing listens on the stand-in's port yet: Polar is down
    const down = await get("/v1/billing/plans");
    assert.equal(down.status, 200, JSON.stringify(down.body));
    assert.equal(down.body.enabled, true);
    // the paid plans are still sold by the year, at a price not known now
    const unpriced = { price: null, seat_price: null };
    assert.deepEqual(
      down.body.plans.map((p) => [p.id, p.price, p.seat_price, p.yearly]),
      [["free", { amount: 0, currency: "usd", interval: "month" }, null, null], ["plus", null, null, unpriced], ["pro", null, null, unpriced]],
    );
    assert.deepEqual(down.body.credit_packs, [
      { id: "prod_pack_5k", credits: 5000, price: null },
      { id: "prod_pack_25k", credits: 25000, price: null },
      { id: "prod_pack_100k", credits: 100000, price: null },
    ]);
  } finally {
    await startPolar();
  }

  // Polar answers again, but the server remembers the failure for a minute and asks nothing meanwhile
  const mark = polar.requests.length;
  const soon = await get("/v1/billing/plans");
  assert.equal(soon.status, 200, JSON.stringify(soon.body));
  assert.deepEqual(
    soon.body.plans.map((p) => p.price),
    [{ amount: 0, currency: "usd", interval: "month" }, null, null],
  );
  assert.deepEqual(soon.body.credit_packs.map((p) => p.price), [null, null, null]);
  assert.equal(polar.requests.length, mark);
});

test("GET /v1/auth/config says billing is on, and GET /v1/billing shows a new account on Free", { skip: SKIP }, async () => {
  const config = await get("/v1/auth/config");
  assert.equal(config.status, 200);
  assert.equal(config.body.billing, true);

  const u = await newUser("new");
  const view = await billing(u);
  assert.deepEqual(view, {
    enabled: true,
    plan: { id: "free", name: "Free", interval: null },
    limits: { words: 20000, monthly_credits: 100, api_keys_per_project: 1 },
    usage: { words: 0 },
    credits: { plan_left: 100, plan_allowance: 100, purchased: WELCOME, period_start: view.credits.period_start, period_end: view.credits.period_end },
    subscription: null,
    seats: { allowed: 0, used: 0, purchased: 0, for_sale: false },
    portal: false,
  });
  assert.equal(view.credits.period_start, monthStart());
  assert.equal((await get("/v1/billing")).status, 401);
});

// ---------- checkout ----------

test("checkout opens a Polar checkout for a plan or a credit pack, for this user", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("checkout");
  for (const [product, productId] of [["plus", "prod_plus"], ["pro", "prod_pro"], ["prod_pack_25k", "prod_pack_25k"]]) {
    const mark = polar.requests.length;
    const res = await checkout(u, product, { "cf-connecting-ip": "203.0.113.7" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.match(res.body.url, /^https:\/\/polar\.test\/checkout\/chk_\d+$/);
    const sent = polar.since(mark).at(-1);
    assert.equal(`${sent.method} ${sent.path}`, "POST /v1/checkouts/");
    assert.equal(sent.headers.authorization, "Bearer test-token");
    assert.equal(sent.headers["polar-version"], "2026-10");
    assert.deepEqual(sent.body, {
      products: [productId],
      customer_id: `cus_${u.id}`,
      success_url: `${ORIGIN}/#/billing?checkout={CHECKOUT_ID}`,
      return_url: `${ORIGIN}/#/billing`,
      customer_ip_address: "203.0.113.7",
      metadata: { user_id: u.id },
    });
  }

  // anything else is refused before Polar is asked
  const mark = polar.requests.length;
  for (const product of ["prod_unknown", "free", "enterprise", "prod_plus", "", 42, null]) {
    const res = await checkout(u, product);
    assert.equal(res.status, 400, `${JSON.stringify(product)}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error.code, "validation");
    assert.equal(res.body.error.details.field, "product");
  }
  assert.equal(polar.requests.length, mark);
  assert.equal((await post("/v1/billing/checkout", { product: "plus" })).status, 401);
});

test("a plan is bought by the month unless the checkout asks for the year", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("interval");
  for (const [product, interval, productId] of [
    ["plus", undefined, "prod_plus"],
    ["plus", "month", "prod_plus"],
    ["plus", "year", "prod_plus_yearly"],
    ["pro", "month", "prod_pro"],
    ["pro", "year", "prod_pro_yearly"],
  ]) {
    const mark = polar.requests.length;
    const res = await choose(u, product, interval);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.url);
    assert.deepEqual(polar.since(mark).at(-1).body.products, [productId], `${product} by the ${interval}`);
  }

  // any other interval, and any at all for a credit pack, is refused before Polar is asked, also for
  // an account that would switch
  const subscriber = await newUser("interval-switch");
  await webhook("subscription.active", subscription(subscriber));
  const mark = polar.requests.length;
  const refused = [
    ...["week", "Year", "", null, 12, ["year"]].map((interval) => ["pro", interval, /^interval must be month or year$/]),
    ...["month", "year", null].map((interval) => ["prod_pack_5k", interval, /^A credit pack is paid once/]),
  ];
  for (const user of [u, subscriber]) {
    for (const [product, interval, message] of refused) {
      const res = await choose(user, product, interval);
      assert.equal(res.status, 400, `${product} ${JSON.stringify(interval)}: ${JSON.stringify(res.body)}`);
      assert.deepEqual([res.body.error.code, res.body.error.details], ["validation", { field: "interval" }]);
      assert.match(res.body.error.message, message);
    }
  }
  assert.equal(polar.requests.length, mark);
});

// ---------- the account's customer in Polar ----------

test("an account's customer is made before its first checkout, with its id and email alone, and used from then on", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("customer");
  let mark = polar.requests.length;
  assert.equal((await checkout(u, "plus")).status, 200);
  const sent = polar.since(mark);
  assert.deepEqual(requests(mark), [`GET ${customerPath(u)}`, "POST /v1/customers/", "POST /v1/checkouts/"]);
  assert.deepEqual(sent[1].body, { external_id: u.id, email: u.email });
  assert.equal(sent[2].body.customer_id, polar.customers.get(u.id).id);
  // the next checkout finds it
  mark = polar.requests.length;
  assert.equal((await checkout(u, "prod_pack_5k")).status, 200);
  assert.deepEqual(requests(mark), [`GET ${customerPath(u)}`, "POST /v1/checkouts/"]);

  // one Polar has for the account already is used as it is
  const known = await newUser("customer-known");
  polar.customers.set(known.id, { id: "cus_made_before", external_id: known.id, email: "someone@example.com" });
  mark = polar.requests.length;
  assert.equal((await checkout(known, "plus")).status, 200);
  assert.deepEqual(requests(mark), [`GET ${customerPath(known)}`, "POST /v1/checkouts/"]);
  assert.equal(polar.since(mark)[1].body.customer_id, "cus_made_before");
});

test("two first checkouts of an account at once share the one customer Polar makes", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("customer-race");
  const mark = polar.requests.length;
  // the first asks for a customer, and before Polar answers the second gets one made
  const held = polar.hold("POST");
  const first = checkout(u, "plus");
  await Promise.race([held.arrived, first]);
  assert.equal((await checkout(u, "pro")).status, 200);
  held.release();
  assert.equal((await first).status, 200, JSON.stringify((await first).body));
  assert.deepEqual(
    polar.since(mark).filter((r) => r.path === "/v1/checkouts/").map((r) => r.body.customer_id),
    [`cus_${u.id}`, `cus_${u.id}`],
  );
  assert.deepEqual(requests(mark).slice(-2), [`GET ${customerPath(u)}`, "POST /v1/checkouts/"], "Polar refused a second one, and has the first");
});

test("an address Polar takes no customer with opens no checkout, and the answer does not tell why", { skip: SKIP }, async () => {
  await startPolar();
  const other = await newUser("customer-other");
  polar.customers.set(`elsewhere-${RUN}`, { id: "cus_elsewhere", external_id: `elsewhere-${RUN}`, email: other.email.toUpperCase() });
  const noMail = await newUser("customer-no-mail", `billing-no-mail-${RUN}@${NO_MAIL_DOMAIN}`);
  const messages = [];
  for (const user of [other, noMail]) {
    for (const product of ["plus", "prod_pack_5k"]) {
      const mark = polar.requests.length;
      const res = await checkout(user, product);
      assert.equal(res.status, 409, JSON.stringify(res.body));
      assert.equal(res.body.error.code, "conflict");
      messages.push(res.body.error.message);
      assert.deepEqual(requests(mark), [`GET ${customerPath(user)}`, "POST /v1/customers/", `GET ${customerPath(user)}`]);
    }
  }
  assert.equal(new Set(messages).size, 1, messages.join("\n"));
  assert.match(messages[0], /email address: either it receives no mail, or another customer there has it\. Try again in a minute, or ask /);
});

test("while Polar cannot say which customer an account is, no checkout opens", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("customer-down");
  const unavailable = async () => {
    const mark = polar.requests.length;
    const res = await checkout(u, "plus");
    assert.equal(res.status, 502, JSON.stringify(res.body));
    assert.equal(res.body.error.code, "billing_unavailable");
    return requests(mark);
  };
  try {
    // an error of Polar's, and a token that may not read customers
    for (const status of [500, 403]) {
      Object.assign(polar, { failCustomers: 1, failCustomersStatus: status });
      assert.deepEqual(await unavailable(), [`GET ${customerPath(u)}`], `HTTP ${status}`);
    }
    // a refusal that is not about the address is not taken for one
    const held = polar.hold("POST");
    const refused = unavailable();
    await Promise.race([held.arrived, refused]);
    Object.assign(polar, { failCustomers: 1, failCustomersStatus: 403 });
    held.release();
    assert.deepEqual(await refused, [`GET ${customerPath(u)}`, "POST /v1/customers/"]);
  } finally {
    Object.assign(polar, { failCustomers: 0, failCustomersStatus: 500 });
  }
  await stopPolar();
  try {
    assert.deepEqual(await unavailable(), []);
  } finally {
    await startPolar();
  }
  assert.equal((await checkout(u, "plus")).status, 200);
});

// ---------- plan switches ----------

test("a live subscription switches plans: an upgrade now with an invoice, a downgrade at the next period", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("switch");
  const sub = (fields) => subscription(u, fields);
  await webhook("subscription.active", sub());
  assert.equal((await billing(u)).plan.id, "plus");

  // the same plan is a conflict, and Polar is not asked
  let mark = polar.requests.length;
  const same = await checkout(u, "plus");
  assert.equal(same.status, 409, JSON.stringify(same.body));
  assert.equal(same.body.error.code, "conflict");
  assert.equal(polar.requests.length, mark);

  // Polar's subscription is read before it is switched
  const switched = [`GET /v1/subscriptions/sub_${u.id}`, `PATCH /v1/subscriptions/sub_${u.id}`];
  // up: Pro now, billed prorated at once
  const up = await checkout(u, "pro");
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.deepEqual(up.body, { changed: true, effective: "now" });
  assert.deepEqual(requests(mark), switched);
  assert.deepEqual(polar.since(mark).at(-1).body, { product_id: "prod_pro", proration_behavior: "invoice" });
  // the account changes when Polar confirms it
  assert.equal((await billing(u)).plan.id, "plus");
  await webhook("subscription.updated", sub({ product_id: "prod_pro" }));
  let view = await billing(u);
  assert.equal(view.plan.id, "pro");
  assert.deepEqual([view.credits.plan_left, view.subscription.plan], [10000, "pro"]);

  // down: Plus from the next period, which Polar keeps as a pending update until then
  mark = polar.requests.length;
  const down = await checkout(u, "plus");
  assert.deepEqual(down.body, { changed: true, effective: "next_period" });
  assert.deepEqual(requests(mark), switched);
  assert.deepEqual(polar.since(mark).at(-1).body, { product_id: "prod_plus", proration_behavior: "next_period" });
  await webhook(
    "subscription.updated",
    sub({ product_id: "prod_pro", pending_update: { applies_at: NEXT_PERIOD.current_period_start, product_id: "prod_plus" } }),
  );
  view = await billing(u);
  assert.deepEqual([view.plan.id, view.credits.plan_left, view.subscription.plan], ["pro", 10000, "plus"]);
  // asking for it again, while it waits, is a conflict
  const pending = await checkout(u, "plus");
  assert.equal(pending.status, 409, JSON.stringify(pending.body));

  // the next period starts on Plus
  await webhook("subscription.cycled", sub({ product_id: "prod_plus", ...NEXT_PERIOD }));
  view = await billing(u);
  assert.deepEqual(
    [view.plan.id, view.credits.plan_left, view.credits.period_start, view.subscription.plan, view.subscription.current_period_end],
    ["plus", 1000, NEXT_PERIOD.current_period_start, "plus", NEXT_PERIOD.current_period_end],
  );

  // packs can always be bought; with an ended subscription a plan opens a new checkout
  assert.ok((await checkout(u, "prod_pack_5k")).body.url);
  await webhook("subscription.revoked", sub({ product_id: "prod_plus", status: "canceled", ended_at: iso(Date.now()), ...NEXT_PERIOD }));
  const fresh = await checkout(u, "pro");
  assert.equal(fresh.status, 200);
  assert.ok(fresh.body.url);
});

// The product that sells each plan, by how it is paid.
const SOLD = { "plus month": "prod_plus", "plus year": "prod_plus_yearly", "pro month": "prod_pro", "pro year": "prod_pro_yearly" };
const PAID = { month: PERIOD, year: YEAR };

test("a switch of plan and interval applies now when nothing the account has is lost, and else at the renewal", { skip: SKIP }, async () => {
  await startPolar();
  // from each, what applies now; the rest waits
  const now = {
    "plus month": ["plus year", "pro month", "pro year"],
    "plus year": ["pro year"],
    "pro month": ["pro year"],
    "pro year": [],
  };
  for (const from of Object.keys(SOLD)) {
    const u = await newUser(`table-${from.replace(" ", "-")}`);
    const current = subscription(u, { product_id: SOLD[from], ...PAID[from.split(" ")[1]] });
    for (const to of Object.keys(SOLD)) {
      const why = `${from} to ${to}`;
      const [plan, interval] = to.split(" ");
      await webhook("subscription.updated", current);
      const mark = polar.requests.length;
      const res = await choose(u, plan, interval);
      if (to === from) {
        assert.equal(res.status, 409, `${why}: ${JSON.stringify(res.body)}`);
        assert.equal(res.body.error.message, `This account is already on ${plan === "plus" ? "Plus" : "Pro"}, paid by the ${interval}.`);
        assert.deepEqual(requests(mark), [], why);
        continue;
      }
      const atOnce = now[from].includes(to);
      assert.deepEqual([res.status, res.body], [200, { changed: true, effective: atOnce ? "now" : "next_period" }], why);
      // decided from the subscription as Polar has it
      assert.deepEqual(requests(mark), [`GET /v1/subscriptions/${current.id}`, `PATCH /v1/subscriptions/${current.id}`], why);
      assert.deepEqual(polar.since(mark).at(-1).body, { product_id: SOLD[to], proration_behavior: atOnce ? "invoice" : "next_period" }, why);
    }
  }
});

test("a change from the month to the year bills a year now, and one back to the month waits for its end", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("year");
  const id = `sub_${u.id}`;
  // the webhook Polar sends after a change, with the state it is in then
  const reported = () => webhook("subscription.updated", polar.subscriptions.get(id));
  const conflict = async (product, interval) => {
    const mark = polar.requests.length;
    const res = await choose(u, product, interval);
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error.code, "conflict");
    assert.ok(!requests(mark).some((r) => r.startsWith("PATCH")), "nothing changes in Polar");
    return res.body.error.message;
  };
  await webhook("subscription.active", subscription(u, { seats: 3 }));
  setAccount(u, { plan_credits: 5 });

  const before = Date.now();
  assert.deepEqual((await choose(u, "plus", "year")).body, { changed: true, effective: "now" });
  await reported();
  let view = await billing(u);
  assert.deepEqual([view.plan, view.subscription.interval, view.seats.purchased], [{ id: "plus", name: "Plus", interval: "year" }, "year", 2]);
  // a new year from now, with the first month's credits
  const paid = periodFrom(view.credits.period_start, "year");
  assert.ok(Date.parse(view.credits.period_start) >= before);
  assert.equal(view.subscription.current_period_end, paid.current_period_end);
  assert.equal(view.credits.period_end, periodFrom(view.credits.period_start, "month").current_period_end);
  assert.equal(view.credits.plan_left, 1000);
  assert.equal(await conflict("plus", "year"), "This account is already on Plus, paid by the year.");

  // back to the month: scheduled, and shown so, though Polar's modified_at stays
  setAccount(u, { plan_credits: 40 });
  const { modified_at } = polar.subscriptions.get(id);
  assert.deepEqual((await choose(u, "plus", "month")).body, { changed: true, effective: "next_period" });
  assert.equal(polar.subscriptions.get(id).modified_at, modified_at);
  await reported();
  view = await billing(u);
  assert.deepEqual([view.plan.interval, view.subscription.plan, view.subscription.interval], ["year", "plus", "month"]);
  assert.deepEqual([view.credits.plan_left, view.subscription.current_period_end], [40, paid.current_period_end]);
  assert.equal(await conflict("plus", "month"), "The subscription already changes to Plus, paid by the month, at the end of this period.");
  // the last change asked for is the one that waits
  assert.deepEqual((await choose(u, "pro", "month")).body, { changed: true, effective: "next_period" });
  await reported();
  view = await billing(u);
  assert.deepEqual([view.plan.id, view.subscription.plan, view.subscription.interval], ["plus", "pro", "month"]);

  // a change now takes the scheduled one away; the same year goes on
  assert.deepEqual((await choose(u, "pro", "year")).body, { changed: true, effective: "now" });
  await reported();
  view = await billing(u);
  assert.deepEqual([view.plan, view.subscription.plan, view.subscription.interval], [{ id: "pro", name: "Pro", interval: "year" }, "pro", "year"]);
  assert.deepEqual([view.credits.plan_left, view.subscription.current_period_end, view.seats.purchased], [10000, paid.current_period_end, 2]);

  // nothing changes while the subscription is set to end
  polar.subscriptions.set(id, { ...polar.subscriptions.get(id), cancel_at_period_end: true, modified_at: iso(Date.now()) });
  await reported();
  assert.match(await conflict("plus", "month"), /^The subscription ends at the end of this period\./);
  polar.subscriptions.set(id, { ...polar.subscriptions.get(id), cancel_at_period_end: false, modified_at: iso(Date.now()) });
  await reported();

  // the renewal moves the account to what was scheduled
  assert.deepEqual((await choose(u, "plus", "month")).body, { changed: true, effective: "next_period" });
  const next = renewed(polar.subscriptions.get(id));
  await webhook("subscription.cycled", next);
  view = await billing(u);
  assert.deepEqual([view.plan, view.subscription.interval, view.seats.purchased], [{ id: "plus", name: "Plus", interval: "month" }, "month", 2]);
  assert.deepEqual([view.credits.period_start, view.credits.period_end, view.credits.plan_left], [next.current_period_start, next.current_period_end, 1000]);
  assert.equal(view.subscription.current_period_end, next.current_period_end);
});

test("a change that waits for the renewal is called off by choosing the plan as the account has it, and the renewal keeps it", { skip: SKIP }, async () => {
  await startPolar();
  for (const [from, to] of [["pro month", "plus month"], ["plus year", "plus month"], ["pro year", "plus month"]]) {
    const why = `${from}, set to become ${to}`;
    const u = await newUser(`keep-${from.replace(" ", "-")}`);
    const id = `sub_${u.id}`;
    const [plan, interval] = from.split(" ");
    const goesOn = async () => {
      const { plan: has, subscription: sub, seats, credits } = await billing(u);
      return [has.id, has.interval, sub.plan, sub.interval, seats.purchased, credits.plan_left];
    };
    const send = (body) => post("/v1/billing/checkout", { product: plan, interval, ...body }, { token: u.token });
    await webhook("subscription.active", subscription(u, { product_id: SOLD[from], seats: 3, ...PAID[interval] }));
    setAccount(u, { plan_credits: 40 });
    const kept = [plan, interval, plan, interval, 2, 40];

    // the change shows as soon as Polar has taken it, before its webhook comes
    assert.deepEqual((await choose(u, ...to.split(" "))).body, { changed: true, effective: "next_period" }, why);
    assert.deepEqual(await goesOn(), [plan, interval, ...to.split(" "), 2, 40], why);

    // what was confirmed is something else: nothing changes
    let mark = polar.requests.length;
    for (const expected of ["checkout", "now", "next_period"]) {
      const refused = await send({ expected });
      assert.deepEqual([refused.status, refused.body.error?.details], [409, { effective: "keep" }], `${why}, ${expected}`);
    }
    assert.ok(!requests(mark).some((r) => r.startsWith("PATCH")), why);

    // set to end: it is kept in the portal first, and the change still waits after that
    const state = () => polar.subscriptions.get(id);
    const setToEnd = async (cancel_at_period_end) => {
      polar.subscriptions.set(id, { ...state(), cancel_at_period_end, modified_at: iso(Date.now()) });
      await webhook("subscription.updated", state());
    };
    await setToEnd(true);
    const ending = await send({ expected: "keep" });
    assert.equal(ending.status, 409, why);
    assert.match(ending.body.error.message, /^The subscription ends at the end of this period\./, why);
    await setToEnd(false);
    assert.deepEqual(await goesOn(), [plan, interval, ...to.split(" "), 2, 40], why);

    mark = polar.requests.length;
    const { modified_at } = state();
    assert.deepEqual((await send({ expected: "keep" })).body, { changed: true, effective: "keep" }, why);
    assert.deepEqual(requests(mark), [`GET /v1/subscriptions/${id}`, `PATCH /v1/subscriptions/${id}`], why);
    assert.deepEqual(polar.since(mark).at(-1).body, { pending_update: null }, why);
    assert.equal(state().modified_at, modified_at, "Polar's own time of the last change says nothing of it");
    assert.deepEqual(await goesOn(), kept, why);
    await webhook("subscription.updated", state());
    assert.deepEqual(await goesOn(), kept, `${why}, after the webhook`);

    // once is enough
    mark = polar.requests.length;
    const again = await send({ expected: "keep" });
    assert.equal(again.status, 409, why);
    assert.equal(again.body.error.message, `This account is already on ${plan === "plus" ? "Plus" : "Pro"}, paid by the ${interval}.`);
    assert.deepEqual(requests(mark), [], why);

    // the renewal comes, and the plan goes on
    await webhook("subscription.cycled", renewed(state()));
    assert.deepEqual((await goesOn()).slice(0, 5), kept.slice(0, 5), `${why}, after the renewal`);
  }
});

test("a change called off on a page older than the renewal that made it is not bought back", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("keep-late");
  const id = `sub_${u.id}`;
  await webhook("subscription.active", subscription(u, { product_id: "prod_pro" }));
  assert.equal((await choose(u, "plus", "month")).body.effective, "next_period");
  // Polar renewed it on Plus, and the webhook is not here yet
  polar.subscriptions.set(id, renewed(polar.subscriptions.get(id)));
  const mark = polar.requests.length;
  const res = await post("/v1/billing/checkout", { product: "pro", interval: "month", expected: "keep" }, { token: u.token });
  assert.deepEqual([res.status, res.body.error?.details], [409, { effective: "now" }]);
  assert.deepEqual(requests(mark), [`GET /v1/subscriptions/${id}`], "no card is charged");
});

test("a change called off without Polar's answer shows once the subscription is read again", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("keep-lost");
  const keep = () => post("/v1/billing/checkout", { product: "pro", interval: "month", expected: "keep" }, { token: u.token });
  await webhook("subscription.active", subscription(u, { product_id: "prod_pro" }));
  assert.equal((await choose(u, "plus", "month")).body.effective, "next_period");
  polar.lostAnswers = 1;
  const lost = await keep();
  // no card is involved, so nothing says that one may have been charged
  assert.deepEqual([lost.status, lost.body.error?.code, lost.body.error?.details], [502, "billing_unavailable", undefined]);
  assert.equal((await billing(u)).subscription.plan, "plus");
  assert.equal((await keep()).body.error?.message, "This account is already on Pro, paid by the month.");
  assert.equal((await billing(u)).subscription.plan, "pro");
});

test("a plan confirmed for one outcome is refused when it would now have another, with nothing changed, charged or opened", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("confirmed");
  const id = `sub_${u.id}`;
  const send = (body) => post("/v1/billing/checkout", body, { token: u.token });
  const bad = async (body, field) => {
    const res = await send(body);
    assert.deepEqual([res.status, res.body.error?.code, res.body.error?.details?.field], [400, "validation", field], JSON.stringify(res.body));
  };
  let mark = polar.requests.length;
  for (const expected of ["", "later", "year", 1, null, true]) await bad({ product: "plus", expected }, "expected");
  await bad({ product: "prod_pack_5k", expected: "checkout" }, "expected");
  assert.deepEqual(requests(mark), [], "Polar is not asked");

  // `stored` is the subscription the account shows and `live` the one Polar has, null for none; the
  // page behind the press was older than both
  const read = `GET /v1/subscriptions/${id}`;
  const on = (product_id, period = PERIOD) => subscription(u, { product_id, ...period, modified_at: iso(Date.now()) });
  for (const [why, { stored, live = stored, product, interval, expected, now }] of Object.entries({
    // paid by the month, on a page that still shows Free and its payment page: the card would pay a year
    "just paid": { stored: on("prod_plus"), product: "plus", interval: "year", expected: "checkout", now: "now" },
    // the page showed Pro, so that Plus was to wait for the renewal
    "moved to Plus": { stored: on("prod_plus"), product: "plus", interval: "year", expected: "next_period", now: "now" },
    // the page showed the month
    "moved to the year": { stored: on("prod_plus_yearly", YEAR), product: "pro", interval: "month", expected: "now", now: "next_period" },
    "moved to the year in Polar": { stored: on("prod_plus"), live: on("prod_plus_yearly", YEAR), product: "pro", interval: "month", expected: "now", now: "next_period" },
  })) {
    await webhook("subscription.updated", stored);
    polar.subscriptions.set(id, live);
    mark = polar.requests.length;
    const res = await send({ product, interval, expected });
    assert.equal(res.status, 409, `${why}: ${JSON.stringify(res.body)}`);
    assert.deepEqual([res.body.error.code, res.body.error.details], ["conflict", { effective: now }], why);
    assert.equal(res.body.error.message, "The plan has changed since this was confirmed, so nothing was charged. Check it and confirm again.");
    assert.deepEqual(requests(mark), [read], why);
    // confirmed for what it does, it goes through
    const again = await send({ product, interval, expected: now });
    assert.deepEqual([again.status, again.body], [200, { changed: true, effective: now }], why);
  }

  // the subscription has ended since: no payment page opens for what was to be a switch
  const ended = { ...on("prod_plus"), status: "canceled", ended_at: iso(Date.now()) };
  await webhook("subscription.revoked", ended);
  mark = polar.requests.length;
  const res = await send({ product: "pro", interval: "month", expected: "now" });
  assert.deepEqual([res.status, res.body.error?.details], [409, { effective: "checkout" }], JSON.stringify(res.body));
  assert.deepEqual(requests(mark), []);
  assert.match((await send({ product: "pro", interval: "month", expected: "checkout" })).body.url, /^https?:/);
});

test("a switch billed now is refused when the subscription has other seats than its price was confirmed for", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("priced-seats");
  const id = `sub_${u.id}`;
  const send = (body) => post("/v1/billing/checkout", body, { token: u.token });
  let mark = polar.requests.length;
  for (const body of [...["", "2", -1, 1.5, null].map((seats) => ({ product: "plus", seats })), { product: "prod_pack_5k", seats: 0 }]) {
    const res = await send(body);
    assert.deepEqual([res.status, res.body.error?.code, res.body.error?.details?.field], [400, "validation", "seats"], JSON.stringify([body, res.body]));
  }
  assert.deepEqual(requests(mark), [], "Polar is not asked");

  // the page shows two member seats; five more were bought since, and Polar has not reported them
  await webhook("subscription.active", subscription(u, { seats: 3 }));
  polar.subscriptions.set(id, subscription(u, { seats: 8, modified_at: iso(Date.now()) }));
  const year = { product: "plus", interval: "year", expected: "now" };
  mark = polar.requests.length;
  let res = await send({ ...year, seats: 2 });
  assert.deepEqual([res.status, res.body.error?.code, res.body.error?.details], [409, "conflict", { purchased: 7 }], JSON.stringify(res.body));
  assert.equal(res.body.error.message, "The subscription has 7 seats in Polar for the people you invite, not the count this change was confirmed from. Check the count and confirm again.");
  assert.deepEqual(requests(mark), [`GET /v1/subscriptions/${id}`], "nothing is sent to Polar");
  assert.equal((await billing(u)).seats.purchased, 7, "the account shows the count to confirm from");
  res = await send({ ...year, seats: 7 });
  assert.deepEqual([res.status, res.body], [200, { changed: true, effective: "now" }]);
  await webhook("subscription.updated", polar.subscriptions.get(id));

  // what waits for the renewal bills nothing now, whatever the count
  assert.deepEqual((await send({ product: "plus", interval: "month", expected: "next_period", seats: 2 })).body, { changed: true, effective: "next_period" });
});

test("a plan chosen without an interval is paid the way the account pays now, as Polar has it", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("keeps");
  const id = `sub_${u.id}`;
  const sent = async (body) => {
    const mark = polar.requests.length;
    const res = await post("/v1/billing/checkout", body, { token: u.token });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return [res.body.effective, polar.since(mark).at(-1).body.product_id];
  };
  const yearly = (product_id) => subscription(u, { product_id, ...YEAR });
  await webhook("subscription.active", yearly("prod_plus_yearly"));
  assert.equal((await checkout(u, "plus")).status, 409);
  assert.deepEqual(await sent({ product: "pro" }), ["now", "prod_pro_yearly"]);
  await webhook("subscription.updated", yearly("prod_pro_yearly"));
  assert.deepEqual(await sent({ product: "plus" }), ["next_period", "prod_plus_yearly"]);

  // the account shows Plus by the month, but Polar has it by the year since: what applies now goes by
  // Polar, so without an interval the year stays, and the month waits for the year's end
  for (const [body, change] of [
    [{ product: "pro" }, ["now", "prod_pro_yearly"]],
    [{ product: "pro", interval: "month" }, ["next_period", "prod_pro"]],
  ]) {
    await webhook("subscription.updated", subscription(u));
    assert.equal((await billing(u)).plan.interval, "month");
    polar.subscriptions.set(id, yearly("prod_plus_yearly"));
    assert.deepEqual(await sent(body), change);
  }
});

test("a live subscription Polar has not reported since the paid period is stored reads as paid by the month", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("before-years");
  await webhook("subscription.active", subscription(u));
  const shown = await billing(u);
  setAccount(u, { billing_start: null, billing_end: null, billing_interval: null, subscription_interval: null });
  assert.deepEqual(await billing(u), shown);
  assert.deepEqual([shown.plan.interval, shown.subscription.interval, shown.subscription.current_period_end], ["month", "month", PERIOD.current_period_end]);
  // and switches as one
  assert.equal((await choose(u, "plus", "month")).status, 409);
  const mark = polar.requests.length;
  assert.deepEqual((await choose(u, "plus", "year")).body, { changed: true, effective: "now" });
  assert.deepEqual(polar.since(mark).at(-1).body, { product_id: "prod_plus_yearly", proration_behavior: "invoice" });
});

test("a switch whose card cannot be charged changes nothing and says so; with another card it goes through", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("declined");
  const id = `sub_${u.id}`;
  await webhook("subscription.active", subscription(u, { seats: 3 }));
  const before = [await billing(u), polar.subscriptions.get(id)];
  for (const [error, product, interval, productId] of [
    ["PaymentFailed", "plus", "year", "prod_plus_yearly"],
    ["PaymentActionRequired", "pro", "month", "prod_pro"],
  ]) {
    polar.declines = [error];
    const refused = await choose(u, product, interval);
    assert.equal(refused.status, 409, `${error}: ${JSON.stringify(refused.body)}`);
    assert.deepEqual(refused.body.error, { code: "conflict", message: "The card could not be charged, so nothing changed. Choose another card, then try again." });
    assert.deepEqual(polar.declines, []);
    assert.deepEqual([await billing(u), polar.subscriptions.get(id)], before, error);

    assert.deepEqual((await choose(u, product, interval)).body, { changed: true, effective: "now" }, error);
    assert.equal(polar.subscriptions.get(id).product_id, productId);
    polar.subscriptions.set(id, before[1]);
  }
});

test("a switch billed at once whose answer is lost says the card may have been charged, and trying again charges nothing more", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("unanswered");
  const id = `sub_${u.id}`;
  await webhook("subscription.active", subscription(u));
  // Polar makes the change, and its answer never comes
  const lost = async (product, interval) => {
    polar.lostAnswers = 1;
    const res = await choose(u, product, interval);
    assert.deepEqual([res.status, res.body.error?.code], [502, "billing_unavailable"], JSON.stringify(res.body));
    return res.body.error;
  };
  const again = async (product, interval, message) => {
    const mark = polar.requests.length;
    const res = await choose(u, product, interval);
    assert.deepEqual([res.status, res.body.error?.message], [409, message]);
    assert.deepEqual(requests(mark), [`GET /v1/subscriptions/${id}`]);
  };
  const { message, details } = await lost("plus", "year");
  assert.equal(
    message,
    "Polar, the payment provider, did not say whether the change went through, so the card may have been charged. Look at the plan again before you repeat it.",
  );
  assert.deepEqual(details, { unconfirmed: true });
  assert.equal((await billing(u)).plan.interval, "month", "nobody has told the account yet");
  await again("plus", "year", "This account is already on Plus, paid by the year.");
  assert.equal((await billing(u)).plan.interval, "year", "it has what Polar has now");

  // one that waits for the renewal charges nothing now, so nothing is said of a charge
  assert.equal((await lost("plus", "month")).details, undefined);
  await again("plus", "month", "The subscription already changes to Plus, paid by the month, at the end of this period.");
  assert.equal((await billing(u)).subscription.interval, "month");
});

test("a smaller plan is decided from the subscription as Polar has it now too", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("down-live");
  const id = `sub_${u.id}`;
  await webhook("subscription.active", subscription(u, { product_id: "prod_pro" }));
  // a change made in Polar's portal, whose webhook has not come yet
  const inPortal = (fields) => polar.subscriptions.set(id, { ...polar.subscriptions.get(id), modified_at: iso(Date.now()), ...fields });
  inPortal({ cancel_at_period_end: true });
  const mark = polar.requests.length;
  const kept = await checkout(u, "plus");
  assert.deepEqual(
    [kept.status, kept.body.error?.message],
    [409, "The subscription ends at the end of this period. Keep it on the Plan page first, then change the plan."],
  );
  assert.deepEqual(requests(mark), [`GET /v1/subscriptions/${id}`]);
  assert.equal((await billing(u)).subscription.cancel_at_period_end, true);
  // one that ended there has nothing left to switch: the plan is bought anew
  inPortal({ status: "canceled", cancel_at_period_end: false, ended_at: iso(Date.now()) });
  setAccount(u, { cancel_at_period_end: 0 });
  const bought = await checkout(u, "plus");
  assert.match(bought.body.url ?? JSON.stringify(bought.body), /^https:\/\/polar\.test\/checkout\//);
  assert.equal((await billing(u)).plan.id, "free");
});

test("Polar gets 30 seconds to answer a change billed at once, and 10 for any other", async (t) => {
  const waits = [];
  t.mock.method(AbortSignal, "timeout", (ms) => {
    waits.push(ms);
    return new AbortController().signal;
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ id: "sub_1" }));
  const env = { POLAR_ACCESS_TOKEN: "test-token", POLAR_API_URL: "http://polar.test" };
  await switchSubscription(env, "sub_1", "prod_pro", "invoice");
  await setSubscriptionSeats(env, "sub_1", 3, "invoice");
  await switchSubscription(env, "sub_1", "prod_plus", "next_period");
  await setSubscriptionSeats(env, "sub_1", 2, "prorate");
  assert.deepEqual(waits, [30_000, 30_000, 10_000, 10_000]);
});

test("a change billed at once is unconfirmed only when Polar's answer leaves open whether it was made", async (t) => {
  let reply;
  t.mock.method(globalThis, "fetch", async () => reply());
  t.mock.method(console, "error", () => {});
  const env = { POLAR_ACCESS_TOKEN: "test-token", POLAR_API_URL: "http://polar.test" };
  const refusal = (status, error) => () => Response.json({ error, detail: "" }, { status });
  const open = {
    "an error of Polar's": refusal(500, "InternalServerError"),
    "an answer that cannot be read": () => new Response("<p>odd</p>"),
    "no answer": () => Promise.reject(new TypeError("fetch failed")),
  };
  const clear = { "a card refused": refusal(402, "PaymentFailed"), "one set to end": refusal(403, "AlreadyCanceledSubscription"), "a wrong field": refusal(422, "PolarRequestValidationError") };
  const told = async (proration) => {
    const failure = await setSubscriptionSeats(env, "sub_1", 3, proration).then(() => null, (e) => e);
    return failure?.details?.unconfirmed ?? false;
  };
  for (const [why, answer] of Object.entries({ ...open, ...clear })) {
    reply = answer;
    assert.equal(await told("invoice"), why in open, why);
    assert.equal(await told("prorate"), false, `${why}, with nothing billed now`);
  }
});

test("the customer portal opens for an account Polar knows, and GET /v1/billing says which accounts those are", { skip: SKIP }, async () => {
  await startPolar();
  // the credits every account starts with are no purchase
  const stranger = await newUser("portal-none");
  assert.equal((await billing(stranger)).portal, false);
  const none = await post("/v1/billing/portal", undefined, { token: stranger.token });
  assert.equal(none.status, 409, JSON.stringify(none.body));

  const u = await newUser("portal");
  await webhook("subscription.active", subscription(u));
  assert.equal((await billing(u)).portal, true);
  const mark = polar.requests.length;
  const res = await post("/v1/billing/portal", undefined, { token: u.token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.url, `https://polar.test/portal?customer=${u.id}`);
  const [sent] = polar.since(mark);
  assert.equal(`${sent.method} ${sent.path}`, "POST /v1/customer-sessions/");
  assert.deepEqual(sent.body, { external_customer_id: u.id, return_url: `${ORIGIN}/#/billing` });

  // a buyer of credits only has a portal too
  const buyer = await newUser("portal-pack");
  await webhook("order.paid", order(buyer));
  const bought = await billing(buyer);
  assert.deepEqual([bought.subscription, bought.portal], [null, true]);
  assert.equal((await post("/v1/billing/portal", undefined, { token: buyer.token })).status, 200);

  // credits written into the database, as an admin's grants once were, are no purchase Polar knows of
  const granted = await newUser("portal-granted");
  setAccount(granted, { purchased_credits: 500 });
  const view = await billing(granted);
  assert.deepEqual([view.credits.purchased, view.portal], [500, false]);
  assert.equal((await post("/v1/billing/portal", undefined, { token: granted.token })).status, 409);
});

// ---------- webhook signatures ----------

test("webhooks with a bad signature or an old timestamp are refused; both key forms are accepted", { skip: SKIP }, async () => {
  const u = await newUser("signature");
  const data = subscription(u);
  const refused = async (options, why) => {
    const res = await deliver({ type: "subscription.active", data, ...options });
    assert.equal(res.status, 401, `${why}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error.code, "unauthorized");
  };
  const wrongSecret = `whsec_${Buffer.from("some-other-key-of-thirty-two-byt").toString("base64")}`;
  await refused({ sign: (id, ts, body) => signature(id, ts, body, "standard", wrongSecret) }, "another secret");
  await refused({ sign: (id, ts, body) => signature(id, ts, `${body} `, "standard") }, "another body");
  await refused({ sign: (id, ts, body) => signature(`${id}x`, ts, body, "standard") }, "another webhook-id");
  await refused({ sign: (id, ts, body) => signature(id, ts, body, "standard").replace("v1,", "v2,") }, "another version");
  await refused({ sign: () => "" }, "no signature");
  const now = Math.floor(Date.now() / 1000);
  await refused({ timestamp: now - 600 }, "ten minutes old");
  await refused({ timestamp: now + 600 }, "ten minutes ahead");
  assert.equal((await billing(u)).plan.id, "free", "nothing applied");

  // either key form, and any of several signatures
  await webhook("subscription.active", data, { form: "standard" });
  assert.equal((await billing(u)).plan.id, "plus");
  await webhook("subscription.updated", { ...data, product_id: "prod_pro" }, { form: "polar" });
  assert.equal((await billing(u)).plan.id, "pro");
  await webhook("subscription.updated", data, {
    sign: (id, ts, body) => `v1,${Buffer.alloc(32).toString("base64")} ${signature(id, ts, body, "polar")}`,
  });
  assert.equal((await billing(u)).plan.id, "plus");

  // a signed body that is not an event
  const unreadable = await deliver({ raw: "not json" });
  assert.equal(unreadable.status, 400, JSON.stringify(unreadable.body));
  const shapeless = await deliver({ raw: JSON.stringify({ data: {} }) });
  assert.equal(shapeless.status, 400, JSON.stringify(shapeless.body));
});

test("signed deliveries are not rate limited per client address; ones that fail the signature are", { skip: SKIP }, async () => {
  // A client address gets 100 units per 10 seconds and a POST costs 2: 60 requests from one
  // address are more than it allows.
  const event = { type: "checkout.updated", data: { id: "chk_rate", status: "open" } };
  const signed = await Promise.all(
    Array.from({ length: 60 }, () => deliver({ ...event, headers: { "cf-connecting-ip": "198.51.100.23" } })),
  );
  assert.deepEqual([...new Set(signed.map((r) => r.status))], [200]);
  const unsigned = await Promise.all(
    Array.from({ length: 60 }, () => deliver({ ...event, sign: () => "v1,AAAA", headers: { "cf-connecting-ip": "198.51.100.24" } })),
  );
  const statuses = new Set(unsigned.map((r) => r.status));
  assert.ok(statuses.has(401) && statuses.has(429), [...statuses].join(", "));
});

// Locally a limit window starts at a multiple of its period on the wall clock. A burst that has to
// fit in one window starts in a fresh one when too little of the current one is left.
async function freshWindow(periodSeconds, neededSeconds) {
  const period = periodSeconds * 1000;
  const left = period - (Date.now() % period);
  if (left < neededSeconds * 1000) await delay(left + 50);
}

test("a webhook body too large is refused and charged against its client address", { skip: SKIP }, async () => {
  const address = "198.51.100.26";
  const oversized = async () => {
    const res = await fetch(`${BASE}/v1/billing/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": address },
      body: "x".repeat(1024 * 1024 + 1),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  await freshWindow(10, 6);
  // 96 of the address's 100 units: refusals of bad signatures, which alone never reach the limit
  const event = { type: "checkout.updated", data: { id: "chk_large", status: "open" } };
  const unsigned = await Promise.all(
    Array.from({ length: 48 }, () => deliver({ ...event, sign: () => "v1,AAAA", headers: { "cf-connecting-ip": address } })),
  );
  assert.deepEqual([...new Set(unsigned.map((r) => r.status))], [401]);
  // so a 429 for a body too large means it was charged: 98, 100, then 102 units
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await oversized()).status);
  assert.equal(statuses[0], 400, statuses.join(", "));
  assert.equal(statuses[2], 429, statuses.join(", "));
});

// ---------- subscription events ----------

test("subscription.active sets Plus with its period and credits", { skip: SKIP }, async () => {
  const u = await newUser("active");
  // not paid yet: nothing changes
  await webhook("subscription.created", subscription(u, { status: "incomplete" }));
  assert.equal((await billing(u)).subscription, null);

  await webhook("subscription.active", subscription(u));
  const view = await billing(u);
  assert.deepEqual(
    { plan: view.plan, limits: view.limits, credits: view.credits, subscription: view.subscription },
    {
      plan: { id: "plus", name: "Plus", interval: "month" },
      limits: { words: 100000, monthly_credits: 1000, api_keys_per_project: 5 },
      credits: { plan_left: 1000, plan_allowance: 1000, purchased: WELCOME, period_start: PERIOD.current_period_start, period_end: PERIOD.current_period_end },
      subscription: { status: "active", plan: "plus", interval: "month", cancel_at_period_end: false, current_period_end: PERIOD.current_period_end },
    },
  );
  // a webhook-id already processed changes nothing
  const delivery = await webhook("subscription.updated", subscription(u, { product_id: "prod_pro" }));
  setAccount(u, { plan: "plus", plan_credits: 7 });
  await webhook("subscription.updated", subscription(u, { product_id: "prod_pro" }), { id: delivery.id });
  assert.deepEqual([(await billing(u)).plan.id, (await billing(u)).credits.plan_left], ["plus", 7]);
});

test("a plan paid by the year gets its credits month by month, the first request of a month renewing them once", { skip: SKIP }, async () => {
  const u = await newUser("yearly");
  const credits = async () => {
    const { plan_left, period_start, period_end } = (await billing(u)).credits;
    return [plan_left, period_start, period_end];
  };
  // a year paid for 40 days ago is in its second month. It starts on the 28th at the latest, a day
  // every month has
  const started = new Date(Date.now() - 40 * 86_400_000);
  started.setUTCDate(Math.min(started.getUTCDate(), 28));
  const paid = periodFrom(started.toISOString(), "year");
  const first = periodFrom(paid.current_period_start, "month");
  const second = periodFrom(first.current_period_end, "month");
  const month = [second.current_period_start, second.current_period_end];
  // the account is as old as its plan: early in a month, one made today has a month that began after the plan's
  setAccount(u, { period_start: paid.current_period_start });
  const sub = subscription(u, { product_id: "prod_plus_yearly", ...paid });
  await webhook("subscription.active", sub);
  let view = await billing(u);
  assert.deepEqual(
    { plan: view.plan, credits: view.credits, subscription: view.subscription },
    {
      plan: { id: "plus", name: "Plus", interval: "year" },
      credits: { plan_left: 1000, plan_allowance: 1000, purchased: WELCOME, period_start: month[0], period_end: month[1] },
      subscription: { status: "active", plan: "plus", interval: "year", cancel_at_period_end: false, current_period_end: paid.current_period_end },
    },
  );
  // later states of the year give nothing
  setAccount(u, { plan_credits: 40 });
  await webhook("subscription.updated", { ...sub, seats: 2, modified_at: iso(Date.now()) });
  assert.deepEqual(await credits(), [40, ...month]);

  // the account as its first month left it: requests at the same time, and Polar's word with them
  const firstMonth = { period_start: first.current_period_start, period_end: first.current_period_end, plan_credits: 3 };
  setAccount(u, firstMonth);
  const reported = () => webhook("subscription.updated", polar.subscriptions.get(sub.id));
  await Promise.all([credits(), reported(), credits(), credits()]);
  assert.deepEqual(await credits(), [1000, ...month]);
  setAccount(u, { plan_credits: 7 });
  await Promise.all([credits(), credits(), reported()]);
  assert.deepEqual(await credits(), [7, ...month]);

  // a year that is over gives nothing more until Polar renews it
  const past = { billing_start: iso(Date.now() - 366 * 86_400_000), billing_end: iso(Date.now() - 3_600_000) };
  setAccount(u, { ...firstMonth, ...past });
  assert.deepEqual(await credits(), [3, firstMonth.period_start, firstMonth.period_end]);
  const next = periodFrom(past.billing_end, "year");
  await webhook("subscription.cycled", { ...polar.subscriptions.get(sub.id), ...next, modified_at: iso(Date.now()) });
  view = await billing(u);
  assert.deepEqual([view.credits.plan_left, view.credits.period_start, view.subscription.current_period_end], [1000, next.current_period_start, next.current_period_end]);

  // the end leaves nothing paid for
  await webhook("subscription.revoked", { ...polar.subscriptions.get(sub.id), status: "canceled", ended_at: iso(Date.now()), modified_at: iso(Date.now()) });
  view = await billing(u);
  assert.deepEqual([view.plan, view.subscription], [
    { id: "free", name: "Free", interval: null },
    { status: "canceled", plan: "plus", interval: null, cancel_at_period_end: false, current_period_end: null },
  ]);
  assert.deepEqual(d1(`SELECT billing_start, billing_end, billing_interval, subscription_interval FROM account_plans WHERE user_id = ${literal(u.id)}`), [
    { billing_start: null, billing_end: null, billing_interval: null, subscription_interval: null },
  ]);
});

test("how a subscription is paid is Polar's interval, or its product's when Polar names no month or year", { skip: SKIP }, async () => {
  const u = await newUser("recurring");
  const shown = async (fields) => {
    await webhook("subscription.updated", subscription(u, fields));
    return (await billing(u)).plan.interval;
  };
  assert.equal(await shown({ recurring_interval: "year" }), "year");
  assert.equal(await shown({ product_id: "prod_plus_yearly", recurring_interval: undefined }), "year");
  assert.equal(await shown({ product_id: "prod_plus_yearly", recurring_interval: "week" }), "year");
  assert.equal(await shown({ recurring_interval: null }), "month");
});

test("subscription.updated with a new period resets plan credits; an upgrade gives Pro's credits", { skip: SKIP }, async () => {
  const u = await newUser("renew");
  await webhook("subscription.active", subscription(u));
  setAccount(u, { plan_credits: 3 });
  // the same period changes nothing
  await webhook("subscription.updated", subscription(u));
  assert.equal((await billing(u)).credits.plan_left, 3);
  await webhook("subscription.updated", subscription(u, NEXT_PERIOD));
  let view = await billing(u);
  assert.deepEqual([view.credits.plan_left, view.credits.period_start, view.credits.period_end], [1000, NEXT_PERIOD.current_period_start, NEXT_PERIOD.current_period_end]);

  setAccount(u, { plan_credits: 12 });
  await webhook("subscription.updated", subscription(u, { product_id: "prod_pro", ...NEXT_PERIOD }));
  view = await billing(u);
  assert.deepEqual([view.plan.id, view.credits.plan_left, view.limits.words], ["pro", 10000, null]);
});

test("a subscription canceled at the period's end keeps its plan until then and says so", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("cancel");
  await webhook("subscription.active", subscription(u));
  await webhook("subscription.canceled", subscription(u, { cancel_at_period_end: true }));
  let view = await billing(u);
  assert.deepEqual([view.plan.id, view.credits.plan_left, view.subscription.cancel_at_period_end, view.subscription.status], ["plus", 1000, true, "active"]);
  // a subscription set to end is not switched
  const switched = await checkout(u, "pro");
  assert.equal(switched.status, 409, JSON.stringify(switched.body));
  await webhook("subscription.uncanceled", subscription(u));
  view = await billing(u);
  assert.equal(view.subscription.cancel_at_period_end, false);
});

test("a revoked subscription returns the account to Free", { skip: SKIP }, async () => {
  const u = await newUser("revoked");
  await webhook("subscription.active", subscription(u, { product_id: "prod_pro" }));
  // an event about a product the instance does not sell is ignored
  await webhook("subscription.updated", subscription(u, { product_id: "prod_other" }));
  assert.equal((await billing(u)).plan.id, "pro");
  await webhook("subscription.revoked", subscription(u, { product_id: "prod_pro", status: "canceled", ended_at: iso(Date.now()) }));
  const view = await billing(u);
  assert.deepEqual(
    [view.plan.id, view.limits.words, view.credits.plan_left, view.credits.period_start, view.subscription.status, view.subscription.current_period_end],
    ["free", 20000, 100, monthStart(), "canceled", null],
  );
});

test("events about an unknown user, or no user, change nothing and still answer 200", { skip: SKIP }, async () => {
  const ghost = { id: randomUUID() };
  await webhook("subscription.active", subscription(ghost));
  await webhook("order.paid", order(ghost));
  await webhook("subscription.active", { ...subscription(ghost), customer: {}, metadata: {} });
  await webhook("checkout.updated", { id: "chk_1", status: "succeeded" });
  assert.equal(d1(`SELECT COUNT(*) AS n FROM account_plans WHERE user_id = ${literal(ghost.id)}`)[0].n, 0);

  // the metadata names the user when the customer has no external ID
  const u = await newUser("metadata");
  await webhook("subscription.active", { ...subscription(u), customer: { id: "cus_x", external_id: null } });
  assert.equal((await billing(u)).plan.id, "plus");
});

test("a subscription event applies Polar's current state, so a late event after a revocation leaves Free", { skip: SKIP }, async () => {
  const u = await newUser("late");
  const active = subscription(u);
  await webhook("subscription.active", active);
  assert.equal((await billing(u)).plan.id, "plus");
  await webhook("subscription.revoked", subscription(u, { status: "canceled", ended_at: iso(Date.now()) }));
  let view = await billing(u);
  assert.deepEqual([view.plan.id, view.credits.plan_left, view.subscription.status], ["free", 100, "canceled"]);

  // Polar retries earlier deliveries late; their payloads still say the subscription is active
  const mark = polar.requests.length;
  await webhook("subscription.active", active, { late: true });
  await webhook("subscription.canceled", subscription(u, { cancel_at_period_end: true }), { late: true });
  view = await billing(u);
  assert.deepEqual([view.plan.id, view.credits.plan_left, view.subscription.status], ["free", 100, "canceled"]);
  const asked = polar.since(mark);
  assert.deepEqual(
    asked.map((r) => `${r.method} ${r.path}`),
    [`GET /v1/subscriptions/${active.id}`, `GET /v1/subscriptions/${active.id}`],
  );
  for (const r of asked) {
    assert.equal(r.headers.authorization, "Bearer test-token");
    assert.equal(r.headers["polar-version"], "2026-10");
  }
});

test("a late event of an ended subscription changes nothing once the account has a newer one", { skip: SKIP }, async () => {
  const u = await newUser("newer");
  const old = subscription(u, { id: `sub_old_${u.id}` });
  await webhook("subscription.active", old);
  await webhook("subscription.revoked", { ...old, status: "canceled", ended_at: iso(Date.now()) });
  const pro = subscription(u, { id: `sub_new_${u.id}`, product_id: "prod_pro" });
  await webhook("subscription.active", pro);
  const before = await billing(u);
  assert.deepEqual([before.plan.id, before.credits.plan_left], ["pro", 10000]);

  // the old subscription's active event, delivered late, and its end reported again
  await webhook("subscription.active", old, { late: true });
  await webhook("subscription.revoked", { ...old, status: "canceled", ended_at: iso(Date.now()) });
  assert.deepEqual(await billing(u), before);
  assert.deepEqual(d1(`SELECT subscription_id FROM account_plans WHERE user_id = ${literal(u.id)}`), [{ subscription_id: pro.id }]);
});

test("a state Polar modified before the one the account holds, applied after it, changes nothing", { skip: SKIP }, async () => {
  const u = await newUser("stale");
  const at = Date.now() - 600_000;
  const modifiedAt = (seconds) => ({ modified_at: iso(at + seconds * 1000) });
  await webhook("subscription.active", subscription(u, modifiedAt(0)));
  // an upgrade to Pro, applied
  await webhook("subscription.updated", subscription(u, { product_id: "prod_pro", ...modifiedAt(120) }));
  assert.deepEqual([(await billing(u)).plan.id, (await billing(u)).credits.plan_left], ["pro", 10000]);
  setAccount(u, { plan_credits: 42 });

  // a delivery that read the subscription before the upgrade applies its state after it
  await webhook("subscription.updated", subscription(u, modifiedAt(60)));
  let view = await billing(u);
  assert.deepEqual([view.plan.id, view.credits.plan_left], ["pro", 42]);

  // a later change applies: a downgrade that keeps what is left of the credits
  await webhook("subscription.updated", subscription(u, modifiedAt(180)));
  view = await billing(u);
  assert.deepEqual([view.plan.id, view.credits.plan_left], ["plus", 42]);
  assert.deepEqual(d1(`SELECT subscription_modified_at FROM account_plans WHERE user_id = ${literal(u.id)}`), [
    { subscription_modified_at: iso(at + 180_000) },
  ]);
});

test("a state read from Polar before the one the account holds changes nothing, however late it is applied", { skip: SKIP }, async () => {
  await startPolar();
  const u = await newUser("read-order");
  const id = `sub_${u.id}`;
  const reported = () => webhook("subscription.updated", polar.subscriptions.get(id));
  // A delivery that reads the subscription as it is now, and gets Polar's answer only after `meanwhile`.
  async function overtakenBy(meanwhile) {
    const then = polar.subscriptions.get(id);
    const held = polar.hold("GET");
    const slow = reported();
    await held.arrived;
    await meanwhile();
    const now = polar.subscriptions.get(id);
    polar.subscriptions.set(id, then);
    held.release();
    await slow;
    polar.subscriptions.set(id, now);
  }
  const shown = async () => {
    const { plan, subscription: sub } = await billing(u);
    return [plan.id, plan.interval, sub.plan, sub.interval, sub.current_period_end];
  };

  // read by the month, before the switch to the year: a subscription that never changed until then
  await webhook("subscription.active", subscription(u));
  await overtakenBy(async () => {
    assert.deepEqual((await choose(u, "plus", "year")).body, { changed: true, effective: "now" });
    await reported();
  });
  const end = polar.subscriptions.get(id).current_period_end;
  assert.deepEqual(await shown(), ["plus", "year", "plus", "year", end]);

  // of two changes scheduled one after the other, which leave modified_at as it was, the last one waits
  assert.deepEqual((await choose(u, "plus", "month")).body, { changed: true, effective: "next_period" });
  await overtakenBy(async () => {
    assert.deepEqual((await choose(u, "pro", "month")).body, { changed: true, effective: "next_period" });
    await reported();
  });
  assert.deepEqual(await shown(), ["plus", "year", "pro", "month", end]);
  // so the first one can be asked for again
  assert.deepEqual((await choose(u, "plus", "month")).body, { changed: true, effective: "next_period" });
  await reported();
  assert.deepEqual(await shown(), ["plus", "year", "plus", "month", end]);
});

test("an event about a change Polar's API does not show yet is refused, so that Polar sends it again", { skip: SKIP }, async () => {
  const u = await newUser("behind");
  const recorded = (id) => d1(`SELECT COUNT(*) AS n FROM billing_events WHERE id = ${literal(id)}`)[0].n;
  // the event as it comes, while the API still answers as before the change
  async function early(type, data) {
    const res = await deliver({ type, data, late: true });
    assert.deepEqual([res.status, res.body.error?.code], [502, "billing_unavailable"], JSON.stringify(res.body));
    assert.equal(recorded(res.id), 0, "Polar's next delivery of it is not a repeated one");
    return res.id;
  }
  // a subscription made a moment ago, which the API does not have yet
  const bought = subscription(u, { created_at: iso(Date.now()) });
  let id = await early("subscription.active", bought);
  assert.equal((await billing(u)).plan.id, "free");
  await webhook("subscription.active", bought, { id });
  assert.equal((await billing(u)).plan.id, "plus");

  // its first change, and one after that: the API still has it as it was before
  for (const [product_id, plan] of [["prod_pro", "pro"], ["prod_plus", "plus"]]) {
    const before = (await billing(u)).plan.id;
    const changed = { ...polar.subscriptions.get(bought.id), product_id, modified_at: iso(Date.now()) };
    id = await early("subscription.updated", changed);
    assert.equal((await billing(u)).plan.id, before);
    await webhook("subscription.updated", changed, { id });
    assert.equal((await billing(u)).plan.id, plan);
    assert.equal(recorded(id), 1);
  }
});

test("a revocation ends the plan even while Polar still reports the subscription active", { skip: SKIP }, async () => {
  const u = await newUser("revoked-live");
  const live = subscription(u);
  await webhook("subscription.active", live);
  assert.equal((await billing(u)).plan.id, "plus");
  // Polar's API still answers with the active state when the revocation arrives
  const now = iso(Date.now());
  await webhook("subscription.revoked", { ...live, status: "canceled", ended_at: now, modified_at: now }, { late: true });
  let view = await billing(u);
  assert.deepEqual([view.plan.id, view.credits.plan_left, view.subscription.status], ["free", 100, "canceled"]);
  // later deliveries that read the active state change nothing: a revocation is final
  await webhook("subscription.updated", live, { late: true });
  view = await billing(u);
  assert.deepEqual([view.plan.id, view.subscription.status], ["free", "canceled"]);

  // the revocation of a subscription the account does not hold, read active, changes nothing
  const other = await newUser("revoked-other");
  const theirs = subscription(other);
  polar.subscriptions.set(theirs.id, theirs);
  await webhook("subscription.revoked", theirs, { late: true });
  view = await billing(other);
  assert.deepEqual([view.plan.id, view.subscription], ["free", null]);
});

test("the end of the account's subscription ends its plan, whatever the product", { skip: SKIP }, async () => {
  const u = await newUser("retired");
  await webhook("subscription.active", subscription(u));
  assert.equal((await billing(u)).plan.id, "plus");
  // Polar now reports the subscription on a product this instance does not sell, as after the
  // operator points POLAR_PRODUCT_PLUS at a new product
  await webhook("subscription.revoked", subscription(u, { product_id: "prod_retired", status: "canceled", ended_at: iso(Date.now()) }));
  const view = await billing(u);
  assert.deepEqual(
    [view.plan.id, view.credits.plan_left, view.subscription.status, view.subscription.plan],
    ["free", 100, "canceled", null],
  );
});

test("the same subscription state applied again, in turn or at once, gives its credits once", { skip: SKIP }, async () => {
  const u = await newUser("again");
  await webhook("subscription.active", subscription(u));
  setAccount(u, { plan_credits: 5 });
  await webhook("subscription.updated", subscription(u));
  await Promise.all([webhook("subscription.active", subscription(u)), webhook("subscription.updated", subscription(u))]);
  assert.equal((await billing(u)).credits.plan_left, 5);

  // a new period gives the credits once, however many deliveries report it
  await Promise.all(Array.from({ length: 3 }, () => webhook("subscription.updated", subscription(u, NEXT_PERIOD))));
  let view = await billing(u);
  assert.deepEqual([view.credits.plan_left, view.credits.period_start], [1000, NEXT_PERIOD.current_period_start]);
  setAccount(u, { plan_credits: 6 });
  await webhook("subscription.cycled", subscription(u, NEXT_PERIOD));
  assert.equal((await billing(u)).credits.plan_left, 6);

  // so does an upgrade
  const pro = subscription(u, { product_id: "prod_pro", ...NEXT_PERIOD });
  await webhook("subscription.updated", pro);
  assert.equal((await billing(u)).credits.plan_left, 10000);
  setAccount(u, { plan_credits: 7 });
  await webhook("subscription.updated", pro);
  view = await billing(u);
  assert.deepEqual([view.plan.id, view.credits.plan_left], ["pro", 7]);
});

test("a delivery that fails is not recorded, and Polar's retry of it applies the event", { skip: SKIP }, async () => {
  const u = await newUser("retry");
  const recorded = (id) => d1(`SELECT COUNT(*) AS n FROM billing_events WHERE id = ${literal(id)}`)[0].n;
  // Polar's API fails while the event applies: the delivery fails, so Polar retries it
  polar.failures = 1;
  const failed = await deliver({ type: "subscription.active", data: subscription(u) });
  assert.equal(failed.status, 502, JSON.stringify(failed.body));
  assert.equal(failed.body.error.code, "billing_unavailable");
  assert.equal(polar.failures, 0);
  assert.equal(recorded(failed.id), 0);
  assert.equal((await billing(u)).plan.id, "free");

  await webhook("subscription.active", subscription(u), { id: failed.id });
  assert.equal((await billing(u)).plan.id, "plus");
  assert.equal(recorded(failed.id), 1);

  // a subscription Polar does not have changes nothing, and its delivery is done
  const gone = await webhook("subscription.updated", subscription(u, { id: `sub_gone_${u.id}`, product_id: "prod_pro" }), { late: true });
  assert.equal((await billing(u)).plan.id, "plus");
  assert.equal(recorded(gone.id), 1);
});

test("the hourly task asks Polar about a subscription whose paid period ended over an hour ago without a word, and about any other once a week", { skip: SKIP }, async (t) => {
  // it reads ten of either kind in a run, in no order, so none of an earlier test may wait for it too,
  // nor come back to its account from Polar
  d1("UPDATE account_plans SET subscription_status = NULL");
  polar.subscriptions.clear();
  // an account whose paid period ended so long ago, as its last event left it
  async function overdue(name, hours, fields = {}) {
    const u = await newUser(name);
    const sub = subscription(u, fields);
    await webhook("subscription.active", sub);
    setAccount(u, { billing_start: ago(9000), billing_end: ago(hours), period_start: ago(hours + 700), period_end: ago(hours), plan_credits: 4 });
    return { ...u, sub };
  }
  const yearly = { product_id: "prod_plus_yearly", ...YEAR };
  const [early, never, lately, unsold, renewedInPolar, ended, monthly, recent, unknown, failing, waiting] = [
    // in the middle of the paid year
    await overdue("missed-early-end", -4000, yearly),
    await overdue("never-asked", -4000, yearly),
    await overdue("asked-lately", -4000, yearly),
    await overdue("not-for-sale", 5, yearly),
    await overdue("missed-renewal", 2, yearly),
    await overdue("missed-end", 300, yearly),
    await overdue("missed-month", 30),
    await overdue("just-over", 0.5, yearly),
    await overdue("missed-gone", 5, yearly),
    await overdue("missed-failing", 5, yearly),
    await overdue("not-renewed", 5, yearly),
  ];
  // as before migration 0015, which stores the paid period
  setAccount(monthly, { billing_start: null, billing_end: null, billing_interval: null, subscription_interval: null });
  // last used some months before the end
  setAccount(waiting, { period_start: ago(2200), period_end: ago(1500) });
  setAccount(early, { subscription_asked_at: ago(7 * 24 + 1) });
  // as before migration 0015, which stores when Polar was asked
  setAccount(never, { subscription_asked_at: null });
  setAccount(lately, { subscription_asked_at: ago(7 * 24 - 1) });

  const has = (u, fields) => polar.subscriptions.set(u.sub.id, { ...u.sub, modified_at: iso(Date.now()), ...fields });
  const year = periodFrom(ago(2), "year");
  has(renewedInPolar, year);
  has(ended, { status: "canceled", ended_at: ago(300) });
  has(early, { status: "canceled", ended_at: ago(100) });
  has(never, { status: "canceled", ended_at: ago(100) });
  has(lately, { status: "canceled", ended_at: ago(100) });
  has(unsold, { ...year, product_id: "prod_no_longer_sold" });
  has(monthly, periodFrom(ago(30), "month"));
  has(recent, periodFrom(ago(0.5), "year"));
  polar.subscriptions.delete(unknown.sub.id);
  has(failing, year);
  has(waiting, { current_period_start: ago(9000), current_period_end: ago(5) });

  // which of these subscriptions a run of the task asked Polar about
  const names = new Map([early, never, lately, unsold, renewedInPolar, ended, monthly, recent, unknown, failing, waiting].map((u) => [`/v1/subscriptions/${u.sub.id}`, u.email.split("-").slice(1, -1).join("-")]));
  const asked = async () => (await hourly()).map((r) => names.get(r.path)).filter(Boolean).sort();
  polar.failing.add(failing.sub.id);
  t.after(() => polar.failing.clear());
  const mark = readFileSync(LOG, "utf8").length;
  assert.deepEqual(await asked(), ["missed-early-end", "missed-end", "missed-failing", "missed-gone", "missed-month", "missed-renewal", "never-asked", "not-for-sale", "not-renewed"]);

  const shown = async (u) => {
    const { plan, credits, subscription: sub } = await billing(u);
    return [plan.id, credits.plan_left, sub.status, sub.current_period_end];
  };
  assert.deepEqual(await shown(renewedInPolar), ["plus", 1000, "active", year.current_period_end]);
  for (const u of [ended, early, never]) assert.deepEqual(await shown(u), ["free", 100, "canceled", null]);
  assert.deepEqual((await shown(monthly)).slice(0, 3), ["plus", 1000, "active"]);
  // not asked about yet, unknown to Polar, one it could not answer for, one the instance no longer
  // sells, and one Polar has not renewed yet, whose last month starts no more once the year is over: as
  // they were
  for (const u of [recent, unknown, failing, unsold, waiting]) assert.deepEqual((await shown(u)).slice(0, 3), ["plus", 4, "active"]);

  // the log names the two only the operator can settle, each with what is wrong with it
  await logWith(unknown.sub.id, mark);
  const warnings = (await logWith(unsold.sub.id, mark)).split("\n").filter((line) => line.includes('"level":"warn"'));
  const about = (u) => warnings.filter((line) => line.includes(u.sub.id)).map((line) => (/not one this instance sells/.test(line) ? "not sold" : /Polar has no such subscription \(HTTP 404\)/.test(line) ? "not there" : line));
  assert.deepEqual([about(unsold), about(unknown)], [["not sold"], ["not there"]]);
  for (const u of [ended, renewedInPolar, waiting, early]) assert.deepEqual(about(u), []);

  // the next run asks only about those Polar had no answer or no renewal for
  polar.failing.clear();
  assert.deepEqual(await asked(), ["missed-failing", "missed-gone", "not-for-sale", "not-renewed"]);
  assert.deepEqual(await shown(failing), ["plus", 1000, "active", year.current_period_end]);
});

test("subscriptions due for their weekly read keep no missed renewal waiting", { skip: SKIP }, async () => {
  d1("UPDATE account_plans SET subscription_status = NULL");
  polar.subscriptions.clear();
  // 40 in the middle of a paid year, last read over a week ago, and 4 whose renewal Polar never reported
  const rows = (kind, count, end) => {
    const ids = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count}) SELECT '${kind}-${RUN}-' || i`;
    return `INSERT INTO users (id, email, password_hash, name, created_at) ${ids}, '${kind}-${RUN}-' || i || '@example.com', '', '', '${ago(1)}' FROM n;
      INSERT INTO account_plans (user_id, plan, subscription_id, subscription_status, billing_end, subscription_asked_at)
        ${ids}, 'plus', 'sub_${kind}-${RUN}-' || i, 'active', '${end}', '${ago(7 * 24 + 1)}' FROM n;`;
  };
  d1(rows("weekly", 40, ago(-4000)) + rows("renewal", 4, ago(2)));
  const read = (await hourly()).filter((r) => r.path.startsWith("/v1/subscriptions/sub_")).map((r) => r.path.split("_")[1].split("-")[0]);
  assert.equal(read.filter((kind) => kind === "renewal").length, 4, "every missed renewal");
  assert.equal(read.filter((kind) => kind === "weekly").length, 10, "and ten of the others");
  d1(`DELETE FROM users WHERE id LIKE 'weekly-${RUN}-%' OR id LIKE 'renewal-${RUN}-%'`);
});

// A new account and a subscription it bought just now, of which Polar has sent no event.
async function boughtUnreported(name, fields = {}) {
  const u = await newUser(name);
  const sub = subscription(u, { started_at: iso(Date.now()), ...fields });
  polar.subscriptions.set(sub.id, sub);
  return { ...u, sub };
}

test("a plan whose purchase Polar never reported comes with the hourly task, its seats too, and its credits once", { skip: SKIP }, async () => {
  const monthly = await boughtUnreported("unreported-month", { seats: 3 });
  const yearly = await boughtUnreported("unreported-year", { product_id: "prod_pro_yearly", seats: 1, ...YEAR });
  const shown = async (u) => {
    const { plan, credits, seats, subscription: sub } = await billing(u);
    return [plan.id, plan.interval, credits.plan_left, seats.purchased, sub && [sub.status, sub.current_period_end]];
  };
  for (const u of [monthly, yearly]) assert.deepEqual(await shown(u), ["free", null, 100, 0, null]);

  // two runs at once, as when the task is slow
  await Promise.all([hourly(), hourly()]);
  assert.deepEqual(await shown(monthly), ["plus", "month", 1000, 2, ["active", PERIOD.current_period_end]]);
  assert.deepEqual(await shown(yearly), ["pro", "year", 10_000, 0, ["active", YEAR.current_period_end]]);

  // neither the next run nor the events that come after all give the credits that were used again
  for (const u of [monthly, yearly]) setAccount(u, { plan_credits: 40 });
  await hourly();
  for (const u of [monthly, yearly]) for (const type of ["subscription.created", "subscription.active"]) await webhook(type, u.sub);
  assert.deepEqual((await shown(monthly)).slice(0, 4), ["plus", "month", 40, 2]);
  assert.deepEqual((await shown(yearly)).slice(0, 4), ["pro", "year", 40, 0]);
});

test("the hourly task leaves an account with a live subscription on it, and passes over what gives no account here a plan", { skip: SKIP }, async () => {
  const kept = await newUser("unreported-second");
  await webhook("subscription.active", subscription(kept));
  setAccount(kept, { plan_credits: 40 });
  const second = subscription(kept, { id: `sub_second_${kept.id}`, product_id: "prod_pro", created_at: iso(Date.now()), started_at: iso(Date.now()) });
  // those of another instance that sells through the same Polar organization
  const elsewhere = Array.from({ length: 50 }, (_, i) => subscription({ id: `elsewhere-${i}-${RUN}` }, { started_at: iso(Date.now()) }));
  for (const sub of [second, ...elsewhere]) polar.subscriptions.set(sub.id, sub);
  const unsold = await boughtUnreported("unreported-unsold", { product_id: "prod_no_longer_sold" });
  const unpaid = await boughtUnreported("unreported-unpaid", { status: "incomplete" });
  const over = await boughtUnreported("unreported-over", { status: "canceled", ended_at: ago(1) });
  // the one to find started before all of these
  const found = await boughtUnreported("unreported-behind-others", { started_at: ago(2) });

  await hourly();
  assert.equal((await billing(found)).plan.id, "plus");
  const { plan, credits } = await billing(kept);
  assert.deepEqual([plan.id, credits.plan_left], ["plus", 40]);
  for (const u of [unsold, unpaid, over]) {
    const view = await billing(u);
    assert.deepEqual([view.plan.id, view.subscription], ["free", null], u.email);
  }
  for (const sub of elsewhere) {
    assert.equal(polar.subscriptions.get(sub.id).status, "active");
    polar.subscriptions.delete(sub.id);
  }
  // the log tells the operator of the one that was found, and of no other
  const log = await logWith(found.sub.id);
  for (const sub of [second, ...elsewhere, unsold.sub, unpaid.sub, over.sub]) assert.equal(log.includes(sub.id), false, sub.id);
});

test("of two subscriptions Polar never reported, the account gets the one started last and stays on it", { skip: SKIP }, async () => {
  const u = await newUser("unreported-two");
  const older = subscription(u, { id: `sub_older_${u.id}`, product_id: "prod_pro", started_at: ago(2) });
  const newer = subscription(u, { id: `sub_newer_${u.id}`, started_at: ago(1) });
  for (const sub of [older, newer]) polar.subscriptions.set(sub.id, sub);
  for (const run of ["first", "next"]) {
    await hourly();
    assert.equal((await billing(u)).plan.id, "plus", `${run} run`);
  }
  assert.equal((await logWith(newer.id)).includes(older.id), false, "nothing is done about the other one");
});

test("one run of the hourly task finds the subscription bought after one whose end Polar never reported either, and one that resumed", { skip: SKIP }, async () => {
  const again = await newUser("unreported-again");
  const from = ago(31 * 24);
  const first = subscription(again, { created_at: from, started_at: from, current_period_start: from, current_period_end: ago(30) });
  await webhook("subscription.active", first);
  assert.equal((await billing(again)).plan.id, "plus");
  polar.subscriptions.set(first.id, { ...first, status: "canceled", ended_at: ago(30), modified_at: ago(30) });
  const next = subscription(again, { id: `sub_next_${again.id}`, product_id: "prod_pro", started_at: ago(20) });
  polar.subscriptions.set(next.id, next);

  const resumed = await newUser("unreported-resumed");
  const paused = subscription(resumed, { status: "paused", modified_at: ago(0.5) });
  await webhook("subscription.active", subscription(resumed));
  await webhook("subscription.updated", paused);
  assert.equal((await billing(resumed)).plan.id, "free");
  polar.subscriptions.set(paused.id, { ...paused, status: "active", modified_at: iso(Date.now()) });

  await hourly();
  assert.equal((await billing(again)).plan.id, "pro");
  assert.equal((await billing(resumed)).plan.id, "plus");
});

test("a switch that Polar never reported comes with the hourly task, its credits once, and so do seats, a cancellation and a card declined or put right", { skip: SKIP }, async (t) => {
  // an account on Plus with one member seat, as Polar reported it, that used most of its credits
  async function onPlus(name, fields = {}) {
    const u = await newUser(name);
    const sub = subscription(u, { seats: 2, started_at: iso(Date.now()), ...fields });
    await webhook("subscription.active", sub);
    setAccount(u, { plan_credits: 40 });
    return { ...u, sub };
  }
  const shown = async (u) => {
    const { plan, credits, seats, subscription: sub } = await billing(u);
    return [plan.id, plan.interval, credits.plan_left, seats.purchased, sub.cancel_at_period_end];
  };
  const change = ({ sub }, fields) => ({ ...sub, ...fields, modified_at: iso(Date.now()) });
  const changedInPolar = (u, fields) => polar.subscriptions.set(u.sub.id, change(u, fields));

  // two asked for on the Plan page, and two set in Polar's portal
  const [pro, year] = [await onPlus("unreported-to-pro"), await onPlus("unreported-to-year")];
  assert.deepEqual((await choose(pro, "pro", "month")).body, { changed: true, effective: "now" });
  assert.deepEqual((await choose(year, "plus", "year")).body, { changed: true, effective: "now" });
  const [seats, ending] = [await onPlus("unreported-seats"), await onPlus("unreported-cancel")];
  changedInPolar(seats, { seats: 4 });
  changedInPolar(ending, { cancel_at_period_end: true });
  const [declined, putRight] = [await onPlus("unreported-declined"), await onPlus("unreported-put-right", { status: "past_due" })];
  changedInPolar(declined, { status: "past_due" });
  changedInPolar(putRight, { status: "active" });
  // another card, which changes nothing here, and a list that is behind the event that came
  const [card, behind] = [await onPlus("unreported-card"), await onPlus("unreported-behind")];
  changedInPolar(card, {});
  await webhook("subscription.updated", change(behind, { seats: 5 }));
  polar.subscriptions.set(behind.sub.id, behind.sub);
  // seats set in the database, which is no change in Polar, whose times have microseconds
  const byHand = await onPlus("unreported-by-hand", { modified_at: iso(Date.now()).replace("Z", "956Z") });
  setAccount(byHand, { seats_purchased: 6 });
  // a member seat given up a moment ago, which Polar still lists, and with another card
  const fewer = await onPlus("unreported-fewer");
  setAccount(fewer, { seats_purchased: 0, seats_pending: 0, seats_pending_at: iso(Date.now()) });
  changedInPolar(fewer, {});
  // and one given up three minutes ago, about which Polar gives no answer
  const unanswered = await onPlus("unreported-unanswered");
  setAccount(unanswered, { seats_purchased: 0, seats_pending: 0, seats_pending_at: iso(Date.now() - 180_000) });
  changedInPolar(unanswered, { seats: 4 });
  polar.failing.add(unanswered.sub.id);
  t.after(() => polar.failing.clear());
  for (const u of [pro, year, seats, ending, card]) assert.deepEqual(await shown(u), ["plus", "month", 40, 1, false], u.email);

  await Promise.all([hourly(), hourly()]);
  assert.deepEqual(await shown(pro), ["pro", "month", 10_000, 1, false]);
  assert.deepEqual(await shown(year), ["plus", "year", 1000, 1, false]);
  assert.deepEqual(await shown(seats), ["plus", "month", 40, 3, false]);
  assert.deepEqual(await shown(ending), ["plus", "month", 40, 1, true]);
  assert.deepEqual(await shown(card), ["plus", "month", 40, 1, false]);
  assert.deepEqual(await shown(behind), ["plus", "month", 40, 4, false]);
  assert.deepEqual(await shown(byHand), ["plus", "month", 40, 6, false]);
  assert.deepEqual(await shown(fewer), ["plus", "month", 40, 0, false]);
  assert.deepEqual(await shown(unanswered), ["plus", "month", 40, 3, false]);
  assert.equal((await billing(declined)).subscription.status, "past_due");
  assert.equal((await billing(putRight)).subscription.status, "active");
  // the log tells the operator of what was found, and of nothing else
  const log = await logWith(pro.sub.id);
  for (const { sub } of [card, behind, byHand, fewer]) assert.equal(log.includes(sub.id), false, sub.id);

  // the credits that were used do not come again
  for (const u of [pro, year]) setAccount(u, { plan_credits: 40 });
  await hourly();
  for (const u of [pro, year]) assert.equal((await shown(u))[2], 40, u.email);
  // no seat decrease is left for the suites that follow on this server
  setAccount(fewer, { seats_pending: null, seats_pending_at: null });
});

test("a subscription that ended stays ended when Polar lists it as live, and the log says that its account did not take it", { skip: SKIP }, async (t) => {
  const u = await newUser("unreported-ended");
  const sub = subscription(u, { started_at: iso(Date.now()) });
  await webhook("subscription.active", sub);
  await webhook("subscription.revoked", { ...sub, status: "canceled", ended_at: ago(0), modified_at: ago(0) });
  polar.subscriptions.set(sub.id, { ...sub, modified_at: iso(Date.now()) });
  t.after(() => polar.subscriptions.delete(sub.id));
  const mark = readFileSync(LOG, "utf8").length;
  await hourly();
  assert.equal((await billing(u)).plan.id, "free");
  const lines = (await logWith(sub.id, mark)).split("\n").filter((line) => line.includes(sub.id));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /did not take it/);
});

// ---------- credit packs ----------

// A new account and a credit pack order of its, of which Polar has sent no event.
async function orderedUnreported(name, fields = {}) {
  const u = await newUser(name);
  const bought = order(u, fields);
  polar.orders.set(bought.id, bought);
  return { ...u, order: bought };
}
// the credits an account that has spent none holds of its packs, beside those it started with
const purchasedCredits = async (user) => (await billing(user)).credits.purchased - WELCOME;

test("a credit pack whose purchase Polar never reported comes with the hourly task, once, less what was refunded", { skip: SKIP }, async () => {
  const paid = await orderedUnreported("unreported-pack");
  const large = { product_id: "prod_pack_25k", net_amount: 2000 };
  const half = await orderedUnreported("unreported-half", { ...large, status: "partially_refunded", refunded_amount: 1000 });
  // its refund was reported, and its purchase was not
  const known = await orderedUnreported("unreported-half-known", { ...large, status: "partially_refunded", refunded_amount: 500 });
  await webhook("order.refunded", known.order);
  // paid with a discount of 100%
  const free = await orderedUnreported("unreported-pack-free", { net_amount: 0 });
  const nothing = [
    await orderedUnreported("unreported-pack-refunded", { status: "refunded", refunded_amount: 500 }),
    await orderedUnreported("unreported-pack-pending", { status: "pending" }),
    await orderedUnreported("unreported-pack-unsold", { product_id: "prod_no_longer_sold" }),
    await orderedUnreported("unreported-plan-order", { product_id: "prod_plus", billing_reason: "subscription_create", net_amount: 900 }),
  ];
  const reported = await newUser("reported-pack");
  const reportedOrder = order(reported);
  await webhook("order.paid", reportedOrder);

  const expected = [[paid, 5000], [half, 12_500], [known, 18_750], [free, 5000], [reported, 5000], ...nothing.map((u) => [u, 0])];
  const check = async (when) => {
    for (const [u, credits] of expected) assert.equal(await purchasedCredits(u), credits, `${u.email} ${when}`);
  };
  // two runs at once, as when the task is slow
  await Promise.all([hourly(), hourly()]);
  await check("after the first runs");
  assert.deepEqual(grantsOf(paid), [{ kind: "purchase", credits: 5000, external_id: paid.order.id, note: "Credit pack prod_pack_5k" }]);

  // neither the next run nor the events that come after all change anything
  await hourly();
  for (const u of [paid, half, known, free]) await webhook("order.paid", u.order);
  for (const u of [half, known]) await webhook("order.refunded", u.order);
  await check("after the late events");
  // and the rest refunded takes the rest back
  await webhook("order.refunded", { ...half.order, status: "refunded", refunded_amount: 2000 });
  assert.equal(await purchasedCredits(half), 0);
  // the log tells the operator of those that were found, and of no other
  const log = await logWith(paid.order.id);
  for (const id of [reportedOrder.id, ...nothing.map((u) => u.order.id)]) assert.equal(log.includes(id), false, id);
});

test("without the scope to read orders the hourly task finds plans and leaves credit packs, and one list that fails keeps no other waiting", { skip: SKIP }, async (t) => {
  polar.ordersForbidden = true;
  t.after(() => (polar.ordersForbidden = false));
  const plan = await boughtUnreported("unreported-scope-plan");
  const pack = await orderedUnreported("unreported-scope-pack");
  const mark = readFileSync(LOG, "utf8").length;
  await hourly();
  assert.equal((await billing(plan)).plan.id, "plus");
  assert.equal(await purchasedCredits(pack), 0);
  await logWith("Give it the scope orders:read", mark);

  // the token has the scope now, and Polar fails to list the subscriptions
  polar.ordersForbidden = false;
  const later = await boughtUnreported("unreported-list-fails");
  polar.failLists = 1;
  await hourly();
  assert.equal(polar.failLists, 0);
  assert.equal(await purchasedCredits(pack), 5000);
  assert.equal((await billing(later)).plan.id, "free");
  await hourly();
  assert.equal((await billing(later)).plan.id, "plus");
});

test("a credit pack can be entered by hand as the docs show, once, and Polar's events go on from there", { skip: SKIP }, async () => {
  const page = readFileSync(new URL("../site/docs/self-hosting.md", import.meta.url), "utf8");
  const statements = page.match(/(?<=--command ")INSERT INTO credit_grants [^"]*/g);
  assert.equal(statements.length, 1);
  const u = await newUser("pack-by-hand");
  const paid = order(u);
  const enter = () => d1(statements[0].replaceAll("<order ID>", paid.id).replaceAll("<account ID>", u.id).replaceAll("<credits>", 5000));
  enter();
  assert.throws(enter, /UNIQUE constraint failed/);
  await webhook("order.paid", paid);
  assert.equal(await purchasedCredits(u), 5000);
  await webhook("order.refunded", { ...paid, status: "partially_refunded", refunded_amount: 250 });
  assert.equal(await purchasedCredits(u), 2500);
});

test("a paid credit pack adds its credits once, however often Polar reports it", { skip: SKIP }, async () => {
  const u = await newUser("pack");
  const paid = order(u);
  const first = await webhook("order.paid", paid);
  assert.equal((await billing(u)).credits.purchased, WELCOME + 5000);
  // the same delivery again, and the same order in a new delivery
  await webhook("order.paid", paid, { id: first.id });
  await webhook("order.paid", paid);
  assert.equal(await purchasedCredits(u), 5000);
  assert.deepEqual(grantsOf(u), [{ kind: "purchase", credits: 5000, external_id: paid.id, note: "Credit pack prod_pack_5k" }]);
  // an order for a subscription adds nothing: renewals arrive as subscription events
  await webhook("order.paid", order(u, { product_id: "prod_plus", billing_reason: "subscription_cycle" }));
  assert.equal(await purchasedCredits(u), 5000);
});

test("a pack paid for by an account without a row gives it the row, the credits it starts with and the pack's, once", { skip: SKIP }, async () => {
  const u = await newUser("pack-late-row");
  d1(`DELETE FROM credit_grants WHERE user_id = ${literal(u.id)}; DELETE FROM account_plans WHERE user_id = ${literal(u.id)}`);
  const paid = order(u);
  await Promise.all([webhook("order.paid", paid), webhook("order.paid", paid)]);
  const { credits } = await billing(u);
  assert.deepEqual([credits.plan_left, credits.purchased], [100, WELCOME + 5000]);
  assert.deepEqual(
    d1(`SELECT kind, credits, external_id FROM credit_grants WHERE user_id = ${literal(u.id)} ORDER BY kind`),
    [{ kind: "purchase", credits: 5000, external_id: paid.id }, { kind: "welcome", credits: WELCOME, external_id: `welcome:${u.id}` }],
  );
});

test("a refunded pack leaves the credits the account started with, as far as they were not spent", { skip: SKIP }, async () => {
  const u = await newUser("refund-welcome");
  const paid = order(u);
  const back = { ...paid, status: "refunded", refunded_amount: 500 };
  await webhook("order.paid", paid);
  // 400 of the 6,000 were spent meanwhile
  setAccount(u, { purchased_credits: WELCOME + 5000 - 400 });
  await webhook("order.refunded", back);
  await webhook("order.refunded", back);
  assert.equal((await billing(u)).credits.purchased, WELCOME - 400);
  assert.deepEqual(grantsOf(u).map((g) => [g.kind, g.credits]), [["purchase", 5000], ["refund", -5000]]);
});

test("a refunded credit pack takes its credits back, never below 0", { skip: SKIP }, async () => {
  const u = await newUser("refund");
  const small = order(u);
  await webhook("order.paid", small);
  // 4,800 of the 6,000 credits it then had were spent meanwhile
  setAccount(u, { purchased_credits: 1200 });
  await webhook("order.refunded", { ...small, status: "refunded", refunded_amount: 500 });
  assert.equal((await billing(u)).credits.purchased, 0);

  // a partial refund takes the same share of the credits; refunds of one order add up to the pack
  const large = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  await webhook("order.paid", large);
  assert.equal((await billing(u)).credits.purchased, 25000);
  await webhook("order.refunded", { ...large, status: "partially_refunded", refunded_amount: 1000 });
  assert.equal((await billing(u)).credits.purchased, 12500);
  await webhook("order.refunded", { ...large, status: "partially_refunded", refunded_amount: 1000 });
  assert.equal((await billing(u)).credits.purchased, 12500, "the same refund again");
  await webhook("order.refunded", { ...large, status: "refunded", refunded_amount: 2000 });
  assert.equal((await billing(u)).credits.purchased, 0);
  assert.deepEqual(
    grantsOf(u).map((g) => [g.kind, g.credits, g.external_id]),
    [
      ["purchase", 5000, small.id],
      ["refund", -5000, `refund:${small.id}:500`],
      ["purchase", 25000, large.id],
      ["refund", -12500, `refund:${large.id}:1000`],
      ["refund", -12500, `refund:${large.id}:2000`],
    ],
  );
  // a refund of an order that is no credit pack records nothing and takes nothing: one of a product
  // the instance does not sell, and one of a subscription's order
  setAccount(u, { purchased_credits: 40 });
  const recorded = grantsOf(u).length;
  for (const fields of [{ product_id: "prod_unknown" }, { product_id: "prod_plus", billing_reason: "subscription_cycle", net_amount: 900 }]) {
    const other = order(u, fields);
    await webhook("order.paid", other);
    await webhook("order.refunded", { ...other, status: "refunded", refunded_amount: other.net_amount });
  }
  assert.equal((await billing(u)).credits.purchased, 40);
  assert.equal(grantsOf(u).length, recorded);
  // a pack's refund that arrives before its purchase takes nothing until the purchase arrives
  await webhook("order.refunded", order(u, { status: "refunded", refunded_amount: 500 }));
  assert.equal((await billing(u)).credits.purchased, 40);
});

test("a refund Polar delivers before its purchase is taken off the purchase, which ends the same on replays", { skip: SKIP }, async () => {
  const u = await newUser("refund-early");
  const purchased = () => purchasedCredits(u);
  // another pack's 5,000 credits, which the refunds must leave alone
  await webhook("order.paid", order(u));

  // half of a 25,000 pack refunded before Polar reports its payment
  const large = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  const half = { ...large, status: "partially_refunded", refunded_amount: 1000 };
  const refund = await webhook("order.refunded", half);
  assert.equal(await purchased(), 5000, "nothing is taken before the purchase");
  const paid = await webhook("order.paid", large);
  assert.equal(await purchased(), 17500);
  // both again, as the same deliveries and as new ones
  await webhook("order.refunded", half, { id: refund.id });
  await webhook("order.paid", large, { id: paid.id });
  await webhook("order.refunded", half);
  await webhook("order.paid", large);
  assert.equal(await purchased(), 17500);
  // the rest refunded later takes the other half
  await webhook("order.refunded", { ...large, status: "refunded", refunded_amount: 2000 });
  assert.equal(await purchased(), 5000);

  // a full refund first: its purchase then adds nothing, however often either is reported
  const small = order(u);
  const full = { ...small, status: "refunded", refunded_amount: 500 };
  await webhook("order.refunded", full);
  assert.equal(await purchased(), 5000);
  await webhook("order.paid", small);
  assert.equal(await purchased(), 5000);
  await webhook("order.refunded", full);
  await webhook("order.paid", small);
  assert.equal(await purchased(), 5000);

  assert.deepEqual(
    grantsOf(u)
      .filter((g) => g.external_id !== null && (g.external_id.includes(large.id) || g.external_id.includes(small.id)))
      .map((g) => [g.kind, g.credits, g.external_id]),
    [
      ["refund", -12500, `refund:${large.id}:1000`],
      ["purchase", 25000, large.id],
      ["refund", -12500, `refund:${large.id}:2000`],
      ["refund", -5000, `refund:${small.id}:500`],
      ["purchase", 5000, small.id],
    ],
  );
});

test("a refund never takes credits its order did not add: another account's order, a pack resized in between", { skip: SKIP }, async () => {
  const u = await newUser("refund-owner");
  const v = await newUser("refund-other");
  await webhook("order.paid", order(u));
  await webhook("order.paid", order(v));

  // a refund of u's order that names v records nothing, so the report that names u still applies
  const bought = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  await webhook("order.paid", bought);
  const refund = { ...bought, status: "refunded", refunded_amount: 2000 };
  await webhook("order.refunded", { ...refund, customer: { id: `cus_${v.id}`, external_id: v.id } });
  assert.equal(await purchasedCredits(v), 5000);
  assert.equal(grantsOf(v).filter((g) => g.kind === "refund").length, 0);
  assert.equal(await purchasedCredits(u), 30000);
  await webhook("order.refunded", refund);
  assert.equal(await purchasedCredits(u), 5000);

  // a refund recorded first for a pack of 30,000 credits, which is resized to 25,000 before its
  // purchase arrives: the purchase adds nothing and leaves the account's other credits alone
  const resized = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  d1(
    `INSERT INTO credit_grants (id, user_id, kind, credits, external_id, note, created_at)
     VALUES (${literal(`grant-${resized.id}`)}, ${literal(u.id)}, 'refund', -30000, ${literal(`refund:${resized.id}:2000`)}, 'Refund', ${literal(new Date().toISOString())})`,
  );
  await webhook("order.paid", resized);
  assert.equal(await purchasedCredits(u), 5000);
});

test("two partial refunds of one order processed at once take back the pack's credits at most", { skip: SKIP }, async () => {
  const u = await newUser("refund-race");
  await webhook("order.paid", order(u));
  const large = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  await webhook("order.paid", large);
  assert.equal(await purchasedCredits(u), 30000);
  const refundsOf = (o) => [
    webhook("order.refunded", { ...o, status: "partially_refunded", refunded_amount: 1000 }),
    webhook("order.refunded", { ...o, status: "refunded", refunded_amount: 2000 }),
  ];
  await Promise.all(refundsOf(large));
  // the other pack's 5,000 credits stay
  assert.equal(await purchasedCredits(u), 5000);
  const refunds = grantsOf(u).filter((g) => g.kind === "refund");
  assert.equal(refunds.reduce((sum, g) => sum + g.credits, 0), -25000);

  // the same before Polar reports the purchase, which then adds nothing
  const early = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  await Promise.all(refundsOf(early));
  assert.equal(await purchasedCredits(u), 5000);
  await webhook("order.paid", early);
  assert.equal(await purchasedCredits(u), 5000);
  assert.equal(grantsOf(u).filter((g) => g.kind === "refund").reduce((sum, g) => sum + g.credits, 0), -50000);
});

// ---------- no account manages another ----------

test("no route changes another account's plan or credits", { skip: SKIP }, async () => {
  const u = await newUser("no-admin");
  const other = await newUser("no-admin-other");
  // the routes instance admins once had are gone
  for (const res of [
    await get("/v1/admin/accounts", { token: u.token }),
    await patch(`/v1/admin/accounts/${other.id}`, { plan: "pro" }, { token: u.token }),
    await post(`/v1/admin/accounts/${other.id}/credits`, { credits: 10 }, { token: u.token }),
  ]) {
    assert.equal(res.status, 404, JSON.stringify(res.body));
    assert.equal(res.body.error.code, "not_found");
  }
  const view = await billing(other);
  assert.deepEqual([view.plan.id, view.credits.purchased], ["free", WELCOME]);
  assert.equal(d1(`SELECT COUNT(*) AS n FROM pragma_table_info('users') WHERE name = 'is_admin'`)[0].n, 0);
});

// Last, so the failure the first price test left has aged out by now; it waits for what is left.
test("plans show Polar's prices once Polar answers, and ask for them again only after 10 minutes", { skip: SKIP }, async () => {
  await startPolar();
  await delay(Math.max(0, pricesFailedAt + 65_000 - Date.now()));
  const mark = polar.requests.length;
  const up = await get("/v1/billing/plans");
  assert.equal(up.status, 200);
  const usd = (amount, interval) => ({ amount, currency: "usd", interval });
  assert.deepEqual(up.body.plans, [
    { id: "free", name: "Free", price: usd(0, "month"), seat_price: null, yearly: null, words: 20000, monthly_credits: 100, api_keys_per_project: 1 },
    {
      id: "plus",
      name: "Plus",
      price: usd(900, "month"),
      seat_price: usd(900, "month"),
      yearly: { price: usd(7560, "year"), seat_price: usd(7560, "year") },
      words: 100000,
      monthly_credits: 1000,
      api_keys_per_project: 5,
    },
    {
      id: "pro",
      name: "Pro",
      price: usd(2900, "month"),
      seat_price: usd(900, "month"),
      yearly: { price: usd(24360, "year"), seat_price: usd(7560, "year") },
      words: null,
      monthly_credits: 10000,
      api_keys_per_project: null,
    },
  ]);
  assert.deepEqual(up.body.credit_packs, [
    { id: "prod_pack_5k", credits: 5000, price: { amount: 500, currency: "usd", interval: null } },
    { id: "prod_pack_25k", credits: 25000, price: { amount: 2000, currency: "usd", interval: null } },
    { id: "prod_pack_100k", credits: 100000, price: { amount: 6000, currency: "usd", interval: null } },
  ]);
  const asked = polar.since(mark);
  assert.deepEqual(asked.map((r) => `${r.method} ${r.path}`).sort(), [
    "GET /v1/products/prod_pack_100k",
    "GET /v1/products/prod_pack_25k",
    "GET /v1/products/prod_pack_5k",
    "GET /v1/products/prod_plus",
    "GET /v1/products/prod_plus_yearly",
    "GET /v1/products/prod_pro",
    "GET /v1/products/prod_pro_yearly",
  ]);
  for (const r of asked) {
    assert.equal(r.headers.authorization, "Bearer test-token");
    assert.equal(r.headers["polar-version"], "2026-10");
  }

  // prices are cached: Polar is asked again only after 10 minutes
  const again = polar.requests.length;
  assert.equal((await get("/v1/billing/plans")).status, 200);
  assert.equal(polar.requests.length, again);
});

// ---------- the API document ----------

const resolved = (doc, node) => (node.$ref ? resolved(doc, node.$ref.slice(2).split("/").reduce((at, key) => at[key], doc)) : node);

// Where `value` and a schema of the API document `doc` disagree: a field the schema does not name, a
// required one that is missing, a value of another type or none of the enum's.
function disagreements(doc, schema, value, at) {
  let { allOf, ...rules } = resolved(doc, schema);
  if (allOf) {
    const parts = allOf.map((part) => resolved(doc, part));
    rules = { type: "object", required: parts.flatMap((p) => p.required ?? []), properties: Object.assign({}, ...parts.map((p) => p.properties)) };
  }
  const options = rules.anyOf ?? rules.oneOf;
  if (options) {
    const each = options.map((option) => disagreements(doc, option, value, at));
    return each.find((list) => list.length === 0) ?? each.flat();
  }
  const type = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  if (![rules.type].flat().includes(type)) return [`${at} is ${type}, not ${rules.type}`];
  if (rules.enum && !rules.enum.includes(value)) return [`${at} is ${value}, not one of ${rules.enum}`];
  if (type === "array") return value.flatMap((item, i) => disagreements(doc, rules.items, item, `${at}[${i}]`));
  if (type !== "object") return [];
  const { required = [], properties = {} } = rules;
  return [
    ...required.filter((key) => !Object.hasOwn(value, key)).map((key) => `${at}.${key} is missing`),
    ...Object.entries(value).flatMap(([key, field]) =>
      Object.hasOwn(properties, key) ? disagreements(doc, properties[key], field, `${at}.${key}`) : [`${at}.${key} is not in the document`],
    ),
  ];
}

test("the API document names every field the billing routes answer with, in its examples too", { skip: SKIP }, async () => {
  await startPolar();
  const doc = (await get("/v1/openapi.json")).body;
  const json = (part) => resolved(doc, part).content["application/json"];
  const agree = (part, value, why) => assert.deepEqual(disagreements(doc, json(part).schema, value, why), []);

  // the webhook takes Polar's events, whose data is Polar's to describe
  const ours = Object.entries(doc.paths).filter(([path]) => path.startsWith("/v1/billing") && path !== "/v1/billing/webhook");
  let examples = 0;
  for (const [path, item] of ours) {
    for (const { operationId, requestBody, responses } of Object.values(item)) {
      for (const part of [requestBody, responses["200"]].filter(Boolean)) {
        const { example, examples: named = { example: { value: example } } } = json(part);
        for (const [name, { value }] of Object.entries(named)) {
          agree(part, value, `${path} ${operationId} ${name}`);
          examples++;
        }
      }
    }
  }
  assert.ok(examples >= 10, `${examples} examples`);

  const answered = (method, path, res, why) => {
    assert.equal(res.status, 200, JSON.stringify(res.body));
    agree(doc.paths[path][method].responses["200"], res.body, why);
    return res.body;
  };
  assert.ok(answered("get", "/v1/billing/plans", await get("/v1/billing/plans"), "plans").plans[1].yearly.price);
  const u = await newUser("document");
  const shown = async (why) => answered("get", "/v1/billing", await get("/v1/billing", { token: u.token }), why);
  await shown("on Free");
  answered("post", "/v1/billing/checkout", await choose(u, "plus", "year"), "a checkout");
  await webhook("subscription.active", subscription(u, { product_id: "prod_plus_yearly", seats: 1, ...YEAR }));
  await shown("paid by the year");
  answered("post", "/v1/billing/seats", await post("/v1/billing/seats", { seats: 1 }, { token: u.token }), "seats");
  answered("post", "/v1/billing/portal", await post("/v1/billing/portal", undefined, { token: u.token }), "the portal");
  answered("post", "/v1/billing/checkout", await choose(u, "plus", "month"), "a switch at the renewal");
  await webhook("subscription.updated", polar.subscriptions.get(`sub_${u.id}`));
  const waiting = await shown("with a switch waiting");
  assert.deepEqual([waiting.plan.interval, waiting.subscription.interval], ["year", "month"]);
  answered("post", "/v1/billing/checkout", await choose(u, "pro", "year"), "a switch now");
  await webhook("subscription.revoked", { ...polar.subscriptions.get(`sub_${u.id}`), status: "canceled", ended_at: iso(Date.now()) });
  await shown("after the subscription ended");
});

