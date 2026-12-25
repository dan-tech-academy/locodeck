// The trash (worker/deletion.ts, worker/routes/trash.ts): strings go there with everything they have, come
// back with all of it, and are deleted for good. The first tests run against the test server, the others,
// which look at what is stored and at two requests at once, in process (test/sqlite-d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { Hono } from "hono";
import { BASE, call, names, newProject, signUp } from "./strings-api.mjs";
import { BILLING, MIGRATIONS, NO_SQLITE, database, inProject, mounted } from "./sqlite-d1.mjs";

const owner = await signUp("trash");
const problem = ({ status, body }) => [status, body.error?.code];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("a deleted string is nowhere but in the trash, and comes back with everything it had", async () => {
  const p = await newProject(owner, "trash-round", ["vi", "ja"]);
  await p.ok("POST", "/keys", { key: "checkout.title", description: "On the last page", tags: ["shop", "release-1"] });
  for (const text of ["Trả", "Trả tiền"]) await p.ok("PUT", "/translations", { key: "checkout.title", language: "vi", text });
  await p.ok("PUT", "/translations", { key: "checkout.title", language: "en", text: "Pay" });
  await p.ok("POST", "/translations/review", { key: "checkout.title", language: "vi", action: "approve" });
  const picture = await fetch(`${BASE}/v1/projects/${p.slug}/keys/checkout.title/screenshots?filename=page.png`, {
    method: "POST",
    headers: { authorization: `Bearer ${owner.token}`, "content-type": "image/png" },
    body: PNG,
  });
  assert.equal(picture.status, 201);
  const everything = async () => ({
    key: (await p.ok("GET", "/keys")).data,
    matrix: (await p.ok("GET", "/translations/matrix?languages=en,vi,ja")).data,
    vi: (await p.ok("GET", "/translations/history?key=checkout.title&language=vi")).data,
    en: (await p.ok("GET", "/translations/history?key=checkout.title&language=en")).data,
    screenshots: (await p.ok("GET", "/keys/checkout.title/screenshots")).data,
    stats: await p.ok("GET", "/stats"),
  });
  const before = await everything();
  assert.equal(before.vi.length, 3);

  const { operation } = await p.ok("DELETE", "/keys/checkout.title");
  assert.equal(typeof operation, "string");
  assert.deepEqual((await p.ok("GET", "/keys")).data, []);
  assert.deepEqual((await p.ok("GET", "/tags")).data, []);
  assert.equal((await p.ok("GET", "/stats")).total_keys, 0);
  assert.deepEqual(await p.ok("GET", "/export?language=vi&format=flat-json"), {});
  assert.equal((await p.api("GET", "/translations/history?key=checkout.title&language=vi")).status, 404);

  const { data, total, next_cursor } = await p.ok("GET", "/trash");
  assert.deepEqual([total, next_cursor], [1, null]);
  const [{ id, deleted_at, deletes_at, ...listed }] = data;
  assert.deepEqual(listed, {
    namespace: "default",
    key: "checkout.title",
    description: "On the last page",
    tags: ["release-1", "shop"],
    base_text: "Pay",
    languages: ["en", "vi"],
    by: { type: "user", name: "trash" },
  });
  assert.equal(id, before.key[0].id);
  assert.equal(Date.parse(deletes_at) - Date.parse(deleted_at), 30 * 86_400_000);

  assert.deepEqual(await p.ok("POST", "/trash/restore", { ids: [id, "gone"] }), {
    restored: [{ id, namespace: "default", key: "checkout.title" }],
    missing: ["gone"],
  });
  assert.deepEqual(await everything(), before);
  const image = await fetch(`${BASE}/v1/projects/${p.slug}/screenshots/${before.screenshots[0].id}`, { headers: { authorization: `Bearer ${owner.token}` } });
  assert.deepEqual([image.status, Buffer.from(await image.arrayBuffer()).equals(PNG)], [200, true], "the picture was kept");
  assert.equal((await p.ok("GET", "/trash")).total, 0);
});

