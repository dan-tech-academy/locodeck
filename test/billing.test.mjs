// Billing (worker/billing.ts, worker/polar.ts) end to end against the second test server, which
// test/run.mjs starts with billing on and with Polar's API pointed at LOCODECK_TEST_POLAR_PORT. This
// file plays Polar on that port: a stand-in that answers product, checkout, subscription and customer
// session requests and records what it received. Webhooks are signed here with the secret the server
// was given, as Polar signs them. Admin calls use admin@example.test, the server's ADMIN_EMAILS: an
// account made under another address and then given that one, as an operator lists an admin who
// has signed up (sign-up refuses a listed address).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createCheckout, creditPacks, polarBaseUrl, priceOf, productPrice } from "../worker/polar.ts";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8789";
const ORIGIN = new URL(BASE).origin;
// set by test/run.mjs: the billing server's local database and its webhook secret
const STATE = process.env.LOCODECK_TEST_STATE;
const SECRET = process.env.LOCODECK_TEST_POLAR_WEBHOOK_SECRET;
const POLAR_PORT = Number(process.env.LOCODECK_TEST_POLAR_PORT || 8790);
const SKIP = (!STATE || !SECRET) && "needs the billing test server, its database and its webhook secret (run through npm test)";
const RUN = randomBytes(4).toString("hex");
const ADMIN_EMAIL = "admin@example.test";

// ---------- the Polar stand-in ----------

// The products test/run.mjs configures: two subscriptions and three credit packs.
const PRODUCTS = {
  prod_plus: { amount: 900, interval: "month" },
  prod_pro: { amount: 2900, interval: "month" },
  prod_pack_5k: { amount: 500, interval: null },
  prod_pack_25k: { amount: 2000, interval: null },
  prod_pack_100k: { amount: 6000, interval: null },
};

const polar = {
  // every request: { method, path, headers, body }
  requests: [],
  checkouts: 0,
  // the subscriptions GET /v1/subscriptions/:id answers with, by ID: Polar's current state, which a
  // subscription webhook sets unless it plays a late delivery (see deliver)
  subscriptions: new Map(),
  // while above 0, GET /v1/subscriptions/:id answers 500, one fewer each time
  failures: 0,
  since(mark) {
    return this.requests.slice(mark);
  },
};

function answer(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const standIn = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    const path = new URL(req.url, "http://polar.test").pathname;
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    polar.requests.push({ method: req.method, path, headers: req.headers, body });
    const product = /^\/v1\/products\/([^/]+)$/.exec(path);
    if (req.method === "GET" && product) {
      const known = PRODUCTS[decodeURIComponent(product[1])];
      if (!known) return answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
      return answer(res, 200, {
        id: product[1],
        name: product[1],
        recurring_interval: known.interval,
        is_archived: false,
        prices: [
          // an archived price first, which is not the one shown
          { amount_type: "fixed", price_amount: 1, price_currency: "usd", is_archived: true },
          { amount_type: "fixed", price_amount: known.amount, price_currency: "usd", is_archived: false },
        ],
      });
    }
    if (req.method === "POST" && path === "/v1/checkouts/") {
      polar.checkouts++;
      return answer(res, 201, { id: `chk_${polar.checkouts}`, url: `https://polar.test/checkout/chk_${polar.checkouts}` });
    }
    const subscription = /^\/v1\/subscriptions\/([^/]+)$/.exec(path);
    if (req.method === "GET" && subscription) {
      if (polar.failures > 0) {
        polar.failures--;
        return answer(res, 500, { error: "InternalServerError", detail: "The stand-in fails on demand" });
      }
      const found = polar.subscriptions.get(decodeURIComponent(subscription[1]));
      return found ? answer(res, 200, found) : answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
    }
    if (req.method === "PATCH" && subscription) {
      return answer(res, 200, { id: subscription[1], product_id: body?.product_id, status: "active" });
    }
    if (req.method === "POST" && path === "/v1/customer-sessions/") {
      return answer(res, 201, { token: "polar_cst_test", customer_portal_url: `https://polar.test/portal?customer=${body?.external_customer_id}` });
    }
    answer(res, 404, { error: "ResourceNotFound", detail: "No such endpoint in the stand-in" });
  });
});

