// Password reset by email and account deletion (worker/password-reset.ts, worker/account.ts), end to
// end against the local server with billing off. wrangler dev sends no email: it writes each one to
// files and logs their paths, which is where these tests read the links. The limits on asking for a
// link are in test/limits.test.mjs, and deleting an account that pays is in
// test/account-billing.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { STATE, d1 } from "./local-d1.mjs";
import { LOG, emailsTo, waitForEmails } from "./local-emails.mjs";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const SKIP = (!STATE || !LOG) && "needs the local test database and the server's log (run through npm test)";
const RUN = randomBytes(4).toString("hex");
const PASSWORD = "password123";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const LONG_AGO = "2000-01-01T00:00:00.000Z";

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
const post = (path, body, token) => call("POST", path, { body, token });
const put = (path, body, token) => call("PUT", path, { body, token });
const deleteAccount = (token, password = PASSWORD) => call("DELETE", "/v1/me", { token, body: { password } });

// A JSON request over node:http, which can hold back its body and name another host. It sends the
// headers, and with them the credentials, at once; finish(body) sends the rest and returns the answer.
function openRequest(method, path, { token, host } = {}) {
  const req = httpRequest(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "transfer-encoding": "chunked",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(host ? { host } : {}),
    },
  });
  const answer = new Promise((resolve, reject) => {
    req.once("error", reject);
    req.once("response", async (res) => {
      let text = "";
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode, body: JSON.parse(text) });
    });
  });
  req.write(" "); // a space JSON allows in front, so the request is under way
  return {
    finish(body) {
      req.end(JSON.stringify(body));
      return answer;
    },
  };
}

function expectStatus(res, status, what = "") {
  assert.equal(res.status, status, `${what} ${JSON.stringify(res.body)}`.trim());
  return res.body;
}
function expectError(res, status, code, what = "") {
  expectStatus(res, status, what);
  assert.equal(res.body.error.code, code, what);
  return res.body.error;
}


// Whether the local bucket holds an object.
function stored(key) {
  const res = spawnSync("npx", ["wrangler", "r2", "object", "get", `locodeck-screenshots/${key}`, "--local", "--persist-to", STATE, "--pipe"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.status === 0) return res.stdout.length > 0;
  assert.match(`${res.stderr}${res.stdout}`, /does not exist/);
  return false;
}

// Whether the image of a deleted screenshot is gone, from the bucket and from the list of those still to
// go. It goes in the background of the deletion, so this looks for a while before it says no.
async function imageGone(key) {
  for (let look = 0; look < 20; look++) {
    if (!stored(key) && d1(`SELECT 1 FROM deleted_images WHERE object_key = '${key}'`).length === 0) return true;
    await delay(100);
  }
  return false;
}

async function signUp(email, name) {
  const { user, token } = expectStatus(await post("/v1/auth/signup", { email, password: PASSWORD, name }), 201, "sign-up");
  return { id: user.id, email, name, token };
}
const newUser = (name) => signUp(`account-${name}-${RUN}@example.com`, name);

async function newProject(user, name) {
  const slug = `account-${name}-${RUN}`;
  const project = expectStatus(await post("/v1/projects", { name: `Account ${name}`, slug, base_language: "en" }, user.token), 201, "project");
  return { id: project.id, slug };
}

// A new string in the project with a picture on it: the picture's id and address, and its object in the bucket.
async function newPicture(user, project, key) {
  const string = expectStatus(await post(`/v1/projects/${project.slug}/keys`, { key }, user.token), 201, "key");
  const res = await fetch(`${BASE}/v1/projects/${project.slug}/keys/${key}/screenshots?filename=home.png`, {
    method: "POST",
    headers: { authorization: `Bearer ${user.token}`, "content-type": "image/png" },
    body: PNG,
  });
  const { id } = expectStatus({ status: res.status, body: await res.json() }, 201, "picture");
  return { id, path: `/v1/projects/${project.slug}/screenshots/${id}`, object: `${project.id}/${string.id}/${id}` };
}

// Invites `user` into `projects` and accepts the invite as them, with its link.
async function join(owner, user, projects) {
  const sent = expectStatus(await post("/v1/team/invites", { email: user.email, projects: projects.map((p) => p.slug) }, owner.token), 201, "invite");
  const secret = new URLSearchParams(sent.url.split("?")[1]).get("t");
  expectStatus(await post(`/v1/invites/${sent.id}/accept`, { token: secret }, user.token), 200, "accept");
}

// An app asks for access over OAuth, up to the request its consent screen decides about.
async function askForAccess() {
  const redirectUri = "http://127.0.0.1:9/callback";
  const client = expectStatus(await post("/oauth/register", { client_name: "Test Agent", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }), 201);
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL("/oauth/authorize", BASE);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirectUri,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    scope: "read write translate",
  });
  const step = await fetch(url, { redirect: "manual" });
  return { clientId: client.client_id, redirectUri, verifier, requestId: step.headers.get("location").split("/").pop() };
}
const approve = (user, requestId) => post(`/v1/oauth/requests/${requestId}/approve`, undefined, user.token);

