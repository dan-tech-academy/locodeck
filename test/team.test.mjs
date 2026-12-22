// Teams (worker/team.ts, and project access in worker/core.ts) end to end against the local server,
// which runs with billing off as a self-hosted instance does: teams are unlimited and nobody is ever
// suspended. Seats, their limits and suspension are in test/seats.test.mjs, against the billing
// server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const ORIGIN = new URL(BASE).origin;
// set by test/run.mjs: the local database of the test server
const STATE = process.env.LOCODECK_TEST_STATE;
const NEEDS_STATE = !STATE && "needs the local test database (run through npm test)";
const RUN = randomBytes(4).toString("hex");
// 1x1 transparent PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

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

// Runs SQL on the test server's local database and returns the rows of every statement.
function d1(command) {
  const res = spawnSync("npx", ["wrangler", "d1", "execute", "locodeck", "--local", "--persist-to", STATE, "--json", "--command", command], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return JSON.parse(res.stdout).flatMap((r) => r.results ?? []);
}
const literal = (value) => `'${String(value).replace(/'/g, "''")}'`;

async function newUser(name) {
  const email = `team-${name}-${RUN}@example.com`;
  const res = await post("/v1/auth/signup", { email, password: "password123", name });
  expectStatus(res, 201, "sign-up");
  return { id: res.body.user.id, email, name, token: res.body.token };
}

async function newProject(user, name) {
  const slug = `team-${name}-${RUN}`;
  expectStatus(await post("/v1/projects", { name: `Team ${name}`, slug, base_language: "en" }, user.token), 201, "project");
  return { slug, name: `Team ${name}` };
}
const ref = (project) => ({ slug: project.slug, name: project.name });

const invite = (owner, email, projects) => post("/v1/team/invites", { email, projects: projects.map((p) => p.slug) }, owner.token);
const team = async (owner) => expectStatus(await get("/v1/team", owner.token), 200, "team");
// The secret in an invite's link, <origin>/#/invites/<id>?t=<secret>, which accepting needs.
const tokenOf = (sent) => new URLSearchParams(sent.url.split("?")[1]).get("t");
const accept = (sent, user, token = tokenOf(sent)) => post(`/v1/invites/${sent.id}/accept`, token === undefined ? undefined : { token }, user.token);

// Invites `user` into `projects` and accepts the invite as them, with its link.
async function join(owner, user, projects) {
  const sent = expectStatus(await invite(owner, user.email, projects), 201, "invite");
  expectStatus(await accept(sent, user), 200, "accept");
}

const state = {};

test("team setup: an owner with two projects, the people to invite and a stranger", async () => {
  state.owner = await newUser("owner");
  state.member = await newUser("member");
  state.stranger = await newUser("stranger");
  state.app = await newProject(state.owner, "app");
  state.site = await newProject(state.owner, "site");
  state.strangers = await newProject(state.stranger, "elsewhere");
  assert.deepEqual(await team(state.owner), { seats: { allowed: null, used: 0, enforced: false }, members: [], invites: [] });
});

test("an invite names an address and projects the owner owns, once per address", async () => {
  const { owner, member, app, site, strangers } = state;
  const refused = [
    [{ email: "not-an-address", projects: [app.slug] }, "email"],
    [{ email: "", projects: [app.slug] }, "email"],
    [{ projects: [app.slug] }, "email"],
    [{ email: member.email, projects: [] }, "projects"],
    [{ email: member.email }, "projects"],
    [{ email: member.email, projects: app.slug }, "projects"],
    [{ email: member.email, projects: ["Not A Slug"] }, "projects"],
    [{ email: member.email, projects: [`team-nothing-${RUN}`] }, "projects"],
    [{ email: member.email, projects: [app.slug, strangers.slug] }, "projects"],
  ];
  for (const [body, field] of refused) {
    const error = expectError(await post("/v1/team/invites", body, owner.token), 400, "validation", JSON.stringify(body));
    assert.equal(error.details.field, field, JSON.stringify(body));
  }
  // a project of someone else is refused like one that does not exist
  const theirs = expectError(await invite(owner, member.email, [strangers]), 400, "validation");
  assert.deepEqual(theirs.details, { field: "projects", slug: strangers.slug });
  expectError(await invite(owner, owner.email.toUpperCase(), [app]), 409, "conflict", "own address");
  expectError(await invite({ token: undefined }, member.email, [app]), 401, "unauthorized");

  // the address is kept in lower case, and the projects come back by slug; the link carries a
  // secret of 32 random bytes in base64url
  const created = expectStatus(await invite(owner, `  ${member.email.toUpperCase()} `, [site, app, app]), 201);
  assert.match(tokenOf(created), /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(created, {
    id: created.id,
    email: member.email,
    created_at: created.created_at,
    url: `${ORIGIN}/#/invites/${created.id}?t=${tokenOf(created)}`,
    projects: [ref(app), ref(site)],
  });
  expectError(await invite(owner, member.email, [app]), 409, "conflict", "pending invite");
  assert.deepEqual(await team(owner), { seats: { allowed: null, used: 1, enforced: false }, members: [], invites: [created] });
  state.invite = created;
});

test("only the invited address sees an invite and can answer it", async () => {
  const { owner, member, stranger, app, site, invite: sent } = state;
  const mine = expectStatus(await get("/v1/invites", member.token), 200);
  assert.deepEqual(mine, {
    data: [{ id: sent.id, owner: { name: owner.name, email: owner.email }, projects: [ref(app), ref(site)], created_at: sent.created_at }],
  });
  assert.deepEqual(expectStatus(await get("/v1/invites", stranger.token), 200), { data: [] });
  assert.deepEqual(expectStatus(await get("/v1/invites", owner.token), 200), { data: [] });
  // the invite's link does not open it to another account
  expectError(await accept(sent, stranger), 404, "not_found");
  expectError(await post(`/v1/invites/${sent.id}/decline`, undefined, stranger.token), 404, "not_found");
  // nor does anyone but its owner change or cancel it
  expectError(await patch(`/v1/team/invites/${sent.id}`, { projects: [app.slug] }, stranger.token), 404, "not_found");
  expectError(await del(`/v1/team/invites/${sent.id}`, member.token), 404, "not_found");
  assert.equal((await team(owner)).invites.length, 1);

  // the owner narrows it to one project; the link stays the same
  const narrowed = expectStatus(await patch(`/v1/team/invites/${sent.id}`, { projects: [app.slug] }, owner.token), 200);
  assert.deepEqual(narrowed, { ...sent, projects: [ref(app)] });
  expectError(await patch(`/v1/team/invites/${sent.id}`, { projects: [] }, owner.token), 400, "validation");
});

test("accepting joins the owner's team and the invite's projects, once", async () => {
  const { owner, member, app, site, invite: sent } = state;
  const accepted = expectStatus(await accept(sent, member), 200);
  assert.deepEqual(accepted, { projects: [ref(app)] });
  expectError(await accept(sent, member), 404, "not_found", "accepted twice");
  assert.deepEqual(expectStatus(await get("/v1/invites", member.token), 200), { data: [] });

  const now = await team(owner);
  assert.deepEqual(now, {
    seats: { allowed: null, used: 1, enforced: false },
    members: [{ user_id: member.id, name: member.name, email: member.email, joined_at: now.members[0].joined_at, suspended: false, projects: [ref(app)] }],
    invites: [],
  });
  expectError(await invite(owner, member.email.toUpperCase(), [site]), 409, "conflict", "already on the team");

  // the member's project list has it, with the owner; the owner's has it as theirs
  const listed = expectStatus(await get("/v1/projects", member.token), 200).data;
  const theirs = listed.find((p) => p.slug === app.slug);
  assert.deepEqual(theirs, {
    id: theirs.id,
    slug: app.slug,
    name: app.name,
    created_at: theirs.created_at,
    role: "member",
    owner: { id: owner.id, name: owner.name },
    suspended: false,
  });
  assert.equal(listed.length, 1, "only the projects the member works in");
  const owned = expectStatus(await get("/v1/projects", owner.token), 200).data;
  assert.deepEqual(
    owned.map((p) => [p.slug, p.role, p.owner.id, p.suspended]).sort(),
    [
      [app.slug, "owner", owner.id, false],
      [site.slug, "owner", owner.id, false],
    ],
  );
  const detail = expectStatus(await get(`/v1/projects/${app.slug}`, member.token), 200);
  assert.deepEqual([detail.role, detail.owner, detail.access], ["member", { name: owner.name }, { scopes: ["read", "write", "translate"] }]);
  assert.deepEqual(expectStatus(await get(`/v1/projects/${app.slug}`, owner.token), 200).role, "owner");
  // a project of the owner the member was not added to stays hidden
  expectError(await get(`/v1/projects/${site.slug}`, member.token), 404, "not_found");
});

test("accepting needs the secret of the invite's link as well as the invited address; declining needs no link", async () => {
  const owner = await newUser("linker");
  const project = await newProject(owner, "linked");
  // whoever registered the invited address sees the invite: sign-up does not prove an address
  const holder = await newUser("holder");
  const other = await newUser("other-account");
  const sent = expectStatus(await invite(owner, holder.email, [project]), 201);
  const token = tokenOf(sent);
  assert.equal((await team(owner)).invites[0].url, sent.url, "the owner can copy the link again");

  // the invitee's list shows the invite without its link or secret
  const seen = expectStatus(await get("/v1/invites", holder.token), 200).data;
  assert.deepEqual(seen.map((i) => Object.keys(i).sort()), [["created_at", "id", "owner", "projects"]]);
  assert.ok(!JSON.stringify(seen).includes(token));

  const wrong = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
  for (const [body, what] of [
    [undefined, "no body"],
    [{}, "no token"],
    [{ token: "" }, "an empty token"],
    [{ token: 42 }, "a token that is not a string"],
    [{ token: wrong }, "a wrong token"],
    [{ token: sent.id }, "the invite's ID"],
  ]) {
    const error = expectError(await post(`/v1/invites/${sent.id}/accept`, body, holder.token), 403, "forbidden", what);
    assert.equal(error.message, "Open the invite link the project owner sent you to accept this invite.", what);
  }
  expectError(await get(`/v1/projects/${project.slug}`, holder.token), 404, "not_found");
  assert.equal((await team(owner)).invites.length, 1, "a refused accept leaves the invite pending");

  // the right secret from another account is refused as before
  expectError(await accept(sent, other, token), 404, "not_found");

  // the right secret and the invited address join
  assert.deepEqual(expectStatus(await accept(sent, holder, token), 200), { projects: [ref(project)] });
  expectStatus(await get(`/v1/projects/${project.slug}`, holder.token), 200);

  // declining needs no link
  const declined = expectStatus(await invite(owner, other.email, [project]), 201);
  expectStatus(await post(`/v1/invites/${declined.id}/decline`, undefined, other.token), 200);
  expectError(await accept(declined, other), 404, "not_found");
});

test("declining or canceling an invite ends it", async () => {
  const { owner, app } = state;
  const decliner = await newUser("decliner");
  const declined = expectStatus(await invite(owner, decliner.email, [app]), 201);
  assert.deepEqual(expectStatus(await post(`/v1/invites/${declined.id}/decline`, undefined, decliner.token), 200), { ok: true });
  expectError(await accept(declined, decliner), 404, "not_found");
  expectError(await get(`/v1/projects/${app.slug}`, decliner.token), 404, "not_found");

  // an invite to an address without an account yet, canceled
  const canceled = expectStatus(await invite(owner, `team-nobody-${RUN}@example.com`, [app]), 201);
  assert.deepEqual(expectStatus(await del(`/v1/team/invites/${canceled.id}`, owner.token), 200), { ok: true });
  expectError(await del(`/v1/team/invites/${canceled.id}`, owner.token), 404, "not_found");
  expectError(await patch(`/v1/team/invites/${canceled.id}`, { projects: [app.slug] }, owner.token), 404, "not_found");
  const now = await team(owner);
  assert.deepEqual([now.seats.used, now.invites], [1, []]);
});

test("a member works in the owner's project like the owner: keys, languages, translations, files, screenshots, webhooks, API keys", async () => {
  const { owner, member, app } = state;
  const at = (path) => `/v1/projects/${app.slug}${path}`;
  expectStatus(await post(at("/languages"), { tag: "vi" }, member.token), 201, "language");
  expectStatus(await post(at("/keys"), { key: "home.title" }, member.token), 201, "key");
  expectStatus(await put(at("/translations"), { key: "home.title", language: "en", text: "Find your bus" }, member.token), 200, "translation");
  expectStatus(await put(at("/translations"), { key: "home.title", language: "vi", text: "Tìm xe buýt" }, member.token), 200, "translation");
  const imported = expectStatus(
    await post(at("/import"), { language: "en", format: "flat-json", data: { "home.start": "Start", "home.stop": "Stop" } }, member.token),
    200,
    "import",
  );
  assert.deepEqual([imported.created_keys, imported.inserted], [2, 2]);
  const exported = expectStatus(await get(at("/export?language=en&format=flat-json"), member.token), 200, "export");
  assert.deepEqual(exported, { "home.start": "Start", "home.stop": "Stop", "home.title": "Find your bus" });
  expectStatus(await get(at("/stats"), member.token), 200, "stats");
  expectStatus(await patch(at(""), { auto_mt: true }, member.token), 200, "auto_mt");
  assert.equal(expectStatus(await get(at(""), owner.token), 200).auto_mt, true);

  // the owner sees what the member wrote
  const vi = expectStatus(await get(at("/translations?language=vi"), owner.token), 200);
  assert.deepEqual(
    vi.data.filter((t) => t.text !== null).map((t) => [t.key, t.text]),
    [["home.title", "Tìm xe buýt"]],
  );

  // screenshots
  const upload = await fetch(`${BASE}${at("/keys/home.title/screenshots")}?filename=team.png`, {
    method: "POST",
    headers: { authorization: `Bearer ${member.token}`, "content-type": "image/png" },
    body: PNG,
  });
  const shot = await upload.json();
  assert.equal(upload.status, 201, JSON.stringify(shot));
  assert.equal(expectStatus(await get(at("/keys/home.title/screenshots"), owner.token), 200).data.length, 1);
  expectStatus(await del(at(`/screenshots/${shot.id}`), member.token), 200, "screenshot delete");

  // webhooks: the owner sees one a member creates, and who created it
  const hook = expectStatus(await post(at("/webhooks"), { url: "http://127.0.0.1:9/team-hook", events: ["key.created"] }, member.token), 201, "webhook");
  assert.deepEqual(
    expectStatus(await get(at("/webhooks"), owner.token), 200).data.map((w) => [w.id, w.created_by, w.paused]),
    [[hook.id, { id: member.id, name: member.name }, false]],
  );
  expectStatus(await patch(at(`/webhooks/${hook.id}`), { active: false }, member.token), 200, "webhook update");
  expectStatus(await del(at(`/webhooks/${hook.id}`), member.token), 200, "webhook delete");

  // an API key a member makes works, and the owner sees it with who created it; the owner's own
  // keys show no creator
  const key = expectStatus(await post(at("/api-keys"), { name: "member-ci", scopes: "read" }, member.token), 201, "API key");
  assert.equal(expectStatus(await get(at(""), key.key), 200).slug, app.slug);
  state.ownerKey = expectStatus(await post(at("/api-keys"), { name: "owner-ci", scopes: "read" }, owner.token), 201, "API key");
  const keys = expectStatus(await get(at("/api-keys"), member.token), 200).data;
  assert.deepEqual(
    [key.id, state.ownerKey.id].map((id) => keys.find((k) => k.id === id)).map(({ name, scopes, created_by, paused }) => ({ name, scopes, created_by, paused })),
    [
      { name: "member-ci", scopes: ["read"], created_by: { id: member.id, name: member.name }, paused: false },
      { name: "owner-ci", scopes: ["read"], created_by: null, paused: false },
    ],
  );
  state.memberKey = key;

  // history names the person behind each change, to the people of the project but not to its keys,
  // which can stand in a public page
  expectStatus(await put(at("/translations"), { key: "home.title", language: "vi", text: "Tìm chuyến xe" }, owner.token), 200, "translation");
  const history = async (token) =>
    expectStatus(await get(at("/translations/history?language=vi&key=home.title"), token), 200).data.map((h) => [h.new_text, h.actor_type, h.user]);
  const named = [
    ["Tìm chuyến xe", "user", { id: owner.id, name: owner.name }],
    ["Tìm xe buýt", "user", { id: member.id, name: member.name }],
  ];
  for (const { token } of [owner, member]) assert.deepEqual(await history(token), named);
  assert.deepEqual(await history(key.key), named.map(([text, type]) => [text, type, null]));

  // the MCP server works on the shared project with the member's token
  const mcp = await call("POST", "/mcp", {
    token: member.token,
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_project", arguments: { project: app.slug } } },
    headers: { accept: "application/json, text/event-stream" },
  });
  assert.equal(mcp.status, 200, JSON.stringify(mcp.body));
  assert.notEqual(mcp.body.result.isError, true, JSON.stringify(mcp.body));
  assert.equal(JSON.parse(mcp.body.result.content[0].text).slug, app.slug);
});

test("a member cannot rename or delete the project or manage its members; the owner sees emails, members do not", async () => {
  const { owner, member, app } = state;
  const at = (path) => `/v1/projects/${app.slug}${path}`;
  const renamed = expectError(await patch(at(""), { name: "Taken over" }, member.token), 403, "forbidden");
  assert.equal(renamed.message, "Only the project's owner can rename it");
  expectError(await patch(at(""), { name: "Taken over", auto_mt: false }, member.token), 403, "forbidden");
  assert.deepEqual([(await get(at(""), owner.token)).body.name, (await get(at(""), owner.token)).body.auto_mt], [app.name, true]);
  expectError(await del(at(""), member.token), 403, "forbidden");
  expectError(await put(at(`/members/${member.id}`), undefined, member.token), 403, "forbidden");
  expectError(await del(at(`/members/${owner.id}`), member.token), 403, "forbidden");
  for (const path of ["/v1/team/members/" + member.id, "/v1/team/invites/" + state.invite.id]) {
    expectError(await del(path, member.token), 404, "not_found", "the member has no team of their own");
  }

  const seenByOwner = expectStatus(await get(at("/members"), owner.token), 200).data;
  assert.deepEqual(seenByOwner, [
    { user_id: owner.id, name: owner.name, email: owner.email, role: "owner", suspended: false, added_at: seenByOwner[0].added_at },
    { user_id: member.id, name: member.name, email: member.email, role: "member", suspended: false, added_at: seenByOwner[1].added_at },
  ]);
  const seenByMember = expectStatus(await get(at("/members"), member.token), 200).data;
  assert.deepEqual(
    seenByMember,
    seenByOwner.map(({ email, ...rest }) => rest),
  );
  // the owner cannot leave their own project
  expectError(await del(at(`/members/${owner.id}`), owner.token), 400, "validation");
  // a project API key manages no members
  expectError(await get(at("/members"), state.memberKey.key), 401, "unauthorized");
});

test("people outside the team get 404 on the owner's projects and their members", async () => {
  const { member, stranger, app, site } = state;
  for (const [res, what] of [
    [await get(`/v1/projects/${app.slug}`, stranger.token), "project"],
    [await get(`/v1/projects/${app.slug}/members`, stranger.token), "members"],
    [await put(`/v1/projects/${app.slug}/translations`, { key: "home.title", language: "en", text: "Mine" }, stranger.token), "write"],
    [await put(`/v1/projects/${app.slug}/members/${stranger.id}`, undefined, stranger.token), "add self"],
    [await del(`/v1/projects/${app.slug}/members/${member.id}`, stranger.token), "remove a member"],
    [await get(`/v1/projects/${site.slug}/members`, member.token), "a project the member is not in"],
  ]) {
    expectError(res, 404, "not_found", what);
  }
  assert.ok(!expectStatus(await get("/v1/projects", stranger.token), 200).data.some((p) => p.slug === app.slug));
});

test("a member can approve a CLI's sign-in to the project; the key is recorded as theirs", async () => {
  const { owner, member, stranger, app } = state;
  // an address of its own, so starting a sign-in does not use the allowance of the other suites
  const started = expectStatus(await post("/v1/auth/device", { project: app.slug }, undefined, { "cf-connecting-ip": "203.0.113.91" }), 201);
  const code = encodeURIComponent(started.user_code);
  assert.deepEqual(expectStatus(await get(`/v1/auth/device/${code}`, member.token), 200).project, ref(app));
  assert.equal(expectStatus(await get(`/v1/auth/device/${code}`, stranger.token), 200).project, null);
  expectError(await post(`/v1/auth/device/${code}/approve`, undefined, stranger.token), 404, "not_found");
  expectStatus(await post(`/v1/auth/device/${code}/approve`, undefined, member.token), 200, "approve");
  const collected = expectStatus(await post("/v1/auth/device/token", { device_code: started.device_code }), 200, "collect");
  assert.equal(expectStatus(await get(`/v1/projects/${app.slug}`, collected.key), 200).slug, app.slug);
  const keys = expectStatus(await get(`/v1/projects/${app.slug}/api-keys`, owner.token), 200).data;
  const approved = keys.filter((k) => ![state.memberKey.id, state.ownerKey.id].includes(k.id));
  assert.deepEqual(approved.map((k) => [k.created_by, k.paused]), [[{ id: member.id, name: member.name }, false]]);
  state.deviceKey = collected.key;
});

test("adding a team member to another project takes no seat; the owner changes their projects", async () => {
  const { owner, member, stranger, app, site } = state;
  const added = expectStatus(await put(`/v1/projects/${site.slug}/members/${member.id}`, undefined, owner.token), 200);
  assert.deepEqual(added, { user_id: member.id, name: member.name, email: member.email, role: "member", suspended: false, added_at: added.added_at });
  // again changes nothing
  assert.deepEqual(expectStatus(await put(`/v1/projects/${site.slug}/members/${member.id}`, undefined, owner.token), 200), added);
  expectError(await put(`/v1/projects/${site.slug}/members/${stranger.id}`, undefined, owner.token), 404, "not_found", "not on the team");
  let now = await team(owner);
  assert.deepEqual([now.seats.used, now.members[0].projects], [1, [ref(app), ref(site)]]);
  expectStatus(await get(`/v1/projects/${site.slug}`, member.token), 200);

  // the projects list is replaced; an empty one keeps the person on the team
  const path = `/v1/team/members/${member.id}`;
  assert.deepEqual(expectStatus(await patch(path, { projects: [site.slug] }, owner.token), 200).projects, [ref(site)]);
  expectError(await get(`/v1/projects/${app.slug}`, member.token), 404, "not_found");
  assert.deepEqual(expectStatus(await patch(path, { projects: [] }, owner.token), 200).projects, []);
  expectError(await get(`/v1/projects/${site.slug}`, member.token), 404, "not_found");
  now = await team(owner);
  assert.deepEqual([now.seats.used, now.members.map((m) => m.user_id)], [1, [member.id]]);
  assert.deepEqual(expectStatus(await get("/v1/projects", member.token), 200).data, []);

  for (const body of [{}, { keep: false }, { projects: "app" }, { projects: [state.strangers.slug] }]) {
    expectError(await patch(path, body, owner.token), 400, "validation", JSON.stringify(body));
  }
  expectError(await patch(`/v1/team/members/${stranger.id}`, { keep: true }, owner.token), 404, "not_found");
  const both = expectStatus(await patch(path, { projects: [app.slug, site.slug], keep: true }, owner.token), 200);
  assert.deepEqual([both.projects, both.suspended], [[ref(app), ref(site)], false]);
  expectStatus(await get(`/v1/projects/${app.slug}`, member.token), 200);
});

test("removing someone from the team, or their leaving, takes their access at once", async () => {
  const { owner, member, app, site } = state;
  assert.deepEqual(expectStatus(await del(`/v1/team/members/${member.id}`, owner.token), 200), { ok: true });
  for (const project of [app, site]) expectError(await get(`/v1/projects/${project.slug}`, member.token), 404, "not_found");
  expectError(await get(`/v1/projects/${app.slug}/members`, member.token), 404, "not_found");
  // the API keys they created stop working, the one from the CLI sign-in they approved too; the
  // owner's keep working, and the list shows theirs as paused
  for (const key of [state.memberKey.key, state.deviceKey]) {
    const refused = expectError(await get(`/v1/projects/${app.slug}`, key), 401, "unauthorized");
    assert.match(refused.message, /the person who created it no longer has access to the project/);
  }
  expectStatus(await get(`/v1/projects/${app.slug}`, state.ownerKey.key), 200);
  const keys = expectStatus(await get(`/v1/projects/${app.slug}/api-keys`, owner.token), 200).data;
  assert.deepEqual(
    keys.map((k) => [k.created_by?.id ?? null, k.paused]).sort(),
    [[member.id, true], [member.id, true], [null, false]].sort(),
  );
  assert.deepEqual((await team(owner)).members, []);
  expectError(await del(`/v1/team/members/${member.id}`, owner.token), 404, "not_found");

  // back on the team in both projects their keys work again; leaving one keeps the other, leaving
  // the last leaves the team
  await join(owner, member, [app, site]);
  for (const key of [state.memberKey.key, state.deviceKey]) expectStatus(await get(`/v1/projects/${app.slug}`, key), 200, "back");
  assert.deepEqual(expectStatus(await del(`/v1/projects/${app.slug}/members/${member.id}`, member.token), 200), { ok: true });
  expectError(await get(`/v1/projects/${app.slug}`, member.token), 404, "not_found");
  expectError(await get(`/v1/projects/${app.slug}`, state.memberKey.key), 401, "unauthorized", "the key of a project they left");
  assert.deepEqual((await team(owner)).members.map((m) => m.projects), [[ref(site)]]);
  expectError(await del(`/v1/projects/${app.slug}/members/${member.id}`, member.token), 404, "not_found", "left already");
  expectStatus(await del(`/v1/projects/${site.slug}/members/${member.id}`, member.token), 200);
  assert.deepEqual(await team(owner), { seats: { allowed: null, used: 0, enforced: false }, members: [], invites: [] });

  // the owner removes a member from one project
  await join(owner, member, [app, site]);
  expectStatus(await del(`/v1/projects/${app.slug}/members/${member.id}`, owner.token), 200);
  expectError(await get(`/v1/projects/${app.slug}`, member.token), 404, "not_found");
  expectStatus(await get(`/v1/projects/${site.slug}`, member.token), 200);
  expectError(await get(`/v1/projects/${app.slug}`, state.memberKey.key), 401, "unauthorized", "the key of a project they were removed from");
  expectStatus(await get(`/v1/projects/${app.slug}`, state.ownerKey.key), 200);
});

test("deleting a project removes its members and invites to it; the people stay on the team", { skip: NEEDS_STATE }, async () => {
  const { owner, member, site } = state;
  const doomed = await newProject(owner, "doomed");
  expectStatus(await put(`/v1/projects/${doomed.slug}/members/${member.id}`, undefined, owner.token), 200);
  const pending = expectStatus(await invite(owner, `team-pending-${RUN}@example.com`, [doomed, site]), 201);
  const id = expectStatus(await get(`/v1/projects/${doomed.slug}`, owner.token), 200).id;
  expectError(await del(`/v1/projects/${doomed.slug}`, member.token), 403, "forbidden");
  expectStatus(await del(`/v1/projects/${doomed.slug}`, owner.token), 200);

  const rows = (table) => d1(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ${literal(id)}`)[0].n;
  assert.deepEqual([rows("project_members"), rows("team_invite_projects")], [0, 0]);
  const now = await team(owner);
  assert.deepEqual(now.members.map((m) => [m.user_id, m.projects]), [[member.id, [ref(site)]]]);
  assert.deepEqual(now.invites.map((i) => [i.id, i.projects]), [[pending.id, [ref(site)]]]);
  expectStatus(await del(`/v1/team/invites/${pending.id}`, owner.token), 200);
});

test("with billing off, an owner invites as many people as they like", async () => {
  const owner = await newUser("many");
  const project = await newProject(owner, "many");
  const count = 12;
  const sent = await Promise.all(Array.from({ length: count }, (_, i) => invite(owner, `team-many-${i}-${RUN}@example.com`, [project])));
  assert.deepEqual([...new Set(sent.map((r) => r.status))], [201]);
  const now = await team(owner);
  assert.deepEqual([now.seats, now.invites.length], [{ allowed: null, used: count, enforced: false }, count]);
});

test("webhooks a member created are not delivered while they have no access, and work again when they are back", async () => {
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
    const owner = await newUser("hooks");
    const member = await newUser("hooker");
    const project = await newProject(owner, "hooks");
    await join(owner, member, [project]);
    const at = (path) => `/v1/projects/${project.slug}${path}`;
    const url = (name) => `http://127.0.0.1:${server.address().port}/${name}`;
    const memberKey = expectStatus(await post(at("/api-keys"), { name: "member-hooks", scopes: "read,write" }, member.token), 201, "key");
    const hook = async (name, token) =>
      expectStatus(await post(at("/webhooks"), { url: url(name), events: ["key.created"] }, token), 201, name).id;
    // one created with the member's project API key is recorded as theirs too
    const hooks = { member: await hook("member", member.token), memberKey: await hook("member-key", memberKey.key), owner: await hook("owner", owner.token) };
    const listed = async () =>
      Object.fromEntries(expectStatus(await get(at("/webhooks"), owner.token), 200).data.map((w) => [w.id, [w.created_by, w.paused]]));
    const byMember = { id: member.id, name: member.name };
    assert.deepEqual(await listed(), { [hooks.member]: [byMember, false], [hooks.memberKey]: [byMember, false], [hooks.owner]: [null, false] });

    // Creates a key and returns the webhooks that got its key.created: once the expected ones have
    // it, a moment more for any other delivery of the same event.
    const deliveredTo = async (key, expected) => {
      expectStatus(await post(at("/keys"), { key }, owner.token), 201, "key");
      const paths = () => received.filter((r) => r.key === key).map((r) => r.path.slice(1)).sort();
      for (let i = 0; i < 40 && paths().length < expected.length; i++) await sleep(250);
      await sleep(500);
      return paths();
    };
    const all = ["member", "member-key", "owner"];
    assert.deepEqual(await deliveredTo("hooks.one", all), all);

    // removed from the project, and so from the team: their webhooks are paused, not deleted
    expectStatus(await del(at(`/members/${member.id}`), owner.token), 200, "remove");
    assert.deepEqual(await listed(), { [hooks.member]: [byMember, true], [hooks.memberKey]: [byMember, true], [hooks.owner]: [null, false] });
    assert.deepEqual(await deliveredTo("hooks.two", ["owner"]), ["owner"]);
    const paused = expectError(await post(at(`/webhooks/${hooks.member}/test`), undefined, owner.token), 409, "conflict");
    assert.match(paused.message, /the person who created it no longer has access to the project/);
    assert.equal(expectStatus(await post(at(`/webhooks/${hooks.owner}/test`), undefined, owner.token), 200).ok, true);
    assert.ok(!received.some((r) => r.path === "/member" && r.key === undefined), "no test delivery reached the paused webhook");
    // their project API key is refused on the MCP endpoint as on /v1
    const mcp = await call("POST", "/mcp", {
      token: memberKey.key,
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      headers: { accept: "application/json, text/event-stream" },
    });
    expectError(mcp, 401, "unauthorized", "MCP");

    // back on the team, everything is delivered again; after they leave, theirs are paused again
    await join(owner, member, [project]);
    assert.deepEqual(await deliveredTo("hooks.three", all), all);
    expectStatus(await post(at(`/webhooks/${hooks.member}/test`), undefined, owner.token), 200, "test delivery");
    expectStatus(await del(at(`/members/${member.id}`), member.token), 200, "leave");
    assert.deepEqual(await deliveredTo("hooks.four", ["owner"]), ["owner"]);
    expectError(await post(at(`/webhooks/${hooks.memberKey}/test`), undefined, owner.token), 409, "conflict");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("whoever points a webhook at a new URL is its creator from then on; project API keys do not see who that is", async () => {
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
    const owner = await newUser("redirect");
    const member = await newUser("redirector");
    const project = await newProject(owner, "redirect");
    await join(owner, member, [project]);
    const at = (path) => `/v1/projects/${project.slug}${path}`;
    const url = (name) => `http://127.0.0.1:${server.address().port}/${name}`;
    const hook = async (name) =>
      expectStatus(await post(at("/webhooks"), { url: url(name), events: ["key.created"] }, owner.token), 201, name).id;
    const first = await hook("owner-first");
    const second = await hook("owner-second");
    const memberKey = expectStatus(await post(at("/api-keys"), { name: "member-redirect", scopes: "read,write" }, member.token), 201, "member key");
    const ownerKey = expectStatus(await post(at("/api-keys"), { name: "owner-redirect", scopes: "read,write" }, owner.token), 201, "owner key");
    const listed = async () =>
      Object.fromEntries(expectStatus(await get(at("/webhooks"), owner.token), 200).data.map((w) => [w.id, [w.url.split("/").pop(), w.created_by, w.paused]]));
    const byMember = { id: member.id, name: member.name };
    // Creates a key and returns the webhooks that got its key.created: once the expected ones have
    // it, a moment more for any other delivery of the same event.
    const deliveredTo = async (key, expected) => {
      expectStatus(await post(at("/keys"), { key }, owner.token), 201, "key");
      const paths = () => received.filter((r) => r.key === key).map((r) => r.path.slice(1)).sort();
      for (let i = 0; i < 40 && paths().length < expected.length; i++) await sleep(250);
      await sleep(500);
      return paths();
    };

    // a member who changes only the events, turns it off and on, or sends the same URL leaves the
    // owner's webhook the owner's
    for (const body of [{ events: ["key.created", "key.deleted"] }, { active: false }, { active: true }, { url: url("owner-first") }]) {
      expectStatus(await patch(at(`/webhooks/${first}`), body, member.token), 200, JSON.stringify(body));
    }
    assert.deepEqual((await listed())[first], ["owner-first", null, false]);

    // a member who points the owner's webhooks at their own server, with their token or with a
    // project API key they created, is their creator from then on
    expectStatus(await patch(at(`/webhooks/${first}`), { url: url("member-first") }, member.token), 200, "redirect");
    expectStatus(await patch(at(`/webhooks/${second}`), { url: url("member-second") }, memberKey.key), 200, "redirect with a key");
    assert.deepEqual(await listed(), { [first]: ["member-first", byMember, false], [second]: ["member-second", byMember, false] });
    assert.deepEqual(await deliveredTo("redirect.one", ["member-first", "member-second"]), ["member-first", "member-second"]);

    // removed from the team, they get nothing more: the webhooks are on hold, and listed as theirs
    expectStatus(await del(`/v1/team/members/${member.id}`, owner.token), 200, "remove");
    assert.deepEqual(await listed(), { [first]: ["member-first", byMember, true], [second]: ["member-second", byMember, true] });
    assert.deepEqual(await deliveredTo("redirect.two", []), []);

    // the owner points them back, with their token or with their own project API key: they are the
    // owner's again and delivered to
    expectStatus(await patch(at(`/webhooks/${first}`), { url: url("owner-first") }, owner.token), 200, "take back");
    expectStatus(await patch(at(`/webhooks/${second}`), { url: url("owner-second") }, ownerKey.key), 200, "take back with a key");
    assert.deepEqual(await listed(), { [first]: ["owner-first", null, false], [second]: ["owner-second", null, false] });
    assert.deepEqual(await deliveredTo("redirect.three", ["owner-first", "owner-second"]), ["owner-first", "owner-second"]);

    // a project API key, which may sit in a public page for the SDK, sees whether each webhook is
    // paused but not who created it
    expectError(await patch(at(`/webhooks/${second}`), { url: url("member-second") }, member.token), 404, "not_found", "no longer a member");
    await join(owner, member, [project]);
    expectStatus(await patch(at(`/webhooks/${second}`), { url: url("member-again") }, member.token), 200, "redirect again");
    expectStatus(await del(at(`/members/${member.id}`), member.token), 200, "leave");
    const seenByKey = expectStatus(await get(at("/webhooks"), ownerKey.key), 200).data;
    assert.deepEqual(
      seenByKey.map((w) => [w.id, Object.keys(w).sort(), w.paused]),
      [
        [first, ["active", "created_at", "events", "id", "paused", "url"], false],
        [second, ["active", "created_at", "events", "id", "paused", "url"], true],
      ],
    );
    assert.ok(!JSON.stringify(seenByKey).includes(member.id));
    assert.ok(!JSON.stringify(seenByKey).includes(member.name));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("webhook URLs are stored normalized, so the owner who sends a member's URL back in another spelling does not take it over", async () => {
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
    const owner = await newUser("spelling");
    const member = await newUser("speller");
    const project = await newProject(owner, "spelling");
    await join(owner, member, [project]);
    const at = (path) => `/v1/projects/${project.slug}${path}`;
    const url = (name) => `http://127.0.0.1:${server.address().port}/${name}`;
    const listed = async () =>
      Object.fromEntries(
        expectStatus(await get(at("/webhooks"), owner.token), 200).data.map((w) => [w.id, [w.url, w.events, w.active, w.created_by, w.paused]]),
      );
    const byMember = { id: member.id, name: member.name };
    // Creates a key and returns the webhooks that got its key.created: once the expected ones have
    // it, a moment more for any other delivery of the same event.
    const deliveredTo = async (key, expected) => {
      expectStatus(await post(at("/keys"), { key }, owner.token), 201, "key");
      const paths = () => received.filter((r) => r.key === key).map((r) => r.path.slice(1)).sort();
      for (let i = 0; i < 40 && paths().length < expected.length; i++) await sleep(250);
      await sleep(500);
      return paths();
    };

    // created with spaces around it and the scheme in capitals: stored, returned and listed as the
    // URL parser writes it
    const created = expectStatus(await post(at("/webhooks"), { url: ` HTTP${url("hooked").slice(4)} `, events: ["key.created"] }, owner.token), 201);
    assert.equal(created.url, url("hooked"));
    const control = expectStatus(await post(at("/webhooks"), { url: url("owner"), events: ["key.created"] }, owner.token), 201).id;
    assert.deepEqual((await listed())[created.id], [url("hooked"), ["key.created"], true, null, false]);

    // a member points it at their server with a space in front: stored without it, and theirs
    expectStatus(await patch(at(`/webhooks/${created.id}`), { url: ` ${url("member")}` }, member.token), 200, "redirect");
    assert.deepEqual((await listed())[created.id], [url("member"), ["key.created"], true, byMember, false]);

    // The owner changes only its events, as the dashboard's Edit dialog sends them, turns it off and
    // on, and sends its URL back as the dialog used to, trimmed, or in another spelling: none of it
    // points the webhook somewhere else, so it stays the member's.
    const events = ["key.created", "key.deleted"];
    for (const body of [
      { events },
      { active: false },
      { active: true },
      { url: url("member"), events },
      { url: `  HTTP${url("member").slice(4)}`, events },
    ]) {
      expectStatus(await patch(at(`/webhooks/${created.id}`), body, owner.token), 200, JSON.stringify(body));
      assert.deepEqual((await listed())[created.id], [url("member"), events, body.active ?? true, byMember, false], JSON.stringify(body));
    }
    assert.deepEqual(await deliveredTo("spelling.one", ["member", "owner"]), ["member", "owner"]);

    // removed from the team, the member gets nothing more, while the owner's own webhook still is
    // delivered to
    expectStatus(await del(`/v1/team/members/${member.id}`, owner.token), 200, "remove");
    assert.deepEqual(await listed(), {
      [created.id]: [url("member"), events, true, byMember, true],
      [control]: [url("owner"), ["key.created"], true, null, false],
    });
    assert.deepEqual(await deliveredTo("spelling.two", ["owner"]), ["owner"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a webhook stored before URLs were normalized stays the owner's when a member sends its URL back as listed", { skip: NEEDS_STATE }, async () => {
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
    const owner = await newUser("legacy");
    const member = await newUser("legacy-member");
    const project = await newProject(owner, "legacy");
    await join(owner, member, [project]);
    const at = (path) => `/v1/projects/${project.slug}${path}`;
    const origin = `http://127.0.0.1:${server.address().port}`;
    const listed = async () =>
      Object.fromEntries(
        expectStatus(await get(at("/webhooks"), owner.token), 200).data.map((w) => [w.id, [w.url, w.events, w.created_by, w.paused]]),
      );
    const byMember = { id: member.id, name: member.name };
    // Creates a key and returns the paths that got its key.created: once the expected ones have it,
    // a moment more for any other delivery of the same event.
    const deliveredTo = async (key, expected) => {
      expectStatus(await post(at("/keys"), { key }, owner.token), 201, "key");
      const paths = () => received.filter((r) => r.key === key).map((r) => r.path).sort();
      for (let i = 0; i < 40 && paths().length < expected.length; i++) await sleep(250);
      await sleep(500);
      return paths();
    };

    // Webhooks as they were stored before URLs were normalized: the URL as it was sent, here with no
    // path or with the scheme in capitals, and no creator recorded. One more holds a URL that does
    // not parse, so none of its spellings is the same address.
    const projectId = expectStatus(await get(at(""), owner.token), 200).id;
    const rawUrls = { echoed: origin, moved: `HTTP${origin.slice(4)}/legacy`, unparsed: "not a url" };
    const ids = Object.fromEntries(Object.keys(rawUrls).map((name) => [name, randomUUID()]));
    d1(
      "INSERT INTO webhooks (id, project_id, url, secret, events) VALUES " +
        Object.keys(rawUrls)
          .map((name) => `(${literal(ids[name])}, ${literal(projectId)}, ${literal(rawUrls[name])}, 'whsec_legacy', 'key.created')`)
          .join(", "),
    );
    assert.deepEqual(await listed(), {
      [ids.echoed]: [origin, ["key.created"], null, false],
      [ids.moved]: [rawUrls.moved, ["key.created"], null, false],
      [ids.unparsed]: ["not a url", ["key.created"], null, false],
    });

    // A member changes the events and sends the URL back exactly as listed, as a client that writes
    // back the object it read does: it is the same address, so the webhook stays the owner's, now
    // stored normalized.
    const events = ["key.created", "key.deleted"];
    expectStatus(await patch(at(`/webhooks/${ids.echoed}`), { url: origin, events }, member.token), 200, "echo");
    assert.deepEqual((await listed())[ids.echoed], [`${origin}/`, events, null, false]);

    // pointing the others somewhere else does make the member their creator
    expectStatus(await patch(at(`/webhooks/${ids.moved}`), { url: `${origin}/member` }, member.token), 200, "redirect");
    expectStatus(await patch(at(`/webhooks/${ids.unparsed}`), { url: `${origin}/member-unparsed` }, member.token), 200, "redirect");
    const all = ["/", "/member", "/member-unparsed"];
    assert.deepEqual(await deliveredTo("legacy.one", all), all);

    // removed from the team, the member gets nothing more, while the owner's webhook still is
    // delivered to
    expectStatus(await del(`/v1/team/members/${member.id}`, owner.token), 200, "remove");
    assert.deepEqual(await listed(), {
      [ids.echoed]: [`${origin}/`, events, null, false],
      [ids.moved]: [`${origin}/member`, ["key.created"], byMember, true],
      [ids.unparsed]: [`${origin}/member-unparsed`, ["key.created"], byMember, true],
    });
    assert.deepEqual(await deliveredTo("legacy.two", ["/"]), ["/"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("a CLI sign-in a member approved gives no key once they have lost access to the project", async () => {
  const owner = await newUser("signin");
  const member = await newUser("signin-member");
  const project = await newProject(owner, "signin");
  await join(owner, member, [project]);
  const keyCount = async () => expectStatus(await get(`/v1/projects/${project.slug}/api-keys`, owner.token), 200).data.length;
  // an address of its own, so starting a sign-in does not use the allowance of the other tests
  const started = expectStatus(await post("/v1/auth/device", { project: project.slug }, undefined, { "cf-connecting-ip": "203.0.113.92" }), 201);
  expectStatus(await post(`/v1/auth/device/${encodeURIComponent(started.user_code)}/approve`, undefined, member.token), 200, "approve");
  const collect = () => post("/v1/auth/device/token", { device_code: started.device_code });

  // removed before the CLI collects: answered as a denied request, and no key takes a slot
  expectStatus(await del(`/v1/team/members/${member.id}`, owner.token), 200, "remove");
  for (let i = 0; i < 2; i++) {
    const refused = expectError(await collect(), 403, "access_denied");
    assert.equal(
      refused.message,
      "The person who approved this sign-in request no longer has access to the project, so it gives no key. Start a new one with `locodeck login --project <slug>` and ask the project's owner or one of its members to approve it.",
    );
  }
  assert.equal(await keyCount(), 0);

  // back before the request expires, the approval holds again: the key is made once
  await join(owner, member, [project]);
  const collected = expectStatus(await collect(), 200, "collect");
  expectStatus(await get(`/v1/projects/${project.slug}`, collected.key), 200, "the key works");
  assert.equal(await keyCount(), 1);
  expectError(await collect(), 410, "expired");
});

// Apps connected through OAuth only reach /v1 through the MCP server's tools, and none of those
// touch teams, so the refusals are checked in process, with the routes mounted as worker/index.ts
// mounts them and a database that fails if anything reaches it.
test("an app connected through OAuth cannot manage a team, answer an invite or leave a project; listing invites needs read", async () => {
  const [{ Hono }, { inviteRoutes, projectMemberRoutes, teamRoutes }] = await Promise.all([import("hono"), import("../worker/team.ts")]);
  const connected = (scopes) => {
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("actor", { type: "user", userId: "user-1", tokenId: "token-1", scopes, oauthClientId: "client-1", oauthClientName: "Agent" });
      await next();
    });
    app.route("/v1/team", teamRoutes);
    app.route("/v1/invites", inviteRoutes);
    app.route("/v1/projects", projectMemberRoutes);
    app.onError((e, c) =>
      typeof e.status === "number"
        ? c.json({ error: { code: e.code, message: e.message } }, e.status)
        : c.json({ error: { code: "internal", message: e.message } }, 500),
    );
    return app;
  };
  const env = {
    DB: new Proxy({}, { get: () => { throw new Error("the database was reached"); } }),
  };
  const send = async (app, method, path, body) => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() };
  };
  const full = connected(["read", "write", "translate"]);
  for (const [method, path, body] of [
    ["POST", "/v1/team/invites", { email: "someone@example.com", projects: ["app"] }],
    ["PATCH", "/v1/team/invites/invite-1", { projects: ["app"] }],
    ["DELETE", "/v1/team/invites/invite-1"],
    ["PATCH", "/v1/team/members/user-2", { keep: true }],
    ["DELETE", "/v1/team/members/user-2"],
    ["POST", "/v1/invites/invite-1/accept", { token: "secret" }],
    ["POST", "/v1/invites/invite-1/decline"],
    ["PUT", "/v1/projects/app/members/user-2"],
    ["DELETE", "/v1/projects/app/members/user-1"],
  ]) {
    const refused = expectError(await send(full, method, path, body), 403, "forbidden", `${method} ${path}`);
    assert.equal(refused.message, "This action needs a signed-in session, not a connected app");
  }
  const unread = expectError(await send(connected(["write"]), "GET", "/v1/invites"), 403, "forbidden");
  assert.equal(unread.message, "Connected app lacks the 'read' scope");
  // with read, the listing goes on to the database
  assert.equal((await send(connected(["read"]), "GET", "/v1/invites")).status, 500);
});
