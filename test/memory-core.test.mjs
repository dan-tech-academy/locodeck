// The parts of the translation memory that need no server (worker/memory): how alike two texts are, and what
// the queries find in a database with the migrations applied.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { bestMatches, findApproved, findCandidates, findMatches } from "../worker/memory/find.ts";
import { plainTag, tagsLike } from "../worker/memory/languages.ts";
import { lengthsLike, likenessTo, probes, similarity } from "../worker/memory/similarity.ts";

// The entries of TMX files. An entry has the languages as plainTag writes them. The key is what every query
// asks by, so an entry costs two rows written: this one, and the one that finds it by its id.
const ENTRIES_SQL = `CREATE TABLE memory_entries (
  id TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_language TEXT NOT NULL,
  language TEXT NOT NULL,
  source TEXT NOT NULL,
  text TEXT NOT NULL,
  -- the file it came in, and the user who imported that
  file_name TEXT NOT NULL,
  created_by TEXT,
  -- when the file says it was changed, else when it was imported
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, source_language, language, source)
) WITHOUT ROWID;`;
// Takes the place of idx_translations_lang (language_id). The queries read the texts in it alone.
const INDEX_SQL = `CREATE INDEX idx_translations_language_text ON translations(language_id, text);
DROP INDEX idx_translations_lang;`;

const inTime = (what, most, work) => {
  const from = performance.now();
  const result = work();
  const took = Math.round(performance.now() - from);
  assert.ok(took < most, `${what} took ${took} ms`);
  return result;
};

// ---------- how alike two texts are ----------

// at least half alike, which is what stands beside a string
const alike = (a, b, least = 0.5) => assert.ok(similarity(a, b) >= least, `${a} | ${b}: ${similarity(a, b)}`);
const unlike = (a, b) => assert.ok(similarity(a, b) < 0.5, `${a} | ${b}: ${similarity(a, b)}`);

test("similarity: 1 is for the same text only, and small differences come right after it", () => {
  assert.equal(similarity("Save changes", "Save changes"), 1);
  for (const other of ["save changes", "SAVE  changes", " Save changes\n", "Save\u00a0changes", "Save cha\u00adnges"]) assert.equal(similarity("Save changes", other), 0.99, other);
  assert.equal(similarity("Lưu thay đổi", "Lưu thay đổi".normalize("NFD")), 0.99);
  assert.equal(similarity("キャンセル", "ｷｬﾝｾﾙ"), 0.99);
  for (const other of ["Save changes.", "Save changes…", "Save changes?", "save changes 。"]) assert.equal(similarity("Save changes", other), 0.98, other);
  assert.equal(similarity("¿Guardar?", "Guardar"), 0.98);
  // the words are all there, in another order or number, and that is not the same text
  for (const [a, b] of [["one two one two", "one two one two one two"], ["to be or not to be", "not to be or to be"]]) alike(a, b);
  for (const [a, b] of [["aa aa aa", "aa aa aa aa aa aa"], ["x".repeat(6000), "x".repeat(7000)]]) assert.ok(similarity(a, b) <= 0.96);
});

test("similarity: texts of one word", () => {
  alike("Save", "Saved");
  alike("Save", "Save all");
  alike("Save", "Save as…");
  alike("Open", "Opening");
  for (const [a, b] of [["Save", "Send"], ["On", "Off"], ["Yes", "No"], ["Save", "Safe"], ["Enable", "Disable"], ["OK", "No"], ["A", "B"]]) unlike(a, b);
  assert.equal(similarity("OK", "Ok"), 0.99);
});

test("similarity: longer texts, best first", () => {
  const text = "Save your changes before you leave";
  const others = ["Save your changes before you leave this page", "Save your changes before you close the window", "Save your work first", "Leave the team"];
  const scores = others.map((other) => similarity(text, other));
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  assert.ok(scores[1] >= 0.5 && scores[3] < 0.5, scores.join(" "));
});