// Connects an app to the user's account and returns its access token for the MCP endpoint.
async function connectApp(user) {
  const { clientId, redirectUri, verifier, requestId } = await askForAccess();
  const { redirect_to } = expectStatus(await approve(user, requestId), 200, "approve");
  const res = await fetch(`${BASE}/oauth/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: new URL(redirect_to).searchParams.get("code"),
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirectUri,
    }),
  });
  assert.equal(res.status, 200);
  return (await res.json()).access_token;
}
const pingAs = async (token) =>
  (await call("POST", "/mcp", { token, body: { jsonrpc: "2.0", id: 1, method: "ping" }, headers: { accept: "application/json, text/event-stream" } })).status;

// ---------- emails ----------

const LINK = /https?:\/\/[^\s"<>]+/;
const linkIn = (email) => LINK.exec(email.text)[0];
const tokenOf = (link) => new URLSearchParams(link.split("?")[1]).get("token");
const forgot = (email) => post("/v1/auth/password/forgot", { email });
const reset = (token, password) => post("/v1/auth/password/reset", { token, password });
const logIn = (user, password) => post("/v1/auth/login", { email: user.email, password });

// Asks for the `count`th link of a user and returns its token.
async function resetToken(user, count = 1) {
  expectStatus(await forgot(user.email), 200, "forgot");
  return tokenOf(linkIn((await waitForEmails(user.email, count))[count - 1]));
}
// Lets an account ask for another link at once, as if its last one were older than 2 minutes.
const passTwoMinutes = (user) =>
  d1(`UPDATE password_resets SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-3 minutes') WHERE user_id = '${user.id}'`);

// ---------- password reset ----------

test("asking for a reset link answers the same for every address, and only an account's gets one", { skip: SKIP }, async () => {
  assert.equal(expectStatus(await get("/v1/auth/config"), 200).password_reset, true);
  const user = await newUser("forgetful");
  const stranger = `account-nobody-${RUN}@example.com`;
  assert.deepEqual(await forgot(stranger), { status: 200, body: { ok: true } });
  // however the address is typed
  assert.deepEqual(await forgot(`  ${user.email.toUpperCase()} `), { status: 200, body: { ok: true } });

  const [email, ...more] = await waitForEmails(user.email, 1);
  assert.equal(more.length, 0);
  assert.equal(email.from, '"locodeck" <no-reply@locodeck.example.com>');
  assert.equal(email.subject, "Choose a new locodeck password");
  const link = linkIn(email);
  assert.match(link, new RegExp(`^${new URL(BASE).origin}/#/reset\\?token=[A-Za-z0-9_-]{43}$`));
  assert.ok(email.html.includes(`href="${link}"`), "the HTML has the same link");
  // the name is whatever whoever signed up typed, so it stays out of the email
  assert.ok(!`${email.text}${email.html}`.includes("forgetful"));
  assert.equal(emailsTo(stranger).length, 0);

  // only a hash of the token is stored
  const [row] = d1(`SELECT * FROM password_resets WHERE user_id = '${user.id}'`);
  assert.equal(row.token_hash, createHash("sha256").update(tokenOf(link)).digest("hex"));
  assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 3_600_000);
  assert.equal(row.used_at, null);

  for (const body of [{}, { email: "" }, { email: "not-an-address" }, { email: 5 }]) {
    assert.equal(expectError(await post("/v1/auth/password/forgot", body), 400, "validation").details.field, "email");
  }
});

test("the link leads to where it was asked for, over https", { skip: SKIP }, async () => {
  const user = await newUser("elsewhere");
  // plain http is for this machine only, as in the test above; Cloudflare serves every other host over https
  const asked = openRequest("POST", "/v1/auth/password/forgot", { host: "locodeck.example.com" });
  assert.deepEqual(await asked.finish({ email: user.email }), { status: 200, body: { ok: true } });
  const [email] = await waitForEmails(user.email, 1);
  assert.match(linkIn(email), /^https:\/\/locodeck\.example\.com\/#\/reset\?token=/);
});

test("an account gets a link at most every 2 minutes and 5 a day; asking more answers the same", { skip: SKIP }, async () => {
  const user = await newUser("eager");
  const other = await newUser("eager-other");
  await resetToken(user);
  assert.deepEqual(await forgot(user.email), { status: 200, body: { ok: true } });
  // an email asked for later has arrived, so one for the second request would have too
  await resetToken(other);
  assert.equal(emailsTo(user.email).length, 1);

  await passTwoMinutes(user);
  await resetToken(user, 2);
  // three more today make five
  const earlier = [1, 2, 3].map((n) => `('eager-${RUN}-${n}', '${user.id}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${n} hours'), '${LONG_AGO}')`);
  d1(`INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES ${earlier.join(", ")}`);
  await passTwoMinutes(user);
  await passTwoMinutes(other);
  assert.deepEqual(await forgot(user.email), { status: 200, body: { ok: true } });
  await resetToken(other, 2);
  assert.equal(emailsTo(user.email).length, 2);
});

test("the list of tokens marks the one that asks, and only that one", async () => {
  const user = await newUser("tokens");
  const script = expectStatus(await post("/v1/auth/tokens", { name: "script" }, user.token), 201);
  const session = expectStatus(await logIn(user, PASSWORD), 200).token;
  const seenBy = async (token) => {
    const { data } = expectStatus(await get("/v1/auth/tokens", token), 200);
    assert.deepEqual(data.map((t) => t.name).sort(), ["login", "script", "signup"]);
    return data.filter((t) => t.current).map((t) => t.name);
  };
  assert.deepEqual(await seenBy(user.token), ["signup"]);
  assert.deepEqual(await seenBy(script.token), ["script"]);
  assert.deepEqual(await seenBy(session), ["login"]);
});

test("a reset link sets the password once, signs in and ends every other access to the account", { skip: SKIP }, async () => {
  const user = await newUser("reset");
  const project = await newProject(user, "reset");
  const key = expectStatus(await post(`/v1/projects/${project.slug}/api-keys`, { name: "ci", scopes: "read" }, user.token), 201).key;
  const personal = expectStatus(await post("/v1/auth/tokens", { name: "script" }, user.token), 201).token;
  const app = await connectApp(user);
  assert.equal(await pingAs(app), 200);
  const earlier = await resetToken(user);
  await passTwoMinutes(user);
  const token = await resetToken(user, 2);

  // a password that will not do leaves the link as it is
  assert.equal(expectError(await reset(token, "short"), 400, "validation").details.field, "password");
  assert.equal(expectError(await reset(undefined, "new-password-1"), 400, "validation").details.field, "token");
  expectStatus(await logIn(user, PASSWORD), 200, "the old password still works");

  const session = expectStatus(await reset(token, "new-password-1"), 200, "reset");
  assert.deepEqual(session.user, { id: user.id, email: user.email, name: user.name });
  assert.equal(expectStatus(await get("/v1/me", session.token), 200).user.id, user.id);
  for (const old of [user.token, personal]) expectError(await get("/v1/me", old), 401, "unauthorized");
  assert.equal(await pingAs(app), 401);
  expectError(await logIn(user, PASSWORD), 401, "unauthorized");
  expectStatus(await logIn(user, "new-password-1"), 200);
  // the project's key belongs to the project
  assert.equal(expectStatus(await get(`/v1/projects/${project.slug}`, key), 200).slug, project.slug);

  // neither this link nor the one sent before it works again
  for (const spent of [token, earlier, "A".repeat(43)]) {
    assert.equal(expectError(await reset(spent, "new-password-2"), 410, "expired").message, "This link has expired or was already used. Ask for a new one.");
  }
  expectStatus(await logIn(user, "new-password-1"), 200, "the password stays");
});

test("a link past its hour does not work, and of two requests with one link only the first does", { skip: SKIP }, async () => {
  const late = await newUser("late");
  const twice = await newUser("twice");
  const [expired, token] = [await resetToken(late), await resetToken(twice)];
  d1(`UPDATE password_resets SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 seconds') WHERE user_id = '${late.id}'`);
  expectError(await reset(expired, "new-password-1"), 410, "expired");
  expectStatus(await logIn(late, PASSWORD), 200, "the password stays");

  const both = await Promise.all(["new-password-1", "new-password-2"].map(async (password) => ({ password, res: await reset(token, password) })));
  assert.deepEqual(both.map(({ res }) => res.status).sort(), [200, 410]);
  for (const { password, res } of both) expectStatus(await logIn(twice, password), res.status === 200 ? 200 : 401, password);
});

test("nothing begun with the old password or an old session outlives a reset", { skip: SKIP }, async () => {
  const tokensOf = async (session) => expectStatus(await get("/v1/auth/tokens", session), 200).data.map((t) => t.name);

  // a request for a personal token that was let in before the reset and sends its body after it
  const held = await newUser("held");
  const heldLink = await resetToken(held);
  const request = openRequest("POST", "/v1/auth/tokens", { token: held.token });
  await delay(400);
  const { token: afterHeld } = expectStatus(await reset(heldLink, "new-password-1"), 200, "reset");
  expectError(await request.finish({ name: "kept" }), 401, "unauthorized");
  assert.deepEqual(await tokensOf(afterHeld), ["login"]);

  // sign-ins with the old password and approvals of apps that race the reset: whichever comes first,
  // the reset's own sign-in is the only access left
  const racer = await newUser("racer");
  const link = await resetToken(racer);
  const requests = await Promise.all(Array.from({ length: 5 }, () => askForAccess()));
  const racing = [...Array.from({ length: 8 }, () => logIn(racer, PASSWORD)), ...requests.map(({ requestId }) => approve(racer, requestId))];
  const { token: session } = expectStatus(await reset(link, "new-password-1"), 200, "reset");
  for (const res of await Promise.all(racing)) assert.ok([200, 401].includes(res.status), JSON.stringify(res));
  assert.deepEqual(await tokensOf(session), ["login"]);
  assert.deepEqual(expectStatus(await get("/v1/oauth/grants", session), 200).data, []);
});

test("someone who runs the instance can make a link by hand, as the docs show", { skip: SKIP }, async () => {
  const user = await newUser("by-hand");
  const token = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(token).digest("hex");
  d1(
    `INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) SELECT '${hash}', id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 hour') FROM users WHERE email = '${user.email}'`,
  );
  expectStatus(await reset(token, "new-password-1"), 200);
  expectStatus(await logIn(user, "new-password-1"), 200);
});

// ---------- account deletion ----------

test("deleting an account takes its password and a signed-in session", { skip: SKIP }, async () => {
  const user = await newUser("careful");
  const project = await newProject(user, "careful");
  const key = expectStatus(await post(`/v1/projects/${project.slug}/api-keys`, { name: "ci", scopes: "read,write" }, user.token), 201).key;
  expectError(await deleteAccount(undefined), 401, "unauthorized", "no token");
  expectError(await deleteAccount(key), 401, "unauthorized", "a project API key");
  // 403, so a client keeps the session it has
  const wrong = expectError(await deleteAccount(user.token, "not-my-password"), 403, "forbidden", "a wrong password");
  assert.deepEqual([wrong.message, wrong.details], ["That is not your password", { field: "password" }]);
  assert.equal(expectError(await call("DELETE", "/v1/me", { token: user.token }), 400, "validation", "no password").details.field, "password");
  assert.equal(expectStatus(await get(`/v1/projects/${project.slug}`, user.token), 200).slug, project.slug);
});

test("an app connected through OAuth cannot delete the account", async () => {
  const [{ Hono }, { deleteAccountHandler }] = await Promise.all([import("hono"), import("../worker/account.ts")]);
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("actor", { type: "user", userId: "user-1", tokenId: "token-1", scopes: ["read", "write", "translate"], oauthClientId: "client-1", oauthClientName: "Agent" });
    await next();
  });
  app.delete("/v1/me", deleteAccountHandler);
  app.onError((e, c) => c.json({ error: { code: e.code, message: e.message } }, e.status ?? 500));
  const env = { DB: new Proxy({}, { get: () => { throw new Error("the database was reached"); } }) };
  const res = await app.request("/v1/me", { method: "DELETE", body: JSON.stringify({ password: PASSWORD }) }, env);
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.message, "This action needs a signed-in session, not a connected app");
});

