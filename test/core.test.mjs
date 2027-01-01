// Translation writes (worker/core.ts), account plans (worker/plans.ts) and the credits of machine
// translation (worker/routes/transfer.ts) run in Node against SQLite (test/sqlite-d1.mjs). These need no
// server; they are skipped where Node has no node:sqlite. The last test checks the test server with
// billing off, which test/run.mjs starts, and is skipped without it.
import "./speak.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { STATE, d1 } from "./local-d1.mjs";
import { BILLING, MIGRATIONS, NO_SQLITE, database, inProject, model, mounted } from "./sqlite-d1.mjs";
import { MACHINE, bulkUpsertTranslations, fillCells, writeCells } from "../worker/core.ts";
import { deleteNotedImages, deleteProjects } from "../worker/deletion.ts";
import { WriteMeter, mtAllowance, mtQuotaExceeded, reserveMt, spendMt } from "../worker/limits.ts";
import {
  WELCOME_CREDITS,
  accountPlanInserts,
  applySubscription,
  countUncountedWords,
  countWords,
  creditMonth,
  forgetWordsCursor,
  getAccountPlan,
  recountWords,
  wordsPerRun,
  refundCredits,
  reserveCredits,
  wordsAccount,
} from "../worker/plans.ts";
import { translateTexts } from "../worker/translate.ts";
import { ApiError, MAX_SLUG_LENGTH, errorResponse, overloadOf, rowId, sha256hex, slugify, slugsFor, toItsEnd } from "../worker/util.ts";
import { checkWebhookUrl } from "../worker/webhook-url.ts";
import { slugify as slugifyInDashboard } from "../public/js/ui/dom.js";

const ACTOR = { actorType: "user", actorId: "user-1", actorName: null };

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

test("an image whose key is deleted while it is being stored is not kept", { skip: NO_SQLITE }, async () => {
  const [{ Hono }, { screenshotRoutes }] = await Promise.all([import("hono"), import("../worker/routes/screenshots.ts")]);
  const db = database();
  theirKey(db.sqlite, "home.title");
  const images = new Set();
  const bucket = {
    put: async (name) => {
      images.add(name);
      db.sqlite.exec("DELETE FROM keys");
    },
    delete: async (name) => void images.delete(name),
  };
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("actor", { type: "user", userId: "user-1", tokenId: "token-1" });
    await next();
  });
  app.route("/v1/projects", screenshotRoutes);
  app.onError((e, c) => c.json({ error: { code: e.code, message: e.message } }, e.status ?? 500));
  const res = await app.request(
    "/v1/projects/core/keys/home.title/screenshots",
    { method: "POST", headers: { "content-type": "image/png" }, body: new Uint8Array([1, 2, 3]) },
    { DB: db, SCREENSHOTS: bucket },
  );
  assert.deepEqual([res.status, (await res.json()).error], [404, { code: "not_found", message: "Key not found" }]);
  assert.deepEqual([...images], []);
});

test("images of deleted screenshots leave storage a thousand a call, and stay noted while it fails", { skip: NO_SQLITE }, async (t) => {
  const db = database();
  db.sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12000)
    INSERT INTO deleted_images (object_key) SELECT 'project-1/key-1/' || i FROM n`);
  const noted = () => db.sqlite.prepare("SELECT COUNT(*) AS n FROM deleted_images").get().n;
  const logged = t.mock.method(console, "error", () => {});
  const gone = new Set();
  let calls = [];
  const bucket = {
    delete: async (names) => {
      calls.push(names.length);
      if (gone.size === 1000 && calls.length === 2) throw new Error("storage is down");
      for (const name of names) gone.add(name);
    },
  };
  const run = async (env) => {
    calls = [];
    await deleteNotedImages({ DB: db, ...env });
    return { calls, noted: noted(), logged: logged.mock.callCount() };
  };
  assert.deepEqual(await run({}), { calls: [], noted: 12000, logged: 0 }, "an instance without a bucket");
  assert.deepEqual(await run({ SCREENSHOTS: bucket }), { calls: [1000, 1000], noted: 11000, logged: 1 }, "storage fails halfway");
  assert.deepEqual(await run({ SCREENSHOTS: bucket }), { calls: Array(10).fill(1000), noted: 1000, logged: 1 }, "ten calls at once");
  assert.deepEqual(await run({ SCREENSHOTS: bucket }), { calls: [1000], noted: 0, logged: 1 }, "the rest");
  assert.equal(gone.size, 12000);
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

test("a write that fills empty cells keeps a text another request saves before it runs", { skip: NO_SQLITE }, async () => {
  // before the second write's batch, others translate two cells it is about to fill: one that was
  // missing and one that was empty
  const db = database((sql, n) => {
    if (n !== 2) return;
    sql.exec(`INSERT INTO translations (id, key_id, language_id, text, state, mt)
              SELECT 'their-cell', id, 'lang-vi', 'Theirs', 'reviewed', 0 FROM keys WHERE key = 'missing'`);
    sql.exec("UPDATE translations SET text = 'Theirs too', state = 'translated' WHERE text = ''");
  });
  const vi = (key, text) => ({ namespace: "default", key, languageId: "lang-vi", tag: "vi", text, mt: 0 });
  const seeded = await writeCells(db, "project-1", [vi("empty", ""), vi("there", "There")], ACTOR);
  assert.deepEqual(seeded.outcomes, ["inserted", "inserted"]);
  theirKey(db.sqlite, "missing");
  const history = () => db.sqlite.prepare("SELECT COUNT(*) AS n FROM translation_history").get().n;
  const before = history();
  const write = [vi("missing", "Ours"), vi("empty", "Ours"), vi("there", "Ours"), vi("new", "Ours")];
  const result = await writeCells(db, "project-1", write, ACTOR, null, { onlyMissing: true });
  assert.deepEqual(result.outcomes, ["kept", "kept", "kept", "inserted"]);
  assert.deepEqual(
    Object.fromEntries(db.sqlite.prepare("SELECT k.key, t.text || '/' || t.state AS cell FROM translations t JOIN keys k ON k.id = t.key_id").all().map((r) => [r.key, r.cell])),
    { missing: "Theirs/reviewed", empty: "Theirs too/translated", there: "There/translated", new: "Ours/translated" },
  );
  assert.equal(history(), before + 1, "only the new cell is in the history");
});

test("a dry run and a write that creates no keys leave the keys as they are", { skip: NO_SQLITE }, async () => {
  const db = database();
  theirKey(db.sqlite, "known");
  const en = (key) => ({ namespace: "default", key, languageId: "lang-en", tag: "en", text: "Text", mt: 0 });
  const dry = await writeCells(db, "project-1", [en("known"), en("new")], ACTOR, null, { dryRun: true });
  assert.deepEqual([dry.outcomes, dry.created.size, db.batches()], [["inserted", "inserted"], 1, 0]);
  const known = await writeCells(db, "project-1", [en("new"), en("known"), en("newer")], ACTOR, null, { createKeys: false });
  assert.deepEqual([known.outcomes, known.created.size], [["skipped", "inserted", "skipped"], 0]);
  assert.deepEqual(db.sqlite.prepare("SELECT key FROM keys").all().map((r) => r.key), ["known"]);
});

// ---------- project IDs ----------

test("a project's ID is its name in small Latin letters and digits, the same on the server and in the dashboard", () => {
  const ids = {
    "Metro bus": "metro-bus",
    "Đặt xe": "dat-xe",
    "  Café – Zürich!  ": "cafe-zurich",
    "Ｍｅｔｒｏ ①": "metro-1",
    [`${"q".repeat(63)} tail`]: "q".repeat(63),
    東京: "",
    "!?": "",
  };
  for (const [name, id] of Object.entries(ids)) {
    assert.equal(slugify(name), id, name);
    assert.equal(slugifyInDashboard(name), id, `${name} in the dashboard`);
  }
});

test("a name gives an ID, then the same with 2 to 9, then with random digits, none longer than 64 characters", () => {
  const ids = slugsFor("Metro bus");
  assert.deepEqual(ids.slice(0, 9), ["metro-bus", ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `metro-bus-${n}`)]);
  const random = ids.slice(9, -1);
  assert.ok(random.length >= 10 && random.every((id) => /^metro-bus-[1-9]\d{3}$/.test(id)), String(random));
  assert.match(ids.at(-1), /^metro-bus-[1-9]\d{9}$/, "the last resort of a name that thousands of projects have");
  assert.ok(new Set(slugsFor("Metro bus")).size > 15);
  for (const nothing of ["東京", "!?"]) assert.deepEqual(slugsFor(nothing).slice(0, 3), ["project", "project-2", "project-3"]);

  // a long name is cut to make room for the number, and never at a hyphen that would then stand twice
  for (const length of [57, 58, 59, 60, 61, 62, 63, 64, 80]) {
    for (const id of slugsFor(`${"a".repeat(length - 1)} ${"b".repeat(length)}`)) {
      assert.ok(id.length <= MAX_SLUG_LENGTH, id);
      assert.match(id, /^[a-z0-9]+(-[a-z0-9]+)*$/, id);
    }
  }
  assert.deepEqual(slugsFor("q".repeat(70)).slice(0, 2), ["q".repeat(64), `${"q".repeat(62)}-2`]);
});

// ---------- account plans ----------

const ORIGIN = "https://locodeck.test";
const OWNER = { owner_id: "user-1" };
const NOW = new Date("2026-12-19T12:00:00.000Z");
// the calendar month of NOW, for a row that would have the one of the clock without it
const MONTH_OF_NOW = { period_start: "2026-12-01T00:00:00.000Z", period_end: "2027-01-01T00:00:00.000Z" };
// Free's words. A test that needs a small limit stores the rest of them as used already: an account
// with FREE_WORDS - 10 words used has 10 words left.
const FREE_WORDS = 20_000;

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

test("an import looks up the strings of its file, not every string of the project", { skip: NO_SQLITE }, async () => {
  const { transferRoutes } = await import("../worker/routes/transfer.ts");
  const db = database();
  const asked = new Set();
  const recording = { ...db, prepare: (text) => (asked.add(text), db.prepare(text)) };
  const po = (n) => Array.from({ length: n }, (_, i) => `msgid "s${i}"\nmsgstr "%d of {name}"\n`).join("\n");
  for (let time = 0; time < 2; time++) {
    const { status, body } = await inProject(transferRoutes, recording, null, "POST", "/import", { language: "en", format: "po", data: po(5) });
    assert.equal(status, 200, JSON.stringify(body));
  }
  const inFile = [...asked].filter((text) => /json_each\(.*\bJOIN keys k ON k\.project_id/s.test(text));
  assert.ok(inFile.length >= 2);
  for (const text of inFile) {
    const plan = db.sqlite.prepare(`EXPLAIN QUERY PLAN ${text}`).all(...Array(text.split("?").length - 1).fill("[]")).map((row) => row.detail);
    const at = (what) => plan.findIndex((detail) => what.test(detail));
    assert.ok(at(/^SCAN j\b/) >= 0 && at(/^SCAN j\b/) < at(/^SEARCH k\b/), `${text}\n${plan.join("\n")}`);
    assert.match(plan.join(), /SEARCH k USING (?:COVERING )?INDEX \S+ \(project_id=\? AND namespace=\? AND key=\?\)/);
  }
});

test("IDs of rows are UUIDs in the order they are made, whatever the clock does", (t) => {
  const start = Date.now() + 60_000;
  let now = start;
  t.mock.method(Date, "now", () => now);
  // more in one moment than the counter holds, then a clock that goes back, then one that goes on
  const ids = Array.from({ length: 300_000 }, rowId);
  now -= 5000;
  ids.push(rowId(), rowId());
  now += 10_000;
  ids.push(rowId());
  for (const id of [ids[0], ids[70], ids[299_999], ids.at(-1)]) assert.match(id, /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.equal(parseInt(ids[0].replaceAll("-", "").slice(0, 12), 16), start);
  assert.ok(ids.every((id, i) => i === 0 || ids[i - 1] < id));
});

// With random IDs each row went to a page of its own, and one import of 2,000 strings kept the live database
// busy for 14 seconds.
test("strings that go in together stand together in the tables and their indexes", { skip: NO_SQLITE }, async () => {
  const db = database();
  await writeCells(db, "project-1", Array.from({ length: 300 }, (_, i) => cell(`k${i}`, "en", `Text ${i}`)), ACTOR);
  await writeCells(db, "project-1", Array.from({ length: 300 }, (_, i) => cell(`k${i}`, "vi", `Chữ ${i}`)), ACTOR);
  await fillCells(db, [{ keyId: db.sqlite.prepare("SELECT id FROM keys WHERE key = 'k0'").get().id, languageId: "lang-vi", text: "x", words: 1 }], MACHINE, null);
  for (const [table, rows] of Object.entries({ keys: 300, translations: 600, translation_history: 600 })) {
    const ids = db.sqlite.prepare(`SELECT id FROM ${table} ORDER BY rowid`).all().map((row) => row.id);
    assert.equal(ids.length, rows);
    assert.deepEqual(ids, [...ids].sort(), table);
  }
});

test("an overloaded database is a 503 that says when to come back, and any other error stays one of ours", async (t) => {
  const said = overloadOf(new Error("D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window."));
  assert.ok(said instanceof ApiError);
  const { retry_after: wait } = said.details;
  assert.ok(wait >= 10 && wait <= 15, String(wait));
  assert.deepEqual([said.status, said.code, said.headers], [503, "overloaded", { "retry-after": String(wait) }]);
  assert.equal(said.message, `The database has too much to do at the moment. Wait ${wait} seconds, and look whether a change went in before you make it again.`);
  for (const other of [new Error("D1_ERROR: no such table: keys: SQLITE_ERROR"), "D1 DB is overloaded", null]) assert.equal(overloadOf(other), null);

  // as the Worker answers it, and as it shows in the log
  const log = t.mock.method(console, "error", () => {});
  const ask = async (message) => {
    const res = errorResponse(new Error(message), "/v1/projects");
    return [res.status, (await res.json()).error, res.headers.get("retry-after")];
  };
  t.mock.method(Math, "random", () => 0.5);
  const [status, error, header] = await ask("D1_ERROR: D1 DB is overloaded. Requests queued for too long.");
  assert.deepEqual([status, error.code, error.details, header], [503, "overloaded", { retry_after: 13 }, "13"]);
  assert.match(log.mock.calls.at(-1).arguments[0], /"path":"\/v1\/projects".*D1 DB is overloaded/);
  assert.deepEqual(await ask("D1_ERROR: something else"), [500, { code: "internal", message: "Internal error" }, null]);
  assert.equal(errorResponse(said, "/").status, 503);
  assert.equal(log.mock.callCount(), 2, "a refusal is no failure of ours");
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
  // a tag of XLIFF is no word, whatever its attributes say; one of HTML counts as written
  assert.equal(countWords('Hello <x id="INTERPOLATION" equiv-text="{{ user.name }}"/>, <g id="1" ctype="x-a">see you</g>', "en"), 3);
  assert.equal(countWords("Hello <b>you</b>", "en"), 4);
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

  // without billing no words are counted: a new cell stores none, a changed one loses its count,
  // and no account total moves
  const off = wordsAccount({}, OWNER, ORIGIN);
  assert.equal(off, null);
  await writeCells(db, "project-1", [cell("b", "en", "one two three"), cell("a", "vi", "Tìm xe buýt")], ACTOR, off);
  assert.deepEqual(cellWords(db), { "a:lang-en": 3, "a:lang-vi": null, "b:lang-en": null });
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

test("a write that fills empty cells counts no words for a cell another request filled first", { skip: NO_SQLITE }, async () => {
  // 10 words left before the limit. Before the second write's batch, another request fills one of its
  // two cells with four words, which leaves two
  const base = FREE_WORDS - 10;
  const db = database((sql, n) => {
    if (n !== 2) return;
    sql.exec(`INSERT INTO translations (id, key_id, language_id, text, words) SELECT 'their-cell', id, 'lang-vi', 'một hai ba bốn', 4 FROM keys WHERE key = 'a'`);
    sql.exec("UPDATE account_plans SET words_used = words_used + 4");
  });
  planRow(db, { words_used: base });
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  await writeCells(db, "project-1", [cell("a", "en", "one two"), cell("b", "en", "one two")], ACTOR, account);
  assert.equal(stored(db).words_used, base + 4);
  // six words planned; the four of the filled cell are not written, so the other two fit
  const fill = [cell("a", "vi", "ba bốn năm sáu"), cell("b", "vi", "một hai")];
  const result = await writeCells(db, "project-1", fill, ACTOR, account, { onlyMissing: true });
  assert.deepEqual(result.outcomes, ["kept", "inserted"]);
  assert.deepEqual(cellWords(db), { "a:lang-en": 2, "a:lang-vi": 4, "b:lang-en": 2, "b:lang-vi": 2 });
  assert.equal(stored(db).words_used, base + 10);

  // at the limit, a file whose texts are all there changes nothing and is not refused; one more word is
  assert.deepEqual((await writeCells(db, "project-1", [cell("a", "vi", "khác hẳn một câu dài hơn")], ACTOR, account, { onlyMissing: true })).outcomes, ["kept"]);
  for (const options of [{ onlyMissing: true }, { onlyMissing: true, dryRun: true }]) {
    await assert.rejects(writeCells(db, "project-1", [cell("c", "vi", "ba")], ACTOR, account, options), (e) => e.status === 402 && e.details.needed === 1);
  }
  assert.equal(stored(db).words_used, base + 10);
});

test("changing a row whose words were never counted adds its new words in full", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  // five words written while billing was off: stored without a count, so not in the total
  await writeCells(db, "project-1", [cell("a", "en", "one two three four five")], ACTOR, null);
  assert.deepEqual([cellWords(db)["a:lang-en"], stored(db).words_used], [null, 0]);
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  await writeCells(db, "project-1", [cell("a", "en", "one two three four five six seven")], ACTOR, account);
  assert.deepEqual([cellWords(db)["a:lang-en"], stored(db).words_used], [7, 7]);
  // shortening it afterwards takes the difference off, as for any counted row
  await writeCells(db, "project-1", [cell("a", "en", "one two")], ACTOR, account);
  assert.deepEqual([cellWords(db)["a:lang-en"], stored(db).words_used], [2, 2]);
});

test("at the limit, a row never counted can be shortened, cleared or reviewed, adding its new words; lengthening it is refused", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  // written while billing was off: stored without a count, so not in the total
  await writeCells(
    db,
    "project-1",
    [cell("a", "en", "one two three four five six"), cell("b", "en", "seven eight"), cell("c", "en", "alpha beta")],
    ACTOR,
    null,
  );
  // 10 words left before the limit, 9 of them used
  const base = FREE_WORDS - 10;
  db.sqlite.exec(`UPDATE account_plans SET words_used = ${base + 9}`);
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  const keyId = (key) => db.sqlite.prepare("SELECT id FROM keys WHERE key = ?").get(key).id;

  // shortened from six words to three: the text loses words, and the total gains the three new
  // ones, which takes it past the limit
  await writeCells(db, "project-1", [cell("a", "en", "one two three")], ACTOR, account);
  assert.deepEqual([cellWords(db)["a:lang-en"], stored(db).words_used], [3, base + 12]);

  // only the state changes: the text keeps its words, and the total gains them
  const reviewed = await bulkUpsertTranslations(db, { id: "lang-en", tag: "en" }, [{ keyId: keyId("b"), text: "seven eight", state: "reviewed", mt: 0 }], ACTOR, account);
  assert.deepEqual(reviewed, { inserted: 0, updated: 1, unchanged: 0 });
  assert.deepEqual([cellWords(db)["b:lang-en"], stored(db).words_used], [2, base + 14]);
  assert.equal(db.sqlite.prepare("SELECT state FROM translations WHERE key_id = ?").get(keyId("b")).state, "reviewed");

  // one word longer: refused before anything is sent, with what the total would gain
  const batches = db.batches();
  await assert.rejects(
    writeCells(db, "project-1", [cell("c", "en", "alpha beta gamma")], ACTOR, account),
    (e) => e.status === 402 && e.code === "plan_limit" && e.details.needed === 3 && e.details.used === base + 14 && e.details.allowed === FREE_WORDS,
  );
  assert.equal(db.batches(), batches);
  assert.deepEqual([cellWords(db)["c:lang-en"], stored(db).words_used], [null, base + 14]);

  // cleared: no words, and nothing for the total
  await writeCells(db, "project-1", [cell("c", "en", "")], ACTOR, account);
  assert.deepEqual([cellWords(db)["c:lang-en"], stored(db).words_used], [0, base + 14]);
});

test("the words guard in the write's batch passes a write that shortens its texts, even over the limit", { skip: NO_SQLITE }, async () => {
  // before the second batch, another request takes the account far past its limit
  const db = database((sql, n) => n === 2 && sql.exec("UPDATE account_plans SET words_used = words_used + 100"));
  // 10 words left before the limit
  const base = FREE_WORDS - 10;
  planRow(db);
  // a row never counted and a counted one
  await writeCells(db, "project-1", [cell("a", "en", "one two three four five six"), cell("a", "vi", "một hai ba bốn")], ACTOR, null);
  db.sqlite.exec(`UPDATE translations SET words = 4 WHERE language_id = 'lang-vi'; UPDATE account_plans SET words_used = ${base + 4}`);
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  // together the texts lose three words (six to two, four to five); the total gains the two new
  // words of the uncounted row and the one of the counted row
  const result = await writeCells(db, "project-1", [cell("a", "en", "one two"), cell("a", "vi", "một hai ba bốn năm")], ACTOR, account);
  assert.deepEqual(result.outcomes, ["updated", "updated"]);
  assert.deepEqual(cellWords(db), { "a:lang-en": 2, "a:lang-vi": 5 });
  assert.equal(stored(db).words_used, base + 107);
});

test("the words guard in the write's batch refuses lengthening a row never counted past the limit", { skip: NO_SQLITE }, async () => {
  // between the write's check and its batch, another request stores eight words
  const db = database((sql, n) => n === 2 && sql.exec("UPDATE account_plans SET words_used = words_used + 8"));
  // 10 words left before the limit
  const base = FREE_WORDS - 10;
  planRow(db, { words_used: base });
  await writeCells(db, "project-1", [cell("a", "en", "one two")], ACTOR, null);
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  // checked with 10 words left, its three words fit; when the batch runs 2 are left, and they do not
  await assert.rejects(
    writeCells(db, "project-1", [cell("a", "en", "one two three")], ACTOR, account),
    (e) => e.status === 402 && e.details.used === base + 8 && e.details.needed === 3,
  );
  assert.equal(db.batches(), 2);
  assert.deepEqual({ ...db.sqlite.prepare("SELECT text, words FROM translations").get() }, { text: "one two", words: null });
  assert.equal(stored(db).words_used, base + 8);
});

test("a write that another request takes past the limit before its batch runs is aborted whole", { skip: NO_SQLITE }, async () => {
  // between the second write's read and its batch, another request stores four words and counts them
  const db = database((sql, n) => {
    if (n !== 2) return;
    sql.exec(`INSERT INTO keys (id, project_id, namespace, key) VALUES ('their-key', 'project-1', 'default', 'theirs');
              INSERT INTO translations (id, key_id, language_id, text, words) VALUES ('their-cell', 'their-key', 'lang-en', 'one two three four', 4);
              UPDATE account_plans SET words_used = words_used + 4`);
  });
  // 10 words left before the limit
  const base = FREE_WORDS - 10;
  planRow(db, { words_used: base });
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  await writeCells(db, "project-1", [cell("a", "en", "one two three four")], ACTOR, account);
  assert.equal(stored(db).words_used, base + 4);
  const history = db.sqlite.prepare("SELECT COUNT(*) AS n FROM translation_history").get().n;

  // planned with 6 words left, the five words fit; when the batch runs 2 are left, and they do not
  await assert.rejects(
    writeCells(db, "project-1", [cell("b", "en", "five six seven eight nine"), cell("a", "vi", "")], ACTOR, account),
    (e) => {
      assert.equal(e.status, 402);
      assert.equal(e.code, "plan_limit");
      // the figures are read after the failure
      assert.deepEqual(e.details, { limit: "words", plan: "free", used: base + 8, allowed: FREE_WORDS, needed: 5, upgrade_url: `${ORIGIN}/#/billing` });
      return true;
    },
  );
  assert.equal(db.batches(), 2, "the batch ran once and was not planned again");
  assert.deepEqual(
    db.sqlite.prepare("SELECT key FROM keys ORDER BY key").all().map((r) => r.key),
    ["a", "theirs"],
    "the new key was not created",
  );
  assert.deepEqual(cellWords(db), { "a:lang-en": 4, "theirs:lang-en": 4 });
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM translation_history").get().n, history);
  assert.equal(stored(db).words_used, base + 8);

  // what still fits goes through, up to the limit itself
  await writeCells(db, "project-1", [cell("b", "en", "five six")], ACTOR, account);
  assert.equal(stored(db).words_used, FREE_WORDS);
});

