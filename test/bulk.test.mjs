// Actions on many strings (worker/routes/bulk.ts), and taking them back, against the test server. The
// tests of two requests at once, and of what is stored, run in process (test/sqlite-d1.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { call, names, newProject, signUp } from "./strings-api.mjs";
import { NO_SQLITE, database, inProject, model } from "./sqlite-d1.mjs";

const owner = await signUp("bulk");
const problem = ({ status, body }) => [status, body.error?.code];
const list = (...keys) => keys.map((name) => (name.includes("/") ? { namespace: name.split("/")[0], key: name.split("/")[1] } : { key: name }));

// Every string with its tags and its cells: "text state", with a star for a text of the AI.
async function strings(p, languages = "en,vi,ja") {
  const { data } = await p.ok("GET", `/translations/matrix?languages=${languages}&limit=200`);
  const cell = (t) => (t ? `${t.text} ${t.state}${t.mt ? "*" : ""}` : null);
  return Object.fromEntries(
    data.map((k) => [names([k])[0], { tags: k.tags, ...Object.fromEntries(Object.entries(k.translations).map(([tag, t]) => [tag, cell(t)])) }]),
  );
}
const undo = (p, operation, body = {}, as) => p.api("POST", `/operations/${operation}/undo`, body, as);

async function shop(name) {
  const p = await newProject(owner, name, ["vi", "ja"]);
  await p.write({
    "default/a": { en: "Apple", vi: "Táo", ja: "りんご" },
    "default/b": { en: "Banana", vi: "Chuối" },
    "default/c": { en: "Cherry" },
    "shop/a": { en: "Cart", vi: "Giỏ" },
    "shop/d": { en: "", vi: "Đường" },
  });
  return p;
}

test("approve and send back: only texts in that state change, and undo puts the states back", async () => {
  const p = await shop("bulk-approve");
  const before = await strings(p);
  const approved = await p.ok("POST", "/bulk", { action: "approve", languages: ["VI", "ja"], keys: list("a", "b", "c", "gone") });
  assert.deepEqual(
    { ...approved, operation: typeof approved.operation, undo_until: Date.parse(approved.undo_until) - Date.now() > 86_000_000 },
    {
      action: "approve",
      operation: "string",
      matched: 3,
      changed: 3,
      changed_keys: 2,
      skipped: [{ namespace: "default", key: "gone", reason: "not_found" }],
      next_cursor: null,
      undo_until: true,
    },
  );
  const after = await strings(p);
  assert.deepEqual([after.a.vi, after.a.ja, after.b.vi, after.b.ja, after.c.vi, after["shop/a"].vi], ["Táo reviewed", "りんご reviewed", "Chuối reviewed", null, null, "Giỏ translated"]);

  const back = await p.ok("POST", "/bulk", { action: "unapprove", languages: ["vi"], filter: {} });
  assert.deepEqual([back.matched, back.changed], [5, 2]);
  // a cursor that no answer gave would skip what it passes over, and close the operation
  assert.deepEqual(problem(await p.api("POST", `/operations/${back.operation}/undo`, { cursor: "999999" })), [400, "validation"]);
  assert.deepEqual(await p.ok("POST", `/operations/${back.operation}/undo`, {}), { undone: 2, kept: 0, next_cursor: null });
  assert.deepEqual(await strings(p), after);
  // the entry of the action before it is no change of somebody else's
  assert.deepEqual(await p.ok("POST", `/operations/${approved.operation}/undo`, {}), { undone: 3, kept: 0, next_cursor: null });
  assert.deepEqual(await strings(p), before);

  const nothing = await p.ok("POST", "/bulk", { action: "unapprove", languages: ["vi"], filter: {} });
  assert.deepEqual([nothing.operation, nothing.changed, nothing.undo_until], [null, 0, null]);
  const history = (await p.ok("GET", "/translations/history?key=a&language=vi")).data;
  assert.deepEqual(history.map((h) => [h.old_text, h.new_text]), [["Táo", "Táo"], ["Táo", "Táo"], ["Táo", "Táo"], ["Táo", "Táo"], [null, "Táo"]]);
  assert.ok(history.every((h) => h.user?.name === "bulk"));
});

test("clear and copy: the texts, their states and the AI mark, there and back", async () => {
  const p = await shop("bulk-texts");
  await p.ok("POST", "/translations/review", { key: "a", language: "vi", action: "approve" });
  const before = await strings(p);

  const cleared = await p.ok("POST", "/bulk", { action: "clear", languages: ["vi"], filter: { namespace: "default" } });
  assert.deepEqual([cleared.matched, cleared.changed, cleared.changed_keys], [3, 2, 2]);
  assert.deepEqual([(await strings(p)).a.vi, (await strings(p)).b.vi], [" untranslated", " untranslated"]);
  assert.deepEqual(await p.ok("POST", `/operations/${cleared.operation}/undo`, {}), { undone: 2, kept: 0, next_cursor: null });
  assert.deepEqual(await strings(p), before);

  const missing = await p.ok("POST", "/bulk", { action: "copy", from: "en", languages: ["en", "vi", "ja"], only_missing: true, filter: {} });
  assert.deepEqual([missing.matched, missing.changed, missing.changed_keys], [5, 4, 3], "vi of c, ja of b, c and shop/a, and none of shop/d, whose English is empty");
  const filled = await strings(p);
  assert.deepEqual([filled.c.vi, filled.b.ja, filled.a.vi, filled["shop/d"].ja], ["Cherry translated", "Banana translated", "Táo reviewed", null]);

  const all = await p.ok("POST", "/bulk", { action: "copy", from: "en", languages: ["vi"], filter: {} });
  assert.deepEqual([all.changed, (await strings(p)).a.vi], [3, "Apple translated"], "c has that text already");
  assert.equal((await p.ok("POST", `/operations/${all.operation}/undo`, {})).undone, 3);
  assert.deepEqual(await strings(p), filled);
  assert.equal((await p.ok("POST", `/operations/${missing.operation}/undo`, {})).undone, 4);
  const undone = await strings(p);
  assert.deepEqual([undone.c.vi, undone.a, undone.b.vi], [" untranslated", before.a, before.b.vi], "a cell that the copy added is empty again");
  assert.deepEqual(problem(await p.api("POST", "/bulk", { action: "copy", from: "en", languages: ["en"], filter: {} })), [400, "validation"]);
});

