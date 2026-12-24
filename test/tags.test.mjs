// Tags on strings, the filters by tag and by state, and exports of a part of the strings, against the test
// server. The last tests run in process (test/sqlite-d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { names, newProject, signUp } from "./strings-api.mjs";
import { NO_SQLITE, database, inProject } from "./sqlite-d1.mjs";

const owner = await signUp("tags");
const tagsOf = (rows) => Object.fromEntries(rows.map((k) => [k.key, k.tags]));
const problem = ({ status, body }) => [status, body.error?.code];

test("a string's tags are set with the string, in the spelling of their first use", async () => {
  const p = await newProject(owner, "tags-set");
  const made = await p.ok("POST", "/keys", { key: "title", tags: [" iOS ", "Release-1.0", "ios"] });
  assert.deepEqual(made.tags, ["iOS", "Release-1.0"]);
  assert.deepEqual((await p.ok("POST", "/keys", { key: "body", tags: ["IOS", "Địa điểm"] })).tags, ["iOS", "Địa điểm"]);
  assert.deepEqual((await p.ok("POST", "/keys", { key: "plain" })).tags, []);

  await p.ok("PATCH", "/keys/title", { tags: ["web", "ios"] });
  await p.ok("PATCH", "/keys/body", { description: "The text" });
  assert.deepEqual(tagsOf((await p.ok("GET", "/keys")).data), { body: ["iOS", "Địa điểm"], plain: [], title: ["iOS", "web"] });
  await p.ok("PATCH", "/keys/title", { tags: [] });
  assert.deepEqual(tagsOf((await p.ok("GET", "/keys")).data).title, []);

  await p.write({ "default/title": { en: "Pay {amount}", vi: "Trả tiền" }, "default/body": { en: "Pay {amount}", vi: "Trả" } });
  const inLists = { body: ["iOS", "Địa điểm"], plain: [], title: [] };
  assert.deepEqual(tagsOf((await p.ok("GET", "/translations?language=vi")).data), inLists);
  assert.deepEqual(tagsOf((await p.ok("GET", "/translations/matrix?languages=en,vi")).data), inLists);
  assert.deepEqual(tagsOf((await p.ok("GET", "/qa?language=vi")).data), { body: inLists.body, title: [] });
});

test("tags that could not be told apart in a filter, and too many of them, are refused", async () => {
  const p = await newProject(owner, "tags-refused");
  const refused = [["a,b"], ["a*"], [""], ["  "], ["-old"], ["x".repeat(61)], ["tab\there"], [7], "ios", Array.from({ length: 21 }, (_, i) => `t${i}`)];
  for (const tags of refused) {
    const res = await p.api("POST", "/keys", { key: "title", tags });
    assert.deepEqual([...problem(res), res.body.error.details.field], [400, "validation", "tags"], JSON.stringify(tags));
  }
  assert.equal((await p.api("POST", "/keys", { key: "title", tags: ["x".repeat(60)] })).status, 201);
  assert.match((await p.api("PATCH", "/keys/title", {})).body.error.message, /tags/);
});

test("the project's tags: how many strings have each, a new name for one, and one taken off all strings", async () => {
  const p = await newProject(owner, "tags-list");
  for (const [key, tags] of Object.entries({ a: ["ios", "Web"], b: ["ios"], c: ["web", "a/b c"], d: ["ios", "web"] })) await p.ok("POST", "/keys", { key, tags });
  const list = async () => (await p.ok("GET", "/tags")).data.map(({ tag, keys }) => `${tag} ${keys}`);
  assert.deepEqual(await list(), ["a/b c 1", "ios 3", "Web 3"]);

  assert.deepEqual(await p.ok("PATCH", "/tags/IOS", { tag: "iOS" }), { tag: "iOS", keys: 3 }, "another spelling");
  assert.deepEqual(await p.ok("PATCH", `/tags/${encodeURIComponent("a/b c")}`, { tag: "android" }), { tag: "android", keys: 1 });
  assert.deepEqual(await p.ok("PATCH", "/tags/ios", { tag: "WEB" }), { tag: "Web", keys: 4 }, "joins the other one");
  assert.deepEqual(await list(), ["android 1", "Web 4"]);
  assert.deepEqual(await p.ok("DELETE", "/tags/web"), { ok: true, keys: 4 });
  assert.deepEqual(await list(), ["android 1"]);

  assert.deepEqual(problem(await p.api("PATCH", "/tags/web", { tag: "x" })), [404, "not_found"]);
  assert.deepEqual(problem(await p.api("DELETE", "/tags/web")), [404, "not_found"]);
  assert.deepEqual(problem(await p.api("PATCH", "/tags/android", { tag: "a,b" })), [400, "validation"]);
});