test("the trash by page and by search, and whose names a key learns", async () => {
  const p = await newProject(owner, "trash-list");
  await p.write(Object.fromEntries(["a", "b", "c", "d"].map((key) => [`default/${key}`, { en: `Text ${key}`, vi: key === "c" ? "ĐƯỜNG" : "" }])));
  const reader = await p.key("read,write");
  await p.ok("DELETE", "/keys/a", undefined, reader);
  for (const key of ["b", "c", "d"]) await p.ok("DELETE", `/keys/${key}`);
  const pages = [];
  let cursor = null;
  do {
    const page = await p.ok("GET", `/trash?limit=3${cursor ? `&cursor=${cursor}` : ""}`);
    assert.equal(page.total, 4);
    pages.push(page.data.map((k) => k.key));
    cursor = page.next_cursor;
  } while (cursor);
  assert.deepEqual(pages, [["d", "c", "b"], ["a"]], "the last deleted first");
  const search = async (text) => names((await p.ok("GET", `/trash?search=${encodeURIComponent(text)}`)).data);
  assert.deepEqual([await search("đường"), await search("text B"), await search("D"), await search("%")], [["c"], ["b"], ["d"], []]);
  const by = async (as) => (await p.ok("GET", "/trash", undefined, as)).data.map((k) => k.by);
  assert.deepEqual(await by(), [...Array(3).fill({ type: "user", name: "trash" }), { type: "api_key", name: null }]);
  assert.deepEqual(await by(reader), [...Array(3).fill({ type: "user", name: null }), { type: "api_key", name: null }]);
  // a key that only reads may stand in a public page: its visitors see the strings, not what was deleted or who did what
  const visitor = await p.key("read");
  await p.ok("GET", "/keys", undefined, visitor);
  for (const path of ["/trash", "/operations"]) {
    const refused = await p.api("GET", path, undefined, visitor);
    assert.deepEqual([refused.status, refused.body.error.code], [403, "forbidden"], path);
    await p.ok("GET", path, undefined, await p.key("read,translate"));
  }
});

test("a string whose name is taken comes back under the next free one, or under the one that was chosen", async () => {
  const p = await newProject(owner, "trash-names");
  const trashed = async (key, text) => {
    await p.write({ [`default/${key}`]: { en: text } });
    await p.ok("DELETE", `/keys/${key}`);
    return (await p.ok("GET", "/trash")).data[0].id;
  };
  const [first, second, third] = [await trashed("title", "One"), await trashed("title", "Two"), await trashed("title", "Three")];
  await p.write({ "default/title_2": { en: "Taken" } });
  assert.deepEqual((await p.ok("POST", "/trash/restore", { ids: [first, second] })).restored, [
    { id: first, namespace: "default", key: "title" },
    { id: second, namespace: "default", key: "title_3", renamed_from: "title" },
  ]);
  assert.deepEqual(problem(await p.api("POST", "/trash/restore", { ids: [third], key: "title_2" })), [409, "conflict"]);
  assert.deepEqual((await p.ok("POST", "/trash/restore", { ids: [third], key: "heading", namespace: "shop" })).restored, [
    { id: third, namespace: "shop", key: "heading", renamed_from: "title" },
  ]);
  assert.deepEqual(await p.ok("GET", "/export?language=en&format=flat-json"), { heading: "Three", title: "One", title_2: "Taken", title_3: "Two" });

  // the longest names keep room for the number
  const long = "x".repeat(500);
  const ids = [await trashed(long, "One"), await trashed(long, "Two")];
  assert.deepEqual((await p.ok("POST", "/trash/restore", { ids })).restored.map((k) => k.key), [long, `${"x".repeat(495)}_2`]);

  assert.deepEqual(problem(await p.api("POST", "/trash/restore", { ids: ["a", "b"], key: "x" })), [400, "validation"]);
  assert.deepEqual(problem(await p.api("POST", "/trash/restore", { ids: [] })), [400, "validation"]);
  assert.deepEqual(problem(await p.api("POST", "/trash/restore", {})), [400, "validation"]);
  assert.deepEqual(problem(await p.api("POST", "/trash/restore", { ids: Array.from({ length: 501 }, String) })), [400, "validation"]);
});

