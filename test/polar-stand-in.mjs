// What the suites that run against the billing test server share (test/billing.test.mjs,
// test/seats.test.mjs, test/account-billing.test.mjs): a stand-in for Polar's API, signed webhook deliveries, Polar's subscription
// shape, and SQL on the server's local database. test/run.mjs starts that server with Polar's API
// pointed at LOCODECK_TEST_POLAR_PORT and gives it the webhook secret in
// LOCODECK_TEST_POLAR_WEBHOOK_SECRET; the suites run one after the other, each serving the stand-in
// on that port while it runs.
//
// The server keeps product prices for 10 minutes, per isolate and per product, so every suite
// serves the same products, as configured in test/run.mjs: Plus sold per seat ($9 a seat, at least
// one, the owner's), Pro at a fixed $20 plus $9 a seat, and three credit packs.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";

export const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8789";
// set by test/run.mjs: the billing server's local database and its webhook secret
export const STATE = process.env.LOCODECK_TEST_STATE;
export const SECRET = process.env.LOCODECK_TEST_POLAR_WEBHOOK_SECRET;
const POLAR_PORT = Number(process.env.LOCODECK_TEST_POLAR_PORT || 8790);

// ---------- the products ----------

const seatBased = (pricePerSeat) => ({
  amount_type: "seat_based",
  price_currency: "usd",
  is_archived: false,
  seat_tiers: {
    seat_tier_type: "volume",
    tiers: [{ min_seats: 1, max_seats: null, price_per_seat: pricePerSeat }],
    minimum_seats: 1,
    maximum_seats: null,
  },
});
const fixed = (amount, fields = {}) => ({ amount_type: "fixed", price_amount: amount, price_currency: "usd", is_archived: false, ...fields });

// Each product's interval and prices, an archived price first, which is not the one shown.
export const PRODUCTS = {
  prod_plus: { interval: "month", prices: [fixed(1, { is_archived: true }), seatBased(900)] },
  prod_pro: { interval: "month", prices: [fixed(1, { is_archived: true }), fixed(2000), seatBased(900)] },
  prod_pack_5k: { interval: null, prices: [fixed(1, { is_archived: true }), fixed(500)] },
  prod_pack_25k: { interval: null, prices: [fixed(2000)] },
  prod_pack_100k: { interval: null, prices: [fixed(6000)] },
};

// ---------- the stand-in ----------

export const polar = {
  // every request: { method, path, query, headers, body }
  requests: [],
  checkouts: 0,
  // the subscriptions GET /v1/subscriptions/:id answers with, by ID: Polar's current state, which a
  // subscription webhook sets unless it plays a late delivery (see deliver), and a PATCH changes
  subscriptions: new Map(),
  // while above 0, GET /v1/subscriptions/:id answers 500, one fewer each time
  failures: 0,
  // while above 0, a PATCH /v1/subscriptions/:id that sets seats fails, one fewer each time, with
  // failSeatsStatus: 500 leaves unknown whether Polar applied the change, a 4xx is a refusal
  failSeats: 0,
  failSeatsStatus: 500,
  // while above 0, DELETE /v1/customers/external/:id answers 500, one fewer each time
  failCustomers: 0,
  // requests to a subscription held until a test releases them (see hold)
  holds: [],
  // what a switch to another product does to a subscription's seats: "keep" them, or "reset" them to
  // the product's minimum of one, as Polar might when the new product prices seats on its own
  seatsOnSwitch: "keep",
  since(mark) {
    return this.requests.slice(mark);
  },
  // Holds the next request with `method` to a subscription until `release()` is called: `arrived`
  // resolves once it has come in, so a test can act while the instance waits on Polar. Release it
  // within a few seconds, before the instance gives up waiting.
  hold(method) {
    let release;
    let arrive;
    const released = new Promise((resolve) => (release = resolve));
    const arrived = new Promise((resolve) => (arrive = resolve));
    this.holds.push({ method, arrive, released });
    return { arrived, release };
  },
};