test("a single upsert that another request takes past the limit before its batch runs is refused the same way", { skip: NO_SQLITE }, async () => {
  const db = database((sql, n) => n === 2 && sql.exec("UPDATE account_plans SET words_used = words_used + 6"));
  // 10 words left before the limit
  const base = FREE_WORDS - 10;
  planRow(db, { words_used: base });
  const account = wordsAccount(BILLING, OWNER, ORIGIN);
  await writeCells(db, "project-1", [cell("a", "en", "one two")], ACTOR, account);
  const keyId = db.sqlite.prepare("SELECT id FROM keys WHERE key = 'a'").get().id;
  // planned with 8 words left, three words fit; when the batch runs 2 are left, and they do not
  await assert.rejects(
    bulkUpsertTranslations(db, { id: "lang-vi", tag: "vi" }, [{ keyId, text: "một hai ba", mt: 0 }], ACTOR, account),
    (e) => e.status === 402 && e.code === "plan_limit" && e.details.used === base + 8 && e.details.allowed === FREE_WORDS && e.details.needed === 3,
  );
  assert.deepEqual(cellWords(db), { "a:lang-en": 2 });
  assert.equal(stored(db).words_used, base + 8);
});

test("machine translation fills only cells that are empty as its batch runs, all of them within the words limit or none", { skip: NO_SQLITE }, async () => {
  // a person saves b while the model is at work, and empties c
  const db = database((sql, n) => n === 2 && sql.exec("UPDATE translations SET text = 'của người', words = 2 WHERE id = 'cell-b'; UPDATE translations SET text = '', words = 0 WHERE id = 'cell-c'"));
  for (const key of ["a", "b", "c"]) db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)").run(`key-${key}`, key);
  db.sqlite.exec("INSERT INTO translations (id, key_id, language_id, text, words) VALUES ('cell-b', 'key-b', 'lang-vi', '', 0), ('cell-c', 'key-c', 'lang-vi', 'cũ', 1)");
  planRow(db, { words_used: 3 });
  const cells = ["a", "b", "c"].map((key) => ({ keyId: `key-${key}`, languageId: "lang-vi", text: "một hai ba", words: 3 }));
  const texts = () => Object.fromEntries(db.sqlite.prepare("SELECT key_id, text FROM translations").all().map((t) => [t.key_id, t.text]));

  await assert.rejects(fillCells(db, cells, MACHINE, { id: "user-1", allowed: 5 }), /NOT NULL constraint failed: account_plans\.words_used/);
  assert.deepEqual([stored(db).words_used, texts()], [3, { "key-b": "", "key-c": "cũ" }]);

  assert.deepEqual(await fillCells(db, cells, MACHINE, { id: "user-1", allowed: 9 }), [true, false, true]);
  assert.deepEqual(texts(), { "key-a": "một hai ba", "key-b": "của người", "key-c": "một hai ba" });
  assert.equal(stored(db).words_used, 9);
  assert.deepEqual(
    db.sqlite.prepare("SELECT t.key_id, t.state, t.mt, h.old_text, h.new_text, h.actor_type FROM translation_history h JOIN translations t ON t.id = h.translation_id ORDER BY t.key_id").all().map((h) => Object.values(h)),
    [["key-a", "translated", 1, null, "một hai ba", "machine"], ["key-c", "translated", 1, "", "một hai ba", "machine"]],
  );

  // an unlimited plan has no guard, and without plans no words are counted
  db.sqlite.exec("DELETE FROM translations");
  await fillCells(db, cells.slice(0, 1), MACHINE, { id: "user-1", allowed: null });
  await fillCells(db, cells.slice(1, 2).map((cell) => ({ ...cell, words: null })), MACHINE, null);
  assert.deepEqual([stored(db).words_used, cellWords(db)], [12, { "a:lang-vi": 3, "b:lang-vi": null }]);
});

test("a route that takes credits runs to its end when the client has gone", async () => {
  const { Hono } = await import("hono");
  for (const fails of [false, true]) {
    let finish;
    let isDone = false;
    const routes = new Hono();
    routes.onError((_, c) => c.text("failed", 500));
    routes.use("/work", toItsEnd);
    routes.post("/work", async (c) => {
      await new Promise((resolve) => (finish = resolve));
      isDone = true;
      if (fails) throw new Error("no backend");
      return c.text("done");
    });
    const kept = [];
    // nobody waits for the answer; Cloudflare lets the request go on for what waitUntil holds
    const answer = routes.request("/work", { method: "POST" }, {}, { waitUntil: (work) => kept.push(work), passThroughOnException() {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([kept.length, isDone], [1, false]);
    finish();
    await Promise.all(kept);
    assert.ok(isDone);
    assert.equal((await answer).status, fails ? 500 : 200);
  }
});

test("a cell is not filled once the text it was made from is another one, or gone, and its words do not count", { skip: NO_SQLITE }, async () => {
  const db = database((sql, n) => n === 1 && sql.exec("UPDATE translations SET text = 'Keep' WHERE id = 'base-b'; DELETE FROM translations WHERE id = 'base-c'"));
  for (const key of ["a", "b", "c"]) {
    db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)").run(`key-${key}`, key);
    db.sqlite.prepare("INSERT INTO translations (id, key_id, language_id, text) VALUES (?, ?, 'lang-en', 'Delete')").run(`base-${key}`, `key-${key}`);
  }
  planRow(db, { words_used: 3 });
  const cells = ["a", "b", "c"].map((key) => ({ keyId: `key-${key}`, languageId: "lang-vi", text: "xóa đi", words: 2, source: "Delete" }));
  assert.deepEqual(await fillCells(db, cells, MACHINE, { id: "user-1", allowed: 6 }, "lang-en"), [true, false, false]);
  assert.deepEqual(db.sqlite.prepare("SELECT key_id FROM translations WHERE language_id = 'lang-vi'").all().map((t) => t.key_id), ["key-a"]);
  assert.equal(stored(db).words_used, 5);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM translation_history").get().n, 1);
});

test("a write over the plan's words is refused before anything is written; shortening still passes", { skip: NO_SQLITE }, async () => {
  const db = database();
  // 4 words left before the limit
  const base = FREE_WORDS - 4;
  planRow(db, { words_used: base });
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
        plan: "free",
        used: FREE_WORDS - 1,
        allowed: FREE_WORDS,
        needed: 3,
        upgrade_url: `${ORIGIN}/#/billing`,
      });
      assert.match(e.message, /would add 3 words, but the account that owns this project stores 19,999 of the 20,000 words its Free plan allows/);
      return true;
    },
  );
  assert.equal(db.batches(), batches, "nothing was sent");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM keys").get().n, 1, "the new key was not created");

  // over the limit, as after a downgrade: a write that lowers the words or keeps them passes
  db.sqlite.exec(`UPDATE account_plans SET words_used = ${FREE_WORDS + 3}`);
  await writeCells(db, "project-1", [cell("a", "en", "one two")], ACTOR, account);
  await writeCells(db, "project-1", [cell("a", "en", "uno dos")], ACTOR, account);
  assert.equal(stored(db).words_used, FREE_WORDS + 2);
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
  planRow(db, { plan_credits: 0, purchased_credits: 7 });
  // no plan has one now; the limits type allows it
  const account = await getAccountPlan(db, BILLING, "user-1");
  account.limits = { ...account.limits, monthly_credits: null };
  const held = await reserveCredits(db, account, 50);
  assert.deepEqual([held.plan, held.purchased], [0, 0]);
  assert.deepEqual(balances(db), { plan_credits: 0, purchased_credits: 7 });
});

// The ends of a paid period's credit months, one after the other, each asked for at its first and at
// its last moment: a month starts where the one before it ended.
function creditMonthEnds(start, end) {
  const ends = [];
  for (let at = start; at < end; at = ends.at(-1)) {
    const month = creditMonth(start, end, new Date(at));
    assert.equal(month.start, at);
    assert.ok(month.end > at, `${at} to ${month.end}`);
    assert.deepEqual(creditMonth(start, end, new Date(Date.parse(month.end) - 1)), month);
    ends.push(month.end);
  }
  return ends;
}

