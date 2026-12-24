// The translation memory over the API (worker/routes/memory.ts, worker/memory/fill.ts): what stands beside a
// string, empty translations that it fills before AI is asked, and the entries of TMX files. In process
// (test/sqlite-d1.mjs), which shows what is stored and lets another request act in between. Who sees which
// project with real credentials is in test/rights.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { BILLING, NO_SQLITE, database, model, mounted } from "./sqlite-d1.mjs";

const options = { skip: NO_SQLITE };
const load = (path) => (NO_SQLITE ? {} : import(path));
const { bulkRoutes } = await load("../worker/routes/bulk.ts");
const { catalogRoutes } = await load("../worker/routes/catalog.ts");
const { memoryRoutes, projectMemoryRoutes } = await load("../worker/routes/memory.ts");
const { projectRoutes } = await load("../worker/routes/projects.ts");
const { transferRoutes } = await load("../worker/routes/transfer.ts");
const { trashRoutes } = await load("../worker/routes/trash.ts");
const { readTmx } = await load("../worker/memory/tmx.ts");
const { WriteMeter } = await load("../worker/limits.ts");

const OWNER = { type: "user", userId: "user-1", tokenId: "token-1" };
const MEMBER = { type: "user", userId: "user-2", tokenId: "token-2" };
const STRANGER = { type: "user", userId: "user-3", tokenId: "token-3" };
// a connected app acts for its user, with the scopes they gave it
const appOf = (user, scopes = ["read", "write", "translate"]) => ({ ...user, scopes, oauthClientId: "app-1", oauthClientName: "Agent" });
const keyOf = (scopes = ["read", "write", "translate"]) => ({
  type: "api_key", projectId: "project-1", apiKeyId: "key-1", ownerId: "user-1", scopes, createdBy: null, creator: null, access: { permission: "manage", languages: null },
});

// Calls a route and waits for what it does afterwards. `meter` is what counts the rows of the request.
async function send(db, method, path, body, { actor = OWNER, ai = null, vars = {}, meter = null, raw = false } = {}) {
  const routes = new Hono();
  if (meter) routes.use("*", async (c, next) => (c.set("writeMeter", meter), next()));
  routes.route("/projects", projectRoutes);
  for (const each of [catalogRoutes, projectMemoryRoutes, transferRoutes, bulkRoutes, trashRoutes]) routes.route("/projects", each);
  routes.route("/memory", memoryRoutes);
  const background = [];
  const res = await mounted("/v1", routes, actor).request(
    `/v1${path.startsWith("/memory/") || /^\/memory(\?|$)/.test(path) ? path : `/projects${path.startsWith("@") ? `/${path.slice(1)}` : `/core${path}`}`}`,
    { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) },
    { ...vars, DB: db, AI: ai },
    { waitUntil: (promise) => background.push(promise), passThroughOnException() {} },
  );
  const answer = raw && res.ok ? { status: res.status, body: await res.text(), headers: res.headers } : { status: res.status, body: await res.json() };
  while (background.length) await Promise.all(background.splice(0));
  return answer;
}
const ok = async (...args) => {
  const res = await send(...args);
  assert.ok(res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};
const problem = async (...args) => {
  const { status, body } = await send(...args);
  return [status, body.error?.code];
};
const rows = (db, sql, ...params) => db.sqlite.prepare(sql).all(...params).map((row) => ({ ...row }));
// what the memory has for a string of the project: core's is under its path, the account's under /memory
const beside = async (db, query, how) => (await ok(db, "GET", `/memory${query}`.replace("/memory?", "@core/memory?"), undefined, how)).data;

// Another project with base texts and their translations into Vietnamese, approved unless they say otherwise.
function project(db, slug, texts, { owner = "user-1", base = "en", language = "vi", shares = 1, state = "reviewed", mt = 0 } = {}) {
  const run = (sql, ...params) => db.sqlite.prepare(sql).run(...params);
  run("INSERT INTO projects (id, slug, name, owner_id, shares_memory) VALUES (?, ?, ?, ?, ?)", slug, slug, `The ${slug}`, owner, shares);
  run("INSERT INTO languages (id, project_id, tag, name, is_base) VALUES (?, ?, ?, ?, 1)", `${slug}-base`, slug, base, base);
  run("INSERT INTO languages (id, project_id, tag, name, is_base) VALUES (?, ?, ?, ?, 0)", `${slug}-into`, slug, language, language);
  Object.entries(texts).forEach(([source, text], i) => {
    run("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, ?, 'default', ?)", `${slug}-${i}`, slug, `key${i}`);
    run("INSERT INTO translations (id, key_id, language_id, text, state) VALUES (?, ?, ?, ?, 'translated')", `${slug}-${i}-b`, `${slug}-${i}`, `${slug}-base`, source);
    run("INSERT INTO translations (id, key_id, language_id, text, state, mt) VALUES (?, ?, ?, ?, ?, ?)", `${slug}-${i}-t`, `${slug}-${i}`, `${slug}-into`, text, state, mt);
  });
}
// The owner's database with a member of their team, and somebody who has nothing to do with them.
function account(beforeBatch) {
  const db = database(beforeBatch);
  db.sqlite.exec(`
    INSERT INTO users (id, email, name, password_hash) VALUES ('user-2', 'member@example.com', 'Member', 'x'), ('user-3', 'stranger@example.com', 'Stranger', 'x');
    INSERT INTO team_members (owner_id, user_id, seat_order, joined_at) VALUES ('user-1', 'user-2', 1, '2026-01-01T00:00:00.000Z');
    INSERT INTO project_members (project_id, user_id, permission) VALUES ('project-1', 'user-2', 'edit');
  `);
  return db;
}
const letIn = (db, slug) => db.sqlite.prepare("INSERT INTO project_members (project_id, user_id, permission) VALUES (?, 'user-2', 'view')").run(slug);
const textOf = (db, key, language = "vi") => {
  const row = db.sqlite.prepare("SELECT t.text, t.state, t.mt FROM translations t JOIN keys k ON k.id = t.key_id WHERE k.project_id = 'project-1' AND k.key = ? AND t.language_id = ?").get(key, `lang-${language}`);
  return row ? { ...row } : null;
};
const historyOf = (db, key) =>
  rows(db, "SELECT h.new_text, h.actor_type, h.actor_id, h.actor_name FROM translation_history h JOIN translations t ON t.id = h.translation_id JOIN keys k ON k.id = t.key_id WHERE k.project_id = 'project-1' AND k.key = ? AND t.language_id = 'lang-vi' ORDER BY h.rowid", key);
const FILLED = (text) => ({ text, state: "translated", mt: 0 });
const batch = (texts, language = "en") => ({ items: Object.entries(texts).map(([key, text]) => ({ key, language, text })) });

// Strings of the project that have no text yet.
const strings = (db, ...keys) => {
  for (const key of keys) db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)").run(`core-${key}`, key);
};

