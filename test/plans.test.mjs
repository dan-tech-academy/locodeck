// Account plans (worker/plans.ts), end to end against the second test server, which test/run.mjs
// starts with billing on (Polar configured). Limits are reached by setting an account's plan, words
// used and balances in the local database rather than by storing 20,000 words: an account on Free
// with FREE_WORDS - 10 words used has 10 words left. Workers AI is not available locally: machine translation tests check the
// refusal before any model call and the refund when the model fails, and, where the model answers,
// what it charged. The reservation arithmetic itself is in test/core.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE, d1 } from "./local-d1.mjs";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8789";
const NEEDS_STATE = !STATE && "needs the local database of the billing test server (run through npm test)";
const RUN = randomBytes(4).toString("hex");
const CLI = new URL("../cli/bin/locodeck.mjs", import.meta.url).pathname;
const UPGRADE_URL = `${new URL(BASE).origin}/#/billing`;
const LONG_AGO = { period_start: "2026-01-01T00:00:00.000Z", period_end: "2026-02-01T00:00:00.000Z" };
// Free's words
const FREE_WORDS = 20_000;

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
const put = (path, body, opts = {}) => call("PUT", path, { ...opts, body });
const del = (path, opts) => call("DELETE", path, opts);
const mcp = (token, message) => call("POST", "/mcp", { token, body: message, headers: { accept: "application/json, text/event-stream" } });
const tool = (token, name, args) => mcp(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

const literal = (value) => (value === null ? "NULL" : typeof value === "number" ? String(value) : `'${String(value).replace(/'/g, "''")}'`);

async function newUser(name) {
  const email = `plans-${name}-${RUN}@example.com`;
  const res = await post("/v1/auth/signup", { email, password: "password123", name });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { id: res.body.user.id, email, token: res.body.token };
}

async function newProject(user, name, languages = []) {
  const slug = `plans-${name}-${RUN}`;
  const res = await post("/v1/projects", { name: slug, slug, base_language: "en" }, { token: user.token });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  for (const tag of languages) {
    assert.equal((await post(`/v1/projects/${slug}/languages`, { tag }, { token: user.token })).status, 201);
  }
  return slug;
}

const account = (user) => d1(`SELECT * FROM account_plans WHERE user_id = ${literal(user.id)}`)[0];
const credits = (user) => {
  const { plan_credits, purchased_credits } = account(user);
  return { plan_credits, purchased_credits };
};
function setAccount(user, columns) {
  const sets = Object.entries(columns).map(([name, value]) => `${name} = ${literal(value)}`);
  d1(`UPDATE account_plans SET ${sets.join(", ")} WHERE user_id = ${literal(user.id)}`);
}
const projectWords = (slug) =>
  d1(
    `SELECT COALESCE(SUM(t.words), 0) AS n FROM translations t JOIN keys k ON k.id = t.key_id
     JOIN projects p ON p.id = k.project_id WHERE p.slug = ${literal(slug)}`,
  )[0].n;
const utcDay = () => new Date().toISOString().slice(0, 10);
const mtUsed = () => d1(`SELECT used FROM usage_daily WHERE day = '${utcDay()}' AND metric = 'mt_chars'`)[0]?.used ?? 0;
const month = () => {
  const now = new Date();
  return {
    period_start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
    period_end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
  };
};

const importFlat = (user, slug, language, data) => post(`/v1/projects/${slug}/import`, { language, format: "flat-json", data }, { token: user.token });
const putText = (token, slug, key, language, text) => put(`/v1/projects/${slug}/translations`, { key, language, text }, { token });
const batch = (user, slug, items) => put(`/v1/projects/${slug}/translations/batch`, { items }, { token: user.token });
const translate = (user, slug, body) => post(`/v1/projects/${slug}/translate`, body, { token: user.token });

const startDevice = (project) => post("/v1/auth/device", { project });
const collect = (deviceCode) => post("/v1/auth/device/token", { device_code: deviceCode });
const decide = (code, action, token) => post(`/v1/auth/device/${encodeURIComponent(code)}/${action}`, undefined, { token });

function assertPlanLimit(res, details, message) {
  assert.equal(res.status, 402, JSON.stringify(res.body));
  assert.equal(res.body.error.code, "plan_limit");
  assert.deepEqual(res.body.error.details, { ...details, upgrade_url: UPGRADE_URL });
  if (message) assert.match(res.body.error.message, message);
}

// The words Node counts, with the same ICU word boundaries the worker uses.
function segmentWords(text, tag) {
  let n = 0;
  for (const s of new Intl.Segmenter(tag, { granularity: "word" }).segment(text)) if (s.isWordLike) n++;
  return n;
}

test("sign-up starts the account on Free with this month's credits and 1,000 that do not expire", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("signup");
  const row = account(u);
  assert.deepEqual(
    {
      plan: row.plan,
      words_used: row.words_used,
      plan_credits: row.plan_credits,
      purchased_credits: row.purchased_credits,
      period_start: row.period_start,
      period_end: row.period_end,
      subscription_id: row.subscription_id,
    },
    {
      plan: "free",
      words_used: 0,
      plan_credits: 100,
      purchased_credits: 1000,
      ...month(),
      subscription_id: null,
    },
  );
  const grants = () => d1(`SELECT kind, credits, external_id FROM credit_grants WHERE user_id = ${literal(u.id)}`);
  const welcome = [{ kind: "welcome", credits: 1000, external_id: `welcome:${u.id}` }];
  assert.deepEqual(grants(), welcome);

  // reading the account gives them no second time, nor does the hourly task
  for (let i = 0; i < 2; i++) assert.equal((await get("/v1/billing", { token: u.token })).body.credits.purchased, 1000);
  assert.equal((await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`)).status, 200);
  assert.deepEqual([credits(u).purchased_credits, grants()], [1000, welcome]);
});

test("an account without a row, as one made while billing was off, gets it with the welcome credits once, whoever asks first", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("late-row");
  d1(`DELETE FROM credit_grants WHERE user_id = ${literal(u.id)}; DELETE FROM account_plans WHERE user_id = ${literal(u.id)}`);
  const views = await Promise.all(Array.from({ length: 4 }, () => get("/v1/billing", { token: u.token })));
  assert.deepEqual(views.map((view) => [view.status, view.body.credits?.plan_left, view.body.credits?.purchased]), Array(4).fill([200, 100, 1000]));
  assert.deepEqual(d1(`SELECT kind, credits FROM credit_grants WHERE user_id = ${literal(u.id)}`), [{ kind: "welcome", credits: 1000 }]);
});

test("every write stores its words, counted with each language's word boundaries, for the project's owner", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("count");
  const slug = await newProject(u, "count", ["ja", "zh", "th", "vi"]);
  const texts = { en: "Find your bus!", ja: "東京に行きます", th: "สวัสดีครับ", vi: "Tìm xe buýt", zh: "我们今天去北京" };
  const res = await batch(u, slug, Object.entries(texts).map(([language, text]) => ({ key: "home.title", language, text })));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const rows = d1(
    `SELECT l.tag, t.words FROM translations t JOIN languages l ON l.id = t.language_id
     JOIN projects p ON p.id = l.project_id WHERE p.slug = ${literal(slug)} ORDER BY l.tag`,
  );
  const counted = Object.fromEntries(rows.map((r) => [r.tag, r.words]));
  assert.deepEqual(counted, Object.fromEntries(Object.entries(texts).map(([tag, text]) => [tag, segmentWords(text, tag)])));
  // Japanese, Chinese and Thai count dictionary words, not one word per run of text
  assert.deepEqual(counted, { en: 3, ja: 4, th: 2, vi: 3, zh: 4 });
  assert.equal(account(u).words_used, 16);

  // an edit moves the total by its difference; an ICU message counts as written
  assert.equal((await putText(u.token, slug, "home.title", "en", "{count, plural, one {# bus} other {# buses}}")).status, 200);
  assert.equal(account(u).words_used, 19);
  // a project API key writes for the owner
  const key = await post(`/v1/projects/${slug}/api-keys`, { name: "writer", scopes: "read,write" }, { token: u.token });
  assert.equal(key.status, 201, JSON.stringify(key.body));
  assert.equal((await putText(key.body.key, slug, "home.title", "vi", "Tìm xe")).status, 200);
  assert.equal(account(u).words_used, 18);
  assert.equal(projectWords(slug), 18);
});

test("a write that would pass the plan's words is refused whole with 402 plan_limit", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("words");
  const slug = await newProject(u, "words", ["vi"]);
  // 10 words left before the limit
  const base = FREE_WORDS - 10;
  setAccount(u, { words_used: base });
  assert.equal((await importFlat(u, slug, "en", { "w.a": "one two three four five" })).status, 200);
  assert.equal((await post(`/v1/projects/${slug}/keys`, { key: "w.b" }, { token: u.token })).status, 201);
  const refused = { limit: "words", plan: "free", used: base + 5, allowed: FREE_WORDS, needed: 6 };

  const single = await putText(u.token, slug, "w.b", "en", "six seven eight nine ten eleven");
  assertPlanLimit(
    single,
    refused,
    /^This change would add 6 words, but the account that owns this project stores 19,995 of the 20,000 words its Free plan allows\. Upgrade the plan, or delete or shorten translations to make room/,
  );
  // a batch and an import are refused as a whole: none of their texts or new keys are written
  const many = await batch(u, slug, [
    { key: "w.b", language: "en", text: "six seven" },
    { key: "w.new", language: "vi", text: "một hai ba bốn" },
  ]);
  assertPlanLimit(many, refused);
  assertPlanLimit(await importFlat(u, slug, "vi", { "w.a": "một hai ba", "w.other": "bốn năm sáu" }), refused);
  const keys = (await get(`/v1/projects/${slug}/keys`, { token: u.token })).body.data.map((k) => k.key);
  assert.deepEqual(keys, ["w.a", "w.b"]);
  assert.equal(projectWords(slug), 5);
  assert.equal(account(u).words_used, base + 5);

  // what fits goes through, up to the limit itself
  assert.equal((await putText(u.token, slug, "w.b", "en", "six seven eight nine ten")).status, 200);
  assert.equal(account(u).words_used, FREE_WORDS);
  // at the limit, a batch that adds as many words as it takes away still fits
  const swap = await batch(u, slug, [
    { key: "w.a", language: "en", text: "one two" },
    { key: "w.b", language: "vi", text: "ba bốn năm" },
  ]);
  assert.equal(swap.status, 200, JSON.stringify(swap.body));
  assert.equal(account(u).words_used, FREE_WORDS);

  // MCP tools call the same routes and report the refusal as a tool error
  const res = await tool(u.token, "set_translations", { project: slug, language: "en", items: [{ key: "w.c", text: "more words here" }] });
  assert.equal(res.body.result.isError, true);
  assert.match(res.body.result.content[0].text, /would add 3 words.*\(plan_limit\)/);
});

test("writes sent at the same time cannot pass the words limit together; those refused write nothing", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("parallel");
  const slug = await newProject(u, "parallel");
  // 22 words left before the limit
  const base = FREE_WORDS - 22;
  setAccount(u, { words_used: base });
  // eight imports of five words each, all at once: four fit
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) => importFlat(u, slug, "en", { [`p.${i}`]: "one two three four five" })),
  );
  const statuses = results.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 200).length, 4, JSON.stringify(statuses));
  for (const res of results.filter((r) => r.status !== 200)) {
    // the figures are read when the write is refused, by which time the four have been stored
    assertPlanLimit(res, { limit: "words", plan: "free", used: base + 20, allowed: FREE_WORDS, needed: 5 });
  }
  assert.equal(account(u).words_used, base + 20);
  assert.equal(projectWords(slug), 20);
  const keys = (await get(`/v1/projects/${slug}/keys`, { token: u.token })).body.data;
  assert.equal(keys.length, 4, "a refused import creates no key");
});

test("the guard in the write's own transaction refuses words the check before it let through", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("guard");
  const slug = await newProject(u, "guard");
  // 10 words left before the limit
  const base = FREE_WORDS - 10;
  setAccount(u, { words_used: base });
  // A trigger stands in for another request that stores words after this write's check: when the
  // write creates its key, in the write's own transaction and before the words statement, it adds
  // eight words to the total.
  const key = `g.${RUN}`;
  d1(`CREATE TRIGGER words_guard_${RUN} AFTER INSERT ON keys WHEN NEW.key = ${literal(key)}
      BEGIN UPDATE account_plans SET words_used = words_used + 8 WHERE user_id = ${literal(u.id)}; END`);
  try {
    // the figures are read after the failure, which rolled the eight words back with everything else
    assertPlanLimit(await importFlat(u, slug, "en", { [key]: "one two three" }), { limit: "words", plan: "free", used: base, allowed: FREE_WORDS, needed: 3 });
  } finally {
    d1(`DROP TRIGGER words_guard_${RUN}`);
  }
  assert.equal(account(u).words_used, base);
  assert.deepEqual((await get(`/v1/projects/${slug}/keys`, { token: u.token })).body.data, []);
  // the same import fits without the other request's words
  assert.equal((await importFlat(u, slug, "en", { [key]: "one two three" })).status, 200);
  assert.equal(account(u).words_used, base + 3);
});

test("changing a translation whose words were never counted adds its new words in full", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("uncounted");
  const slug = await newProject(u, "uncounted");
  assert.equal((await importFlat(u, slug, "en", { "u.a": "one two three four five", "u.b": "six" })).status, 200);
  assert.equal(account(u).words_used, 6);
  // as if stored while billing was off: no count, and not part of the total
  d1(
    `UPDATE translations SET words = NULL WHERE key_id IN (SELECT k.id FROM keys k JOIN projects p ON p.id = k.project_id WHERE p.slug = ${literal(slug)});
     UPDATE account_plans SET words_used = 0 WHERE user_id = ${literal(u.id)}`,
  );
  assert.equal((await putText(u.token, slug, "u.a", "en", "one two three four five six seven")).status, 200);
  assert.equal(account(u).words_used, 7);
  assert.equal(projectWords(slug), 7);
  // deleting a key whose translation was never counted frees nothing
  assert.equal((await del(`/v1/projects/${slug}/keys/u.b`, { token: u.token })).status, 200);
  assert.equal(account(u).words_used, 7);
});

test("at the limit, a translation never counted can be shortened or given a state; lengthening it is refused", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("legacy");
  const slug = await newProject(u, "legacy");
  assert.equal((await importFlat(u, slug, "en", { "l.a": "one two three four five six", "l.b": "seven eight" })).status, 200);
  // as if stored before billing was on: no count, and not part of the total, which is at the limit
  d1(
    `UPDATE translations SET words = NULL WHERE key_id IN (SELECT k.id FROM keys k JOIN projects p ON p.id = k.project_id WHERE p.slug = ${literal(slug)})`,
  );
  // 10 words left before the limit, 9 of them used
  const base = FREE_WORDS - 10;
  setAccount(u, { words_used: base + 9 });

  // the text loses three words; the total gains the three it keeps
  const shorter = await putText(u.token, slug, "l.a", "en", "one two three");
  assert.equal(shorter.status, 200, JSON.stringify(shorter.body));
  assert.equal(account(u).words_used, base + 12);
  // the same text with a state: its two words join the total
  const reviewed = await put(`/v1/projects/${slug}/translations`, { key: "l.b", language: "en", text: "seven eight", state: "reviewed" }, { token: u.token });
  assert.deepEqual([reviewed.status, reviewed.body], [200, { ok: true, changed: true }]);
  assert.equal(account(u).words_used, base + 14);
  assert.equal(projectWords(slug), 5);

  // a word more is refused, counted or not
  const over = { limit: "words", plan: "free", used: base + 14, allowed: FREE_WORDS };
  assertPlanLimit(await putText(u.token, slug, "l.a", "en", "one two three four"), { ...over, needed: 1 });
  d1(`UPDATE translations SET words = NULL WHERE text = 'seven eight' AND key_id IN (SELECT k.id FROM keys k JOIN projects p ON p.id = k.project_id WHERE p.slug = ${literal(slug)})`);
  assertPlanLimit(await putText(u.token, slug, "l.b", "en", "seven eight nine"), { ...over, needed: 3 });
  assert.equal(account(u).words_used, base + 14);
});

test("at the limit, a new state for the same text keeps its stored words, even where a new count would differ", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("recount");
  const slug = await newProject(u, "recount");
  assert.equal((await importFlat(u, slug, "en", { "r.a": "one two three" })).status, 200);
  // as if counted by a runtime whose word boundaries gave this text one word
  d1(
    `UPDATE translations SET words = 1 WHERE key_id IN (SELECT k.id FROM keys k JOIN projects p ON p.id = k.project_id WHERE p.slug = ${literal(slug)})`,
  );
  // at the limit
  setAccount(u, { words_used: FREE_WORDS });

  const reviewed = await put(`/v1/projects/${slug}/translations`, { key: "r.a", language: "en", text: "one two three", state: "reviewed" }, { token: u.token });
  assert.deepEqual([reviewed.status, reviewed.body], [200, { ok: true, changed: true }]);
  assert.equal(account(u).words_used, FREE_WORDS);
  assert.equal(projectWords(slug), 1);
  // a new text is counted afresh
  assertPlanLimit(await putText(u.token, slug, "r.a", "en", "one two three four"), { limit: "words", plan: "free", used: FREE_WORDS, allowed: FREE_WORDS, needed: 3 });
});

test("over the limit, shortening, clearing, reviewing and deleting still work, and deletes free their words", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("over");
  const slug = await newProject(u, "over", ["vi", "fr"]);
  const other = await newProject(u, "over-other");
  const seeded = await batch(u, slug, [
    { key: "o.a", language: "en", text: "one two three four" },
    { key: "o.a", language: "vi", text: "một hai ba" },
    { key: "o.a", language: "fr", text: "un deux" },
    { key: "o.b", language: "en", text: "five six" },
    { key: "o.b", language: "fr", text: "cinq six sept" },
  ]);
  assert.equal(seeded.status, 200, JSON.stringify(seeded.body));
  assert.equal((await importFlat(u, other, "en", { "x.a": "seven eight nine" })).status, 200);
  assert.equal(account(u).words_used, 17);

  // the account stores more words than its plan allows, as after a downgrade: 12 over the limit,
  // of which these projects hold 17. Nothing is deleted
  const base = FREE_WORDS - 5;
  setAccount(u, { words_used: base + 17 });
  assertPlanLimit(
    await putText(u.token, slug, "o.a", "en", "one two three four five"),
    { limit: "words", plan: "free", used: base + 17, allowed: FREE_WORDS, needed: 1 },
    /^This change would add 1 word, /,
  );
  assert.equal((await putText(u.token, slug, "o.a", "en", "one two")).status, 200);
  assert.equal((await putText(u.token, slug, "o.a", "vi", "")).status, 200);
  const review = await post(`/v1/projects/${slug}/translations/review`, { key: "o.a", language: "en", action: "approve" }, { token: u.token });
  assert.equal(review.status, 200, JSON.stringify(review.body));
  assert.equal(account(u).words_used, base + 12);
  // reading and exporting go on
  assert.equal((await get(`/v1/projects/${slug}/export?language=fr&format=flat-json`, { token: u.token })).status, 200);

  // deleting a key, a language and a project takes their words off the owner's total
  assert.equal((await del(`/v1/projects/${slug}/keys/o.b`, { token: u.token })).status, 200);
  assert.equal(account(u).words_used, base + 7);
  assert.equal((await del(`/v1/projects/${slug}/languages/fr`, { token: u.token })).status, 200);
  assert.equal(account(u).words_used, base + 5);
  assert.equal((await del(`/v1/projects/${slug}`, { token: u.token })).status, 200);
  assert.equal(account(u).words_used, base + 3);
  assert.equal(projectWords(other), 3);
});

test("deleting several keys in one request frees the words of all their translations", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("several");
  const slug = await newProject(u, "several", ["vi"]);
  assert.equal((await importFlat(u, slug, "en", { a: "one two", b: "three four five", c: "six" })).status, 200);
  assert.equal((await importFlat(u, slug, "vi", { a: "một hai ba" })).status, 200);
  assert.equal(account(u).words_used, 9);
  const res = await del(`/v1/projects/${slug}/keys`, { token: u.token, body: { keys: ["a", "b", "none"] } });
  assert.deepEqual([res.status, res.body.deleted], [200, ["a", "b"]]);
  assert.equal(account(u).words_used, 1);
  assert.equal(projectWords(slug), 1);
});

test("actions on many strings, the trash and taking them back move the words, and the hourly recount agrees", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("bulk");
  const slug = await newProject(u, "bulk", ["vi"]);
  const at = `/v1/projects/${slug}`;
  const act = async (path, body, method = "POST") => {
    const res = await call(method, `${at}${path}`, { token: u.token, body });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  const recount = async () => assert.equal((await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`)).status, 200);
  const words = (expected, what) => assert.deepEqual([account(u).words_used, projectWords(slug)], [expected, expected], what);
  assert.equal((await importFlat(u, slug, "en", { a: "one two", b: "three four five", c: "six" })).status, 200);

  const copied = await act("/bulk", { action: "copy", from: "en", languages: ["vi"], filter: {} });
  words(12, "copied");
  const deleted = await act("/bulk", { action: "delete", keys: [{ key: "a" }, { key: "b" }] });
  words(2, "two strings are in the trash");
  await recount();
  words(2, "recounted");
  const { data } = await act("/trash", undefined, "GET");
  await act("/trash/restore", { ids: [data.find((k) => k.key === "a").id] });
  words(6, "one came back");

  // at the limit nothing more comes back, except by taking the deletion back
  setAccount(u, { words_used: FREE_WORDS });
  const over = await post(`${at}/trash/restore`, { ids: [data.find((k) => k.key === "b").id] }, { token: u.token });
  assertPlanLimit(over, { limit: "words", plan: "free", used: FREE_WORDS, allowed: FREE_WORDS, needed: 6 });
  assert.equal((await act("/trash", undefined, "GET")).total, 1);
  assert.equal((await act(`/operations/${deleted.operation}/undo`, {})).undone, 1);
  assert.deepEqual([account(u).words_used, projectWords(slug)], [FREE_WORDS + 6, 12]);
  await recount();
  words(12, "recounted");
  assert.equal((await act(`/operations/${copied.operation}/undo`, {})).undone, 3);
  words(6, "the copies are gone");
  await act("/bulk", { action: "delete", filter: {} });
  assert.equal((await act("/trash", { all: true }, "DELETE")).deleted, 3);
  words(0, "deleted for good");
});

