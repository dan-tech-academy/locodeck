// The checks over the API (worker/findings.ts, worker/routes/qa.ts): what they find in the texts a project has
// stored, what somebody ignores, spelling and grammar that AI reads, and fixes for many texts at once. They run
// in process (test/sqlite-d1.mjs), which shows what is stored and lets another request act in between.
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { BILLING, NO_SQLITE, database, inProject } from "./sqlite-d1.mjs";

const { bulkRoutes } = NO_SQLITE ? {} : await import("../worker/routes/bulk.ts");
const { catalogRoutes } = NO_SQLITE ? {} : await import("../worker/routes/catalog.ts");
const { projectRoutes } = NO_SQLITE ? {} : await import("../worker/routes/projects.ts");
const { qaRoutes } = NO_SQLITE ? {} : await import("../worker/routes/qa.ts");
const { glossaryRoutes } = NO_SQLITE ? {} : await import("../worker/routes/glossary.ts");
const { countWords } = NO_SQLITE ? {} : await import("../worker/plans.ts");
const options = { skip: NO_SQLITE };

// Which routes answer a path of the project.
const routesFor = (path) => {
  if (/^\/qa/.test(path)) return qaRoutes;
  if (/^\/(bulk|operations)/.test(path)) return bulkRoutes;
  if (/^\/glossary/.test(path)) return glossaryRoutes;
  return path === "" ? projectRoutes : catalogRoutes;
};
const send = (db, method, path, body, { ai = null, vars = {}, actor } = {}) => inProject(routesFor(path), db, ai, method, path, body, { vars, actor });
const ok = async (...args) => {
  const res = await send(...args);
  assert.ok(res.status < 300, JSON.stringify(res.body));
  return res.body;
};
const problem = async (...args) => {
  const { status, body } = await send(...args);
  return [status, body.error?.code];
};
const rows = (db, sql, ...params) => db.sqlite.prepare(sql).all(...params).map((row) => ({ ...row }));

// Strings by name with their texts by language, as a project stores them.
async function project(texts, vars = {}) {
  const db = database();
  await write(db, texts, vars);
  return db;
}
const write = (db, texts, vars = {}) =>
  ok(db, "PUT", "/translations/batch", { items: Object.entries(texts).flatMap(([key, byLanguage]) => Object.entries(byLanguage).map(([language, text]) => ({ key, language, text }))) }, { vars });
const found = (data) => Object.fromEntries(data.map((row) => [row.key, row.issues.map(({ code, detail }) => `${code}: ${detail}`)]));
const textOf = (db, key, language = "vi") =>
  ({ ...db.sqlite.prepare("SELECT t.text, t.state, t.mt, t.words FROM translations t JOIN keys k ON k.id = t.key_id WHERE k.key = ? AND t.language_id = ?").get(key, `lang-${language}`) });
const historyOf = (db, key) =>
  rows(db, "SELECT h.old_text, h.new_text, h.actor_type FROM translation_history h JOIN translations t ON t.id = h.translation_id JOIN keys k ON k.id = t.key_id WHERE k.key = ? AND t.language_id = 'lang-vi' ORDER BY h.rowid", key);

// ---------- what they find ----------

test("a finding says what it is, how much it matters, where it is and what puts it right", options, async () => {
  const db = await project({ a: { en: "Save the file", vi: "Lưu tệp  này" }, b: { en: "Save", vi: "Lưu" } });
  const { data, language, next_cursor } = await ok(db, "GET", "/qa?language=vi");
  assert.deepEqual([language, next_cursor], ["vi", null]);
  assert.equal(data.length, 1);
  const [{ issues, ...row }] = data;
  assert.deepEqual(row, { key: "a", namespace: "default", tags: [], language: "vi" });
  assert.equal(issues.length, 1);
  const [{ detail, ...issue }] = issues;
  assert.deepEqual(issue, { code: "space_mismatch", severity: "warning", at: [7, 9], fix: "Lưu tệp này", ignored: false });
  assert.equal(typeof detail, "string");
});

test("the base language is checked by itself, and its gaps are findings unless they are left out", options, async () => {
  const db = await project({ a: { en: "Save the the file ", vi: "Lưu" }, b: { vi: "Lưu" }, c: { en: "Open {name}", vi: "Mở" } });
  // from before such texts were refused
  db.sqlite.exec("UPDATE translations SET text = 'Open {name' WHERE text = 'Open {name}'");
  assert.deepEqual(Object.keys(found((await ok(db, "GET", "/qa?language=en")).data)), ["a", "b", "c"]);
  const { data } = await ok(db, "GET", "/qa?language=en&missing=0");
  assert.deepEqual(data.map((row) => [row.key, row.issues.map(({ code }) => code)]), [["a", ["untrimmed", "repeated_word"]], ["c", ["malformed_text"]]]);
  // a string without a base text has nothing to be a translation of
  assert.ok(!(await ok(db, "GET", "/qa?language=vi")).data.some((row) => row.key === "b"));
});

