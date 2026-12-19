// Translation writes (worker/core.ts) run in Node against SQLite, the engine under D1, through a
// small stand-in for the D1 binding. It lets another request act at a chosen moment: after a write
// read the database and before its batch runs. Needs no server; skipped where Node has no
// node:sqlite.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { writeCells } from "../worker/core.ts";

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
        const results = statements.map((s) => ({ results: [], meta: { changes: Number(db.prepare(s.sql).run(...s.params).changes) } }));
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