test("a project holds as many API keys as the owner's plan allows, created or approved in the browser", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("keys");
  const slug = await newProject(u, "keys");
  const createKey = (project = slug) => post(`/v1/projects/${project}/api-keys`, { name: "ci" }, { token: u.token });
  const atLimit = (used, allowed = 1) => ({ limit: "api_keys", plan: "free", used, allowed, needed: 1 });

  // Free allows one key per project; every project has its own allowance
  const first = await createKey();
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assertPlanLimit(
    await createKey(),
    atLimit(1),
    /^This project already has 1 API key, the most the Free plan allows per project\. Revoke a key or upgrade the plan/,
  );
  assert.equal((await createKey(await newProject(u, "keys-other"))).status, 201);

  // approving a sign-in from the browser needs room too, and the owner sees the refusal; denying works
  const req = (await startDevice(slug)).body;
  assertPlanLimit(await decide(req.user_code, "approve", u.token), atLimit(1));
  const refused = (await startDevice(slug)).body;
  assert.equal((await decide(refused.user_code, "deny", u.token)).status, 200);

  // with room the approval goes through. A key made before the client collects takes the room: the
  // client is refused, and the request waits until the owner revokes a key
  assert.equal((await del(`/v1/projects/${slug}/api-keys/${first.body.id}`, { token: u.token })).status, 200);
  assert.equal((await decide(req.user_code, "approve", u.token)).status, 200);
  const meanwhile = await createKey();
  assert.equal(meanwhile.status, 201);
  assertPlanLimit(await collect(req.device_code), atLimit(1));
  assert.equal((await del(`/v1/projects/${slug}/api-keys/${meanwhile.body.id}`, { token: u.token })).status, 200);
  const got = await collect(req.device_code);
  assert.equal(got.status, 200, JSON.stringify(got.body));
  assert.match(got.body.key, /^ldk_prj_[0-9a-f]{48}$/);
  assert.equal((await collect(req.device_code)).status, 410, "the key is handed out once");

  // keys that exist keep working when the plan allows fewer; only adding one is refused. On Plus
  // the project gets three, then the account is back on Free
  setAccount(u, { plan: "plus" });
  for (let i = 0; i < 2; i++) assert.equal((await createKey()).status, 201);
  setAccount(u, { plan: "free" });
  assert.equal((await get(`/v1/projects/${slug}`, { token: got.body.key })).status, 200);
  assertPlanLimit(await createKey(), atLimit(3));
});