test("findings of a tag, of a glossary word, and of a text that is longer than its string allows", options, async () => {
  const db = await project({ a: { en: "Your account", vi: "Tài khoản của bạn" }, b: { en: "Your account", vi: "Hồ sơ của bạn" } });
  await ok(db, "PATCH", "/keys/b", { max_length: 10 });
  await ok(db, "PATCH", "/glossary", { set: [{ term: "account", translations: { vi: "Tài khoản" } }] });
  assert.deepEqual((await ok(db, "GET", "/qa?language=vi")).data.map((row) => [row.key, row.issues.map(({ code }) => code).sort()]), [["b", ["glossary_term", "too_long"]]]);
  await ok(db, "POST", "/bulk", { action: "tag", tags: ["screen"], keys: [{ key: "a", namespace: "default" }] });
  assert.deepEqual((await ok(db, "GET", "/qa?language=vi&tag=screen")).data, []);
  assert.equal((await ok(db, "GET", "/qa?language=vi&tag=-screen")).data.length, 1);
});

test("the limit of a string is set, changed and taken away, and stands in every list", options, async () => {
  const db = database();
  assert.equal((await ok(db, "POST", "/keys", { key: "a", max_length: 12 })).max_length, 12);
  assert.equal((await ok(db, "POST", "/keys", { key: "b" })).max_length, null);
  const limits = async () => [
    (await ok(db, "GET", "/keys")).data.map((k) => k.max_length),
    (await ok(db, "GET", "/translations?language=vi")).data.map((k) => k.max_length),
    (await ok(db, "GET", "/translations/matrix?languages=vi")).data.map((k) => k.max_length),
  ];
  assert.deepEqual(await limits(), [[12, null], [12, null], [12, null]]);
  await ok(db, "PATCH", "/keys/a", { description: "About a" });
  await ok(db, "PATCH", "/keys/b", { max_length: 7 });
  assert.deepEqual((await limits())[0], [12, 7]);
  await ok(db, "PATCH", "/keys/a", { max_length: null });
  assert.deepEqual((await limits())[0], [null, 7]);
  for (const max_length of [0, -1, 1.5, "12", 100_001, true]) {
    assert.deepEqual(await problem(db, "PATCH", "/keys/a", { max_length }), [400, "validation"], String(max_length));
    assert.deepEqual(await problem(db, "POST", "/keys", { key: "c", max_length }), [400, "validation"], String(max_length));
  }
});

test("the severity of a check, for the project and over that for a language", options, async () => {
  const db = await project({ a: { en: "Save the file", vi: "lưu tệp  này" } });
  const codes = async (language = "vi") => (await ok(db, "GET", `/qa?language=${language}`)).data.flatMap((row) => row.issues.map(({ code, severity }) => `${code} ${severity}`));
  assert.deepEqual(await codes(), ["space_mismatch warning", "case_mismatch warning"]);
  await ok(db, "PATCH", "", { checks: { space_mismatch: "error", case_mismatch: "off" } });
  assert.deepEqual(await codes(), ["space_mismatch error"]);
  await ok(db, "PATCH", "/languages/vi", { checks: { case_mismatch: "error", space_mismatch: "off" } });
  assert.deepEqual(await codes(), ["case_mismatch error"]);

  // a change says only what is to be different, and null takes a choice back
  await ok(db, "PATCH", "/languages/vi", { checks: { space_mismatch: null } });
  await ok(db, "PATCH", "", { checks: { case_mismatch: null } });
  assert.deepEqual(await codes(), ["space_mismatch error", "case_mismatch error"]);
  const settings = await ok(db, "GET", "");
  assert.deepEqual([settings.checks.space_mismatch, settings.checks.case_mismatch, settings.checks.malformed_text], ["error", "warning", "error"]);
  assert.deepEqual(settings.languages.map(({ tag, checks }) => [tag, checks]), [["en", {}], ["vi", { case_mismatch: "error" }]]);
  assert.deepEqual((await ok(db, "GET", "/languages")).data.map(({ checks }) => checks), [{}, { case_mismatch: "error" }]);

  for (const checks of [[], "off", null, { no_such_check: "off" }, { case_mismatch: "loud" }, { __proto__x: "off" }, { toString: "off" }]) {
    assert.deepEqual(await problem(db, "PATCH", "", { checks }), [400, "validation"], JSON.stringify(checks));
    assert.deepEqual(await problem(db, "PATCH", "/languages/vi", { checks }), [400, "validation"], JSON.stringify(checks));
  }
});

test("the checks can be asked about some strings by their ids, which leave the others out", options, async () => {
  const db = await project({ a: { en: "Save  it", vi: "Lưu nó" }, b: { en: "Go  on", vi: "Tiếp" }, c: { en: "Back", vi: "Quay  lại" } });
  const ids = Object.fromEntries(rows(db, "SELECT key, id FROM keys").map(({ key, id }) => [key, id]));
  const about = async (query) => (await ok(db, "GET", `/qa?${query}`)).data.map((row) => row.key);
  assert.deepEqual(await about("language=en"), ["a", "b"]);
  assert.deepEqual(await about(`language=en&ids=${ids.b},${ids.c}`), ["b"]);
  assert.deepEqual(await about(`language=vi&ids=${ids.a},${ids.c},gone`), ["c"]);
  assert.deepEqual(await about("language=vi&ids=gone"), []);
  // it goes along with the other filters
  assert.deepEqual(await about(`language=en&namespace=shop&ids=${ids.b}`), []);
  for (const none of ["", ",", Array(201).fill("x").join()]) assert.deepEqual(await problem(db, "GET", `/qa?language=en&ids=${none}`), [400, "validation"], none.slice(0, 5));
});

