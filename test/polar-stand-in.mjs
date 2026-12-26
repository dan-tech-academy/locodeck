// What the suites that run against the billing test server share (test/billing.test.mjs, test/seats.test.mjs,
// test/account-billing.test.mjs, test/public-pages.test.mjs, test/public-motion.test.mjs): a stand-in for Polar's API, signed webhook
// deliveries, Polar's subscription shape, an account's plan set in the server's local database, and what
// the server logs.
// test/run.mjs starts that server with Polar's API pointed at LOCODECK_TEST_POLAR_PORT and gives it
// the webhook secret in LOCODECK_TEST_POLAR_WEBHOOK_SECRET; the suites run one after the other, each
// serving the stand-in on that port while it runs.
//
// The server keeps product prices for 10 minutes, per isolate and per product, so every suite
// serves the same products, as configured in test/run.mjs: Plus sold per seat ($9 a seat, at least
// one, the owner's), Pro at a fixed $20 plus $9 a seat, both also by the year, and three credit packs.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { d1 } from "./local-d1.mjs";

export const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8789";
// set by test/run.mjs: the billing server's webhook secret
export const SECRET = process.env.LOCODECK_TEST_POLAR_WEBHOOK_SECRET;
// and its log
export const LOG = process.env.LOCODECK_TEST_LOG;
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
  prod_plus_yearly: { interval: "year", prices: [seatBased(7560)] },
  prod_pro_yearly: { interval: "year", prices: [fixed(1, { is_archived: true }), fixed(16800), seatBased(7560)] },
  prod_pack_5k: { interval: null, prices: [fixed(1, { is_archived: true }), fixed(500)] },
  prod_pack_25k: { interval: null, prices: [fixed(2000)] },
  prod_pack_100k: { interval: null, prices: [fixed(6000)] },
};

// ---------- the stand-in ----------

export const polar = {
  // every request: { method, path, query, headers, body }
  requests: [],
  checkouts: 0,
  // the customers made by POST /v1/customers/, by external ID: { id, external_id, email }
  customers: new Map(),
  // the subscriptions GET /v1/subscriptions/:id answers with, by ID: Polar's current state, which a
  // subscription webhook sets unless it plays a late delivery (see deliver), and a PATCH changes
  subscriptions: new Map(),
  // the orders GET /v1/orders/ lists, by ID: Polar's current state, which an order webhook sets as a
  // subscription's does
  orders: new Map(),
  // true while the token has no scope to read orders, which Polar's documentation says is a 403
  ordersForbidden: false,
  // while above 0, a request for a list answers 500, one fewer each time
  failLists: 0,
  // while above 0, GET /v1/subscriptions/:id answers 500, one fewer each time
  failures: 0,
  // the IDs of the subscriptions whose GET answers 500 for as long as they are here
  failing: new Set(),
  // while above 0, a PATCH /v1/subscriptions/:id that sets seats fails, one fewer each time, with
  // failSeatsStatus: 500 leaves unknown whether Polar applied the change, a 4xx is a refusal
  failSeats: 0,
  failSeatsStatus: 500,
  // while above 0, a request about a customer answers failCustomersStatus, one fewer each time
  failCustomers: 0,
  failCustomersStatus: 500,
  // while above 0, DELETE /v1/subscriptions/:id answers 500, one fewer each time
  failRevocations: 0,
  // requests to a subscription or a customer held until a test releases them (see hold)
  holds: [],
  // what the next changes billed at once get, one each: PaymentFailed or PaymentActionRequired for a
  // card that cannot be charged, after which nothing has changed, or null for one that is charged
  declines: [],
  // while above 0, a PATCH /v1/subscriptions/:id or a POST /v1/customers/ makes its change and the
  // answer never comes, one fewer each time
  lostAnswers: 0,
  since(mark) {
    return this.requests.slice(mark);
  },
  // Holds the next request with `method` to a subscription or a customer, or to the one at `path`,
  // until `release()` is called: `arrived` resolves once it has come in, so a test can act while the
  // instance waits on Polar. Release it within a few seconds, before the instance gives up waiting.
  hold(method, path = null) {
    let release;
    let arrive;
    const released = new Promise((resolve) => (release = resolve));
    const arrived = new Promise((resolve) => (arrive = resolve));
    this.holds.push({ method, path, arrive, released });
    return { arrived, release };
  },
};