// ---------- beside a string ----------

test("beside a string stand the translations of texts like it, best first", options, async () => {
  const db = account();
  project(db, "old", { "Save the file": "Lưu tệp", "Save the files": "Lưu các tệp", "Quit": "Thoát" });
  project(db, "ai", { "Save the file": "Lưu tệp tin" }, { state: "translated", mt: 1 });
  project(db, "german", { "Save the file": "Lưu tệp đó" }, { base: "de" });
  await ok(db, "PUT", "/translations/batch", batch({ a: "Save the file", empty: "" }), { vars: {} });
  const all = await beside(db, "?language=vi&key=a");
  assert.deepEqual(Object.keys(all[0]).sort(), ["from", "score", "source", "state", "text", "updated_at"]);
  assert.deepEqual(all.map(({ source, text, score, state, from }) => [source, text, score === 1 ? 1 : "less", state, from]), [
    ["Save the file", "Lưu tệp", 1, "reviewed", { type: "string", project: "old", name: "The old", namespace: "default", key: "key0" }],
    ["Save the files", "Lưu các tệp", "less", "reviewed", { type: "string", project: "old", name: "The old", namespace: "default", key: "key1" }],
  ]);
  assert.deepEqual(await beside(db, "?language=vi&text=save%20the%20file"), all.map((match) => ({ ...match, score: match.score === 1 ? 0.99 : match.score })));
  assert.deepEqual(await beside(db, "?language=vi&key=empty"), []);

  for (const [query, expected] of [
    ["?language=vi", [400, "validation"]],
    ["?language=vi&key=a&text=b", [400, "validation"]],
    ["?key=a", [400, "validation"]],
    ["?language=en&key=a", [400, "validation"]],
    ["?language=fr&key=a", [404, "not_found"]],
    ["?language=vi&key=none", [404, "not_found"]],
    ["?language=vi&key=a&namespace=other", [404, "not_found"]],
  ]) {
    assert.deepEqual(await problem(db, "GET", `@core/memory${query}`), expected, query);
  }
});

test("a connected app and a key see what stands behind them, and a public key nothing", options, async () => {
  const db = account();
  project(db, "open", { Ticket: "Vé" });
  project(db, "hidden", { Ticket: "Vé mật" });
  project(db, "closed", { Ticket: "Vé riêng" }, { shares: 0 });
  project(db, "foreign", { Ticket: "Vé lạ" }, { owner: "user-3" });
  letIn(db, "open");
  await ok(db, "PUT", "/translations/batch", batch({ a: "Ticket" }), { vars: {} });
  db.sqlite.exec("DELETE FROM translations WHERE language_id = 'lang-vi'");
  const seen = async (actor) => (await beside(db, "?language=vi&key=a", { actor })).map(({ from }) => from.project).sort();
  for (const actor of [OWNER, appOf(OWNER), appOf(OWNER, ["read"])]) assert.deepEqual(await seen(actor), ["hidden", "open"]);
  for (const actor of [MEMBER, appOf(MEMBER), appOf(MEMBER, ["read"])]) assert.deepEqual(await seen(actor), ["open"]);
  assert.deepEqual(await seen(keyOf()), []);
  assert.deepEqual(await seen(keyOf(["read", "write"])), []);
  assert.deepEqual(await problem(db, "GET", "@core/memory?language=vi&key=a", undefined, { actor: keyOf(["read"]) }), [403, "forbidden"]);
  assert.deepEqual(await problem(db, "GET", "@core/memory?language=vi&key=a", undefined, { actor: appOf(OWNER, ["write"]) }), [403, "forbidden"]);
  assert.deepEqual(await problem(db, "GET", "@core/memory?language=vi&key=a", undefined, { actor: STRANGER }), [404, "not_found"]);

  // the entries of the owner's files are for everyone who may use the memory here, those of others for nobody
  await ok(db, "POST", "/memory/import", { name: "agency.tmx", data: tmx({ Ticket: "Vé tàu" }) });
  await ok(db, "POST", "/memory/import", { name: "theirs.tmx", data: tmx({ Ticket: "Vé của họ" }) }, { actor: MEMBER });
  const files = async (actor) => (await beside(db, "?language=vi&key=a", { actor })).filter(({ from }) => from.type === "file").map(({ text, from }) => [text, from]);
  for (const actor of [OWNER, MEMBER, appOf(MEMBER), keyOf()]) assert.deepEqual(await files(actor), [["Vé tàu", { type: "file", name: "agency.tmx" }]]);

  // a row of a project without a place on the owner's team opens nothing
  db.sqlite.exec("DELETE FROM team_members; INSERT INTO project_members (project_id, user_id, permission) VALUES ('hidden', 'user-2', 'view')");
  assert.deepEqual(await problem(db, "GET", "@core/memory?language=vi&key=a", undefined, { actor: MEMBER }), [404, "not_found"]);
});