test("lists say on request what the checks find in the texts of their page", options, async () => {
  const db = await project({ a: { en: "Save the the file", vi: "Lưu  tệp" }, b: { en: "Open" }, c: { en: "Close", vi: "Đóng" } });
  const plain = await ok(db, "GET", "/translations?language=vi");
  assert.ok(plain.data.every((row) => !("issues" in row)));
  assert.ok((await ok(db, "GET", "/translations/matrix?languages=en,vi")).data.every((row) => !("issues" in row)));

  const issues = (row) => row.issues.map(({ code }) => code);
  const list = await ok(db, "GET", "/translations?language=vi&checks=1");
  // that b has no text is seen without a finding
  assert.deepEqual(list.data.map((row) => [row.key, issues(row)]), [["a", ["space_mismatch"]], ["b", []], ["c", []]]);
  const matrix = await ok(db, "GET", "/translations/matrix?languages=en,vi&checks=1");
  assert.deepEqual(matrix.data.map((row) => [row.key, Object.fromEntries(Object.entries(row.issues).map(([tag, it]) => [tag, it.map(({ code }) => code)]))]), [
    ["a", { en: ["repeated_word"], vi: ["space_mismatch"] }],
    ["b", {}],
    ["c", {}],
  ]);
  assert.deepEqual(matrix.data[0].issues.vi, (await ok(db, "GET", "/qa?language=vi")).data[0].issues, "the same as by themselves");

  const { code, detail } = matrix.data[0].issues.vi[0];
  await ok(db, "PUT", "/qa/ignored", { key: "a", language: "vi", code, detail, ignored: true });
  assert.deepEqual((await ok(db, "GET", "/translations?language=vi&checks=1")).data[0].issues, []);
  assert.deepEqual((await ok(db, "GET", "/translations?language=vi&checks=1&ignored=1")).data[0].issues.map((it) => it.ignored), [true]);
});

test("lists have on request only the strings in which the checks find something", options, async () => {
  const db = await project({
    a: { en: "Save the the file", vi: "Lưu tệp" },
    b: { en: "Hello {name}", vi: "Chào  bạn" },
    c: { en: "Open it", vi: "Mở  nó" },
    d: { en: "Close it", vi: "Đóng nó" },
    e: { en: "Not yet" },
  });
  const matrix = (query) => ok(db, "GET", `/translations/matrix?languages=en,vi&checks=1&${query}`);
  const keys = async (query) => (await matrix(query)).data.map(({ key }) => key).join("");
  assert.equal(await keys("findings=error"), "b");
  assert.equal(await keys("findings=warning"), "abc");
  assert.equal(await keys("findings=warning&codes=repeated_word"), "a");
  assert.equal(await keys("findings=error&codes=repeated_word"), "");
  assert.equal(await keys("codes=repeated_word, missing_placeholder"), "ab");
  assert.equal(await keys("findings=warning&search=Open"), "c");
  assert.deepEqual((await matrix("findings=error")).data[0].issues.vi.map(({ code }) => code).sort(), ["missing_placeholder", "space_mismatch"], "with everything else that is found in them");
  const list = async (query) => (await ok(db, "GET", `/translations?checks=1&${query}`)).data.map(({ key }) => key).join("");
  assert.deepEqual([await list("language=vi&findings=warning"), await list("language=en&findings=warning")], ["bc", "a"]);

  // what somebody ignored is no finding for it, whether the list shows it or not
  const { code, detail } = (await matrix("findings=error")).data[0].issues.vi.find((it) => it.severity === "error");
  await ok(db, "PUT", "/qa/ignored", { key: "b", language: "vi", code, detail, ignored: true });
  assert.deepEqual([await keys("findings=error"), await keys("findings=error&ignored=1")], ["", ""]);

  for (const query of ["findings=", "findings=off", "codes=", "codes=repeated_word,", "codes=nothing", "findings=error&count=1", "codes=repeated_word&count=1"]) {
    assert.deepEqual(await problem(db, "GET", `/translations/matrix?languages=vi&checks=1&${query}`), [400, "validation"], query);
    if (!query.includes("count")) assert.deepEqual(await problem(db, "GET", `/translations?language=vi&checks=1&${query}`), [400, "validation"], query);
  }
  assert.deepEqual(await problem(db, "GET", "/translations/matrix?languages=vi&findings=error"), [400, "validation"], "without checks=1");
});

test("such a list goes over a part of the strings at a time, and misses none", options, async () => {
  // two strings of 2,500 have a finding, the last ones, and both languages are checked
  const db = await project({ first: { en: "Start" } });
  const key = db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)");
  const text = db.sqlite.prepare("INSERT INTO translations (id, key_id, language_id, text) VALUES (?, ?, ?, ?)");
  for (let i = 0; i < 2500; i++) {
    const id = `n${String(i).padStart(4, "0")}`;
    key.run(id, id);
    text.run(`${id}-en`, id, "lang-en", "Open it");
    text.run(`${id}-vi`, id, "lang-vi", i < 2498 ? "Mở nó" : "Mở  nó");
  }
  const pages = async (path) => {
    const found = [];
    let cursor = null;
    do {
      const page = await ok(db, "GET", `${path}&checks=1&findings=warning${cursor ? `&cursor=${cursor}` : ""}`);
      found.push(page.data.map((row) => row.key).join());
      cursor = page.next_cursor;
    } while (cursor);
    return found;
  };
  assert.deepEqual(await pages("/translations/matrix?languages=en,vi"), ["", "", "n2498,n2499"]);
  assert.deepEqual(await pages("/translations/matrix?languages=vi&limit=1"), ["", "n2498", "n2499"]);
  assert.deepEqual(await pages("/translations?language=vi&limit=200"), ["", "n2498,n2499"]);
});