function answer(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

// PATCH /v1/subscriptions/{id}, as Polar's sandbox answers it. Seats change now, and so does a
// product switch, which keeps them: one to a product paid another way starts a new period, and one
// scheduled before is gone. A switch from the next period waits as a pending update, the last one
// asked for, and leaves modified_at as it was, and so does taking it back; every other change moves it.
function updateSubscription(current, change) {
  const next = { ...current };
  if (change?.pending_update === null) return { ...next, pending_update: null };
  if (typeof change?.product_id === "string") {
    if (change.proration_behavior === "next_period") {
      return { ...next, pending_update: { applies_at: current.current_period_end, product_id: change.product_id } };
    }
    next.product_id = change.product_id;
    next.pending_update = null;
    const { interval } = PRODUCTS[change.product_id];
    if (interval !== current.recurring_interval) Object.assign(next, { recurring_interval: interval, ...periodFrom(new Date().toISOString(), interval) });
  }
  if (typeof change?.seats === "number") next.seats = change.seats;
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
      if (!customers().some((c) => c.id === body?.customer_id)) return refuse(res, "customer_id", "Customer does not exist.");
      polar.checkouts++;
      return answer(res, 201, { id: `chk_${polar.checkouts}`, url: `https://polar.test/checkout/chk_${polar.checkouts}` });
    }
    const answerWhenReleased = (reply) => {
      const held = polar.holds.findIndex((h) => h.method === req.method && (h.path === null || h.path === path));
      if (held < 0) return reply();
      const [hold] = polar.holds.splice(held, 1);
      hold.arrive();
      hold.released.then(reply);
    };
    if (req.method === "GET" && path in LISTS) return answerList(res, LISTS[path], searchParams);
    const subscription = /^\/v1\/subscriptions\/([^/]+)$/.exec(path);
    if (subscription && (req.method === "GET" || req.method === "PATCH")) {
      return answerWhenReleased(() => answerSubscription(res, req.method, decodeURIComponent(subscription[1]), body));
    }
    if (subscription && req.method === "DELETE") {
      return answerWhenReleased(() => revokeSubscription(res, decodeURIComponent(subscription[1])));
    }
    const customer = /^\/v1\/customers\/external\/([^/]+)$/.exec(path);
    if (customer && (req.method === "GET" || req.method === "DELETE")) {
      const answerCustomer = req.method === "GET" ? findCustomer : deleteCustomer;
      return answerWhenReleased(() => answerCustomer(res, decodeURIComponent(customer[1])));
    }
    if (req.method === "POST" && path === "/v1/customers/") return answerWhenReleased(() => createCustomer(res, body));
    if (req.method === "POST" && path === "/v1/customer-sessions/") {
      return answer(res, 201, { token: "polar_cst_test", customer_portal_url: `https://polar.test/portal?customer=${body?.external_customer_id}` });
    }
    answer(res, 404, { error: "ResourceNotFound", detail: "No such endpoint in the stand-in" });
  });
});

// GET or PATCH /v1/subscriptions/{id}, failing as `failures`, `failing` and `failSeats` ask.
function answerSubscription(res, method, id, body) {
  const failing = method === "GET" && polar.failing.has(id);
  const fails = failing || (method === "GET" ? polar.failures > 0 : typeof body?.seats === "number" && polar.failSeats > 0);
  if (fails) {
    if (method === "GET") {
      if (!failing) polar.failures--;
      return answer(res, 500, { error: "InternalServerError", detail: "The stand-in fails on demand" });
    }
    polar.failSeats--;
    const status = polar.failSeatsStatus;
    return answer(res, status, { error: status < 500 ? "PolarRequestValidationError" : "InternalServerError", detail: "The stand-in fails on demand" });
  }
  const found = polar.subscriptions.get(id);
  if (!found) return answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
  if (method === "GET") return answer(res, 200, found);
  // one that is set to end keeps its product
  if (found.cancel_at_period_end && typeof body?.product_id === "string") {
    return answer(res, 403, { error: "AlreadyCanceledSubscription", detail: "This subscription is already canceled or will be at the end of the period." });
  }
  const decline = body?.proration_behavior === "invoice" ? polar.declines.shift() : null;
  if (decline) return answer(res, 402, { error: decline, detail: "The stand-in charges no card on demand" });
  const updated = updateSubscription(found, body);
  polar.subscriptions.set(id, updated);
  return answerUnlessLost(res, 200, updated);
}