test("similarity: Japanese, Chinese, Korean and Thai", () => {
  alike("保存", "保存する");
  alike("删除文件", "删除文件夹");
  alike("ファイルを削除しますか？", "フォルダを削除しますか？");
  alike("저장", "저장됨");
  alike("บันทึก", "บันทึกแล้ว");
  alike("ลบไฟล์นี้หรือไม่", "ลบโฟลเดอร์นี้หรือไม่");
  for (const [a, b] of [["保存", "削除"], ["保存更改", "放弃更改"], ["キャンセル", "ファイル"], ["บันทึก", "ยกเลิก"], ["저장", "삭제"]]) unlike(a, b);
});

test("similarity: a placeholder with another name is the same placeholder, and never the same text", () => {
  const same = [
    ["Hello {name}", "Hello {user}"],
    ["Hello {name}!", "hello {{ userName }}"],
    ["%d files left", "{count} files left"],
    ["%1$s sent %2$@", "${a} sent %{b}"],
    ["%(name)s left", "{n, number} left"],
    ["Read <0/> first", 'Read <x id="1"/> first'],
    ["{count, plural, one {# file} other {# files}}", "{n, plural, one {# file} other {# files}}"],
  ];
  for (const [a, b] of same) assert.equal(similarity(a, b), 0.97, `${a} | ${b}`);
  alike("The file {name} could not be saved", "The file could not be saved", 0.8);
  // nothing but placeholders is nothing that somebody translated
  assert.equal(similarity("{a}", "{b}"), 0);
  // what every plural has does not make two of them alike
  unlike("{count, plural, one {# file} other {# files}}", "{count, plural, one {# user} other {# users}}");
  alike("{count, plural, one {# file deleted} other {# files deleted}}", "{count, plural, one {# file deleted.} other {# files were deleted.}}");
  alike("50% off", "20% off");
});

test("similarity: the same both ways round, and between 0 and 1", () => {
  const texts = ["", " ", "?", "…", "{", "{a", "%", "Save", "Save…", "{n, plural, one {", "{n, plural, one {a} other {b}}", "🎉", "🎉 Done", "\ud83c", "保存", "<b>Save</b>", "constructor", "__proto__"];
  for (const a of texts) {
    for (const b of texts) {
      const score = similarity(a, b);
      assert.equal(score, similarity(b, a), `${a} | ${b}`);
      assert.ok(score >= 0 && score <= 1 && (score === 1) === (a === b), `${a} | ${b}: ${score}`);
    }
  }
});

test("similarity: 200 candidates take less than 5 ms", () => {
  const words = "save the file open project team member could not be found please try again later settings language translation key delete remove invite email address".split(" ");
  const sentence = (n) => Array.from({ length: 4 + (n % 9) }, (_, i) => words[(n * 7 + i * 5) % words.length]).join(" ") + ` {value${n}}`;
  const candidates = Array.from({ length: 200 }, (_, i) => sentence(i));
  let best = Infinity;
  for (let round = 0; round < 20; round++) {
    const from = performance.now();
    const likeness = likenessTo(sentence(round));
    for (const candidate of candidates) likeness(candidate);
    best = Math.min(best, performance.now() - from);
  }
  assert.ok(best < 5, `took ${best} ms`);
});

const LONG = 100_000;
test("similarity and probes: texts made to be slow are not", () => {
  const pieces = ["{", "}", "{{", "{a", "{n, plural, other {", "%", "%(", "%1$", "%0", "<a ", "<a b", " ", ".", "¿", "\u00ad", "a ", "保", "🎉", "{n, select, a {x}} ", "#"];
  for (const piece of pieces) {
    const text = piece.repeat(LONG / piece.length);
    inTime(`the score of ${piece}`, 1000, () => similarity(text, `${text}x`));
    inTime(`the probes of ${piece}`, 1000, () => [probes(text), lengthsLike(text)]);
  }
});

