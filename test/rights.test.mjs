// What each member of a project may do (worker/permissions.ts), end to end against the local server: the
// five rights on every route, the languages they are held to, how the owner gives them, and that no key,
// invite, connected app or sign-in from a terminal does more than the person behind it may do now. The
// last tests run the routes in process on SQLite, where another request can act at a chosen moment.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const RUN = randomBytes(4).toString("hex");
const RIGHTS = ["view", "translate", "review", "edit", "manage"];
// 1x1 transparent PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

async function call(method, path, { token, body, headers = {} } = {}) {
  const json = body !== undefined && !Buffer.isBuffer(body) && typeof body !== "string";
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(json ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: json ? JSON.stringify(body) : body,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const get = (path, token) => call("GET", path, { token });
const post = (path, body, token, headers) => call("POST", path, { body, token, headers });
const put = (path, body, token) => call("PUT", path, { body, token });
const patch = (path, body, token) => call("PATCH", path, { body, token });
const del = (path, token, body) => call("DELETE", path, { token, body });

function expectStatus(res, status, what = "") {
  assert.equal(res.status, status, `${what} ${JSON.stringify(res.body)}`.trim());
  return res.body;
}
function expectError(res, status, code, what = "") {
  expectStatus(res, status, what);
  assert.equal(res.body.error.code, code, what);
  return res.body.error;
}
// A refusal for want of a right: it names the one it takes, and the message says whom to ask.
function expectRefused(res, details, what = "") {
  const error = expectError(res, 403, "forbidden", what);
  assert.deepEqual(error.details, details, what);
  assert.match(error.message, /^(You|The person who made this API key) can .* Ask (the project's owner|somebody who can edit) /, what);
  return error;
}

let people = 0;
async function newUser(name) {
  const email = `rights-${++people}-${RUN}@example.com`;
  const body = expectStatus(await post("/v1/auth/signup", { email, password: "password123", name }), 201, "sign-up");
  return { id: body.user.id, email, name, token: body.token };
}

// A project of `owner` with English as its base language and two languages more.
async function newProject(owner, name) {
  const slug = `rights-${name}-${RUN}`;
  const at = (path = "") => `/v1/projects/${slug}${path}`;
  expectStatus(await post("/v1/projects", { name: `Rights ${name}`, slug, base_language: "en" }, owner.token), 201, "project");
  for (const tag of ["vi", "pt-BR"]) expectStatus(await post(at("/languages"), { tag }, owner.token), 201, "language");
  return { slug, name: `Rights ${name}`, at, owner };
}

const accept = (sent, user) => post(`/v1/invites/${sent.id}/accept`, { token: new URLSearchParams(sent.url.split("?")[1]).get("t") }, user.token);

// Somebody new who may do `permission` in the project, invited with that right.
async function join(project, permission, languages = null, name = permission) {
  const user = await newUser(name);
  const projects = [{ slug: project.slug, permission, languages }];
  expectStatus(await accept(expectStatus(await post("/v1/team/invites", { email: user.email, projects }, project.owner.token), 201), user), 200);
  return user;
}
const setRight = async (project, user, permission, languages = null) =>
  expectStatus(await put(project.at(`/members/${user.id}`), { permission, languages }, project.owner.token), 200, "right");
const apiKey = async (project, user, scopes = "read,write,translate") =>
  expectStatus(await post(project.at("/api-keys"), { name: `${user.name} key`, scopes }, user.token), 201, "API key");

// The texts of a string by language, with their states: { vi: ["Bắt đầu", "translated"], ... }
async function textsOf(project, key, namespace = "default") {
  const page = expectStatus(await get(project.at(`/translations/matrix?languages=en,vi,pt-BR&namespace=${namespace}&q=${key}`), project.owner.token), 200);
  const row = page.data.find((r) => r.key === key);
  if (!row) return null;
  return Object.fromEntries(Object.entries(row.translations).flatMap(([tag, t]) => (t ? [[tag, [t.text, t.state]]] : [])));
}
const keysOf = async (project, namespace = "default") =>
  expectStatus(await get(project.at(`/keys?namespace=${namespace}`), project.owner.token), 200).data.map((k) => k.key);

const state = {};

test("setup: an owner with two projects, and somebody with each right in the first", async () => {
  const owner = await newUser("owner");
  state.app = await newProject(owner, "app");
  state.other = await newProject(owner, "other");
  const data = { "home.title": "Find your bus", "home.start": "Start", "home.stop": "Stop" };
  expectStatus(await post(state.app.at("/import"), { language: "en", format: "flat-json", data }, owner.token), 200);
  expectStatus(await put(state.app.at("/translations"), { key: "home.title", language: "vi", text: "Tìm xe buýt" }, owner.token), 200);
  state.owner = owner;
  for (const right of RIGHTS) state[right] = await join(state.app, right);
});

const threadOn = (language) => (at) => post(at("/comments"), { key: "home.title", language, text: "Is this right?" }, state.owner.token);
const tagged = (at, id) => post(at("/keys"), { key: `tagged.${id}`, tags: [`old-${id}`] }, state.owner.token);
// A string that the owner made and deleted: its id in the trash, and the operation that put it there.
async function thrownAway(at, id) {
  const made = await post(at("/keys"), { key: `trash.${id}` }, state.owner.token);
  if (made.status !== 201) return made;
  const { operation } = expectStatus(await del(at(`/keys/trash.${id}`), state.owner.token), 200);
  const { data } = expectStatus(await get(at(`/trash?search=trash.${id}`), state.owner.token), 200);
  return { status: 201, body: { id: data[0].id, operation } };
}

// A string that the owner wrote with something for the checks to find in each language, and what they find there.
async function withFindings(at, id) {
  const key = `finding.${id}`;
  const made = await put(at("/translations/batch"), { items: [{ key, language: "en", text: "Stop at the the door" }, { key, language: "vi", text: "Dừng ở  cửa" }] }, state.owner.token);
  if (made.status !== 200) return made;
  const { data } = expectStatus(await get(at(`/translations/matrix?languages=en,vi&checks=1&q=${key}`), state.owner.token), 200);
  const { issues } = data.find((row) => row.key === key);
  return { status: 201, body: { key, vi: issues.vi[0], en: issues.en[0] } };
}

// Every route of a project with the right it takes, called with something that works for whoever has it.
// `once` makes what the call uses up, as the owner.
const ROUTES = [
  ["GET /projects/{slug}", "view", (at, token) => get(at(), token)],
  ["GET /languages", "view", (at, token) => get(at("/languages"), token)],
  ["GET /keys", "view", (at, token) => get(at("/keys"), token)],
  ["GET /translations", "view", (at, token) => get(at("/translations?language=vi"), token)],
  ["GET /translations/matrix", "view", (at, token) => get(at("/translations/matrix?languages=en,vi"), token)],
  ["GET /translations/history", "view", (at, token) => get(at("/translations/history?language=vi&key=home.title"), token)],
  ["GET /qa", "view", (at, token) => get(at("/qa?language=vi"), token)],
  ["GET /qa of the base language", "view", (at, token) => get(at("/qa?language=en&ignored=1"), token)],
  ...["vi", "en"].flatMap((language) => [true, false].map((ignored) => [
    `PUT /qa/ignored ${ignored} in ${language}`,
    language === "en" ? "edit" : "translate",
    (at, token, _id, made) => put(at("/qa/ignored"), { key: made.key, language, code: made[language].code, detail: made[language].detail, ignored }, token),
    { once: withFindings, language: language === "en" ? "en" : undefined },
  ])),
  ["POST /qa/read", "translate", (at, token) => post(at("/qa/read"), { language: "vi", limit: 1 }, token), { ai: true }],
  ["POST /qa/read of the base language", "edit", (at, token) => post(at("/qa/read"), { language: "en", limit: 1 }, token), { ai: true, language: "en" }],
  ["GET /memory", "view", (at, token) => get(at("/memory?language=vi&key=home.title"), token)],
  ["GET /memory for a text", "view", (at, token) => get(at("/memory?language=vi&text=Find%20your%20bus"), token)],
  ["GET /stats", "view", (at, token) => get(at("/stats"), token)],
  ["GET /export", "view", (at, token) => get(at("/export?language=vi&format=flat-json"), token)],
  ["POST /export", "view", (at, token) => post(at("/export"), { language: "vi", format: "arb" }, token)],
  ["GET /glossary", "view", (at, token) => get(at("/glossary"), token)],
  ["GET /keys/{key}/screenshots", "view", (at, token) => get(at("/keys/home.title/screenshots"), token)],
  ["GET /members", "view", (at, token) => get(at("/members"), token)],
  ["GET /api-keys", "view", (at, token) => get(at("/api-keys"), token)],
  ["GET /tags", "view", (at, token) => get(at("/tags"), token)],
  ["GET /trash", "view", (at, token) => get(at("/trash"), token)],
  ["GET /operations", "view", (at, token) => get(at("/operations"), token)],
  ["GET /comments", "view", (at, token) => get(at("/comments?key=home.title"), token)],
  ["POST /comments", "view", (at, token) => post(at("/comments"), { key: "home.title", language: "vi", text: "What is this?" }, token)],
  ["POST /comments in a thread", "view", (at, token, _id, thread) => post(at("/comments"), { thread: thread.id, text: "Yes" }, token), { once: threadOn("vi") }],
  ["PATCH /comments/{id} to close a thread of the owner", "translate", (at, token, _id, thread) => patch(at(`/comments/${thread.id}`), { resolved: true }, token), { once: threadOn("vi") }],
  ["PATCH /comments/{id} to close one on a base text", "edit", (at, token, _id, thread) => patch(at(`/comments/${thread.id}`), { resolved: true }, token), { once: threadOn("en"), language: "en" }],
  ["PATCH /comments/{id} to close one on the whole string", "edit", (at, token, _id, thread) => patch(at(`/comments/${thread.id}`), { resolved: true }, token), { once: threadOn(undefined) }],
  ["DELETE /comments/{id} of the owner", "manage", (at, token, _id, thread) => del(at(`/comments/${thread.id}`), token), { once: threadOn("vi") }],
  ["PUT /translations", "translate", (at, token) => put(at("/translations"), { key: "home.start", language: "vi", text: "Bắt đầu" }, token)],
  ["PUT /translations of an empty text", "translate", (at, token) => put(at("/translations"), { key: "home.start", language: "vi", text: "" }, token)],
  ["PUT /translations/batch", "translate", (at, token) => put(at("/translations/batch"), { items: [{ key: "home.start", language: "vi", text: "Khởi hành" }] }, token)],
  ["POST /import", "translate", (at, token) => post(at("/import"), { language: "vi", format: "flat-json", data: { "home.stop": "Dừng" } }, token)],
  // Workers AI may be out of reach where the tests run: any answer but a refusal shows that the caller may
  ["POST /translate", "translate", (at, token) => post(at("/translate"), { language: "vi", keys: ["home.stop"] }, token), { ai: true }],
  ["PUT /translations as reviewed", "review", (at, token) => put(at("/translations"), { key: "home.title", language: "vi", text: "Tìm xe buýt", state: "reviewed" }, token)],
  ["POST /translations/review to send back", "review", (at, token) => post(at("/translations/review"), { key: "home.title", language: "vi", action: "reject" }, token)],
  ["POST /translations/review to approve", "review", (at, token) => post(at("/translations/review"), { key: "home.title", language: "vi", action: "approve" }, token)],
  ["POST /keys", "edit", (at, token, id) => post(at("/keys"), { key: `made.${id}` }, token)],
  ["PUT /translations/batch with a new string", "edit", (at, token, id) => put(at("/translations/batch"), { items: [{ key: `batch.${id}`, language: "vi", text: "Mới" }] }, token)],
  ["POST /import with a new string", "edit", (at, token, id) => post(at("/import"), { language: "vi", format: "flat-json", data: { [`import.${id}`]: "Mới" } }, token)],
  ["PUT /translations of a base text", "edit", (at, token) => put(at("/translations"), { key: "home.start", language: "en", text: "Start now" }, token), { language: "en" }],
  ["PATCH /keys/{key}", "edit", (at, token) => patch(at("/keys/home.title"), { description: "On the first page" }, token)],
  ["DELETE /keys/{key}", "edit", (at, token, id) => del(at(`/keys/gone.${id}`), token), { once: (at, id) => post(at("/keys"), { key: `gone.${id}` }, state.owner.token) }],
  ["DELETE /keys", "edit", (at, token, id) => del(at("/keys"), token, { keys: [`gone.${id}`] }), { once: (at, id) => post(at("/keys"), { key: `gone.${id}` }, state.owner.token) }],
  ["PATCH /glossary", "edit", (at, token) => patch(at("/glossary"), { set: [{ term: "Locodeck", keep: true }] }, token)],
  ["POST /keys/{key}/screenshots", "edit", (at, token) => call("POST", at("/keys/home.title/screenshots"), { token, body: PNG, headers: { "content-type": "image/png" } })],
  [
    "DELETE /screenshots/{id}",
    "edit",
    (at, token, _id, shot) => del(at(`/screenshots/${shot.id}`), token),
    { once: (at) => call("POST", at("/keys/home.title/screenshots"), { token: state.owner.token, body: PNG, headers: { "content-type": "image/png" } }) },
  ],
  ["POST /api-keys", "edit", (at, token) => post(at("/api-keys"), { name: "made in a test" }, token)],
  [
    "DELETE /api-keys/{id} of somebody else",
    "manage",
    (at, token, _id, key) => del(at(`/api-keys/${key.id}`), token),
    { once: (at) => post(at("/api-keys"), { name: "the owner's" }, state.owner.token) },
  ],
  ...[
    ["translate", { action: "copy", from: "en", languages: ["vi"] }],
    ["translate", { action: "clear", languages: ["vi"] }],
    ["edit", { action: "clear", languages: ["en"] }, "en"],
    ["translate", { action: "fix", languages: ["vi"], codes: ["space_mismatch"] }],
    ["edit", { action: "fix", languages: ["en"], codes: ["space_mismatch"] }, "en"],
    ["review", { action: "approve", languages: ["vi"] }],
    ["review", { action: "unapprove", languages: ["vi"] }],
    ["edit", { action: "tag", tags: ["release"] }],
    ["edit", { action: "untag", tags: ["release"] }],
    ["edit", { action: "move", namespace: "moved" }],
    ["edit", { action: "delete" }],
  ].flatMap(([needed, body, language]) =>
    // a look at the count beforehand takes the same right as doing it
    [false, true].map((dry_run) => [
      `POST /bulk to ${body.action} ${language ?? ""}${dry_run ? " (dry run)" : ""}`,
      needed,
      (at, token, id) => post(at("/bulk"), { ...body, dry_run, keys: [{ key: `many.${id}` }] }, token),
      { once: (at, id) => post(at("/keys"), { key: `many.${id}` }, state.owner.token), language },
    ]),
  ),
  ["PATCH /tags/{tag}", "edit", (at, token, id) => patch(at(`/tags/old-${id}`), { tag: `new-${id}` }, token), { once: tagged }],
  ["DELETE /tags/{tag}", "edit", (at, token, id) => del(at(`/tags/old-${id}`), token), { once: tagged }],
  ["POST /trash/restore", "edit", (at, token, _id, trashed) => post(at("/trash/restore"), { ids: [trashed.id] }, token), { once: thrownAway }],
  ["DELETE /trash", "manage", (at, token, _id, trashed) => del(at("/trash"), token, { ids: [trashed.id] }), { once: thrownAway }],
  // what somebody else did takes the right to manage, whatever the action took
  ["POST /operations/{id}/undo of the owner's", "manage", (at, token, _id, trashed) => post(at(`/operations/${trashed.operation}/undo`), {}, token), { once: thrownAway, others: true }],
  ["PATCH /projects/{slug}", "manage", (at, token) => patch(at(), { about: "Bus times" }, token)],
  ...[{ memory_fill: true }, { shares_memory: true }, { checks: { repeated_word: "error" } }].map((setting) => [
    `PATCH /projects/{slug} with ${Object.keys(setting)[0]}`,
    "manage",
    (at, token) => patch(at(), setting, token),
  ]),
  ["POST /languages", "manage", (at, token, id) => post(at("/languages"), { tag: `de-${id}` }, token)],
  ["PATCH /languages/{tag}", "manage", (at, token) => patch(at("/languages/vi"), { name: "Vietnamese" }, token)],
  ["PATCH /languages/{tag} with checks", "manage", (at, token) => patch(at("/languages/vi"), { checks: { repeated_word: "off" } }, token)],
  ["PATCH /languages/{tag} with a note", "manage", (at, token) => patch(at("/languages/vi"), { note: "Call people bạn." }, token)],
  ["DELETE /languages/{tag}", "manage", (at, token, id) => del(at(`/languages/fr-${id}`), token), { once: (at, id) => post(at("/languages"), { tag: `fr-${id}` }, state.owner.token) }],
  ["GET /webhooks", "manage", (at, token) => get(at("/webhooks"), token)],
  ["POST /webhooks", "manage", (at, token) => post(at("/webhooks"), { url: "http://127.0.0.1:9/hook", events: ["key.deleted"] }, token)],
  ...[
    ["PATCH /webhooks/{id}", (at, token, _id, hook) => patch(at(`/webhooks/${hook.id}`), { active: false }, token)],
    ["GET /webhooks/{id}/deliveries", (at, token, _id, hook) => get(at(`/webhooks/${hook.id}/deliveries`), token)],
    ["POST /webhooks/{id}/test", (at, token, _id, hook) => post(at(`/webhooks/${hook.id}/test`), undefined, token)],
    ["DELETE /webhooks/{id}", (at, token, _id, hook) => del(at(`/webhooks/${hook.id}`), token)],
  ].map(([name, run]) => [
    name,
    "manage",
    run,
    { once: (at) => post(at("/webhooks"), { url: "http://127.0.0.1:9/hook", events: ["key.deleted"] }, state.owner.token) },
  ]),
];

test("each right opens the routes it takes and those of the rights before it, and no other", async () => {
  const { at } = state.app;
  for (const [name, needed, run, { once, ai, language, others } = {}] of ROUTES) {
    for (const right of RIGHTS) {
      const what = `${name} with the right to ${right}`;
      const id = randomBytes(3).toString("hex");
      const made = once && (await once(at, id));
      if (made) expectStatus(made, 201, `${what}: setup`);
      const res = await run(at, state[right].token, id, made?.body);
      if (RIGHTS.indexOf(right) >= RIGHTS.indexOf(needed)) {
        if (ai) assert.notEqual(res.status, 403, what);
        else assert.ok(res.status >= 200 && res.status < 300, `${what} ${JSON.stringify(res.body)}`);
        continue;
      }
      const { details } = expectError(res, 403, "forbidden", what);
      assert.equal(details.permission, name.includes("with a new string") && right === "view" ? "translate" : needed, what);
      if (language) assert.equal(details.language, language, what);
      assert.match(res.body.error.message, others ? /Somebody else did this action/ : /Ask (the project's owner|somebody who can edit)/, what);
    }
  }
});

test("every credential is told what it may do; the people and their rights are listed", async () => {
  const { app, other, owner, manage, view } = state;
  const reviewer = await join(app, "review", ["VI", "pt-br", "vi"], "two languages");
  const theirs = { permission: "review", languages: ["vi", "pt-BR"] };
  const scopes = ["read", "write", "translate"];
  const access = async (token) => expectStatus(await get(app.at(), token), 200).access;
  assert.deepEqual(await access(owner.token), { scopes, permission: "manage", languages: null });
  assert.deepEqual(await access(manage.token), { scopes, permission: "manage", languages: null });
  assert.deepEqual(await access(view.token), { scopes, permission: "view", languages: null });
  assert.deepEqual(await access(reviewer.token), { scopes, ...theirs });
  assert.deepEqual(await access((await apiKey(app, owner, "read")).key), { scopes: ["read"], permission: "manage", languages: null });

  const listed = expectStatus(await get("/v1/projects", reviewer.token), 200).data;
  assert.deepEqual(listed.map((p) => [p.slug, p.role, p.permission, p.languages]), [[app.slug, "member", "review", ["vi", "pt-BR"]]]);
  const owned = expectStatus(await get("/v1/projects", owner.token), 200).data;
  assert.deepEqual(owned.map((p) => [p.role, p.permission, p.languages]), [["owner", "manage", null], ["owner", "manage", null]]);

  // members see each other's rights too
  for (const token of [owner.token, view.token]) {
    const members = expectStatus(await get(app.at("/members"), token), 200).data;
    assert.deepEqual(
      members.map((m) => [m.name, m.role, m.permission, m.languages]),
      [["owner", "owner", "manage", null], ...RIGHTS.map((r) => [r, "member", r, null]), ["two languages", "member", "review", ["vi", "pt-BR"]]],
    );
  }
  const team = expectStatus(await get("/v1/team", owner.token), 200);
  assert.deepEqual(team.members.find((m) => m.user_id === reviewer.id).projects, [{ slug: app.slug, name: app.name, ...theirs }]);
  expectError(await get(other.at(), reviewer.token), 404, "not_found", "a project they are not in");
});

test("an invite's rights can change until it is accepted, and then they are the person's", async () => {
  const { app, other, owner } = state;
  const user = await newUser("invited");
  const row = (project, permission, languages = null) => ({ slug: project.slug, name: project.name, permission, languages });
  const projects = [{ slug: app.slug, permission: "translate", languages: ["VI"] }, other.slug];
  const sent = expectStatus(await post("/v1/team/invites", { email: user.email, projects }, owner.token), 201);
  // a project named by its slug alone is one to manage, as before there were rights
  const first = [row(app, "translate", ["vi"]), row(other, "manage")];
  assert.deepEqual(sent.projects, first);
  const seen = async () => expectStatus(await get("/v1/invites", user.token), 200).data[0].projects;
  assert.deepEqual(await seen(), first);
  assert.deepEqual(expectStatus(await get("/v1/team", owner.token), 200).invites[0].projects, first);

  // the slug alone keeps the right the invite has, another right replaces it, and a project can go
  const change = async (list) => expectStatus(await patch(`/v1/team/invites/${sent.id}`, { projects: list }, owner.token), 200).projects;
  assert.deepEqual(await change([app.slug, { slug: other.slug, permission: "view" }]), [row(app, "translate", ["vi"]), row(other, "view")]);
  assert.deepEqual(await change([{ slug: app.slug, permission: "review", languages: ["pt-BR"] }]), [row(app, "review", ["pt-BR"])]);
  assert.deepEqual(await change([app.slug, other.slug]), [row(app, "review", ["pt-BR"]), row(other, "manage")]);
  assert.deepEqual(await change([app.slug, { slug: other.slug, permission: "translate" }]), [row(app, "review", ["pt-BR"]), row(other, "translate")]);
  // the person invited cannot change it
  expectError(await patch(`/v1/team/invites/${sent.id}`, { projects: [{ slug: app.slug, permission: "manage" }] }, user.token), 404, "not_found");

  assert.deepEqual(expectStatus(await accept(sent, user), 200), { projects: [app, other].map(({ slug, name }) => ({ slug, name })) });
  const listed = async () =>
    Object.fromEntries(expectStatus(await get("/v1/projects", user.token), 200).data.map((p) => [p.slug, [p.permission, p.languages]]));
  assert.deepEqual(await listed(), { [app.slug]: ["review", ["pt-BR"]], [other.slug]: ["translate", null] });
  // the invite is used up: it does not bring the right back once the owner has lowered it
  await setRight(app, user, "view");
  expectError(await accept(sent, user), 404, "not_found");
  assert.deepEqual((await listed())[app.slug], ["view", null]);

  // on the team, the list of their projects works the same way
  const member = async (list) => expectStatus(await patch(`/v1/team/members/${user.id}`, { projects: list }, owner.token), 200).projects;
  assert.deepEqual(await member([app.slug, { slug: other.slug, permission: "edit", languages: ["vi"] }]), [row(app, "view"), row(other, "edit", ["vi"])]);
  assert.deepEqual(await member([other.slug]), [row(other, "edit", ["vi"])]);
  assert.deepEqual(await listed(), { [other.slug]: ["edit", ["vi"]] });

  // PUT without a right adds them to manage, and leaves somebody who is there as they are
  const path = app.at(`/members/${user.id}`);
  for (const body of [undefined, {}]) {
    assert.deepEqual([expectStatus(await put(path, body, owner.token), 200)].map((m) => [m.permission, m.languages]), [["manage", null]]);
  }
  const lowered = expectStatus(await put(path, { permission: "translate", languages: ["vi"] }, owner.token), 200);
  assert.deepEqual([lowered.role, lowered.permission, lowered.languages], ["member", "translate", ["vi"]]);
  assert.deepEqual(expectStatus(await put(path, undefined, owner.token), 200), lowered);
  // without languages a right is for every one of them, also one added later
  assert.equal(expectStatus(await put(path, { permission: "translate" }, owner.token), 200).languages, null);
});

test("a right that is not one is refused, and never becomes another", async () => {
  const { app, other, owner, view } = state;
  const path = app.at(`/members/${view.id}`);
  expectStatus(await post(other.at("/languages"), { tag: "ja" }, owner.token), 201);
  const refused = [
    [{ permission: "admin" }, "permission"],
    [{ permission: "owner" }, "permission"],
    [{ permission: null }, "permission"],
    [{ permision: "view" }, "permission"],
    [{ languages: ["vi"] }, "permission"],
    ...["translate", "review", "edit"].map((permission) => [{ permission, languages: [] }, "languages"]),
    ...["view", "manage"].flatMap((permission) => [[{ permission, languages: ["vi"] }, "languages"], [{ permission, languages: [] }, "languages"]]),
    [{ permission: "translate", languages: "vi" }, "languages"],
    [{ permission: "translate", languages: [["vi"]] }, "languages"],
    [{ permission: "translate", languages: ["vi", "xx"] }, "languages"],
    // a language of another project of the owner is none of this one
    [{ permission: "translate", languages: ["ja"] }, "languages"],
  ];
  const email = `rights-nobody-${RUN}@example.com`;
  for (const [body, field] of refused) {
    const item = { slug: app.slug, ...body };
    for (const res of [
      await put(path, body, owner.token),
      await patch(`/v1/team/members/${view.id}`, { projects: [item] }, owner.token),
      await post("/v1/team/invites", { email, projects: [item] }, owner.token),
    ]) {
      assert.equal(expectError(res, 400, "validation", JSON.stringify(body)).details.field, field, JSON.stringify(body));
    }
  }
  // a project named twice could mean either right
  const twice = [app.slug, { slug: app.slug, permission: "view" }];
  for (const projects of [twice, [...twice].reverse()]) {
    assert.equal(expectError(await post("/v1/team/invites", { email, projects }, owner.token), 400, "validation").details.field, "projects");
  }
  // a body that was cut short is no empty one, which would let them manage the project
  for (const body of ['{"permission": "view"', "[]", '"view"']) {
    expectError(await call("PUT", path, { token: owner.token, body, headers: { "content-type": "application/json" } }), 400, "validation", body);
  }
  const now = expectStatus(await get(app.at("/members"), owner.token), 200).data.find((m) => m.user_id === view.id);
  assert.deepEqual([now.permission, now.languages], ["view", null]);
  assert.ok(!expectStatus(await get("/v1/team", owner.token), 200).invites.some((i) => i.email === email));
});

test("nobody gives themselves another right", async () => {
  const { app, owner } = state;
  const project = await newProject(owner, "climb");
  const user = await join(project, "translate", ["vi"], "climber");
  const key = (await apiKey(project, owner, "read,write,translate")).key;
  const manage = { slug: project.slug, permission: "manage" };
  const own = `/members/${user.id}`;
  for (const [res, status, what] of [
    [await put(project.at(own), { permission: "manage" }, user.token), 403, "their own row"],
    [await put(project.at(own), undefined, user.token), 403, "their own row without a body"],
    [await patch(`/v1/team/members/${user.id}`, { projects: [manage] }, user.token), 404, "their row on the owner's team"],
    [await post("/v1/team/invites", { email: `rights-friend-${RUN}@example.com`, projects: [manage] }, user.token), 400, "an invite to it"],
    [await put(project.at(own), { permission: "manage" }, key), 401, "a key of the project"],
    [await get(app.at(), user.token), 404, "another project of the same owner"],
    [await put(app.at("/translations"), { key: "home.title", language: "vi", text: "Của tôi" }, user.token), 404, "writing there"],
  ]) {
    expectStatus(res, status, what);
  }
  assert.deepEqual(expectStatus(await get(project.at(), user.token), 200).access.permission, "translate");

  // leaving is theirs, and does not come with a way back in
  expectStatus(await del(project.at(own), user.token), 200, "leave");
  expectError(await put(project.at(own), undefined, user.token), 404, "not_found");
});

test("a right for one language writes no other, on every route that writes texts", async () => {
  const project = await newProject(state.owner, "languages");
  const { at, owner } = project;
  const en = { a: "Apple", b: "Pear" };
  expectStatus(await post(at("/import"), { language: "en", format: "flat-json", data: en }, owner.token), 200);
  for (const language of ["vi", "pt-BR"]) {
    expectStatus(await put(at("/translations"), { key: "a", language, text: `a in ${language}` }, owner.token), 200);
  }
  const before = { a: await textsOf(project, "a"), b: await textsOf(project, "b") };
  const only = {};
  for (const right of ["translate", "review", "edit"]) only[right] = await join(project, right, ["vi"], `${right} vi`);

  for (const [right, user] of Object.entries(only)) {
    // their key is held to the same language
    const tokens = [user.token, ...(right === "edit" ? [(await apiKey(project, user)).key] : [])];
    for (const token of tokens) {
      for (const [tag, permission] of [["pt-BR", "translate"], ["PT-br", "translate"], ["en", "edit"]]) {
        const language = tag === "en" ? "en" : "pt-BR";
        const write = (body) => ({ key: "a", language: tag, ...body });
        const what = `${right} in vi, writing ${tag}`;
        const details = { permission, language };
        expectRefused(await put(at("/translations"), write({ text: "Mine" }), token), details, what);
        expectRefused(await put(at("/translations"), write({ text: "" }), token), details, `${what}: clearing`);
        const items = [{ key: "b", language: "vi", text: "Lê" }, write({ text: "Mine" })];
        expectRefused(await put(at("/translations/batch"), { items }, token), details, `${what}: batch`);
        for (const options of [{}, { create_keys: false }, { only_missing: true }, { dry_run: true }]) {
          const file = { language: tag, format: "flat-json", data: { a: "Mine" }, ...options };
          expectRefused(await post(at("/import"), file, token), details, `${what}: import ${JSON.stringify(options)}`);
        }
        expectRefused(await post(at("/translate"), { language: tag }, token), details, `${what}: AI`);
        expectRefused(await post(at("/qa/read"), { language: tag }, token), details, `${what}: reading`);
        expectRefused(await put(at("/qa/ignored"), write({ code: "empty_target", detail: "x", ignored: true }), token), details, `${what}: ignoring`);
        if (right !== "translate") {
          const review = { permission: tag === "en" ? "edit" : "review", language };
          expectRefused(await post(at("/translations/review"), write({ action: "approve" }), token), review, `${what}: approve`);
          expectRefused(await put(at("/translations"), write({ text: "a in pt-BR", state: "reviewed" }), token), review, `${what}: as reviewed`);
        }
      }
    }
  }
  // the batch with a language that was fine and one that was not wrote neither
  assert.deepEqual({ a: await textsOf(project, "a"), b: await textsOf(project, "b") }, before);

  // in their own language each of them writes, whatever the case of its tag
  for (const [i, user] of Object.values(only).entries()) {
    expectStatus(await put(at("/translations"), { key: "a", language: "VI", text: `Táo ${i}` }, user.token), 200);
    assert.deepEqual((await textsOf(project, "a")).vi, [`Táo ${i}`, "translated"]);
  }
  expectStatus(await post(at("/translations/review"), { key: "a", language: "vi", action: "approve" }, only.review.token), 200);

  // Whoever edits in one language still adds, renames and deletes strings, without a base text of theirs
  const token = only.edit.token;
  expectStatus(await post(at("/keys"), { key: "c" }, token), 201);
  expectStatus(await put(at("/translations/batch"), { items: [{ key: "d", language: "vi", text: "Mận" }] }, token), 200);
  expectRefused(
    await put(at("/translations/batch"), { items: [{ key: "e", language: "en", text: "Plum" }, { key: "e", language: "vi", text: "Mận" }] }, token),
    { permission: "edit", language: "en" },
  );
  expectStatus(await patch(at("/keys/c"), { key: "c2" }, token), 200);
  expectStatus(await del(at("/keys/c2"), token), 200);
  assert.deepEqual(await keysOf(project), ["a", "b", "d"]);
  // the glossary is theirs to edit, with the translations of its terms in their language
  const terms = (set) => patch(at("/glossary"), { set }, token);
  expectStatus(await patch(at("/glossary"), { set: [{ term: "Bus", translations: { "pt-BR": "Ônibus" } }] }, owner.token), 200);
  // sending what is there back changes nothing, so it is no text of another language
  expectStatus(await terms([{ term: "Bus", note: "The vehicle", translations: { vi: "Xe buýt", "pt-BR": "Ônibus" } }]), 200);
  for (const entry of [{ term: "Bus", translations: { "pt-BR": "Autocarro" } }, { term: "Bus", keep: true }, { term: "Car", translations: { "pt-BR": "Carro" } }]) {
    expectRefused(await terms([entry]), { permission: "translate", language: "pt-BR" }, JSON.stringify(entry));
  }
  assert.deepEqual(
    expectStatus(await get(at("/glossary"), token), 200).data.map((t) => [t.term, t.note, t.keep, t.translations]),
    [["Bus", "The vehicle", false, { "pt-BR": "Ônibus", vi: "Xe buýt" }]],
  );
});

test("whoever may only translate writes to strings that exist: a new one refuses the whole request, and is named", async () => {
  const project = await newProject(state.owner, "strings");
  const { at, owner } = project;
  expectStatus(await post(at("/import"), { language: "en", format: "flat-json", data: { a: "Apple", b: "Pear" } }, owner.token), 200);
  const translator = await join(project, "translate", ["vi"], "translator");
  const absent = (key, namespace = "default") => ({ permission: "edit", namespace, key });

  // the batch names the first string that does not exist, in the order they were sent
  const item = (key, text, namespace) => ({ key, language: "vi", text, ...(namespace ? { namespace } : {}) });
  const items = [item("a", "Táo"), item("z", "Mới", "shop"), item("y", "Mới"), item("b", "Lê")];
  const error = expectRefused(await put(at("/translations/batch"), { items }, translator.token), absent("z", "shop"));
  assert.match(error.message, /'z' does not exist in namespace 'shop'/);
  // the same name in another namespace is another string
  expectRefused(await put(at("/translations/batch"), { items: [item("a", "Táo", "shop")] }, translator.token), absent("a", "shop"));
  const file = (data, options) => ({ language: "vi", format: "flat-json", data, ...options });
  for (const options of [{}, { create_keys: true }, { only_missing: true }, { dry_run: true }]) {
    expectRefused(await post(at("/import"), file({ a: "Táo", y: "Mới", x: "Mới" }, options), translator.token), absent("y"), JSON.stringify(options));
  }
  expectError(await put(at("/translations"), item("y", "Mới"), translator.token), 404, "not_found");
  assert.deepEqual([await keysOf(project), await keysOf(project, "shop")], [["a", "b"], []]);
  assert.deepEqual([(await textsOf(project, "a")).vi, (await textsOf(project, "b")).vi], [undefined, undefined], "nothing was written");

  // more names than one look at the database takes: the one that is new is the last
  const many = Object.fromEntries(Array.from({ length: 620 }, (_, i) => [`n${i}`, `Text ${i}`]));
  expectStatus(await post(at("/import"), { language: "en", format: "flat-json", namespace: "many", data: many }, owner.token), 200);
  expectRefused(await post(at("/import"), file({ ...many, last: "Mới" }, { namespace: "many" }), translator.token), absent("last", "many"));

  // strings that exist take their texts, and with create_keys false the others are passed over
  const batch = expectStatus(await put(at("/translations/batch"), { items: [item("a", "Táo")] }, translator.token), 200);
  assert.deepEqual(batch.results.map((r) => [r.created_keys, r.inserted]), [[0, 1]]);
  const imported = expectStatus(await post(at("/import"), file({ b: "Lê", y: "Mới" }, { create_keys: false }), translator.token), 200);
  assert.deepEqual([imported.created_keys, imported.inserted, imported.skipped], [0, 1, 1]);
  const tried = expectStatus(await post(at("/import"), file({ a: "Quả táo", b: "Lê" }, { dry_run: true }), translator.token), 200);
  assert.deepEqual([tried.updated, tried.unchanged, tried.new_keys], [1, 1, []]);
  assert.deepEqual([(await textsOf(project, "a")).vi, (await textsOf(project, "b")).vi], [["Táo", "translated"], ["Lê", "translated"]]);

  // a file that describes its strings brings the texts alone: describing one takes the right to edit
  const arb = JSON.stringify({ "@@locale": "vi", a: "Trái táo", "@a": { description: "A fruit" } });
  const describe = (user) => post(at("/import"), { language: "vi", format: "arb", data: arb }, user.token);
  const description = async () => expectStatus(await get(at("/keys"), owner.token), 200).data.find((k) => k.key === "a").description;
  expectStatus(await describe(translator), 200);
  assert.deepEqual([(await textsOf(project, "a")).vi[0], await description()], ["Trái táo", ""]);
  expectStatus(await describe(owner), 200);
  assert.equal(await description(), "A fruit");
});

test("approving a text, and taking an approval away, take the right to review", async () => {
  const project = await newProject(state.owner, "reviews");
  const { at, owner } = project;
  expectStatus(await post(at("/import"), { language: "en", format: "flat-json", data: { a: "Apple" } }, owner.token), 200);
  const translator = await join(project, "translate", ["vi"], "translator");
  const reviewer = await join(project, "review", ["vi"], "reviewer");
  const write = (user, body) => put(at("/translations"), { key: "a", language: "vi", ...body }, user.token);
  const now = async () => (await textsOf(project, "a")).vi;
  const review = { permission: "review" };

  expectRefused(await write(translator, { text: "Táo", state: "reviewed" }), review, "a new text as reviewed");
  assert.equal(await now(), undefined);
  // whatever else they send as its state, a text they write is translated
  expectStatus(await write(translator, { text: "Táo", state: "untranslated" }), 200);
  assert.deepEqual(await now(), ["Táo", "translated"]);

  expectStatus(await write(reviewer, { text: "Táo", state: "reviewed" }), 200);
  for (const sent of ["translated", "untranslated"]) {
    expectRefused(await write(translator, { text: "Táo", state: sent }), review, `the same text as ${sent}`);
    assert.deepEqual(await now(), ["Táo", "reviewed"]);
  }
  // sending the text back as it is leaves its approval, by every way there is
  assert.equal(expectStatus(await write(translator, { text: "Táo" }), 200).changed, false);
  expectStatus(await put(at("/translations/batch"), { items: [{ key: "a", language: "vi", text: "Táo" }] }, translator.token), 200);
  expectStatus(await post(at("/import"), { language: "vi", format: "flat-json", data: { a: "Táo" } }, translator.token), 200);
  assert.deepEqual(await now(), ["Táo", "reviewed"]);
  for (const action of ["approve", "reject"]) {
    expectRefused(await post(at("/translations/review"), { key: "a", language: "vi", action }, translator.token), review, action);
  }
  // a text they change needs a review again
  expectStatus(await write(translator, { text: "Quả táo", state: "translated" }), 200);
  assert.deepEqual(await now(), ["Quả táo", "translated"]);

  expectStatus(await write(reviewer, { text: "Quả táo", state: "reviewed" }), 200);
  expectStatus(await write(reviewer, { text: "Quả táo", state: "translated" }), 200);
  assert.deepEqual(await now(), ["Quả táo", "translated"]);
});

test("a project API key does what its creator may do now, and no more than its scopes", async () => {
  const project = await newProject(state.owner, "keys");
  const { at, owner } = project;
  expectStatus(await post(at("/import"), { language: "en", format: "flat-json", data: { a: "Apple" } }, owner.token), 200);
  const editor = await join(project, "edit", null, "editor");
  const second = await join(project, "edit", null, "second");
  const manager = await join(project, "manage", null, "manager");
  const key = await apiKey(project, editor);
  const readOnly = await apiKey(project, editor, "read");
  const theirs = await apiKey(project, second);
  const owners = await apiKey(project, owner);
  const write = (token, language, text) => put(at("/translations"), { key: "a", language, text }, token);
  const access = async (token) => expectStatus(await get(at(), token), 200).access;

  assert.deepEqual(await access(key.key), { scopes: ["read", "write", "translate"], permission: "edit", languages: null });
  expectStatus(await post(at("/keys"), { key: "b" }, key.key), 201);
  // managing is not theirs to give a key, nor writing with one that only reads
  expectRefused(await post(at("/languages"), { tag: "ja" }, key.key), { permission: "manage" });
  expectRefused(await get(at("/webhooks"), key.key), { permission: "manage" });
  assert.match(expectError(await write(readOnly.key, "vi", "Táo"), 403, "forbidden").message, /lacks the 'write' scope/);

  // the key follows every change of the right at once
  await setRight(project, editor, "translate", ["vi"]);
  assert.deepEqual(await access(key.key), { scopes: ["read", "write", "translate"], permission: "translate", languages: ["vi"] });
  expectStatus(await write(key.key, "vi", "Táo"), 200);
  const refused = expectRefused(await write(key.key, "pt-BR", "Maçã"), { permission: "translate", language: "pt-BR" });
  assert.match(refused.message, /^The person who made this API key can translate in this project, but not in 'pt-BR'\./);
  expectRefused(await write(key.key, "en", "Apples"), { permission: "edit", language: "en" });
  expectRefused(await post(at("/keys"), { key: "c" }, key.key), { permission: "edit" });
  expectRefused(await del(at("/keys/b"), key.key), { permission: "edit" });
  expectRefused(await put(at("/translations/batch"), { items: [{ key: "c", language: "vi", text: "Mới" }] }, key.key), { permission: "edit", namespace: "default", key: "c" });
  await setRight(project, editor, "view");
  expectRefused(await write(key.key, "vi", "Quả táo"), { permission: "translate" });
  expectRefused(await post(at("/translate"), { language: "vi" }, key.key), { permission: "translate" });
  expectStatus(await get(at("/export?language=vi&format=flat-json"), key.key), 200, "reading goes on");
  await setRight(project, editor, "edit");
  expectStatus(await write(key.key, "pt-BR", "Maçã"), 200);
  // the owner's key is held to its scopes alone
  expectStatus(await post(at("/languages"), { tag: "ja" }, owners.key), 201);

  // each sees and revokes their own keys, and whoever manages the project all of them
  const listed = async (user) => expectStatus(await get(at("/api-keys"), user.token), 200).data.map((k) => k.id).sort();
  const all = [key.id, readOnly.id, theirs.id, owners.id].sort();
  assert.deepEqual(await listed(editor), [key.id, readOnly.id].sort());
  for (const user of [owner, manager]) assert.deepEqual(await listed(user), all);
  for (const id of [theirs.id, owners.id]) expectRefused(await del(at(`/api-keys/${id}`), editor.token), { permission: "manage" });
  expectError(await del(at("/api-keys/nothing"), editor.token), 404, "not_found");
  assert.deepEqual(await listed(owner), all);
  // also when they could not make one any more
  await setRight(project, editor, "view");
  expectRefused(await del(at(`/api-keys/${owners.id}`), editor.token), { permission: "manage" });
  expectStatus(await del(at(`/api-keys/${readOnly.id}`), editor.token), 200);
  expectStatus(await del(at(`/api-keys/${theirs.id}`), manager.token), 200);
  // a key of the project opens no other one
  expectError(await get(state.app.at(), key.key), 403, "forbidden");
});

test("approving a sign-in from a terminal makes a key, so it takes the right to edit, also when the key is collected", async () => {
  const project = await newProject(state.owner, "device");
  const { at, slug, owner } = project;
  const user = await join(project, "translate", ["vi"], "approver");
  const start = async () => expectStatus(await post("/v1/auth/device", { project: slug }, undefined, { "cf-connecting-ip": "192.0.2.108" }), 201);
  const decide = (started, action) => post(`/v1/auth/device/${encodeURIComponent(started.user_code)}/${action}`, undefined, user.token);
  const collect = (started) => post("/v1/auth/device/token", { device_code: started.device_code });
  const keys = async () => expectStatus(await get(at("/api-keys"), owner.token), 200).data.length;

  const started = await start();
  expectRefused(await decide(started, "approve"), { permission: "edit" });
  assert.equal(expectStatus(await collect(started), 202).status, "pending", "the owner can still approve it");
  expectStatus(await decide(await start(), "deny"), 200, "turning one away gives nobody anything");

  // approved while they could edit, collected when they cannot any more
  await setRight(project, user, "edit", ["vi"]);
  expectStatus(await decide(started, "approve"), 200);
  await setRight(project, user, "review", ["vi"]);
  const refused = expectError(await collect(started), 403, "access_denied");
  assert.match(refused.message, /can no longer make API keys for the project/);
  assert.equal(await keys(), 0);
  // with the right back the approval holds again, and the key is held to their language
  await setRight(project, user, "edit", ["vi"]);
  const { key } = expectStatus(await collect(started), 200);
  assert.deepEqual(expectStatus(await get(at(), key), 200).access, { scopes: ["read", "write"], permission: "edit", languages: ["vi"] });
  expectRefused(await post(at("/import"), { language: "en", format: "flat-json", data: { a: "Apple" } }, key), { permission: "edit", language: "en" });
});

// The access token of an app that `user` lets in, registered and allowed as the consent page does it.
async function connectedApp(user, address) {
  const redirect = "http://127.0.0.1:9/callback";
  const client = expectStatus(
    await post("/oauth/register", { client_name: "Agent", redirect_uris: [redirect], token_endpoint_auth_method: "none" }, undefined, { "cf-connecting-ip": address }),
    201,
  );
  const verifier = randomBytes(32).toString("base64url");
  const asked = new URL("/oauth/authorize", BASE);
  asked.search = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: redirect,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    scope: "read write translate",
    resource: `${BASE}/mcp`,
  }).toString();
  const consent = (await fetch(asked, { redirect: "manual" })).headers.get("location").split("/").pop();
  const allowed = expectStatus(await post(`/v1/oauth/requests/${consent}/approve`, undefined, user.token), 200);
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: new URL(allowed.redirect_to).searchParams.get("code"),
    code_verifier: verifier,
    client_id: client.client_id,
    redirect_uri: redirect,
  });
  const granted = await call("POST", "/oauth/token", { body: form.toString(), headers: { "content-type": "application/x-www-form-urlencoded" } });
  return expectStatus(granted, 200).access_token;
}

// What a tool of the MCP server answers, which is where a connected app's token works.
async function mcpTool(token, name, args) {
  const res = await post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, token, { accept: "application/json, text/event-stream" });
  const { isError, content } = expectStatus(res, 200).result;
  return { ok: !isError, text: content[0].text };
}

test("a connected app and a personal token act with the right their user has now", async () => {
  const project = await newProject(state.owner, "apps");
  const { at, slug, owner } = project;
  expectStatus(await post(at("/import"), { language: "en", format: "flat-json", data: { a: "Apple" } }, owner.token), 200);
  const user = await join(project, "edit", null, "agent user");
  const app = await connectedApp(user, "192.0.2.109");
  const pat = expectStatus(await post("/v1/auth/tokens", { name: "script" }, user.token), 201).token;

  const tool = (token, name, args) => mcpTool(token, name, { project: slug, ...args });
  const item = (key, language, text) => ({ items: [{ key, language, text }] });
  for (const token of [app, pat]) {
    await setRight(project, user, "edit");
    assert.equal((await tool(token, "set_translations", item("a", "pt-BR", "Maçã"))).ok, true);

    await setRight(project, user, "translate", ["vi"]);
    assert.equal((await tool(token, "set_translations", item("a", "vi", "Táo"))).ok, true);
    for (const [name, args, message] of [
      ["set_translations", item("a", "pt-BR", "Outra"), /You can translate in this project, but not in 'pt-BR'/],
      ["set_translations", item("new", "vi", "Mới"), /not add strings to it\. Nothing was written: 'new' does not exist/],
      ["review_translation", { key: "a", language: "vi", action: "approve" }, /this takes the right to review/],
      ["delete_key", { key: "a", confirm: true }, /this takes the right to edit/],
    ]) {
      const answer = await tool(token, name, args);
      assert.equal(answer.ok, false, name);
      assert.match(answer.text, message, name);
    }
    await setRight(project, user, "view");
    assert.equal((await tool(token, "set_translations", item("a", "vi", "Khác"))).ok, false);
    assert.equal((await tool(token, "list_translations", { languages: ["vi"] })).ok, true);
  }
  assert.deepEqual(await textsOf(project, "a"), { en: ["Apple", "translated"], vi: ["Táo", "translated"], "pt-BR": ["Maçã", "translated"] });
});

test("an action on many strings writes only in the caller's languages, and is taken back only with the right it took", async () => {
  const project = await newProject(state.owner, "many");
  const { at, owner } = project;
  for (const [language, data] of Object.entries({ en: { a: "Apple", b: "Pear" }, vi: { a: "Táo", b: "Lê" }, "pt-BR": { a: "Maçã", b: "Pera" } })) {
    expectStatus(await post(at("/import"), { language, format: "flat-json", data }, owner.token), 200);
  }
  const all = async () => ({ a: await textsOf(project, "a"), b: await textsOf(project, "b") });
  const before = await all();
  const translator = await join(project, "translate", ["vi"], "translator vi");
  const editor = await join(project, "edit", ["vi"], "editor vi");
  const bulk = (user, body) => post(at("/bulk"), { filter: {}, ...body }, user.token);
  const undo = (user, operation) => post(at(`/operations/${operation}/undo`), {}, user.token);

  // one language that is not theirs refuses all of it, however the languages are named
  for (const dry_run of [true, false]) {
    const fix = { action: "fix", codes: ["space_mismatch"], languages: ["vi", "pt-BR"] };
    for (const body of [{ action: "clear", languages: ["vi", "pt-BR"] }, { action: "copy", from: "vi", languages: ["PT-br"] }, fix]) {
      for (const user of [translator, editor]) expectRefused(await bulk(user, { ...body, dry_run }), { permission: "translate", language: "pt-BR" }, body.action);
    }
    for (const user of [translator, editor]) expectRefused(await bulk(user, { action: "clear", languages: ["vi", "en"], dry_run }), { permission: "edit", language: "en" });
    expectRefused(await bulk(translator, { action: "approve", languages: ["vi"], dry_run }), { permission: "review" });
    expectRefused(await bulk(editor, { action: "approve", languages: ["vi", "pt-BR"], dry_run }), { permission: "review", language: "pt-BR" });
  }
  assert.deepEqual(await all(), before);
  // the languages of a filter are those it looks at, which reading allows
  const looked = { action: "copy", from: "pt-BR", languages: ["vi"], filter: { search: "Maçã", languages: ["pt-BR"] } };
  const copied = expectStatus(await bulk(translator, looked), 200);
  assert.deepEqual([copied.changed, (await all()).a.vi], [1, ["Maçã", "translated"]]);

  // whoever lost the right that an action took does not take it back; whoever manages the project does
  await setRight(project, translator, "view");
  expectRefused(await undo(translator, copied.operation), { permission: "translate" });
  await setRight(project, translator, "translate", ["pt-BR"]);
  expectRefused(await undo(translator, copied.operation), { permission: "translate", language: "vi" });
  assert.equal(expectError(await undo(editor, copied.operation), 403, "forbidden").details.permission, "manage");
  await setRight(project, translator, "translate", ["vi"]);
  assert.equal(expectStatus(await undo(translator, copied.operation), 200).undone, 1);
  assert.deepEqual(await all(), before);

  // tags are for the strings a request adds, so they come to nothing for whoever adds none
  const items = [{ key: "a", language: "vi", text: "Trái táo" }];
  expectStatus(await put(at("/translations/batch"), { items, tags: ["mine"] }, translator.token), 200);
  expectStatus(await post(at("/import"), { language: "vi", format: "flat-json", data: { b: "Trái lê" }, tags: ["mine"] }, translator.token), 200);
  assert.deepEqual(expectStatus(await get(at("/tags"), owner.token), 200).data, []);
  // an API key of a translator, made when they could still edit, is held to the same
  const key = await apiKey(project, editor);
  await setRight(project, editor, "translate", ["vi"]);
  const asKey = { token: key.key };
  for (const body of [{ action: "delete" }, { action: "tag", tags: ["x"] }, { action: "move", namespace: "x" }]) expectRefused(await bulk(asKey, body), { permission: "edit" }, body.action);
  expectRefused(await bulk(asKey, { action: "clear", languages: ["pt-BR"] }), { permission: "translate", language: "pt-BR" });
  assert.deepEqual(await keysOf(project), ["a", "b"]);
});

test("the memory shows the texts of projects that the caller can open, and of no other, whoever calls", async () => {
  const owner = await newUser("memory owner");
  const stranger = await newUser("stranger");
  // the same base text in each, with another approved translation
  const texts = { shop: null, open: "Chọn vé", hidden: "Chọn vé bí mật", closed: "Chọn vé riêng", foreign: "Chọn vé lạ" };
  const projects = {};
  for (const [name, text] of Object.entries(texts)) {
    const project = (projects[name] = await newProject(name === "foreign" ? stranger : owner, `memory-${name}`));
    const { token } = project.owner;
    const items = [{ key: "choose", language: "en", text: "Choose a ticket" }, ...(text ? [{ key: "choose", language: "vi", text }] : [])];
    expectStatus(await put(project.at("/translations/batch"), { items }, token), 200);
    if (text) expectStatus(await post(project.at("/translations/review"), { key: "choose", language: "vi", action: "approve" }, token), 200);
  }
  const { shop, open, hidden, closed, foreign } = projects;
  expectStatus(await patch(closed.at(), { shares_memory: false }, owner.token), 200);
  const tmx = (text) => `<tmx version="1.4"><header srclang="en"/><body><tu><tuv xml:lang="en"><seg>Choose a ticket</seg></tuv><tuv xml:lang="vi"><seg>${text}</seg></tuv></tu></body></tmx>`;
  expectStatus(await post("/v1/memory/import", { name: "agency.tmx", data: tmx("Chọn vé tệp") }, owner.token), 200);
  expectStatus(await post("/v1/memory/import", { name: "stranger.tmx", data: tmx("Chọn vé tệp lạ") }, stranger.token), 200);

  // Where the matches come from. Nothing else of the answer may name what the caller cannot open either.
  const FILE = "agency.tmx";
  const seen = async (token, project, what) => {
    const answers = [];
    for (const query of ["key=choose", "text=Choose%20a%20ticket", "text=choose%20a%20TICKET!"]) {
      const { data } = expectStatus(await get(project.at(`/memory?language=vi&${query}`), token), 200, what);
      const from = data.map((match) => (match.from.type === "file" ? match.from.name : match.from.project)).sort();
      const others = Object.entries(projects).filter(([, { slug }]) => !from.includes(slug));
      const said = JSON.stringify(data);
      for (const [name, { slug, name: title }] of others) {
        assert.ok(!said.includes(slug) && !said.includes(title), `${what} is told of ${name}`);
        assert.ok(!texts[name] || !data.some(({ text }) => text === texts[name]), `${what} is shown the text of ${name}`);
      }
      assert.ok(data.every((match) => !("by_person" in match)));
      answers.push(from);
    }
    // by its own key a string is no match of itself, and a text has every one
    const [byKey, ...byText] = answers.map((from) => from.filter((name) => name !== project.slug));
    for (const from of byText) assert.deepEqual(from, byKey, what);
    return byKey;
  };
  const both = await join(shop, "edit", null, "in both");
  expectStatus(await put(open.at(`/members/${both.id}`), { permission: "view" }, owner.token), 200);
  const pat = expectStatus(await post("/v1/auth/tokens", { name: "script" }, both.token), 201).token;
  const app = await connectedApp(both, "192.0.2.111");

  assert.deepEqual(await seen(owner.token, shop, "the owner"), [FILE, open.slug, hidden.slug].sort());
  for (const [who, token] of Object.entries({ session: both.token, "personal token": pat })) {
    assert.deepEqual(await seen(token, shop, `a member's ${who}`), [FILE, open.slug].sort());
  }
  // a key belongs to its project, whoever made it
  for (const user of [owner, both]) {
    assert.deepEqual(await seen((await apiKey(shop, user)).key, shop, `a key of ${user.name}`), [FILE]);
    const reading = await get(shop.at("/memory?language=vi&key=choose"), (await apiKey(shop, user, "read")).key);
    assert.match(expectError(reading, 403, "forbidden").message, /such a key may be public/);
  }
  // a project that keeps its texts to itself still sees its own, and what the others share
  assert.deepEqual(await seen(owner.token, closed, "the owner in the closed project"), [FILE, open.slug, hidden.slug].sort());
  const own = expectStatus(await get(closed.at("/memory?language=vi&text=Choose%20a%20ticket"), owner.token), 200).data;
  assert.ok(own.some((match) => match.from.project === closed.slug));
  assert.deepEqual(await seen(stranger.token, foreign, "another account"), ["stranger.tmx"]);
  expectError(await get(shop.at("/memory?language=vi&key=choose"), stranger.token), 404, "not_found");

  // what fills by itself is held to the same: the batch says how many texts the memory had
  const approved = async (project, key, en, vi) => {
    expectStatus(await put(project.at("/translations/batch"), { items: [{ key, language: "en", text: en }, { key, language: "vi", text: vi }] }, owner.token), 200);
    expectStatus(await post(project.at("/translations/review"), { key, language: "vi", action: "approve" }, owner.token), 200);
  };
  await approved(open, "print", "Print the ticket", "In vé");
  await approved(hidden, "print", "Print the ticket", "In vé bí mật");
  await approved(hidden, "cancel", "Cancel the ticket", "Hủy vé");
  await approved(closed, "refund", "Refund the ticket", "Hoàn vé");
  let n = 0;
  const fills = async (token, text) => {
    const key = `filled${n++}`;
    const { from_memory } =
      token === app
        ? JSON.parse((await mcpTool(app, "set_translations", { project: shop.slug, language: "en", items: [{ key, text }] })).text)
        : expectStatus(await put(shop.at("/translations/batch"), { items: [{ key, language: "en", text }] }, token), 200);
    const vi = (await textsOf(shop, key)).vi?.[0] ?? null;
    assert.equal(from_memory, vi === null ? 0 : 1);
    return vi;
  };
  const key = (await apiKey(shop, owner)).key;
  for (const [text, expected] of [
    // two approved translations differ for the owner, and the member sees one of them alone
    ["Print the ticket", { owner: null, member: "In vé", app: "In vé", key: null }],
    ["Cancel the ticket", { owner: "Hủy vé", member: null, app: null, key: null }],
    ["Refund the ticket", { owner: null, member: null, app: null, key: null }],
  ]) {
    // each looks at strings without a translation, so that nothing of the project itself counts
    const got = { owner: await fills(owner.token, text), member: await fills(both.token, text), app: await fills(app, text), key: await fills(key, text) };
    assert.deepEqual(got, expected, text);
  }

  // who loses a project loses its texts at once, also where the project stops sharing them
  expectStatus(await del(open.at(`/members/${both.id}`), owner.token), 200);
  assert.deepEqual(await seen(both.token, shop, "a member who left a project"), [FILE]);
  await approved(open, "exchange", "Exchange the ticket", "Đổi vé");
  assert.deepEqual([await fills(app, "Exchange the ticket"), await fills(owner.token, "Exchange the ticket")], [null, "Đổi vé"]);
  expectStatus(await patch(hidden.at(), { shares_memory: false }, owner.token), 200);
  assert.deepEqual(await seen(owner.token, shop, "the owner after that"), [FILE, open.slug].sort());
  expectStatus(await del(shop.at(`/members/${both.id}`), owner.token), 200);
  expectError(await get(shop.at("/memory?language=vi&key=choose"), both.token), 404, "not_found");
  // a language that is their own does not open the entries of the owner's files
  assert.deepEqual(expectStatus(await get("/v1/memory", both.token), 200).data, []);
  expectError(await get("/v1/memory", key), 401, "unauthorized");
});

test("renaming and deleting a project and its people stay with the owner, whatever right a member has", async () => {
  const { app, manage, view } = state;
  for (const [res, what] of [
    [await patch(app.at(), { name: "Mine now" }, manage.token), "rename"],
    [await del(app.at(), manage.token), "delete"],
    [await put(app.at(`/members/${view.id}`), { permission: "manage" }, manage.token), "another's right"],
    [await del(app.at(`/members/${view.id}`), manage.token), "remove somebody"],
  ]) {
    assert.match(expectError(res, 403, "forbidden", what).message, /^Only the project's owner can /, what);
  }
});

test("a language that is gone does nothing in a right, and counts again when it is back", async () => {
  const project = await newProject(state.owner, "gone");
  const { at, owner } = project;
  expectStatus(await post(at("/import"), { language: "en", format: "flat-json", data: { a: "Apple" } }, owner.token), 200);
  const user = await join(project, "translate", ["pt-BR"], "one language");
  const access = async () => expectStatus(await get(at(), user.token), 200).access.languages;
  expectStatus(await del(at("/languages/pt-BR"), owner.token), 200);
  // the list is not empty and not every language: they write nothing now
  assert.deepEqual(await access(), ["pt-BR"]);
  expectRefused(await put(at("/translations"), { key: "a", language: "vi", text: "Táo" }, user.token), { permission: "translate", language: "vi" });
  expectError(await put(at("/translations"), { key: "a", language: "pt-BR", text: "Maçã" }, user.token), 404, "not_found");
  expectStatus(await post(at("/languages"), { tag: "pt-br" }, owner.token), 201);
  expectStatus(await put(at("/translations"), { key: "a", language: "pt-br", text: "Maçã" }, user.token), 200);

  // made the base language, its texts are the source, and those take the right to edit
  expectStatus(await patch(at("/languages/pt-br"), { is_base: true }, owner.token), 200);
  expectRefused(await put(at("/translations"), { key: "a", language: "pt-br", text: "Outra" }, user.token), { permission: "edit", language: "pt-br" });
});

// ---------- in process ----------

const sqlite = await import("node:sqlite").catch(() => null);
const NO_SQLITE = !sqlite && "this Node has no node:sqlite";

// The D1 binding over SQLite in memory, with a project that has English, Vietnamese and Japanese, and one
// string in English. `before` is told the SQL of each call before it runs, as a request that comes in
// between; `calls` counts what D1 counts: a statement on its own, and a batch as one.
function database() {
  const db = new sqlite.DatabaseSync(":memory:");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(new URL(file, migrations), "utf8"));
  db.exec(`
    INSERT INTO users (id, email, name, password_hash) VALUES ('owner', 'owner@example.com', 'Owner', 'x'), ('member', 'member@example.com', 'Member', 'x');
    INSERT INTO projects (id, slug, name, owner_id, auto_mt) VALUES ('project-1', 'app', 'App', 'owner', 1);
    INSERT INTO languages (id, project_id, tag, name, is_base) VALUES ('en', 'project-1', 'en', 'English', 1), ('vi', 'project-1', 'vi', 'Vietnamese', 0), ('ja', 'project-1', 'ja', 'Japanese', 0);
    INSERT INTO keys (id, project_id, namespace, key) VALUES ('key-a', 'project-1', 'default', 'a');
    INSERT INTO translations (id, key_id, language_id, text, state) VALUES ('a-en', 'key-a', 'en', 'Apple', 'translated');
    INSERT INTO team_members (owner_id, user_id, seat_order, joined_at) VALUES ('owner', 'member', 1, '2026-01-01T00:00:00.000Z');
  `);
  const binding = { sqlite: db, calls: 0, before: () => {} };
  const run = (sql, params) => {
    const prepared = db.prepare(sql);
    if (prepared.columns().length === 0) return { results: [], meta: { changes: Number(prepared.run(...params).changes) } };
    return { results: prepared.all(...params), meta: { changes: 0 } };
  };
  const counted = (sql, act) => {
    binding.calls++;
    binding.before(sql);
    return act();
  };
  const statement = (sql, params = []) => ({
    sql,
    params,
    bind: (...values) => statement(sql, values),
    all: async () => counted(sql, () => run(sql, params)),
    run: async () => counted(sql, () => run(sql, params)),
    first: async () => counted(sql, () => run(sql, params).results[0] ?? null),
  });
  binding.prepare = (sql) => statement(sql);
  binding.batch = async (statements) =>
    counted(statements.map((s) => s.sql).join(";\n"), () => {
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => run(s.sql, s.params));
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    });
  return binding;
}
const member = (db, permission, languages = null) =>
  db.sqlite
    .prepare("INSERT OR REPLACE INTO project_members (project_id, user_id, permission, languages) VALUES ('project-1', 'member', ?, ?)")
    .run(permission, languages && JSON.stringify(languages));
