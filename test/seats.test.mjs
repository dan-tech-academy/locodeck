// Seats (worker/team.ts, worker/plans.ts, worker/billing.ts) end to end against the billing test
// server, with Polar played by the stand-in in test/polar-stand-in.mjs: Plus is sold per seat, Pro at
// a fixed price plus seats, and the first seat of a subscription is the owner's. Each person on an
// owner's team and each pending invite holds a seat; people beyond the seats are suspended.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { STATE, d1 } from "./local-d1.mjs";
import { BASE, SECRET, literal, polar, setAccount, startPolar, stopPolar, subscription, webhook } from "./polar-stand-in.mjs";

const ORIGIN = new URL(BASE).origin;
const UPGRADE_URL = `${ORIGIN}/#/billing`;
const SKIP = (!STATE || !SECRET) && "needs the billing test server, its database and its webhook secret (run through npm test)";
const RUN = randomBytes(4).toString("hex");
const SUSPENDED_MESSAGE =
  "Your access to this project is paused: its owner's plan has fewer seats than people on the team. Ask the owner to add a seat.";

after(stopPolar);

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
const get = (path, token) => call("GET", path, { token });
const post = (path, body, token, headers) => call("POST", path, { body, token, headers });
const put = (path, body, token) => call("PUT", path, { body, token });
const patch = (path, body, token) => call("PATCH", path, { body, token });
const del = (path, token) => call("DELETE", path, { token });

function expectStatus(res, status, what = "") {
  assert.equal(res.status, status, `${what} ${JSON.stringify(res.body)}`.trim());
  return res.body;
}
function expectError(res, status, code, what = "") {
  expectStatus(res, status, what);
  assert.equal(res.body.error.code, code, what);
  return res.body.error;
}
function expectSeatsLimit(res, details, message) {
  const error = expectError(res, 402, "plan_limit");
  assert.deepEqual(error.details, { limit: "seats", needed: 1, upgrade_url: UPGRADE_URL, ...details });
  assert.match(error.message, message);
}
function expectSuspended(res, what) {
  const error = expectError(res, 403, "seat_suspended", what);
  assert.equal(error.message, SUSPENDED_MESSAGE);
}

async function signUp(email, name) {
  const res = await post("/v1/auth/signup", { email, password: "password123", name });
  expectStatus(res, 201, "sign-up");
  return { id: res.body.user.id, email, name, token: res.body.token };
}
const newUser = (name) => signUp(`seats-${name}-${RUN}@example.com`, name);

async function newProject(user, name, languages = []) {
  const slug = `seats-${name}-${RUN}`;
  expectStatus(await post("/v1/projects", { name: `Seats ${name}`, slug, base_language: "en" }, user.token), 201, "project");
  for (const tag of languages) expectStatus(await post(`/v1/projects/${slug}/languages`, { tag }, user.token), 201, "language");
  return slug;
}

const billing = async (user) => expectStatus(await get("/v1/billing", user.token), 200, "billing");
// the member seats a decrease in flight holds the account to, null when none is
const seatsPending = (user) => d1(`SELECT seats_pending FROM account_plans WHERE user_id = ${literal(user.id)}`)[0].seats_pending;
const team = async (owner) => expectStatus(await get("/v1/team", owner.token), 200, "team");
const invite = (owner, email, slugs) => post("/v1/team/invites", { email, projects: slugs }, owner.token);
const buySeats = (owner, seats) => post("/v1/billing/seats", { seats }, owner.token);
// Writes texts in the base language, creating their keys, as `user`.
const importTexts = (user, slug, data) => post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data }, user.token);

// Accepts an invite as `user`, with the secret of its link (<origin>/#/invites/<id>?t=<secret>).
const accept = (sent, user) => post(`/v1/invites/${sent.id}/accept`, { token: new URLSearchParams(sent.url.split("?")[1]).get("t") }, user.token);

// Invites `user` into `slugs` and accepts the invite as them.
async function join(owner, user, slugs) {
  const sent = expectStatus(await invite(owner, user.email, slugs), 201, "invite");
  expectStatus(await accept(sent, user), 200, "accept");
}

// An owner on Plus whose subscription has `seats` seats, the owner's own included.
async function onPlus(owner, seats, fields = {}) {
  await webhook("subscription.updated", subscription(owner, { seats, ...fields }));
}

test("seat setup: Polar answers", { skip: SKIP }, async () => {
  await startPolar();
  polar.seatsOnSwitch = "keep";
});

test("Free sells no seats: an invite gets 402 seats, and seats cannot be bought", { skip: SKIP }, async () => {
  const owner = await newUser("free");
  const slug = await newProject(owner, "free");
  expectSeatsLimit(
    await invite(owner, `seats-friend-${RUN}@example.com`, [slug]),
    { plan: "free", used: 0, allowed: 0 },
    /^Inviting people needs the Plus or Pro plan: each person on a team holds a seat/,
  );
  assert.deepEqual((await billing(owner)).seats, { allowed: 0, used: 0, purchased: 0, for_sale: false });
  assert.deepEqual((await team(owner)).seats, { allowed: 0, used: 0, enforced: true });
  const mark = polar.requests.length;
  const error = expectError(await buySeats(owner, 1), 409, "conflict");
  assert.match(error.message, /Upgrade first/);
  assert.equal(polar.requests.length, mark, "Polar is not asked");
});

test("plans sold per seat show the price of a seat; the plan's price includes the owner's seat", { skip: SKIP }, async () => {
  const plans = expectStatus(await get("/v1/billing/plans"), 200).plans;
  const month = (amount) => ({ amount, currency: "usd", interval: "month" });
  assert.deepEqual(
    plans.map((p) => [p.id, p.price, p.seat_price]),
    [
      ["free", month(0), null],
      ["plus", month(900), month(900)],
      ["pro", month(2900), month(900)],
    ],
  );
});