// Polar's lists: what each holds, how it is sorted when nothing else is asked for, and the states a
// request may ask for.
const LISTS = {
  "/v1/subscriptions/": {
    all: polar.subscriptions,
    sorting: "-started_at",
    statuses: ["incomplete", "incomplete_expired", "trialing", "active", "past_due", "canceled", "unpaid", "paused", "trial_ended"],
  },
  "/v1/orders/": { all: polar.orders, sorting: "-created_at", statuses: ["draft", "pending", "paid", "refunded", "partially_refunded", "void"] },
};

// GET /v1/subscriptions/ and GET /v1/orders/, as Polar's sandbox answers them: those that match every
// filter (a filter given more than once takes any of its values), sorted as asked, up to `limit` of
// them, which is 10 when it is not given and 100 at most.
function answerList(res, { all, sorting, statuses }, query) {
  if (polar.failLists > 0) {
    polar.failLists--;
    return answer(res, 500, { error: "InternalServerError", detail: "The stand-in fails on demand" });
  }
  if (all === polar.orders && polar.ordersForbidden) {
    return answer(res, 403, { error: "NotPermitted", detail: "The token has no scope to read orders" });
  }
  if (query.getAll("status").some((status) => !statuses.includes(status))) return refuse(res, "status", "Unknown status", "RequestValidationError");
  const matches = (item, field) => !query.has(field) || query.getAll(field).includes(item[field]);
  const [, descending, field] = /^(-?)(\w+)$/.exec(query.get("sorting") ?? sorting);
  const found = [...all.values()]
    .filter((item) => matches(item, "product_id") && matches(item, "status"))
    .sort((a, b) => (Date.parse(a[field]) - Date.parse(b[field])) * (descending ? -1 : 1));
  const limit = Math.min(100, Number(query.get("limit") ?? 10));
  answer(res, 200, { items: found.slice(0, limit), pagination: { total_count: found.length, max_page: Math.ceil(found.length / limit) } });
}

// The answer to a change that was made, unless `lostAnswers` keeps it from coming.
function answerUnlessLost(res, status, body) {
  if (!(polar.lostAnswers > 0)) return answer(res, status, body);
  polar.lostAnswers--;
  res.destroy();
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
  if (polar.failRevocations > 0) {
    polar.failRevocations--;
    return answer(res, 500, { error: "InternalServerError", detail: "The stand-in fails on demand" });
  }
  const found = polar.subscriptions.get(id);
  if (!found) return answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
  if (found.ended_at) return answer(res, 403, { error: "AlreadyCanceledSubscription", detail: "Already canceled" });
  return answer(res, 200, endSubscription(id));
}

// ---------- customers ----------

// The customers made by POST /v1/customers/, and those a test gave a subscription without a checkout.
const customers = () => [
  ...polar.customers.values(),
  ...[...polar.subscriptions.values()].map((s) => s.customer).filter((c) => c?.external_id),
];
const customerOf = (externalId) => customers().find((c) => c.external_id === externalId);

// An address at this domain receives no mail, so Polar takes no customer with it.
export const NO_MAIL_DOMAIN = "no-mail.example.com";

// Polar's refusal of what a request sent: HTTP 422, naming the field.
const refuse = (res, field, msg, error = "PolarRequestValidationError") =>
  answer(res, 422, { error, detail: [{ type: "value_error", loc: ["body", field], msg }] });

function failsCustomer(res) {
  if (!(polar.failCustomers > 0)) return false;
  polar.failCustomers--;
  const status = polar.failCustomersStatus;
  answer(res, status, { error: status < 500 ? "NotPermitted" : "InternalServerError", detail: "The stand-in fails on demand" });
  return true;
}

// Polar has one customer per external ID and one per email address, whatever the case it is written in.
function createCustomer(res, body) {
  if (failsCustomer(res)) return;
  const email = String(body?.email ?? "");
  if (email.toLowerCase().endsWith(`@${NO_MAIL_DOMAIN}`)) {
    return refuse(res, "email", `The domain name ${NO_MAIL_DOMAIN} does not accept email.`, "RequestValidationError");
  }
  if (customerOf(body?.external_id)) return refuse(res, "external_id", "A customer with this external ID already exists.");
  if (customers().some((c) => c.email?.toLowerCase() === email.toLowerCase())) {
    return refuse(res, "email", "A customer with this email address already exists.");
  }
  const customer = { id: `cus_${body?.external_id}`, external_id: body?.external_id, email };
  polar.customers.set(customer.external_id, customer);
  answerUnlessLost(res, 201, customer);
}

function findCustomer(res, externalId) {
  if (failsCustomer(res)) return;
  const found = customerOf(externalId);
  if (!found) return answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
  answer(res, 200, found);
}