// ---------- what somebody ignores ----------

test("an ignored finding stays away until somebody wants it back, also when the text changes", options, async () => {
  const db = await project({ a: { en: "Save the file.", vi: "Lưu  tệp" } });
  const [{ issues }] = (await ok(db, "GET", "/qa?language=vi")).data;
  assert.deepEqual(issues.map(({ code }) => code), ["space_mismatch", "punctuation_mismatch"]);
  const ignore = (ignored, { code, detail } = issues[1]) => ok(db, "PUT", "/qa/ignored", { key: "a", language: "vi", code, detail, ignored });
  assert.deepEqual(await ignore(true), { ok: true, namespace: "default", key: "a", language: "vi", code: issues[1].code, detail: issues[1].detail, ignored: true });
  await ignore(true);
  assert.equal(rows(db, "SELECT * FROM ignored_findings").length, 1);

  const codes = async (query = "") => (await ok(db, "GET", `/qa?language=vi${query}`)).data.flatMap((row) => row.issues.map(({ code, ignored }) => [code, ignored]));
  assert.deepEqual(await codes(), [["space_mismatch", false]]);
  assert.deepEqual(await codes("&ignored=1"), [["space_mismatch", false], ["punctuation_mismatch", true]]);
  await write(db, { a: { vi: "Lưu tệp này" } });
  assert.deepEqual(await codes(), [], "a string whose findings are all ignored is not listed");
  assert.deepEqual(await codes("&ignored=1"), [["punctuation_mismatch", true]]);
  await ignore(false);
  assert.deepEqual(await codes(), [["punctuation_mismatch", false]]);
  await ignore(false);
});

test("only what the checks find can be ignored, and each request says all of it", options, async () => {
  const db = await project({ a: { en: "Save.", vi: "Lưu" }, b: { en: "Save", vi: "Lưu" } });
  const [{ code, detail }] = (await ok(db, "GET", "/qa?language=vi")).data[0].issues;
  const body = { key: "a", language: "vi", code, detail, ignored: true };
  assert.deepEqual(await problem(db, "PUT", "/qa/ignored", { ...body, detail: "something else" }), [404, "not_found"]);
  assert.deepEqual(await problem(db, "PUT", "/qa/ignored", { ...body, key: "b" }), [404, "not_found"]);
  assert.deepEqual(await problem(db, "PUT", "/qa/ignored", { ...body, key: "none" }), [404, "not_found"]);
  assert.deepEqual(await problem(db, "PUT", "/qa/ignored", { ...body, language: "fr" }), [404, "not_found"]);
  for (const wrong of [{ code: "nothing" }, { ignored: "yes" }, { ignored: undefined }, { detail: "" }, { key: undefined }]) {
    assert.deepEqual(await problem(db, "PUT", "/qa/ignored", { ...body, ...wrong }), [400, "validation"], JSON.stringify(wrong));
  }
  assert.deepEqual(rows(db, "SELECT * FROM ignored_findings"), []);

  // the string goes to the trash while the request looks at its text
  const prepare = db.prepare;
  db.prepare = (text) => {
    if (/INSERT INTO ignored_findings/.test(text)) db.sqlite.exec("DELETE FROM translations; DELETE FROM keys WHERE key = 'a'");
    return prepare.call(db, text);
  };
  await ok(db, "PUT", "/qa/ignored", body);
  assert.deepEqual(rows(db, "SELECT * FROM ignored_findings"), [], "nothing is kept of a string that is gone");
});

// ---------- spelling and grammar ----------

// The model reads each text as `said` answers it: [wrong, right, kind] for each mistake, null for no answer.
function reader(said) {
  const texts = [];
  return {
    texts,
    async run(_name, { messages }) {
      const entries = JSON.parse(messages[1].content);
      const mistakes = [];
      for (const { n, text } of entries) {
        texts.push(text);
        const answer = await said(text);
        if (answer === null) throw new Error("the model is down");
        for (const [wrong, right, kind = "spelling"] of answer ?? []) mistakes.push({ n, wrong, right, kind, why: "a rule" });
      }
      return { choices: [{ message: { content: JSON.stringify({ mistakes }) } }] };
    },
  };
}
// The credits that the owner has left.
const credits = (db) => db.sqlite.prepare("SELECT plan_credits + purchased_credits AS n FROM account_plans WHERE user_id = 'user-1'").get().n;