// ---------- what SQL looks for ----------

test("probes: pieces that stand in the text as SQL sees it, few and without wildcards", () => {
  assert.deepEqual(probes("Save"), ["sav", "ave"]);
  assert.deepEqual(probes("OK"), ["ok"]);
  assert.deepEqual(probes("保存"), ["保存"]);
  assert.deepEqual(probes("保"), ["保"]);
  assert.deepEqual(probes("Éa"), ["Éa"]);
  for (const text of ["", " ", "{name}", "%s %d", "?!", "…", "🎉", "100", "%%"]) assert.equal(probes(text).length, text === "100" ? 1 : 0, text);
  const texts = ["Hello {name}, you have 100% of new_messages\\here", "{count, plural, one {# file} other {# files}}", "École  d'été\tà la mer", "🎉 Done", "ファイルを削除しますか？", "The file could not be saved, please check the permissions of the folder"];
  for (const text of texts) {
    const found = probes(text);
    assert.ok(found.length > 0 && found.length <= 10, text);
    assert.equal(new Set(found).size, found.length);
    for (const piece of found) {
      assert.ok(text.replace(/[A-Z]/g, (letter) => letter.toLowerCase()).includes(piece), `${text}: ${piece}`);
      assert.ok(!/[%_\\{}]|name|plural/.test(piece) && piece.isWellFormed() && Buffer.byteLength(piece) <= 48, `${text}: ${piece}`);
    }
  }
  const text = texts.at(-1);
  // from the whole text, not its beginning alone
  assert.ok(probes(text).some((piece) => text.indexOf(piece) > 50));
});

test("lengthsLike: no text half like this one is shorter or longer", () => {
  const pairs = [["Save", "Save all"], ["保存", "保存する"], ["\n        Name:  ", "name"], ["{count, plural, one {# file} other {# files}}", "# file # files"], ["Hi {a}", "Hi {the_name_of_the_user}"]];
  for (const [a, b] of pairs) {
    for (const [text, other] of [[a, b], [b, a]]) {
      alike(text, other);
      const { least, most } = lengthsLike(text);
      assert.ok(least <= [...other].length && [...other].length <= most, `${text} | ${other}: ${least} to ${most}`);
    }
  }
});

// ---------- languages ----------

test("languages: the tags that mean the same language", () => {
  const same = { "de-DE": "de", DE: "de", "ja-JP": "ja", "zh-Hans-CN": "zh", "zh-Hant": "zh-TW", "zh-TW": "zh-TW", "pt-BR": "pt", "pt-PT": "pt-PT", "en-US": "en", "en-GB": "en-GB", "es-419": "es-419", "vi-VN": "vi", "sr-Latn": "sr-Latn" };
  for (const [tag, plain] of Object.entries(same)) {
    assert.equal(plainTag(tag), plain);
    assert.ok(tagsLike(plain).includes(tag.toLowerCase()), tag);
  }
  assert.deepEqual(tagsLike("zh-TW").sort(), ["zh-hant", "zh-hant-tw", "zh-tw"]);
  assert.ok(!tagsLike("pt").includes("pt-pt") && !tagsLike("en").includes("en-gb") && !tagsLike("zh").includes("zh-tw"));
  // what the runtime cannot read means itself
  assert.deepEqual(tagsLike("x_1"), ["x_1"]);
  assert.equal(plainTag("x_1"), "x_1");
});

// ---------- the queries ----------