test("tag, untag and move: what cannot be done is named, and undo leaves what somebody changed", async () => {
  const p = await shop("bulk-strings");
  await p.ok("PATCH", "/keys/a", { tags: ["Fruit"] });
  await p.ok("PATCH", "/keys/b", { tags: Array.from({ length: 19 }, (_, i) => `t${i}`) });
  const before = await strings(p);

  const tagged = await p.ok("POST", "/bulk", { action: "tag", tags: ["fruit", "sale"], keys: list("a", "b", "c") });
  assert.deepEqual([tagged.changed, tagged.changed_keys, tagged.skipped], [2, 2, [{ namespace: "default", key: "b", reason: "too_many_tags" }]]);
  assert.deepEqual([(await strings(p)).a.tags, (await strings(p)).c.tags], [["Fruit", "sale"], ["Fruit", "sale"]]);
  assert.equal((await p.ok("POST", "/bulk", { action: "tag", tags: ["fruit"], keys: list("a", "c") })).operation, null, "they have it");

  const off = await p.ok("POST", "/bulk", { action: "untag", tags: ["sa*", "t1"], filter: {} });
  assert.deepEqual([off.changed, (await strings(p)).a.tags, (await strings(p)).b.tags.length], [3, ["Fruit"], 18]);
  assert.deepEqual(await p.ok("POST", `/operations/${off.operation}/undo`, {}), { undone: 3, kept: 0, next_cursor: null });
  await p.ok("PATCH", "/keys/c", { tags: [] });
  assert.deepEqual(await p.ok("POST", `/operations/${tagged.operation}/undo`, {}), { undone: 1, kept: 1, next_cursor: null }, "somebody took the tags of c off");
  assert.deepEqual(await strings(p), before, "a keeps the tag that it had before");

  const moved = await p.ok("POST", "/bulk", { action: "move", namespace: "shop", filter: {} });
  assert.deepEqual([moved.matched, moved.changed, moved.skipped], [5, 2, [{ namespace: "default", key: "a", reason: "name_taken" }]]);
  assert.deepEqual(Object.keys(await strings(p)).sort(), ["a", "shop/a", "shop/b", "shop/c", "shop/d"]);
  await p.ok("POST", "/keys", { key: "b" });
  assert.deepEqual(await p.ok("POST", `/operations/${moved.operation}/undo`, {}), { undone: 1, kept: 1, next_cursor: null }, "the name of b is taken");
  assert.deepEqual(Object.keys(await strings(p)).sort(), ["a", "b", "c", "shop/a", "shop/b", "shop/d"]);

  // two strings of one name go to a namespace that has none: the first one gets it
  const both = await p.ok("POST", "/bulk", { action: "move", namespace: "new", keys: list("a", "shop/a") });
  assert.deepEqual([both.changed, both.skipped], [1, [{ namespace: "shop", key: "a", reason: "name_taken" }]]);
});

test("delete goes to the trash, and undo brings everything back", async () => {
  const p = await shop("bulk-delete");
  await p.ok("PATCH", "/keys/a", { tags: ["fruit"] });
  const before = await strings(p);
  const deleted = await p.ok("POST", "/bulk", { action: "delete", filter: { search: "a", languages: ["en"] } });
  assert.deepEqual([deleted.matched, deleted.changed], [3, 3], "Apple, Banana and Cart");
  assert.deepEqual(Object.keys(await strings(p)), ["c", "shop/d"]);
  assert.equal((await p.ok("GET", "/trash")).total, 3);
  await p.ok("POST", "/keys", { key: "a" });
  const back = await p.ok("POST", `/operations/${deleted.operation}/undo`, {});
  assert.deepEqual([back.undone, back.kept, back.next_cursor], [3, 0, null]);
  assert.deepEqual(back.renamed.map((k) => [k.key, k.renamed_from]), [["a_2", "a"]], "a new string has the name");
  const after = await strings(p);
  assert.deepEqual([after.a_2, after.b, after["shop/a"]], [before.a, before.b, before["shop/a"]]);
  assert.equal((await p.ok("GET", "/trash")).total, 0);

  // the operation of a deletion by name can be taken back the same way
  const one = await p.ok("DELETE", "/keys/a_2");
  assert.equal((await p.ok("POST", `/operations/${one.operation}/undo`, {})).undone, 1);
  const some = await p.ok("DELETE", "/keys", { keys: ["b", "c", "gone"] });
  assert.deepEqual([some.deleted, (await undo(p, some.operation)).body.undone], [["b", "c"], 2]);
  assert.equal((await p.ok("DELETE", "/keys", { keys: ["gone"] })).operation, null);
});