test("deleting an account removes everything it owns and its place in other people's projects", { skip: SKIP }, async () => {
  const user = await newUser("leaver");
  const friend = await newUser("friend");
  // two projects of their own: one with everything a project holds, shared with a friend and an
  // invite waiting; the friend's project, where they work too
  const own = await newProject(user, "own");
  const second = await newProject(user, "second");
  const shared = await newProject(friend, "shared");
  await join(user, friend, [own]);
  await join(friend, user, [shared]);
  expectStatus(await post("/v1/team/invites", { email: `account-waiting-${RUN}@example.com`, projects: [own.slug, second.slug] }, user.token), 201, "invite");
  const fill = async (project) => {
    const at = (path) => `/v1/projects/${project.slug}${path}`;
    expectStatus(await post(at("/languages"), { tag: "vi" }, user.token), 201, "language");
    expectStatus(await post(at("/keys"), { key: "home.title" }, user.token), 201, "key");
    expectStatus(await put(at("/translations"), { key: "home.title", language: "vi", text: "Tìm xe buýt" }, user.token), 200, "translation");
    expectStatus(await put(at("/translations"), { key: "home.title", language: "vi", text: "Tìm chuyến xe" }, user.token), 200, "translation");
    const hook = expectStatus(await post(at("/webhooks"), { url: "http://127.0.0.1:9/hook", events: ["key.created"] }, user.token), 201, "webhook");
    await post(at(`/webhooks/${hook.id}/test`), undefined, user.token);
    const key = expectStatus(await post(at("/api-keys"), { name: "ci", scopes: "read,write" }, user.token), 201, "API key");
    return { hook, key };
  };
  const inOwn = await fill(own);
  const inShared = await fill(shared);
  const { object: image } = await newPicture(user, own, "home.photo");
  assert.equal(stored(image), true);
  const personal = expectStatus(await post("/v1/auth/tokens", { name: "script" }, user.token), 201).token;
  const app = await connectApp(user);
  // what was said, what they were told and read of it, and what they want to hear of
  for (const project of [own, shared]) {
    const at = (path) => `/v1/projects/${project.slug}${path}`;
    expectStatus(await post(at("/comments"), { key: "home.title", language: "vi", text: "@leaver, is this right?" }, friend.token), 201, "comment");
    expectStatus(await post(at("/comments"), { key: "home.title", language: "vi", text: "@friend, I think so" }, user.token), 201, "comment");
  }
  expectStatus(await post("/v1/notifications/read", { all: true }, user.token), 200, "read");
  const settings = { email: { reply: false }, projects: { [shared.slug]: "none" } };
  expectStatus(await call("PATCH", "/v1/notifications/settings", { token: user.token, body: settings }), 200, "settings");
  // a sign-in waiting for approval in the browser, and a reset link
  expectStatus(await post("/v1/auth/device", { project: own.slug }), 201, "device");
  const link = await resetToken(user);

  assert.deepEqual(await deleteAccount(user.token), { status: 200, body: { ok: true } });

  // every way in is closed, and the projects are gone, for the people who worked in them too
  for (const token of [user.token, personal]) expectError(await get("/v1/me", token), 401, "unauthorized");
  assert.equal(await pingAs(app), 401);
  expectError(await logIn(user, PASSWORD), 401, "unauthorized");
  expectError(await reset(link, "new-password-1"), 410, "expired");
  expectError(await get(`/v1/projects/${own.slug}`, inOwn.key.key), 401, "unauthorized");
  expectError(await get(`/v1/projects/${own.slug}`, friend.token), 404, "not_found");
  assert.deepEqual(expectStatus(await get("/v1/projects", friend.token), 200).data.map((p) => p.slug), [shared.slug]);
  assert.equal(await imageGone(image), true);

  // nothing in the database is theirs any more: only the id, for a payment that comes in late
  const count = (table, where) => `SELECT '${table}' AS name, COUNT(*) AS n FROM ${table} WHERE ${where}`;
  const theirs = [
    ...["tokens", "oauth_grants", "device_logins", "password_resets", "credit_grants", "account_plans", "project_members", "notifications", "notification_marks", "notification_settings", "notification_mutes"].map((t) => count(t, `user_id = '${user.id}'`)),
    count("team_members", `owner_id = '${user.id}' OR user_id = '${user.id}'`),
    count("team_invites", `owner_id = '${user.id}'`),
    count("projects", `owner_id = '${user.id}'`),
    count("users", `id = '${user.id}'`),
    count("deleted_accounts", `id = '${user.id}'`),
    ...["keys", "languages", "screenshots", "api_keys", "webhooks", "project_members", "team_invite_projects", "device_logins", "comments", "notification_mutes", "waiting_texts"].map((t) =>
      count(t, `project_id IN ('${own.id}', '${second.id}')`),
    ),
    // rows that hang on others, which no longer exist
    count("translations", "key_id NOT IN (SELECT id FROM keys)"),
    count("translation_history", "translation_id NOT IN (SELECT id FROM translations)"),
    count("webhook_deliveries", "webhook_id NOT IN (SELECT id FROM webhooks)"),
    count("notifications", "comment_id NOT IN (SELECT id FROM comments)"),
    count("team_invite_projects", "invite_id NOT IN (SELECT id FROM team_invites)"),
    count("oauth_tokens", "grant_id NOT IN (SELECT id FROM oauth_grants)"),
    count("oauth_codes", "grant_id NOT IN (SELECT id FROM oauth_grants)"),
  ];
  assert.deepEqual(d1(theirs.join("; ")).filter((row) => row.n > 0), [{ name: "deleted_accounts", n: 1 }]);

  // in the friend's project their work stays; the key and the webhook they made there are on hold
  const at = (path) => `/v1/projects/${shared.slug}${path}`;
  const vi = expectStatus(await get(at("/translations?language=vi"), friend.token), 200).data;
  assert.deepEqual(vi.map((t) => [t.key, t.text]), [["home.title", "Tìm chuyến xe"]]);
  const gone = { id: user.id, name: "Deleted account" };
  for (const [path, id] of [["/api-keys", inShared.key.id], ["/webhooks", inShared.hook.id]]) {
    assert.deepEqual(expectStatus(await get(at(path), friend.token), 200).data.map((x) => [x.id, x.created_by, x.paused]), [[id, gone, true]], path);
  }
  const history = expectStatus(await get(at("/translations/history?language=vi&key=home.title"), friend.token), 200).data;
  assert.deepEqual(history.map((h) => [h.new_text, h.actor_type, h.user]), [["Tìm chuyến xe", "user", gone], ["Tìm xe buýt", "user", gone]]);
  const comments = expectStatus(await get(at("/comments"), friend.token), 200).data.map((t) => [t.comments[0].by.name, t.comments[0].text]);
  assert.deepEqual(comments, [["Former member", "@friend, I think so"], ["friend", "@Former member, is this right?"]]);
  assert.match(expectError(await get(at(""), inShared.key.key), 401, "unauthorized").message, /ask the project's owner for another key/);
  assert.deepEqual(expectStatus(await get("/v1/team", friend.token), 200).members, []);

  // the address and the project's slug are free again, and a new account starts with nothing
  const again = await signUp(user.email, "back");
  assert.notEqual(again.id, user.id);
  assert.deepEqual(expectStatus(await get("/v1/projects", again.token), 200).data, []);
  expectError(await get(at(""), again.token), 404, "not_found");
  expectStatus(await post("/v1/projects", { name: "Own", slug: own.slug }, friend.token), 201, "the slug is free");
});

test("a deletion the database refuses keeps every picture, and one that goes through takes them", { skip: SKIP }, async () => {
  const user = await newUser("pictures");
  const project = await newProject(user, "pictures");
  const second = await newProject(user, "more-pictures");
  const pictures = {
    key: await newPicture(user, project, "home.title"),
    project: await newPicture(user, project, "home.start"),
    account: await newPicture(user, second, "home.title"),
  };
  const deletions = {
    key: () => call("DELETE", `/v1/projects/${project.slug}/keys/home.title`, { token: user.token }),
    project: () => call("DELETE", `/v1/projects/${project.slug}`, { token: user.token }),
    account: () => deleteAccount(user.token),
  };
  const opens = async (picture) => (await fetch(`${BASE}${picture.path}`, { headers: { authorization: `Bearer ${user.token}` } })).status;

  // each of the three deletes keys
  d1(`CREATE TRIGGER refuse_${RUN} BEFORE DELETE ON keys WHEN OLD.project_id IN ('${project.id}', '${second.id}') BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
  try {
    for (const [what, run] of Object.entries(deletions)) {
      expectError(await run(), 500, "internal", what);
      for (const [of, picture] of Object.entries(pictures)) assert.equal(await opens(picture), 200, `the picture of the ${of}, after deleting the ${what} failed`);
    }
  } finally {
    d1(`DROP TRIGGER refuse_${RUN}`);
  }

  // a deleted key waits in the trash with its picture, until it is deleted there
  const trash = (method, body) => call(method, `/v1/projects/${project.slug}/trash`, { token: user.token, body });
  expectStatus(await deletions.key(), 200);
  assert.equal(expectStatus(await trash("GET"), 200).total, 1);
  assert.equal(stored(pictures.key.object), true);
  expectStatus(await trash("DELETE", { all: true }), 200);
  assert.equal(await imageGone(pictures.key.object), true, "the picture of the key");
  // a project and an account take their trash with them
  expectStatus(await call("DELETE", `/v1/projects/${second.slug}/keys/home.title`, { token: user.token }), 200);
  for (const what of ["project", "account"]) {
    expectStatus(await deletions[what](), 200, what);
    assert.equal(await imageGone(pictures[what].object), true, `the picture of the ${what}`);
  }
});

test("a picture that storage could not delete goes with the next hourly cleanup", { skip: SKIP }, async () => {
  const user = await newUser("leftover");
  const { id, object } = await newPicture(user, await newProject(user, "leftover"), "home.title");
  // what a deletion leaves then: the row is gone, and where its image is stored is noted
  d1(`DELETE FROM screenshots WHERE id = '${id}'; INSERT INTO deleted_images (object_key) VALUES ('${object}')`);
  assert.equal(stored(object), true);
  assert.equal((await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`)).status, 200);
  assert.equal(await imageGone(object), true);
});