const cell = (db, language, text, cellState = "translated") =>
  db.sqlite
    .prepare("INSERT INTO translations (id, key_id, language_id, text, state) VALUES (?1, 'key-a', ?1, ?2, ?3) ON CONFLICT DO UPDATE SET text = ?2, state = ?3")
    .run(language, text, cellState);
const cells = (db) =>
  Object.fromEntries(db.sqlite.prepare("SELECT language_id, text, state FROM translations ORDER BY language_id").all().map((t) => [t.language_id, [t.text, t.state]]));

// Calls a route of the project as the member and waits for what it does afterwards.
async function asMember(db, ai, method, path, body) {
  const [{ Hono }, { catalogRoutes }, { transferRoutes }] = await Promise.all([
    import("hono"),
    import("../worker/routes/catalog.ts"),
    import("../worker/routes/transfer.ts"),
  ]);
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("actor", { type: "user", userId: "member", tokenId: "token-1" });
    await next();
  });
  app.route("/v1/projects", catalogRoutes);
  app.route("/v1/projects", transferRoutes);
  app.onError((e, c) => c.json({ error: { code: e.code ?? "internal", message: e.message, details: e.details } }, e.status ?? 500));
  const background = [];
  const res = await app.request(
    `/v1/projects/app${path}`,
    { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    { DB: db, AI: ai },
    { waitUntil: (work) => background.push(work), passThroughOnException() {} },
  );
  while (background.length) await Promise.all(background.splice(0));
  return { status: res.status, body: await res.json() };
}