test("deleting for good: named strings, the whole trash, and a project with it", async () => {
  const p = await newProject(owner, "trash-empty");
  await p.write(Object.fromEntries(["a", "b", "c"].map((key) => [`default/${key}`, { en: key }])));
  await p.ok("DELETE", "/keys", { keys: ["a", "b", "c"] });
  const [first] = (await p.ok("GET", "/trash")).data;
  const other = await newProject(owner, "trash-empty-other");
  assert.deepEqual(await other.ok("DELETE", "/trash", { ids: [first.id] }), { deleted: 0 }, "of another project");
  assert.deepEqual(await other.ok("POST", "/trash/restore", { ids: [first.id] }), { restored: [], missing: [first.id] });
  for (const body of [{}, { all: false }, { all: true, ids: [first.id] }, { ids: "a" }]) {
    assert.deepEqual(problem(await p.api("DELETE", "/trash", body)), [400, "validation"], JSON.stringify(body));
  }
  assert.deepEqual(await p.ok("DELETE", "/trash", { ids: [first.id] }), { deleted: 1 });
  assert.equal((await p.ok("GET", "/trash")).total, 2);
  // a filter that is passed over would not keep the others
  for (const more of [{ search: "pay" }, { namespace: "shop" }, { dry_run: true }]) {
    const { status, body } = await p.api("DELETE", "/trash", { all: true, ...more });
    assert.deepEqual([status, body.error.code, body.error.details.field], [400, "validation", Object.keys(more)[0]]);
  }
  assert.deepEqual(await p.ok("DELETE", "/trash", { all: true }), { deleted: 2 });
  assert.deepEqual(await p.ok("GET", "/trash"), { data: [], total: 0, next_cursor: null });

  await p.write({ "default/d": { en: "d" } });
  await p.ok("DELETE", "/keys/d");
  assert.equal((await call(owner.token, "DELETE", `/v1/projects/${p.slug}`)).status, 200);
  assert.equal((await p.api("GET", "/trash")).status, 404);
});

test("a language that is deleted goes out of the trash too", async () => {
  const p = await newProject(owner, "trash-language", ["vi", "ja"]);
  await p.write({ "default/a": { en: "A", vi: "Á", ja: "あ" } });
  await p.ok("DELETE", "/keys/a");
  await p.ok("DELETE", "/languages/vi");
  await p.ok("POST", "/languages", { tag: "vi" });
  const [row] = (await p.ok("GET", "/trash")).data;
  assert.deepEqual(row.languages, ["en", "ja"]);
  await p.ok("POST", "/trash/restore", { ids: [row.id] });
  const [back] = (await p.ok("GET", "/translations/matrix?languages=en,vi,ja")).data;
  assert.deepEqual([back.translations.en.text, back.translations.vi, back.translations.ja.text], ["A", null, "あ"]);
});

// ---------- in process ----------

const { bulkRoutes } = NO_SQLITE ? {} : await import("../worker/routes/bulk.ts");
const { catalogRoutes } = NO_SQLITE ? {} : await import("../worker/routes/catalog.ts");
const { trashRoutes } = NO_SQLITE ? {} : await import("../worker/routes/trash.ts");
const { deleteNotedImages, deleteProjects, forgetFormerNames, namesOutOfUse, purgeTrash } = NO_SQLITE ? {} : await import("../worker/deletion.ts");
const { deleteAccountHandler } = NO_SQLITE ? {} : await import("../worker/account.ts");
const { hashPassword } = NO_SQLITE ? {} : await import("../worker/auth.ts");
const { countWords, recountWords } = NO_SQLITE ? {} : await import("../worker/plans.ts");