test("the filter by tag: one of several, the start of a name, and without", async () => {
  const p = await newProject(owner, "tags-filter");
  const tags = { a: ["ios"], b: ["ios", "release-1"], c: ["RELEASE-2", "web"], d: ["web", "50%"], e: [] };
  for (const [key, own] of Object.entries(tags)) await p.ok("POST", "/keys", { key, tags: own });
  // every text has a finding, so the checks list all of them
  await p.write(Object.fromEntries(Object.keys(tags).map((key) => [`default/${key}`, { en: `${key} {n}`, vi: key }])));
  const filters = {
    ios: "ab",
    IOS: "ab",
    "ios,web": "abcd",
    "release-*": "bc",
    "release-*,-web": "b",
    "-ios": "cde",
    "-release-*": "ade",
    "-ios,-web": "e",
    "-*": "e",
    "*": "abcd",
    "50%": "d",
    "5_*": "",
    nothing: "",
  };
  for (const [tag, expected] of Object.entries(filters)) {
    const at = encodeURIComponent(tag);
    const found = {
      keys: names((await p.ok("GET", `/keys?tag=${at}`)).data),
      translations: names((await p.ok("GET", `/translations?language=vi&tag=${at}`)).data),
      matrix: names((await p.ok("GET", `/translations/matrix?languages=vi&tag=${at}`)).data),
      qa: names((await p.ok("GET", `/qa?language=vi&tag=${at}`)).data),
      export: Object.keys(await p.ok("GET", `/export?language=vi&format=flat-json&tag=${at}`)),
      catalog: Object.keys((await p.ok("GET", `/export?format=xcstrings&tag=${at}`)).strings),
      posted: Object.keys(JSON.parse((await p.ok("POST", "/export", { language: "vi", format: "flat-json", tag })).data)),
    };
    for (const [where, list] of Object.entries(found)) assert.equal(list.join(""), expected, `${where} with tag=${tag}`);
  }
  for (const bad of ["a*b", "--x", `${"x".repeat(61)}`]) assert.deepEqual(problem(await p.api("GET", `/keys?tag=${bad}`)), [400, "validation"], bad);
});

test("an import and a batch tag the strings that they create, and no others", async () => {
  const p = await newProject(owner, "tags-created");
  await p.ok("POST", "/keys", { key: "old", tags: ["kept"] });
  await p.ok("POST", "/import", { language: "en", format: "flat-json", data: { old: "Old", fresh: "Fresh" }, tags: ["sprint-1"] });
  await p.ok("PUT", "/translations/batch", {
    tags: ["Sprint-1", "batch"],
    items: ["old", "newer"].flatMap((key) => ["en", "vi"].map((language) => ({ key, language, text: key }))),
  });
  assert.deepEqual(tagsOf((await p.ok("GET", "/keys")).data), { fresh: ["sprint-1"], newer: ["batch", "sprint-1"], old: ["kept"] });
  const dry = await p.ok("POST", "/import", { language: "en", format: "flat-json", data: { more: "More" }, tags: ["dry"], dry_run: true });
  assert.deepEqual(dry.new_keys, ["more"]);
  assert.deepEqual((await p.ok("GET", "/tags")).data.map((t) => t.tag), ["batch", "kept", "sprint-1"]);
});

