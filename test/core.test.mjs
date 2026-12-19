// Translation writes (worker/core.ts) and account plans (worker/plans.ts) run in Node against
// SQLite, the engine under D1, through a small stand-in for the D1 binding. It lets another request
// act at a chosen moment: after a write read the database and before its batch runs. Needs no
// server; skipped where Node has no node:sqlite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { writeCells } from "../worker/core.ts";
import {
  applySubscription,
  countUncountedWords,
  countWords,
  getAccountPlan,
  grantCredits,
  recountWords,
  refundCredits,
  reserveCredits,
  setPlan,
  wordsAccount,
} from "../worker/plans.ts";

const sqlite = await import("node:sqlite").catch(() => null);
const NO_SQLITE = !sqlite && "this Node has no node:sqlite";
const MIGRATIONS = new URL("../migrations/", import.meta.url);
const ACTOR = { actorType: "user", actorId: "user-1", actorName: null };

// The D1 binding over an in-memory SQLite database: a batch is one transaction, as in D1.
// `beforeBatch` runs before each batch, outside it, like a request that commits in between.
function database(beforeBatch = () => {}) {
  const db = new sqlite.DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  db.exec(`
    INSERT INTO users (id, email, name, password_hash) VALUES ('user-1', 'core@example.com', 'Core', 'x');
    INSERT INTO projects (id, slug, name, owner_id) VALUES ('project-1', 'core', 'Core', 'user-1');
    INSERT INTO languages (id, project_id, tag, name, is_base) VALUES ('lang-en', 'project-1', 'en', 'English', 1);
    INSERT INTO languages (id, project_id, tag, name, is_base) VALUES ('lang-vi', 'project-1', 'vi', 'Vietnamese', 0);
  `);
  const statement = (sql, params = []) => ({
    sql,
    params,
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: db.prepare(sql).all(...params), meta: {} }),
    first: async () => db.prepare(sql).get(...params) ?? null,
    run: async () => ({ results: [], meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
  });
  let batches = 0;
  return {
    sqlite: db,
    batches: () => batches,
    prepare: (sql) => statement(sql),
    async batch(statements) {
      batches++;
      beforeBatch(db, batches);
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => {
          const prepared = db.prepare(s.sql);
          // statements that return rows (SELECT, RETURNING) report them, as D1 does
          if (prepared.columns().length === 0) return { results: [], meta: { changes: Number(prepared.run(...s.params).changes) } };
          const rows = prepared.all(...s.params);
          return { results: rows, meta: { changes: /^\s*select\b/i.test(s.sql) ? 0 : rows.length } };
        });
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

// the same key, created by another request
const theirKey = (db, key) =>
  db.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)").run(`their-${key}`, key);

test("a key another request creates between the read and the write: the write is planned again", { skip: NO_SQLITE }, async () => {
  const db = database((sql, n) => n === 1 && theirKey(sql, "home.title"));
  const result = await writeCells(
    db,
    "project-1",
    [{ namespace: "default", key: "home.title", languageId: "lang-vi", text: "Tìm xe buýt", mt: 0 }],
    ACTOR,
  );
  assert.equal(db.batches(), 2, "the first transaction failed on the key, the second wrote");
  assert.deepEqual(result.outcomes, ["inserted"]);
  assert.equal(result.created.size, 0, "the key is not counted as created by this write");
  assert.equal(result.keyIds.get(JSON.stringify(["default", "home.title"])), "their-home.title");
  assert.deepEqual(
    db.sqlite.prepare("SELECT k.id, t.text FROM keys k JOIN translations t ON t.key_id = k.id").all().map((r) => ({ ...r })),
    [{ id: "their-home.title", text: "Tìm xe buýt" }],
  );
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM translation_history").get().n, 1);
});

test("keys created by others before every attempt: 409 after three, and nothing written", { skip: NO_SQLITE }, async () => {
  const keys = ["a", "b", "c"];
  const db = database((sql, n) => theirKey(sql, keys[n - 1]));
  await assert.rejects(
    writeCells(
      db,
      "project-1",
      keys.map((key) => ({ namespace: "default", key, languageId: "lang-en", text: key.toUpperCase(), mt: 0 })),
      ACTOR,
    ),
    (e) => e.status === 409 && e.code === "conflict",
  );
  assert.equal(db.batches(), 3);
  assert.deepEqual(
    db.sqlite.prepare("SELECT id FROM keys ORDER BY id").all().map((r) => r.id),
    ["their-a", "their-b", "their-c"],
  );
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM translations").get().n, 0);
});

test("a cell another request saves between the read and the write is updated, with its text in the history", { skip: NO_SQLITE }, async () => {
  const db = database((sql, n) => {
    if (n !== 2) return;
    sql.exec(`INSERT INTO translations (id, key_id, language_id, text, state, mt)
              SELECT 'their-cell', id, 'lang-vi', 'Theirs', 'reviewed', 0 FROM keys WHERE key = 'home.title'`);
  });
  const cell = (text) => [{ namespace: "default", key: "home.title", languageId: "lang-vi", text, mt: 0 }];
  // the key exists, its Vietnamese cell does not
  await writeCells(db, "project-1", [{ namespace: "default", key: "home.title", languageId: "lang-en", text: "Title", mt: 0 }], ACTOR);
  const result = await writeCells(db, "project-1", cell("Ours"), ACTOR);
  assert.deepEqual(result.outcomes, ["updated"]);
  assert.deepEqual({ ...db.sqlite.prepare("SELECT id, text, state FROM translations WHERE language_id = 'lang-vi'").get() }, {
    id: "their-cell",
    text: "Ours",
    state: "translated",
  });
  assert.deepEqual(
    db.sqlite
      .prepare("SELECT old_text, new_text FROM translation_history WHERE translation_id = 'their-cell'")
      .all()
      .map((r) => ({ ...r })),
    [{ old_text: "Theirs", new_text: "Ours" }],
  );
  // the same text again: nothing to write
  assert.deepEqual((await writeCells(db, "project-1", cell("Ours"), ACTOR)).outcomes, ["unchanged"]);
});

// ---------- account plans ----------

// Polar configured, so plans apply
const BILLING = { POLAR_ACCESS_TOKEN: "test-token", POLAR_WEBHOOK_SECRET: "whsec_test", POLAR_PRODUCT_PLUS: "prod_plus", POLAR_PRODUCT_PRO: "prod_pro" };
const ORIGIN = "https://locodeck.test";
const OWNER = { owner_id: "user-1" };
const NOW = new Date("2026-12-19T12:00:00.000Z");

// user-1's account row, with the given columns
function planRow(db, columns = {}) {
  db.sqlite.prepare("INSERT INTO account_plans (user_id) VALUES ('user-1')").run();
  for (const [name, value] of Object.entries(columns)) {
    db.sqlite.prepare(`UPDATE account_plans SET ${name} = ? WHERE user_id = 'user-1'`).run(value);
  }
}
const stored = (db) => ({ ...db.sqlite.prepare("SELECT * FROM account_plans WHERE user_id = 'user-1'").get() });
const balances = (db) => {
  const { plan_credits, purchased_credits } = stored(db);
  return { plan_credits, purchased_credits };
};
const cellWords = (db) =>
  Object.fromEntries(
    db.sqlite
      .prepare("SELECT k.key || ':' || t.language_id AS cell, t.words FROM translations t JOIN keys k ON k.id = t.key_id")
      .all()
      .map((r) => [r.cell, r.words]),
  );
const cell = (key, language, text) => ({
  namespace: "default",
  key,
  languageId: `lang-${language}`,
  tag: language,
  text,
  mt: 0,
});

test("words are counted with the language's word boundaries", () => {
  assert.equal(countWords("Find your bus!", "en"), 3);
  assert.equal(countWords("", "en"), 0);
  assert.equal(countWords("… — !!", "en"), 0, "punctuation is no word");
  assert.equal(countWords("Tìm xe buýt", "vi"), 3);
  // without spaces between words, Japanese, Chinese and Thai count dictionary words, not whole runs
  assert.equal(countWords("東京に行きます", "ja"), 4);
  assert.equal(countWords("我们今天去北京", "zh"), 4);
  assert.equal(countWords("สวัสดีครับ", "th"), 2);
  // ICU messages count as written
  assert.equal(countWords("{count, plural, one {# item} other {# items}}", "en"), 6);
  // a tag the API accepts that is no valid locale counts with the root locale's boundaries
  assert.equal(countWords("Find your bus", "en-a1"), 3);
});

test("a write stores each cell's words and moves the owner's total by the difference", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  await writeCells(db, "project-1", [cell("a", "en", "Find your bus"), cell("a", "vi", "Tìm xe buýt nhanh")], ACTOR, account);
  assert.deepEqual(cellWords(db), { "a:lang-en": 3, "a:lang-vi": 4 });
  assert.equal(stored(db).words_used, 7);
  // a shorter text takes its difference off, an unchanged one nothing
  await writeCells(db, "project-1", [cell("a", "en", "Find your bus"), cell("a", "vi", "Tìm xe")], ACTOR, account);
  assert.deepEqual(cellWords(db), { "a:lang-en": 3, "a:lang-vi": 2 });
  assert.equal(stored(db).words_used, 5);

  // without billing the words are stored all the same, and no account total moves
  await writeCells(db, "project-1", [cell("b", "en", "one two three")], ACTOR, wordsAccount({}, OWNER, ORIGIN));
  assert.equal(cellWords(db)["b:lang-en"], 3);
  assert.equal(stored(db).words_used, 5);
});