let listening = false;
async function startPolar() {
  if (listening) return;
  await new Promise((resolve, reject) => {
    standIn.once("error", reject);
    standIn.listen(POLAR_PORT, "127.0.0.1", resolve);
  });
  listening = true;
}
after(() => {
  if (listening) standIn.close();
});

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

async function signUp(email, name) {
  const res = await post("/v1/auth/signup", { email, password: "password123", name });
  if (res.status === 409) {
    const login = await post("/v1/auth/login", { email, password: "password123" });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    return { id: login.body.user.id, email, token: login.body.token };
  }
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { id: res.body.user.id, email, token: res.body.token };
}
const newUser = (name) => signUp(`billing-${name}-${RUN}@example.com`, name);

const logIn = (email) => post("/v1/auth/login", { email, password: "password123" });

// The instance admin. Sign-up refuses ADMIN_EMAILS' address, so the account is made under another
// address and then given that one, as an operator lists an admin who has already signed up.
let adminAccount;
function adminUser() {
  adminAccount ??= (async () => {
    let login = await logIn(ADMIN_EMAIL);
    if (login.status === 401) {
      const placeholder = await newUser("admin-to-be");
      d1(`UPDATE users SET email = ${literal(ADMIN_EMAIL)} WHERE id = ${literal(placeholder.id)}`);
      login = await logIn(ADMIN_EMAIL);
    }
    assert.equal(login.status, 200, JSON.stringify(login.body));
    return { id: login.body.user.id, email: ADMIN_EMAIL, token: login.body.token };
  })();
  return adminAccount;
}