test("a list and an action with the same filter mean the same strings", async () => {
  const p = await newProject(owner, "bulk-filters", ["vi", "ja"]);
  await p.write({
    "default/pay.title": { en: "Pay now", vi: "Trả ngay", ja: "支払う" },
    "default/pay.body": { en: "Your order", vi: "" },
    "default/home": { en: "Đặt hàng", vi: "ĐẶT hàng", ja: "注文" },
    "shop/pay.title": { en: "Total", vi: "Tổng" },
    "shop/100%_off": { en: "Sale", ja: "セール" },
  });
  await p.ok("POST", "/keys", { key: "bare", tags: ["old"] });
  await p.ok("PATCH", "/keys/home", { tags: ["release-1", "old"] });
  await p.ok("PATCH", "/keys/pay.title?namespace=shop", { tags: ["Release-2"] });
  for (const language of ["vi", "ja"]) await p.ok("POST", "/translations/review", { key: "pay.title", language, action: "approve" });
  const long = "ăâđêôơưăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệ";
  const filters = [
    {},
    { namespace: "shop" },
    { tag: "release-*" },
    { tag: "old,release-2,-release-1" },
    { tag: "-old" },
    { search: "pay" },
    { search: "đặt HÀNG" },
    { search: "%_" },
    { search: long },
    { q: "PAY" },
    { state: "reviewed" },
    { state: "translated" },
    { state: "untranslated" },
    { state: "untranslated,reviewed", namespace: "default" },
    { missing: true },
    { missing: true, state: "translated", tag: "release-2" },
    { missing: true, search: "o", tag: "-old", state: "reviewed,translated,untranslated", namespace: "default" },
  ];
  let found = 0;
  for (const filter of filters) {
    for (const languages of [["vi"], ["vi", "ja"], ["en", "vi", "ja"]]) {
      const query = new URLSearchParams({ languages: languages.join(","), count: "1", ...filter, ...(filter.missing ? { missing: "1" } : {}) });
      const matrix = await p.ok("GET", `/translations/matrix?${query}`);
      const what = `${JSON.stringify(filter)} in ${languages}`;
      // languages say where to look for a text, so only a filter on texts takes them
      const same = filter.state || filter.missing || filter.search ? { ...filter, languages } : filter;
      const dry = await p.ok("POST", "/bulk", { action: "tag", tags: ["found"], filter: same, dry_run: true });
      assert.deepEqual([dry.matched, dry.changed], [matrix.total, matrix.data.length], what);
      const tagged = await p.ok("POST", "/bulk", { action: "tag", tags: ["found"], filter: same });
      assert.deepEqual(names((await p.ok("GET", "/keys?tag=found")).data), names(matrix.data), what);
      if (tagged.operation) await p.ok("POST", `/operations/${tagged.operation}/undo`, {});
      // an action on texts looks at its own languages when the filter names none
      const texts = await p.ok("POST", "/bulk", { action: "clear", languages, filter, dry_run: true });
      assert.equal(texts.matched, matrix.total, what);
      found += matrix.total;
    }
  }
  assert.ok(found > 60, `the filters find something: ${found}`);
});

test("a look at the count says what the action then does, and changes nothing", async () => {
  const p = await shop("bulk-dry");
  await p.ok("PATCH", "/keys/b", { tags: Array.from({ length: 20 }, (_, i) => `t${i}`) });
  await p.ok("POST", "/translations/review", { key: "a", language: "vi", action: "approve" });
  const before = await strings(p);
  const actions = [
    { action: "approve", languages: ["vi", "ja"] },
    { action: "unapprove", languages: ["vi", "ja"] },
    { action: "copy", from: "en", languages: ["vi", "ja"] },
    { action: "copy", from: "vi", languages: ["ja"], only_missing: true },
    { action: "clear", languages: ["en", "vi"] },
    { action: "tag", tags: ["new", "t1"] },
    { action: "untag", tags: ["t*"] },
    { action: "move", namespace: "shop" },
    { action: "delete" },
  ];
  for (const action of actions) {
    for (const which of [{ filter: {} }, { filter: { namespace: "default" } }, { keys: list("a", "b", "shop/d", "gone") }]) {
      const dry = await p.ok("POST", "/bulk", { ...action, ...which, dry_run: true });
      assert.deepEqual([dry.dry_run, dry.operation, dry.next_cursor, dry.undo_until], [true, null, null, null]);
      assert.deepEqual(await strings(p), before, "nothing changed");
      const done = await p.ok("POST", "/bulk", { ...action, ...which });
      const result = ({ matched, changed, changed_keys, skipped }) => ({ matched, changed, changed_keys, skipped });
      assert.deepEqual(result(dry), result(done), JSON.stringify({ ...action, ...which }));
      if (done.operation) {
        const back = await p.ok("POST", `/operations/${done.operation}/undo`, {});
        assert.deepEqual([back.undone, back.kept], [done.changed, 0], JSON.stringify({ ...action, ...which }));
      }
      // cells that a copy added stay as empty ones
      if (action.action === "copy") await p.ok("POST", "/bulk", { action: "clear", languages: ["ja"], keys: list("b") });
      const now = await strings(p);
      for (const [name, was] of Object.entries(before)) {
        for (const [column, value] of Object.entries(was)) assert.deepEqual(now[name][column] === " untranslated" ? null : now[name][column], value === " untranslated" ? null : value, `${action.action}: ${name} ${column}`);
      }
      Object.assign(before, now);
    }
  }
});