test("the hourly cleanup forgets reset links and actions on strings after a day, and deleted accounts and strings after 30", { skip: SKIP }, async () => {
  const user = await newUser("cleanup");
  const ago = (time) => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${time}')`;
  d1(
    `INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES ('old-${RUN}', '${user.id}', ${ago("25 hours")}, '${LONG_AGO}'), ('new-${RUN}', '${user.id}', ${ago("23 hours")}, '${LONG_AGO}');
     INSERT INTO deleted_accounts (id, deleted_at) VALUES ('old-${RUN}', ${ago("31 days")}), ('new-${RUN}', ${ago("29 days")})`,
  );
  // a string with a picture in the trash for 31 days, and one for 29, each deleted by an action of its own
  const project = await newProject(user, "cleanup");
  const pictures = { old: await newPicture(user, project, "old"), new: await newPicture(user, project, "new") };
  for (const key of ["old", "new"]) expectStatus(await call("DELETE", `/v1/projects/${project.slug}/keys/${key}`, { token: user.token }), 200);
  d1(
    `UPDATE trashed_keys SET deleted_at = ${ago("31 days")} WHERE project_id = '${project.id}' AND key = 'old';
     UPDATE trashed_keys SET deleted_at = ${ago("29 days")} WHERE project_id = '${project.id}' AND key = 'new';
     UPDATE operations SET created_at = ${ago("25 hours")} WHERE id = (SELECT operation_id FROM trashed_keys WHERE project_id = '${project.id}' AND key = 'old')`,
  );
  assert.equal((await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`)).status, 200);
  assert.deepEqual(d1(`SELECT token_hash FROM password_resets WHERE user_id = '${user.id}'`), [{ token_hash: `new-${RUN}` }]);
  assert.deepEqual(d1(`SELECT id FROM deleted_accounts WHERE id LIKE '%-${RUN}'`), [{ id: `new-${RUN}` }]);
  assert.deepEqual(d1(`SELECT key FROM trashed_keys WHERE project_id = '${project.id}'`), [{ key: "new" }]);
  assert.equal(d1(`SELECT COUNT(*) AS n FROM operations WHERE project_id = '${project.id}'`)[0].n, 1);
  assert.equal(await imageGone(pictures.old.object), true);
  assert.equal(stored(pictures.new.object), true);
});