// ---------- filling by itself ----------

test("a base text fills what was approved for it before, and AI gets the rest", options, async () => {
  const db = account();
  project(db, "old", { "Save": "Lưu", "Open": "Mở" });
  db.sqlite.exec("UPDATE projects SET auto_mt = 1 WHERE id = 'project-1'; INSERT INTO languages (id, project_id, tag, name) VALUES ('lang-fr', 'project-1', 'fr', 'French')");
  strings(db, "a", "b");
  const ai = model();
  const credits = () => rows(db, "SELECT plan_credits + purchased_credits AS n, words_used FROM account_plans")[0];
  await ok(db, "PUT", "/translations", { key: "a", language: "en", text: "Save" }, { ai, vars: BILLING });
  assert.deepEqual(textOf(db, "a"), FILLED("Lưu"));
  assert.deepEqual(textOf(db, "a", "fr"), { text: "vi: Save", state: "translated", mt: 1 }, "the memory has no French");
  assert.deepEqual(historyOf(db, "a"), [{ new_text: "Lưu", actor_type: "memory", actor_id: null, actor_name: null }], "the history does not say which project it came from");
  assert.deepEqual(ai.calls.map(({ language, entries }) => [language, entries.map(({ text }) => text)]), [["fr", ["Save"]]]);
  const after = credits();
  // one credit for one word into French, and the words of the three texts
  assert.equal(1100 - after.n, 1);
  assert.equal(after.words_used, rows(db, "SELECT SUM(words) AS n FROM translations WHERE language_id LIKE 'lang-%'")[0].n);

  // what is there stays
  await ok(db, "PUT", "/translations", { key: "b", language: "vi", text: "Mở ra" }, { ai });
  await ok(db, "PUT", "/translations", { key: "b", language: "en", text: "Open" }, { ai });
  assert.equal(textOf(db, "b").text, "Mở ra");
});

test("the memory fills without AI, without automatic translation and without the scope to translate, but not where it is off", options, async () => {
  const db = account();
  project(db, "old", { Save: "Lưu", Open: "Mở" });
  strings(db, "a", "b", "c", "d", "e");
  const write = (key, text, how) => ok(db, "PUT", "/translations", { key, language: "en", text }, how);
  db.sqlite.exec("UPDATE projects SET auto_mt = 0");
  await write("a", "Save", { ai: model() });
  assert.deepEqual(textOf(db, "a"), FILLED("Lưu"));
  await write("b", "Open", { actor: appOf(OWNER, ["write"]) });
  assert.deepEqual(textOf(db, "b"), FILLED("Mở"));
  // a key of the project knows the texts of its own alone
  await write("c", "Save", { actor: keyOf(["write"]) });
  assert.equal(textOf(db, "c"), null);
  await ok(db, "POST", "/translations/review", { key: "a", language: "vi", action: "approve" });
  await write("d", "Save", { actor: keyOf(["write"]) });
  assert.deepEqual(textOf(db, "d"), FILLED("Lưu"));

  assert.deepEqual(await ok(db, "PATCH", "", { memory_fill: false }), { ok: true });
  await write("e", "Save");
  assert.equal(textOf(db, "e"), null);
  assert.equal((await ok(db, "PUT", "/translations/batch", batch({ f: "Save" }))).from_memory, 0);
  assert.equal(textOf(db, "f"), null);
  const settings = await ok(db, "GET", "");
  assert.deepEqual([settings.memory_fill, settings.shares_memory], [false, true]);
  for (const body of [{ memory_fill: 1 }, { shares_memory: "yes" }, { memory_fill: null }]) assert.deepEqual(await problem(db, "PATCH", "", body), [400, "validation"]);
});

test("two approved translations that differ fill nothing, and one that nobody approved does not count", options, async () => {
  const db = account();
  project(db, "one", { Save: "Lưu", Open: "Mở", Post: "Bài đăng" });
  project(db, "two", { Save: "Cất", Open: "Mở" });
  project(db, "three", { Post: "Đăng", Print: "In" }, { state: "translated" });
  const { from_memory } = await ok(db, "PUT", "/translations/batch", batch({ a: "Save", b: "Open", c: "Post", d: "Print", e: "save" }));
  assert.equal(from_memory, 2);
  assert.deepEqual(["a", "b", "c", "d", "e"].map((key) => textOf(db, key)?.text ?? null), [null, "Mở", "Bài đăng", null, null]);
  // an entry of a file counts as approved
  await ok(db, "POST", "/memory/import", { name: "x.tmx", data: tmx({ Open: "Mở ra", Print: "In" }) });
  await ok(db, "PUT", "/translations/batch", batch({ f: "Open", g: "Print" }));
  assert.deepEqual([textOf(db, "f"), textOf(db, "g")], [null, FILLED("In")]);
});