test("the matrix takes several states, and counts what fits", async () => {
  const p = await newProject(owner, "tags-states", ["vi", "ja"]);
  await p.write({ "default/a": { en: "A", vi: "A", ja: "A" }, "default/b": { en: "B", vi: "B" }, "default/c": { en: "C" }, "shop/d": { en: "D", vi: "D", ja: "D" } });
  for (const [key, namespace] of [["a", "default"], ["d", "shop"]]) {
    for (const language of ["vi", "ja"]) await p.ok("POST", "/translations/review", { key, namespace, language, action: "approve" });
  }
  const matrix = (query) => p.ok("GET", `/translations/matrix?languages=vi,ja&${query}`);
  assert.deepEqual(names((await matrix("state=reviewed")).data), ["a", "shop/d"]);
  assert.deepEqual(names((await matrix("state=reviewed,translated")).data), ["a", "b", "shop/d"]);
  assert.deepEqual(names((await matrix("state=untranslated,reviewed")).data), ["a", "b", "c", "shop/d"]);
  assert.deepEqual(names((await matrix("state=untranslated")).data), ["b", "c"]);

  const page = await matrix("state=reviewed,translated&count=1&limit=1");
  assert.deepEqual([page.data.length, page.total], [1, 3]);
  const next = await matrix(`state=reviewed,translated&count=1&limit=2&cursor=${page.next_cursor}`);
  assert.deepEqual([names(next.data), next.total, next.next_cursor], [["b", "shop/d"], 3, null], "the count is of all pages");
  assert.equal("total" in (await matrix("limit=1")), false);
  assert.deepEqual(problem(await p.api("GET", "/translations/matrix?languages=vi&state=reviewed,done")), [400, "validation"]);
  assert.deepEqual(names((await p.ok("GET", "/translations?language=vi&state=reviewed,untranslated")).data), ["a", "c", "shop/d"]);
});

test("exports of the approved texts, of a tag and of named strings, in every format", async () => {
  const p = await newProject(owner, "tags-export");
  await p.write({ "default/a": { en: "Apple", vi: "Táo" }, "default/b": { en: "Banana", vi: "Chuối" }, "shop/c": { en: "Cart", vi: "Giỏ" } });
  for (const key of ["a", "b"]) await p.ok("PATCH", `/keys/${key}`, { tags: ["fruit"] });
  for (const [key, namespace] of [["a", "default"], ["c", "shop"]]) await p.ok("POST", "/translations/review", { key, namespace, language: "vi", action: "approve" });
  const all = { Táo: "Apple", Chuối: "Banana", Giỏ: "Cart" };
  const wanted = {
    "state=reviewed": [{ state: "reviewed" }, ["Táo", "Giỏ"]],
    "state=reviewed,translated": [{ state: "reviewed,translated" }, ["Táo", "Chuối", "Giỏ"]],
    "tag=fruit&state=reviewed": [{ tag: "fruit", state: "reviewed" }, ["Táo"]],
    "tag=-fruit": [{ tag: "-fruit" }, ["Giỏ"]],
    "namespace=default&state=translated": [{ namespace: "default", state: "translated" }, ["Chuối"]],
  };
  for (const format of ["json", "flat-json", "csv", "po", "xliff", "android-xml", "ios-strings", "xcstrings", "arb"]) {
    for (const [query, [body, texts]] of Object.entries(wanted)) {
      const got = await p.ok("GET", `/export?language=vi&format=${format}&${query}`);
      const file = typeof got === "string" ? got : JSON.stringify(got);
      for (const text of Object.keys(all)) assert.equal(file.includes(text), texts.includes(text), `${format} ${query}: ${text}`);
      if (format === "xliff") for (const text of texts) assert.ok(file.includes(`<source>${all[text]}</source>`), "the source stands beside it whatever its state");
      const posted = await p.ok("POST", "/export", { language: "vi", format, ...body });
      assert.deepEqual([posted.format, posted.language, posted.namespace], [format, "vi", body.namespace ?? null]);
      const data = typeof got === "string" ? posted.data : JSON.parse(posted.data);
      assert.deepEqual(data, got, `${format} ${query}: POST answers the same file`);
    }
    const named = await p.ok("POST", "/export", { language: "vi", format, keys: [{ key: "b" }, { namespace: "shop", key: "c" }, { key: "gone" }] });
    for (const text of Object.keys(all)) assert.equal(named.data.includes(text), text !== "Táo", `${format} by name: ${text}`);
    if (!["xcstrings"].includes(format)) assert.equal(named.total_entries, 2, format);
  }
  const catalog = await p.ok("GET", "/export?format=xcstrings&state=reviewed");
  assert.deepEqual(Object.keys(catalog.strings.b.localizations), ["en"], "a catalog of all languages keeps the source of a string whose translation is not approved");

  assert.deepEqual(problem(await p.api("POST", "/export", { format: "json" })), [400, "validation"]);
  assert.deepEqual(problem(await p.api("POST", "/export", { format: "csv", language: "vi", data: "key,text" })), [400, "validation"]);
  assert.deepEqual(problem(await p.api("GET", "/export?language=vi&state=done")), [400, "validation"]);
  const many = Array.from({ length: 2001 }, (_, i) => ({ key: `k${i}` }));
  assert.deepEqual(problem(await p.api("POST", "/export", { format: "json", language: "vi", keys: many })), [400, "validation"]);
  assert.equal((await p.ok("POST", "/export", { format: "json", language: "vi", keys: many.slice(1) })).total_entries, 0);
});