test("more strings than one request does: the same operation goes on, and is taken back as one", async () => {
  const p = await newProject(owner, "bulk-pages", ["vi"]);
  const keys = Array.from({ length: 1100 }, (_, i) => `k${String(i).padStart(4, "0")}`);
  for (let i = 0; i < keys.length; i += 500) {
    await p.ok("POST", "/import", { language: "en", format: "flat-json", data: Object.fromEntries(keys.slice(i, i + 500).map((k) => [k, `Text ${k}`])) });
  }
  const run = async (body) => {
    const answers = [];
    let more = {};
    do {
      const answer = await p.ok("POST", "/bulk", { ...body, ...more });
      answers.push(answer);
      more = { cursor: answer.next_cursor, operation: answer.operation };
    } while (more.cursor);
    assert.equal(new Set(answers.map((a) => a.operation)).size, 1, "one operation");
    return { operation: answers[0].operation, matched: answers.map((a) => a.matched), changed: answers.map((a) => a.changed) };
  };
  const takeBack = async (operation) => {
    const total = { undone: 0, kept: 0, requests: 0 };
    let cursor = null;
    do {
      const part = await p.ok("POST", `/operations/${operation}/undo`, { cursor });
      total.undone += part.undone;
      total.kept += part.kept;
      total.requests++;
      cursor = part.next_cursor;
    } while (cursor);
    return total;
  };
  const count = async (query) => (await p.ok("GET", `/translations/matrix?languages=en,vi&limit=1&count=1${query}`)).total;

  const copied = await run({ action: "copy", from: "en", languages: ["vi"], filter: {} });
  assert.deepEqual([copied.matched, copied.changed], [[500, 500, 100], [500, 500, 100]]);
  const [listed] = (await p.ok("GET", "/operations")).data;
  assert.deepEqual([listed.id, listed.action, listed.languages, listed.changed, listed.undone_at], [copied.operation, "copy", ["vi"], 1100, null]);

  // the strings land in a namespace that comes later in the order, and are not met again there
  const moved = await run({ action: "move", namespace: "zoo", filter: {} });
  assert.deepEqual([moved.matched, moved.changed], [[500, 500, 100], [500, 500, 100]]);
  assert.equal(await count("&namespace=zoo"), 1100);
  assert.deepEqual(await takeBack(moved.operation), { undone: 1100, kept: 0, requests: 3 });
  assert.equal(await count("&namespace=default"), 1100);

  const deleted = await run({ action: "delete", filter: {} });
  assert.deepEqual([deleted.changed, await count("")], [[500, 500, 100], 0]);
  assert.deepEqual(await takeBack(deleted.operation), { undone: 1100, kept: 0, requests: 3 });
  assert.equal(await count(""), 1100);

  assert.deepEqual(await takeBack(copied.operation), { undone: 1100, kept: 0, requests: 1 });
  assert.equal(await count("&missing=1"), 1100);
  assert.deepEqual((await p.ok("GET", "/operations")).data.map((o) => [o.action, typeof o.undone_at]), [["delete", "string"], ["move", "string"], ["copy", "string"]]);
});

test("texts in many languages: fewer strings a request, by filter, by name and on the way back", { skip: NO_SQLITE }, async () => {
  const db = database();
  db.sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 98)
    INSERT INTO languages (id, project_id, tag, name, is_base) SELECT 'lang-' || i, 'project-1', 'x-' || i, 'Language ' || i, 0 FROM n`);
  db.sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120)
    INSERT INTO keys (id, project_id, namespace, key) SELECT 'key-' || i, 'project-1', 'default', printf('k%03d', i) FROM n`);
  db.sqlite.exec("INSERT INTO translations (id, key_id, language_id, text, state) SELECT 'en-' || id, id, 'lang-en', 'Text', 'reviewed' FROM keys");
  const languages = db.sqlite.prepare("SELECT tag FROM languages WHERE is_base = 0").all().map((l) => l.tag);
  assert.equal(languages.length, 99);

  const run = async (body) => {
    const matched = [];
    let more = {};
    do {
      const answer = await bulk(db, { ...body, ...more });
      matched.push(answer.matched);
      more = { cursor: answer.next_cursor, operation: answer.operation };
    } while (more.cursor);
    return { matched, operation: more.operation };
  };
  const copy = { action: "copy", from: "en", languages };
  assert.deepEqual((await run({ ...copy, filter: {} })).matched, [50, 50, 20]);

  const keys = Array.from({ length: 51 }, (_, i) => ({ key: `k${String(i + 1).padStart(3, "0")}` }));
  for (const dry_run of [false, true]) {
    const refused = await send(db, bulkRoutes, "POST", "/bulk", { ...copy, keys, dry_run });
    assert.deepEqual([...problem(refused), refused.body.error.details], [400, "validation", { field: "keys", max: 50 }]);
  }
  assert.equal((await bulk(db, { ...copy, keys: keys.slice(1) })).matched, 50);
  // strings themselves are as many as ever
  assert.equal((await bulk(db, { action: "tag", tags: ["x"], keys })).matched, 51);

  const deleted = await run({ action: "delete", filter: {} });
  assert.deepEqual(deleted.matched, [50, 50, 20]);
  const back = [];
  for (let cursor = null; back.length < 9; ) {
    const { body } = await send(db, bulkRoutes, "POST", `/operations/${deleted.operation}/undo`, { cursor });
    back.push(body.undone);
    cursor = body.next_cursor;
    if (!cursor) break;
  }
  assert.deepEqual(back, [50, 50, 20]);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM translations").get().n, 120 * 100);
});