test("the total moves by the exact difference when another request changed the cell since the read", { skip: NO_SQLITE }, async () => {
  // before the second write's batch, another request saves six words in its cell and counts them
  const db = database((sql, n) => {
    if (n !== 2) return;
    sql.exec("UPDATE translations SET text = 'one two three four five six', words = 6 WHERE language_id = 'lang-en'");
    sql.exec("UPDATE account_plans SET words_used = words_used + 5");
  });
  planRow(db);
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  await writeCells(db, "project-1", [cell("a", "en", "Hello")], ACTOR, account);
  assert.equal(stored(db).words_used, 1);
  // planned from a read of one word, it replaces six
  const result = await writeCells(db, "project-1", [cell("a", "en", "Hello there")], ACTOR, account);
  assert.deepEqual(result.outcomes, ["updated"]);
  assert.equal(cellWords(db)["a:lang-en"], 2);
  assert.equal(stored(db).words_used, 2);
});

test("a row stored before words were counted counts the words the read found", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  await writeCells(db, "project-1", [cell("a", "en", "one two three")], ACTOR, account);
  db.sqlite.exec("UPDATE translations SET words = NULL");
  await writeCells(db, "project-1", [cell("a", "en", "one")], ACTOR, account);
  assert.equal(cellWords(db)["a:lang-en"], 1);
  assert.equal(stored(db).words_used, 1);
});