// Workers AI as worker/translate.ts calls it: every text is `answer`, and `asked` counts the calls.
const model = (answer) => {
  const ai = {
    asked: 0,
    async run(_name, { messages }) {
      ai.asked++;
      const translations = JSON.parse(messages[1].content).texts.map(({ n }) => ({ n, text: answer }));
      return { choices: [{ message: { content: JSON.stringify({ translations }) } }] };
    },
  };
  return ai;
};

test("an approval that comes in while a translator's write is on its way stays", { skip: NO_SQLITE }, async () => {
  const write = (db, body) => asMember(db, undefined, "PUT", "/translations", { key: "a", language: "vi", ...body });

  // approved after the route has read the text as translated, by a write that says so
  const approved = database();
  member(approved, "translate", ["vi"]);
  cell(approved, "vi", "Táo");
  approved.before = (sql) => /SELECT key_id, language_id, text, state, words/.test(sql) && cell(approved, "vi", "Táo", "reviewed");
  assert.deepEqual(expectStatus(await write(approved, { text: "Táo", state: "translated" }), 200), { ok: true, changed: false });
  assert.deepEqual(cells(approved).vi, ["Táo", "reviewed"]);

  // somebody else saves the very text of the translator, and approves it, just before the write runs
  const saved = database();
  member(saved, "translate", ["vi"]);
  cell(saved, "vi", "Táo");
  saved.before = (sql) => /UPDATE translations SET text/.test(sql) && cell(saved, "vi", "Quả táo", "reviewed");
  expectStatus(await write(saved, { text: "Quả táo", state: "translated" }), 200);
  assert.deepEqual(cells(saved).vi, ["Quả táo", "reviewed"]);
});