test("AI reads the texts nobody had read yet, for one credit a word, and what it finds holds until the text changes", options, async () => {
  const db = await project({ a: { en: "The street is long", vi: "Die Strase ist lang" }, b: { en: "Good", vi: "Gut" }, c: { en: "Empty" } }, BILLING);
  const ai = reader((text) => (text.includes("Strase") ? [["Strase", "Straße"]] : []));
  const before = credits(db);
  const first = await ok(db, "POST", "/qa/read", { language: "vi" }, { ai, vars: BILLING });
  assert.deepEqual([first.language, first.read, first.failed_keys, first.next_cursor], ["vi", 2, [], null]);
  assert.deepEqual(found(first.data), { a: ['spelling: "Strase" should be "Straße": a rule'] });
  assert.equal(first.data[0].issues[0].fix, "Die Straße ist lang");
  assert.equal(before - credits(db), 5, "four words and one");
  assert.equal(typeof first.credits, "object");
  assert.equal(typeof first.mt_quota.resets_at, "string");

  const again = await ok(db, "POST", "/qa/read", { language: "vi" }, { ai, vars: BILLING });
  assert.deepEqual([again.read, again.data, before - credits(db)], [0, [], 5], "nothing to read and nothing to pay");
  assert.equal(ai.texts.length, 2);
  assert.deepEqual(found((await ok(db, "GET", "/qa?language=vi&missing=0")).data).a, ['spelling: "Strase" should be "Straße": a rule']);

  await write(db, { a: { vi: "Die Strase war lang" } }, BILLING);
  assert.equal(found((await ok(db, "GET", "/qa?language=vi&missing=0")).data).a, undefined);
  assert.equal((await ok(db, "POST", "/qa/read", { language: "vi" }, { ai, vars: BILLING })).read, 1);
  assert.equal(before - credits(db), 9);
});

test("what a reading would cost is said before it, for all that is unread", options, async () => {
  const texts = Array.from({ length: 45 }, (_, i) => [`k${String(i).padStart(2, "0")}`, { en: `Word ${i}`, vi: `Wort ${i}` }]);
  const db = await project({ ...Object.fromEntries(texts), empty: { en: "Empty" }, base: { vi: "ohne Quelle" } }, BILLING);
  const ai = reader(() => []);
  const cost = async (more, vars = BILLING) => {
    const { language, dry_run, ...rest } = await ok(db, "POST", "/qa/read", { language: "vi", dry_run: true, ...more }, { ai, vars });
    assert.deepEqual([language, dry_run], ["vi", true]);
    return rest;
  };
  const before = credits(db);
  assert.deepEqual(await cost(), { texts: 45, credits: 90 }, "more than one request reads");
  assert.deepEqual(await cost({}, {}), { texts: 45, credits: null });
  assert.deepEqual(await cost({ keys: ["k01", "k02"].map((key) => ({ key, namespace: "default" })) }), { texts: 2, credits: 4 });
  assert.deepEqual(await cost({ namespace: "other" }), { texts: 0, credits: 0 });
  assert.deepEqual([ai.texts.length, before - credits(db)], [0, 0]);

  const read = await ok(db, "POST", "/qa/read", { language: "vi" }, { ai, vars: BILLING });
  assert.deepEqual([read.read, read.credits_spent, before - credits(db)], [20, 40, 40]);
  assert.deepEqual(await cost(), { texts: 25, credits: 50 });

  // an approval writes the row and leaves the text, and one that changes and changes back is the same again
  await delay(2);
  await ok(db, "POST", "/bulk", { action: "approve", languages: ["vi"], filter: {} }, { vars: BILLING });
  assert.deepEqual(await cost(), { texts: 25, credits: 50 });
  await write(db, { k00: { vi: "ein anderes Wort" }, k01: { vi: "neu" } }, BILLING);
  assert.deepEqual(await cost(), { texts: 27, credits: 54 });
  await write(db, { k01: { vi: "Wort 1" } }, BILLING);
  assert.deepEqual(await cost(), { texts: 26, credits: 53 });
  // rows from before the words were counted
  db.sqlite.exec("UPDATE translations SET words = NULL");
  assert.deepEqual(await cost(), { texts: 26, credits: 53 });

  // it is what the readings then take
  let spent = 0;
  for (let cursor; cursor !== null; ) {
    const page = await ok(db, "POST", "/qa/read", { language: "vi", cursor }, { ai, vars: BILLING });
    spent += page.credits_spent;
    cursor = page.next_cursor;
  }
  assert.equal(spent, 53);
  assert.deepEqual(await cost(), { texts: 0, credits: 0 });
  assert.equal((await ok(db, "POST", "/qa/read", { language: "vi" }, { ai })).credits_spent, null, "without plans");
  assert.deepEqual(await problem(db, "POST", "/qa/read", { language: "vi", dry_run: "yes" }, { ai }), [400, "validation"]);
});

test("a text that the model gave no answer for costs nothing and is named, and one that nobody can read is an error", options, async () => {
  const long = Array.from({ length: 14 }, (_, i) => [`k${String(i).padStart(2, "0")}`, { en: `Word ${i}`, vi: `Wort ${i}` }]);
  const db = await project(Object.fromEntries(long), BILLING);
  const before = credits(db);
  const ai = reader((text) => (/1[23]/.test(text) ? null : []));
  const part = await ok(db, "POST", "/qa/read", { language: "vi" }, { ai, vars: BILLING });
  assert.deepEqual([part.read, part.failed_keys], [12, [{ namespace: "default", key: "k12" }, { namespace: "default", key: "k13" }]]);
  assert.equal(before - credits(db), 24);
  const down = await send(db, "POST", "/qa/read", { language: "vi" }, { ai, vars: BILLING });
  assert.deepEqual([down.status, down.body.error.code], [502, "mt_unavailable"]);
  assert.equal(before - credits(db), 24);
  assert.equal(rows(db, "SELECT * FROM readings").length, 12);
  assert.deepEqual(await problem(db, "POST", "/qa/read", { language: "vi" }, { vars: BILLING }), [503, "mt_unavailable"]);
});