function answer(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

// PATCH /v1/subscriptions/{id}: seats change now; a product switch applies now, or from the next
// period as a pending update. Polar's modified_at moves with each change.
function updateSubscription(current, change) {
  const next = { ...current };
  if (typeof change?.seats === "number") next.seats = change.seats;
  if (typeof change?.product_id === "string") {
    if (change.proration_behavior === "next_period") {
      next.pending_update = { applies_at: current.current_period_end, product_id: change.product_id };
    } else {
      next.product_id = change.product_id;
      next.pending_update = null;
      if (polar.seatsOnSwitch === "reset" && typeof current.seats === "number") next.seats = 1;
    }
  }
  next.modified_at = new Date().toISOString();
  return next;
}

const standIn = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", () => {
    const { pathname: path, searchParams } = new URL(req.url, "http://polar.test");
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    polar.requests.push({ method: req.method, path, query: Object.fromEntries(searchParams), headers: req.headers, body });
    const product = /^\/v1\/products\/([^/]+)$/.exec(path);
    if (req.method === "GET" && product) {
      const id = decodeURIComponent(product[1]);
      const known = PRODUCTS[id];
      if (!known) return answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
      return answer(res, 200, { id, name: id, recurring_interval: known.interval, is_archived: false, prices: known.prices });
    }
    if (req.method === "POST" && path === "/v1/checkouts/") {
      polar.checkouts++;
      return answer(res, 201, { id: `chk_${polar.checkouts}`, url: `https://polar.test/checkout/chk_${polar.checkouts}` });
    }
    const subscription = /^\/v1\/subscriptions\/([^/]+)$/.exec(path);
    if (subscription && (req.method === "GET" || req.method === "PATCH")) {
      const id = decodeURIComponent(subscription[1]);
      const held = polar.holds.findIndex((h) => h.method === req.method);
      if (held < 0) return answerSubscription(res, req.method, id, body);
      const [hold] = polar.holds.splice(held, 1);
      hold.arrive();
      return void hold.released.then(() => answerSubscription(res, req.method, id, body));
    }
    if (subscription && req.method === "DELETE") return revokeSubscription(res, decodeURIComponent(subscription[1]));
    const customer = /^\/v1\/customers\/external\/([^/]+)$/.exec(path);
    if (customer && req.method === "DELETE") return deleteCustomer(res, decodeURIComponent(customer[1]));
    if (req.method === "POST" && path === "/v1/customer-sessions/") {
      return answer(res, 201, { token: "polar_cst_test", customer_portal_url: `https://polar.test/portal?customer=${body?.external_customer_id}` });
    }
    answer(res, 404, { error: "ResourceNotFound", detail: "No such endpoint in the stand-in" });
  });
});

// GET or PATCH /v1/subscriptions/{id}, failing as `failures` and `failSeats` ask.
function answerSubscription(res, method, id, body) {
  const fails = method === "GET" ? polar.failures > 0 : typeof body?.seats === "number" && polar.failSeats > 0;
  if (fails) {
    if (method === "GET") {
      polar.failures--;
      return answer(res, 500, { error: "InternalServerError", detail: "The stand-in fails on demand" });
    }
    polar.failSeats--;
    const status = polar.failSeatsStatus;
    return answer(res, status, { error: status < 500 ? "PolarRequestValidationError" : "InternalServerError", detail: "The stand-in fails on demand" });
  }
  const found = polar.subscriptions.get(id);
  if (!found) return answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
  if (method === "GET") return answer(res, 200, found);
  const updated = updateSubscription(found, body);
  polar.subscriptions.set(id, updated);
  return answer(res, 200, updated);
}

// Ends a subscription now, as Polar does: it stays readable as canceled.
function endSubscription(id) {
  const now = new Date().toISOString();
  const ended = { ...polar.subscriptions.get(id), status: "canceled", ended_at: now, modified_at: now };
  polar.subscriptions.set(id, ended);
  return ended;
}

// DELETE /v1/subscriptions/{id} revokes a subscription, once.
function revokeSubscription(res, id) {
  const found = polar.subscriptions.get(id);
  if (!found) return answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
  if (found.ended_at) return answer(res, 403, { error: "AlreadyCanceledSubscription", detail: "Already canceled" });
  return answer(res, 200, endSubscription(id));
}