test("machine translation stops before the model when the owner's credits run out", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("credits");
  const slug = await newProject(u, "credits", ["vi"]);
  assert.equal((await importFlat(u, slug, "en", { "c.a": "Hello world", "c.b": "Good morning to you" })).status, 200);
  setAccount(u, { plan_credits: 0, purchased_credits: 0 });
  const sent = mtUsed();

  assertPlanLimit(
    await translate(u, slug, { language: "vi" }),
    { limit: "credits", plan: "free", used: 100, allowed: 100, needed: 6 },
    /^Machine translation needs 6 AI credits, but the account that owns this project has 0 left\. Buy a credit pack or upgrade the plan/,
  );
  assert.equal(mtUsed(), sent, "nothing was sent to the model");
  assert.deepEqual(credits(u), { plan_credits: 0, purchased_credits: 0 });
  const res = await tool(u.token, "machine_translate", { project: slug, language: "vi" });
  assert.equal(res.body.result.isError, true);
  assert.match(res.body.result.content[0].text, /\(plan_limit\)/);

  // the CLI names where to buy credits or upgrade, and keeps the refusal's figures with --json; it
  // runs with a home of its own and no other settings, so only the flags say where to go
  const cli = (...more) => {
    const home = mkdtempSync(join(tmpdir(), "locodeck-plans-cli-"));
    const args = ["translate", "--lang", "vi", "--project", slug, "--token", u.token, "--base-url", BASE, ...more];
    return spawnSync(process.execPath, [CLI, ...args], { cwd: home, env: { HOME: home }, encoding: "utf8" });
  };
  const plain = cli();
  assert.equal(plain.status, 1, plain.stdout + plain.stderr);
  assert.match(plain.stderr, /^error: Machine translation needs 6 AI credits/);
  assert.ok(plain.stderr.includes(`(${UPGRADE_URL})`), plain.stderr);
  const json = cli("--json");
  assert.equal(json.status, 1, json.stdout + json.stderr);
  const { error } = JSON.parse(json.stdout);
  assert.equal(error.code, "plan_limit");
  assert.equal(error.details.limit, "credits");
  assert.equal(error.details.upgrade_url, UPGRADE_URL);
  assert.ok(!error.message.includes(UPGRADE_URL), "with --json the address is in details only");
  assert.equal(mtUsed(), sent, "nothing was sent to the model");
});