test("a reading ends when its time is up, with the texts that were read by then", options, async (t) => {
  const texts = Array.from({ length: 25 }, (_, i) => [`k${String(i).padStart(2, "0")}`, { en: `Word ${i}`, vi: `Wort ${i}` }]);
  const db = await project(Object.fromEntries(texts), BILLING);
  const before = credits(db);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  // Reads with a model that never answers for the texts that `stuck` picks. Its clock runs while nothing else does.
  const readWith = async (stuck, body = {}) => {
    let begun;
    let atOnce = 0;
    let most = 0;
    const ai = reader(async (text) => {
      begun ??= Date.now();
      most = Math.max(most, ++atOnce);
      if (stuck(text)) await new Promise(() => {});
      atOnce--;
      return [];
    });
    let answer;
    const waiting = send(db, "POST", "/qa/read", { language: "vi", ...body }, { ai, vars: BILLING }).then((res) => (answer = res));
    while (!answer) {
      await new Promise((resolve) => setImmediate(resolve));
      if (begun) t.mock.timers.tick(100);
    }
    await waiting;
    return { ...answer, seconds: (Date.now() - begun) / 1000, most, asked: ai.texts.length };
  };
  const number = (text) => Number(text.split(" ")[1]);
  const part = await readWith((text) => number(text) >= 9);
  assert.equal(part.status, 200, JSON.stringify(part.body));
  assert.deepEqual([part.body.read, part.body.failed_keys.map(({ key }) => key)], [9, texts.slice(9, 20).map(([key]) => key)]);
  assert.ok(part.seconds <= 31, `${part.seconds} seconds`);
  assert.deepEqual([part.most, part.asked], [4, 13], "no more than four at once, those included that do not answer");
  assert.equal(before - credits(db), 18, "two words each, for the texts that were read");

  // the next page goes on after them, and they are read when they are asked for again
  const rest = await readWith(() => false, { cursor: part.body.next_cursor });
  assert.deepEqual([rest.body.read, rest.body.next_cursor], [5, null]);
  const named = await readWith(() => false, { keys: part.body.failed_keys });
  assert.deepEqual([named.body.read, before - credits(db)], [11, 50]);

  // where it answers for none there is nothing to tell but that
  await write(db, { k00: { vi: "Wort neu" }, k01: { vi: "Wort alt" } }, BILLING);
  const none = await readWith(() => true);
  assert.deepEqual([none.status, none.body.error.code, before - credits(db)], [502, "mt_unavailable", 50]);
  assert.ok(none.seconds <= 31, `${none.seconds} seconds`);
});

test("a text that changes or goes while the model reads is not paid for, nor is one that two requests read", options, async () => {
  const db = await project({ a: { en: "One", vi: "Eins" }, b: { en: "Two", vi: "Zwei" }, c: { en: "Three", vi: "Drei" } }, BILLING);
  const before = credits(db);
  const ai = reader(async (text) => {
    if (text === "Eins") await write(db, { a: { vi: "Einz" } }, BILLING);
    if (text === "Zwei") await ok(db, "DELETE", "/keys/b", undefined, { vars: BILLING });
    return [];
  });
  const res = await ok(db, "POST", "/qa/read", { language: "vi" }, { ai, vars: BILLING });
  assert.deepEqual([res.read, before - credits(db)], [1, 1]);
  assert.deepEqual(rows(db, "SELECT k.key FROM readings r JOIN keys k ON k.id = r.key_id"), [{ key: "c" }]);

  const both = await Promise.all([1, 2].map(() => ok(db, "POST", "/qa/read", { language: "vi" }, { ai: reader(() => []), vars: BILLING })));
  assert.deepEqual(both.map(({ read }) => read).sort(), [0, 1]);
  assert.equal(before - credits(db), 2);
});

