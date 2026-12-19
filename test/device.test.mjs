// Sign-in approved in the browser (worker/device.ts), end to end against the local server: a CLI
// starts a request without credentials, the project's owner looks it up and approves or denies it
// from a signed-in session, and the CLI collects a new project API key, once. Rate limits on
// starting and on checking codes are in test/limits.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
// set by test/run.mjs: the local database of the test server, for aging rows with wrangler d1 execute
const STATE = process.env.LOCODECK_TEST_STATE;
const NEEDS_STATE = !STATE && "needs the local test database (run through npm test)";
const RUN = randomBytes(4).toString("hex");
const CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;
const LONG_AGO = "2000-01-01T00:00:00.000Z";

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}

const start = (project, extra = {}) => api("/v1/auth/device", { method: "POST", body: { project, ...extra } });
const collect = (deviceCode) => api("/v1/auth/device/token", { method: "POST", body: { device_code: deviceCode } });
const lookUp = (code, token) => api(`/v1/auth/device/${encodeURIComponent(code)}`, { token });
const decide = (code, action, token) => api(`/v1/auth/device/${encodeURIComponent(code)}/${action}`, { method: "POST", token });

// Runs SQL on the test server's local database and returns the rows of every statement.
function d1(command) {
  const res = spawnSync(
    "npx",
    ["wrangler", "d1", "execute", "locodeck", "--local", "--persist-to", STATE, "--json", "--command", command],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return JSON.parse(res.stdout).flatMap((r) => r.results ?? []);
}
const stored = (userCode) => userCode.replace("-", "");

async function newUser(name) {
  const res = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: `device-${name}-${RUN}@example.com`, password: "password123", name },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.token;
}