test("texts that somebody changed since stay, also in the trash, and a second undo is refused", async () => {
  const p = await shop("bulk-kept");
  const { operation } = await p.ok("POST", "/bulk", { action: "clear", languages: ["vi"], filter: {} });
  await p.write({ "default/a": { vi: "Quả táo" }, "default/b": { ja: "バナナ" } });
  await p.ok("DELETE", "/keys/d?namespace=shop");
  assert.deepEqual(await p.ok("POST", `/operations/${operation}/undo`, {}), { undone: 2, kept: 2, next_cursor: null });
  const after = await strings(p);
  assert.deepEqual([after.a.vi, after.b.vi, after["shop/a"].vi], ["Quả táo translated", "Chuối translated", "Giỏ translated"]);
  assert.deepEqual(problem(await undo(p, operation)), [409, "conflict"]);
  assert.deepEqual(problem(await undo(p, "no-such-operation")), [404, "not_found"]);
  const other = await shop("bulk-kept-other");
  assert.deepEqual(problem(await undo(other, operation)), [404, "not_found"], "of another project");
  assert.deepEqual(problem(await p.api("POST", "/bulk", { action: "clear", languages: ["vi"], filter: {}, operation })), [409, "conflict"], "nothing more can be added");
  assert.deepEqual(problem(await undo(p, operation, { cursor: "x" })), [400, "validation"]);
});

test("who may undo: whoever did it, a key as itself, and who manages the project", async () => {
  const p = await shop("bulk-who");
  const [writer, reader, both] = [await p.key("write"), await p.key("read"), await p.key("read,write")];
  const mine = await p.ok("POST", "/bulk", { action: "approve", languages: ["vi"], keys: list("a") });
  const theirs = await p.ok("POST", "/bulk", { action: "tag", tags: ["x"], keys: list("a") }, both);
  const { data } = await p.ok("GET", "/operations", undefined, both);
  assert.deepEqual(data.map((o) => [o.id, o.by, o.yours]), [
    [theirs.operation, { type: "api_key", name: null }, true],
    [mine.operation, { type: "user", name: null }, false],
  ], "a key does not learn who works in the project");
  const own = async (token) => (await p.ok("GET", "/operations?mine=1", undefined, token)).data.map((o) => o.id);
  assert.deepEqual([await own(both), await own()], [[theirs.operation], [mine.operation]]);
  assert.deepEqual((await p.ok("GET", "/operations")).data[1].by, { type: "user", name: "bulk" });
  assert.deepEqual(problem(await undo(p, theirs.operation, {}, reader)), [403, "forbidden"]);
  assert.equal((await undo(p, theirs.operation, {}, both)).status, 200);

  assert.equal((await p.api("POST", "/bulk", { action: "approve", languages: ["vi"], keys: list("b") }, writer)).status, 200);
  assert.deepEqual(problem(await p.api("POST", "/bulk", { action: "approve", languages: ["vi"], filter: {} }, writer)), [403, "forbidden"], "a filter tells which strings there are");
  assert.deepEqual(problem(await p.api("POST", "/bulk", { action: "approve", languages: ["vi"], keys: list("b"), dry_run: true }, writer)), [403, "forbidden"]);
  assert.deepEqual(problem(await p.api("POST", "/bulk", { action: "approve", languages: ["vi"], keys: list("b") }, reader)), [403, "forbidden"]);
  const stranger = await signUp("bulk-stranger");
  assert.deepEqual(problem(await undo(p, mine.operation, {}, stranger.token)), [404, "not_found"]);
});

test("requests that say too little, too much or something unknown are refused", async () => {
  const p = await shop("bulk-refused");
  const keys = list("a");
  const refused = {
    "no action": { keys },
    "an unknown action": { action: "translate", keys },
    "neither keys nor filter": { action: "delete" },
    "keys and filter": { action: "delete", keys, filter: {} },
    "no keys": { action: "delete", keys: [] },
    "501 keys": { action: "delete", keys: Array.from({ length: 501 }, (_, i) => ({ key: `k${i}` })) },
    "a key that is no object": { action: "delete", keys: ["a"] },
    "an unknown field of the filter": { action: "delete", filter: { tags: ["x"] } },
    "a filter that is a list": { action: "delete", filter: [] },
    "an unknown state": { action: "delete", filter: { state: "done" } },
    ...Object.fromEntries(
      [{ tag: "" }, { tag: " , " }, { tag: null }, { search: "" }, { search: " " }, { namespace: "" }, { state: "" }, { state: "," }, { q: null }, { namespace: "shop", tag: "" }].map((filter) => [
        `a field of the filter that says nothing: ${JSON.stringify(filter)}`,
        { action: "delete", filter },
      ]),
    ),
    ...Object.fromEntries(
      [{ languages: ["vi"] }, { tag: "x", languages: ["vi"] }, { missing: false }, { missing: null }, { languages: null }, { missing: false, tag: null }].map((filter) => [
        `a filter that means more than it seems to: ${JSON.stringify(filter)}`,
        { action: "delete", filter },
      ]),
    ),
    "a field that is not known": { action: "delete", keys, dryRun: true },
    "a namespace that would not hold it to that namespace": { action: "delete", filter: {}, namespace: "shop" },
    "a namespace for texts": { action: "approve", languages: ["vi"], filter: {}, namespace: "shop" },
    "tags that would not hold it to those": { action: "delete", filter: {}, tags: ["old"] },
    "only_missing for clear": { action: "clear", languages: ["vi"], keys, only_missing: true },
    "a source for clear": { action: "clear", languages: ["vi"], keys, from: "en" },
    "a dry run that is neither": { action: "delete", keys, dry_run: null },
    "a copy that does not say whether it writes over": { action: "copy", from: "en", languages: ["vi"], keys, only_missing: null },
    "no languages": { action: "approve", keys },
    "languages for strings": { action: "delete", languages: ["vi"], keys },
    "no tags": { action: "tag", keys },
    "a star in a tag": { action: "tag", tags: ["x*"], keys },
    "no tags to take off": { action: "untag", tags: [], keys },
    "no namespace": { action: "move", keys },
    "no source": { action: "copy", languages: ["vi"], keys },
    "a cursor for named strings": { action: "delete", keys, cursor: "abc" },
    "a cursor that is none": { action: "delete", filter: {}, cursor: "abc" },
    "a switch in quotes": { action: "delete", keys, dry_run: "true" },
  };
  for (const [what, body] of Object.entries(refused)) assert.deepEqual(problem(await p.api("POST", "/bulk", body)), [400, "validation"], what);
  assert.deepEqual(problem(await p.api("POST", "/bulk", { action: "approve", languages: ["fr"], keys })), [404, "not_found"]);
  assert.deepEqual(problem(await p.api("POST", "/bulk", { action: "clear", languages: ["vi"], keys, operation: "none" })), [404, "not_found"]);
  assert.equal((await p.ok("GET", "/keys")).data.length, 5);
  assert.equal((await call(null, "POST", `/v1/projects/${p.slug}/bulk`, { action: "delete", filter: {} })).status, 401);
});