test("a batch says how many texts the memory had, and leaves AI those it had nothing for", options, async () => {
  const db = account();
  const known = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`Known ${i}`, `Biết ${i}`]));
  project(db, "old", known);
  db.sqlite.exec("UPDATE projects SET auto_mt = 1 WHERE id = 'project-1'");
  const ai = model();
  const texts = Object.fromEntries([...Object.keys(known), ...Array.from({ length: 50 }, (_, i) => `New ${i}`)].map((text, i) => [`k${String(i).padStart(3, "0")}`, text]));
  const answer = await ok(db, "PUT", "/translations/batch", batch(texts), { ai });
  assert.deepEqual([answer.from_memory, answer.auto_mt], [100, { queued_keys: 40, skipped_keys: 10 }]);
  assert.equal(ai.texts().length, 40);
  assert.ok(ai.texts().every((text) => text.startsWith("New")));
  assert.deepEqual(rows(db, "SELECT mt, COUNT(*) AS n FROM translations WHERE language_id = 'lang-vi' GROUP BY mt"), [{ mt: 0, n: 100 }, { mt: 1, n: 40 }]);
  // the same batch again changes no base text, so nothing is to be filled
  const again = await ok(db, "PUT", "/translations/batch", batch(texts), { ai });
  assert.deepEqual([again.from_memory, again.auto_mt], [0, { queued_keys: 0, skipped_keys: 0 }]);
  // without AI the answer is about the memory alone
  assert.deepEqual((await ok(db, "PUT", "/translations/batch", batch({ x: "Known 1" }))).auto_mt, null);
});

test("a batch fills its texts in every language at once, each with its history", options, async () => {
  const db = account();
  const languages = ["vi", "de", "fr"];
  const known = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`Known ${i}`, `There ${i}`]));
  for (const language of languages) project(db, `old-${language}`, known, { language });
  db.sqlite.exec("INSERT INTO languages (id, project_id, tag, name) VALUES ('lang-de', 'project-1', 'de', 'German'), ('lang-fr', 'project-1', 'fr', 'French')");
  await ok(db, "PUT", "/translations/batch", batch({ k0: "" }), { vars: BILLING });
  // an empty text that is there is filled too, and says that it was empty
  await ok(db, "PUT", "/translations/batch", batch({ k0: "" }, "vi"), { vars: BILLING });
  const texts = Object.fromEntries(Object.keys(known).map((text, i) => [`k${i}`, text]));
  assert.equal((await ok(db, "PUT", "/translations/batch", batch(texts), { vars: BILLING })).from_memory, 900);
  const filled = rows(db, `SELECT l.tag, COUNT(*) AS n, SUM(t.text = REPLACE(b.text, 'Known', 'There')) AS right, SUM(t.words) AS words
    FROM translations t JOIN languages l ON l.id = t.language_id JOIN translations b ON b.key_id = t.key_id AND b.language_id = 'lang-en'
    WHERE l.project_id = 'project-1' AND l.is_base = 0 GROUP BY l.tag ORDER BY l.tag`);
  assert.deepEqual(filled, ["de", "fr", "vi"].map((tag) => ({ tag, n: 300, right: 300, words: 600 })));
  const recorded = rows(db, "SELECT h.old_text, COUNT(*) AS n FROM translation_history h WHERE h.actor_type = 'memory' GROUP BY h.old_text ORDER BY h.old_text");
  assert.deepEqual(recorded, [{ old_text: null, n: 899 }, { old_text: "", n: 1 }]);
  assert.equal(rows(db, "SELECT words_used FROM account_plans")[0].words_used, 2400);
});

test("a filled text costs words and rows like any other, and stays out where they are used up", options, async () => {
  const db = account();
  project(db, "old", { "Save the file": "Lưu tệp này", "Open": "Mở" });
  // both base texts and one short translation have room
  await ok(db, "PUT", "/translations/batch", batch({ z: "Zero" }), { vars: BILLING });
  db.sqlite.exec("UPDATE account_plans SET words_used = 20000 - 5");
  const answer = await ok(db, "PUT", "/translations/batch", batch({ a: "Save the file", b: "Open" }), { vars: BILLING });
  assert.equal(answer.from_memory, 1);
  assert.deepEqual([textOf(db, "a"), textOf(db, "b")], [null, FILLED("Mở")]);
  assert.equal(rows(db, "SELECT words_used FROM account_plans")[0].words_used, 20000);

  // the rows of the day are used up: the batch itself is stored, and the memory waits
  const vars = { ACCOUNT_DAILY_WRITE_LIMIT: "1000", DAILY_WRITE_LIMIT: "1000" };
  const meter = (used) => {
    db.sqlite.prepare("INSERT OR REPLACE INTO usage_daily (day, metric, used) VALUES (?, 'rows_written:user:user-1', ?)").run(new Date().toISOString().slice(0, 10), used);
    return new WriteMeter(db, ["rows_written"], () => {});
  };
  const taken = [];
  const watched = meter(0);
  const reserve = watched.reserve.bind(watched);
  watched.reserve = (env, actor, count) => (taken.push(count), reserve(env, actor, count));
  assert.equal((await ok(db, "PUT", "/translations/batch", batch({ c: "Open" }), { vars, meter: watched })).from_memory, 1);
  assert.deepEqual(taken, [9]);
  const refusing = meter(0);
  refusing.reserve = async () => {
    throw Object.assign(new Error("used up"), { status: 429, code: "quota_exceeded" });
  };
  const late = await ok(db, "PUT", "/translations/batch", batch({ d: "Open" }), { vars, meter: refusing });
  assert.deepEqual([late.from_memory, late.results[0].inserted, textOf(db, "d")], [0, 1, null]);
});