const send = (db, routes, method, path, body, vars = {}) => inProject(routes, db, null, method, path, body, { vars });
const ok = async (...args) => {
  const res = await send(...args);
  assert.ok(res.status < 300, JSON.stringify(res.body));
  return res.body;
};
const rows = (db, sql) => db.sqlite.prepare(sql).all().map((row) => ({ ...row }));
const LIVE = ["keys", "key_tags", "translations", "translation_history", "screenshots"];
const TRASH = ["trashed_keys", "trashed_translations", "trashed_history", "trashed_screenshots"];
// what is kept of the checks of a string, wherever the string is
const NOTES = ["ignored_findings", "readings"];
const counts = (db, tables) => Object.fromEntries(tables.map((t) => [t, db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
const everything = (db) => Object.fromEntries(LIVE.map((t) => [t, rows(db, `SELECT * FROM ${t} ORDER BY ${t === "translation_history" ? "rowid" : t === "key_tags" ? "key_id, tag" : "id"}`)]));

// Three strings with every field set to a value of its own.
function full() {
  const db = database();
  ["a", "b", "c"].forEach((key, i) => {
    const run = (sql, ...params) => db.sqlite.prepare(sql).run(...params);
    run("INSERT INTO keys (id, project_id, namespace, key, description, max_length, created_at) VALUES (?, 'project-1', ?, ?, ?, ?, ?)", `key-${key}`, `ns-${i}`, key, `About ${key}`, 40 + i, `2026-01-0${i + 1}T00:00:00.000Z`);
    for (const tag of [`tag-${key}`, "Shared"]) run("INSERT INTO key_tags (key_id, tag, project_id) VALUES (?, ?, 'project-1')", `key-${key}`, tag);
    ["en", "vi"].forEach((tag, j) => {
      run("INSERT INTO translations (id, key_id, language_id, text, state, mt, updated_at, words) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", `${tag}-${key}`, `key-${key}`, `lang-${tag}`, `${tag} text of ${key}`, j ? "reviewed" : "translated", j, `2026-02-0${i + 1}T00:00:0${j}.000Z`, 4);
      // written in another order than their ids and dates say
      for (const n of [3, 1, 2]) {
        run(
          `INSERT INTO translation_history (id, translation_id, old_text, new_text, actor_type, actor_id, actor_name, created_at, operation_id, old_state, old_mt, old_words, context)
           VALUES (?, ?, ?, ?, 'oauth_app', ?, ?, ?, ?, ?, ?, ?, ?)`,
          `h${n}-${tag}-${key}`, `${tag}-${key}`, n === 3 ? null : `old ${n}`, `new ${n}`, `app-${n}`, `App ${n}`, `2026-02-0${i + 1}T00:00:00.000Z`, n === 1 ? null : `op-${n}`, "translated", n % 2, n, `{"near":["${key}-${n}"]}`);
      }
      run("INSERT INTO ignored_findings (key_id, language_id, code, detail) VALUES (?, ?, 'repeated_word', ?)", `key-${key}`, `lang-${tag}`, `"${key}" stands twice`);
      run("INSERT INTO readings (key_id, language_id, text_hash, mistakes, read_at) VALUES (?, ?, 'hash', '[]', '2026-02-05T00:00:00.000Z')", `key-${key}`, `lang-${tag}`);
    });
    run("INSERT INTO screenshots (id, project_id, key_id, filename, content_type, size, seen, seen_at, seen_tries, created_at) VALUES (?, 'project-1', ?, ?, 'image/png', ?, ?, ?, ?, ?)", `shot-${key}`, `key-${key}`, `${key}.png`, 100 + i, `The button ${key}`, `2026-04-0${i + 1}T00:00:00.000Z`, i + 1, `2026-03-0${i + 1}T00:00:00.000Z`);
  });
  return db;
}
const FILTERED = { action: "delete", filter: {} };
const ALL_IDS = ["key-a", "key-b", "key-c"];

test("every field of a string comes back as it was, also the order of its history", { skip: NO_SQLITE }, async () => {
  const db = full();
  const before = everything(db);
  for (const table of LIVE) {
    for (const row of before[table]) {
      const unset = Object.entries(row).filter(([column, value]) => value === null && !["old_text", "operation_id"].includes(column));
      assert.deepEqual(unset, [], `${table} has a value in every column, so that this test sees each`);
    }
  }
  await ok(db, bulkRoutes, "POST", "/bulk", FILTERED);
  assert.deepEqual(counts(db, LIVE), { keys: 0, key_tags: 0, translations: 0, translation_history: 0, screenshots: 0 });
  assert.deepEqual(counts(db, TRASH), { trashed_keys: 3, trashed_translations: 6, trashed_history: 18, trashed_screenshots: 3 });
  assert.deepEqual(counts(db, NOTES), { ignored_findings: 6, readings: 6 });
  await ok(db, trashRoutes, "POST", "/trash/restore", { ids: [...ALL_IDS].reverse() });
  assert.deepEqual(counts(db, NOTES), { ignored_findings: 6, readings: 6 });
  assert.deepEqual(everything(db), before);
  assert.deepEqual(counts(db, TRASH), { trashed_keys: 0, trashed_translations: 0, trashed_history: 0, trashed_screenshots: 0 });
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM deleted_images").get().n, 0, "no picture was given up");
});

test("pictures stay in storage while their string is in the trash, and go when it is deleted for good", { skip: NO_SQLITE }, async () => {
  const db = full();
  const images = new Set(["a", "b", "c"].map((k) => `project-1/key-${k}/shot-${k}`));
  const SCREENSHOTS = { delete: async (names) => names.forEach((name) => images.delete(name)) };
  const vars = { SCREENSHOTS };
  await ok(db, bulkRoutes, "POST", "/bulk", FILTERED, vars);
  await deleteNotedImages({ DB: db, SCREENSHOTS });
  assert.equal(images.size, 3);
  assert.deepEqual(await ok(db, trashRoutes, "DELETE", "/trash", { ids: ["key-a"] }, vars), { deleted: 1 });
  assert.deepEqual([...images], ["project-1/key-b/shot-b", "project-1/key-c/shot-c"]);

  // the hourly job, 30 days after
  const day = 86_400_000;
  db.sqlite.prepare("UPDATE trashed_keys SET deleted_at = ? WHERE id = 'key-b'").run(new Date(Date.now() - 30 * day - 1000).toISOString());
  assert.deepEqual((await ok(db, trashRoutes, "GET", "/trash")).data.map((k) => k.id), ["key-c"]);
  assert.deepEqual((await ok(db, trashRoutes, "POST", "/trash/restore", { ids: ["key-b"] })).missing, ["key-b"], "too late");
  assert.equal(await purgeTrash(db), 1);
  await deleteNotedImages({ DB: db, SCREENSHOTS });
  assert.deepEqual([...images], ["project-1/key-c/shot-c"]);
  assert.deepEqual(counts(db, TRASH), { trashed_keys: 1, trashed_translations: 2, trashed_history: 6, trashed_screenshots: 1 });

  await ok(db, bulkRoutes, "POST", "/bulk", { action: "delete", filter: {} }, vars);
  await db.batch(deleteProjects(db, { ownerId: "user-1" }));
  await deleteNotedImages({ DB: db, SCREENSHOTS });
  assert.equal(images.size, 0);
  assert.deepEqual(counts(db, [...TRASH, "operations", "operation_steps", "key_tags", "projects"]), Object.fromEntries([...TRASH, "operations", "operation_steps", "key_tags", "projects"].map((t) => [t, 0])));
});

test("what is kept of the checks goes with the string, the language, the project and the account", { skip: NO_SQLITE }, async () => {
  const db = full();
  const left = () => NOTES.map((table) => rows(db, `SELECT key_id || ' ' || language_id AS place FROM ${table} ORDER BY 1`).map(({ place }) => place));
  const both = (...places) => [places, places];
  await ok(db, bulkRoutes, "POST", "/bulk", { action: "delete", filter: { namespace: "ns-0" } });
  await ok(db, trashRoutes, "DELETE", "/trash", { ids: ["key-a"] });
  assert.deepEqual(left(), both("key-b lang-en", "key-b lang-vi", "key-c lang-en", "key-c lang-vi"));

  // of a string that is there, and of one in the trash
  await ok(db, bulkRoutes, "POST", "/bulk", { action: "delete", filter: { namespace: "ns-1" } });
  await ok(db, catalogRoutes, "DELETE", "/languages/vi");
  assert.deepEqual(left(), both("key-b lang-en", "key-c lang-en"));
  await db.batch(deleteProjects(db, { ownerId: "user-1" }));
  assert.deepEqual(left(), both());

  const account = full();
  account.sqlite.exec(`INSERT INTO users (id, email, name, password_hash) VALUES ('user-2', 'other@example.com', 'Other', 'x');
    INSERT INTO memory_entries (id, owner_id, source_language, language, source, text, file_name, updated_at)
    VALUES ('mine', 'user-1', 'en', 'vi', 'Save', 'Lưu', 'old.tmx', '2026-01-01'), ('theirs', 'user-2', 'en', 'vi', 'Save', 'Lưu', 'old.tmx', '2026-01-01')`);
  account.sqlite.prepare("UPDATE users SET password_hash = ? WHERE id = 'user-1'").run(await hashPassword("a long password"));
  const gone = await mounted("/", new Hono().delete("/account", deleteAccountHandler)).request(
    "/account",
    { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "a long password" }) },
    { DB: account },
    { waitUntil() {}, passThroughOnException() {} },
  );
  assert.equal(gone.status, 200, await gone.text());
  assert.deepEqual(counts(account, [...NOTES, "users", "projects"]), { ignored_findings: 0, readings: 0, users: 1, projects: 0 });
  assert.deepEqual(rows(account, "SELECT id FROM memory_entries"), [{ id: "theirs" }]);
});

test("projects that exist fill from the memory where they had automatic translation on, and share their texts", { skip: NO_SQLITE }, () => {
  const db = database(undefined, { before: "0020" });
  db.sqlite.exec("UPDATE projects SET auto_mt = 1; INSERT INTO projects (id, slug, name, owner_id, auto_mt) VALUES ('project-2', 'off', 'Off', 'user-1', 0)");
  const [file] = readdirSync(MIGRATIONS).filter((name) => name.startsWith("0020"));
  db.sqlite.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  // as the version before it writes a new project
  db.sqlite.exec("INSERT INTO projects (id, slug, name, owner_id) VALUES ('project-3', 'new', 'New', 'user-1')");
  assert.deepEqual(rows(db, "SELECT slug, memory_fill, shares_memory, checks FROM projects ORDER BY id"), [
    { slug: "core", memory_fill: 1, shares_memory: 1, checks: "{}" },
    { slug: "off", memory_fill: 0, shares_memory: 1, checks: "{}" },
    { slug: "new", memory_fill: 1, shares_memory: 1, checks: "{}" },
  ]);
  assert.deepEqual(rows(db, "SELECT tag, note, checks FROM languages ORDER BY tag"), [
    { tag: "en", note: "", checks: "{}" },
    { tag: "vi", note: "", checks: "{}" },
  ]);
});

test("a big trash is emptied at once for whoever looks, and the hourly job does the rest", { skip: NO_SQLITE }, async () => {
  const db = database();
  db.sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 8000)
    INSERT INTO trashed_keys (id, project_id, namespace, key, created_at, deleted_at, actor_type)
    SELECT 'k' || i, 'project-1', 'default', 'k' || i, '2026-01-01', '${new Date().toISOString()}', 'user' FROM n`);
  assert.deepEqual(await ok(db, trashRoutes, "DELETE", "/trash", { all: true }), { deleted: 8000 });
  assert.equal((await ok(db, trashRoutes, "GET", "/trash")).total, 0);
  assert.equal(counts(db, TRASH).trashed_keys, 6000);
  assert.deepEqual((await ok(db, trashRoutes, "POST", "/trash/restore", { ids: ["k8000"] })).restored, []);
  assert.deepEqual([await purgeTrash(db), await purgeTrash(db), await purgeTrash(db), await purgeTrash(db)], [2000, 2000, 2000, 0]);
  // their names are known for as long as they would have been in the trash
  assert.equal((await namesOutOfUse(db, "project-1", null)).length, 8000);
  await forgetFormerNames(db);
  assert.equal((await namesOutOfUse(db, "project-1", "default")).length, 8000);
  await forgetFormerNames(db, Date.now() + 31 * 86_400_000);
  assert.equal((await namesOutOfUse(db, "project-1", null)).length, 0);
});

test("undoing a deletion ends when the trash was emptied since, and brings back what was deleted after that", { skip: NO_SQLITE }, async () => {
  const db = database();
  const add = (n, name) =>
    db.sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})
      INSERT INTO keys (id, project_id, namespace, key) SELECT '${name}' || i, 'project-1', 'default', '${name}' || i FROM n`);
  const clear = async (operation) => {
    let cursor = null;
    do {
      const answer = await ok(db, bulkRoutes, "POST", "/bulk", { action: "delete", filter: {}, cursor, operation });
      ({ operation, next_cursor: cursor } = answer);
    } while (cursor);
    return operation;
  };
  add(3000, "a");
  const operation = await clear();
  assert.deepEqual(await ok(db, trashRoutes, "DELETE", "/trash", { all: true }), { deleted: 3000 });
  assert.equal(counts(db, TRASH).trashed_keys, 1000, "for the hourly job");
  add(10, "z");
  assert.equal(await clear(operation), operation);
  assert.deepEqual(await ok(db, bulkRoutes, "POST", `/operations/${operation}/undo`, {}), { undone: 10, kept: 0, next_cursor: null });
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM keys").get().n, 10);
});