test("credits pay for translated strings only, and strings beyond them wait", { skip: NEEDS_STATE }, async (t) => {
  const u = await newUser("refund");
  const slug = await newProject(u, "refund", ["vi"]);
  const words = { "r.a": 2, "r.b": 5 };
  assert.equal((await importFlat(u, slug, "en", { "r.a": "Hello world", "r.b": "one two three four five" })).status, 200);
  // the period's plan credits are spent before purchased ones
  setAccount(u, { plan_credits: 3, purchased_credits: 10 });
  const res = await translate(u, slug, { language: "vi", keys: ["r.a", "r.b"] });
  t.diagnostic(res.status === 200 ? "Workers AI answered: checked the credits charged" : "no Workers AI here: checked the refund");
  if (res.status === 200) {
    const charged = ["r.a", "r.b"].filter((k) => !res.body.failed_keys.includes(k)).reduce((n, k) => n + words[k], 0);
    const expected = { plan_credits: Math.max(0, 3 - charged), purchased_credits: 10 - Math.max(0, charged - 3) };
    assert.deepEqual(credits(u), expected);
    assert.deepEqual(res.body.credits, { plan: expected.plan_credits, purchased: expected.purchased_credits, period_end: account(u).period_end });
  } else {
    assert.equal(res.status, 502, JSON.stringify(res.body));
    assert.equal(res.body.error.code, "mt_unavailable");
    assert.deepEqual(credits(u), { plan_credits: 3, purchased_credits: 10 }, "every credit went back");
  }

  // two credits pay for the short string only; the long one waits for more
  setAccount(u, { plan_credits: 2, purchased_credits: 0 });
  const part = await translate(u, slug, { language: "vi", keys: ["r.a", "r.b"] });
  if (part.status === 200) {
    assert.deepEqual(part.body.deferred_keys, ["r.b"]);
    assert.equal(part.body.translated + part.body.failed_keys.length, 1);
    assert.equal(credits(u).plan_credits, part.body.translated ? 0 : 2);
  } else {
    assert.equal(part.status, 502, JSON.stringify(part.body));
    assert.deepEqual(credits(u), { plan_credits: 2, purchased_credits: 0 });
  }

});