// ---------- in process ----------

const { bulkRoutes } = NO_SQLITE ? {} : await import("../worker/routes/bulk.ts");
const { catalogRoutes } = NO_SQLITE ? {} : await import("../worker/routes/catalog.ts");
const { transferRoutes } = NO_SQLITE ? {} : await import("../worker/routes/transfer.ts");
const { wayBack } = NO_SQLITE ? {} : await import("../worker/operations.ts");

// Without plans, whose words have tests of their own (test/plans.test.mjs, test/trash.test.mjs).
const PLAIN = { vars: {} };
const send = (db, routes, method, path, body, options = {}) => inProject(routes, db, options.ai ?? null, method, path, body, { ...PLAIN, ...options });
const bulk = async (db, body, options) => {
  const res = await send(db, bulkRoutes, "POST", "/bulk", body, options);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const takeBack = (db, operation, options) => send(db, bulkRoutes, "POST", `/operations/${operation}/undo`, {}, options);

function filled(texts = { a: "Táo", b: "Chuối", c: "Anh đào" }) {
  const db = database();
  for (const [key, text] of Object.entries(texts)) {
    db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', 'default', ?)").run(`key-${key}`, key);
    db.sqlite.prepare("INSERT INTO translations (id, key_id, language_id, text, state) VALUES (?, ?, 'lang-en', ?, 'reviewed')").run(`en-${key}`, `key-${key}`, `The ${key}`);
    db.sqlite.prepare("INSERT INTO translations (id, key_id, language_id, text, state, mt) VALUES (?, ?, 'lang-vi', ?, 'translated', 1)").run(`vi-${key}`, `key-${key}`, text);
  }
  return db;
}
const cells = (db) => Object.fromEntries(db.sqlite.prepare("SELECT id, text, state, mt FROM translations WHERE language_id = 'lang-vi' ORDER BY id").all().map((t) => [t.id.slice(3), `${t.text} ${t.state} ${t.mt}`]));
const VI = { a: "Táo translated 1", b: "Chuối translated 1", c: "Anh đào translated 1" };

test("where a cell goes back to, by the entries of its history", { skip: NO_SQLITE }, () => {
  const way = (...operations) => wayBack(operations.map((operation_id, i) => ({ at: i + 1, operation_id })), "A");
  assert.equal(way("A"), 1);
  assert.equal(way("A", "A"), 1, "written twice by the operation: before the first");
  assert.equal(way("A", null), "changed");
  assert.equal(way("A", null, "A"), 3, "somebody wrote in between: before the second");
  assert.equal(way("A", "B"), "changed");
  assert.equal(way("A", "B", "undo:B"), 1, "another action that was taken back");
  assert.equal(way("A", "B", "C", "undo:C", "undo:B"), 1);
  assert.equal(way("A", "B", "C", "undo:B"), "changed");
  assert.equal(way("A", "undo:A"), "done");
  assert.equal(way("A", "undo:A", "B"), "changed");
  assert.equal(way("A", "undo:A", "B", "undo:B"), "done");
});

test("a write between the read and the batch of an undo stays", { skip: NO_SQLITE }, async () => {
  const db = filled();
  const { operation, changed } = await bulk(db, { action: "clear", languages: ["vi"], filter: {} });
  assert.equal(changed, 3);
  db.meanwhile((sql) =>
    sql.exec(`INSERT INTO translation_history (id, translation_id, old_text, new_text, actor_type) VALUES ('theirs', 'vi-a', '', 'Quả táo', 'user');
      UPDATE translations SET text = 'Quả táo', state = 'translated' WHERE id = 'vi-a'`),
  );
  assert.deepEqual((await takeBack(db, operation)).body, { undone: 2, kept: 1, next_cursor: null });
  assert.deepEqual(cells(db), { ...VI, a: "Quả táo translated 0" });
});

test("two undos at once: one takes the action back, the other is told so, and nothing is done twice", { skip: NO_SQLITE }, async () => {
  for (const [action, body] of Object.entries({ clear: { languages: ["vi"] }, tag: { tags: ["x"] }, move: { namespace: "other" }, delete: {} })) {
    const db = filled();
    const { operation } = await bulk(db, { action, ...body, filter: {} });
    const answers = await Promise.all([takeBack(db, operation), takeBack(db, operation)]);
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409], action);
    const won = answers.find((r) => r.status === 200).body;
    assert.deepEqual([won.undone, won.kept], [3, 0], action);
    assert.deepEqual(cells(db), VI, action);
    const state = db.sqlite.prepare("SELECT (SELECT COUNT(*) FROM key_tags) AS tags, (SELECT COUNT(*) FROM keys WHERE namespace = 'default') AS keys, (SELECT COUNT(*) FROM trashed_keys) AS trash").get();
    assert.deepEqual({ ...state }, { tags: 0, keys: 3, trash: 0 }, action);
  }
});