test("buying seats sends Polar the count with the owner's seat, billed now; removing seats is credited", { skip: SKIP }, async () => {
  const owner = await newUser("buyer");
  const id = `sub_${owner.id}`;
  await onPlus(owner, 1);
  assert.deepEqual((await billing(owner)).seats, { allowed: 0, used: 0, purchased: 0, for_sale: true });

  let mark = polar.requests.length;
  for (const seats of [-1, 1001, 1.5, "2", null, undefined]) {
    const error = expectError(await buySeats(owner, seats), 400, "validation", JSON.stringify(seats));
    assert.equal(error.details.field, "seats");
  }
  expectError(await buySeats({}, 2), 401, "unauthorized");
  assert.equal(polar.requests.length, mark, "Polar is not asked");

  // the change is decided from the subscription as Polar has it, read first
  const bought = expectStatus(await buySeats(owner, 2), 200);
  assert.deepEqual(bought, { seats: { allowed: 2, used: 0, purchased: 2 } });
  let sent = polar.since(mark);
  assert.deepEqual(
    sent.map((r) => [`${r.method} ${r.path}`, r.body]),
    [
      [`GET /v1/subscriptions/${id}`, null],
      [`PATCH /v1/subscriptions/${id}`, { seats: 3, proration_behavior: "invoice" }],
    ],
  );
  for (const r of sent) assert.equal(r.headers.authorization, "Bearer test-token");
  assert.deepEqual((await billing(owner)).seats, { allowed: 2, used: 0, purchased: 2, for_sale: true });
  assert.deepEqual((await team(owner)).seats, { allowed: 2, used: 0, enforced: true });

  // the same count again changes nothing
  mark = polar.requests.length;
  expectError(await buySeats(owner, 2), 409, "conflict");
  assert.deepEqual(polar.since(mark).map((r) => r.method), ["GET"]);

  // fewer seats are credited on the next invoice
  mark = polar.requests.length;
  assert.deepEqual(expectStatus(await buySeats(owner, 0), 200), { seats: { allowed: 0, used: 0, purchased: 0 } });
  sent = polar.since(mark);
  assert.deepEqual(sent.map((r) => r.body), [null, { seats: 1, proration_behavior: "prorate" }]);
  assert.equal(polar.subscriptions.get(id).seats, 1);
});

test("seats the card cannot be charged for are not added, and the answer says so; with another card they are", { skip: SKIP }, async () => {
  const owner = await newUser("declined");
  const id = `sub_${owner.id}`;
  await onPlus(owner, 3);
  const state = async () => [(await billing(owner)).seats, seatsPending(owner), polar.subscriptions.get(id)];
  const declined = async (seats, error) => {
    const before = await state();
    polar.declines = [error];
    // the answer names no count: one there would say that Polar has another than the one confirmed
    assert.deepEqual(
      expectError(await buySeats(owner, seats), 409, "conflict"),
      { code: "conflict", message: "The card could not be charged, so nothing changed. Choose another card, then try again." },
      error,
    );
    assert.deepEqual(polar.declines, [], "Polar tried the card");
    assert.deepEqual(await state(), before, error);
  };
  await declined(4, "PaymentFailed");
  await declined(4, "PaymentActionRequired");
  assert.deepEqual(expectStatus(await buySeats(owner, 4), 200).seats, { allowed: 4, used: 0, purchased: 4 });

  // the lower count a decrease without an answer holds the account to stays held
  polar.failSeats = 1;
  expectError(await buySeats(owner, 1), 502, "billing_unavailable");
  assert.deepEqual([(await billing(owner)).seats.purchased, seatsPending(owner)], [1, 1]);
  await declined(5, "PaymentActionRequired");
  assert.deepEqual(expectStatus(await buySeats(owner, 5), 200).seats, { allowed: 5, used: 0, purchased: 5 });
});

test("seats cannot go below the people holding them, pending invites included", { skip: SKIP }, async () => {
  const owner = await newUser("holders");
  const slug = await newProject(owner, "holders");
  await onPlus(owner, 3);
  const first = expectStatus(await invite(owner, `seats-holder-a-${RUN}@example.com`, [slug]), 201);
  expectStatus(await invite(owner, `seats-holder-b-${RUN}@example.com`, [slug]), 201);
  expectSeatsLimit(
    await invite(owner, `seats-holder-c-${RUN}@example.com`, [slug]),
    { plan: "plus", used: 2, allowed: 2 },
    /^All 2 seats are in use: each person on the team and each pending invite holds one\. Add a seat on the Plan page or cancel a pending invite\.$/,
  );

  const mark = polar.requests.length;
  const error = expectError(await buySeats(owner, 1), 409, "conflict");
  assert.deepEqual(error.details, { used: 2 });
  assert.equal(polar.requests.length, mark, "Polar is not asked");

  // canceling an invite frees its seat
  expectStatus(await del(`/v1/team/invites/${first.id}`, owner.token), 200);
  assert.deepEqual(expectStatus(await buySeats(owner, 1), 200), { seats: { allowed: 1, used: 1, purchased: 1 } });
  assert.deepEqual((await team(owner)).seats, { allowed: 1, used: 1, enforced: true });
});

test("the seats Polar reports apply: the subscription's seats less the owner's", { skip: SKIP }, async () => {
  const owner = await newUser("reported");
  const seats = async () => (await billing(owner)).seats;
  await onPlus(owner, 5);
  assert.deepEqual(await seats(), { allowed: 4, used: 0, purchased: 4, for_sale: true });
  await onPlus(owner, 1);
  assert.equal((await seats()).purchased, 0);
  await onPlus(owner, 3, { product_id: "prod_pro" });
  assert.deepEqual([(await billing(owner)).plan.id, (await seats()).allowed], ["pro", 2]);
  // a subscription without seats, as a product not sold per seat has, buys none
  await onPlus(owner, null);
  assert.deepEqual(await seats(), { allowed: 0, used: 0, purchased: 0, for_sale: true });
  await onPlus(owner, 3);

  // a subscription set to end sells no seats until it is resumed
  await onPlus(owner, 3, { cancel_at_period_end: true });
  assert.deepEqual(await seats(), { allowed: 2, used: 0, purchased: 2, for_sale: false });
  assert.match(expectError(await buySeats(owner, 3), 409, "conflict").message, /Keep it on the Plan page first/);
  // an ended one has none
  await webhook("subscription.revoked", subscription(owner, { seats: 3, status: "canceled", ended_at: new Date().toISOString() }));
  assert.deepEqual(await seats(), { allowed: 0, used: 0, purchased: 0, for_sale: false });
});