// DELETE /v1/customers/external/{external_id} ends every live subscription of the customer. The
// stand-in knows a customer by a subscription; anyone else is not found.
function deleteCustomer(res, externalId) {
  if (polar.failCustomers > 0) {
    polar.failCustomers--;
    return answer(res, 500, { error: "InternalServerError", detail: "The stand-in fails on demand" });
  }
  const theirs = [...polar.subscriptions].filter(([, s]) => s.customer?.external_id === externalId);
  if (theirs.length === 0) return answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
  for (const [id, s] of theirs) {
    if (!s.ended_at) endSubscription(id);
    // the customer is gone, so its external ID names nobody any more
    polar.subscriptions.set(id, { ...polar.subscriptions.get(id), customer: { ...s.customer, external_id: null } });
  }
  res.writeHead(204);
  res.end();
}

let listening = false;

// Starts answering on Polar's port; until then, Polar cannot be reached.
export async function startPolar() {
  if (listening) return;
  await new Promise((resolve, reject) => {
    standIn.once("error", reject);
    standIn.listen(POLAR_PORT, "127.0.0.1", resolve);
  });
  listening = true;
}

export async function stopPolar() {
  if (!listening) return;
  listening = false;
  await new Promise((resolve) => standIn.close(resolve));
}

// ---------- webhooks ----------

// Standard Webhooks signs with the base64-decoded key after whsec_; Polar's own SDKs with the
// UTF-8 bytes of the whole secret.
export function signature(id, timestamp, body, form = "standard", secret = SECRET) {
  const key = form === "standard" ? Buffer.from(secret.slice("whsec_".length), "base64") : Buffer.from(secret, "utf8");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

// A delivery of an event. A subscription event first makes its payload Polar's current state, as
// when Polar sends it right after the change; `late` leaves Polar's state as it is, as when a
// delivery arrives after later changes (Polar does not deliver in order, and retries for hours).
export async function deliver({
  type,
  data,
  id = `msg_${randomUUID()}`,
  timestamp = Math.floor(Date.now() / 1000),
  form,
  sign,
  raw,
  headers: extra = {},
  late = false,
}) {
  await startPolar();
  if (!late && typeof type === "string" && type.startsWith("subscription.") && data?.id) polar.subscriptions.set(data.id, data);
  const body = raw ?? JSON.stringify({ type, timestamp: new Date().toISOString(), data });
  const headers = { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(timestamp), ...extra };
  headers["webhook-signature"] = sign ? sign(id, timestamp, body) : signature(id, timestamp, body, form);
  const res = await fetch(`${BASE}/v1/billing/webhook`, { method: "POST", headers, body });
  return { status: res.status, body: await res.json().catch(() => null), id };
}

export async function webhook(type, data, options = {}) {
  const res = await deliver({ type, data, ...options });
  assert.equal(res.status, 200, `${type}: ${JSON.stringify(res.body)}`);
  return res;
}

// ---------- subscriptions ----------

const DAY = 86_400_000;
export const iso = (ms) => new Date(ms).toISOString();
// a billing period that started an hour ago, and the one after it
const PERIOD_START = Date.now() - 3_600_000;
export const PERIOD = { current_period_start: iso(PERIOD_START), current_period_end: iso(PERIOD_START + 30 * DAY) };
export const NEXT_PERIOD = { current_period_start: iso(PERIOD_START + 30 * DAY), current_period_end: iso(PERIOD_START + 60 * DAY) };

// A user's subscription as Polar reports it: active on Plus in the current period, unless `fields`
// say otherwise.
export const subscription = (user, fields = {}) => ({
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

// ---------- the local database ----------

// Runs SQL on the billing server's local database and returns the rows of every statement.
export function d1(command) {
  const res = spawnSync(
    "npx",
    ["wrangler", "d1", "execute", "locodeck", "--local", "--persist-to", STATE, "--json", "--command", command],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return JSON.parse(res.stdout).flatMap((r) => r.results ?? []);
}
export const literal = (value) => (value === null ? "NULL" : typeof value === "number" ? String(value) : `'${String(value).replace(/'/g, "''")}'`);
export const setAccount = (user, columns) =>
  d1(`UPDATE account_plans SET ${Object.entries(columns).map(([k, v]) => `${k} = ${literal(v)}`).join(", ")} WHERE user_id = ${literal(user.id)}`);