test("a request reads what fits, and the next one goes on where it stopped", options, async () => {
  const texts = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${String(i).padStart(2, "0")}`, { en: `Word ${i}`, vi: `Wort ${i}` }]));
  const db = await project(texts);
  const ai = reader(() => []);
  let cursor;
  const reads = [];
  do {
    const res = await ok(db, "POST", "/qa/read", { language: "vi", limit: 12, cursor }, { ai });
    reads.push(res.read);
    cursor = res.next_cursor;
    assert.equal(res.credits, null, "an instance without plans has no credits");
  } while (cursor);
  assert.deepEqual(reads, [12, 12, 6]);
  assert.equal(new Set(ai.texts).size, 30);

  await write(db, { k05: { vi: "Wort fünf" }, k29: { vi: "Wort neun" } });
  assert.equal((await ok(db, "POST", "/qa/read", { language: "vi", limit: 12 }, { ai })).read, 2, "past those that were read");
  await write(db, { k05: { vi: "a" }, k06: { vi: "b" }, k07: { vi: "c" } });
  assert.equal((await ok(db, "POST", "/qa/read", { language: "vi", keys: ["k05", "k07"].map((key) => ({ key, namespace: "default" })) }, { ai })).read, 2);
  for (const body of [{ limit: 0 }, { limit: 21 }, { limit: "5" }, { keys: "k05" }, { keys: [] }, { language: undefined }]) {
    assert.deepEqual(await problem(db, "POST", "/qa/read", { language: "vi", ...body }, { ai }), [400, "validation"], JSON.stringify(body));
  }
});

test("credits and today's characters end a reading where they are used up", options, async () => {
  const db = await project({ a: { en: "One", vi: "ein Wort" }, b: { en: "Two", vi: "noch ein Wort" }, c: { en: "Three", vi: "Wort" } }, BILLING);
  db.sqlite.exec("UPDATE account_plans SET plan_credits = 4, purchased_credits = 0");
  const some = await ok(db, "POST", "/qa/read", { language: "vi" }, { ai: reader(() => []), vars: BILLING });
  assert.equal(some.read, 1);
  assert.ok(some.next_cursor);
  assert.equal(some.credits.plan, 2);
  assert.deepEqual(await problem(db, "POST", "/qa/read", { language: "vi", cursor: some.next_cursor }, { ai: reader(() => []), vars: BILLING }), [402, "plan_limit"]);

  const few = await project({ a: { en: "One", vi: "ein Wort" }, b: { en: "Two", vi: "noch ein Wort" } });
  const vars = { ACCOUNT_MT_DAILY_CHAR_LIMIT: "10" };
  assert.equal((await ok(few, "POST", "/qa/read", { language: "vi" }, { ai: reader(() => []), vars })).read, 1);
  assert.deepEqual(await problem(few, "POST", "/qa/read", { language: "vi" }, { ai: reader(() => []), vars }), [429, "quota_exceeded"]);
});

// ---------- fixes ----------

test("fixes for many texts at once, by check, which can be looked at before and taken back after", options, async () => {
  const db = await project(
    {
      a: { en: "Save the file", vi: "Lưu tệp  này" },
      b: { en: "Save the file.", vi: "Lưu  tệp" },
      c: { en: "Save {name}", vi: "Lưu" },
      d: { en: "Good", vi: "Tốt" },
    },
    BILLING,
  );
  await ok(db, "POST", "/translations/review", { key: "a", language: "vi", action: "approve" });
  db.sqlite.exec("UPDATE translations SET mt = 1 WHERE text = 'Lưu  tệp'");
  const words = () => db.sqlite.prepare("SELECT words_used FROM account_plans").get().words_used;
  const before = { a: textOf(db, "a"), b: textOf(db, "b"), c: textOf(db, "c"), words: words() };
  const fix = (body) => ok(db, "POST", "/bulk", { action: "fix", languages: ["vi"], filter: {}, ...body }, { vars: BILLING });

  const look = await fix({ codes: ["space_mismatch"], dry_run: true });
  assert.deepEqual(look, { action: "fix", operation: null, dry_run: true, matched: 4, changed: 2, changed_keys: 2, skipped: [], next_cursor: null, undo_until: null });
  assert.deepEqual(textOf(db, "a"), before.a);
  assert.deepEqual(rows(db, "SELECT * FROM operations"), []);

  const done = await fix({ codes: ["space_mismatch", "missing_placeholder"] });
  assert.deepEqual([done.matched, done.changed, done.changed_keys, done.next_cursor], [4, 2, 2, null]);
  assert.deepEqual(textOf(db, "a"), { text: "Lưu tệp này", state: "translated", mt: 0, words: 3 }, "somebody has to look at it again");
  assert.deepEqual(textOf(db, "b"), { text: "Lưu tệp", state: "translated", mt: 1, words: 2 }, "the mark at the end is another check");
  assert.deepEqual(textOf(db, "c"), before.c, "nobody can tell where the name belongs");
  assert.deepEqual(historyOf(db, "a").slice(-1), [{ old_text: "Lưu tệp  này", new_text: "Lưu tệp này", actor_type: "user" }]);
  assert.equal(words(), before.words);
  assert.equal(words(), rows(db, "SELECT words FROM translations").reduce((n, row) => n + row.words, 0));

  const [operation] = (await ok(db, "GET", "/operations")).data;
  assert.deepEqual([operation.id, operation.action, operation.changed, operation.languages], [done.operation, "fix", 2, ["vi"]]);
  assert.deepEqual(await ok(db, "POST", `/operations/${done.operation}/undo`, {}, { vars: BILLING }), { undone: 2, kept: 0, next_cursor: null });
  assert.deepEqual({ a: textOf(db, "a"), b: textOf(db, "b"), c: textOf(db, "c"), words: words() }, before);
});

test("a fix keeps what somebody ignored, what a person writes meanwhile, and what it was not asked for", options, async () => {
  const db = await project({ a: { en: "Save the file", vi: "Lưu tệp  này" }, b: { en: "Save the file", vi: "Lưu  tệp" }, c: { en: "Save the file", vi: "Lưu  tệp đó" } });
  const [{ issues }] = (await ok(db, "GET", "/qa?language=vi")).data;
  await ok(db, "PUT", "/qa/ignored", { key: "a", language: "vi", code: issues[0].code, detail: issues[0].detail, ignored: true });
  assert.equal((await ok(db, "GET", "/qa?language=vi&ignored=1")).data[0].issues[0].fix, undefined);
  // the first batch of the request reads what is kept of the checks, and the last one writes
  let batch = 0;
  const count = db.batch;
  db.batch = (statements) => {
    if (statements.some(({ sql }) => /^\s*UPDATE translations/.test(sql)) && !batch++) db.sqlite.exec("UPDATE translations SET text = 'Lưu ngay' WHERE text = 'Lưu  tệp'");
    return count.call(db, statements);
  };
  const done = await ok(db, "POST", "/bulk", { action: "fix", languages: ["vi"], codes: ["space_mismatch"], keys: ["a", "b", "c"].map((key) => ({ key, namespace: "default" })) });
  assert.deepEqual([done.changed, textOf(db, "a").text, textOf(db, "b").text, textOf(db, "c").text], [1, "Lưu tệp  này", "Lưu ngay", "Lưu tệp đó"]);

  const none = await ok(db, "POST", "/bulk", { action: "fix", languages: ["vi"], codes: ["repeated_word"], filter: {} });
  assert.deepEqual([none.changed, none.operation], [0, null]);
});

test("the fixes of spelling and of the checks come together in one text", options, async () => {
  const db = await project({ a: { en: "The street is the the long one", vi: "Die Strase  ist seer lang" } });
  const ai = reader(() => [["Strase", "Straße"], ["seer", "sehr"]]);
  assert.equal((await ok(db, "POST", "/qa/read", { language: "vi" }, { ai })).read, 1);
  const done = await ok(db, "POST", "/bulk", { action: "fix", languages: ["vi", "en"], codes: ["spelling", "space_mismatch", "repeated_word"], filter: {} });
  assert.deepEqual([done.changed, done.changed_keys], [2, 1]);
  assert.equal(textOf(db, "a").text, "Die Straße ist sehr lang");
  assert.equal(textOf(db, "a", "en").text, "The street is the long one");
});

test("many fixes go on over several requests as one operation, and a wrong request changes nothing", options, async () => {
  const count = 1200;
  const db = await project(Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`k${i}`, { en: "Save it" }])));
  db.sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
    INSERT INTO keys (id, project_id, namespace, key) SELECT 'm' || i, 'project-1', 'many', 'm' || i FROM n`);
  db.sqlite.exec("INSERT INTO translations (id, key_id, language_id, text, state) SELECT 'e' || id, id, 'lang-en', 'Save it', 'translated' FROM keys WHERE namespace = 'many'");
  db.sqlite.exec("INSERT INTO translations (id, key_id, language_id, text, state) SELECT 'v' || id, id, 'lang-vi', 'Lưu  nó', 'translated' FROM keys WHERE namespace = 'many'");
  let operation;
  let cursor;
  let changed = 0;
  let requests = 0;
  do {
    const res = await ok(db, "POST", "/bulk", { action: "fix", languages: ["vi", "en"], codes: ["space_mismatch"], filter: {}, cursor, operation });
    ({ operation, next_cursor: cursor } = { ...res, operation: res.operation ?? operation });
    changed += res.changed;
    requests++;
  } while (cursor);
  assert.deepEqual([changed, requests], [count, 4]);
  assert.equal(rows(db, "SELECT * FROM operations").length, 1);
  assert.equal(rows(db, "SELECT COUNT(*) AS n FROM translations WHERE text = 'Lưu nó'")[0].n, count);

  for (const body of [{ codes: [] }, { codes: undefined }, { codes: ["nothing"] }, { codes: "space_mismatch" }, { languages: [] }, { languages: ["vi"], keys: Array.from({ length: 501 }, (_, i) => ({ key: `k${i}`, namespace: "default" })), filter: undefined }]) {
    assert.deepEqual(await problem(db, "POST", "/bulk", { action: "fix", languages: ["vi"], codes: ["space_mismatch"], filter: {}, ...body }), [400, "validation"], JSON.stringify(body).slice(0, 80));
  }
});