test("with fewer seats than people, those who joined last are suspended until seats return; keep chooses whom", { skip: SKIP }, async () => {
  const owner = await newUser("order");
  const first = await newUser("first");
  const second = await newUser("second");
  const slug = await newProject(owner, "order");
  const project = `/v1/projects/${slug}`;
  await onPlus(owner, 3);
  await join(owner, first, [slug]);
  await join(owner, second, [slug]);
  for (const user of [first, second]) expectStatus(await get(project, user.token), 200, user.name);

  // Polar now reports one member seat: the second person, who joined last, is suspended
  await onPlus(owner, 2);
  expectStatus(await get(project, first.token), 200, "first");
  expectSuspended(await get(project, second.token), "read");
  expectSuspended(await put(`${project}/translations`, { key: "a", language: "en", text: "Hello" }, second.token), "write");
  expectSuspended(await get(`${project}/members`, second.token), "members");
  const listed = expectStatus(await get("/v1/projects", second.token), 200).data;
  assert.deepEqual(listed.map((p) => [p.slug, p.role, p.suspended]), [[slug, "member", true]]);
  let now = await team(owner);
  assert.deepEqual(now.seats, { allowed: 1, used: 2, enforced: true });
  assert.deepEqual(now.members.map((m) => [m.user_id, m.suspended]), [
    [first.id, false],
    [second.id, true],
  ]);
  const people = expectStatus(await get(`${project}/members`, owner.token), 200).data;
  assert.deepEqual(people.map((p) => [p.user_id, p.suspended]), [
    [owner.id, false],
    [first.id, false],
    [second.id, true],
  ]);
  // a suspended member cannot approve a sign-in to the project either
  const started = expectStatus(await post("/v1/auth/device", { project: slug }, undefined, { "cf-connecting-ip": "203.0.113.92" }), 201);
  const code = encodeURIComponent(started.user_code);
  assert.equal(expectStatus(await get(`/v1/auth/device/${code}`, second.token), 200).project, null);
  expectSuspended(await post(`/v1/auth/device/${code}/approve`, undefined, second.token), "approve");

  // keeping the second person suspends the first instead
  const kept = expectStatus(await patch(`/v1/team/members/${second.id}`, { keep: true }, owner.token), 200);
  assert.equal(kept.suspended, false);
  expectStatus(await get(project, second.token), 200, "kept");
  expectSuspended(await get(project, first.token), "first, now last");
  now = await team(owner);
  assert.deepEqual(now.members.map((m) => [m.user_id, m.suspended]), [
    [second.id, false],
    [first.id, true],
  ]);

  // seats come back: everyone works again, nothing was lost
  await onPlus(owner, 3);
  for (const user of [first, second]) expectStatus(await get(project, user.token), 200, user.name);

  // a suspended member can still leave, which frees their seat
  await onPlus(owner, 2);
  expectSuspended(await get(project, first.token), "first");
  expectStatus(await del(`${project}/members/${first.id}`, first.token), 200, "leave");
  now = await team(owner);
  assert.deepEqual([now.seats, now.members.map((m) => [m.user_id, m.suspended])], [{ allowed: 1, used: 1, enforced: true }, [[second.id, false]]]);

  // an invite held its seat, so accepting it works even after seats shrank; the newcomer waits
  await onPlus(owner, 3);
  const third = await newUser("third");
  const held = expectStatus(await invite(owner, third.email, [slug]), 201);
  await onPlus(owner, 2);
  expectStatus(await accept(held, third), 200, "accept");
  expectSuspended(await get(project, third.token), "newcomer");
  expectStatus(await get(project, second.token), 200, "second");
});

test("the end of the subscription suspends every member; the owner keeps working", { skip: SKIP }, async () => {
  const owner = await newUser("ended");
  const member = await newUser("ended-member");
  const slug = await newProject(owner, "ended");
  const project = `/v1/projects/${slug}`;
  await onPlus(owner, 2);
  await join(owner, member, [slug]);
  expectStatus(await get(project, member.token), 200);

  await webhook("subscription.revoked", subscription(owner, { seats: 2, status: "canceled", ended_at: new Date().toISOString() }));
  assert.equal((await billing(owner)).plan.id, "free");
  expectSuspended(await get(project, member.token), "member");
  expectStatus(await importTexts(owner, slug, { a: "Still mine" }), 200, "owner write");
  const now = await team(owner);
  assert.deepEqual([now.seats, now.members.map((m) => m.suspended)], [{ allowed: 0, used: 1, enforced: true }, [true]]);

  // a new subscription with a member seat brings them back
  await webhook("subscription.active", subscription(owner, { id: `sub_again_${owner.id}`, seats: 2 }));
  expectStatus(await get(project, member.token), 200, "back");
});

test("what members write counts against the owner's words and AI credits, never their own", { skip: SKIP }, async (t) => {
  const owner = await newUser("payer");
  const member = await newUser("writer");
  const slug = await newProject(owner, "payer", ["vi"]);
  const project = `/v1/projects/${slug}`;
  await onPlus(owner, 2);
  await join(owner, member, [slug]);
  const words = async (user) => (await billing(user)).usage.words;
  const planCredits = async (user) => (await billing(user)).credits.plan_left;

  expectStatus(await importTexts(member, slug, { "w.a": "one two three" }), 200, "write");
  assert.deepEqual([await words(owner), await words(member)], [3, 0]);

  // the owner's credits pay for machine translation a member asks for
  setAccount(owner, { plan_credits: 0, purchased_credits: 0 });
  const refused = expectError(await post(`${project}/translate`, { language: "vi" }, member.token), 402, "plan_limit");
  assert.deepEqual(refused.details, { limit: "credits", plan: "plus", used: 1000, allowed: 1000, needed: 3, upgrade_url: UPGRADE_URL });
  assert.match(refused.message, /the account that owns this project has 0 left/);
  setAccount(owner, { plan_credits: 50 });
  const translated = await post(`${project}/translate`, { language: "vi" }, member.token);
  t.diagnostic(translated.status === 200 ? "Workers AI answered: checked the credits charged" : "no Workers AI here: checked the refund");
  if (translated.status === 200) {
    assert.equal(await planCredits(owner), 50 - (translated.body.translated ? 3 : 0));
  } else {
    expectError(translated, 502, "mt_unavailable");
    assert.equal(await planCredits(owner), 50);
  }
  assert.deepEqual([await planCredits(member), (await billing(member)).credits.purchased], [100, 0]);

  // the owner's words limit applies to what a member writes: Plus's 100,000, two of them left
  setAccount(owner, { words_used: 100_000 - 2 });
  const full = expectError(await importTexts(member, slug, { "w.b": "four five six" }), 402, "plan_limit");
  const { used, ...limit } = full.details;
  assert.deepEqual(limit, { limit: "words", plan: "plus", allowed: 100_000, needed: 3, upgrade_url: UPGRADE_URL });
  assert.equal(used, await words(owner));
  assert.equal(await words(member), 0);
});