async function newProject(token, name) {
  const slug = `device-${name}-${RUN}`;
  const res = await api("/v1/projects", { method: "POST", token, body: { name: `Device ${name}`, slug, base_language: "en" } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return slug;
}

const keyCount = async (slug, token) => (await api(`/v1/projects/${slug}/api-keys`, { token })).body.data.length;

const state = {};

test("device sign-in setup: an owner, another user and a project", async () => {
  state.owner = await newUser("owner");
  state.other = await newUser("other");
  state.slug = await newProject(state.owner, "shop");
});

test("a client starts a request without credentials and learns nothing about the project", async () => {
  const res = await start(state.slug, { client_name: "locodeck CLI on build-box" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const req = res.body;
  assert.match(req.device_code, /^ldk_dev_[0-9a-f]{48}$/);
  assert.match(req.user_code, CODE);
  assert.equal(req.verification_uri, `${BASE}/device`);
  assert.equal(req.verification_uri_complete, `${BASE}/device?code=${req.user_code}`);
  assert.equal(req.expires_in, 900);
  assert.equal(req.interval, 5);
  assert.equal(req.project, state.slug);
  assert.deepEqual(req.scopes, ["read", "write"]);
  const minutes = (Date.parse(req.expires_at) - Date.now()) / 60_000;
  assert.ok(minutes > 14 && minutes <= 15, `expires in ${minutes} minutes`);

  // a project that does not exist gets the same answer
  const unknown = await start(`nothing-here-${RUN}`);
  assert.equal(unknown.status, 201);
  assert.deepEqual(Object.keys(unknown.body).sort(), Object.keys(req).sort());
  assert.notEqual(unknown.body.user_code, req.user_code);

  // a malformed request is refused
  assert.equal((await start("Not A Slug")).status, 400);
  assert.equal((await api("/v1/auth/device", { method: "POST", body: {} })).status, 400);
  assert.equal((await start(state.slug, { client_name: "x".repeat(201) })).status, 400);

  // until someone decides, collecting answers 202 and makes nothing
  const pending = await collect(req.device_code);
  assert.equal(pending.status, 202);
  assert.deepEqual(Object.keys(pending.body).sort(), ["expires_at", "interval", "status"]);
  assert.equal(pending.body.status, "pending");
  assert.equal(pending.body.interval, 5);
  assert.equal((await collect("ldk_dev_unknown")).status, 410);
  assert.equal((await api("/v1/auth/device/token", { method: "POST", body: {} })).status, 400);

  // the short link opens the dashboard's approval page with the code filled in
  const link = await fetch(req.verification_uri_complete, { redirect: "manual" });
  assert.equal(link.status, 302);
  assert.equal(link.headers.get("location"), `/#/device?code=${req.user_code}`);
  const bare = await fetch(req.verification_uri, { redirect: "manual" });
  assert.equal(bare.headers.get("location"), "/#/device");
  state.pending = req;
});

test("only the project's owner sees the project and decides, once", async () => {
  const req = (await start(state.slug, { client_name: "Agent\u202e on\nbox" })).body;
  // looking a code up needs a signed-in user
  assert.equal((await lookUp(req.user_code)).status, 401);

  // the owner sees the request and the project; the code works in any case, with or without the hyphen
  const seen = await lookUp(req.user_code.replace("-", "").toLowerCase(), state.owner);
  assert.equal(seen.status, 200, JSON.stringify(seen.body));
  assert.equal(seen.body.user_code, req.user_code);
  assert.equal(seen.body.status, "pending");
  // the name the client gave is one readable line
  assert.equal(seen.body.client_name, "Agent on box");
  assert.deepEqual(seen.body.scopes, ["read", "write"]);
  assert.equal(seen.body.requested_project, state.slug);
  assert.deepEqual(seen.body.project, { slug: state.slug, name: "Device shop" });

  // anyone else sees the request but not the project, and cannot decide it
  const other = await lookUp(req.user_code, state.other);
  assert.equal(other.status, 200);
  assert.equal(other.body.project, null);
  assert.equal(other.body.requested_project, state.slug);
  assert.equal((await decide(req.user_code, "approve", state.other)).status, 404);
  assert.equal((await decide(req.user_code, "deny", state.other)).status, 404);
  // nor can a project API key, even one of this project
  const projectKey = (
    await api(`/v1/projects/${state.slug}/api-keys`, { method: "POST", token: state.owner, body: { name: "ci", scopes: "read,write" } })
  ).body.key;
  assert.equal((await decide(req.user_code, "approve", projectKey)).status, 401);
  assert.equal((await lookUp(req.user_code, projectKey)).status, 401);
  assert.equal((await collect(req.device_code)).status, 202);

  // codes that are not codes, and codes nobody has
  const bad = await lookUp("ABCD-EFGH", state.owner);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.details.field, "code");
  assert.equal((await lookUp("BCDF-GHJ", state.owner)).status, 400);
  const nobody = req.user_code === "ZZZZ-ZZZZ" ? "XXXX-XXXX" : "ZZZZ-ZZZZ";
  assert.equal((await lookUp(nobody, state.owner)).status, 404);
  assert.equal((await decide(nobody, "approve", state.owner)).status, 404);

  // the owner approves; any later decision is refused
  const keysBefore = await keyCount(state.slug, state.owner);
  const approved = await decide(req.user_code, "approve", state.owner);
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.deepEqual(approved.body, {
    status: "approved",
    user_code: req.user_code,
    client_name: "Agent on box",
    scopes: ["read", "write"],
    project: { slug: state.slug, name: "Device shop" },
  });
  const again = await decide(req.user_code, "approve", state.owner);
  assert.equal(again.status, 409);
  assert.match(again.body.error.message, /already approved/);
  assert.equal((await decide(req.user_code, "deny", state.owner)).status, 409);
  assert.equal((await lookUp(req.user_code, state.owner)).body.status, "approved");
  // the key is made when it is collected, not before
  assert.equal(await keyCount(state.slug, state.owner), keysBefore);

  // two clients collecting at once: exactly one gets the key
  const both = await Promise.all([collect(req.device_code), collect(req.device_code)]);
  const winners = both.filter((r) => r.status === 200);
  assert.equal(winners.length, 1, JSON.stringify(both.map((r) => [r.status, r.body])));
  assert.equal(both.find((r) => r.status !== 200).status, 410);
  const got = winners[0].body;
  assert.equal(got.status, "approved");
  assert.match(got.key, /^ldk_prj_[0-9a-f]{48}$/);
  assert.equal(got.name, "Agent on box");
  assert.deepEqual(got.scopes, ["read", "write"]);
  assert.deepEqual(got.project, { slug: state.slug, name: "Device shop" });

  // the key works for its project, with read and write and nothing more
  assert.equal((await api(`/v1/projects/${state.slug}`, { token: got.key })).status, 200);
  const write = await api(`/v1/projects/${state.slug}/keys`, { method: "POST", token: got.key, body: { key: "device.key" } });
  assert.equal(write.status, 201, JSON.stringify(write.body));
  const mt = await api(`/v1/projects/${state.slug}/translate`, { method: "POST", token: got.key, body: { language: "en" } });
  assert.equal(mt.status, 403);
  assert.match(mt.body.error.message, /translate/);
  // the owner sees it among the project's keys and can revoke it
  const listed = (await api(`/v1/projects/${state.slug}/api-keys`, { token: state.owner })).body.data.find((k) => k.id === got.key_id);
  assert.deepEqual([listed.name, listed.scopes], ["Agent on box", ["read", "write"]]);
  assert.equal((await api(`/v1/projects/${state.slug}/api-keys/${got.key_id}`, { method: "DELETE", token: state.owner })).status, 200);
  assert.equal((await api(`/v1/projects/${state.slug}`, { token: got.key })).status, 401);

  // the request is used up
  const used = await collect(req.device_code);
  assert.equal(used.status, 410);
  assert.equal(used.body.error.code, "expired");
  assert.equal((await lookUp(req.user_code, state.owner)).status, 404);
});

test("a denied request never gives a key", async () => {
  const req = (await start(state.slug)).body;
  const keysBefore = await keyCount(state.slug, state.owner);
  const denied = await decide(req.user_code, "deny", state.owner);
  assert.equal(denied.status, 200);
  assert.equal(denied.body.status, "denied");
  for (let i = 0; i < 2; i++) {
    const res = await collect(req.device_code);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, "access_denied");
  }
  assert.equal((await lookUp(req.user_code, state.owner)).body.status, "denied");
  const late = await decide(req.user_code, "approve", state.owner);
  assert.equal(late.status, 409);
  assert.match(late.body.error.message, /already denied/);
  assert.equal(await keyCount(state.slug, state.owner), keysBefore);
});

test("deleting a project removes the sign-in requests that name it", async () => {
  const slug = await newProject(state.owner, "doomed");
  const pending = (await start(slug)).body;
  const approved = (await start(slug)).body;
  assert.equal((await decide(approved.user_code, "approve", state.owner)).status, 200);
  assert.equal((await api(`/v1/projects/${slug}`, { method: "DELETE", token: state.owner })).status, 200);
  assert.equal((await collect(pending.device_code)).status, 410);
  assert.equal((await collect(approved.device_code)).status, 410);
});

test("an expired request cannot be decided or collected, and the hourly cleanup removes it", { skip: NEEDS_STATE }, async () => {
  const req = (await start(state.slug)).body;
  d1(`UPDATE device_logins SET expires_at = '${LONG_AGO}' WHERE user_code = '${stored(req.user_code)}'`);
  assert.equal((await lookUp(req.user_code, state.owner)).status, 404);
  assert.equal((await decide(req.user_code, "approve", state.owner)).status, 404);
  assert.equal((await collect(req.device_code)).status, 410);

  // approved, but collected too late: no key is made
  const late = (await start(state.slug)).body;
  assert.equal((await decide(late.user_code, "approve", state.owner)).status, 200);
  const keysBefore = await keyCount(state.slug, state.owner);
  d1(`UPDATE device_logins SET expires_at = '${LONG_AGO}' WHERE user_code = '${stored(late.user_code)}'`);
  assert.equal((await collect(late.device_code)).status, 410);
  assert.equal(await keyCount(state.slug, state.owner), keysBefore);

  const run = await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`);
  assert.equal(run.status, 200);
  const left = d1(`SELECT user_code FROM device_logins WHERE user_code IN ('${stored(req.user_code)}', '${stored(late.user_code)}')`);
  assert.deepEqual(left, []);
  // a live request stays
  assert.equal(d1(`SELECT status FROM device_logins WHERE user_code = '${stored(state.pending.user_code)}'`)[0]?.status, "pending");
});

test("an approval leaves the client at least five minutes to collect the key", { skip: NEEDS_STATE }, async () => {
  const req = (await start(state.slug)).body;
  const soon = new Date(Date.now() + 60_000).toISOString();
  d1(`UPDATE device_logins SET expires_at = '${soon}' WHERE user_code = '${stored(req.user_code)}'`);
  assert.equal((await decide(req.user_code, "approve", state.owner)).status, 200);
  const seen = await lookUp(req.user_code, state.owner);
  const minutes = (Date.parse(seen.body.expires_at) - Date.now()) / 60_000;
  assert.ok(minutes > 4.5 && minutes <= 5, `expires in ${minutes} minutes`);
  // a denial does not extend it
  const denied = (await start(state.slug)).body;
  d1(`UPDATE device_logins SET expires_at = '${soon}' WHERE user_code = '${stored(denied.user_code)}'`);
  assert.equal((await decide(denied.user_code, "deny", state.owner)).status, 200);
  assert.equal((await lookUp(denied.user_code, state.owner)).body.expires_at, soon);
  assert.equal((await collect(req.device_code)).status, 200);
});
