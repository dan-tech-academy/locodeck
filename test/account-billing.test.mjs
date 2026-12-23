// Deleting an account on an instance that sells plans (worker/account.ts, worker/billing.ts), end to
// end against the billing test server, with Polar played by the stand-in in test/polar-stand-in.mjs.
// That server sends no email, so password reset and login codes are off there, and people without a
// password have only GitHub to come in with (test/providers-stand-in.mjs).
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { STATE, d1 } from "./local-d1.mjs";
import { codeFor, githubPerson, newVerifier, serveProviders } from "./providers-stand-in.mjs";
import { BASE, LOG, SECRET, deliver, logWith, polar, startPolar, stopPolar, subscription, webhook } from "./polar-stand-in.mjs";

const SKIP = (!STATE || !SECRET || !LOG) && "needs the billing test server, its database, its webhook secret and its log (run through npm test)";
const RUN = randomBytes(4).toString("hex");
const PASSWORD = "password123";

async function call(method, path, { token, body, signal } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    signal,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const deleteAccount = (user) => call("DELETE", "/v1/me", { token: user.token, body: { password: PASSWORD } });

async function newUser(name) {
  const email = `account-billing-${name}-${RUN}@example.com`;
  const res = await call("POST", "/v1/auth/signup", { body: { email, password: PASSWORD, name } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { id: res.body.user.id, email, token: res.body.token };
}

const signedIn = async (user) => (await call("GET", "/v1/me", { token: user.token })).status === 200;
const rowsOf = (user) =>
  d1(`SELECT (SELECT COUNT(*) FROM users WHERE id = '${user.id}') AS users, (SELECT COUNT(*) FROM account_plans WHERE user_id = '${user.id}') AS plans,
    (SELECT COUNT(*) FROM credit_grants WHERE user_id = '${user.id}') AS credits, (SELECT COUNT(*) FROM deleted_accounts WHERE id = '${user.id}') AS deleted`)[0];
// what the instance asked Polar to delete since `mark`
const deletions = (mark) => polar.since(mark).filter((r) => r.method === "DELETE").map((r) => `${r.path}${r.query.anonymize ? `?anonymize=${r.query.anonymize}` : ""}`);
const customer = (user) => `/v1/customers/external/${user.id}?anonymize=true`;
const revocation = (id) => `/v1/subscriptions/${id}`;

let stopProviders;
before(async () => {
  if (SKIP) return;
  await startPolar();
  stopProviders = await serveProviders();
});
after(async () => {
  await stopPolar();
  await stopProviders?.();
});

// What the page sends once `person` came back from GitHub.
function fromGithub(person) {
  const verifier = newVerifier();
  return { code: codeFor("github", person, { verifier, redirectUri: `${new URL(BASE).origin}/v1/auth/providers/github/callback` }), code_verifier: verifier };
}
async function newGithubUser(name) {
  const person = githubPerson(`${name}-${RUN}`, `account-billing-${name}-${RUN}@example.com`);
  const res = await call("POST", "/v1/auth/providers/github", { body: fromGithub(person) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.created, true);
  return { person, id: res.body.user.id, token: res.body.token };
}

test("this instance says who runs it, and that it sends no email", { skip: SKIP }, async () => {
  const config = await call("GET", "/v1/auth/config");
  assert.deepEqual(config.body.providers.map((p) => [p.id, p.name]), [["github", "GitHub"]]);
  delete config.body.providers;
  assert.deepEqual(config.body, {
    turnstile_site_key: null,
    billing: true,
    password_reset: false,
    email_code: false,
    site: { operator: "Ana Example", contact: "hello@locodeck.example.com", country: null },
  });
  for (const path of ["/v1/auth/password/forgot", "/v1/auth/code"]) {
    const refused = await call("POST", path, { body: { email: `account-billing-nobody-${RUN}@example.com` } });
    assert.equal(refused.status, 503, path);
    assert.equal(refused.body.error.code, "email_unavailable", path);
  }
});

test("an account made with GitHub starts on Free, keeps its only way in, and is deleted with it", { skip: SKIP }, async () => {
  const user = await newGithubUser("octo");
  assert.deepEqual(rowsOf(user), { users: 1, plans: 1, credits: 0, deleted: 0 });
  assert.equal((await call("GET", "/v1/billing", { token: user.token })).body.plan.id, "free");

  const last = await call("DELETE", "/v1/auth/methods/github", { token: user.token });
  assert.equal(last.status, 409);
  assert.equal(last.body.error.code, "last_method");

  const remove = (body) => call("DELETE", "/v1/me", { token: user.token, body });
  // it has no password, and an empty one is none
  for (const password of [PASSWORD, ""]) assert.notEqual((await remove({ password })).status, 200);
  const stranger = await remove({ provider: "github", ...fromGithub(githubPerson(`else-${RUN}`, `account-billing-else-${RUN}@example.com`)) });
  assert.equal(stranger.status, 403);
  assert.equal(stranger.body.error.details.field, "provider");
  assert.equal(await signedIn(user), true);

  const mark = polar.requests.length;
  assert.equal((await remove({ provider: "github", ...fromGithub(user.person) })).status, 200);
  assert.deepEqual(deletions(mark), [customer(user), customer(user)]);
  assert.deepEqual(rowsOf(user), { users: 0, plans: 0, credits: 0, deleted: 1 });
  assert.equal(d1(`SELECT COUNT(*) AS n FROM identities WHERE user_id = '${user.id}'`)[0].n, 0);
  // the same GitHub account can start over, with nothing
  const again = await call("POST", "/v1/auth/providers/github", { body: fromGithub(user.person) });
  assert.equal(again.body.created, true);
  assert.notEqual(again.body.user.id, user.id);
});

test("the addresses people type for the public pages lead to them", { skip: SKIP }, async () => {
  for (const page of ["/pricing", "/terms", "/privacy"]) {
    const res = await fetch(`${BASE}${page}`, { redirect: "manual" });
    assert.deepEqual([res.status, res.headers.get("location")], [302, `/#${page}`], page);
  }
});

test("deleting an account with a live subscription ends it in Polar, with the customer's details", { skip: SKIP }, async () => {
  const user = await newUser("payer");
  await webhook("subscription.active", subscription(user, { seats: 3 }));
  await webhook("order.paid", { id: `ord_${user.id}`, product_id: "prod_pack_5k", customer: { external_id: user.id }, metadata: {} });
  assert.deepEqual(rowsOf(user), { users: 1, plans: 1, credits: 1, deleted: 0 });

  // while Polar cannot end the subscription, the account stays, so nobody pays for one that is gone,
  // and so does its plan
  for (const [failure, asked] of [["failures", []], ["failCustomers", [customer(user)]]]) {
    polar[failure] = 1;
    const mark = polar.requests.length;
    const failed = await deleteAccount(user);
    assert.equal(failed.status, 502, JSON.stringify(failed.body));
    assert.equal(failed.body.error.code, "billing_unavailable");
    assert.deepEqual(deletions(mark), asked);
    assert.equal(polar.subscriptions.get(`sub_${user.id}`).status, "active");
    assert.equal(await signedIn(user), true);
    assert.deepEqual(rowsOf(user), { users: 1, plans: 1, credits: 1, deleted: 0 });
  }

  // Polar ends the subscription with its customer, in one call: a second one could fail with the plan
  // gone already. The customer is deleted once more when the account is gone, for a checkout begun meanwhile.
  let mark = polar.requests.length;
  polar.failRevocations = 1;
  assert.deepEqual(await deleteAccount(user), { status: 200, body: { ok: true } });
  polar.failRevocations = 0;
  assert.deepEqual(deletions(mark), [customer(user), customer(user)]);
  assert.equal(polar.subscriptions.get(`sub_${user.id}`).status, "canceled");
  assert.equal(await signedIn(user), false);
  assert.deepEqual(rowsOf(user), { users: 0, plans: 0, credits: 0, deleted: 1 });

  // the webhooks Polar sends about it change nothing
  mark = polar.requests.length;
  for (const type of ["subscription.canceled", "subscription.revoked"]) {
    await webhook(type, polar.subscriptions.get(`sub_${user.id}`));
  }
  assert.deepEqual(deletions(mark), []);
  assert.deepEqual(rowsOf(user), { users: 0, plans: 0, credits: 0, deleted: 1 });
});

test("a subscription ends with the account also when Polar has its customer without the account's id", { skip: SKIP }, async () => {
  // the subscription then names the account in its metadata only
  const user = await newUser("known-before");
  const id = `sub_${user.id}`;
  await webhook("subscription.active", subscription(user, { customer: { id: `cus_before_${user.id}`, external_id: null } }));
  assert.equal(d1(`SELECT plan FROM account_plans WHERE user_id = '${user.id}'`)[0].plan, "plus");

  // while Polar cannot end it, the account stays
  polar.failRevocations = 1;
  assert.equal((await deleteAccount(user)).status, 502);
  assert.equal(polar.subscriptions.get(id).status, "active");
  assert.equal(await signedIn(user), true);

  const mark = polar.requests.length;
  assert.deepEqual(await deleteAccount(user), { status: 200, body: { ok: true } });
  assert.deepEqual(deletions(mark), [customer(user), revocation(id), customer(user)]);
  assert.equal(polar.subscriptions.get(id).status, "canceled");
  assert.deepEqual(rowsOf(user), { users: 0, plans: 0, credits: 0, deleted: 1 });
});

test("a subscription that arrives while its account is being deleted ends too", { skip: SKIP }, async () => {
  const user = await newUser("meanwhile");
  const id = `sub_${user.id}`;
  const held = polar.hold("DELETE");
  const deleted = deleteAccount(user);
  await held.arrived;
  await webhook("subscription.active", subscription(user, { customer: { id: `cus_before_${user.id}`, external_id: null } }));
  held.release();
  assert.deepEqual(await deleted, { status: 200, body: { ok: true } });
  assert.equal(polar.subscriptions.get(id).status, "canceled");
  assert.deepEqual(rowsOf(user), { users: 0, plans: 0, credits: 0, deleted: 1 });
});

test("a deletion goes through when the person closes the page before it is done", { skip: SKIP }, async () => {
  const user = await newUser("impatient");
  await webhook("subscription.active", subscription(user));
  const held = polar.hold("DELETE");
  const page = new AbortController();
  const deleted = call("DELETE", "/v1/me", { token: user.token, body: { password: PASSWORD }, signal: page.signal });
  await held.arrived;
  page.abort();
  await assert.rejects(deleted, { name: "AbortError" });
  await delay(300);
  held.release();
  for (let i = 0; i < 50 && (await signedIn(user)); i++) await delay(100);
  assert.deepEqual(rowsOf(user), { users: 0, plans: 0, credits: 0, deleted: 1 });
  assert.equal(polar.subscriptions.get(`sub_${user.id}`).status, "canceled");
});

test("an account that opened a checkout and never paid leaves no customer in Polar", { skip: SKIP }, async () => {
  const user = await newUser("looked");
  const opened = await call("POST", "/v1/billing/checkout", { token: user.token, body: { product: "plus" } });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.deepEqual(polar.customers.get(user.id), { id: `cus_${user.id}`, external_id: user.id, email: user.email });
  assert.equal(rowsOf(user).credits, 0);
  const mark = polar.requests.length;
  assert.deepEqual(await deleteAccount(user), { status: 200, body: { ok: true } });
  assert.deepEqual(deletions(mark), [customer(user), customer(user)]);
  assert.equal(polar.customers.has(user.id), false);
});

test("a checkout opened while its account is being deleted leaves no customer in Polar", { skip: SKIP }, async () => {
  const buyCredits = (user) => call("POST", "/v1/billing/checkout", { token: user.token, body: { product: "prod_pack_5k" } });
  const mark = readFileSync(LOG, "utf8").length;

  // Polar makes the customer once the account is gone, and then its answer may be lost too
  for (const lostAnswers of [0, 1]) {
    const before = await newUser(`gone-before-${lostAnswers}`);
    const making = polar.hold("POST");
    const opened = buyCredits(before);
    await making.arrived;
    assert.deepEqual(await deleteAccount(before), { status: 200, body: { ok: true } });
    polar.lostAnswers = lostAnswers;
    making.release();
    const refused = await opened;
    assert.deepEqual([refused.status, refused.body.error?.code], [401, "unauthorized"], JSON.stringify(refused.body));
    assert.equal(polar.customers.has(before.id), false, `made after the account went, with ${lostAnswers} answers lost`);
  }

  // Polar has not made it when the server gives up on the answer: it may still come, and only the log
  // can say so
  const never = await newUser("gone-unanswered");
  const unanswered = polar.hold("POST");
  const lost = buyCredits(never);
  await unanswered.arrived;
  assert.deepEqual(await deleteAccount(never), { status: 200, body: { ok: true } });
  Object.assign(polar, { failCustomers: 1, failCustomersStatus: 500 });
  unanswered.release();
  assert.equal((await lost).status, 401);
  await logWith(`"message":"Polar may still make the customer of a deleted account: look for it there, and delete it","external_customer_id":"${never.id}"`, mark);

  // Polar makes it after the deletion asked Polar to forget the person and before the account is gone
  const after = await newUser("gone-after");
  await webhook("subscription.active", subscription(after, { customer: { id: `cus_before_${after.id}`, external_id: null } }));
  const forgetting = polar.hold("DELETE");
  const ending = polar.hold("DELETE");
  const deleted = deleteAccount(after);
  await forgetting.arrived;
  forgetting.release();
  await ending.arrived;
  assert.equal((await buyCredits(after)).status, 200);
  assert.equal(polar.customers.get(after.id)?.email, after.email);
  ending.release();
  assert.deepEqual(await deleted, { status: 200, body: { ok: true } });
  assert.equal(polar.customers.has(after.id), false, "made while the account was going");
  assert.equal(readFileSync(LOG, "utf8").slice(mark).split("may still make the customer").length, 2, "said of that one alone");
});

test("an account that never paid is deleted too, and Polar knows no such customer", { skip: SKIP }, async () => {
  const user = await newUser("free");
  const mark = polar.requests.length;
  assert.deepEqual(await deleteAccount(user), { status: 200, body: { ok: true } });
  assert.deepEqual(deletions(mark), [customer(user), customer(user)]);
  assert.deepEqual(rowsOf(user), { users: 0, plans: 0, credits: 0, deleted: 1 });
});

test("a checkout paid after the account was deleted ends at once; another instance's customers are left alone", { skip: SKIP }, async () => {
  const user = await newUser("late");
  assert.equal((await deleteAccount(user)).status, 200);
  const id = `sub_${user.id}`;
  let mark = polar.requests.length;
  await webhook("subscription.active", subscription(user));
  assert.deepEqual(deletions(mark), [customer(user)]);
  assert.equal(polar.subscriptions.get(id).status, "canceled");

  // also when Polar no longer knows the customer by the account, only the checkout's metadata does
  mark = polar.requests.length;
  await webhook("subscription.active", subscription(user, { id: `${id}_2`, customer: { id: `cus_${user.id}_2`, external_id: null } }));
  assert.deepEqual(deletions(mark), [customer(user), revocation(`${id}_2`)]);
  assert.equal(polar.subscriptions.get(`${id}_2`).status, "canceled");

  // a credit pack leaves nothing that keeps charging, only a customer to forget
  mark = polar.requests.length;
  await webhook("order.paid", { id: `ord_late_${user.id}`, product_id: "prod_pack_5k", customer: { external_id: user.id }, metadata: {} });
  assert.deepEqual(deletions(mark), [customer(user)]);
  assert.deepEqual(rowsOf(user), { users: 0, plans: 0, credits: 0, deleted: 1 });

  // an id this instance never had may be another instance's, on the same Polar organization
  const elsewhere = { id: `elsewhere-${RUN}` };
  mark = polar.requests.length;
  await webhook("subscription.active", subscription(elsewhere));
  assert.deepEqual(deletions(mark), []);
  assert.equal(polar.subscriptions.get(`sub_${elsewhere.id}`).status, "active");
});

test("when Polar fails, its next delivery of the same event ends the late subscription", { skip: SKIP }, async () => {
  const user = await newUser("retry");
  assert.equal((await deleteAccount(user)).status, 200);
  const event = { type: "subscription.active", data: subscription(user), id: `msg_retry_${RUN}` };
  polar.failCustomers = 1;
  const first = await deliver(event);
  assert.equal(first.status, 502, JSON.stringify(first.body));
  assert.equal(polar.subscriptions.get(event.data.id).status, "active");
  assert.equal((await deliver({ ...event, late: true })).status, 200);
  assert.equal(polar.subscriptions.get(event.data.id).status, "canceled");
  assert.equal(polar.subscriptions.get(event.data.id).customer.external_id, null, "the customer is gone too");
});

// ---------- purchases Polar never reported ----------

async function hourly() {
  const mark = polar.requests.length;
  assert.equal((await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`)).status, 200);
  return mark;
}
// a subscription as Polar has it, of which it has sent no event, started so many seconds ago
function unreported(user, secondsAgo, fields = {}) {
  const sub = subscription(user, { started_at: new Date(Date.now() - secondsAgo * 1000).toISOString(), ...fields });
  polar.subscriptions.set(sub.id, sub);
  return sub;
}
const statusOf = (sub) => polar.subscriptions.get(sub.id).status;
const planOf = (user) => d1(`SELECT plan, subscription_id FROM account_plans WHERE user_id = '${user.id}'`)[0];

test("a plan of a deleted account that Polar never reported ends with the hourly task, and one that fails keeps no other waiting", { skip: SKIP }, async () => {
  const [first, second, here] = [await newUser("unreported-first"), await newUser("unreported-second"), await newUser("unreported-here")];
  for (const user of [first, second]) assert.equal((await deleteAccount(user)).status, 200);
  const [failing, ended, wanted] = [unreported(first, 1), unreported(second, 2), unreported(here, 3)];
  // a credit pack of a deleted account charges nothing more, so there is nothing to do about its order
  polar.orders.set(`ord_unreported_${second.id}`, {
    id: `ord_unreported_${second.id}`,
    status: "paid",
    product_id: "prod_pack_5k",
    created_at: new Date().toISOString(),
    customer: { external_id: second.id, deleted_at: new Date().toISOString() },
    metadata: { user_id: second.id },
  });

  polar.failCustomers = 1;
  assert.deepEqual(deletions(await hourly()), [customer(first), customer(second)]);
  assert.deepEqual([failing, ended, wanted].map(statusOf), ["active", "canceled", "active"]);
  assert.deepEqual(planOf(here), { plan: "plus", subscription_id: wanted.id });
  // the next run ends the one that failed, and then nothing is left to do
  assert.deepEqual(deletions(await hourly()), [customer(first)]);
  assert.equal(statusOf(failing), "canceled");
  assert.deepEqual(deletions(await hourly()), []);
  // the log says of both that they were handled
  for (const { id } of [failing, ended]) await logWith(`the endpoint is enabled.","subscription_id":"${id}"`);
});

test("a plan that a webhook brings while the hourly task works stays", { skip: SKIP }, async () => {
  const [gone, user] = [await newUser("unreported-gone"), await newUser("unreported-overtaken")];
  assert.equal((await deleteAccount(gone)).status, 200);
  const ending = unreported(gone, 1);
  const listed = unreported(user, 2);
  // the task has read the list and is busy with the deleted account's subscription
  const held = polar.hold("GET", `/v1/subscriptions/${ending.id}`);
  const run = hourly();
  await held.arrived;
  // meanwhile the listed subscription ends, and the person buys another plan, which Polar reports
  polar.subscriptions.set(listed.id, { ...listed, status: "canceled", ended_at: new Date().toISOString(), modified_at: new Date().toISOString() });
  const bought = subscription(user, { id: `sub_bought_${user.id}`, product_id: "prod_pro" });
  await webhook("subscription.active", bought);
  held.release();
  await run;
  assert.equal(statusOf(ending), "canceled");
  assert.deepEqual(planOf(user), { plan: "pro", subscription_id: bought.id });
});