test("an upgrade keeps the seats bought, setting them again when Polar's switch dropped them", { skip: SKIP }, async () => {
  const checkout = (user, product) => post("/v1/billing/checkout", { product }, user.token);
  const owner = await newUser("upgrade");
  const id = `sub_${owner.id}`;
  await onPlus(owner, 3);

  // Polar keeps the seats: the switch alone
  let mark = polar.requests.length;
  assert.deepEqual(expectStatus(await checkout(owner, "pro"), 200), { changed: true, effective: "now" });
  assert.deepEqual(
    polar.since(mark).map((r) => [`${r.method} ${r.path}`, r.body]),
    [
      [`GET /v1/subscriptions/${id}`, null],
      [`PATCH /v1/subscriptions/${id}`, { product_id: "prod_pro", proration_behavior: "invoice" }],
    ],
  );
  await webhook("subscription.updated", polar.subscriptions.get(id));
  let view = await billing(owner);
  assert.deepEqual([view.plan.id, view.seats.purchased], ["pro", 2]);

  // a downgrade waits for the next period and asks nothing about seats
  mark = polar.requests.length;
  assert.deepEqual(expectStatus(await checkout(owner, "plus"), 200), { changed: true, effective: "next_period" });
  assert.deepEqual(polar.since(mark).map((r) => r.body), [{ product_id: "prod_plus", proration_behavior: "next_period" }]);

  // Polar drops the seats to its minimum on a switch: they are set again, billed now
  polar.seatsOnSwitch = "reset";
  try {
    const other = await newUser("upgrade-reset");
    const otherId = `sub_${other.id}`;
    await onPlus(other, 3);
    mark = polar.requests.length;
    assert.deepEqual(expectStatus(await checkout(other, "pro"), 200), { changed: true, effective: "now" });
    assert.deepEqual(
      polar.since(mark).map((r) => [`${r.method} ${r.path}`, r.body]),
      [
        [`GET /v1/subscriptions/${otherId}`, null],
        [`PATCH /v1/subscriptions/${otherId}`, { product_id: "prod_pro", proration_behavior: "invoice" }],
        [`PATCH /v1/subscriptions/${otherId}`, { seats: 3, proration_behavior: "invoice" }],
      ],
    );
    await webhook("subscription.updated", polar.subscriptions.get(otherId));
    view = await billing(other);
    assert.deepEqual([view.plan.id, view.seats.purchased], ["pro", 2]);

    // without member seats there is nothing to keep
    const single = await newUser("upgrade-single");
    await onPlus(single, 1);
    mark = polar.requests.length;
    expectStatus(await checkout(single, "pro"), 200);
    assert.deepEqual(polar.since(mark).map((r) => r.method), ["GET", "PATCH"]);
  } finally {
    polar.seatsOnSwitch = "keep";
  }
});