test("a paid year is twelve credit months, each on the day the year started or the last day of a shorter month", () => {
  const days = (ends) => ends.map((end) => end.slice(0, 10));
  const fromDecember = creditMonthEnds("2026-12-22T05:30:15.250Z", "2027-12-22T05:30:15.250Z");
  assert.deepEqual(days(fromDecember), [
    "2027-01-22", "2027-02-22", "2027-03-22", "2027-04-22", "2027-05-22", "2027-06-22",
    "2027-07-22", "2027-08-22", "2027-09-22", "2027-10-22", "2027-11-22", "2027-12-22",
  ]);
  assert.ok(fromDecember.every((end) => end.endsWith("T05:30:15.250Z")), "a month keeps the time of day");
  // months count from the day the year started, so one short month does not move those after it
  assert.deepEqual(days(creditMonthEnds("2027-01-31T10:00:00.000Z", "2028-01-31T10:00:00.000Z")), [
    "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31", "2027-06-30", "2027-07-31",
    "2027-08-31", "2027-09-30", "2027-10-31", "2027-11-30", "2027-12-31", "2028-01-31",
  ]);
  // a year from a leap day ends on 28 February
  assert.deepEqual(days(creditMonthEnds("2028-02-29T10:00:00.000Z", "2029-02-28T10:00:00.000Z")), [
    "2028-03-29", "2028-04-29", "2028-05-29", "2028-06-29", "2028-07-29", "2028-08-29",
    "2028-09-29", "2028-10-29", "2028-11-29", "2028-12-29", "2029-01-29", "2029-02-28",
  ]);
  assert.equal(creditMonth("2028-01-31T10:00:00.000Z", "2029-01-31T10:00:00.000Z", new Date("2028-02-10T00:00:00.000Z")).end, "2028-02-29T10:00:00.000Z");
});

test("a paid month is one credit month, and a rest of a period joins the month before it unless it is half a month", () => {
  const month = (start, end) => ({ start: `${start}T10:00:00.000Z`, end: `${end}T10:00:00.000Z` });
  // months as Polar bills them: also those to and from a February billed on the 31st
  for (const [start, end] of [["2026-12-19", "2027-01-19"], ["2027-01-31", "2027-02-28"], ["2027-02-28", "2027-03-31"], ["2027-04-30", "2027-05-31"]]) {
    const paid = month(start, end);
    assert.deepEqual(creditMonthEnds(paid.start, paid.end), [paid.end], `${start} to ${end}`);
  }
  // 14 days after the first month belong to it; 15 and 16 are a month of their own
  const from = "2026-12-22T10:00:00.000Z";
  assert.deepEqual(creditMonthEnds(from, "2027-02-05T10:00:00.000Z"), ["2027-02-05T10:00:00.000Z"]);
  assert.deepEqual(creditMonthEnds(from, "2027-02-06T10:00:00.000Z"), ["2027-01-22T10:00:00.000Z", "2027-02-06T10:00:00.000Z"]);
  assert.deepEqual(creditMonthEnds(from, "2027-02-07T10:00:00.000Z"), ["2027-01-22T10:00:00.000Z", "2027-02-07T10:00:00.000Z"]);
});

test("outside a paid period its first or last credit month counts, and a period without both ends stays as it is", () => {
  const start = "2026-12-22T10:00:00.000Z";
  const end = "2027-12-22T10:00:00.000Z";
  const at = (now) => creditMonth(start, end, new Date(now));
  assert.deepEqual(at("2026-11-01T00:00:00.000Z"), { start, end: "2027-01-22T10:00:00.000Z" });
  for (const after of [end, "2029-06-01T00:00:00.000Z"]) assert.deepEqual(at(after), { start: "2027-11-22T10:00:00.000Z", end });
  assert.deepEqual(creditMonth(null, end, NOW), { start: null, end });
  assert.deepEqual(creditMonth(start, null, NOW), { start, end: null });
  assert.deepEqual(creditMonth(null, null, NOW), { start: null, end: null });
});

test("an ended Free period renews with the full allowance; Polar renews a subscription's", { skip: NO_SQLITE }, async () => {
  const ended = { period_start: "2026-10-01T00:00:00.000Z", period_end: "2026-11-01T00:00:00.000Z", plan_credits: 0 };
  const db = database();
  planRow(db, ended);
  const free = await getAccountPlan(db, BILLING, "user-1", NOW);
  assert.deepEqual([free.period_start, free.period_end, free.plan_credits], ["2026-12-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", 100]);

  db.sqlite
    .prepare("UPDATE account_plans SET plan = 'plus', subscription_id = 'sub_1', subscription_status = 'active', period_start = ?, period_end = ?, plan_credits = 0")
    .run(ended.period_start, ended.period_end);
  const plus = await getAccountPlan(db, BILLING, "user-1", NOW);
  assert.deepEqual([plus.period_end, plus.plan_credits], [ended.period_end, 0]);
});

test("a Plus plan without a live subscription renews each calendar month, also after a subscription ended", { skip: NO_SQLITE }, async () => {
  const db = database();
  // back on Free after its subscription ended, which leaves the subscription's ID and final state
  planRow(db, {
    subscription_id: "sub_a",
    subscription_status: "canceled",
    subscription_plan: "plus",
    period_start: "2026-12-01T00:00:00.000Z",
    period_end: "2027-01-01T00:00:00.000Z",
  });
  // Plus, written into the database; the account has spent its credits
  db.sqlite.exec("UPDATE account_plans SET plan = 'plus', plan_credits = 0");
  // in February, a new calendar month with the plan's full credits
  let account = await getAccountPlan(db, BILLING, "user-1", new Date("2027-02-03T08:00:00.000Z"));
  assert.deepEqual(
    [account.plan, account.period_start, account.period_end, account.plan_credits],
    ["plus", "2027-02-01T00:00:00.000Z", "2027-03-01T00:00:00.000Z", 1000],
  );
  // any state but active, trialing and past_due is no live subscription
  for (const [status, renews] of [["active", false], ["trialing", false], ["past_due", false], ["unpaid", true], ["incomplete", true], [null, true]]) {
    db.sqlite
      .prepare("UPDATE account_plans SET subscription_status = ?, period_start = '2026-10-01T00:00:00.000Z', period_end = '2026-11-01T00:00:00.000Z', plan_credits = 0")
      .run(status);
    assert.equal((await getAccountPlan(db, BILLING, "user-1", NOW)).plan_credits, renews ? 1000 : 0, `status ${status}`);
  }
});

test("a subscription sets the plan, its credits and its period; one that ends goes back to Free", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db, MONTH_OF_NOW);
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

// A state of sub_1 on Plus, live in the current period; `fields` changes it.
const subscriptionState = (fields = {}) => ({
  plan: "plus",
  subscriptionId: "sub_1",
  status: "active",
  cancelAtPeriodEnd: false,
  periodStart: "2026-12-19T10:00:00Z",
  periodEnd: "2027-01-19T10:00:00Z",
  ended: false,
  ...fields,
});

test("a subscription state older than the one the account holds changes nothing; a newer one applies", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  const apply = (fields) => applySubscription(db, BILLING, "user-1", subscriptionState(fields), NOW);
  const modified = () => stored(db).subscription_modified_at;
  // an upgrade to Pro that Polar made at 10:05
  let account = await apply({ plan: "pro", modifiedAt: "2026-12-19T10:05:00Z" });
  assert.deepEqual([account.plan, account.plan_credits, modified()], ["pro", 10_000, "2026-12-19T10:05:00.000Z"]);

  // states read before the upgrade and applied after it: Plus, and a pause
  account = await apply({ modifiedAt: "2026-12-19T10:01:00Z" });
  assert.deepEqual([account.plan, account.plan_credits, modified()], ["pro", 10_000, "2026-12-19T10:05:00.000Z"]);
  account = await apply({ status: "paused", ended: true, modifiedAt: "2026-12-19T10:02:00Z" });
  assert.deepEqual([account.plan, account.subscription_status], ["pro", "active"]);

  // the same state again applies, without its credits twice
  db.sqlite.exec("UPDATE account_plans SET plan_credits = 5");
  account = await apply({ plan: "pro", modifiedAt: "2026-12-19T10:05:00Z" });
  assert.deepEqual([account.plan, account.plan_credits], ["pro", 5]);

  // a newer state applies: a downgrade, with the time as Polar writes it
  account = await apply({ modifiedAt: "2026-12-19T10:09:00.123456+00:00" });
  assert.deepEqual([account.plan, account.plan_credits, modified()], ["plus", 5, "2026-12-19T10:09:00.123Z"]);

  // a state without modified_at applies by the other rules alone, and the stored time stays
  account = await apply({ plan: "pro" });
  assert.deepEqual([account.plan, modified()], ["pro", "2026-12-19T10:09:00.123Z"]);

  // another subscription's state is not compared with this one's time, and brings its own
  account = await apply({ subscriptionId: "sub_2", modifiedAt: "2026-12-01T00:00:00Z" });
  assert.deepEqual([account.plan, account.subscription_id, modified()], ["plus", "sub_2", "2026-12-01T00:00:00.000Z"]);
});

test("of two states of a subscription that Polar last changed at the same time, the one asked for later stays", { skip: NO_SQLITE }, async () => {
  const at = (minute) => `2026-12-19T10:${String(minute).padStart(2, "0")}:00Z`;
  const YEAR = { interval: "year", periodStart: "2026-12-19T10:00:00Z", periodEnd: "2027-12-19T10:00:00Z" };
  // a paid year, which Polar's answers change only in what it renews to
  for (const modifiedAt of [null, at(1)]) {
    const db = database();
    planRow(db);
    const apply = (fields) => applySubscription(db, BILLING, "user-1", subscriptionState({ ...YEAR, modifiedAt, ...fields }), NOW);
    const why = `modified_at ${modifiedAt}`;
    const next = (account) => [account.subscription_plan, account.subscription_interval];
    let account = await apply({ nextPlan: "pro", nextInterval: "month", askedAt: at(20) });
    assert.deepEqual(next(account), ["pro", "month"], why);
    account = await apply({ nextInterval: "month", askedAt: at(19) });
    assert.deepEqual(next(account), ["pro", "month"], `${why}, asked for earlier`);
    account = await apply({ nextInterval: "month", askedAt: at(20) });
    assert.deepEqual(next(account), ["plus", "month"], `${why}, asked for at the same time`);
    account = await apply({ askedAt: at(21) });
    assert.deepEqual(next(account), ["plus", "year"], `${why}, asked for later`);
    assert.equal(stored(db).subscription_asked_at, "2026-12-19T10:21:00.000Z");
    // its end goes by the same order
    account = await apply({ status: "canceled", ended: true, askedAt: at(20) });
    assert.deepEqual([account.plan, account.subscription_status], ["plus", "active"], why);
    account = await apply({ status: "canceled", ended: true, askedAt: at(22) });
    assert.deepEqual([account.plan, account.subscription_status], ["free", "canceled"], why);
  }

  // a later change is newer though Polar was asked for it earlier, as for the answer to the change
  // itself, and it applies whole, also with a period that starts earlier
  const db = database();
  planRow(db);
  const apply = (fields) => applySubscription(db, BILLING, "user-1", subscriptionState(fields), NOW);
  await apply({ ...YEAR, modifiedAt: at(1), askedAt: at(20) });
  let account = await apply({ interval: "month", periodStart: "2026-12-18T10:00:00Z", periodEnd: "2027-01-18T10:00:00Z", modifiedAt: at(2), askedAt: at(10) });
  assert.deepEqual([account.billing_interval, account.billing_end], ["month", "2027-01-18T10:00:00.000Z"]);
  // from then on it is the one the next is compared with
  account = await apply({ interval: "month", nextPlan: "pro", periodStart: "2026-12-18T10:00:00Z", periodEnd: "2027-01-18T10:00:00Z", modifiedAt: at(2), askedAt: at(11) });
  assert.equal(account.subscription_plan, "pro");
  // the time of asking says nothing between two subscriptions
  account = await apply({ subscriptionId: "sub_2", askedAt: at(3) });
  assert.deepEqual([account.subscription_id, account.subscription_plan], ["sub_2", "plus"]);
});

test("unpaid ends a live plan for good, so a past_due state applied after it changes nothing", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  const apply = (fields) => applySubscription(db, BILLING, "user-1", subscriptionState(fields), NOW);
  let account = await apply({ status: "past_due" });
  assert.equal(account.plan, "plus");
  db.sqlite.exec("UPDATE account_plans SET plan_credits = 0");
  // Polar revokes the subscription after its payment retries fail
  account = await apply({ status: "unpaid", ended: true });
  assert.deepEqual([account.plan, account.plan_credits, account.subscription_status], ["free", 100, "unpaid"]);
  // a state read just before the revocation, applied after it
  account = await apply({ status: "past_due" });
  assert.deepEqual([account.plan, account.plan_credits, account.subscription_status], ["free", 100, "unpaid"]);
});

test("a revocation ends the account's subscription even when the state read is live, and only that one", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  const apply = (fields) => applySubscription(db, BILLING, "user-1", subscriptionState(fields), NOW);
  await apply({ modifiedAt: "2026-12-19T10:05:00Z" });
  db.sqlite.exec("UPDATE account_plans SET plan_credits = 0");

  // the revocation of another subscription, read live, changes nothing
  let account = await apply({ subscriptionId: "sub_other", revoked: true });
  assert.deepEqual([account.plan, account.subscription_id, account.subscription_status], ["plus", "sub_1", "active"]);

  // the revocation of the account's own, read from before it (live, and older than the stored state)
  account = await apply({ revoked: true, modifiedAt: "2026-12-19T10:01:00Z" });
  assert.deepEqual(
    [account.plan, account.plan_credits, account.subscription_id, account.subscription_status],
    ["free", 100, "sub_1", "canceled"],
  );
  assert.equal(stored(db).subscription_modified_at, "2026-12-19T10:05:00.000Z");
  // it stays ended, whatever a later read says
  account = await apply({ modifiedAt: "2026-12-19T10:30:00Z" });
  assert.deepEqual([account.plan, account.subscription_status], ["free", "canceled"]);

  // an account without a subscription: a revocation read live changes nothing
  const fresh = database();
  planRow(fresh);
  account = await applySubscription(fresh, BILLING, "user-1", subscriptionState({ revoked: true }), NOW);
  assert.deepEqual([account.plan, account.subscription_id], ["free", null]);
});

// The database, where `run` runs once, just before the first statement whose SQL matches: what
// another request commits between this one's read and its write.
function interrupted(db, matches, run) {
  let ran = false;
  const wrap = (statement) => {
    const after = async (method) => {
      if (!ran && matches.test(statement.sql)) {
        ran = true;
        await run();
      }
      return statement[method]();
    };
    return {
      ...statement,
      bind: (...values) => wrap(statement.bind(...values)),
      all: () => after("all"),
      first: () => after("first"),
      run: () => after("run"),
    };
  };
  return { ...db, prepare: (sql) => wrap(db.prepare(sql)) };
}

// The year from NOW's morning paid for, as fields of a subscription state, and what the account
// stores about the period paid for and how the plan is paid.
const PAID_YEAR = { interval: "year", periodStart: "2026-12-19T10:00:00Z", periodEnd: "2027-12-19T10:00:00Z" };
const NEXT_PAID_YEAR = { interval: "year", periodStart: "2027-12-19T10:00:00Z", periodEnd: "2028-12-19T10:00:00Z" };
const paidPeriod = (db) => {
  const { billing_start, billing_end, billing_interval, subscription_interval } = stored(db);
  return [billing_start, billing_end, billing_interval, subscription_interval];
};
const creditPeriod = (account) => [account.period_start, account.period_end, account.plan_credits];
const spend = (db, left) => db.sqlite.prepare("UPDATE account_plans SET plan_credits = ?").run(left);