test("an ended Free period renews with the full allowance; a subscription's waits for Polar", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("renew");
  const slug = await newProject(u, "renew", ["vi"]);
  assert.equal((await importFlat(u, slug, "en", { "n.a": "Hello" })).status, 200);
  const run = () => translate(u, slug, { language: "vi", keys: ["n.a"] });
  // what is left after a run that used the plan's credits: the one word, unless the model failed
  const left = (res, allowance) => (res.status === 200 && res.body.translated ? allowance - 1 : allowance);

  setAccount(u, { ...LONG_AGO, plan_credits: 0 });
  const free = await run();
  assert.ok([200, 502].includes(free.status), JSON.stringify(free.body));
  let row = account(u);
  assert.deepEqual([row.period_start, row.period_end, row.plan_credits], [month().period_start, month().period_end, left(free, 100)]);

  // Plus and Pro follow the billing period of a live Polar subscription: until Polar renews it, the
  // credits stay used up
  setAccount(u, { ...LONG_AGO, plan: "plus", subscription_id: `sub_${RUN}`, subscription_status: "active", plan_credits: 0, purchased_credits: 0 });
  assertPlanLimit(await run(), { limit: "credits", plan: "plus", used: 1000, allowed: 1000, needed: 1 });
  assert.equal(account(u).period_end, LONG_AGO.period_end);
});