test("a string that is deleted while a translator writes to it is not made again", { skip: NO_SQLITE }, async () => {
  for (const [method, path, body] of [
    ["PUT", "/translations/batch", { items: [{ key: "a", language: "vi", text: "Táo" }] }],
    ["POST", "/import", { language: "vi", format: "flat-json", data: { a: "Táo" } }],
  ]) {
    const db = database();
    member(db, "translate", ["vi"]);
    // after the look at which strings exist, before the write reads them
    db.before = (sql) => /k\.description = '' AS bare/.test(sql) && db.sqlite.exec("DELETE FROM translations; DELETE FROM keys");
    expectStatus(await asMember(db, undefined, method, path, body), 200, path);
    assert.deepEqual([db.sqlite.prepare("SELECT COUNT(*) AS n FROM keys").get().n, cells(db)], [0, {}], path);
  }
});

test("AI writes only in the caller's languages, and a base text fills every language for whoever may write it", { skip: NO_SQLITE }, async () => {
  const db = database();
  member(db, "translate", ["vi"]);
  const ai = model("Táo");
  const fill = (language, keys) => asMember(db, ai, "POST", "/translate", { language, keys });
  expectRefused(await fill("ja"), { permission: "translate", language: "ja" });
  assert.equal(ai.asked, 0, "refused before the model is asked");
  assert.equal(expectStatus(await fill("vi"), 200).translated, 1);
  assert.deepEqual(cells(db), { en: ["Apple", "translated"], vi: ["Táo", "translated"] });

  // the model writes an approved text just as it was: a translator does not take its approval away with that
  cell(db, "vi", "Táo", "reviewed");
  assert.equal(expectStatus(await fill("vi", ["a"]), 200).translated, 0);
  assert.deepEqual(cells(db).vi, ["Táo", "reviewed"]);
  member(db, "review", ["vi"]);
  expectStatus(await fill("vi", ["a"]), 200);
  assert.deepEqual(cells(db).vi, ["Táo", "translated"]);

  // automatic translation is the project's: whoever edits in English alone sets it off for all languages
  member(db, "edit", ["en"]);
  expectRefused(await fill("ja"), { permission: "translate", language: "ja" });
  expectStatus(await asMember(db, model("りんご"), "PUT", "/translations", { key: "a", language: "en", text: "An apple" }), 200);
  assert.deepEqual(cells(db), { en: ["An apple", "translated"], ja: ["りんご", "translated"], vi: ["Táo", "translated"] });
});