test("the API keys and webhooks a suspended member created pause until seats return; the owner's keep working", { skip: SKIP }, async () => {
  const { createServer } = await import("node:http");
  const received = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({ path: req.url, key: JSON.parse(body).data?.key });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    const owner = await newUser("paused");
    const member = await newUser("paused-member");
    const slug = await newProject(owner, "paused");
    const project = `/v1/projects/${slug}`;
    await onPlus(owner, 2);
    await join(owner, member, [slug]);
    const url = (name) => `http://127.0.0.1:${server.address().port}/${name}`;
    const memberKey = expectStatus(await post(`${project}/api-keys`, { name: "member-ci", scopes: "read,write" }, member.token), 201, "member key");
    const ownerKey = expectStatus(await post(`${project}/api-keys`, { name: "owner-ci", scopes: "read" }, owner.token), 201, "owner key");
    const hook = async (name, token) =>
      expectStatus(await post(`${project}/webhooks`, { url: url(name), events: ["key.created"] }, token), 201, name).id;
    const memberHook = await hook("member", member.token);
    await hook("owner", owner.token);
    const paused = async (path) =>
      Object.fromEntries(expectStatus(await get(`${project}${path}`, owner.token), 200).data.map((item) => [item.id, item.paused]));
    // Creates a key and returns the webhooks that got its key.created: once the expected ones have
    // it, a moment more for any other delivery of the same event.
    const deliveredTo = async (key, expected) => {
      expectStatus(await post(`${project}/keys`, { key }, owner.token), 201, "key");
      const paths = () => received.filter((r) => r.key === key).map((r) => r.path.slice(1)).sort();
      for (let i = 0; i < 40 && paths().length < expected.length; i++) await sleep(250);
      await sleep(500);
      return paths();
    };
    assert.deepEqual(await deliveredTo("paused.one", ["member", "owner"]), ["member", "owner"]);

    // Polar reports no member seat: the member's key gets what the member gets, their webhook rests
    await onPlus(owner, 1);
    expectSuspended(await get(project, memberKey.key), "the member's key");
    expectSuspended(await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, memberKey.key, { accept: "application/json, text/event-stream" }), "MCP");
    expectStatus(await get(project, ownerKey.key), 200, "the owner's key");
    assert.deepEqual(await paused("/api-keys"), { [memberKey.id]: true, [ownerKey.id]: false });
    assert.deepEqual(Object.values(await paused("/webhooks")).sort(), [false, true]);
    assert.equal((await paused("/webhooks"))[memberHook], true);
    assert.deepEqual(await deliveredTo("paused.two", ["owner"]), ["owner"]);
    const refused = expectError(await post(`${project}/webhooks/${memberHook}/test`, undefined, owner.token), 409, "conflict");
    assert.match(refused.message, /the seat of the person who created it is suspended/);

    // seats return: both work again, and nothing was deleted
    await onPlus(owner, 2);
    expectStatus(await get(project, memberKey.key), 200, "back");
    assert.deepEqual(await paused("/api-keys"), { [memberKey.id]: false, [ownerKey.id]: false });
    assert.deepEqual(await deliveredTo("paused.three", ["member", "owner"]), ["member", "owner"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the API keys members create count against the project's keys on the owner's plan", { skip: SKIP }, async () => {
  const owner = await newUser("key-limit");
  const member = await newUser("key-limit-member");
  const slug = await newProject(owner, "key-limit");
  await onPlus(owner, 2);
  await join(owner, member, [slug]);
  const createKey = (user, n) => post(`/v1/projects/${slug}/api-keys`, { name: `${user.name} ${n}` }, user.token);
  // Plus allows five keys in a project, whoever creates them
  for (const [n, user] of [member, owner, member, owner, member].entries()) expectStatus(await createKey(user, n), 201, `${user.name} ${n}`);
  for (const user of [member, owner]) {
    const refused = expectError(await createKey(user, "more"), 402, "plan_limit", user.name);
    assert.deepEqual(refused.details, { limit: "api_keys", plan: "plus", used: 5, allowed: 5, needed: 1, upgrade_url: UPGRADE_URL });
  }
});

test("Plus without seats bought says so when inviting; invites sent at once take exactly the free seats", { skip: SKIP }, async () => {
  const owner = await newUser("rush");
  const slug = await newProject(owner, "rush");
  await onPlus(owner, 1);
  expectSeatsLimit(
    await invite(owner, `seats-rush-early-${RUN}@example.com`, [slug]),
    { plan: "plus", used: 0, allowed: 0 },
    /^The Plus plan has no seats yet: each person on a team and each pending invite holds one\. Add a seat on the Plan page to invite someone\.$/,
  );

  await onPlus(owner, 4);
  const sent = await Promise.all(Array.from({ length: 7 }, (_, i) => invite(owner, `seats-rush-${i}-${RUN}@example.com`, [slug])));
  assert.deepEqual(sent.map((r) => r.status).sort(), [201, 201, 201, 402, 402, 402, 402]);
  for (const refused of sent.filter((r) => r.status === 402)) assert.equal(refused.body.error.details.limit, "seats");
  assert.deepEqual((await team(owner)).seats, { allowed: 3, used: 3, enforced: true });
});

test("seats follow the subscription as Polar has it now; lowering them is undone only when Polar refuses it", { skip: SKIP }, async () => {
  const owner = await newUser("live");
  const id = `sub_${owner.id}`;
  await onPlus(owner, 3);
  const purchased = async () => (await billing(owner)).seats.purchased;

  // seats changed in Polar's portal, whose webhook has not come yet: the change starts from them
  polar.subscriptions.set(id, { ...polar.subscriptions.get(id), seats: 5, modified_at: new Date().toISOString() });
  let mark = polar.requests.length;
  assert.match(expectError(await buySeats(owner, 4), 409, "conflict").message, /already has 4 seats/);
  assert.deepEqual(polar.since(mark).map((r) => r.method), ["GET"]);
  assert.equal(await purchased(), 4, "the state read applies");

  // Polar cannot be read: 502, and nothing is asked or stored
  polar.failures = 1;
  mark = polar.requests.length;
  expectError(await buySeats(owner, 6), 502, "billing_unavailable");
  assert.deepEqual(polar.since(mark).map((r) => r.method), ["GET"]);
  assert.equal(await purchased(), 4);

  // Polar fails to add seats: 502, and the seats stay
  polar.failSeats = 1;
  expectError(await buySeats(owner, 6), 502, "billing_unavailable");
  assert.deepEqual([await purchased(), polar.subscriptions.get(id).seats], [4, 5]);

  try {
    // Polar refuses fewer seats (HTTP 4xx), which were stored first: they come back
    for (const status of [422, 402]) {
      polar.failSeats = 1;
      polar.failSeatsStatus = status;
      mark = polar.requests.length;
      expectError(await buySeats(owner, 1), 502, "billing_unavailable");
      assert.deepEqual(polar.since(mark).map((r) => [r.method, r.body?.seats ?? null]), [["GET", null], ["PATCH", 2]]);
      assert.deepEqual([await purchased(), polar.subscriptions.get(id).seats], [4, 5]);
      assert.equal(seatsPending(owner), null, "the refused decrease holds nothing");
    }

    // Polar's answer leaves unknown whether it lowered them (HTTP 5xx): the lower count stays, the
    // stricter one for invites, until Polar reports a newer state or the hold ends
    polar.failSeats = 1;
    polar.failSeatsStatus = 500;
    mark = polar.requests.length;
    expectError(await buySeats(owner, 2), 502, "billing_unavailable");
    assert.deepEqual(polar.since(mark).map((r) => [r.method, r.body?.seats ?? null]), [["GET", null], ["PATCH", 3]]);
    assert.deepEqual([await purchased(), polar.subscriptions.get(id).seats], [2, 5]);
  } finally {
    polar.failSeats = 0;
    polar.failSeatsStatus = 500;
  }
  // the next change starts from the subscription as Polar has it
  mark = polar.requests.length;
  assert.deepEqual(expectStatus(await buySeats(owner, 1), 200).seats, { allowed: 1, used: 0, purchased: 1 });
  assert.deepEqual(polar.since(mark).map((r) => [r.method, r.body?.seats ?? null]), [["GET", null], ["PATCH", 2]]);
});

test("a seat change confirmed from a count Polar no longer has is refused with Polar's count, and goes through confirmed from it", { skip: SKIP }, async () => {
  const owner = await newUser("expected");
  const id = `sub_${owner.id}`;
  const change = (body) => post("/v1/billing/seats", body, owner.token);
  // seats changed in Polar's portal, whose webhook has not come yet
  const changedInPortal = (seats) =>
    polar.subscriptions.set(id, { ...polar.subscriptions.get(id), seats, modified_at: new Date().toISOString() });
  // Refused: Polar is only read, and the account shows the member seats Polar has.
  async function refused(body, purchased) {
    const mark = polar.requests.length;
    const error = expectError(await change(body), 409, "conflict", JSON.stringify(body));
    assert.deepEqual(error.details, { purchased });
    assert.equal(
      error.message,
      `The subscription has ${purchased} seats in Polar for the people you invite, not the count this change was confirmed from. Check the count and confirm again.`,
    );
    assert.deepEqual(polar.since(mark).map((r) => `${r.method} ${r.path}`), [`GET /v1/subscriptions/${id}`], "nothing is sent to Polar");
    assert.deepEqual((await billing(owner)).seats, { allowed: purchased, used: 0, purchased, for_sale: true });
  }
  // Goes through: Polar is read, then sent the seats with the owner's, billed as `proration` says.
  async function changed(body, proration) {
    const mark = polar.requests.length;
    const seats = body.seats;
    assert.deepEqual(expectStatus(await change(body), 200, JSON.stringify(body)).seats, { allowed: seats, used: 0, purchased: seats });
    assert.deepEqual(
      polar.since(mark).map((r) => [r.method, r.body]),
      [
        ["GET", null],
        ["PATCH", { seats: seats + 1, proration_behavior: proration }],
      ],
    );
    assert.equal(polar.subscriptions.get(id).seats, seats + 1);
  }

  await onPlus(owner, 6);
  const mark = polar.requests.length;
  for (const expected of [-1, 2 ** 53, 2.5, "5", null, true]) {
    const error = expectError(await change({ seats: 4, expected }), 400, "validation", JSON.stringify(expected));
    assert.equal(error.details.field, "expected");
  }
  assert.equal(polar.requests.length, mark, "Polar is not asked");

  // "Remove 1 seat" confirmed from 5 while Polar has 2: 2 added seats are not billed
  changedInPortal(3);
  await refused({ seats: 4, expected: 5 }, 2);
  // "Add 1 seat" confirmed from 5 while Polar has 2: 4 added seats are not billed
  await onPlus(owner, 6);
  changedInPortal(3);
  await refused({ seats: 6, expected: 5 }, 2);
  // "Remove 1 seat" confirmed from 5 while Polar has 6: the stored count is not lowered to 4
  await onPlus(owner, 6);
  changedInPortal(7);
  await refused({ seats: 4, expected: 5 }, 6);

  // confirmed again from the count Polar has: seats added are billed now, seats removed credited
  await changed({ seats: 7, expected: 6 }, "invoice");
  // what counts is Polar's count, not the stored one, which waits on the webhook
  changedInPortal(4);
  await changed({ seats: 1, expected: 3 }, "prorate");
  // without expected, the change starts from whatever count Polar has, as before
  changedInPortal(6);
  await changed({ seats: 3 }, "prorate");
  changedInPortal(2);
  await changed({ seats: 3 }, "invoice");

  // seats set in the portal above the 1,000 a change can ask for: the owner can still come down,
  // confirmed from the count Polar has, and a stale confirmation is still refused
  changedInPortal(1002);
  await refused({ seats: 1000, expected: 1005 }, 1001);
  await changed({ seats: 1000, expected: 1001 }, "prorate");
});

test("lowering seats counts the people holding them in the same statement as it stores the new count", { skip: SKIP }, async () => {
  const owner = await newUser("lower");
  const slug = await newProject(owner, "lower");
  const id = `sub_${owner.id}`;
  await onPlus(owner, 3);

  // an invite sent while the instance reads Polar takes a seat: lowering to none is refused, and
  // Polar is not asked to change anything
  let held = polar.hold("GET");
  let mark = polar.requests.length;
  const lowering = buySeats(owner, 0);
  await held.arrived;
  expectStatus(await invite(owner, `seats-lower-a-${RUN}@example.com`, [slug]), 201, "invite meanwhile");
  held.release();
  const refused = expectError(await lowering, 409, "conflict");
  assert.deepEqual(refused.details, { used: 1 });
  assert.deepEqual(polar.since(mark).map((r) => r.method), ["GET"]);
  assert.deepEqual([(await billing(owner)).seats.purchased, polar.subscriptions.get(id).seats], [2, 3]);

  // once the lower count is stored, an invite sent while Polar is asked finds no seat for it
  held = polar.hold("PATCH");
  const lowered = buySeats(owner, 1);
  await held.arrived;
  expectSeatsLimit(await invite(owner, `seats-lower-b-${RUN}@example.com`, [slug]), { plan: "plus", used: 1, allowed: 1 }, /^All 1 seat is in use/);
  held.release();
  assert.deepEqual(expectStatus(await lowered, 200).seats, { allowed: 1, used: 1, purchased: 1 });
  assert.equal(polar.subscriptions.get(id).seats, 2);
});

test("a state Polar reported before a seat decrease does not put the previous count back while Polar applies it", { skip: SKIP }, async () => {
  const owner = await newUser("hold");
  const slug = await newProject(owner, "hold");
  const id = `sub_${owner.id}`;
  await onPlus(owner, 4);

  // while Polar is asked for fewer seats, a webhook delivered meanwhile reads the subscription as it
  // was: the previous count does not come back, so an invite finds only the seat that stays
  const held = polar.hold("PATCH");
  const lowering = buySeats(owner, 1);
  await held.arrived;
  await webhook("subscription.updated", polar.subscriptions.get(id));
  assert.deepEqual([(await billing(owner)).seats.purchased, seatsPending(owner)], [1, 1], "held to the decrease");
  expectStatus(await invite(owner, `seats-hold-a-${RUN}@example.com`, [slug]), 201, "the seat that stays");
  expectSeatsLimit(await invite(owner, `seats-hold-b-${RUN}@example.com`, [slug]), { plan: "plus", used: 1, allowed: 1 }, /^All 1 seat is in use/);
  held.release();
  assert.deepEqual(expectStatus(await lowering, 200).seats, { allowed: 1, used: 1, purchased: 1 });
  // Polar's answer is newer than the state the decrease started from, so the hold ends with it
  assert.equal(seatsPending(owner), null);
  // and seats changed in the portal afterwards apply as they are
  polar.subscriptions.set(id, { ...polar.subscriptions.get(id), seats: 5, modified_at: new Date().toISOString() });
  await webhook("subscription.updated", polar.subscriptions.get(id));
  assert.equal((await billing(owner)).seats.purchased, 4);
});

test("a seat decrease Polar did not answer holds the lower count until Polar reports a newer state; after 2 minutes Polar's state settles it", { skip: SKIP }, async () => {
  const owner = await newUser("unanswered");
  const slug = await newProject(owner, "unanswered");
  const id = `sub_${owner.id}`;
  await onPlus(owner, 4);
  const state = async () => [(await billing(owner)).seats.purchased, seatsPending(owner)];
  const expire = () => setAccount(owner, { seats_pending_at: new Date(Date.now() - 3 * 60_000).toISOString() });
  // the hourly task, and whether it read this subscription from Polar
  async function hourly() {
    const mark = polar.requests.length;
    assert.equal((await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`)).status, 200);
    return polar.since(mark).some((r) => r.method === "GET" && r.path === `/v1/subscriptions/${id}`);
  }
  // a decrease whose answer is lost (HTTP 5xx), which Polar did not apply
  async function unanswered(seats) {
    polar.failSeats = 1;
    polar.failSeatsStatus = 500;
    try {
      expectError(await buySeats(owner, seats), 502, "billing_unavailable");
    } finally {
      polar.failSeats = 0;
    }
  }

  await unanswered(1);
  assert.deepEqual(await state(), [1, 1]);
  assert.equal(polar.subscriptions.get(id).seats, 4, "Polar kept its seats");
  // a webhook reads the subscription as Polar has it, no newer than the state the decrease started from
  await webhook("subscription.updated", polar.subscriptions.get(id));
  assert.deepEqual(await state(), [1, 1], "held");
  expectStatus(await invite(owner, `seats-unanswered-a-${RUN}@example.com`, [slug]), 201, "the seat that stays");
  const second = `seats-unanswered-b-${RUN}@example.com`;
  expectSeatsLimit(await invite(owner, second, [slug]), { plan: "plus", used: 1, allowed: 1 }, /^All 1 seat is in use/);
  // the hourly task leaves a hold that has not ended
  assert.equal(await hourly(), false, "Polar is not asked");
  assert.deepEqual(await state(), [1, 1]);
  // Once the hold has lasted 2 minutes with no other word from Polar, the hourly task reads the
  // subscription, which says the decrease never applied: the seats Polar still bills come back.
  expire();
  assert.equal(await hourly(), true, "Polar is asked");
  assert.deepEqual(await state(), [3, null], "settled by the hourly task");
  expectStatus(await invite(owner, second, [slug]), 201, "a seat Polar bills for");

  // a state Polar reports after the hold has ended settles it as well
  await unanswered(2);
  await webhook("subscription.updated", polar.subscriptions.get(id));
  assert.deepEqual(await state(), [2, 2], "held");
  expire();
  await webhook("subscription.updated", polar.subscriptions.get(id));
  assert.deepEqual(await state(), [3, null], "settled by a webhook");

  // a newer state ends the hold at once: here seats changed in the portal
  await unanswered(2);
  assert.deepEqual(await state(), [2, 2]);
  polar.subscriptions.set(id, { ...polar.subscriptions.get(id), seats: 6, modified_at: new Date().toISOString() });
  await webhook("subscription.updated", polar.subscriptions.get(id));
  assert.deepEqual(await state(), [5, null], "a newer state");

  // so does the end of the subscription
  await unanswered(2);
  assert.deepEqual(await state(), [2, 2]);
  await webhook("subscription.revoked", subscription(owner, { seats: 6, status: "canceled", ended_at: new Date().toISOString() }));
  assert.deepEqual(await state(), [0, null], "ended");
});

test("a seat change confirmed for another plan, or another way to pay it, is refused before anything is billed", { skip: SKIP }, async () => {
  const owner = await newUser("confirmed-for");
  const id = `sub_${owner.id}`;
  const change = (body) => post("/v1/billing/seats", body, owner.token);
  await onPlus(owner, 3);
  let mark = polar.requests.length;
  for (const [field, values] of [["plan", ["free", "", 1, null]], ["interval", ["week", "", 12, null]]]) {
    for (const value of values) {
      const error = expectError(await change({ seats: 3, [field]: value }), 400, "validation", `${field}: ${JSON.stringify(value)}`);
      assert.equal(error.details.field, field);
    }
  }
  assert.equal(polar.requests.length, mark, "Polar is not asked");

  // the page shows Plus by the month, and the plan has changed since, before its webhook came
  const page = { seats: 3, expected: 2, plan: "plus", interval: "month" };
  for (const [product_id, now, name] of [
    ["prod_plus_yearly", { plan: "plus", interval: "year" }, "Plus, paid by the year"],
    ["prod_pro", { plan: "pro", interval: "month" }, "Pro, paid by the month"],
  ]) {
    polar.subscriptions.set(id, subscription(owner, { product_id, seats: 3, modified_at: new Date().toISOString() }));
    mark = polar.requests.length;
    const error = expectError(await change(page), 409, "conflict", product_id);
    assert.deepEqual(error.details, { ...now, purchased: 2 });
    assert.equal(error.message, `The subscription is now ${name}, not what this change was confirmed for. Check the price and confirm again.`);
    assert.deepEqual(polar.since(mark).map((r) => r.method), ["GET"], "nothing is sent to Polar");
    // the account shows what the change can be confirmed for
    const { plan, seats } = await billing(owner);
    assert.deepEqual([plan.id, plan.interval, seats.purchased], [now.plan, now.interval, 2]);
  }
  mark = polar.requests.length;
  assert.deepEqual(expectStatus(await change({ ...page, plan: "pro" }), 200).seats, { allowed: 3, used: 0, purchased: 3 });
  assert.deepEqual(polar.since(mark).map((r) => [r.method, r.body?.seats ?? null]), [["GET", null], ["PATCH", 4]]);
});

test("a seat decrease holds against a state with the same modified_at; a refusal after it, or another subscription, ends the hold", { skip: SKIP }, async () => {
  const owner = await newUser("hold-version");
  const id = `sub_${owner.id}`;
  // a subscription Polar has changed before, so its states carry modified_at
  await onPlus(owner, 4, { modified_at: new Date(Date.now() - 60_000).toISOString() });
  const state = async () => [(await billing(owner)).seats.purchased, seatsPending(owner)];

  // a webhook delivered while Polar is asked reads the subscription at the same modified_at: held
  const held = polar.hold("PATCH");
  const lowering = buySeats(owner, 1);
  await held.arrived;
  await webhook("subscription.updated", polar.subscriptions.get(id));
  assert.deepEqual(await state(), [1, 1], "held to the decrease");
  // Polar then refuses the change (HTTP 4xx): the count stored before comes back
  polar.failSeats = 1;
  polar.failSeatsStatus = 422;
  try {
    held.release();
    expectError(await lowering, 502, "billing_unavailable");
  } finally {
    polar.failSeats = 0;
    polar.failSeatsStatus = 500;
  }
  assert.deepEqual(await state(), [3, null], "refused");
  assert.equal(polar.subscriptions.get(id).seats, 4);

  // a decrease whose answer is lost holds until Polar reports a newer state of this subscription;
  // a state of another subscription is not one the decrease started from, and applies as it is
  polar.failSeats = 1;
  try {
    expectError(await buySeats(owner, 1), 502, "billing_unavailable");
  } finally {
    polar.failSeats = 0;
  }
  await webhook("subscription.updated", polar.subscriptions.get(id));
  assert.deepEqual(await state(), [1, 1], "held");
  await webhook("subscription.active", subscription(owner, { id: `sub_next_${owner.id}`, seats: 3 }));
  assert.deepEqual(await state(), [2, null], "another subscription");
});

test("the hourly task's read of Polar does not apply once a newer state has settled the hold it was for", { skip: SKIP }, async () => {
  const owner = await newUser("hold-overtaken");
  const id = `sub_${owner.id}`;
  // a subscription that has never changed: its states carry no modified_at
  await onPlus(owner, 4);
  const state = async () => [(await billing(owner)).seats.purchased, seatsPending(owner)];
  polar.failSeats = 1;
  try {
    expectError(await buySeats(owner, 1), 502, "billing_unavailable");
  } finally {
    polar.failSeats = 0;
  }
  assert.deepEqual(await state(), [1, 1]);
  setAccount(owner, { seats_pending_at: new Date(Date.now() - 3 * 60_000).toISOString() });
  const before = polar.subscriptions.get(id);

  // the hourly task reads the subscription as it was, and its answer is slow to come
  const held = polar.hold("GET");
  const hourly = fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`);
  await held.arrived;
  // meanwhile Polar lowers the seats and the webhook for that settles the hold
  const lowered = { ...before, seats: 2, modified_at: new Date().toISOString() };
  polar.subscriptions.set(id, lowered);
  await webhook("subscription.updated", lowered);
  assert.deepEqual(await state(), [1, null], "settled by the newer state");
  // the hourly task's answer is the state from before it, which must not put 3 seats back
  polar.subscriptions.set(id, before);
  try {
    held.release();
    assert.equal((await hourly).status, 200);
  } finally {
    polar.subscriptions.set(id, lowered);
  }
  assert.deepEqual(await state(), [1, null], "the overtaken read changes nothing");
});

test("an upgrade keeps the seats Polar has just before the switch, and says so when it cannot", { skip: SKIP }, async () => {
  const checkout = (user) => post("/v1/billing/checkout", { product: "pro" }, user.token);
  polar.seatsOnSwitch = "reset";
  try {
    // seats added in Polar's portal, whose webhook has not come yet, are the ones kept
    const owner = await newUser("upgrade-live");
    const id = `sub_${owner.id}`;
    await onPlus(owner, 3);
    polar.subscriptions.set(id, { ...polar.subscriptions.get(id), seats: 4, modified_at: new Date().toISOString() });
    const mark = polar.requests.length;
    assert.deepEqual(expectStatus(await checkout(owner), 200), { changed: true, effective: "now" });
    assert.deepEqual(
      polar.since(mark).map((r) => [r.method, r.body]),
      [
        ["GET", null],
        ["PATCH", { product_id: "prod_pro", proration_behavior: "invoice" }],
        ["PATCH", { seats: 4, proration_behavior: "invoice" }],
      ],
    );

    // the switch happened, but setting the seats again failed: 502 says so, also when it is the card
    // that could not be charged a second time
    for (const [name, failure] of [["upgrade-fails", { failSeats: 1 }], ["upgrade-declined", { declines: [null, "PaymentFailed"] }]]) {
      const other = await newUser(name);
      await onPlus(other, 3);
      Object.assign(polar, failure);
      const failed = expectError(await checkout(other), 502, "billing_unavailable");
      assert.equal(failed.message, "The plan changed, but Polar did not keep the subscription's 2 member seats. Set them again on the Plan page.");
      assert.deepEqual([polar.subscriptions.get(`sub_${other.id}`).product_id, polar.subscriptions.get(`sub_${other.id}`).seats], ["prod_pro", 1]);
    }
  } finally {
    Object.assign(polar, { seatsOnSwitch: "keep", failSeats: 0, declines: [] });
  }
});

test("an upgrade is decided again from the subscription as Polar has it now, before anything is billed", { skip: SKIP }, async () => {
  const checkout = (user) => post("/v1/billing/checkout", { product: "pro" }, user.token);
  const owner = await newUser("upgrade-recheck");
  const id = `sub_${owner.id}`;
  // a change made in Polar's portal, whose webhook has not come yet
  const changedInPortal = (fields) =>
    polar.subscriptions.set(id, { ...polar.subscriptions.get(id), ...fields, modified_at: new Date().toISOString() });
  // taken back there, which is a change as well
  const takenBack = () => onPlus(owner, 3, { modified_at: new Date().toISOString() });

  // set to end: 409, and the plan is not switched
  await onPlus(owner, 3);
  changedInPortal({ cancel_at_period_end: true });
  let mark = polar.requests.length;
  assert.match(expectError(await checkout(owner), 409, "conflict").message, /^The subscription ends at the end of this period\. Keep it on the Plan page first/);
  assert.deepEqual(polar.since(mark).map((r) => `${r.method} ${r.path}`), [`GET /v1/subscriptions/${id}`]);
  assert.equal((await billing(owner)).subscription.cancel_at_period_end, true, "the state read applies");
  assert.equal(polar.subscriptions.get(id).product_id, "prod_plus");

  // switched to Pro already: 409
  await takenBack();
  changedInPortal({ product_id: "prod_pro" });
  mark = polar.requests.length;
  assert.equal(expectError(await checkout(owner), 409, "conflict").message, "This account is already on Pro, paid by the month.");
  assert.deepEqual(polar.since(mark).map((r) => r.method), ["GET"]);

  // ended: there is nothing to switch, so Pro is bought with a checkout, as once the webhook came
  await takenBack();
  changedInPortal({ status: "canceled", ended_at: new Date().toISOString() });
  mark = polar.requests.length;
  assert.match(expectStatus(await checkout(owner), 200).url, /^https:\/\/polar\.test\/checkout\//);
  assert.deepEqual(
    polar.since(mark).map((r) => `${r.method} ${r.path}`),
    [`GET /v1/subscriptions/${id}`, `GET /v1/customers/external/${owner.id}`, "POST /v1/checkouts/"],
  );
  assert.equal((await billing(owner)).plan.id, "free");
});