test("a Plus plan without a live subscription, such as one written into the database after a subscription ended, renews each month", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("renew-plus");
  // the subscription ended (its ID and final state stay), then the account was put on Plus in the
  // database, and its credits were spent in a month long gone
  setAccount(u, { ...LONG_AGO, plan: "plus", subscription_id: `sub_ended_${RUN}`, subscription_status: "canceled", subscription_plan: "plus", plan_credits: 0 });
  const view = await get("/v1/billing", { token: u.token });
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.deepEqual(
    [view.body.plan.id, view.body.credits.plan_left, view.body.credits.period_start, view.body.credits.period_end],
    ["plus", 1000, month().period_start, month().period_end],
  );
});

test("background machine translation spends credits per language and stops quietly without them", { skip: NEEDS_STATE }, async (t) => {
  const u = await newUser("auto");
  const slug = await newProject(u, "auto", ["vi", "fr"]);
  assert.equal((await importFlat(u, slug, "en", { "a.title": "Hello" })).status, 200);
  assert.equal((await call("PATCH", `/v1/projects/${slug}`, { token: u.token, body: { auto_mt: true } })).status, 200);
  const filled = () =>
    d1(
      `SELECT COUNT(*) AS n FROM translations t JOIN languages l ON l.id = t.language_id
       JOIN projects p ON p.id = l.project_id WHERE p.slug = ${literal(slug)} AND l.is_base = 0 AND t.text <> ''`,
    )[0].n;

  // no credits: the edit is saved, and no model call is made
  setAccount(u, { plan_credits: 0, purchased_credits: 0 });
  const sent = mtUsed();
  const edit = await putText(u.token, slug, "a.title", "en", "Hello world");
  assert.deepEqual([edit.status, edit.body], [200, { ok: true, changed: true }]);
  await delay(1500);
  assert.equal(mtUsed(), sent, "nothing was sent to the model");
  assert.deepEqual(credits(u), { plan_credits: 0, purchased_credits: 0 });
  assert.equal(filled(), 0);

  // with credits, each language takes its own: three words each, kept only for stored translations.
  // The work runs after the response: wait until the balance matches what was stored, twice in a
  // row, since a language whose model call is under way holds its credits until it ends.
  setAccount(u, { plan_credits: 10 });
  assert.equal((await putText(u.token, slug, "a.title", "en", "Good morning world")).status, 200);
  let seen = null;
  for (let i = 0; i < 30; i++) {
    await delay(500);
    const now = { stored: filled(), plan_credits: credits(u).plan_credits };
    if (now.plan_credits === 10 - 3 * now.stored && seen && seen.stored === now.stored && seen.plan_credits === now.plan_credits) break;
    seen = now;
  }
  const stored = filled();
  t.diagnostic(stored ? `Workers AI answered: ${stored} languages filled` : "no Workers AI here: checked the refund");
  assert.equal(credits(u).plan_credits, 10 - 3 * stored);
  assert.equal(account(u).words_used, projectWords(slug));
});