test("a write over the plan's words is refused before anything is written; shortening still passes", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db, { plan: "enterprise", words_limit: 4 });
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  await writeCells(db, "project-1", [cell("a", "en", "one two three")], ACTOR, account);
  const batches = db.batches();
  await assert.rejects(
    writeCells(db, "project-1", [cell("b", "en", "four five"), cell("a", "vi", "một")], ACTOR, account),
    (e) => {
      assert.equal(e.status, 402);
      assert.equal(e.code, "plan_limit");
      assert.deepEqual(e.details, {
        limit: "words",
        plan: "enterprise",
        used: 3,
        allowed: 4,
        needed: 3,
        upgrade_url: `${ORIGIN}/#/billing`,
      });
      assert.match(e.message, /would add 3 words, but the account that owns this project stores 3 of the 4 words its Enterprise plan allows/);
      return true;
    },
  );
  assert.equal(db.batches(), batches, "nothing was sent");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM keys").get().n, 1, "the new key was not created");

  // over the limit, as after a downgrade: a write that lowers the words or keeps them passes
  db.sqlite.exec("UPDATE account_plans SET words_limit = 1");
  await writeCells(db, "project-1", [cell("a", "en", "one two")], ACTOR, account);
  await writeCells(db, "project-1", [cell("a", "en", "uno dos")], ACTOR, account);
  assert.equal(stored(db).words_used, 2);
});

test("credits come from the plan first, then purchased ones, and go back where they came from", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db, { plan_credits: 3, purchased_credits: 10 });
  const account = await getAccountPlan(db, BILLING, "user-1");
  const held = await reserveCredits(db, account, 5);
  assert.deepEqual({ ...held }, { userId: "user-1", plan: 3, purchased: 2, periodStart: account.period_start });
  assert.deepEqual(balances(db), { plan_credits: 0, purchased_credits: 8 });

  // the last ones taken go back first
  await refundCredits(db, held, 1);
  assert.deepEqual(balances(db), { plan_credits: 0, purchased_credits: 9 });
  assert.deepEqual([held.plan, held.purchased], [3, 1]);
  await refundCredits(db, held, 100);
  assert.deepEqual(balances(db), { plan_credits: 3, purchased_credits: 10 });
  await refundCredits(db, held, 1);
  assert.deepEqual(balances(db), { plan_credits: 3, purchased_credits: 10 }, "a reservation gives back no more than it took");

  // too few credits: none are taken
  assert.equal(await reserveCredits(db, account, 14), null);
  assert.deepEqual(balances(db), { plan_credits: 3, purchased_credits: 10 });
  assert.ok(await reserveCredits(db, account, 13));
  assert.deepEqual(balances(db), { plan_credits: 0, purchased_credits: 0 });
});