const billing = async (user) => {
  const res = await get("/v1/billing", { token: user.token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const checkout = (user, product, headers) => post("/v1/billing/checkout", { product }, { token: user.token, headers });

// Runs SQL on the billing server's local database and returns the rows of every statement.
function d1(command) {
  const res = spawnSync(
    "npx",
    ["wrangler", "d1", "execute", "locodeck", "--local", "--persist-to", STATE, "--json", "--command", command],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return JSON.parse(res.stdout).flatMap((r) => r.results ?? []);
}
const literal = (value) => (value === null ? "NULL" : typeof value === "number" ? String(value) : `'${String(value).replace(/'/g, "''")}'`);
const setAccount = (user, columns) =>
  d1(`UPDATE account_plans SET ${Object.entries(columns).map(([k, v]) => `${k} = ${literal(v)}`).join(", ")} WHERE user_id = ${literal(user.id)}`);
const grantsOf = (user) => d1(`SELECT kind, credits, external_id, note FROM credit_grants WHERE user_id = ${literal(user.id)} ORDER BY created_at, rowid`);

// ---------- webhooks ----------

// Standard Webhooks signs with the base64-decoded key after whsec_; Polar's own SDKs with the
// UTF-8 bytes of the whole secret.
function signature(id, timestamp, body, form = "standard", secret = SECRET) {
  const key = form === "standard" ? Buffer.from(secret.slice("whsec_".length), "base64") : Buffer.from(secret, "utf8");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

// A delivery of an event. A subscription event first makes its payload Polar's current state, as
// when Polar sends it right after the change; `late` leaves Polar's state as it is, as when a
// delivery arrives after later changes (Polar does not deliver in order, and retries for hours).
async function deliver({ type, data, id = `msg_${randomUUID()}`, timestamp = Math.floor(Date.now() / 1000), form, sign, raw, headers: extra = {}, late = false }) {
  await startPolar();
  if (!late && typeof type === "string" && type.startsWith("subscription.") && data?.id) polar.subscriptions.set(data.id, data);
  const body = raw ?? JSON.stringify({ type, timestamp: new Date().toISOString(), data });
  const headers = { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(timestamp), ...extra };
  headers["webhook-signature"] = sign ? sign(id, timestamp, body) : signature(id, timestamp, body, form);
  const res = await fetch(`${BASE}/v1/billing/webhook`, { method: "POST", headers, body });
  return { status: res.status, body: await res.json().catch(() => null), id };
}

async function webhook(type, data, options = {}) {
  const res = await deliver({ type, data, ...options });
  assert.equal(res.status, 200, `${type}: ${JSON.stringify(res.body)}`);
  return res;
}

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
// a billing period that started an hour ago, and the one after it
const PERIOD_START = Date.now() - 3_600_000;
const PERIOD = { current_period_start: iso(PERIOD_START), current_period_end: iso(PERIOD_START + 30 * DAY) };
const NEXT_PERIOD = { current_period_start: iso(PERIOD_START + 30 * DAY), current_period_end: iso(PERIOD_START + 60 * DAY) };

const subscription = (user, fields = {}) => ({
  id: `sub_${user.id}`,
  status: "active",
  product_id: "prod_plus",
  ...PERIOD,
  cancel_at_period_end: false,
  ended_at: null,
  pending_update: null,
  customer: { id: `cus_${user.id}`, external_id: user.id },
  metadata: { user_id: user.id },
  ...fields,
});

const order = (user, fields = {}) => ({
  id: `order_${randomUUID()}`,
  status: "paid",
  billing_reason: "purchase",
  product_id: "prod_pack_5k",
  net_amount: 500,
  refunded_amount: 0,
  customer: { id: `cus_${user.id}`, external_id: user.id },
  metadata: {},
  ...fields,
});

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
    userId: "user-1",
    email: "unit@example.com",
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
    assert.deepEqual(
      down.body.plans.map((p) => [p.id, p.price]),
      [["free", { amount: 0, currency: "usd", interval: "month" }], ["plus", null], ["pro", null], ["enterprise", null]],
    );
    assert.deepEqual(down.body.credit_packs, [
      { id: "prod_pack_5k", credits: 5000, price: null },
      { id: "prod_pack_25k", credits: 25000, price: null },
      { id: "prod_pack_100k", credits: 100000, price: null },
    ]);
    assert.equal(down.body.contact_url, "mailto:sales@example.test");
  } finally {
    await startPolar();
  }

  // Polar answers again, but the server remembers the failure for a minute and asks nothing meanwhile
  const mark = polar.requests.length;
  const soon = await get("/v1/billing/plans");
  assert.equal(soon.status, 200, JSON.stringify(soon.body));
  assert.deepEqual(
    soon.body.plans.map((p) => p.price),
    [{ amount: 0, currency: "usd", interval: "month" }, null, null, null],
  );
  assert.deepEqual(soon.body.credit_packs.map((p) => p.price), [null, null, null]);
  assert.equal(polar.requests.length, mark);
});

// Before any test signs the admin in (adminUser), so no account holds the admin address yet.
test("sign-up refuses an address listed in ADMIN_EMAILS exactly as it refuses a taken one", { skip: SKIP }, async () => {
  const holders = () => d1(`SELECT COUNT(*) AS n FROM users WHERE email = ${literal(ADMIN_EMAIL)}`)[0].n;
  assert.equal(holders(), 0, "the list alone refuses the address");
  const taken = await newUser("taken");
  const again = await post("/v1/auth/signup", { email: taken.email, password: "password123", name: "Again" });
  assert.equal(again.status, 409, JSON.stringify(again.body));
  for (const email of [ADMIN_EMAIL, "Admin@Example.TEST"]) {
    const listed = await post("/v1/auth/signup", { email, password: "password123", name: "Admin" });
    assert.deepEqual(listed, again, email);
  }
  assert.equal(holders(), 0);
});

test("GET /v1/auth/config says billing is on, and GET /v1/billing shows a new account on Free", { skip: SKIP }, async () => {
  const config = await get("/v1/auth/config");
  assert.equal(config.status, 200);
  assert.equal(config.body.billing, true);

  const u = await newUser("new");
  const view = await billing(u);
  assert.deepEqual(view, {
    enabled: true,
    admin: false,
    plan: { id: "free", name: "Free" },
    limits: { words: 20000, monthly_credits: 100, api_keys_per_project: 1 },
    usage: { words: 0 },
    credits: { plan_left: 100, plan_allowance: 100, purchased: 0, period_start: view.credits.period_start, period_end: view.credits.period_end },
    subscription: null,
    portal: false,
  });
  assert.equal(view.credits.period_start, monthStart());
  assert.equal((await get("/v1/billing")).status, 401);

  const admin = await adminUser();
  assert.equal((await billing(admin)).admin, true);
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
    const [sent] = polar.since(mark);
    assert.equal(`${sent.method} ${sent.path}`, "POST /v1/checkouts/");
    assert.equal(sent.headers.authorization, "Bearer test-token");
    assert.equal(sent.headers["polar-version"], "2026-10");
    assert.deepEqual(sent.body, {
      products: [productId],
      external_customer_id: u.id,
      customer_email: u.email,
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

  // up: Pro now, billed prorated at once
  const up = await checkout(u, "pro");
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.deepEqual(up.body, { changed: true, effective: "now" });
  let [sent] = polar.since(mark);
  assert.equal(`${sent.method} ${sent.path}`, `PATCH /v1/subscriptions/sub_${u.id}`);
  assert.deepEqual(sent.body, { product_id: "prod_pro", proration_behavior: "invoice" });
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
  [sent] = polar.since(mark);
  assert.deepEqual(sent.body, { product_id: "prod_plus", proration_behavior: "next_period" });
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

test("the customer portal opens for an account Polar knows, and GET /v1/billing says which accounts those are", { skip: SKIP }, async () => {
  await startPolar();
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

  // credits an admin granted are no purchase Polar knows of
  const granted = await newUser("portal-granted");
  const admin = await adminUser();
  const grant = await post(`/v1/admin/accounts/${granted.id}/credits`, { credits: 500 }, { token: admin.token });
  assert.equal(grant.status, 200, JSON.stringify(grant.body));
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
      plan: { id: "plus", name: "Plus" },
      limits: { words: 100000, monthly_credits: 1000, api_keys_per_project: 5 },
      credits: { plan_left: 1000, plan_allowance: 1000, purchased: 0, period_start: PERIOD.current_period_start, period_end: PERIOD.current_period_end },
      subscription: { status: "active", plan: "plus", cancel_at_period_end: false, current_period_end: PERIOD.current_period_end },
    },
  );
  // a webhook-id already processed changes nothing
  const delivery = await webhook("subscription.updated", subscription(u, { product_id: "prod_pro" }));
  setAccount(u, { plan: "plus", plan_credits: 7 });
  await webhook("subscription.updated", subscription(u, { product_id: "prod_pro" }), { id: delivery.id });
  assert.deepEqual([(await billing(u)).plan.id, (await billing(u)).credits.plan_left], ["plus", 7]);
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

test("an Enterprise account keeps its plan whatever a subscription says", { skip: SKIP }, async () => {
  const admin = await adminUser();
  const u = await newUser("enterprise-sub");
  const set = await patch(`/v1/admin/accounts/${u.id}`, { plan: "enterprise", monthly_credits: 777 }, { token: admin.token });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  await webhook("subscription.active", subscription(u, { product_id: "prod_pro" }));
  await webhook("subscription.revoked", subscription(u, { product_id: "prod_pro", status: "canceled", ended_at: iso(Date.now()) }));
  const view = await billing(u);
  assert.deepEqual([view.plan.id, view.limits.monthly_credits, view.credits.plan_left], ["enterprise", 777, 777]);
  // plans are not sold to it; credit packs are
  await startPolar();
  assert.equal((await checkout(u, "pro")).status, 409);
  assert.equal((await checkout(u, "prod_pack_5k")).status, 200);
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

test("a revocation ends the plan even while Polar still reports the subscription active", { skip: SKIP }, async () => {
  const u = await newUser("revoked-live");
  const live = subscription(u);
  await webhook("subscription.active", live);
  assert.equal((await billing(u)).plan.id, "plus");
  // Polar's API still answers with the active state when the revocation arrives
  await webhook("subscription.revoked", { ...live, status: "canceled", ended_at: iso(Date.now()) }, { late: true });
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

// ---------- credit packs ----------

test("a paid credit pack adds its credits once, however often Polar reports it", { skip: SKIP }, async () => {
  const u = await newUser("pack");
  const paid = order(u);
  const first = await webhook("order.paid", paid);
  assert.equal((await billing(u)).credits.purchased, 5000);
  // the same delivery again, and the same order in a new delivery
  await webhook("order.paid", paid, { id: first.id });
  await webhook("order.paid", paid);
  assert.equal((await billing(u)).credits.purchased, 5000);
  assert.deepEqual(grantsOf(u), [{ kind: "purchase", credits: 5000, external_id: paid.id, note: "Credit pack prod_pack_5k" }]);
  // an order for a subscription adds nothing: renewals arrive as subscription events
  await webhook("order.paid", order(u, { product_id: "prod_plus", billing_reason: "subscription_cycle" }));
  assert.equal((await billing(u)).credits.purchased, 5000);
});

test("a refunded credit pack takes its credits back, never below 0", { skip: SKIP }, async () => {
  const u = await newUser("refund");
  const small = order(u);
  await webhook("order.paid", small);
  // 3,800 of the pack's credits were spent meanwhile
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
  const purchased = async () => (await billing(u)).credits.purchased;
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
  const purchased = async (user) => (await billing(user)).credits.purchased;
  await webhook("order.paid", order(u));
  await webhook("order.paid", order(v));

  // a refund of u's order that names v records nothing, so the report that names u still applies
  const bought = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  await webhook("order.paid", bought);
  const refund = { ...bought, status: "refunded", refunded_amount: 2000 };
  await webhook("order.refunded", { ...refund, customer: { id: `cus_${v.id}`, external_id: v.id } });
  assert.equal(await purchased(v), 5000);
  assert.equal(grantsOf(v).filter((g) => g.kind === "refund").length, 0);
  assert.equal(await purchased(u), 30000);
  await webhook("order.refunded", refund);
  assert.equal(await purchased(u), 5000);

  // a refund recorded first for a pack of 30,000 credits, which is resized to 25,000 before its
  // purchase arrives: the purchase adds nothing and leaves the account's other credits alone
  const resized = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  d1(
    `INSERT INTO credit_grants (id, user_id, kind, credits, external_id, note, created_at)
     VALUES (${literal(`grant-${resized.id}`)}, ${literal(u.id)}, 'refund', -30000, ${literal(`refund:${resized.id}:2000`)}, 'Refund', ${literal(new Date().toISOString())})`,
  );
  await webhook("order.paid", resized);
  assert.equal(await purchased(u), 5000);
});

test("two partial refunds of one order processed at once take back the pack's credits at most", { skip: SKIP }, async () => {
  const u = await newUser("refund-race");
  await webhook("order.paid", order(u));
  const large = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  await webhook("order.paid", large);
  assert.equal((await billing(u)).credits.purchased, 30000);
  const refundsOf = (o) => [
    webhook("order.refunded", { ...o, status: "partially_refunded", refunded_amount: 1000 }),
    webhook("order.refunded", { ...o, status: "refunded", refunded_amount: 2000 }),
  ];
  await Promise.all(refundsOf(large));
  // the other pack's 5,000 credits stay
  assert.equal((await billing(u)).credits.purchased, 5000);
  const refunds = grantsOf(u).filter((g) => g.kind === "refund");
  assert.equal(refunds.reduce((sum, g) => sum + g.credits, 0), -25000);

  // the same before Polar reports the purchase, which then adds nothing
  const early = order(u, { product_id: "prod_pack_25k", net_amount: 2000 });
  await Promise.all(refundsOf(early));
  assert.equal((await billing(u)).credits.purchased, 5000);
  await webhook("order.paid", early);
  assert.equal((await billing(u)).credits.purchased, 5000);
  assert.equal(grantsOf(u).filter((g) => g.kind === "refund").reduce((sum, g) => sum + g.credits, 0), -50000);
});

// ---------- instance admins ----------

test("only instance admins manage accounts", { skip: SKIP }, async () => {
  const u = await newUser("not-admin");
  for (const res of [
    await get("/v1/admin/accounts", { token: u.token }),
    await patch(`/v1/admin/accounts/${u.id}`, { plan: "pro" }, { token: u.token }),
    await post(`/v1/admin/accounts/${u.id}/credits`, { credits: 10 }, { token: u.token }),
  ]) {
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.error.code, "forbidden");
  }
  assert.equal((await get("/v1/admin/accounts")).status, 401);
  assert.equal((await billing(u)).plan.id, "free");
});

test("an admin finds accounts by email and lists the newest without a search", { skip: SKIP }, async () => {
  const admin = await adminUser();
  const u = await newUser("findme");
  const found = await get(`/v1/admin/accounts?q=${encodeURIComponent(`FINDME-${RUN}`)}`, { token: admin.token });
  assert.equal(found.status, 200, JSON.stringify(found.body));
  assert.deepEqual(found.body.data, [
    {
      id: u.id,
      email: u.email,
      name: "findme",
      plan: "free",
      limits: { words: 20000, monthly_credits: 100, api_keys_per_project: 1 },
      usage: { words: 0 },
      credits: { plan_left: 100, purchased: 0 },
    },
  ]);
  assert.deepEqual((await get("/v1/admin/accounts?q=nobody-has-this-address", { token: admin.token })).body.data, []);

  for (const path of ["/v1/admin/accounts", "/v1/admin/accounts?q=", "/v1/admin/accounts?q=%20%20"]) {
    const recent = await get(path, { token: admin.token });
    assert.equal(recent.status, 200, `${path}: ${JSON.stringify(recent.body)}`);
    assert.ok(recent.body.data.length >= 1 && recent.body.data.length <= 50);
    assert.equal(recent.body.data[0].id, u.id, "newest first");
  }
});

test("an admin sets Enterprise with custom limits, which then apply, and grants credits", { skip: SKIP }, async () => {
  const admin = await adminUser();
  const u = await newUser("custom");
  const path = `/v1/admin/accounts/${u.id}`;

  for (const [body, field] of [
    [{ plan: "gold" }, "plan"],
    [{}, "plan"],
    [{ plan: "plus", words_limit: 5 }, "words_limit"],
    [{ plan: "enterprise", words_limit: -1 }, "words_limit"],
    [{ plan: "enterprise", monthly_credits: 1.5 }, "monthly_credits"],
    [{ plan: "enterprise", api_keys_per_project: "2" }, "api_keys_per_project"],
  ]) {
    const res = await patch(path, body, { token: admin.token });
    assert.equal(res.status, 400, `${JSON.stringify(body)}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error.details.field, field);
  }
  assert.equal((await patch(`/v1/admin/accounts/${randomUUID()}`, { plan: "pro" }, { token: admin.token })).status, 404);

  const set = await patch(path, { plan: "enterprise", words_limit: 5000, monthly_credits: 2000, api_keys_per_project: 2 }, { token: admin.token });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.deepEqual(set.body, {
    id: u.id,
    email: u.email,
    name: "custom",
    plan: "enterprise",
    limits: { words: 5000, monthly_credits: 2000, api_keys_per_project: 2 },
    usage: { words: 0 },
    credits: { plan_left: 2000, purchased: 0 },
  });

  // the custom limit applies: two API keys in a project, and the third is refused
  const slug = `billing-custom-${RUN}`;
  assert.equal((await post("/v1/projects", { name: slug, slug, base_language: "en" }, { token: u.token })).status, 201);
  for (const name of ["one", "two"]) {
    const key = await post(`/v1/projects/${slug}/api-keys`, { name }, { token: u.token });
    assert.equal(key.status, 201, JSON.stringify(key.body));
  }
  const third = await post(`/v1/projects/${slug}/api-keys`, { name: "three" }, { token: u.token });
  assert.equal(third.status, 402, JSON.stringify(third.body));
  assert.equal(third.body.error.code, "plan_limit");
  assert.deepEqual([third.body.error.details.plan, third.body.error.details.allowed], ["enterprise", 2]);

  // null is unlimited; a field left out goes back to the plan's default
  const unlimited = await patch(path, { plan: "enterprise", api_keys_per_project: null, words_limit: 5000 }, { token: admin.token });
  assert.deepEqual(unlimited.body.limits, { words: 5000, monthly_credits: 10000, api_keys_per_project: null });
  assert.equal((await post(`/v1/projects/${slug}/api-keys`, { name: "three" }, { token: u.token })).status, 201);

  // credits
  const grants = `${path}/credits`;
  for (const credits of [0, -5, 1.5, "100", 10_000_001, undefined]) {
    const res = await post(grants, { credits }, { token: admin.token });
    assert.equal(res.status, 400, `${JSON.stringify(credits)}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error.details.field, "credits");
  }
  assert.equal((await post(`/v1/admin/accounts/${randomUUID()}/credits`, { credits: 5 }, { token: admin.token })).status, 404);
  const granted = await post(grants, { credits: 2500, note: "Pilot agreement" }, { token: admin.token });
  assert.equal(granted.status, 200, JSON.stringify(granted.body));
  assert.deepEqual(granted.body.credits, { plan_left: 10000, purchased: 2500 });
  await post(grants, { credits: 10_000_000 }, { token: admin.token });
  assert.equal((await billing(u)).credits.purchased, 10_002_500);
  assert.deepEqual(
    grantsOf(u).map((g) => [g.kind, g.credits, g.external_id, g.note]),
    [
      ["admin", 2500, null, "Pilot agreement"],
      ["admin", 10_000_000, null, null],
    ],
  );

  // back to Free: its own limits again
  const free = await patch(path, { plan: "free" }, { token: admin.token });
  assert.deepEqual([free.body.plan, free.body.limits], ["free", { words: 20000, monthly_credits: 100, api_keys_per_project: 1 }]);
});

// Last, so the failure the first price test left has aged out by now; it waits for what is left.
test("plans show Polar's prices once Polar answers, and ask for them again only after 10 minutes", { skip: SKIP }, async () => {
  await startPolar();
  await delay(Math.max(0, pricesFailedAt + 65_000 - Date.now()));
  const mark = polar.requests.length;
  const up = await get("/v1/billing/plans");
  assert.equal(up.status, 200);
  assert.deepEqual(up.body.plans, [
    { id: "free", name: "Free", price: { amount: 0, currency: "usd", interval: "month" }, words: 20000, monthly_credits: 100, api_keys_per_project: 1 },
    { id: "plus", name: "Plus", price: { amount: 900, currency: "usd", interval: "month" }, words: 100000, monthly_credits: 1000, api_keys_per_project: 5 },
    { id: "pro", name: "Pro", price: { amount: 2900, currency: "usd", interval: "month" }, words: null, monthly_credits: 10000, api_keys_per_project: null },
    { id: "enterprise", name: "Enterprise", price: null, words: null, monthly_credits: 10000, api_keys_per_project: null },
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
    "GET /v1/products/prod_pro",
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