test("the hourly cron counts words not counted yet in one pass, recounts every account and forgets old billing events", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("cron");
  const slug = await newProject(u, "cron");
  assert.equal((await importFlat(u, slug, "en", { "k.a": "one two three", "k.b": "four five" })).status, 200);
  const cells = `SELECT k.id FROM keys k JOIN projects p ON p.id = k.project_id WHERE p.slug = ${literal(slug)}`;
  const now = new Date().toISOString();
  // as when billing has just been switched on: rows without a count, and no counting pass yet
  d1(
    `DELETE FROM billing_state WHERE name = 'words_cursor';
     UPDATE translations SET words = NULL WHERE key_id IN (${cells});
     UPDATE account_plans SET words_used = 999 WHERE user_id = ${literal(u.id)};
     INSERT INTO billing_events (id, type, received_at) VALUES ('evt_old_${RUN}', 'test', '2000-01-01T00:00:00.000Z'), ('evt_new_${RUN}', 'test', '${now}')`,
  );
  const cursor = () => d1("SELECT value FROM billing_state WHERE name = 'words_cursor'")[0]?.value ?? null;
  // more than two batches of 1,000 to go over: one run counts them all
  const project = `SELECT id FROM projects WHERE slug = ${literal(slug)}`;
  d1(
    `INSERT INTO keys (id, project_id, key) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500)
       SELECT '${slug}-' || i, (${project}), 'many.' || i FROM n;
     INSERT INTO translations (id, key_id, language_id, text)
       SELECT k.id, k.id, (SELECT id FROM languages WHERE project_id = k.project_id AND tag = 'en'), 'one more' FROM keys k WHERE k.id LIKE '${slug}-%'`,
  );
  const res = await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`);
  assert.equal(res.status, 200);
  assert.equal(cursor(), "complete");
  assert.equal(d1(`SELECT COUNT(*) AS n FROM translations WHERE words IS NULL AND key_id IN (${cells})`)[0].n, 0);
  assert.equal(projectWords(slug), 5005);
  assert.equal(account(u).words_used, 5005);
  assert.deepEqual(
    d1(`SELECT id FROM billing_events WHERE id LIKE '%_${RUN}'`).map((r) => r.id),
    [`evt_new_${RUN}`],
  );

  // A task that fails is logged, and the tasks after it still run: with counting made to fail (its
  // place cannot be saved), the recount and the pruning go on.
  d1(
    `DELETE FROM billing_state WHERE name = 'words_cursor';
     CREATE TRIGGER cron_fails_${RUN} BEFORE INSERT ON billing_state BEGIN SELECT RAISE(ABORT, 'counting made to fail'); END;
     UPDATE account_plans SET words_used = 999 WHERE user_id = ${literal(u.id)};
     INSERT INTO billing_events (id, type, received_at) VALUES ('evt_older_${RUN}', 'test', '2000-01-01T00:00:00.000Z')`,
  );
  try {
    const res = await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`);
    assert.equal(res.status, 200);
  } finally {
    d1(`DROP TRIGGER cron_fails_${RUN}`);
  }
  assert.equal(cursor(), null, "counting failed");
  assert.equal(account(u).words_used, 5005);
  assert.deepEqual(
    d1(`SELECT id FROM billing_events WHERE id LIKE '%_${RUN}'`).map((r) => r.id),
    [`evt_new_${RUN}`],
  );
});