// What the queries use of D1, on SQLite in this process
class Database {
  constructor(withIndex) {
    this.raw = new DatabaseSync(":memory:");
    const folder = new URL("../migrations/", import.meta.url);
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".sql")).sort()) this.raw.exec(readFileSync(new URL(file, folder), "utf8"));
    if (!this.raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'memory_entries'").get()) this.raw.exec(ENTRIES_SQL);
    if (withIndex && !this.raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_translations_language_text'").get()) this.raw.exec(INDEX_SQL);
    this.asked = [];
  }
  prepare(sql, values = []) {
    const all = () => {
      this.asked.push({ sql, values });
      return { results: this.raw.prepare(sql).all(...values).map((row) => ({ ...row })) };
    };
    return { bind: (...bound) => this.prepare(sql, bound), all: async () => all(), run: all };
  }
  async batch(statements) {
    return statements.map((statement) => statement.run());
  }
  insert(table, row) {
    const names = Object.keys(row);
    this.raw.prepare(`INSERT INTO ${table} (${names}) VALUES (${names.map(() => "?")})`).run(...Object.values(row));
  }
  plan({ sql, values }) {
    return this.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values).map((row) => row.detail).join("\n");
  }

  user(id) {
    this.insert("users", { id, email: `${id}@example.com`, name: id, password_hash: "x" });
  }
  project(owner, id, languages = ["en", "de", "ja"]) {
    this.insert("projects", { id, slug: id, name: `The ${id}`, owner_id: owner });
    languages.forEach((tag, i) => this.insert("languages", { id: `${id}/${tag}`, project_id: id, tag, name: tag, is_base: i ? 0 : 1 }));
  }
  // texts by language, the base language first; one as [text, state, mt]
  string(project, key, texts, updated_at = "2026-01-01T00:00:00.000Z") {
    const id = `${project}:${key}`;
    this.insert("keys", { id, project_id: project, key });
    for (const [tag, value] of Object.entries(texts)) {
      const [text, state = "translated", mt = 0] = [value].flat();
      this.insert("translations", { id: `${id}/${tag}`, key_id: id, language_id: `${project}/${tag}`, text, state, mt, updated_at });
    }
  }
  entry(owner_id, source, text, { language = "de", source_language = "en", file_name = "old.tmx", updated_at = "2025-01-01T00:00:00.000Z" } = {}) {
    this.insert("memory_entries", { id: crypto.randomUUID(), owner_id, source_language, language, source, text, file_name, created_by: owner_id, updated_at });
  }
}

const REVIEWED = "reviewed";
const AI = 1;
const databases = [];
before(() => {
  for (const withIndex of [false, true]) {
    const db = new Database(withIndex);
    db.user("ana");
    db.user("ben");
    db.project("ana", "app");
    db.project("ana", "web");
    db.project("ana", "secret");
    db.project("ana", "us", ["en-US", "de-DE", "zh-Hant"]);
    db.project("ana", "french", ["fr", "de", "en"]);
    db.project("ben", "other");
    databases.push({ name: withIndex ? "with the index on texts" : "without it", db });
  }
});
const scope = { ownerId: "ana", projectIds: ["app", "web", "us", "french"], baseLanguage: "en" };

// Every test of the queries runs with and without the index on texts, each on strings of its own
const testQueries = (name, work) =>
  test(name, async () => {
    for (const { db, name: which } of databases) {
      db.raw.exec("SAVEPOINT test");
      try {
        await work(db);
      } catch (e) {
        e.message = `${which}: ${e.message}`;
        throw e;
      } finally {
        db.raw.exec("ROLLBACK TO test");
        db.raw.exec("RELEASE test");
      }
    }
  });