test("a person who writes meanwhile keeps their text, and two requests fill a text once", options, async () => {
  const db = account();
  project(db, "old", { Save: "Lưu" });
  // the text of a person comes in right before the memory's is stored
  let done = false;
  const run = db.batch;
  db.batch = (statements) => {
    if (!done && statements.some(({ params }) => params.includes("memory"))) {
      done = true;
      db.sqlite.exec("INSERT INTO translations (id, key_id, language_id, text, state) SELECT 'mine', id, 'lang-vi', 'Của tôi', 'translated' FROM keys WHERE project_id = 'project-1'");
    }
    return run.call(db, statements);
  };
  assert.equal((await ok(db, "PUT", "/translations/batch", batch({ a: "Save" }))).from_memory, 0);
  assert.ok(done);
  assert.equal(textOf(db, "a").text, "Của tôi");

  // another base text comes in right before the memory's translation of the first one is stored
  let again = false;
  db.batch = (statements) => {
    if (!again && statements.some(({ params }) => params.includes("memory"))) {
      again = true;
      db.sqlite.exec("UPDATE translations SET text = 'Keep' WHERE language_id = 'lang-en' AND key_id = (SELECT id FROM keys WHERE project_id = 'project-1' AND key = 'c')");
    }
    return run.call(db, statements);
  };
  assert.equal((await ok(db, "PUT", "/translations/batch", batch({ c: "Save" }))).from_memory, 0);
  assert.ok(again);
  assert.equal(textOf(db, "c"), null);

  await ok(db, "PATCH", "", { memory_fill: false });
  await ok(db, "PUT", "/translations/batch", batch({ b: "Save" }));
  await ok(db, "PATCH", "", { memory_fill: true });
  const both = await Promise.all([1, 2].map(() => send(db, "POST", "/translate", { language: "vi" })));
  assert.equal(both.reduce((n, { body }) => n + (body.from_memory ?? 0), 0), 1);
  assert.equal(historyOf(db, "b").length, 1);
});

// ---------- translating on request ----------

const translate = (db, body, how) => ok(db, "POST", "/translate", { language: "vi", ...body }, how);

test("translating fills from the memory first, asks AI for the rest, and is one operation to take back", options, async () => {
  const db = account();
  project(db, "old", { Save: "Lưu", Open: "Mở" });
  await ok(db, "PATCH", "", { memory_fill: false });
  await ok(db, "PUT", "/translations/batch", batch({ a: "Save", b: "Two words", c: "Open", d: "Print it" }), { vars: BILLING });
  await ok(db, "PATCH", "", { memory_fill: true });
  const ai = model();
  const before = rows(db, "SELECT plan_credits + purchased_credits AS n, words_used FROM account_plans")[0];
  const answer = await translate(db, {}, { ai, vars: BILLING });
  assert.deepEqual([answer.translated, answer.from_memory, answer.failed_keys, answer.deferred_keys, answer.remaining_missing], [4, 2, [], [], 0]);
  assert.deepEqual(ai.texts().sort(), ["Print it", "Two words"]);
  assert.deepEqual([textOf(db, "a"), textOf(db, "b")], [FILLED("Lưu"), { text: "vi: Two words", state: "translated", mt: 1 }]);
  assert.deepEqual([historyOf(db, "a")[0].actor_type, historyOf(db, "b")[0].actor_type], ["memory", "machine"]);
  assert.equal(before.n - rows(db, "SELECT plan_credits + purchased_credits AS n FROM account_plans")[0].n, 4, "for the words that AI translated");

  assert.deepEqual(await ok(db, "POST", `/operations/${answer.operation}/undo`, {}, { vars: BILLING }), { undone: 4, kept: 0, next_cursor: null });
  assert.deepEqual(["a", "b", "c", "d"].map((key) => textOf(db, key)?.text), ["", "", "", ""]);
  assert.equal(rows(db, "SELECT words_used FROM account_plans")[0].words_used, before.words_used);
});

test("translating goes on without AI where the memory has something, and says what is wrong once it has not", options, async () => {
  const db = account();
  project(db, "old", { Save: "Lưu", Open: "Mở" });
  await ok(db, "PATCH", "", { memory_fill: false });
  await ok(db, "PUT", "/translations/batch", batch({ a: "New one", b: "Save", c: "Another", d: "Open" }), { vars: BILLING });
  await ok(db, "PATCH", "", { memory_fill: true });
  const clear = () => db.sqlite.exec("DELETE FROM translation_history WHERE translation_id IN (SELECT id FROM translations WHERE language_id = 'lang-vi'); DELETE FROM translations WHERE language_id = 'lang-vi'");
  const names = { keys: ["a", "b", "c", "d"], only_missing: true };

  // no binding
  const alone = await translate(db, {});
  assert.deepEqual([alone.translated, alone.from_memory, alone.remaining_missing, alone.deferred_keys, alone.credits], [2, 2, 2, [], null]);
  assert.deepEqual(await problem(db, "POST", "/translate", { language: "vi" }), [503, "mt_unavailable"]);

  // no credits: they stay as they are, and those who named the strings learn which are left
  clear();
  db.sqlite.exec("UPDATE account_plans SET plan_credits = 0, purchased_credits = 0");
  const ai = model();
  const poor = await translate(db, names, { ai, vars: BILLING });
  assert.deepEqual([poor.from_memory, poor.translated, [...poor.deferred_keys].sort(), ai.calls.length], [2, 2, ["a", "c"], 0]);
  assert.deepEqual(await problem(db, "POST", "/translate", { language: "vi", ...names }, { ai, vars: BILLING }), [402, "plan_limit"]);

  // a model that is down costs nothing either
  clear();
  db.sqlite.exec("UPDATE account_plans SET plan_credits = 100");
  const down = { ai: model(new Error("down")), vars: BILLING };
  const without = await translate(db, names, down);
  assert.deepEqual([without.from_memory, without.translated, [...without.deferred_keys].sort(), without.failed_keys, without.credits.plan], [2, 2, ["a", "c"], [], 100]);
  assert.deepEqual(await problem(db, "POST", "/translate", { language: "vi", ...names }, down), [502, "mt_unavailable"]);
  assert.equal(rows(db, "SELECT plan_credits FROM account_plans")[0].plan_credits, 100);

  // nor do the characters of the day keep back what is free
  clear();
  const few = await translate(db, names, { ai, vars: { ACCOUNT_MT_DAILY_CHAR_LIMIT: "3" } });
  assert.deepEqual([few.from_memory, [...few.deferred_keys].sort()], [2, ["a", "c"]]);
});