test("pull with a filter leaves the strings of an app's file that it does not take", async () => {
  const p = await newProject(owner, "tags-app-file");
  await p.write({ "default/a": { en: "Apple", vi: "Táo" }, "default/b": { en: "Banana", vi: "Chuối" } });
  await p.ok("PATCH", "/keys/a", { tags: ["fruit"] });
  const data = '"b" = "Chuối cũ";\n';
  const file = await p.ok("POST", "/export", { language: "vi", format: "ios-strings", tag: "fruit", data });
  assert.ok(file.data.includes("Chuối cũ") && file.data.includes("Táo"), file.data);
});

// ---------- in process ----------

const { catalogRoutes } = NO_SQLITE ? {} : await import("../worker/routes/catalog.ts");
const { tagRoutes } = NO_SQLITE ? {} : await import("../worker/routes/tags.ts");

test("a project has at most 500 tags, and can go on using them", { skip: NO_SQLITE }, async () => {
  const db = database();
  const numbers = "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 498)";
  db.sqlite.exec(`${numbers} INSERT INTO keys (id, project_id, namespace, key) SELECT 'key-' || i, 'project-1', 'default', 'k' || i FROM n WHERE i BETWEEN 1 AND 25`);
  db.sqlite.exec(`${numbers}
    INSERT INTO key_tags (key_id, tag, project_id) SELECT 'key-' || (1 + i / 20), 'tag-' || i, 'project-1' FROM n`);
  const post = (key, tags) => inProject(catalogRoutes, db, null, "POST", "/keys", { key, tags });
  assert.equal((await post("a", ["tag-7", "last"])).status, 201);
  const refused = await post("b", ["tag-7", "one more"]);
  assert.deepEqual([refused.status, refused.body.error.code, refused.body.error.details], [409, "conflict", { tags: 500, limit: 500 }]);
  assert.equal((await post("b", ["TAG-7"])).status, 201);
  assert.equal((await inProject(tagRoutes, db, null, "GET", "/tags")).body.data.length, 500);
});

test("a key created, renamed or deleted by another request meanwhile: 409 or 404, and nothing changes", { skip: NO_SQLITE }, async () => {
  const db = database();
  const add = (sql, id, key) => sql.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)").run(id, key);
  db.meanwhile((sql) => add(sql, "theirs", "title"));
  assert.equal((await inProject(catalogRoutes, db, null, "POST", "/keys", { key: "title", tags: ["ios"] })).status, 409);
  add(db.sqlite, "mine", "body");
  db.meanwhile((sql) => add(sql, "third", "text"));
  assert.equal((await inProject(catalogRoutes, db, null, "PATCH", "/keys/body", { key: "text", tags: ["ios"] })).status, 409);
  db.meanwhile((sql) => sql.exec("DELETE FROM keys WHERE id = 'mine'"));
  assert.equal((await inProject(catalogRoutes, db, null, "PATCH", "/keys/body", { tags: ["ios"] })).status, 404);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM key_tags").get().n, 0);
});