testQueries("matches: what people wrote or approved, best first, with where it comes from", async (db) => {
  db.string("app", "save", { en: "Save changes", de: "Änderungen sichern" });
  db.string("web", "save", { en: "Save all changes", de: ["Alle Änderungen speichern", REVIEWED, AI] }, "2026-02-01T00:00:00.000Z");
  db.string("web", "ai", { en: "Save changes?", de: ["Von KI", "translated", AI] });
  db.string("web", "empty", { en: "Save changes", de: ["", "untranslated"] });
  db.string("web", "none", { en: "Save changes" });
  db.string("web", "far", { en: "Something else entirely", de: "Etwas anderes" });
  db.entry("ana", "save changes", "Änderungen speichern");
  const matches = await findMatches(db, { ...scope, language: "de", text: "Save changes" });
  assert.deepEqual(matches, [
    { source: "Save changes", text: "Änderungen sichern", state: "translated", by_person: true, updated_at: "2026-01-01T00:00:00.000Z", from: { type: "string", project: "app", name: "The app", namespace: "default", key: "save" }, score: 1 },
    { source: "save changes", text: "Änderungen speichern", state: "reviewed", by_person: true, updated_at: "2025-01-01T00:00:00.000Z", from: { type: "file", name: "old.tmx" }, score: 0.99 },
    { source: "Save all changes", text: "Alle Änderungen speichern", state: "reviewed", by_person: false, updated_at: "2026-02-01T00:00:00.000Z", from: { type: "string", project: "web", name: "The web", namespace: "default", key: "save" }, score: matches[2].score },
  ]);
  assert.ok(matches[2].score >= 0.5 && matches[2].score < 0.97);
});

testQueries("matches: only projects that the reader can open, of this owner, with this base language", async (db) => {
  const text = "Delete the file";
  db.string("secret", "a", { en: text, de: "geheim" });
  db.string("other", "a", { en: text, de: "von Ben" });
  // its base language is another one, though it has the same text in English
  db.string("french", "a", { fr: "Supprimer", en: text, de: "aus dem Französischen" });
  db.entry("ben", text, "Bens Datei");
  db.entry("ana", text, "aus dem Französischen", { source_language: "fr" });
  db.entry("ana", text, "Supprimer", { language: "fr" });
  const find = (more) => findMatches(db, { ...scope, language: "de", text, ...more });
  assert.deepEqual(await find(), []);
  assert.deepEqual((await find({ projectIds: ["secret"] })).map((match) => match.text), ["geheim"]);
  // a project of somebody else that is named by mistake
  assert.deepEqual(await find({ projectIds: ["other"] }), []);
  // without projects the entries of files are left
  db.entry("ana", text, "Datei löschen");
  assert.deepEqual((await find({ projectIds: [] })).map((match) => match.text), ["Datei löschen"]);
});

testQueries("matches: a language counts however its tag is written, and a sister language does not", async (db) => {
  db.string("us", "a", { "en-US": "Delete the file", "de-DE": "Datei löschen", "zh-Hant": "刪除檔案" });
  db.entry("ana", "Delete the files", "Dateien löschen");
  const texts = async (language, baseLanguage) => (await findMatches(db, { ...scope, baseLanguage, language, text: "Delete the file" })).map((match) => match.text);
  assert.deepEqual(await texts("de", "en"), ["Datei löschen", "Dateien löschen"]);
  assert.deepEqual(await texts("DE-de", "EN"), ["Datei löschen", "Dateien löschen"]);
  assert.deepEqual(await texts("zh-TW", "en"), ["刪除檔案"]);
  assert.deepEqual(await texts("zh", "en"), []);
  assert.deepEqual(await texts("de-AT", "en"), []);
  assert.deepEqual(await texts("de", "en-GB"), []);
});

testQueries("matches: not the string itself, and each translation once, from the best place", async (db) => {
  db.string("app", "me", { en: "Delete the file", de: "Meine eigene" });
  for (let i = 0; i < 300; i++) db.string("web", `same-${i}`, { en: "Delete the file", de: "Datei löschen" }, `2026-01-01T00:00:00.${String(i).padStart(3, "0")}Z`);
  db.string("app", "approved", { en: "Delete the file", de: ["Datei löschen", REVIEWED] });
  db.string("app", "close", { en: "Delete the files", de: "Dateien löschen" });
  db.string("app", "again", { en: "Delete the filter", de: "Datei löschen" });
  const matches = await findMatches(db, { ...scope, language: "de", text: "Delete the file", exceptKeyId: "app:me" });
  assert.deepEqual(matches.map(({ text, from }) => [text, from.key]), [["Datei löschen", "approved"], ["Dateien löschen", "close"]]);
});