test("an action that goes on while it is being taken back is refused, with all it would have done", { skip: NO_SQLITE }, async () => {
  const db = filled();
  const part = (key) => ({ keys: [{ key }], languages: ["vi"], action: "clear" });
  const { operation } = await bulk(db, part("a"));
  db.meanwhile((sql) => sql.prepare("UPDATE operations SET undo_started_at = 'now' WHERE id = ?").run(operation));
  const more = await send(db, bulkRoutes, "POST", "/bulk", { ...part("b"), operation });
  assert.deepEqual([more.status, more.body.error.code], [409, "conflict"]);
  assert.equal(cells(db).b, VI.b);
  assert.deepEqual((await takeBack(db, operation)).body, { undone: 1, kept: 0, next_cursor: null });
  assert.deepEqual(cells(db), VI);
  for (const [action, body] of Object.entries({ tag: { tags: ["x"] }, move: { namespace: "other" }, delete: {} })) {
    const first = await bulk(db, { action, ...body, keys: [{ key: "a" }] });
    db.meanwhile((sql) => sql.prepare("UPDATE operations SET undo_started_at = 'now' WHERE id = ?").run(first.operation));
    assert.equal((await send(db, bulkRoutes, "POST", "/bulk", { action, ...body, keys: [{ key: "b" }], operation: first.operation })).status, 409, action);
    assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM keys WHERE id = 'key-b' AND namespace = 'default' AND id NOT IN (SELECT key_id FROM key_tags)").get().n, 1, action);
    assert.equal((await takeBack(db, first.operation)).body.undone, 1, action);
  }
});

test("a string that is deleted while an action or an undo runs is passed over", { skip: NO_SQLITE }, async () => {
  const db = filled();
  const gone = (key) => (sql) => sql.exec(`DELETE FROM translation_history WHERE translation_id IN (SELECT id FROM translations WHERE key_id = 'key-${key}');
    DELETE FROM key_tags WHERE key_id = 'key-${key}'; DELETE FROM translations WHERE key_id = 'key-${key}'; DELETE FROM keys WHERE id = 'key-${key}'`);
  db.meanwhile(gone("a"));
  const { operation, changed } = await bulk(db, { action: "copy", from: "en", languages: ["vi"], filter: {} });
  assert.equal(changed, 2);
  db.meanwhile(gone("b"));
  assert.equal((await takeBack(db, operation)).body.undone, 1);
  assert.deepEqual(cells(db), { c: VI.c });
  db.meanwhile(gone("c"));
  assert.equal((await bulk(db, { action: "tag", tags: ["x"], filter: {} })).operation, null);
});

test("500 strings in 10 languages, of a project with many more, take a small part of the time a request has", { skip: NO_SQLITE }, async () => {
  const db = database();
  db.sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10)
    INSERT INTO languages (id, project_id, tag, name, is_base) SELECT 'l' || i, 'project-1', 'x' || char(96 + i), 'L', 0 FROM n`);
  db.sqlite.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
    INSERT INTO keys (id, project_id, namespace, key) SELECT 'key-' || i, 'project-1', 'default', 'k' || i FROM n`);
  db.sqlite.exec("INSERT INTO translations (id, key_id, language_id, text, state) SELECT k.id || l.id, k.id, l.id, k.key, 'translated' FROM keys k CROSS JOIN languages l WHERE l.is_base = 0 AND l.tag <> 'vi'");
  const languages = db.sqlite.prepare("SELECT tag FROM languages WHERE tag LIKE 'x_'").all().map((l) => l.tag);
  const keys = Array.from({ length: 500 }, (_, i) => ({ key: `k${i + 1}` }));
  for (const [action, changed] of [[{ action: "clear", languages }, 5000], [{ action: "delete" }, 500]]) {
    const start = performance.now();
    const done = await bulk(db, { ...action, keys });
    // back in two requests for the strings, which have room for a text in each of the project's 12 languages
    let undone = 0;
    for (let cursor = null; ; ) {
      const { body } = await send(db, bulkRoutes, "POST", `/operations/${done.operation}/undo`, { cursor });
      undone += body.undone;
      cursor = body.next_cursor;
      if (!cursor) break;
    }
    assert.deepEqual([done.changed, undone], [changed, changed]);
    // a tenth of a second here; a statement that reads the whole project for each string takes many
    assert.ok(performance.now() - start < 3000, `${action.action} and back took ${Math.round(performance.now() - start)} ms`);
  }
});

test("an operation can be taken back for a day, and the hourly job forgets it then", { skip: NO_SQLITE }, async () => {
  const { pruneOperations } = await import("../worker/operations.ts");
  const db = filled();
  const { operation } = await bulk(db, { action: "tag", tags: ["x"], filter: {} });
  const count = () => ({ ...db.sqlite.prepare("SELECT (SELECT COUNT(*) FROM operations) AS operations, (SELECT COUNT(*) FROM operation_steps) AS steps").get() });
  await pruneOperations(db);
  assert.deepEqual(count(), { operations: 1, steps: 1 });
  db.sqlite.prepare("UPDATE operations SET created_at = ?").run(new Date(Date.now() - 86_401_000).toISOString());
  assert.equal((await takeBack(db, operation)).status, 404);
  assert.deepEqual((await send(db, bulkRoutes, "GET", "/operations")).body.data, []);
  await pruneOperations(db);
  assert.deepEqual(count(), { operations: 0, steps: 0 });
});