test("a fix that lengthens texts stays within the words of the plan", options, async () => {
  const db = await project({ a: { en: "a b", vi: "x\u00a0\u00a0y" }, b: { en: "This is the the way", vi: "Vậy" } }, BILLING);
  const grown = await project({ a: { en: "The house", vi: "Dashaus" } }, BILLING);
  // of a free account
  const allowed = 20_000;
  assert.equal(countWords("Das Haus", "vi") - countWords("Dashaus", "vi"), 1);
  await ok(grown, "POST", "/qa/read", { language: "vi" }, { ai: reader(() => [["Dashaus", "Das Haus"]]), vars: BILLING });
  grown.sqlite.exec(`UPDATE account_plans SET words_used = ${allowed}`);
  const body = { action: "fix", languages: ["vi"], codes: ["spelling"], filter: {} };
  const refused = await send(grown, "POST", "/bulk", body, { vars: BILLING });
  assert.deepEqual([refused.status, refused.body.error.code], [402, "plan_limit"], JSON.stringify(refused.body));
  assert.equal(textOf(grown, "a").text, "Dashaus");
  assert.deepEqual(rows(grown, "SELECT * FROM operations"), []);

  // one that shortens them always passes
  db.sqlite.exec(`UPDATE account_plans SET words_used = ${allowed * 2}`);
  assert.equal((await ok(db, "POST", "/bulk", { ...body, languages: ["en"], codes: ["repeated_word"] }, { vars: BILLING })).changed, 1);
  assert.equal(db.sqlite.prepare("SELECT words_used FROM account_plans").get().words_used, allowed * 2 - 1);
});