testQueries("matches: signs that LIKE or SQL know, other scripts, and texts without words", async (db) => {
  const texts = ["100% of your_files", "It's \"quoted\"; DROP TABLE keys", "C:\\folder\\file", "ファイルを削除しますか？", "Удалить файл?", "a", "{count, plural, one {# file} other {# files}}"];
  texts.forEach((en, i) => db.string("app", `k${i}`, { en, de: `Text ${i}` }));
  for (const [i, text] of texts.entries()) {
    const [best] = await findMatches(db, { ...scope, language: "de", text });
    assert.deepEqual([best?.text, best?.score], [`Text ${i}`, 1], text);
  }
  assert.equal((await findMatches(db, { ...scope, language: "de", text: "ファイルを保存しますか？" }))[0].text, "Text 3");
  assert.equal((await findMatches(db, { ...scope, language: "de", text: "{n, plural, one {# file} other {# files}}" }))[0].score, 0.97);
  for (const text of ["", " ", "{name}", "…"]) assert.deepEqual(await findCandidates(db, { ...scope, language: "de", text }), []);
});

testQueries("matches: thousands of texts that are much alike, and the best ones are among the 200", async (db) => {
  const words = "save open file folder project team member could not be found please try again later settings language translation key delete remove invite email address your the a of for with".split(" ");
  // the same texts in every run, and no two alike
  let seed = 1;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const sentence = () => Array.from({ length: 3 + next(8) }, () => words[next(words.length)]).join(" ");
  const texts = [...new Set(Array.from({ length: 3000 }, sentence))];
  texts.forEach((en, i) => db.string("app", `k${i}`, { en, de: `Text ${i}` }));
  for (let i = 0; i < 25; i++) {
    const text = sentence();
    const candidates = await findCandidates(db, { ...scope, language: "de", text });
    assert.ok(candidates.length <= 200);
    const likeness = likenessTo(text);
    const best = texts.map((other) => likeness(other)).filter((score) => score >= 0.5).sort((a, b) => b - a).slice(0, 5);
    const found = bestMatches(text, candidates).map((match) => match.score);
    assert.equal(found.length, best.length, text);
    // SQL counts a few pieces of a text, not all, so one can take the place of another that is as good
    for (const [n, score] of best.entries()) assert.ok(found[n] >= score - 0.05, `${text}: ${found} for ${best}`);
  }
});

test("matches: long texts come in a small number", async () => {
  const { db } = databases[1];
  db.raw.exec("BEGIN");
  const long = "The quick brown fox jumps over the lazy dog. ".repeat(2000);
  for (let i = 0; i < 40; i++) db.string("app", `k${i}`, { en: `${long}${i}`, de: `Text ${i}` });
  const candidates = await findCandidates(db, { ...scope, language: "de", text: long });
  db.raw.exec("ROLLBACK");
  assert.equal(candidates.length, 5);
});