test("a plan paid by the year gets its credits month by month until the paid year ends", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db, MONTH_OF_NOW);
  const apply = (fields, now) => applySubscription(db, BILLING, "user-1", subscriptionState({ ...PAID_YEAR, ...fields }), new Date(now));
  const read = (now) => getAccountPlan(db, BILLING, "user-1", new Date(now));
  const year = ["2026-12-19T10:00:00.000Z", "2027-12-19T10:00:00.000Z", "year", "year"];

  let account = await apply({}, NOW);
  assert.deepEqual(creditPeriod(account), ["2026-12-19T10:00:00.000Z", "2027-01-19T10:00:00.000Z", 1000]);
  assert.deepEqual([account.billing_end, account.billing_interval, account.subscription_interval], ["2027-12-19T10:00:00.000Z", "year", "year"]);
  assert.deepEqual(paidPeriod(db), year);

  // the same state again, and later ones of the same month, give nothing
  spend(db, 400);
  account = await apply({}, NOW);
  assert.equal(account.plan_credits, 400);
  account = await apply({ seats: 3, modifiedAt: "2027-01-19T09:00:00Z" }, "2027-01-19T09:59:59.999Z");
  assert.deepEqual([...creditPeriod(account), account.seats_purchased], ["2026-12-19T10:00:00.000Z", "2027-01-19T10:00:00.000Z", 400, 2]);

  // the first request of the next month renews them, once
  account = await read("2027-01-19T10:00:00Z");
  assert.deepEqual(creditPeriod(account), ["2027-01-19T10:00:00.000Z", "2027-02-19T10:00:00.000Z", 1000]);
  spend(db, 7);
  assert.equal((await read("2027-01-20T00:00:00Z")).plan_credits, 7);
  account = await apply({ seats: 4, modifiedAt: "2027-01-20T00:00:00Z" }, "2027-01-20T00:00:00Z");
  assert.deepEqual(creditPeriod(account), ["2027-01-19T10:00:00.000Z", "2027-02-19T10:00:00.000Z", 7]);

  // months without a request give nothing extra, also when Polar's word comes first
  account = await apply({ seats: 2, modifiedAt: "2027-06-25T00:00:00Z" }, "2027-06-25T00:00:00Z");
  assert.deepEqual(creditPeriod(account), ["2027-06-19T10:00:00.000Z", "2027-07-19T10:00:00.000Z", 1000]);
  assert.deepEqual(paidPeriod(db), year, "the paid year stays");

  // the last month ends with the year, and only Polar's renewal starts another
  account = await read("2027-12-01T00:00:00Z");
  assert.deepEqual(creditPeriod(account), ["2027-11-19T10:00:00.000Z", "2027-12-19T10:00:00.000Z", 1000]);
  spend(db, 5);
  for (const after of ["2027-12-19T10:00:00Z", "2028-02-01T00:00:00Z"]) {
    account = await read(after);
    assert.deepEqual(creditPeriod(account), ["2027-11-19T10:00:00.000Z", "2027-12-19T10:00:00.000Z", 5], after);
  }
  // nor does an account that was last used months before the end get those of the last month, by itself
  // or from a state that still names the year that is over
  db.sqlite.exec("UPDATE account_plans SET period_start = '2027-06-19T10:00:00.000Z', period_end = '2027-07-19T10:00:00.000Z'");
  const june = ["2027-06-19T10:00:00.000Z", "2027-07-19T10:00:00.000Z", 5];
  assert.deepEqual(creditPeriod(await read("2027-12-20T00:00:00Z")), june);
  account = await apply({ seats: 5, modifiedAt: "2027-12-19T10:00:01Z" }, "2027-12-19T10:00:02Z");
  assert.deepEqual([...creditPeriod(account), account.seats_purchased], [...june, 4]);
  account = await apply({ ...NEXT_PAID_YEAR, modifiedAt: "2027-12-19T10:00:05Z" }, "2027-12-19T10:00:10Z");
  assert.deepEqual(creditPeriod(account), ["2027-12-19T10:00:00.000Z", "2028-01-19T10:00:00.000Z", 1000]);
  assert.equal(account.billing_end, "2028-12-19T10:00:00.000Z");

  // the end clears the paid period with the plan
  account = await apply({ ...NEXT_PAID_YEAR, status: "canceled", ended: true, modifiedAt: "2028-01-02T00:00:00Z" }, "2028-01-02T00:00:00Z");
  assert.deepEqual([account.plan, ...creditPeriod(account)], ["free", "2028-01-01T00:00:00.000Z", "2028-02-01T00:00:00.000Z", 100]);
  assert.deepEqual(paidPeriod(db), [null, null, null, null]);
});

test("a change to the month scheduled for a paid year waits for its renewal; one to the year starts a new month at once", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db, MONTH_OF_NOW);
  const apply = (fields, now) => applySubscription(db, BILLING, "user-1", subscriptionState(fields), new Date(now));
  // paid by the month, then changed to the year: a new period, with the plan's full credits
  let account = await apply({ interval: "month" }, NOW);
  assert.deepEqual([account.billing_end, account.billing_interval, account.subscription_interval], ["2027-01-19T10:00:00.000Z", "month", "month"]);
  spend(db, 3);
  const year = { interval: "year", periodStart: "2026-12-22T08:00:00Z", periodEnd: "2027-12-22T08:00:00Z" };
  account = await apply(year, "2026-12-22T08:00:02Z");
  assert.deepEqual(creditPeriod(account), ["2026-12-22T08:00:00.000Z", "2027-01-22T08:00:00.000Z", 1000]);

  // the scheduled change shows, and changes neither the period nor the credits
  spend(db, 3);
  account = await apply({ ...year, nextInterval: "month" }, "2027-01-05T00:00:00Z");
  assert.deepEqual([account.plan, account.billing_interval, account.subscription_interval], ["plus", "year", "month"]);
  assert.deepEqual([...creditPeriod(account), account.billing_end], ["2026-12-22T08:00:00.000Z", "2027-01-22T08:00:00.000Z", 3, "2027-12-22T08:00:00.000Z"]);
  // the renewal pays by the month from then on
  account = await apply({ interval: "month", periodStart: "2027-12-22T08:00:00Z", periodEnd: "2028-01-22T08:00:00Z" }, "2027-12-22T08:00:03Z");
  assert.deepEqual([account.billing_interval, account.subscription_interval, account.billing_end], ["month", "month", "2028-01-22T08:00:00.000Z"]);
  assert.deepEqual(creditPeriod(account), ["2027-12-22T08:00:00.000Z", "2028-01-22T08:00:00.000Z", 1000]);
});

test("a state from before the paid period leaves that period; another subscription's brings its own", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  const apply = (fields, now) => applySubscription(db, BILLING, "user-1", subscriptionState(fields), new Date(now));
  await apply({ ...NEXT_PAID_YEAR, modifiedAt: "2027-12-19T10:00:05Z" }, "2027-12-19T10:00:10Z");
  spend(db, 8);
  // read before the renewal and applied after it, without a modified_at to tell
  let account = await apply(PAID_YEAR, "2027-12-19T10:00:20Z");
  assert.deepEqual([...creditPeriod(account), account.billing_end], ["2027-12-19T10:00:00.000Z", "2028-01-19T10:00:00.000Z", 8, "2028-12-19T10:00:00.000Z"]);
  assert.deepEqual(paidPeriod(db), ["2027-12-19T10:00:00.000Z", "2028-12-19T10:00:00.000Z", "year", "year"]);
  // so the next month renews its credits by itself
  account = await getAccountPlan(db, BILLING, "user-1", new Date("2028-01-20T00:00:00Z"));
  assert.deepEqual(creditPeriod(account), ["2028-01-19T10:00:00.000Z", "2028-02-19T10:00:00.000Z", 1000]);
  // a state of the current period may move its end, and one that names no period leaves it
  account = await apply({ ...NEXT_PAID_YEAR, periodEnd: "2028-12-20T10:00:00Z" }, "2028-01-20T00:00:00Z");
  assert.equal(account.billing_end, "2028-12-20T10:00:00.000Z");
  account = await apply({ interval: "year", periodStart: null, periodEnd: null }, "2028-01-20T00:00:00Z");
  assert.equal(account.billing_end, "2028-12-20T10:00:00.000Z");
  // another subscription's paid period replaces it, though it started earlier
  await apply({ interval: "month", subscriptionId: "sub_2" }, "2028-01-20T00:00:00Z");
  assert.deepEqual(paidPeriod(db), ["2026-12-19T10:00:00.000Z", "2027-01-19T10:00:00.000Z", "month", "month"]);
});

test("two requests that find a credit month of a paid year over renew it once", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db, MONTH_OF_NOW);
  await applySubscription(db, BILLING, "user-1", subscriptionState(PAID_YEAR), NOW);
  spend(db, 0);
  const later = new Date("2027-01-20T00:00:00.000Z");
  // the other request renews the month and spends 30 of its credits before this one writes
  const racing = interrupted(db, /^UPDATE account_plans SET period_start/, async () => {
    const other = await getAccountPlan(db, BILLING, "user-1", later);
    assert.equal(other.plan_credits, 1000);
    await reserveCredits(db, other, 30);
  });
  const account = await getAccountPlan(racing, BILLING, "user-1", later);
  assert.deepEqual(creditPeriod(account), ["2027-01-19T10:00:00.000Z", "2027-02-19T10:00:00.000Z", 970]);

  // Polar's word about the subscription, arriving at the same moment, gives them no second time
  const month = new Date("2027-02-20T00:00:00.000Z");
  const both = interrupted(db, /^UPDATE account_plans SET plan = \?1/, async () => {
    await reserveCredits(db, await getAccountPlan(db, BILLING, "user-1", month), 40);
  });
  const state = await applySubscription(both, BILLING, "user-1", subscriptionState(PAID_YEAR), month);
  assert.deepEqual(creditPeriod(state), ["2027-02-19T10:00:00.000Z", "2027-03-19T10:00:00.000Z", 960]);
});

test("a plan that changed while its credit month was renewed keeps its own allowance", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db, MONTH_OF_NOW);
  await applySubscription(db, BILLING, "user-1", subscriptionState(PAID_YEAR), NOW);
  const later = new Date("2027-01-20T00:00:00.000Z");
  const racing = interrupted(db, /^UPDATE account_plans SET period_start/, () => db.sqlite.exec("UPDATE account_plans SET plan = 'pro', plan_credits = 10000"));
  const account = await getAccountPlan(racing, BILLING, "user-1", later);
  assert.deepEqual([account.plan, account.plan_credits], ["pro", 10_000]);
});

test("a live subscription from before the paid period was stored waits for Polar, whose next word gives no credits twice", { skip: NO_SQLITE }, async () => {
  const db = database(undefined, { before: "0015" });
  const period = { period_start: "2026-12-19T10:00:00.000Z", period_end: "2027-01-19T10:00:00.000Z" };
  planRow(db, { plan: "plus", plan_credits: 12, subscription_id: "sub_1", subscription_status: "active", subscription_plan: "plus", ...period });
  db.sqlite.exec(readFileSync(new URL("0015_yearly_plans.sql", MIGRATIONS), "utf8"));
  assert.deepEqual(paidPeriod(db), [null, null, null, null]);
  assert.deepEqual([stored(db).plan_credits, stored(db).period_end], [12, period.period_end], "the migration changes no account");

  // its month is over and Polar has not said that it renewed
  const late = new Date("2027-01-19T11:00:00.000Z");
  let account = await getAccountPlan(db, BILLING, "user-1", late);
  assert.deepEqual([...creditPeriod(account), account.billing_end, account.billing_interval], [period.period_start, period.period_end, 12, null, null]);
  // a state of the same period stores what was paid for, and gives nothing
  account = await applySubscription(db, BILLING, "user-1", subscriptionState({ interval: "month" }), late);
  assert.deepEqual(creditPeriod(account), [period.period_start, period.period_end, 12]);
  assert.deepEqual(paidPeriod(db), [period.period_start, period.period_end, "month", "month"]);
  // the renewal does
  account = await applySubscription(db, BILLING, "user-1", subscriptionState({ interval: "month", periodStart: "2027-01-19T10:00:00Z", periodEnd: "2027-02-19T10:00:00Z" }), late);
  assert.deepEqual(creditPeriod(account), ["2027-01-19T10:00:00.000Z", "2027-02-19T10:00:00.000Z", 1000]);
});

test("a credit period that began within the paid month gives no more credits in that month when it ends", { skip: NO_SQLITE }, async () => {
  const db = database();
  // as migration 0013 left accounts on Enterprise: a period from then to the end of the calendar month
  planRow(db, { plan: "pro", plan_credits: 400, subscription_id: "sub_1", subscription_status: "active", subscription_plan: "pro", period_start: "2026-12-19T11:00:00.000Z", period_end: "2027-01-01T00:00:00.000Z" });
  const paid = { plan: "pro", interval: "month", periodStart: "2026-12-10T10:00:00Z", periodEnd: "2027-01-10T10:00:00Z" };
  await applySubscription(db, BILLING, "user-1", subscriptionState(paid), NOW);
  const account = await getAccountPlan(db, BILLING, "user-1", new Date("2027-01-02T00:00:00.000Z"));
  assert.deepEqual([...creditPeriod(account), account.billing_end], ["2026-12-19T11:00:00.000Z", "2027-01-01T00:00:00.000Z", 400, "2027-01-10T10:00:00.000Z"]);
});