test("plan credits do not go back into a period that renewed since they were taken", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db, { plan_credits: 5, purchased_credits: 2 });
  const held = await reserveCredits(db, await getAccountPlan(db, BILLING, "user-1"), 7);
  db.sqlite.exec("UPDATE account_plans SET period_start = '2099-01-01T00:00:00.000Z', plan_credits = 100");
  await refundCredits(db, held, 7);
  assert.deepEqual(balances(db), { plan_credits: 100, purchased_credits: 2 });
});

test("an unlimited monthly allowance spends no credits", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db, { plan: "enterprise", monthly_credits: -1, plan_credits: 0, purchased_credits: 7 });
  const account = await getAccountPlan(db, BILLING, "user-1");
  assert.equal(account.limits.monthly_credits, null);
  const held = await reserveCredits(db, account, 50);
  assert.deepEqual([held.plan, held.purchased], [0, 0]);
  assert.deepEqual(balances(db), { plan_credits: 0, purchased_credits: 7 });
});

test("an ended Free or Enterprise period renews with the full allowance; Polar renews a subscription's", { skip: NO_SQLITE }, async () => {
  const ended = { period_start: "2026-10-01T00:00:00.000Z", period_end: "2026-11-01T00:00:00.000Z", plan_credits: 0 };
  const db = database();
  planRow(db, ended);
  const free = await getAccountPlan(db, BILLING, "user-1", NOW);
  assert.deepEqual([free.period_start, free.period_end, free.plan_credits], ["2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", 100]);

  db.sqlite.prepare("UPDATE account_plans SET plan = 'enterprise', monthly_credits = 50, period_start = ?, period_end = ?, plan_credits = 0").run(ended.period_start, ended.period_end);
  assert.equal((await getAccountPlan(db, BILLING, "user-1", NOW)).plan_credits, 50);

  db.sqlite.prepare("UPDATE account_plans SET plan = 'plus', subscription_id = 'sub_1', period_start = ?, period_end = ?, plan_credits = 0").run(ended.period_start, ended.period_end);
  const plus = await getAccountPlan(db, BILLING, "user-1", NOW);
  assert.deepEqual([plus.period_end, plus.plan_credits], [ended.period_end, 0]);
});

test("credit grants count once per order, and a refund never takes the balance below 0", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  assert.equal(await grantCredits(db, "user-1", 5000, "purchase", "order_1"), true);
  assert.equal(await grantCredits(db, "user-1", 5000, "purchase", "order_1"), false, "the same order again");
  assert.equal(stored(db).purchased_credits, 5000);
  // grants without an order each count
  assert.equal(await grantCredits(db, "user-1", 200, "admin", null, "goodwill"), true);
  assert.equal(await grantCredits(db, "user-1", 200, "admin", null, "goodwill"), true);
  assert.equal(stored(db).purchased_credits, 5400);
  assert.equal(await grantCredits(db, "user-1", -9000, "refund", "refund_1"), true);
  assert.equal(stored(db).purchased_credits, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_grants").get().n, 4);
  for (const credits of [0, 1.5]) {
    await assert.rejects(grantCredits(db, "user-1", credits, "admin"), (e) => e.status === 400);
  }
});