testQueries("approved: which translation a text has, and all of them where they differ", async (db) => {
  db.string("app", "a", { en: "Save", de: ["Speichern", REVIEWED], ja: ["保存", REVIEWED] });
  db.string("web", "a", { en: "Save", de: ["Speichern", REVIEWED, AI], ja: ["保存する", REVIEWED] });
  db.string("web", "b", { en: "Save", de: "Sichern", ja: "セーブ" });
  db.string("app", "c", { en: "save", de: ["speichern", REVIEWED] });
  db.string("app", "d", { en: "Open", de: "Öffnen" });
  db.string("secret", "a", { en: "Open", de: ["Geheim", REVIEWED] });
  db.string("us", "a", { "en-US": "Close", "de-DE": ["Schließen", REVIEWED], "zh-Hant": ["關閉", REVIEWED] });
  const find = async (texts, languages = ["de", "ja", "zh-TW"], more = {}) => {
    const found = await findApproved(db, { ...scope, languages, texts, ...more });
    return Object.fromEntries(found.map(({ source, language, agreed, texts: all }) => [`${source} ${language}`, agreed ?? all]));
  };
  assert.deepEqual(await find(["Save", "Open", "Close", "Never seen", "", "Save"]), { "Save de": "Speichern", "Save ja": ["保存する", "保存"].sort(), "Close de": "Schließen", "Close zh-TW": "關閉" });
  assert.deepEqual(await find(["Save"], ["DE-de"]), { "Save DE-de": "Speichern" });
  assert.deepEqual(await find(["Save"], []), {});
  assert.deepEqual(await find([]), {});
  assert.deepEqual(await find(["Open"], ["de"], { projectIds: ["secret", "other"] }), { "Open de": "Geheim" });
  // the entries of files are approved translations too: they can be the only one, agree or differ
  db.entry("ana", "Open", "Öffnen");
  db.entry("ana", "Close", "Schließen");
  db.entry("ana", "Save", "Sichern");
  db.entry("ben", "Never seen", "Nie gesehen");
  assert.deepEqual(await find(["Save", "Open", "Close", "Never seen"], ["de"]), { "Save de": ["Speichern", "Sichern"], "Open de": "Öffnen", "Close de": "Schließen" });
});

testQueries("approved: at most five that differ, the most used first", async (db) => {
  for (let i = 0; i < 12; i++) db.string("app", `k${i}`, { en: "Post", de: [`Beitrag ${i}`, REVIEWED] });
  db.string("web", "k", { en: "Post", de: ["Beitrag 7", REVIEWED] });
  const [found, ...rest] = await findApproved(db, { ...scope, languages: ["de"], texts: ["Post"] });
  assert.equal(rest.length, 0);
  assert.equal(found.agreed, null);
  assert.equal(found.texts.length, 5);
  assert.equal(found.texts[0], "Beitrag 7");
});

testQueries("approved: more texts than one statement takes, and very long ones", async (db) => {
  const texts = Array.from({ length: 1200 }, (_, i) => `Text number ${i} "it's" 🎉`);
  for (const [i, en] of texts.entries()) if (i % 3 === 0) db.string("app", `k${i}`, { en, de: [`Nummer ${i}`, REVIEWED] });
  const long = Array.from({ length: 12 }, (_, i) => `${i}${"\u0001long".repeat(18_000)}`);
  db.string("app", "long", { en: long[11], de: ["Lang", REVIEWED] });
  db.asked.length = 0;
  const found = await findApproved(db, { ...scope, languages: ["de", "ja"], texts: [...texts, ...long] });
  assert.equal(found.length, 401);
  assert.equal(found.find(({ source }) => source === long[11]).agreed, "Lang");
  // D1 takes 2 MB in one value
  for (const { values } of db.asked) for (const value of values) assert.ok(Buffer.byteLength(String(value)) < 2_000_000);
});

test("the index on texts: similar texts are read in it alone, and the same text is found without a scan", async () => {
  const { db } = databases[1];
  db.asked.length = 0;
  await findCandidates(db, { ...scope, language: "de", text: "Save changes" });
  await findApproved(db, { ...scope, languages: ["de"], texts: ["Save"] });
  const [similar, same] = db.asked.map((asked) => db.plan(asked));
  assert.match(similar, /SEARCH b USING INDEX idx_translations_language_text \(language_id=\?\)/);
  assert.match(similar, /SEARCH e USING PRIMARY KEY \(owner_id=\? AND source_language=\? AND language=\?\)/);
  assert.match(same, /SEARCH b USING INDEX idx_translations_language_text \(language_id=\? AND text=\?\)/);
  assert.match(same, /SEARCH e USING PRIMARY KEY \(owner_id=\? AND source_language=\? AND language=\? AND source=\?\)/);
});