test("a call fills no more texts than its limit, and a text that is there is translated again by AI alone", options, async () => {
  const db = account();
  const known = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Known ${i}`, `Biết ${i}`]));
  project(db, "old", known);
  await ok(db, "PATCH", "", { memory_fill: false });
  await ok(db, "PUT", "/translations/batch", batch(Object.fromEntries([...Object.keys(known), "New"].map((text, i) => [`k${i}`, text]))));
  await ok(db, "PATCH", "", { memory_fill: true });
  const ai = model();
  const counts = [];
  let operation;
  do {
    const answer = await translate(db, { limit: 12, operation }, { ai });
    operation = answer.operation;
    counts.push([answer.translated, answer.from_memory, answer.remaining_missing]);
  } while (counts.at(-1)[2]);
  assert.deepEqual(counts, [[12, 12, 19], [12, 12, 7], [7, 6, 0]]);
  assert.equal(rows(db, "SELECT * FROM operations").length, 1);

  const again = await translate(db, { keys: ["k0"] }, { ai });
  assert.deepEqual([again.translated, again.from_memory, textOf(db, "k0")], [1, 0, { text: "vi: Known 0", state: "translated", mt: 1 }]);
  await ok(db, "PATCH", "", { memory_fill: false });
  db.sqlite.exec("UPDATE translations SET text = '' WHERE language_id = 'lang-vi'");
  assert.equal((await translate(db, { keys: ["k1"] }, { ai })).from_memory, 0);
});

test("who translates gets nothing from a project that they cannot open", options, async () => {
  const db = account();
  project(db, "hidden", { Save: "Lưu mật" });
  await ok(db, "PATCH", "", { memory_fill: false });
  await ok(db, "PUT", "/translations/batch", batch({ a: "Save" }));
  await ok(db, "PATCH", "", { memory_fill: true });
  for (const actor of [MEMBER, appOf(MEMBER), keyOf()]) {
    assert.deepEqual(await problem(db, "POST", "/translate", { language: "vi" }, { actor }), [503, "mt_unavailable"]);
    assert.equal(textOf(db, "a"), null);
    await ok(db, "PUT", "/translations", { key: "a", language: "en", text: "Save " }, { actor });
    await ok(db, "PUT", "/translations", { key: "a", language: "en", text: "Save" }, { actor });
    assert.equal(textOf(db, "a"), null);
  }
  assert.equal((await translate(db, {}, { actor: appOf(OWNER) })).from_memory, 1);
});

test("webhooks hear of what the memory filled as of any other text, a batch as one", options, async (t) => {
  const db = account();
  project(db, "old", { Save: "Lưu", Open: "Mở" });
  strings(db, "a");
  db.sqlite.exec("INSERT INTO webhooks (id, project_id, url, secret, events) VALUES ('hook', 'project-1', 'https://hooks.example.com/x', 's', 'translation.updated,bulk.completed,translate.completed')");
  const heard = [];
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    const { event, data } = JSON.parse(body);
    heard.push([event, data]);
    return new Response("ok");
  });
  await ok(db, "PUT", "/translations", { key: "a", language: "en", text: "Save" });
  const written = (language, text) => ["translation.updated", { key: "a", namespace: "default", language, text, state: "translated" }];
  assert.deepEqual(heard.splice(0), [written("en", "Save"), written("vi", "Lưu")]);
  await ok(db, "PUT", "/translations/batch", batch({ b: "Save", c: "Open", d: "New" }));
  assert.deepEqual(heard.splice(0), [["bulk.completed", { action: "memory", operation: null, languages: ["vi"], matched: 3, changed: 2 }]]);
  db.sqlite.exec("UPDATE translations SET text = '' WHERE language_id = 'lang-vi'");
  await translate(db, {});
  assert.deepEqual(heard.map(([event, data]) => [event, data.translated, data.from_memory]), [["translate.completed", 3, 3]]);
  assert.ok(!JSON.stringify(heard).includes("old"), "no project is named");
});

// ---------- the entries of files ----------

const unit = (source, text, { from = "en", into = "vi", date = "" } = {}) =>
  `<tu srclang="${from}"${date && ` changedate="${date}"`}><tuv xml:lang="${from}"><seg>${source}</seg></tuv><tuv xml:lang="${into}"><seg>${text}</seg></tuv></tu>`;
const file = (units) => `<?xml version="1.0" encoding="UTF-8"?><tmx version="1.4"><header srclang="en"/><body>${units.join("")}</body></tmx>`;
const tmx = (texts, options) => file(Object.entries(texts).map(([source, text]) => unit(source, text, options)));

test("a file is imported, listed, searched, and deleted again", options, async () => {
  const db = account();
  const units = [
    unit("Save", "Lưu", { from: "en-US", into: "vi-VN", date: "20250101T000000Z" }),
    unit("Save", "Lưu lại", { date: "20250301T000000Z" }),
    unit("Save", "Lưu cũ", { date: "20240101T000000Z" }),
    unit("Open", "Öffnen", { into: "de-DE" }),
    unit("ÉCOLE", "Trường", { from: "fr" }),
    unit("Empty", ""),
  ];
  const imported = await ok(db, "POST", "/memory/import", { name: "agency.tmx", data: file(units) });
  assert.deepEqual(imported, {
    name: "agency.tmx",
    added: 3,
    replaced: 0,
    kept: 0,
    unread: [{ reason: "is empty", count: 1 }, { reason: "is one more translation of the same text", count: 2 }],
    unformatted: 0,
    total: 3,
  });
  const listed = await ok(db, "GET", "/memory");
  assert.deepEqual([listed.total, listed.max, listed.next_cursor], [3, 50_000, null]);
  const saved = listed.data.find(({ source }) => source === "Save");
  assert.deepEqual({ ...saved, id: "" }, { id: "", source_language: "en", source: "Save", language: "vi", text: "Lưu lại", file: "agency.tmx", updated_at: saved.updated_at });
  assert.match(saved.updated_at, /^2025-03-01T00:00:00/);

  const found = async (query) => (await ok(db, "GET", `/memory?${query}`)).data.map(({ source }) => source).sort();
  assert.deepEqual(await found("search=%C3%A9cole"), ["ÉCOLE"]);
  assert.deepEqual(await found("search=L%C6%B0u"), ["Save"]);
  assert.deepEqual(await found("language=de"), ["Open"]);
  assert.deepEqual(await found("language=vi-VN"), ["Save", "ÉCOLE"]);
  const pages = [];
  for (let cursor = ""; cursor !== null; ) {
    const page = await ok(db, "GET", `/memory?limit=1${cursor && `&cursor=${cursor}`}`);
    pages.push(...page.data.map(({ source }) => source));
    cursor = page.next_cursor;
  }
  assert.deepEqual(pages.sort(), ["Open", "Save", "ÉCOLE"]);

  // keep leaves what is there, and replace takes the new translation
  const next = { data: tmx({ Save: "Cất", Open: "Mở" }) };
  const kept = await ok(db, "POST", "/memory/import", { name: "next.tmx", ...next });
  assert.deepEqual([kept.added, kept.replaced, kept.kept, kept.total], [1, 0, 1, 4]);
  const replaced = await ok(db, "POST", "/memory/import", { name: "next.tmx", conflict: "replace", ...next });
  assert.deepEqual([replaced.added, replaced.replaced, replaced.kept, replaced.total], [0, 1, 1, 4]);
  const now = (await ok(db, "GET", "/memory?search=Save")).data[0];
  assert.deepEqual([now.id, now.text, now.file], [saved.id, "Cất", "next.tmx"]);

  assert.deepEqual(await ok(db, "DELETE", "/memory", { ids: [saved.id, "nothing"] }), { deleted: 1 });
  assert.deepEqual(await ok(db, "DELETE", "/memory", { all: true }), { deleted: 3 });
  assert.equal((await ok(db, "GET", "/memory")).total, 0);
});

test("the entries belong to one account, and a key or an app without the scope does not get at them", options, async () => {
  const db = account();
  const imported = { name: "a.tmx", data: tmx({ Save: "Lưu" }) };
  await ok(db, "POST", "/memory/import", imported);
  const [{ id }] = (await ok(db, "GET", "/memory")).data;
  for (const actor of [MEMBER, STRANGER]) {
    assert.equal((await ok(db, "GET", "/memory", undefined, { actor })).total, 0);
    assert.deepEqual(await ok(db, "DELETE", "/memory", { ids: [id] }, { actor }), { deleted: 0 });
    assert.deepEqual(await ok(db, "DELETE", "/memory", { all: true }, { actor }), { deleted: 0 });
    assert.ok(!(await ok(db, "GET", "/memory/export", undefined, { actor, raw: true })).includes("Save"));
  }
  const routes = [["GET", "/memory"], ["GET", "/memory/export"], ["POST", "/memory/import", imported], ["DELETE", "/memory", { all: true }]];
  for (const [method, path, body] of routes) assert.deepEqual(await problem(db, method, path, body, { actor: keyOf() }), [401, "unauthorized"], path);
  for (const [method, path, body] of routes) {
    const other = appOf(OWNER, [method === "GET" ? "write" : "read"]);
    assert.deepEqual(await problem(db, method, path, body, { actor: other }), [403, "forbidden"], path);
  }
  assert.equal((await ok(db, "GET", "/memory", undefined, { actor: appOf(OWNER, ["read"]) })).total, 1);
  // nothing brings an entry back, so an app does not delete any for its user
  assert.deepEqual(await problem(db, "DELETE", "/memory", { all: true }, { actor: appOf(OWNER) }), [403, "forbidden"]);
  assert.deepEqual(await problem(db, "DELETE", "/memory", { ids: [id] }, { actor: appOf(OWNER) }), [403, "forbidden"]);

  for (const [method, path, body] of [
    ["POST", "/memory/import", { name: "a.tmx" }],
    ["POST", "/memory/import", { data: imported.data }],
    ["POST", "/memory/import", { ...imported, conflict: "both" }],
    ["POST", "/memory/import", { ...imported, data: "no file" }],
    ["DELETE", "/memory", {}],
    ["DELETE", "/memory", { all: false }],
    ["DELETE", "/memory", { all: true, ids: [id] }],
    ["DELETE", "/memory", { ids: [] }],
    ["DELETE", "/memory", { ids: id }],
    ["GET", "/memory?cursor=x"],
    ["GET", "/memory?limit=0"],
  ]) {
    assert.deepEqual(await problem(db, method, path, body), [400, "validation"], `${method} ${path} ${JSON.stringify(body)}`);
  }
});

test("an account has at most 50,000 entries, also when two files come at once", options, async () => {
  const db = account();
  db.sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 49998)
    INSERT INTO memory_entries (id, owner_id, source_language, language, source, text, file_name, updated_at)
    SELECT 'e' || i, 'user-1', 'en', 'vi', 'Text ' || i, 'Văn bản ' || i, 'big.tmx', '2026-01-01' FROM n`);
  const send2 = (texts) => send(db, "POST", "/memory/import", { name: "more.tmx", data: tmx(texts) });
  const refused = await send2({ A: "a", B: "b", C: "c" });
  assert.deepEqual([refused.status, refused.body.error.code, refused.body.error.details], [409, "conflict", { entries: 49_998, max: 50_000 }]);
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM memory_entries")[0].n, 49_998, "none of it is stored");
  // another file adds one right before
  db.meanwhile((sql) => sql.exec("INSERT INTO memory_entries (id, owner_id, source_language, language, source, text, file_name, updated_at) VALUES ('x', 'user-1', 'en', 'vi', 'X', 'x', 'x.tmx', '2026-01-01')"));
  assert.equal((await send2({ A: "a", B: "b" })).status, 409);
  assert.equal((await send2({ A: "a" })).body.total, 50_000);
  assert.equal((await send2({ A: "a", X: "y" })).body.kept, 2, "what is there already takes no room");
});