test("knowing what a caller may do costs no query of its own", { skip: NO_SQLITE }, async () => {
  const [{ getProjectForActor }, { resolveActor }, { sha256hex }] = await Promise.all([
    import("../worker/core.ts"),
    import("../worker/auth.ts"),
    import("../worker/util.ts"),
  ]);
  const db = database();
  member(db, "review", ["vi"]);
  const env = { DB: db };
  const cost = async (act) => {
    const before = db.calls;
    const result = await act();
    return [db.calls - before, result];
  };
  const as = (userId) => cost(async () => (await getProjectForActor(env, { type: "user", userId, tokenId: "t" }, "app")).access);
  assert.deepEqual(await as("owner"), [1, { permission: "manage", languages: null }]);
  assert.deepEqual(await as("member"), [2, { permission: "review", languages: ["vi"] }]);

  // A key's right comes with the lookup of the key, whoever made it; one from before creators were
  // recorded is the owner's. (The time a key was used is written besides.)
  const recent = new Date().toISOString();
  for (const [createdBy, access] of [
    ["member", { permission: "review", languages: ["vi"] }],
    ["owner", { permission: "manage", languages: null }],
    [null, { permission: "manage", languages: null }],
  ]) {
    const key = `ldk_prj_${createdBy}`;
    db.sqlite
      .prepare("INSERT INTO api_keys (id, project_id, name, key_hash, scopes, created_by, last_used_at) VALUES (?, 'project-1', 'key', ?, 'read,write', ?, ?)")
      .run(key, await sha256hex(key), createdBy, recent);
    const [calls, seen] = await cost(async () => (await getProjectForActor(env, await resolveActor(env, `Bearer ${key}`), "app")).access);
    assert.deepEqual([calls, seen], [2, access], String(createdBy));
  }
});