test("filling with AI: only what is missing when asked for, over several requests, and back", { skip: NO_SQLITE }, async () => {
  const db = filled();
  db.sqlite.exec("UPDATE translations SET text = '', state = 'untranslated', mt = 0 WHERE id = 'vi-b'; DELETE FROM translations WHERE id = 'vi-c'");
  const translate = (body, options) => send(db, transferRoutes, "POST", "/translate", { language: "vi", ...body }, { ai: model(), ...options });
  const first = (await translate({ keys: ["a", "b"], only_missing: true })).body;
  assert.deepEqual([first.translated, typeof first.operation], [1, "string"]);
  assert.deepEqual([cells(db).a, cells(db).b], [VI.a, "vi: The b translated 1"]);
  const second = (await translate({ keys: ["c"], only_missing: true, operation: first.operation })).body;
  assert.deepEqual([second.translated, second.operation], [1, first.operation]);
  const nothing = (await translate({ keys: ["a", "b"], only_missing: true })).body;
  assert.deepEqual([nothing.translated, nothing.operation], [0, null]);
  const history = db.sqlite.prepare("SELECT actor_type FROM translation_history").all();
  assert.deepEqual(history.map((h) => h.actor_type), ["machine", "machine"], "the machine wrote them");
  const [listed] = (await send(db, bulkRoutes, "GET", "/operations")).body.data;
  assert.deepEqual((await send(db, bulkRoutes, "GET", "/operations?mine=1")).body.data, [listed]);
  assert.deepEqual([listed.action, listed.changed, listed.languages, listed.by, listed.yours], ["translate", 2, ["vi"], { type: "user", name: "Core" }, true]);
  assert.deepEqual((await takeBack(db, first.operation)).body, { undone: 2, kept: 0, next_cursor: null });
  assert.deepEqual(cells(db), { a: VI.a, b: " untranslated 0", [db.sqlite.prepare("SELECT id FROM translations WHERE key_id = 'key-c' AND language_id = 'lang-vi'").get().id.slice(3)]: " untranslated 0" });

  // named strings are translated again without only_missing, and undo brings the old texts back
  const again = (await translate({ keys: ["a"] })).body;
  assert.equal(cells(db).a, "vi: The a translated 1");
  // a key that may only fill with AI can take that back, and nothing else
  const filler = { type: "api_key", apiKeyId: "k1", projectId: "project-1", ownerId: "user-1", createdBy: "user-1", scopes: ["translate"], access: { permission: "manage", languages: null } };
  const cleared = await bulk(db, { action: "clear", languages: ["vi"], keys: [{ key: "a" }] });
  assert.equal((await takeBack(db, cleared.operation, { actor: filler })).status, 403);
  assert.equal((await takeBack(db, cleared.operation)).body.undone, 1);
  assert.equal((await takeBack(db, again.operation, { actor: filler })).body.undone, 1);
  assert.equal(cells(db).a, VI.a);
});

test("webhooks: one event for each request that changed something, and the names of what was deleted and restored", { skip: NO_SQLITE }, async (t) => {
  const db = filled();
  db.sqlite.exec("UPDATE keys SET namespace = 'shop' WHERE id = 'key-c'");
  db.sqlite.exec(`INSERT INTO webhooks (id, project_id, url, secret, events) VALUES
    ('hook', 'project-1', 'https://hooks.example.com/', 's', 'key.deleted,bulk.completed,key.restored')`);
  let sent = [];
  t.mock.method(globalThis, "fetch", async (_url, { body }) => (sent.push(JSON.parse(body)), new Response("ok")));
  const events = () => sent.splice(0).map(({ event, data }) => [event, data]);
  await bulk(db, { action: "clear", languages: ["vi"], filter: {}, dry_run: true });
  await bulk(db, { action: "unapprove", languages: ["vi"], filter: {} });
  assert.deepEqual(events(), [], "nothing changed");
  const { operation } = await bulk(db, { action: "delete", filter: {} });
  assert.deepEqual(events(), [
    ["bulk.completed", { action: "delete", operation, languages: null, matched: 3, changed: 3 }],
    ["key.deleted", { namespace: "default", keys: ["a", "b"] }],
    ["key.deleted", { namespace: "shop", keys: ["c"] }],
  ]);
  await takeBack(db, operation);
  assert.deepEqual(events(), [
    ["bulk.completed", { action: "undo", operation, languages: null, matched: 3, changed: 3 }],
    ["key.restored", { keys: [{ namespace: "default", key: "a" }, { namespace: "default", key: "b" }, { namespace: "shop", key: "c" }] }],
  ]);
});

test("a text saved while its string is deleted: 404, or a string of its own, never a text without one", { skip: NO_SQLITE }, async () => {
  const db = filled();
  const trash = () => send(db, catalogRoutes, "DELETE", "/keys/a");
  // the deletion runs in full between the read and the batch of the write
  const between = (sql) =>
    sql.exec(`DELETE FROM translation_history WHERE translation_id IN (SELECT id FROM translations WHERE key_id = 'key-a');
      DELETE FROM translations WHERE key_id = 'key-a'; DELETE FROM keys WHERE id = 'key-a'`);
  db.meanwhile(between);
  const one = await send(db, catalogRoutes, "PUT", "/translations", { key: "a", language: "vi", text: "Quả táo" });
  assert.deepEqual([one.status, one.body.error.code], [404, "not_found"]);
  assert.equal((await trash()).status, 404);

  db.sqlite.exec("INSERT INTO keys (id, project_id, namespace, key) VALUES ('key-a', 'project-1', 'default', 'a')");
  db.meanwhile(between);
  const batch = await send(db, catalogRoutes, "PUT", "/translations/batch", { items: [{ key: "a", language: "vi", text: "Quả táo" }] });
  assert.deepEqual([batch.status, batch.body.results[0].created_keys, batch.body.results[0].inserted], [200, 1, 1], "a batch creates the strings that are not there");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM translations WHERE key_id NOT IN (SELECT id FROM keys)").get().n, 0);
});