test("a large file is stored whole", options, async () => {
  const db = account();
  const texts = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`Text number ${i} ${"long ".repeat(i % 50)}`.trim(), `Văn bản ${i} ${"dài ".repeat(i % 50)}`.trim()]));
  const answer = await ok(db, "POST", "/memory/import", { name: "big.tmx", data: tmx(texts) });
  assert.deepEqual([answer.added, answer.total], [3000, 3000]);
  const { units } = readTmx(await ok(db, "GET", "/memory/export", undefined, { raw: true }));
  assert.deepEqual(Object.fromEntries(units.map(({ source, translations }) => [source, translations[0].text])), texts);
});

test("the memory goes into a file that can be read back: all of it, or one project or language", options, async () => {
  const db = account();
  project(db, "one", { 'Say "hi" & <b>go</b>': "Chào & <b>đi</b>", Save: "Lưu", Draft: "Nháp" });
  project(db, "two", { Save: "Cất", Open: "Öffnen" }, { language: "de" });
  project(db, "closed", { Secret: "Bí mật" }, { shares: 0 });
  project(db, "foreign", { Foreign: "Lạ" }, { owner: "user-3" });
  db.sqlite.exec("UPDATE translations SET state = 'translated' WHERE text = 'Nháp'");
  // a second string of the same project with the same text and another translation
  db.sqlite.exec(`INSERT INTO keys (id, project_id, namespace, key) VALUES ('again', 'one', 'default', 'again'), ('same', 'one', 'default', 'same');
    INSERT INTO translations (id, key_id, language_id, text, state) VALUES ('a1', 'again', 'one-base', 'Save', 'translated'), ('a2', 'again', 'one-into', 'Lưu lại', 'reviewed'),
      ('s1', 'same', 'one-base', 'Save', 'translated'), ('s2', 'same', 'one-into', 'Lưu', 'reviewed')`);
  await ok(db, "POST", "/memory/import", { name: "x.tmx", data: tmx({ Print: "In" }) });
  const read = async (query = "", how) => {
    const { units, unread } = readTmx(await ok(db, "GET", `/memory/export${query}`, undefined, { raw: true, ...how }));
    assert.deepEqual(unread, []);
    return units.flatMap(({ source, translations }) => translations.map(({ language, text }) => `${source} > ${language}: ${text}`)).sort();
  };
  const one = ['Save > vi: Lưu', "Save > vi: Lưu lại", 'Say "hi" & <b>go</b> > vi: Chào & <b>đi</b>'];
  assert.deepEqual(await read(), ["Open > de: Öffnen", "Print > vi: In", "Save > de: Cất", ...one]);
  assert.deepEqual(await read("?language=de"), ["Open > de: Öffnen", "Save > de: Cất"]);
  assert.deepEqual(await read("?project=one"), one);
  assert.deepEqual(await read("?project=closed"), ["Secret > vi: Bí mật"], "its owner asked for this very one");
  assert.deepEqual(await problem(db, "GET", "/memory/export?project=foreign"), [404, "not_found"]);
  letIn(db, "one");
  assert.deepEqual(await problem(db, "GET", "/memory/export?project=one", undefined, { actor: MEMBER }), [403, "forbidden"]);
  // more texts than are read at a time, and nothing approved among the first ones
  const many = Object.fromEntries(Array.from({ length: 4100 }, (_, i) => [`Text ${String(i).padStart(4, "0")}`, `Chữ ${i}`]));
  project(db, "many", many);
  db.sqlite.exec("UPDATE translations SET state = 'translated' WHERE text LIKE 'Chữ %' AND CAST(substr(text, 5) AS INTEGER) BETWEEN 0 AND 2099");
  assert.equal((await read("?project=many")).length, 2000);
  const { headers } = await send(db, "GET", "/memory/export?project=one", undefined, { raw: true });
  assert.equal(headers.get("content-disposition"), 'attachment; filename="one.tmx"');
});