test("two requests at once: a name that is taken meanwhile, the same string restored twice, or gone", { skip: NO_SQLITE }, async () => {
  const db = full();
  await ok(db, bulkRoutes, "POST", "/bulk", FILTERED);
  db.meanwhile((sql) => sql.exec("INSERT INTO keys (id, project_id, namespace, key) VALUES ('new', 'project-1', 'ns-0', 'a')"));
  assert.deepEqual((await ok(db, trashRoutes, "POST", "/trash/restore", { ids: ["key-a"] })).restored, [
    { id: "key-a", namespace: "ns-0", key: "a_2", renamed_from: "a" },
  ]);
  db.meanwhile((sql) => sql.exec("INSERT INTO keys (id, project_id, namespace, key) VALUES ('newer', 'project-1', 'x', 'y')"));
  const chosen = await send(db, trashRoutes, "POST", "/trash/restore", { ids: ["key-b"], namespace: "x", key: "y" });
  assert.deepEqual([chosen.status, chosen.body.error.code], [409, "conflict"]);

  const both = await Promise.all([1, 2].map(() => ok(db, trashRoutes, "POST", "/trash/restore", { ids: ["key-b", "key-c"] })));
  assert.deepEqual(both.map((r) => r.restored.length).sort(), [0, 2]);
  assert.deepEqual(both.map((r) => r.missing.length).sort(), [0, 2]);
  assert.deepEqual(counts(db, LIVE), { keys: 5, key_tags: 6, translations: 6, translation_history: 18, screenshots: 3 });

  const deletions = await Promise.all([1, 2].map(() => send(db, catalogRoutes, "DELETE", "/keys/b?namespace=ns-1")));
  assert.deepEqual(deletions.map((r) => r.status).sort(), [200, 404]);
  assert.equal(counts(db, TRASH).trashed_keys, 1);
});