test("a subscription sets the plan, its credits and its period; one that ends goes back to Free", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  const sub = (fields = {}) => ({
    plan: "plus",
    subscriptionId: "sub_1",
    status: "active",
    cancelAtPeriodEnd: false,
    periodStart: "2026-12-19T10:00:00Z",
    periodEnd: "2027-01-19T10:00:00Z",
    ended: false,
    ...fields,
  });
  let account = await applySubscription(db, BILLING, "user-1", sub(), NOW);
  assert.equal(account.plan, "plus");
  assert.deepEqual(account.limits, { words: 100_000, monthly_credits: 1000, api_keys_per_project: 5 });
  assert.deepEqual([account.period_start, account.period_end, account.plan_credits], ["2026-12-19T10:00:00.000Z", "2027-01-19T10:00:00.000Z", 1000]);

  // a change within the period keeps what is left of its credits
  db.sqlite.exec("UPDATE account_plans SET plan_credits = 400");
  account = await applySubscription(db, BILLING, "user-1", sub({ cancelAtPeriodEnd: true }), NOW);
  assert.deepEqual([account.plan_credits, account.cancel_at_period_end], [400, true]);
  // an upgrade gives the new plan's credits at once, a downgrade caps them
  account = await applySubscription(db, BILLING, "user-1", sub({ plan: "pro" }), NOW);
  assert.deepEqual([account.plan, account.plan_credits, account.limits.words], ["pro", 10_000, null]);
  account = await applySubscription(db, BILLING, "user-1", sub(), NOW);
  assert.deepEqual([account.plan, account.plan_credits], ["plus", 1000]);
  // a new period renews them
  db.sqlite.exec("UPDATE account_plans SET plan_credits = 3");
  account = await applySubscription(db, BILLING, "user-1", sub({ periodStart: "2027-01-19T10:00:00Z", periodEnd: "2027-02-19T10:00:00Z" }), NOW);
  assert.deepEqual([account.period_start, account.period_end, account.plan_credits], ["2027-01-19T10:00:00.000Z", "2027-02-19T10:00:00.000Z", 1000]);
  // an event about an older period moves nothing back
  account = await applySubscription(db, BILLING, "user-1", sub(), NOW);
  assert.equal(account.period_start, "2027-01-19T10:00:00.000Z");

  // the end of a subscription the account has left changes nothing; the end of its own means Free
  account = await applySubscription(db, BILLING, "user-1", sub({ subscriptionId: "sub_old", status: "revoked", ended: true }), NOW);
  assert.equal(account.plan, "plus");
  account = await applySubscription(db, BILLING, "user-1", sub({ status: "revoked", ended: true }), NOW);
  assert.deepEqual(
    [account.plan, account.period_start, account.period_end, account.plan_credits, account.subscription_status],
    ["free", "2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", 100, "revoked"],
  );
});

test("an admin sets Enterprise with its own limits, which no subscription changes", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  let account = await setPlan(db, BILLING, "user-1", "enterprise", { words_limit: 500_000, monthly_credits: 50_000, api_keys_per_project: null }, NOW);
  assert.deepEqual(account.limits, { words: 500_000, monthly_credits: 50_000, api_keys_per_project: null });
  assert.deepEqual(account.overrides, { words_limit: 500_000, monthly_credits: 50_000, api_keys_per_project: null });
  assert.equal(account.plan_credits, 50_000);
  account = await applySubscription(
    db,
    BILLING,
    "user-1",
    { plan: "pro", subscriptionId: "sub_1", status: "active", cancelAtPeriodEnd: false, periodStart: "2026-12-19T10:00:00Z", periodEnd: "2027-01-19T10:00:00Z", ended: false },
    NOW,
  );
  assert.deepEqual([account.plan, account.plan_credits, account.subscription_id], ["enterprise", 50_000, "sub_1"]);
  // back to Free: the plan's own limits, and no more credits than Free gives
  account = await setPlan(db, BILLING, "user-1", "free", {}, NOW);
  assert.deepEqual(account.limits, { words: 20_000, monthly_credits: 100, api_keys_per_project: 1 });
  assert.deepEqual(account.overrides, {});
  assert.equal(account.plan_credits, 100);
  await assert.rejects(setPlan(db, BILLING, "user-1", "gold", {}, NOW), (e) => e.status === 400);
  await assert.rejects(setPlan(db, BILLING, "user-1", "enterprise", { words_limit: -5 }, NOW), (e) => e.status === 400);
});

test("the hourly cron counts words not counted yet and recounts each account's total", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  await writeCells(db, "project-1", [cell("a", "en", "Find your bus"), cell("a", "vi", "Tìm xe buýt"), cell("b", "en", "Go")], ACTOR);
  db.sqlite.exec("UPDATE translations SET words = NULL; UPDATE account_plans SET words_used = 999");
  assert.equal(await countUncountedWords(db, 2), 2, "a chunk at a time");
  assert.equal(await countUncountedWords(db, 2), 1);
  assert.equal(await countUncountedWords(db, 2), 0);
  assert.deepEqual(cellWords(db), { "a:lang-en": 3, "a:lang-vi": 3, "b:lang-en": 1 });
  await recountWords(db);
  assert.equal(stored(db).words_used, 7);
});