test("migration 0013 moves Enterprise accounts to Free, or to Pro while a subscription is live, without an early refill", { skip: NO_SQLITE }, async () => {
  // the database before the migration, with three accounts an admin put on Enterprise
  const db = database(undefined, { before: "0013" });
  db.sqlite.exec(`
    INSERT INTO users (id, email, name, password_hash) VALUES ('user-2', 'two@example.com', 'Two', 'x'), ('user-3', 'three@example.com', 'Three', 'x');
    UPDATE users SET is_admin = 1 WHERE id = 'user-3';
  `);
  const calendar = { period_start: "2026-12-01T00:00:00.000Z", period_end: "2027-01-01T00:00:00.000Z" };
  const enterprise = (userId, columns) => {
    const row = { user_id: userId, plan: "enterprise", words_limit: 500_000, monthly_credits: 50_000, keys_per_project: null, seats_limit: 25, ...calendar, ...columns };
    const names = Object.keys(row);
    db.sqlite.prepare(`INSERT INTO account_plans (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...Object.values(row));
  };
  // without a subscription
  enterprise("user-1", { plan_credits: 40_000 });
  // on Pro in Polar, with a switch to Plus scheduled for the next period: the account stores Plus
  enterprise("user-2", { plan_credits: 400, subscription_id: "sub_2", subscription_status: "active", subscription_plan: "plus", seats_purchased: 2 });
  // a subscription that ended
  enterprise("user-3", { plan_credits: 40_000, subscription_id: "sub_3", subscription_status: "canceled", subscription_plan: "pro" });

  const migrated = new Date().toISOString();
  db.sqlite.exec(readFileSync(new URL("0013_drop_admin_and_enterprise.sql", MIGRATIONS), "utf8"));
  const row = (userId) => ({ ...db.sqlite.prepare("SELECT plan, plan_credits, period_start, period_end, seats_purchased FROM account_plans WHERE user_id = ?").get(userId) });
  assert.deepEqual(row("user-1"), { plan: "free", plan_credits: 100, ...calendar, seats_purchased: 0 });
  assert.deepEqual(row("user-3"), { plan: "free", plan_credits: 100, ...calendar, seats_purchased: 0 });
  const live = row("user-2");
  assert.deepEqual([live.plan, live.plan_credits, live.period_end, live.seats_purchased], ["pro", 400, calendar.period_end, 2]);
  assert.ok(live.period_start >= migrated, `the period starts at the migration: ${live.period_start}`);
  const columns = (table) => db.sqlite.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((c) => c.name);
  assert.ok(!columns("users").includes("is_admin"));
  for (const gone of ["words_limit", "monthly_credits", "keys_per_project", "seats_limit"]) assert.ok(!columns("account_plans").includes(gone), gone);

  // the migrations since, whose columns the Worker reads
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && f >= "0014").sort()) {
    db.sqlite.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  // Polar's state of the current period: the plan it is on, and no refill
  const day = 24 * 60 * 60 * 1000;
  const at = (days) => new Date(Date.now() + days * day).toISOString();
  const state = { subscriptionId: "sub_2", status: "active", cancelAtPeriodEnd: false, ended: false, seats: 3 };
  const renewal = at(25);
  let account = await applySubscription(db, BILLING, "user-2", { ...state, plan: "pro", nextPlan: "plus", periodStart: at(-5), periodEnd: renewal }, new Date());
  assert.deepEqual([account.plan, account.plan_credits, account.period_start, account.subscription_plan], ["pro", 400, live.period_start, "plus"]);
  // its next renewal starts a new period, on Plus, with Plus's credits
  account = await applySubscription(db, BILLING, "user-2", { ...state, plan: "plus", periodStart: renewal, periodEnd: at(56) }, new Date());
  assert.deepEqual([account.plan, account.plan_credits, account.period_start], ["plus", 1000, renewal]);
});

test("a run of the hourly cron counts a share of the rows the instance may write a day", () => {
  // the default budget, the one the docs have for the Workers Free plan, and the ends
  const cases = [[undefined, 20_000], ["1000000", 20_000], ["50000", 1000], ["0", 1000], ["100000000", 100_000]];
  for (const [budget, rows] of cases) assert.equal(wordsPerRun({ DAILY_WRITE_LIMIT: budget }), rows, String(budget));
});

test("the hourly cron counts uncounted words in one pass, a chunk a run, and recounts each account's total", { skip: NO_SQLITE }, async () => {
  const db = database();
  planRow(db);
  const cursor = () => db.sqlite.prepare("SELECT value FROM billing_state WHERE name = 'words_cursor'").get()?.value ?? null;
  // five rows written while billing was off; one of them counted since
  await writeCells(
    db,
    "project-1",
    [cell("a", "en", "Find your bus"), cell("a", "vi", "Tìm xe buýt"), cell("b", "en", "Go"), cell("c", "en", "one two"), cell("d", "en", "")],
    ACTOR,
    null,
  );
  db.sqlite.exec("UPDATE translations SET words = 42 WHERE text = 'Go'; UPDATE account_plans SET words_used = 999");
  const rowids = db.sqlite.prepare("SELECT rowid AS r FROM translations ORDER BY rowid").all().map((r) => r.r);

  // two rows a run: each run reads the next rows after the place it saved, and counts the uncounted
  assert.deepEqual({ ...(await countUncountedWords(db, 2)) }, { read: 2, counted: 2, complete: false });
  assert.equal(cursor(), String(rowids[1]));
  assert.deepEqual({ ...(await countUncountedWords(db, 2)) }, { read: 2, counted: 1, complete: false });
  assert.equal(cursor(), String(rowids[3]));
  // a run that reads fewer rows than it may completes the pass
  assert.deepEqual({ ...(await countUncountedWords(db, 2)) }, { read: 1, counted: 1, complete: true });
  assert.equal(cursor(), "complete");
  assert.deepEqual(cellWords(db), { "a:lang-en": 3, "a:lang-vi": 3, "b:lang-en": 42, "c:lang-en": 2, "d:lang-en": 0 });
  await recountWords(db);
  assert.equal(stored(db).words_used, 50);

  // a complete pass reads nothing more: rows written while billing is on are counted as written
  db.sqlite.exec("UPDATE translations SET words = NULL WHERE text = 'one two'");
  const batches = db.batches();
  assert.deepEqual({ ...(await countUncountedWords(db, 2)) }, { read: 0, counted: 0, complete: true });
  assert.equal(db.batches(), batches, "nothing was written");

  // with billing off the cron forgets the place, so the next pass with billing on starts over
  await forgetWordsCursor(db);
  assert.equal(cursor(), null);
  await forgetWordsCursor(db);
  assert.deepEqual({ ...(await countUncountedWords(db, 10)) }, { read: 5, counted: 1, complete: true });
  assert.equal(cellWords(db)["c:lang-en"], 2);

  // a place that is no rowid starts the pass over
  db.sqlite.exec("UPDATE billing_state SET value = 'junk'; UPDATE translations SET words = NULL WHERE text = ''");
  assert.deepEqual({ ...(await countUncountedWords(db, 10)) }, { read: 5, counted: 1, complete: true });
  assert.equal(cellWords(db)["d:lang-en"], 0);

  // a run goes over as many batches as fit in its rows, each stored with its place before the next
  const again = () => db.sqlite.exec("DELETE FROM billing_state; UPDATE translations SET words = NULL");
  again();
  assert.deepEqual({ ...(await countUncountedWords(db, 5, 2)) }, { read: 4, counted: 4, complete: false });
  assert.equal(cursor(), String(rowids[3]));
  assert.deepEqual({ ...(await countUncountedWords(db, 5, 2)) }, { read: 1, counted: 1, complete: true });
  again();
  assert.deepEqual({ ...(await countUncountedWords(db, 100, 2)) }, { read: 5, counted: 5, complete: true });
  // one that is cut short leaves what it stored, and the next goes on from there
  again();
  db.sqlite.exec(`CREATE TRIGGER cut_short BEFORE UPDATE OF words ON translations WHEN OLD.rowid = ${rowids[2]} BEGIN SELECT RAISE(ABORT, 'cut short'); END`);
  await assert.rejects(countUncountedWords(db, 100, 2), /cut short/);
  assert.equal(cursor(), String(rowids[1]));
  db.sqlite.exec("DROP TRIGGER cut_short");
  assert.deepEqual({ ...(await countUncountedWords(db, 100, 2)) }, { read: 3, counted: 3, complete: true });
  db.sqlite.exec("UPDATE translations SET words = 42 WHERE text = 'Go'");

  // an account that signed up while billing was off has no plan row: the recount adds a Free one,
  // with this month's credits and the welcome credits, and leaves the rows that exist as they are
  db.sqlite.exec("INSERT INTO users (id, email, name, password_hash) VALUES ('user-2', 'late@example.com', 'Late', 'x')");
  const now = new Date("2027-03-14T10:00:00.000Z");
  await recountWords(db, now);
  const late = db.sqlite.prepare("SELECT plan, words_used, period_start, period_end, plan_credits, purchased_credits FROM account_plans WHERE user_id = 'user-2'").get();
  assert.deepEqual({ ...late }, {
    plan: "free",
    words_used: 0,
    period_start: "2027-03-01T00:00:00.000Z",
    period_end: "2027-04-01T00:00:00.000Z",
    plan_credits: 100,
    purchased_credits: 1000,
  });
  assert.equal(stored(db).words_used, 50);
});

// ---------- the credits an account starts with ----------

const signUp = (db, ...ids) => {
  for (const id of ids) db.sqlite.prepare("INSERT INTO users (id, email, name, password_hash) VALUES (?1, ?1 || '@example.com', ?1, '')").run(id);
};
// each account's balance that does not expire and its grants, null for an account without a row
const gifts = (db) =>
  Object.fromEntries(
    db.sqlite
      .prepare("SELECT u.id, a.purchased_credits AS kept FROM users u LEFT JOIN account_plans a ON a.user_id = u.id ORDER BY u.id")
      .all()
      .map(({ id, kept }) => [id, [kept, db.sqlite.prepare("SELECT kind, credits, external_id FROM credit_grants WHERE user_id = ? ORDER BY rowid").all(id).map((g) => Object.values(g).join(" "))]]),
  );
const welcome = (id) => [1000, [`welcome 1000 welcome:${id}`]];

test("an account gets the welcome credits with its row, once, also when requests for it race", { skip: NO_SQLITE }, async () => {
  assert.equal(WELCOME_CREDITS, 1000);
  const db = database();
  signUp(db, "user-2");
  const [one, other] = await Promise.all([getAccountPlan(db, BILLING, "user-1", NOW), getAccountPlan(db, BILLING, "user-1", NOW)]);
  assert.deepEqual([one.plan, one.plan_credits, one.purchased_credits], ["free", 100, 1000]);
  assert.deepEqual(other, one);
  assert.equal(db.batches(), 2, "both found no row and sent the batch");
  assert.deepEqual(gifts(db), { "user-1": welcome("user-1"), "user-2": [null, []] }, "and nobody else gets anything");

  // sent again, alone or for every account, it changes nothing for one that has its row
  db.sqlite.exec("UPDATE account_plans SET purchased_credits = 7");
  await db.batch(accountPlanInserts(db, "user-1", NOW));
  await recountWords(db, NOW);
  await recountWords(db, NOW);
  assert.deepEqual(gifts(db), { "user-1": [7, welcome("user-1")[1]], "user-2": welcome("user-2") });

  // an account whose row went, while the grant tells that it had its credits, gets no more of them
  db.sqlite.exec("DELETE FROM account_plans");
  await getAccountPlan(db, BILLING, "user-1", NOW);
  await recountWords(db, NOW);
  assert.deepEqual(gifts(db), { "user-1": [0, welcome("user-1")[1]], "user-2": [0, welcome("user-2")[1]] });
  // and nobody without an account gets a row or a grant
  await db.batch(accountPlanInserts(db, "nobody", NOW));
  assert.deepEqual(Object.keys(gifts(db)), ["user-1", "user-2"]);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_grants").get().n, 2);
});

test("the welcome credits and the row that holds them are written together or not at all", { skip: NO_SQLITE }, async () => {
  const db = database();
  db.sqlite.exec("CREATE TRIGGER no_row BEFORE INSERT ON account_plans BEGIN SELECT RAISE(ABORT, 'no row today'); END");
  await assert.rejects(getAccountPlan(db, BILLING, "user-1", NOW), /no row today/);
  assert.deepEqual(gifts(db), { "user-1": [null, []] });
  db.sqlite.exec("DROP TRIGGER no_row");
  await getAccountPlan(db, BILLING, "user-1", NOW);
  assert.deepEqual(gifts(db), { "user-1": welcome("user-1") });
});

test("the welcome credits are spent after the plan's, and stay when a new month begins", { skip: NO_SQLITE }, async () => {
  const db = database();
  const held = await reserveCredits(db, await getAccountPlan(db, BILLING, "user-1", NOW), 150);
  assert.deepEqual([held.plan, held.purchased], [100, 50]);
  assert.deepEqual(balances(db), { plan_credits: 0, purchased_credits: 950 });
  const next = await getAccountPlan(db, BILLING, "user-1", new Date("2027-01-02T00:00:00.000Z"));
  assert.deepEqual([next.plan_credits, next.purchased_credits], [100, 950]);
  await refundCredits(db, held, 50);
  assert.deepEqual(balances(db), { plan_credits: 100, purchased_credits: 1000 });
});

test("an account made with a code by email starts with the welcome credits where plans are sold, and without a row elsewhere", { skip: NO_SQLITE }, async () => {
  const [{ Hono }, { codeRoutes }] = await Promise.all([import("hono"), import("../worker/login-code.ts")]);
  const app = new Hono();
  app.route("/", codeRoutes);
  app.onError((e, c) => c.json({ error: { code: e.code, message: e.message } }, e.status ?? 500));
  for (const billing of [BILLING, {}]) {
    const db = database();
    const at = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
    db.sqlite
      .prepare("INSERT INTO login_codes (request_hash, email, code_hash, signup_name, created_at, expires_at, sent_at) VALUES (?, 'code@example.com', ?, 'Code', ?, ?, ?)")
      .run(await sha256hex("request-1"), await sha256hex("request-1:123456"), at(-1), at(9), at(-1));
    const verify = () =>
      app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ request: "request-1", code: "123456" }) }, { DB: db, ...billing });
    // the code sent twice at once makes one account
    const answers = await Promise.all([verify(), verify()]);
    const made = answers.filter((res) => res.status === 200);
    assert.equal(made.length, 1, String(answers.map((res) => res.status)));
    const { user, created } = await made[0].json();
    assert.equal(created, true);
    assert.deepEqual(gifts(db), { "user-1": [null, []], [user.id]: billing === BILLING ? welcome(user.id) : [null, []] });
  }
});

test("the migration gives the welcome credits to accounts that have a row, before or after the Worker that gives them itself", { skip: NO_SQLITE }, async () => {
  const migrate = (db) => db.sqlite.exec(readFileSync(new URL("0018_welcome_credits.sql", MIGRATIONS), "utf8"));
  const older = (db) => {
    signUp(db, "bought", "spent", "without");
    db.sqlite.exec(`
      INSERT INTO account_plans (user_id, plan_credits, purchased_credits) VALUES ('bought', 40, 5000), ('spent', 0, 0);
      INSERT INTO credit_grants (id, user_id, kind, credits, external_id) VALUES ('g-1', 'bought', 'purchase', 5000, 'order-1')`);
  };
  const expected = {
    bought: [6000, ["purchase 5000 order-1", "welcome 1000 welcome:bought"]],
    new: welcome("new"),
    spent: [1000, ["welcome 1000 welcome:spent"]],
    "user-1": welcome("user-1"),
    without: welcome("without"),
  };

  // the Worker first: it has given two accounts theirs, one of which spent some
  const worker = database(undefined, { before: "0018" });
  older(worker);
  signUp(worker, "new");
  await getAccountPlan(worker, BILLING, "new", NOW);
  await reserveCredits(worker, await getAccountPlan(worker, BILLING, "user-1", NOW), 300);
  assert.deepEqual(gifts(worker).bought, [5000, ["purchase 5000 order-1"]], "accounts with a row wait for the migration");
  migrate(worker);
  assert.deepEqual(gifts(worker), { ...expected, "user-1": [800, expected["user-1"][1]], without: [null, []] });
  await recountWords(worker, NOW);
  assert.deepEqual(gifts(worker), { ...expected, "user-1": [800, expected["user-1"][1]] });
  assert.deepEqual(worker.sqlite.prepare("SELECT plan_credits FROM account_plans WHERE user_id = 'bought'").get().plan_credits, 40, "the plan's credits stay as they are");

  // the migration first: an account that the Worker before it makes in between has a row without them,
  // and gets them when the migration runs again
  const migration = database(undefined, { before: "0018" });
  older(migration);
  migrate(migration);
  signUp(migration, "new");
  migration.sqlite.exec("INSERT INTO account_plans (user_id) VALUES ('new')");
  await recountWords(migration, NOW);
  assert.deepEqual(gifts(migration), { ...expected, new: [0, []] });
  migrate(migration);
  migrate(migration);
  assert.deepEqual(gifts(migration), expected);
});

// ---------- machine translation's credits ----------

// POST /v1/projects/:slug/translate runs in process, as worker/index.ts mounts it, loaded with Node's
// own type stripping like worker/core.ts above.
const NO_ROUTE = NO_SQLITE;
let routeModules = null;
if (!NO_ROUTE) {
  const [{ transferRoutes }, { catalogRoutes }, { qaRoutes }, { glossaryRoutes }, { billingRoutes }] = await Promise.all([
    import("../worker/routes/transfer.ts"),
    import("../worker/routes/catalog.ts"),
    import("../worker/routes/qa.ts"),
    import("../worker/routes/glossary.ts"),
    import("../worker/billing.ts"),
  ]);
  routeModules = { transferRoutes, catalogRoutes, qaRoutes, glossaryRoutes, billingRoutes };
}

// The database, where the statements `fails` picks fail as D1 fails on an error. `fails` gets each
// statement's SQL and how many statements with the same SQL ran before it.
function failing(db, fails) {
  const ran = new Map();
  const wrap = (statement) => {
    const check = () => {
      const n = ran.get(statement.sql) ?? 0;
      ran.set(statement.sql, n + 1);
      if (fails(statement.sql, n)) throw new Error("D1_ERROR: the database failed on demand");
    };
    return {
      ...statement,
      bind: (...values) => wrap(statement.bind(...values)),
      first: async () => (check(), statement.first()),
      all: async () => (check(), statement.all()),
      run: async () => (check(), statement.run()),
    };
  };
  return { ...db, prepare: (sql) => wrap(db.prepare(sql)) };
}

// Three keys whose English texts have 2, 3 and 1 words, in this order, and user-1's account with 4
// plan credits and 10 purchased ones. The translation of all three costs 6 credits: the plan's 4
// and 2 purchased.
const SOURCES = { a: "one two", b: "three four five", c: "six" };
function translatable(db, columns = {}) {
  Object.entries(SOURCES).forEach(([key, text], i) => {
    db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)").run(`key-${i + 1}`, key);
    db.sqlite
      .prepare("INSERT INTO translations (id, key_id, language_id, text, words) VALUES (?, ?, 'lang-en', ?, ?)")
      .run(`cell-${i + 1}`, `key-${i + 1}`, text, countWords(text, "en"));
  });
  planRow(db, { plan_credits: 4, purchased_credits: 10, words_used: 6, ...columns });
}

const translate = (db, ai, body = { language: "vi" }) => inProject(routeModules.transferRoutes, db, ai, "POST", "/translate", body);

const machineCells = (db) =>
  Object.fromEntries(
    db.sqlite
      .prepare("SELECT k.key, t.text FROM translations t JOIN keys k ON k.id = t.key_id WHERE t.language_id = 'lang-vi' ORDER BY k.key")
      .all()
      .map((r) => [r.key, r.text]),
  );
// today's characters, which the instance and the project's owner count alike
const charsUsed = (db) => {
  const used = (metric) => db.sqlite.prepare("SELECT COALESCE(SUM(used), 0) AS n FROM usage_daily WHERE metric = ?").get(metric).n;
  assert.equal(used("mt_chars"), used("mt_chars:user:user-1"));
  return used("mt_chars");
};

test("machine translation gives back the credits it holds when the day's characters cannot be reserved", { skip: NO_ROUTE }, async () => {
  const db = database();
  translatable(db);
  const ai = model();
  const res = await translate(failing(db, (sql) => sql.includes("INSERT INTO usage_daily")), ai);
  assert.equal(res.status, 500, JSON.stringify(res.body));
  assert.deepEqual(ai.calls, []);
  assert.deepEqual(balances(db), { plan_credits: 4, purchased_credits: 10 });
  assert.deepEqual(machineCells(db), {});
});

test("a translate call tells the Worker of each call to a frontier model, whose cost is known when it ends", { skip: NO_ROUTE }, async () => {
  const kept = async (settings) => {
    const db = database();
    translatable(db);
    let asked = 0;
    const drafts = model();
    const run = async (id, input, ...more) => {
      if (!id.startsWith("anthropic/")) return drafts.run(id, input, ...more);
      asked++;
      const translations = JSON.parse(input.messages[0].content).texts.map(({ n }) => ({ n, means: "x", text: "xong" }));
      return { content: [{ type: "text", text: JSON.stringify({ translations }) }], stop_reason: "end_turn", usage: { input_tokens: 800, output_tokens: 80 } };
    };
    const background = [];
    const res = await mounted("/v1/projects", routeModules.transferRoutes).request(
      "/v1/projects/core/translate",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ language: "vi" }) },
      { ...BILLING, ...settings, DB: db, AI: { run } },
      { waitUntil: (work) => background.push(work), passThroughOnException() {} },
    );
    assert.equal(res.status, 200);
    await Promise.all(background);
    assert.deepEqual(Object.keys(machineCells(db)), ["a", "b", "c"]);
    return { asked, background: background.length };
  };
  const without = await kept({});
  const { asked, background } = await kept({ AI_GATEWAY: "main" });
  assert.deepEqual([without.asked, asked > 0, background - without.background], [0, true, asked]);
});

test("machine translation gives back every credit when a database error after the model stops it before storing", { skip: NO_ROUTE }, async () => {
  // the day's characters cannot be read again once the model translated every string: nothing is
  // stored, so no credit is spent, while the characters sent to the model stay counted
  const db = database();
  translatable(db);
  const ai = model();
  const res = await translate(failing(db, (sql, n) => sql.startsWith("SELECT metric, used FROM usage_daily") && n === 1), ai);
  assert.equal(res.status, 500, JSON.stringify(res.body));
  assert.deepEqual(ai.texts(), Object.values(SOURCES));
  assert.deepEqual(balances(db), { plan_credits: 4, purchased_credits: 10 });
  assert.deepEqual(machineCells(db), {});
  assert.equal(charsUsed(db), Object.values(SOURCES).join("").length);
});

test("machine translation keeps the credits of the strings it stored, gives back the rest, and reports the balance after that", { skip: NO_ROUTE }, async () => {
  // b and c get no answer; a is stored
  const db = database();
  translatable(db);
  const ai = model({ [SOURCES.b]: "", [SOURCES.c]: "" });
  const res = await translate(db, ai);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body.translated, res.body.failed_keys], [1, ["b", "c"]]);
  assert.deepEqual(machineCells(db), { a: `vi: ${SOURCES.a}` });
  // 2 credits spent for a: the purchased ones go back first, then the plan's
  assert.deepEqual(balances(db), { plan_credits: 2, purchased_credits: 10 });
  assert.deepEqual(res.body.credits, { plan: 2, purchased: 10, period_end: stored(db).period_end });
  assert.equal(res.body.mt_quota.used, Object.values(SOURCES).join("").length, "the model read b and c too");

  // the model fails: 502, and every credit and character goes back
  const down = database();
  translatable(down);
  let failed = await translate(down, model(new Error("no backend")));
  assert.equal(failed.status, 502, JSON.stringify(failed.body));
  assert.equal(failed.body.error.code, "mt_unavailable");
  assert.deepEqual(balances(down), { plan_credits: 4, purchased_credits: 10 });
  assert.equal(charsUsed(down), 0);

  // the output would pass the words limit: 402, nothing stored, and every credit goes back
  const full = database();
  translatable(full, { words_used: FREE_WORDS });
  failed = await translate(full, model());
  assert.equal(failed.status, 402, JSON.stringify(failed.body));
  assert.equal(failed.body.error.code, "plan_limit");
  assert.deepEqual(machineCells(full), {});
  assert.deepEqual(balances(full), { plan_credits: 4, purchased_credits: 10 });
});

// what the model makes of a plural, more often than not
const BROKEN = "{count, plural, một {# xe} khác}";

test("a text that no app could show is not stored: its key failed, and its credits go back", { skip: NO_ROUTE }, async () => {
  const db = database();
  translatable(db);
  const ai = model({ [SOURCES.a]: BROKEN, [SOURCES.b]: "{n, plural, eins {x} other {y}}" });
  const res = await translate(db, ai);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body.translated, res.body.failed_keys, res.body.remaining_missing], [1, ["a", "b"], 2]);
  assert.deepEqual(ai.texts(), Object.values(SOURCES));
  assert.deepEqual(machineCells(db), { c: `vi: ${SOURCES.c}` });
  // c has one word, paid by the plan's credits
  assert.deepEqual(balances(db), { plan_credits: 3, purchased_credits: 10 });
  // what always fails would else cost money without an end
  assert.equal(charsUsed(db), Object.values(SOURCES).join("").length);

  // nothing but broken texts: no error either, and nothing is spent
  const none = database();
  translatable(none);
  const all = await translate(none, model(Object.fromEntries(Object.values(SOURCES).map((text) => [text, BROKEN]))));
  assert.deepEqual([all.status, all.body.translated, all.body.failed_keys], [200, 0, ["a", "b", "c"]]);
  assert.deepEqual([balances(none), charsUsed(none)], [{ plan_credits: 4, purchased_credits: 10 }, Object.values(SOURCES).join("").length]);

  // a translation that is there stays when the new one is broken
  await writeCells(db, "project-1", [cell("a", "vi", "một hai")], ACTOR, null);
  const again = await translate(db, model({ [SOURCES.a]: BROKEN }), { language: "vi", keys: ["a"] });
  assert.deepEqual([again.body.translated, again.body.failed_keys, machineCells(db).a], [0, ["a"], "một hai"]);
});

test("strings that fail every time do not keep the ones after them from their turn", { skip: NO_ROUTE }, async () => {
  const db = database();
  translatable(db);
  const ai = model({ [SOURCES.a]: BROKEN, [SOURCES.b]: "" });
  const page = (body) => translate(db, ai, { language: "vi", limit: 1, ...body });
  assert.deepEqual((await page()).body.failed_keys, ["a"]);
  assert.deepEqual((await page()).body.failed_keys, ["a"], "a call by itself starts with the same one");
  assert.deepEqual((await page({ skip_keys: ["a"] })).body.failed_keys, ["b"]);
  const last = await page({ skip_keys: ["a", "b"] });
  assert.deepEqual([last.body.translated, last.body.failed_keys, last.body.remaining_missing], [1, [], 2]);
  const none = await page({ skip_keys: ["a", "b"] });
  assert.deepEqual([none.status, none.body.translated, none.body.failed_keys], [200, 0, []]);

  // the model fails: the call names its first string, so that the next one can pass it over
  const down = await translate(db, model(new Error("no backend")));
  assert.deepEqual([down.status, down.body.error.details], [502, { key: "a" }]);

  for (const skip_keys of ["a", [1], Array.from({ length: 1001 }, (_, i) => `k${i}`)]) {
    const bad = await page({ skip_keys });
    assert.deepEqual([bad.status, bad.body.error.details], [400, { field: "skip_keys" }]);
  }
});

test("machine translation keeps what others saved while the model worked, and spends credits for what it stored", { skip: NO_ROUTE }, async () => {
  const theirs = (db, key, text) =>
    db.sqlite.prepare("INSERT INTO translations (id, key_id, language_id, text, state, words) SELECT 'theirs-' || key, id, 'lang-vi', ?, 'reviewed', 2 FROM keys WHERE key = ?").run(text, key);
  const db = database();
  translatable(db);
  const ai = model({
    [SOURCES.a]: () => {
      theirs(db, "a", "của người");
      db.sqlite.prepare("UPDATE translations SET text = 'three four' WHERE id = 'cell-2'").run();
      return "của máy";
    },
  });
  const res = await translate(db, ai);
  // a person translated a, b says something else now
  assert.deepEqual([res.status, res.body.translated, res.body.failed_keys, res.body.remaining_missing], [200, 1, [], 1], JSON.stringify(res.body));
  assert.deepEqual(machineCells(db), { a: "của người", c: `vi: ${SOURCES.c}` });
  assert.deepEqual(balances(db), { plan_credits: 3, purchased_credits: 10 });

  // the keys that a call names are translated again, whatever they have
  const again = await translate(db, model({ [SOURCES.a]: "của máy" }), { language: "vi", keys: ["a"] });
  assert.deepEqual([again.body.translated, machineCells(db).a, balances(db).plan_credits], [1, "của máy", 1]);

  // two calls at once translate the same strings, which are paid once
  const twice = database();
  translatable(twice, { plan_credits: 20 });
  let other;
  const both = await translate(twice, model({ [SOURCES.a]: async () => ((other ??= await translate(twice, model())), "một hai") }));
  assert.deepEqual([other.body.translated, both.body.translated], [3, 0]);
  assert.deepEqual([machineCells(twice).a, balances(twice).plan_credits], [`vi: ${SOURCES.a}`, 20 - 6]);

  // a key that is deleted meanwhile takes no other string with it
  const gone = database();
  translatable(gone);
  const rest = await translate(gone, model({ [SOURCES.a]: () => (gone.sqlite.exec("DELETE FROM translations WHERE key_id = 'key-1'; DELETE FROM keys WHERE id = 'key-1'"), "một hai") }));
  assert.deepEqual([rest.status, rest.body.translated, Object.keys(machineCells(gone))], [200, 2, ["b", "c"]]);
});

test("the model gets all texts of a call at once, with their descriptions, the app and the glossary", { skip: NO_ROUTE }, async () => {
  const db = database();
  translatable(db);
  db.sqlite.exec(`
    UPDATE projects SET about = 'A bus app';
    UPDATE keys SET description = 'On the ticket' WHERE key = 'a';
    INSERT INTO languages (id, project_id, tag, name, is_base) VALUES ('lang-de', 'project-1', 'de', 'German', 0);
  `);
  await setGlossary(db, { set: [{ term: "two", note: "seats", translations: { vi: "hai ghế", de: "zwei" } }, { term: "Five", keep: true }, { term: "seven" }] });
  const ai = model({ [SOURCES.b]: "ba bốn five" });
  const res = await translate(db, ai);
  assert.deepEqual([res.status, res.body.translated], [200, 3], JSON.stringify(res.body));
  assert.equal(ai.calls.length, 1);
  const [{ entries, instructions }] = ai.calls;
  assert.deepEqual(entries, [
    { n: 0, key: "a", about: "On the ticket", text: SOURCES.a },
    { n: 1, key: "b", text: SOURCES.b },
    { n: 2, key: "c", text: SOURCES.c },
  ]);
  assert.match(instructions, /^About the app: A bus app$/m);
  assert.match(instructions, /^- "two" \(seats\): "hai ghế"$/m);
  assert.match(instructions, /^- "Five": never translate it/m);
  assert.doesNotMatch(instructions, /zwei|seven/);
});

// ---------- the daily limits of machine translation ----------

test("characters are taken from the account's limit and the instance's together or not at all, and go back to both", { skip: NO_SQLITE }, async () => {
  const db = database();
  const env = { DB: db, ACCOUNT_MT_DAILY_CHAR_LIMIT: "10", MT_DAILY_CHAR_LIMIT: "16" };
  const used = () => Object.fromEntries(db.sqlite.prepare("SELECT metric, used FROM usage_daily ORDER BY metric").all().map((r) => [r.metric, r.used]));
  const left = async (owner) => {
    const { scope, limit, used: taken } = await mtAllowance(env, owner);
    return [scope, limit, taken];
  };

  const first = await reserveMt(env, "one", 6);
  assert.equal(first.chars, 6);
  assert.deepEqual(used(), { mt_chars: 6, "mt_chars:user:one": 6 });
  // the instance has 10 left, the account 4
  assert.equal(await reserveMt(env, "one", 5), null);
  assert.deepEqual(used(), { mt_chars: 6, "mt_chars:user:one": 6 });
  assert.deepEqual(await left("one"), ["account", 10, 6]);

  await reserveMt(env, "two", 7);
  // now the instance has 3 left, and a third account all of its own
  assert.equal(await reserveMt(env, "three", 4), null);
  assert.deepEqual(used(), { mt_chars: 13, "mt_chars:user:one": 6, "mt_chars:user:two": 7 });
  assert.deepEqual(await left("three"), ["instance", 16, 13]);
  assert.deepEqual(await left("two"), ["account", 10, 7], "as much left as in the instance");

  await assert.rejects(spendMt(env, first, async () => { throw new Error("no backend"); }), /no backend/);
  assert.deepEqual(used(), { mt_chars: 7, "mt_chars:user:one": 0, "mt_chars:user:two": 7 });
});

test("rows taken ahead go back to the day they came from, and the request is held until they do", { skip: NO_SQLITE }, async () => {
  const db = database();
  const env = { DB: db, ACCOUNT_DAILY_WRITE_LIMIT: "100", DAILY_WRITE_LIMIT: "1000" };
  const used = () => db.sqlite.prepare("SELECT day, metric, used FROM usage_daily ORDER BY day, metric").all().map((r) => [r.day, r.metric, r.used]);
  const held = [];
  const meter = new WriteMeter(db, ["rows", "rows:user:one"], (promise) => held.push(promise));
  await meter.reserve(env, { type: "user", userId: "one" }, 90, new Date("2026-03-01T23:59:59Z"));
  assert.deepEqual(used(), [["2026-03-01", "rows", 90], ["2026-03-01", "rows:user:one", 90]]);
  const waiting = await Promise.race([held[0].then(() => "over"), new Promise((resolve) => setTimeout(resolve, 20, "held"))]);
  assert.deepEqual([held.length, waiting], [1, "held"], "it would end when its client leaves, and nobody gave the rows back");

  meter.add(12, "");
  meter.finish();
  await Promise.all(held);
  assert.deepEqual(used(), [["2026-03-01", "rows", 12], ["2026-03-01", "rows:user:one", 12]]);
});

test("a call that costs more than its characters stand for counts for what it costs", { skip: NO_SQLITE }, async () => {
  const env = { DB: database(), ACCOUNT_MT_DAILY_CHAR_LIMIT: 1000, MT_DAILY_CHAR_LIMIT: 5000 };
  const used = async () => (await mtAllowance(env, "one")).used;
  const spend = async (chars, ...usages) => {
    env.AI = { run: async (model, input) => ({ input, usage: usages.shift() }) };
    return spendMt(env, await reserveMt(env, "one", chars), async (ai) => {
      let last;
      while (usages.length) last = await ai.run("model", "text");
      return last?.input;
    });
  };
  // 8 tokens read for a character, and one written costs as much as 3 read
  assert.equal(await spend(100, { prompt_tokens: 500, completion_tokens: 100 }), "text");
  assert.equal(await used(), 100, "800 tokens are 100 characters");
  await spend(1, { prompt_tokens: 700, completion_tokens: 20 }, { prompt_tokens: 740, completion_tokens: 20 });
  assert.equal(await used(), 100 + 195, "both rounds count");
  await spend(10, undefined, {});
  assert.equal(await used(), 305);
  // what a failed call cost stays counted, also over the limit, and then nothing fits
  await assert.rejects(spendMt(env, await reserveMt(env, "one", 600), async (ai) => {
    env.AI = { run: async () => ({ usage: { prompt_tokens: 8000 } }) };
    await ai.run("model", "text");
    throw new Error("no backend");
  }));
  assert.equal(await used(), 1305);
  assert.equal(await reserveMt(env, "one", 1), null);
});

test("Claude counts for what it costs, and leaves the last part of a day to Gemma", { skip: NO_SQLITE }, async () => {
  const env = { DB: database(), ACCOUNT_MT_DAILY_CHAR_LIMIT: 100_000, MT_DAILY_CHAR_LIMIT: 200_000, AI_GATEWAY: "main" };
  const seen = [];
  env.AI = { run: async (...args) => (seen.push(args), { usage: { input_tokens: 1000, output_tokens: 200 } }) };
  const gatewayAt = async (owner, chars) => spendMt(env, await reserveMt(env, owner, chars), async ({ gateway }) => gateway);
  const used = async (owner) => (await mtAllowance(env, owner)).used;

  const input = { messages: [], max_tokens: 500 };
  await spendMt(env, await reserveMt(env, "one", 10), (ai) => ai.run("anthropic/claude-sonnet-5.6", input, { gateway: { id: ai.gateway } }));
  assert.deepEqual(seen, [["anthropic/claude-sonnet-5.6", input, { gateway: { id: "main" } }]]);
  // 20 times the price of what Gemma reads for a token read, 100 times for one written, and 8 to a character
  assert.equal(await used("one"), 10 + (20 * 1000 + 100 * 200) / 8, "beside the characters, which the drafts of Gemma are counted by");

  assert.equal(await gatewayAt("one", 74_990), "main", "80,000 of 100,000");
  assert.equal(await gatewayAt("one", 1), undefined);
  assert.equal(await gatewayAt("two", 79_999), "main", "160,000 of the 200,000 of the instance");
  assert.equal(await gatewayAt("three", 1), undefined);
  delete env.AI_GATEWAY;
  assert.equal(await gatewayAt("four", 1), undefined);
});

test("calls to Claude that begin together cannot pass its part of the limits together", { skip: NO_SQLITE }, async () => {
  const env = { DB: database(), ACCOUNT_MT_DAILY_CHAR_LIMIT: 100_000, AI_GATEWAY: "main" };
  let asked = 0;
  env.AI = { run: async () => {
    asked++;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { usage: { input_tokens: 1000, output_tokens: 1000 } };
  } };
  const refused = [];
  await Promise.all(Array.from({ length: 30 }, async () => {
    const reservation = await reserveMt(env, "one", 10);
    assert.equal(reservation.frontier, true, "the day is as good as unused when they begin");
    await spendMt(env, reservation, (ai) => ai.run("anthropic/claude-sonnet-5.6", { messages: "x".repeat(4000), max_tokens: 2000 }, {}).catch((e) => refused.push(e.message)));
  }));
  // each takes about 27,500 ahead, 1,000 tokens read and at most 2,000 written, and comes to 15,000 in the end
  assert.deepEqual([asked, refused.length, new Set(refused)], [2, 28, new Set(["too little is left of a daily limit"])]);
  assert.equal((await mtAllowance(env, "one")).used, 2 * 15_000 + 30 * 10);
});

test("a call to Claude that nobody waits for any more counts, and one that the gateway turned away costs nothing", { skip: NO_SQLITE }, async () => {
  const env = { DB: database(), AI_GATEWAY: "main" };
  const used = async (owner) => (await mtAllowance(env, owner)).used;
  const input = { messages: "x".repeat(4000), max_tokens: 2000 };
  const ask = async (owner, model, run) => {
    env.AI = { run };
    await spendMt(env, await reserveMt(env, owner, 10), (ai) => Promise.race([ai.run(model, input).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 20))]));
    return used(owner);
  };
  const never = () => new Promise(() => {});
  const late = await ask("one", "anthropic/claude-sonnet-5.6", never);
  assert.ok(late > 25_000 && late < 30_000, `${late}: about 1,000 tokens read and all that it may write`);
  assert.equal(await ask("two", "anthropic/claude-sonnet-5.6", async () => { throw new Error("2021: Insufficient balance"); }), 10);
  assert.equal(await ask("two", "anthropic/claude-sonnet-5.6", async () => { throw new Error("Spending limit exceeded"); }), 20, "a policy gives no number");
  assert.equal(await ask("three", "@cf/google/gemma-4-26b-a4b-it", never), 10);
  assert.equal(await ask("four", "anthropic/claude-sonnet-5.6", async () => ({ content: [] })), late, "an answer that does not say what it cost");
  assert.equal(await ask("six", "anthropic/claude-sonnet-5.6", async () => { throw new Error("Network connection lost."); }), late, "the work may have been done");
  // one that comes too late says it all the same
  const slow = async () => (await new Promise((resolve) => setTimeout(resolve, 40)), { usage: { input_tokens: 1000, output_tokens: 100 } });
  assert.equal(await ask("five", "anthropic/claude-sonnet-5.6", slow), late);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(await used("five"), 10 + (20 * 1000 + 100 * 100) / 8);
  // a Worker may stop once it has answered, unless it is told of the work
  const kept = [];
  env.AI = { run: slow };
  await spendMt(env, await reserveMt(env, "seven", 10), async (ai) => void ai.run("anthropic/claude-sonnet-5.6", input), (work) => kept.push(work));
  assert.equal(await used("seven"), late);
  await Promise.all(kept);
  assert.deepEqual([kept.length, await used("seven")], [1, await used("five")]);
});

test("each frontier model counts at its own price, by its own word for what it read and wrote", { skip: NO_SQLITE }, async () => {
  const env = { DB: database(), AI_GATEWAY: "main" };
  const cost = async (owner, model, answer) => {
    env.AI = { run: async () => answer };
    await spendMt(env, await reserveMt(env, owner, 1), (ai) => ai.run(model, { max_output_tokens: 100 }));
    return (await mtAllowance(env, owner)).used - 1;
  };
  assert.equal(await cost("one", "openai/gpt-6.2-sol", { usage: { input_tokens: 800, output_tokens: 80, total_tokens: 880 } }), (20 * 800 + 100 * 80) / 8);
  // 60 of the tokens were thought, which Google counts in the total alone
  assert.equal(await cost("two", "google/gemini-4-hydrogen", { usageMetadata: { promptTokenCount: 800, candidatesTokenCount: 20, totalTokenCount: 880 } }), (15 * 800 + 75 * 80) / 8);
  env.AI_MODELS = "openai/gpt-6-luna 0.1/0.5";
  assert.equal(await cost("three", "openai/gpt-6-luna", { usage: { input_tokens: 800, output_tokens: 80 } }), (800 + 5 * 80) / 8);
});

test("where too little of a day is left for a dear model, a cheap one behind it has the last word", { skip: NO_SQLITE }, async (t) => {
  t.mock.method(console, "error", () => {});
  const [CLAUDE, LUNA] = ["anthropic/claude-sonnet-5.6", "openai/gpt-6-luna"];
  const env = { DB: database(), ACCOUNT_MT_DAILY_CHAR_LIMIT: 60_000, AI_GATEWAY: "main", AI_MODELS: `${CLAUDE} 2/10, ${LUNA} 0.1/0.5` };
  const asked = [];
  env.AI = { run: async (model, input) => {
    asked.push(model);
    const said = JSON.parse(model === LUNA ? input.input : input.messages.at(-1).content);
    const text = JSON.stringify({ translations: [{ n: (said.texts ?? said)[0].n, means: "x", text: model === LUNA ? "Đặt" : "Sách" }] });
    if (model !== LUNA) return { choices: [{ message: { content: text } }] };
    return { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text }] }], usage: { input_tokens: 800, output_tokens: 80 } };
  } };
  const [{ text, read }] = await spendMt(env, await reserveMt(env, "one", 4), (ai) => translateTexts(ai, [{ key: "a", about: "", text: "Book" }], { source: "en", target: "vi", about: "", terms: [] }));
  assert.deepEqual([text, read.model, asked.includes(CLAUDE)], ["Đặt", LUNA, false]);
});

test("a limit of 0 turns machine translation off, and the error names the setting", { skip: NO_SQLITE }, async () => {
  for (const name of ["ACCOUNT_MT_DAILY_CHAR_LIMIT", "MT_DAILY_CHAR_LIMIT"]) {
    const env = { DB: database(), [name]: 0 };
    assert.equal(await reserveMt(env, "one", 1), null);
    const error = mtQuotaExceeded(await mtAllowance(env, "one"));
    assert.deepEqual([error.status, error.code, error.message], [503, "mt_unavailable", `Machine translation is turned off on this instance (${name} is 0)`]);
  }
});

// ---------- automatic translation ----------

// user-1's project with automatic translation into Vietnamese and Zulu
function automatic(db, columns = {}) {
  db.sqlite.exec(`
    UPDATE projects SET auto_mt = 1;
    INSERT INTO languages (id, project_id, tag, name, is_base) VALUES ('lang-zu', 'project-1', 'zu', 'Zulu', 0);
  `);
  planRow(db, { plan_credits: 100, purchased_credits: 0, words_used: 0, ...columns });
}
const save = (db, ai, texts) =>
  inProject(routeModules.catalogRoutes, db, ai, "PUT", "/translations/batch", { items: Object.entries(texts).map(([key, text]) => ({ key, language: "en", text })) });
const machineTexts = (db) =>
  db.sqlite
    .prepare("SELECT l.tag, k.key, t.text FROM translations t JOIN languages l ON l.id = t.language_id JOIN keys k ON k.id = t.key_id WHERE l.is_base = 0 AND t.mt = 1 ORDER BY l.tag, k.key")
    .all()
    .map((r) => `${r.tag} ${r.key}: ${r.text}`);

test("automatic translation leaves a language missing when no app could show the text, and gives its credits back", { skip: NO_ROUTE }, async () => {
  const db = database();
  automatic(db);
  theirKey(db.sqlite, "a");
  const ai = model({ "one two": (language) => (language === "vi" ? BROKEN : "good") });
  const res = await inProject(routeModules.catalogRoutes, db, ai, "PUT", "/translations", { key: "a", language: "en", text: "one two" });
  assert.deepEqual([res.status, res.body], [200, { ok: true, changed: true }]);
  assert.deepEqual([...new Set(ai.calls.map((call) => call.language))], ["vi", "zu"]);
  assert.deepEqual(machineTexts(db), ["zu a: good"]);
  assert.deepEqual([balances(db).plan_credits, charsUsed(db)], [98, 2 * "one two".length]);
});

test("automatic translation asks for all new texts of a language at once, and keeps what a person saved meanwhile", { skip: NO_ROUTE }, async () => {
  const db = database();
  automatic(db);
  db.sqlite.exec("INSERT INTO webhooks (id, project_id, url, secret, events, active, created_by) VALUES ('hook-1', 'project-1', 'https://hook.example/', 'x', 'translation.updated', 1, 'user-1')");
  const sent = [];
  const { fetch } = globalThis;
  globalThis.fetch = async (_url, { body }) => (sent.push(JSON.parse(body).data), new Response("ok"));
  try {
    const ai = model({
      "three four five": (language) => {
        // a translator saves b in Vietnamese while the model is at work
        if (language === "vi") db.sqlite.exec("INSERT INTO translations (id, key_id, language_id, text, words) SELECT 'theirs', id, 'lang-vi', 'của người', 2 FROM keys WHERE key = 'b'");
        return `${language}: b`;
      },
    });
    const res = await save(db, ai, SOURCES);
    assert.deepEqual(res.body.auto_mt, { queued_keys: 3, skipped_keys: 0 }, JSON.stringify(res.body));
    assert.deepEqual(ai.calls.map(({ language, entries }) => [language, entries.map(({ key }) => key)]), [["vi", ["a", "b", "c"]], ["zu", ["a", "b", "c"]]]);
  } finally {
    globalThis.fetch = fetch;
  }
  assert.deepEqual(machineTexts(db), ["vi a: vi: one two", "vi c: vi: six", "zu a: vi: one two", "zu b: zu: b", "zu c: vi: six"]);
  assert.equal(db.sqlite.prepare("SELECT text FROM translations WHERE id = 'theirs'").get().text, "của người");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM translation_history WHERE actor_type = 'machine'").get().n, 5);
  // 6 source words for each language, of which the 3 of the text that was not stored go back; its
  // characters do not, since the model translated it
  assert.deepEqual([balances(db).plan_credits, charsUsed(db)], [100 - 12 + 3, 2 * Object.values(SOURCES).join("").length]);
  assert.deepEqual(sent.map(({ language, key }) => `${language} ${key}`).sort(), ["vi a", "vi c", "zu a", "zu b", "zu c"]);
  assert.deepEqual(sent.find(({ key, language }) => key === "a" && language === "vi"), { key: "a", namespace: "default", language: "vi", text: "vi: one two", state: "translated" });
});

test("automatic translation does the other languages when the database fails at the credits of one", { skip: NO_ROUTE }, async () => {
  const db = database();
  automatic(db);
  const { batch } = db;
  let failures = 0;
  db.batch = async (statements) => {
    if (statements.some(({ sql }) => /SET plan_credits = plan_credits - min/.test(sql)) && !failures++) throw new Error("D1 is not there");
    return batch(statements);
  };
  await save(db, model(), SOURCES);
  assert.equal(failures, 2);
  assert.deepEqual(machineTexts(db), ["zu a: vi: one two", "zu b: vi: three four five", "zu c: vi: six"]);
  assert.equal(balances(db).plan_credits, 100 - 6);
});

test("automatic translation passes over a text that was changed or deleted while the model worked", { skip: NO_ROUTE }, async () => {
  const db = database();
  automatic(db);
  const ai = model({
    [SOURCES.a]: (language) => {
      if (language === "vi") db.sqlite.exec("DELETE FROM translations WHERE key_id = (SELECT id FROM keys WHERE key = 'a'); DELETE FROM keys WHERE key = 'a'; UPDATE translations SET text = 'seven' WHERE text = 'three four five'");
      return `${language}: a`;
    },
  });
  await save(db, ai, SOURCES);
  assert.deepEqual(machineTexts(db), ["vi c: vi: six", "zu c: vi: six"]);
  assert.equal(balances(db).plan_credits, 100 - 2);
});

test("automatic translation stops at the owner's credits, words and characters of the day", { skip: NO_ROUTE }, async () => {
  // 7 credits: all of the first language, and what fits of the second
  const credits = database();
  automatic(credits, { plan_credits: 7 });
  await save(credits, model(), SOURCES);
  assert.deepEqual(machineTexts(credits), ["vi a: vi: one two", "vi b: vi: three four five", "vi c: vi: six", "zu c: vi: six"]);
  assert.equal(balances(credits).plan_credits, 0);

  // 8 words are left for translations: "vi: one two" has 3 and "vi: three four five" has 4
  const words = database();
  automatic(words, { words_used: FREE_WORDS - 6 - 8 });
  await save(words, model(), SOURCES);
  assert.equal(machineTexts(words).length, 2);
  assert.ok(stored(words).words_used <= FREE_WORDS);
  assert.equal(stored(words).words_used, Object.values(cellWords(words)).reduce((n, w) => n + w, FREE_WORDS - 6 - 8));

  const chars = database();
  automatic(chars);
  chars.sqlite.prepare("INSERT INTO usage_daily (day, metric, used) VALUES (?, 'mt_chars:user:user-1', 2999990)").run(new Date().toISOString().slice(0, 10));
  await save(chars, model(), SOURCES);
  // 10 characters: "one two", and "six" with it
  assert.deepEqual(machineTexts(chars), ["vi a: vi: one two", "vi c: vi: six"]);
  assert.equal(chars.sqlite.prepare("SELECT used FROM usage_daily WHERE metric = 'mt_chars:user:user-1'").get().used, 3_000_000);
});

test("automatic translation gives back what it holds when the model fails", { skip: NO_ROUTE }, async () => {
  const db = database();
  automatic(db);
  const res = await save(db, model(new Error("no backend")), SOURCES);
  assert.equal(res.status, 200);
  assert.deepEqual([machineTexts(db), balances(db).plan_credits, charsUsed(db)], [[], 100, 0]);
});

test("automatic translation is over before Cloudflare ends it, also when the model never answers", { skip: NO_ROUTE }, async (t) => {
  const db = database();
  automatic(db);
  db.sqlite.exec("INSERT INTO languages (id, project_id, tag, name, is_base) SELECT 'lang-' || value, 'project-1', value, value, 0 FROM json_each('[\"de\", \"fr\", \"ja\", \"ko\", \"pl\", \"sv\"]')");
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  let asked = 0;
  let over = false;
  const done = save(db, { run: () => (asked++, new Promise(() => {})) }, SOURCES).finally(() => (over = true));
  let seconds = 0;
  for (; !over && seconds < 60; seconds++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1000);
  }
  await done;
  assert.ok(seconds <= 28, `it took ${seconds} seconds`);
  // six languages side by side, each asked for its 3 texts together and then for each alone; the other two
  // did not begin
  assert.equal(asked, 6 + 18);
  // the model may have been at work all the while, so the characters of the six stay used
  assert.deepEqual([machineTexts(db), balances(db).plan_credits, charsUsed(db)], [[], 100, 6 * Object.values(SOURCES).join("").length]);
});

// ---------- glossary ----------

const setGlossary = (db, body) => inProject(routeModules.glossaryRoutes, db, model(), "PATCH", "/glossary", body);
const entryOf = (res, term) => res.body.data.find((entry) => entry.term === term);
// another request adds an entry, as worker/routes/glossary.ts does
const theirEntry = (db, term, note = "theirs") => {
  db.prepare("UPDATE projects SET glossary_revision = glossary_revision + 1").run();
  db.prepare("INSERT INTO glossary_terms (id, project_id, term, note) VALUES (?, 'project-1', ?, ?)").run(`their-${term}`, term, note);
};

test("a glossary change that another request overtakes is made to the glossary as it is by then", { skip: NO_ROUTE }, async () => {
  // the first batch reads and the second writes: they add the same term in between, in other letters
  const db = database((sqlite, batch) => batch === 2 && theirEntry(sqlite, "ĐÈN"));
  const res = await setGlossary(db, { set: [{ term: "đèn", translations: { vi: "đèn" } }, { term: "ga" }] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(db.batches(), 4, "read, refused, read again, written");
  const { id, note, translations } = entryOf(res, "ĐÈN");
  assert.deepEqual([id, note, translations], ["their-ĐÈN", "theirs", { vi: "đèn" }]);
  assert.equal(res.body.data.length, 2);

  // others that never stop: 409, and nothing of the change is there
  const busy = database((sqlite, batch) => batch % 2 === 0 && theirEntry(sqlite, `their ${batch}`));
  const refused = await setGlossary(busy, { set: [{ term: "mine" }] });
  assert.deepEqual([refused.status, refused.body.error.code], [409, "conflict"]);
  assert.equal(busy.sqlite.prepare("SELECT COUNT(*) AS n FROM glossary_terms WHERE term = 'mine'").get().n, 0);
});

test("a language that is deleted while the glossary gets texts in it leaves none behind", { skip: NO_ROUTE }, async () => {
  const db = database((sqlite, batch) => {
    if (batch !== 2) return;
    sqlite.exec("UPDATE projects SET glossary_revision = glossary_revision + 1; DELETE FROM languages WHERE id = 'lang-vi'");
  });
  const res = await setGlossary(db, { set: [{ term: "ga", translations: { vi: "ga" } }] });
  assert.deepEqual([res.status, res.body.error.code], [404, "not_found"]);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM glossary_terms").get().n, 0);
});

test("a deleted project leaves nothing of its glossary, also where the database does not cascade", { skip: NO_ROUTE }, async () => {
  for (const scope of [{ projectId: "project-1" }, { ownerId: "user-1" }]) {
    const db = database();
    await setGlossary(db, { set: [{ term: "ga", translations: { vi: "ga" } }, { term: "locodeck", keep: true }] });
    db.sqlite.exec("PRAGMA foreign_keys = OFF");
    await db.batch(deleteProjects(db, scope));
    const left = db.sqlite.prepare("SELECT (SELECT COUNT(*) FROM glossary_terms) + (SELECT COUNT(*) FROM glossary_translations) AS n").get().n;
    assert.equal(left, 0);
  }
});

test("the checks of a language go on past a text that cannot be read", { skip: NO_ROUTE }, async () => {
  const db = database();
  await writeCells(
    db,
    "project-1",
    [
      cell("a", "en", "{count, plural, one {%d stop} other {%d stops}}"),
      cell("a", "vi", "{count, plural, một {%d trạm} khác}"),
      cell("b", "en", "{count, plural, one {%d x} other"),
      cell("b", "vi", "{count, plural, other {%d x}}"),
      cell("c", "en", "Hi {name}"),
      cell("c", "vi", "Chào"),
    ],
    ACTOR,
    null,
  );
  const res = await inProject(routeModules.qaRoutes, db, null, "GET", "/qa?language=vi");
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(
    res.body.data.map((row) => [row.key, row.issues.map((issue) => `${issue.code} ${issue.detail}`)]),
    [
      ["a", ["malformed_text Malformed plural block for 'count'", "extra_placeholder {%d trạm} is not in the base text", "missing_placeholder %d is missing"]],
      [
        "b",
        [
          "brace_mismatch The base text has a brace without its other end, and this text does not",
          "extra_placeholder %d is not in the base text",
          "extra_placeholder {count} is not in the base text",
          "missing_placeholder {%d x} is missing",
        ],
      ],
      ["c", ["missing_placeholder {name} is missing"]],
    ],
  );
});

// ---------- the billing routes, with Polar's answers written out ----------

// Calls the billing routes on an instance with the settings `env`. `answers` are Polar's, as
// "<method> <path>": [status, body], and `asked` lists its requests with the body of each.
function selling(t, env, answers) {
  const app = mounted("/v1/billing", routeModules.billingRoutes);
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url, { method, body }) => {
    const request = `${method} ${new URL(url).pathname}`;
    asked.push([request, body === undefined ? null : JSON.parse(body)]);
    const [status, answer] = answers[request] ?? [404, { error: "ResourceNotFound" }];
    return Response.json(answer, { status });
  });
  const send = async (method, path, body) => {
    const headers = { "content-type": "application/json" };
    const res = await app.request(`/v1/billing${path}`, { method, headers, body: body && JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() };
  };
  return { asked, send };
}

test("a plan without a yearly product is sold by the month only", { skip: NO_ROUTE }, async (t) => {
  const db = database();
  const monthly = (amount) => ({ recurring_interval: "month", prices: [{ amount_type: "fixed", price_amount: amount, price_currency: "usd" }] });
  const { asked, send } = selling(
    t,
    { ...BILLING, POLAR_PRODUCT_PRO_YEARLY: "  ", DB: db },
    {
      "GET /v1/products/prod_plus": [200, monthly(900)],
      "GET /v1/products/prod_pro": [200, monthly(2900)],
      "GET /v1/customers/external/user-1": [200, { id: "cus_1" }],
      "POST /v1/checkouts/": [201, { url: "https://polar.test/checkout/1" }],
      "GET /v1/subscriptions/sub_1": [200, { id: "sub_1", status: "active", product_id: "prod_pro_yearly", recurring_interval: "year", seats: 1 }],
      "PATCH /v1/subscriptions/sub_1": [200, { id: "sub_1" }],
    },
  );
  const { plans } = (await send("GET", "/plans")).body;
  assert.deepEqual(
    plans.map((p) => [p.id, p.price?.amount, p.yearly]),
    [["free", 0, null], ["plus", 900, null], ["pro", 2900, null]],
  );
  assert.deepEqual(asked.map(([request]) => request), ["GET /v1/products/prod_plus", "GET /v1/products/prod_pro"]);
  asked.length = 0;

  const notSold = async (body, name) => {
    const res = await send("POST", "/checkout", body);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.deepEqual(res.body.error, {
      code: "validation",
      message: `${name} is not sold by the year on this instance: interval must be month`,
      details: { field: "interval" },
    });
  };
  await notSold({ product: "plus", interval: "year" }, "Plus");
  await notSold({ product: "pro", interval: "year" }, "Pro");
  assert.deepEqual(asked, []);
  assert.deepEqual(await send("POST", "/checkout", { product: "pro" }), { status: 200, body: { url: "https://polar.test/checkout/1" } });
  assert.deepEqual(asked.at(-1)[1].products, ["prod_pro"]);
  asked.length = 0;

  // an account that pays by the year since the plan was sold so has to say the month
  await applySubscription(db, BILLING, "user-1", subscriptionState({ ...PAID_YEAR, plan: "pro" }), NOW);
  await notSold({ product: "plus" }, "Plus");
  assert.deepEqual(asked, []);
  assert.deepEqual(await send("POST", "/checkout", { product: "plus", interval: "month" }), { status: 200, body: { changed: true, effective: "next_period" } });
  assert.deepEqual(asked, [
    ["GET /v1/subscriptions/sub_1", null],
    ["PATCH /v1/subscriptions/sub_1", { product_id: "prod_plus", proration_behavior: "next_period" }],
  ]);
});

test("an instance without billing names its plans and sells none", { skip: NO_ROUTE }, async (t) => {
  const { asked, send } = selling(t, { DB: database() }, {});
  const { status, body } = await send("GET", "/plans");
  assert.equal(status, 200);
  assert.deepEqual([body.enabled, body.credit_packs], [false, []]);
  assert.deepEqual(
    body.plans.map((p) => [p.id, p.price, p.seat_price, p.yearly]),
    [["free", null, null, null], ["plus", null, null, null], ["pro", null, null, null]],
  );
  assert.deepEqual(asked, []);
});

test("an answer of Polar's that names no customer opens no checkout", { skip: NO_ROUTE }, async (t) => {
  const customer = "GET /v1/customers/external/user-1";
  const answers = {};
  const { asked, send } = selling(t, { ...BILLING, DB: database() }, answers);
  t.mock.method(console, "error", () => {});
  for (const polar of [
    { [customer]: [200, {}] },
    { [customer]: [200, { id: "" }] },
    { [customer]: [200, ["cus_1"]] },
    { "POST /v1/customers/": [201, { id: 5 }] },
  ]) {
    Object.assign(answers, { [customer]: undefined, "POST /v1/customers/": undefined }, polar);
    asked.length = 0;
    const res = await send("POST", "/checkout", { product: "plus" });
    assert.deepEqual([res.status, res.body.error.code], [502, "billing_unavailable"], JSON.stringify(polar));
    assert.ok(!asked.some(([request]) => request === "POST /v1/checkouts/"));
  }
});

// ---------- the test server, with billing off ----------

// set by test/run.mjs for the first group of suites: the server with billing off
const SERVER = process.env.LOCODECK_TEST_BASE;
const NO_SERVER = !(SERVER && STATE) && "needs the test server with billing off and its local database (run through npm test)";
const RUN = randomBytes(4).toString("hex");

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${SERVER}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}


test("with billing off, writes count no words and the hourly cron writes nothing for them", { skip: NO_SERVER }, async () => {
  const signup = await call("POST", "/v1/auth/signup", { body: { email: `core-off-${RUN}@example.com`, password: "password123", name: "Off" } });
  assert.equal(signup.status, 201, JSON.stringify(signup.body));
  const { token } = signup.body;
  const userId = signup.body.user.id;
  // a sign-up writes what it wrote before plans existed: no plan row
  assert.deepEqual(d1(`SELECT user_id FROM account_plans WHERE user_id = '${userId}'`), []);
  const slug = `core-off-${RUN}`;
  assert.equal((await call("POST", "/v1/projects", { token, body: { name: slug, slug, base_language: "en" } })).status, 201);
  const imported = await call("POST", `/v1/projects/${slug}/import`, { token, body: { language: "en", format: "flat-json", data: { "w.a": "one two three", "w.b": "four" } } });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const words = () =>
    Object.fromEntries(
      d1(
        `SELECT k.key, t.words FROM translations t JOIN keys k ON k.id = t.key_id JOIN projects p ON p.id = k.project_id
         WHERE p.slug = '${slug}' ORDER BY k.key`,
      ).map((r) => [r.key, r.words]),
    );
  assert.deepEqual(words(), { "w.a": null, "w.b": null });

  // a changed row that had a count, from a time billing was on, loses it
  d1(`UPDATE translations SET words = 1 WHERE key_id IN (SELECT k.id FROM keys k JOIN projects p ON p.id = k.project_id WHERE p.slug = '${slug}')`);
  const edit = await call("PUT", `/v1/projects/${slug}/translations`, { token, body: { key: "w.a", language: "en", text: "one two" } });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  assert.deepEqual(words(), { "w.a": null, "w.b": 1 });

  // the cron neither counts words nor recounts totals; it only forgets the counting pass's place
  d1(
    `UPDATE translations SET words = NULL WHERE key_id IN (SELECT k.id FROM keys k JOIN projects p ON p.id = k.project_id WHERE p.slug = '${slug}');
     INSERT INTO account_plans (user_id, words_used) VALUES ('${userId}', 999);
     INSERT INTO billing_state (name, value) VALUES ('words_cursor', '7') ON CONFLICT (name) DO UPDATE SET value = excluded.value`,
  );
  const account = () => d1(`SELECT * FROM account_plans WHERE user_id = '${userId}'`)[0];
  const before = account();
  assert.equal(before.words_used, 999);
  for (let run = 0; run < 2; run++) {
    const res = await fetch(`${SERVER}/__scheduled?cron=23+*+*+*+*`);
    assert.equal(res.status, 200);
    assert.deepEqual(account(), before);
    assert.deepEqual(d1("SELECT name, value FROM billing_state"), []);
    assert.deepEqual(words(), { "w.a": null, "w.b": null });
  }
});

// ---------- where a webhook may point ----------

// the message a webhook URL with this host is refused with, or null
function refusal(host, allowPrivate = false) {
  try {
    checkWebhookUrl(`http://${host}/hook`, allowPrivate);
    return null;
  } catch (e) {
    assert.deepEqual([e.status, e.code, e.details], [400, "validation", { field: "url" }], host);
    return e.message;
  }
}

test("a webhook URL that leads into a private network is refused, however the address is written", () => {
  const hosts = [
    ["localhost", "LOCALHOST", "localhost.", "app.localhost", "app.localhost."],
    // IPv4, in the forms the URL parser takes for the same address too
    ["0.0.0.0", "0.1.2.3", "127.0.0.1", "127.0.0.1.", "127.1", "2130706433", "0x7f000001", "0177.0.0.1", "127.255.255.255"],
    ["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "100.127.255.255"],
    ["192.0.0.1", "192.0.2.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1", "255.255.255.255"],
    // IPv6: unspecified, loopback, unique local, the old site-local, multicast, discard, documentation, Teredo
    ["[::]", "[::1]", "[0:0:0:0:0:0:0:1]", "[fc00::1]", "[fd00::1]", "[fdff:ffff::1]", "[fec0::1]", "[ff02::1]", "[100::1]"],
    ["[2001:db8::1]", "[3fff::1]", "[2001::1]", "[64:ff9b:1::1]", "[::ffff:0:7f00:1]"],
    // an IPv4 address inside an IPv6 one
    ["[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::ffff:10.0.0.1]", "[::ffff:192.168.1.1]", "[::ffff:100.64.0.1]", "[::ffff:0.0.0.0]"],
    ["[::127.0.0.1]", "[::10.0.0.1]", "[64:ff9b::10.0.0.1]", "[2002:7f00:1::1]", "[2002:c0a8:101::1]"],
  ].flat();
  for (const host of hosts) {
    assert.equal(refusal(host), "webhook url must be a public host", host);
    assert.equal(refusal(host, true), null, `${host} on a local instance`);
  }
});

test("a webhook URL to a link-local address is refused on a local instance too", () => {
  for (const host of ["169.254.169.254", "169.254.0.1", "2852039166", "[fe80::1]", "[febf::1]", "[::ffff:169.254.169.254]", "[::ffff:a9fe:a9fe]", "[::169.254.169.254]", "[64:ff9b::169.254.169.254]", "[2002:a9fe:a9fe::1]"]) {
    for (const local of [false, true]) assert.equal(refusal(host, local), "webhook url must not target link-local addresses", host);
  }
});

test("a webhook URL to a public address or name is taken, next to the ranges that are refused as well", () => {
  const hosts = [
    ["example.com", "10.example.com", "127.0.0.1.example.com", "localhost.example.com", "notlocalhost", "fd00.example.com"],
    ["1.1.1.1", "9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "126.255.255.255", "128.0.0.0", "169.253.255.255", "169.255.0.0"],
    ["172.15.255.255", "172.32.0.0", "192.0.1.0", "192.167.255.255", "192.169.0.0", "198.17.255.255", "198.20.0.0", "223.255.255.255"],
    ["[2606:4700:4700::1111]", "[2a00:1450:4001:82b::200e]", "[2001:200::1]", "[2001:4860:4860::8888]", "[2001:db7::1]", "[2001:db9::1]", "[3ffe::1]"],
    ["[::ffff:1.1.1.1]", "[64:ff9b::1.1.1.1]", "[2002:101:101::1]"],
  ].flat();
  for (const host of hosts) assert.equal(refusal(host), null, host);
  assert.equal(checkWebhookUrl(" HTTPS://Example.com ", false), "https://example.com/");
});