test("words: the trash does not count, restoring counts again within the plan, and undo is never refused", { skip: NO_SQLITE }, async () => {
  const db = full();
  db.sqlite.exec("UPDATE translations SET words = NULL WHERE id = 'en-c'");
  db.sqlite.exec("INSERT INTO account_plans (user_id, words_used) VALUES ('user-1', 20)");
  const total = () => db.sqlite.prepare("SELECT words_used FROM account_plans").get().words_used;
  // the hourly recount finds what the running total says
  const agree = async (expected, what) => {
    assert.equal(total(), expected, what);
    await recountWords(db);
    assert.equal(total(), expected, `${what}: recounted`);
  };
  const act = (routes, method, path, body) => send(db, routes, method, path, body, BILLING);
  const good = async (...args) => {
    const res = await act(...args);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  await agree(20, "one text is not counted yet");
  const { operation } = await good(bulkRoutes, "POST", "/bulk", FILTERED);
  await agree(0, "all in the trash");

  await good(trashRoutes, "POST", "/trash/restore", { ids: ["key-a"] });
  await agree(8, "one string came back");
  await good(trashRoutes, "POST", "/trash/restore", { ids: ["key-c"] });
  await agree(16, "a text without a count got one");
  await good(catalogRoutes, "DELETE", "/keys/c?namespace=ns-2");

  // Free has 20,000 words
  const others = (words) => db.sqlite.exec(`INSERT OR REPLACE INTO projects (id, slug, name, owner_id) VALUES ('p2', 'p2', 'P2', 'user-1');
    INSERT OR REPLACE INTO languages (id, project_id, tag, name, is_base) VALUES ('l2', 'p2', 'en', 'English', 1);
    INSERT OR REPLACE INTO keys (id, project_id, namespace, key) VALUES ('k2', 'p2', 'default', 'k');
    INSERT OR REPLACE INTO translations (id, key_id, language_id, text, words) VALUES ('t2', 'k2', 'l2', 'x', ${words}); UPDATE account_plans SET words_used = ${words} + 8`);
  others(19_990);
  const refused = await act(trashRoutes, "POST", "/trash/restore", { ids: ["key-b", "key-c"] });
  assert.deepEqual([refused.status, refused.body.error.code], [402, "plan_limit"]);
  assert.deepEqual([refused.body.error.details.used, refused.body.error.details.needed], [19_998, 16]);
  await agree(19_998, "nothing was restored");
  assert.equal(counts(db, TRASH).trashed_keys, 2);
  await good(bulkRoutes, "POST", `/operations/${operation}/undo`, {});
  await agree(20_006, "taking a deletion back is not refused");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM keys WHERE project_id = 'project-1'").get().n, 2, "c was deleted again by another action");
});

test("words: copying, clearing, filling and undoing keep the total right", { skip: NO_SQLITE }, async () => {
  const db = database();
  const run = (sql, ...params) => db.sqlite.prepare(sql).run(...params);
  const texts = { a: ["one two three", "một"], b: ["four five", ""], c: ["six", null], d: ["seven eight", "bảy tám chín"] };
  let used = 0;
  for (const [key, [en, vi]] of Object.entries(texts)) {
    run("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)", key, key);
    for (const [tag, text] of [["en", en], ["vi", vi]]) {
      if (text === null) continue;
      // one text of each language was never counted
      const words = key === "d" ? null : countWords(text, tag);
      run("INSERT INTO translations (id, key_id, language_id, text, state, words) VALUES (?, ?, ?, ?, ?, ?)", `${tag}-${key}`, key, `lang-${tag}`, text, text ? "translated" : "untranslated", words);
      used += words ?? 0;
    }
  }
  run("INSERT INTO account_plans (user_id, words_used) VALUES ('user-1', ?)", used);
  const total = () => db.sqlite.prepare("SELECT words_used FROM account_plans").get().words_used;
  const agree = async (what) => {
    const running = total();
    await recountWords(db);
    assert.equal(running, total(), what);
  };
  const act = async (path, body) => {
    const res = await send(db, bulkRoutes, "POST", path, body, BILLING);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  const steps = [
    { action: "copy", from: "en", languages: ["vi"], only_missing: true, filter: {} },
    { action: "copy", from: "en", languages: ["vi"], filter: {} },
    { action: "clear", languages: ["vi"], filter: {} },
    { action: "approve", languages: ["en"], filter: {} },
    { action: "clear", languages: ["en", "vi"], filter: {} },
    { action: "delete", filter: {} },
  ];
  const done = [];
  const before = total();
  for (const step of steps) {
    done.push((await act("/bulk", step)).operation);
    await agree(`after ${step.action}`);
  }
  assert.equal(total(), 0);
  for (const operation of done.reverse()) {
    if (operation) await act(`/operations/${operation}/undo`, {});
    await agree("after an undo");
  }
  // the texts that had no count have one now
  assert.equal(total(), before + countWords(texts.d[0], "en") + countWords(texts.d[1], "vi"));

  run("UPDATE account_plans SET words_used = 19999");
  const refused = await send(db, bulkRoutes, "POST", "/bulk", { action: "copy", from: "en", languages: ["vi"], filter: {} }, BILLING);
  assert.deepEqual([refused.status, refused.body.error.code], [402, "plan_limit"]);
  assert.equal(db.sqlite.prepare("SELECT text FROM translations WHERE id = 'vi-a'").get().text, "một", "nothing was copied");
  assert.equal((await act("/bulk", { action: "clear", languages: ["vi"], filter: {} })).changed, 2, "shortening is never refused");
});