// DELETE /v1/customers/external/{external_id} ends every live subscription of the customer, whose
// external ID and email are free again afterwards.
function deleteCustomer(res, externalId) {
  if (failsCustomer(res)) return;
  if (!customerOf(externalId)) return answer(res, 404, { error: "ResourceNotFound", detail: "Not found" });
  const theirs = [...polar.subscriptions].filter(([, s]) => s.customer?.external_id === externalId);
  polar.customers.delete(externalId);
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

// The public pages show the prices that Polar tells the server, which keeps them for ten minutes, and for a minute
// that it did not get them: a suite before this one can have asked while nobody answered.
export async function pricesThere() {
  for (const end = Date.now() + 70_000; Date.now() < end; await new Promise((go) => setTimeout(go, 1000))) {
    const { plans } = await (await fetch(`${BASE}/v1/billing/plans`)).json();
    if (plans.every((plan) => plan.id === "free" || (plan.price && plan.yearly?.price))) return;
  }
  throw new Error("the server has no prices, although the stand-in for Polar answers");
}

// ---------- webhooks ----------

// Standard Webhooks signs with the base64-decoded key after whsec_; Polar's own SDKs with the
// UTF-8 bytes of the whole secret.
export function signature(id, timestamp, body, form = "standard", secret = SECRET) {
  const key = form === "standard" ? Buffer.from(secret.slice("whsec_".length), "base64") : Buffer.from(secret, "utf8");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

// A delivery of an event. One of a subscription or an order first makes its payload Polar's current
// state, as when Polar sends it right after the change; `late` leaves Polar's state as it is, as when a
// delivery arrives after later changes (Polar does not deliver in order, and sends failed ones again).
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
  const states = { subscription: polar.subscriptions, order: polar.orders }[String(type).split(".")[0]];
  if (!late && data?.id) states?.set(data.id, data);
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

// The period from `start` that a month or a year pays for: to the same day, or the last day of a
// shorter month.
export function periodFrom(start, interval) {
  const from = new Date(start);
  const months = interval === "year" ? 12 : 1;
  const lastDay = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months + 1, 0)).getUTCDate();
  const end = new Date(from);
  end.setUTCDate(1);
  end.setUTCMonth(from.getUTCMonth() + months);
  end.setUTCDate(Math.min(from.getUTCDate(), lastDay));
  return { current_period_start: from.toISOString(), current_period_end: end.toISOString() };
}
// a year paid for an hour ago
export const YEAR = periodFrom(PERIOD.current_period_start, "year");

// A user's subscription as Polar reports it: active on Plus in the current period, paid the way its
// product is, and never changed since it started, unless `fields` say otherwise.
export const subscription = (user, fields = {}) => ({
  id: `sub_${user.id}`,
  status: "active",
  product_id: "prod_plus",
  recurring_interval: PRODUCTS[fields.product_id ?? "prod_plus"]?.interval ?? "month",
  ...PERIOD,
  cancel_at_period_end: false,
  ended_at: null,
  created_at: PERIOD.current_period_start,
  started_at: PERIOD.current_period_start,
  modified_at: null,
  pending_update: null,
  customer: { id: `cus_${user.id}`, external_id: user.id },
  metadata: { user_id: user.id },
  ...fields,
});

// A subscription after it renewed: a scheduled switch has applied, the seats stay, and the period
// paid for is the one after the last.
export function renewed(current) {
  const product_id = current.pending_update?.product_id ?? current.product_id;
  const recurring_interval = PRODUCTS[product_id].interval;
  return {
    ...current,
    product_id,
    recurring_interval,
    ...periodFrom(current.current_period_end, recurring_interval),
    pending_update: null,
    modified_at: new Date().toISOString(),
  };
}

// ---------- the local database ----------

export const literal = (value) => (value === null ? "NULL" : typeof value === "number" ? String(value) : `'${String(value).replace(/'/g, "''")}'`);
export const setAccount = (user, columns) =>
  d1(`UPDATE account_plans SET ${Object.entries(columns).map(([k, v]) => `${k} = ${literal(v)}`).join(", ")} WHERE user_id = ${literal(user.id)}`);

// What the server has logged since `mark`, a length of its log, once that holds `text`.
export async function logWith(text, mark = 0) {
  for (let i = 0; i < 100; i++) {
    const log = readFileSync(LOG, "utf8").slice(mark);
    if (log.includes(text)) return log;
    await delay(100);
  }
  assert.fail(`the server's log does not say ${text}`);
}
