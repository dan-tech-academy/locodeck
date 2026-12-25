// Publishing in process, with a database in memory and a storage that can fail: two that publish at once, what a
// request leaves behind, versions that get too old, the files of deliveries that are gone, and who may do what.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_SQLITE, database, inProject } from "./sqlite-d1.mjs";

const options = { skip: NO_SQLITE };
const { claim, publish, publishDue, withDelivery, ITSELF } = NO_SQLITE ? {} : await import("../worker/delivery/publish.ts");
const { VERSIONS_KEPT, cleanDeliveries, deleteNotedDeliveries } = NO_SQLITE ? {} : await import("../worker/delivery/clean.ts");
const { deliveryRoutes } = NO_SQLITE ? {} : await import("../worker/routes/deliveries.ts");
const { watchOf } = NO_SQLITE ? {} : await import("../worker/delivery/watch.ts");
const { deleteProjects } = NO_SQLITE ? {} : await import("../worker/deletion.ts");
const { siteRoutes } = NO_SQLITE ? {} : await import("../worker/routes/sites.ts");
const { DELIVERY_FORMATS } = NO_SQLITE ? {} : await import("../worker/routes/deliveries.ts");
const { fileFormat, needsBaseTexts } = NO_SQLITE ? {} : await import("../worker/formats/index.ts");

const DAY = 86_400_000;
const KEY = { type: "api_key", projectId: "project-1", apiKeyId: "key-1", ownerId: "user-1", createdBy: null, creator: "active", access: { permission: "manage", languages: null } };

function storage() {
  const objects = new Map();
  const bucket = {
    objects,
    writes: [],
    // set to an error to have storage fail
    down: null,
    // called before each write
    before: async () => {},
    async put(name, value) {
      await bucket.before(name);
      if (bucket.down) throw bucket.down;
      bucket.writes.push(name);
      objects.set(name, value);
    },
    async get(name) {
      if (bucket.down) throw bucket.down;
      const value = objects.get(name);
      return value === undefined ? null : { text: async () => value, json: async () => JSON.parse(value) };
    },
    async delete(names) {
      if (bucket.down) throw bucket.down;
      for (const name of [names].flat()) objects.delete(name);
    },
    async list({ prefix, limit = 1000 }) {
      return { objects: [...objects.keys()].filter((name) => name.startsWith(prefix)).slice(0, limit).map((key) => ({ key })) };
    },
  };
  return bucket;
}

async function delivered(body = {}) {
  const db = database();
  const bucket = storage();
  const vars = { SCREENSHOTS: bucket };
  const say = (text) => {
    db.sqlite.exec("INSERT OR IGNORE INTO keys (id, project_id, namespace, key) VALUES ('key-1', 'project-1', 'default', 'title')");
    db.prepare("INSERT INTO translations (id, key_id, language_id, text, state) VALUES ('text-1', 'key-1', 'lang-vi', ?1, 'translated') ON CONFLICT (id) DO UPDATE SET text = ?1").bind(text).run();
    db.sqlite.exec("UPDATE deliveries SET changes = changes + 1");
  };
  say("một");
  const answer = (method, path, body, actor) => inProject(deliveryRoutes, db, null, method, `/deliveries${path}`, body, { vars, actor });
  const ask = async (method, path, body) => {
    const res = await answer(method, path, body);
    assert.ok(res.status < 300, `${method} ${path}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const made = await ask("POST", "", body);
  const row = () => db.sqlite.prepare("SELECT * FROM deliveries WHERE id = ?").get(made.id);
  const live = () => JSON.parse(bucket.objects.get(`delivery/k/${row().key}`) ?? "null");
  const text = () => JSON.parse(bucket.objects.get(`delivery/d/${made.id}/f/${live().files["vi.json"]}`)).title;
  // strings by their key, "namespace/key" or a key of the default one: the text of each language, with its state behind a |
  const write = (strings) => {
    for (const [name, texts] of Object.entries(strings)) {
      const [key, namespace = "default"] = name.split("/").reverse();
      db.prepare("INSERT OR IGNORE INTO keys (id, project_id, namespace, key) VALUES (?1, 'project-1', ?2, ?3)").bind(`id-${name}`, namespace, key).run();
      const { id } = db.sqlite.prepare("SELECT id FROM keys WHERE namespace = ? AND key = ?").get(namespace, key);
      for (const [tag, it] of Object.entries(texts)) {
        const [text, state = "translated"] = it.split("|");
        db.prepare("INSERT INTO translations (id, key_id, language_id, text, state) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (key_id, language_id) DO UPDATE SET text = ?4, state = ?5").bind(`${tag}-${name}`, id, `lang-${tag}`, text, state).run();
      }
    }
    db.sqlite.exec("UPDATE deliveries SET changes = changes + 1");
  };
  const stored = (part) => [...bucket.objects.keys()].filter((name) => name.includes(part));
  const count = (table, where = "true") => db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n;
  // the claim of an attempt that failed, or that died, is over
  const later = () => db.sqlite.exec("UPDATE deliveries SET claimed_until = NULL");
  return { db, bucket, bindings: { ...vars, DB: db }, id: made.id, ask, answer, say, write, stored, count, later, row, live, text };
}

/** Hears what the webhooks of the project send, until the test is over. */
function hears(t, db) {
  db.sqlite.exec("INSERT INTO webhooks (id, project_id, url, secret, events) VALUES ('hook-1', 'project-1', 'https://hook.example/x', 's', 'delivery.published')");
  const heard = [];
  t.mock.method(globalThis, "fetch", async (_url, { body }) => {
    const { event, project, data } = JSON.parse(body);
    heard.push([event, project, data.version]);
    return new Response("");
  });
  const work = [];
  return { heard: async () => (await Promise.all(work.splice(0)), heard.splice(0)), ctx: { waitUntil: (it) => work.push(it) } };
}

test("nobody sees half a version: files come first, then the version, then the address", options, async () => {
  const d = await delivered();
  assert.deepEqual(d.bucket.writes.map((name) => name.split("/").slice(1).filter((_, i) => i % 2 === 0).join()), ["d,f", "d,f", "d,v", "k"]);
  // storage fails while the next one goes up: the address keeps the last one, and the next run brings it
  d.say("hai");
  let writes = 0;
  d.bucket.before = async () => {
    if (++writes === 2) throw new Error("storage is down");
  };
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), d.row().version], ["một", 1]);
  assert.match(d.row().error, /next attempt/);
  d.bucket.before = async () => {};
  // not at once, as it would fail again
  await publishDue(d.bindings, null);
  assert.equal(d.text(), "một");
  d.db.sqlite.exec("UPDATE deliveries SET claimed_until = '2000-01-01T00:00:00.000Z'");
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), d.row().version, d.row().error], ["hai", 2, null]);
});

test("one that is being published is left to whoever does it, and a change meanwhile is not lost", options, async () => {
  const d = await delivered();
  d.say("hai");
  const taken = await claim(d.db, d.id);
  assert.equal(await claim(d.db, d.id), null);
  await publishDue(d.bindings, null);
  assert.equal(d.row().version, 1);
  // somebody writes after the strings were read
  d.bucket.before = async (name) => {
    if (!name.includes("/v/")) return;
    d.bucket.before = async () => {};
    d.say("ba");
  };
  await publish(d.bindings, taken, ITSELF);
  assert.deepEqual([d.text(), d.row().changes - d.row().built], ["hai", 1]);
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), d.row().changes - d.row().built], ["ba", 0]);
});

test("whoever takes too long does not write over the one who came after", options, async () => {
  const d = await delivered();
  d.say("hai");
  const slow = await claim(d.db, d.id);
  // it read the strings, and hangs while its files go up
  d.bucket.before = async () => {
    d.bucket.before = async () => {};
    d.db.sqlite.exec("UPDATE deliveries SET claimed_until = '2000-01-01T00:00:00.000Z'");
    d.say("ba");
    await publishDue(d.bindings, null);
    assert.deepEqual([d.text(), d.row().version], ["ba", 2]);
  };
  await assert.rejects(publish(d.bindings, slow, ITSELF), { status: 409 });
  assert.deepEqual([d.text(), d.row().version, d.live().version], ["ba", 2, 2]);
});

test("an address that a late attempt still wrote to is put right by the next job", options, async () => {
  const d = await delivered();
  d.say("hai");
  d.bucket.before = async (name) => {
    if (!name.startsWith("delivery/k/")) return;
    d.bucket.before = async () => {};
    // the claim is over between its last two writes, and somebody else publishes something newer
    d.db.sqlite.exec("UPDATE deliveries SET claimed_until = '2000-01-01T00:00:00.000Z'");
    d.say("ba");
    await publishDue(d.bindings, null);
    assert.equal(d.text(), "ba");
  };
  const late = await claim(d.db, d.id);
  await assert.rejects(publish(d.bindings, late, ITSELF), { status: 409 });
  assert.equal(d.text(), "hai");
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), d.row().version, d.row().changes - d.row().built], ["ba", 2, 0]);
});

test("one that is deleted while it is published does not come back", options, async () => {
  const d = await delivered();
  d.say("hai");
  const { key } = d.row();
  d.bucket.before = async (name) => {
    if (!name.includes("/v/")) return;
    d.bucket.before = async () => {};
    await d.db.batch(deleteProjects(d.db, { projectId: "project-1" }));
    await deleteNotedDeliveries(d.bindings);
  };
  await publishDue(d.bindings, null);
  await deleteNotedDeliveries(d.bindings);
  assert.equal(d.bucket.objects.has(`delivery/k/${key}`), false);
  assert.deepEqual([...d.bucket.objects.keys()], []);
  for (const table of ["deliveries", "delivery_versions", "delivery_files", "deleted_deliveries"]) assert.equal(d.db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
});

test("an address that comes back while it is taken away goes with the next run", options, async () => {
  const d = await delivered();
  d.say("hai");
  const { key } = d.row();
  const { delete: take } = d.bucket;
  let cleaning;
  // the delivery goes, with its address, right before an attempt writes there, and that one is through before the cleaning is
  d.bucket.before = async (name) => {
    if (!name.startsWith("delivery/k/")) return;
    d.bucket.before = async () => {};
    await d.db.batch(deleteProjects(d.db, { projectId: "project-1" }));
    await new Promise((gone) => {
      d.bucket.delete = async (names) => {
        d.bucket.delete = take;
        await take(names);
        gone();
        await late;
      };
      cleaning = deleteNotedDeliveries(d.bindings);
    });
  };
  const late = publish(d.bindings, await claim(d.db, d.id), ITSELF).catch((e) => e.status);
  assert.equal(await late, 409);
  await cleaning;
  assert.deepEqual(d.stored("/k/"), [`delivery/k/${key}`]);
  await deleteNotedDeliveries(d.bindings);
  assert.deepEqual([d.stored(""), d.count("deleted_deliveries")], [[], 0]);
});

test("an address noted by somebody else while two take it away goes all the same", options, async () => {
  const d = await delivered();
  d.say("hai");
  // the first one hangs right before it is through, until a second one is and the late attempt has written again
  const { list } = d.bucket;
  let first;
  d.bucket.before = async (name) => {
    if (!name.startsWith("delivery/k/")) return;
    d.bucket.before = async () => {};
    await d.db.batch(deleteProjects(d.db, { projectId: "project-1" }));
    await new Promise((there) => {
      d.bucket.list = async (query) => {
        d.bucket.list = list;
        const found = await list(query);
        there();
        await late;
        return found;
      };
      first = deleteNotedDeliveries(d.bindings);
    });
    await deleteNotedDeliveries(d.bindings);
    assert.equal(d.count("deleted_deliveries"), 0);
  };
  const late = publish(d.bindings, await claim(d.db, d.id), ITSELF).catch((e) => e.status);
  assert.equal(await late, 409);
  await first;
  assert.equal(d.count("deleted_deliveries"), 1);
  await deleteNotedDeliveries(d.bindings);
  assert.deepEqual([d.stored(""), d.count("deleted_deliveries")], [[], 0]);
});

test("a delivery that is deleted while the hourly job is at it does not come back", options, async () => {
  const d = await delivered();
  d.say("hai");
  await publishDue(d.bindings, null);
  d.db.sqlite.exec("UPDATE delivery_versions SET created_at = '2020-01-01T00:00:00.000Z'");
  const { get, list } = d.bucket;
  let deleting;
  // the request has taken the address away, and not yet the files, when the job looks for that address
  d.bucket.get = async (name) => {
    d.bucket.get = get;
    await d.db.batch(deleteProjects(d.db, { projectId: "project-1" }));
    await new Promise((there) => {
      d.bucket.list = async (query) => {
        d.bucket.list = list;
        there();
        await cleaning;
        return list(query);
      };
      deleting = deleteNotedDeliveries(d.bindings);
    });
    return get(name);
  };
  const cleaning = cleanDeliveries(d.bindings);
  await cleaning;
  await deleting;
  await deleteNotedDeliveries(d.bindings);
  assert.deepEqual([d.stored(""), d.count("deleted_deliveries")], [[], 0]);
});

test("an older version that came back stays, although a late attempt wrote over it", options, async () => {
  const d = await delivered();
  d.say("hai");
  await publishDue(d.bindings, null);
  d.say("ba");
  d.bucket.before = async (name) => {
    if (!name.startsWith("delivery/k/")) return;
    d.bucket.before = async () => {};
    d.db.sqlite.exec("UPDATE deliveries SET claimed_until = '2000-01-01T00:00:00.000Z'");
    await d.ask("POST", `/${d.id}/versions/1/live`);
  };
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), d.row().live, d.row().version, d.row().claimed_until], ["một", 1, 2, null]);
});

test("files of a delivery that is gone wait for storage", options, async () => {
  const d = await delivered();
  d.bucket.down = new Error("storage is down");
  await d.ask("DELETE", `/${d.id}`);
  assert.equal(d.db.sqlite.prepare("SELECT COUNT(*) AS n FROM deleted_deliveries").get().n, 1);
  d.bucket.down = null;
  // more files than one answer of storage names
  for (let i = 0; i < 2500; i++) d.bucket.objects.set(`delivery/d/${d.id}/f/${i}`, "");
  d.bucket.objects.set("project-1/key/picture", "");
  for (let i = 0; i < 4; i++) await deleteNotedDeliveries(d.bindings);
  assert.deepEqual([...d.bucket.objects.keys()], ["project-1/key/picture"]);
  assert.equal(d.db.sqlite.prepare("SELECT COUNT(*) AS n FROM deleted_deliveries").get().n, 0);
});

test("versions go when they are too many or too old, with the files that only they had", options, async () => {
  const d = await delivered();
  const names = (part) => [...d.bucket.objects.keys()].filter((name) => name.includes(part));
  for (let i = 2; i <= VERSIONS_KEPT + 5; i++) {
    // the same text comes back every now and then, in a version that stays
    d.say(i % 10 ? `text ${i}` : "one that comes back");
    await publishDue(d.bindings, null);
  }
  const count = VERSIONS_KEPT + 5;
  assert.equal(names("/v/").length, count);
  await cleanDeliveries(d.bindings);
  assert.equal(names("/v/").length, VERSIONS_KEPT);
  const { data } = await d.ask("GET", `/${d.id}/versions`);
  assert.deepEqual([data.length, data[data.length - 1].version], [VERSIONS_KEPT, 6]);
  // each of those that are left has its files, and there are no others
  const used = new Set(names("/v/").flatMap((name) => Object.values(JSON.parse(d.bucket.objects.get(name)).files)));
  assert.deepEqual(new Set(names("/f/").map((name) => name.split("/f/")[1])), used);
  assert.equal(d.db.sqlite.prepare("SELECT COUNT(*) AS n FROM delivery_files").get().n, used.size);

  // one that was brought back stays, however old, and so does the newest
  await d.ask("POST", `/${d.id}/versions/20/live`);
  d.db.sqlite.exec(`UPDATE delivery_versions SET created_at = '${new Date(Date.now() - 100 * DAY).toISOString()}'`);
  await cleanDeliveries(d.bindings);
  assert.equal((await d.ask("GET", `/${d.id}/versions`)).data.at(-1).version, 20);
  assert.equal(d.text(), "one that comes back");
  await d.ask("POST", `/${d.id}/publish`);
  await cleanDeliveries(d.bindings);
  assert.deepEqual((await d.ask("GET", `/${d.id}/versions`)).data.map((it) => it.version), [count]);
  assert.equal(d.text(), `text ${count}`);
  // a text that was in a version which is gone can come again
  d.say("text 7");
  await publishDue(d.bindings, null);
  assert.equal(d.text(), "text 7");
});

test("an older version that comes back takes the note of what went wrong with it", options, async () => {
  const d = await delivered();
  d.db.sqlite.exec("UPDATE deliveries SET error = 'The strings are too large for a delivery'");
  assert.equal((await d.ask("GET", "")).data[0].error, "The strings are too large for a delivery");
  const back = await d.ask("POST", `/${d.id}/versions/1/live`);
  assert.deepEqual([back.error, d.row().error, d.text()], [null, null, "một"]);
});

test("an account that reads too much publishes every quarter of an hour", options, async () => {
  const d = await delivered();
  d.db.sqlite.exec(`INSERT INTO usage_daily (day, metric, used) VALUES ('${new Date().toISOString().slice(0, 10)}', 'delivery:user-1', 50000000) ON CONFLICT DO UPDATE SET used = excluded.used`);
  d.say("hai");
  const [{ waits_until, pending }] = (await d.ask("GET", "")).data;
  assert.deepEqual([pending, Math.round((Date.parse(waits_until) - Date.now()) / 60_000)], [true, 15]);
  await publishDue(d.bindings, null);
  assert.equal(d.text(), "một");
  d.db.sqlite.exec(`UPDATE deliveries SET tried_at = '${new Date(Date.now() - 16 * 60_000).toISOString()}'`);
  await publishDue(d.bindings, null);
  assert.equal(d.text(), "hai");
  assert.equal((await d.ask("GET", "")).data[0].waits_until, null);
  // by hand it goes at once
  d.say("ba");
  await d.ask("POST", `/${d.id}/publish`);
  assert.equal(d.text(), "ba");
});

test("only what writes strings counts as a change", options, async () => {
  const d = await delivered();
  const work = [];
  const watch = watchOf(d.bindings, "/v1/projects/core/translations", { waitUntil: (it) => work.push(it) });
  const none = [
    "SELECT * FROM translations", "INSERT INTO translation_history (id) VALUES (1)", "UPDATE projects SET name = ?", "DELETE FROM trashed_keys WHERE id = 1",
    "INSERT INTO api_keys (id) VALUES (1)", "UPDATE users SET updated_at = 1", "INSERT INTO usage_daily (day) VALUES (1)", "UPDATE deliveries SET changes = 1",
  ];
  for (const statement of none) watch.wrote(statement);
  assert.equal(work.length, 0);
  const some = ["INSERT INTO translations (id) VALUES (1)", "INSERT OR IGNORE INTO keys (id) VALUES (1)", "update keys set key = 1", "DELETE FROM languages WHERE id = 1", "WITH a AS (SELECT 1) INSERT INTO key_tags SELECT * FROM a", "DELETE  FROM\n translations"];
  for (const statement of some) {
    const each = [];
    watchOf(d.bindings, "/v1/projects/core/x", { waitUntil: (it) => each.push(it) }).wrote(statement);
    assert.equal(each.length, 1, statement);
    work.push(...each);
  }
  d.db.sqlite.exec("UPDATE deliveries SET changes = changes - 1, automatic = 0");
  await Promise.all(work);
  for (const path of ["/v1/projects", "/v1/projects/core", "/v1/me", "/v1/projects/%/keys"]) assert.equal(watchOf(d.bindings, path, {}), null, path);
});

test("whoever asks waits for the one at work", options, async () => {
  const d = await delivered();
  const taken = await claim(d.db, d.id);
  setTimeout(() => d.db.sqlite.exec("UPDATE deliveries SET claimed_until = NULL"), 700);
  assert.equal(await withDelivery(d.db, d.id, async (it) => it.claimed_until !== taken.claimed_until), true);
  assert.equal(d.row().claimed_until, null);
});

// ---------- who may do it, and what may be in it ----------

test("the address of a delivery is for a key that may read and write, and deleting one for any that may write", options, async () => {
  const d = await delivered();
  const all = [["GET", ""], ["POST", "", { name: "Another" }], ["PATCH", `/${d.id}`, { name: "Other" }], ["PATCH", `/${d.id}`, { new_address: true }], ["POST", `/${d.id}/publish`], ["POST", `/${d.id}/versions/1/live`]];
  for (const scopes of [["write"], ["read"], ["read", "translate"]]) {
    for (const [method, path, body] of all) {
      const { status, body: answer } = await d.answer(method, path, body, { ...KEY, scopes });
      assert.deepEqual([status, answer.error?.code], [403, "forbidden"], `${scopes} ${method} ${path}`);
      assert.doesNotMatch(JSON.stringify(answer), new RegExp(d.row().key));
    }
  }
  // an app that a person let write only is no different
  const app = { type: "user", userId: "user-1", tokenId: "t", scopes: ["write"], oauthClientId: "app-1", oauthClientName: "App" };
  assert.equal((await d.answer("POST", "", {}, app)).status, 403);
  assert.equal(d.count("deliveries"), 1);

  const both = { ...KEY, scopes: ["read", "write"] };
  for (const [method, path, body] of all) assert.ok((await d.answer(method, path, body, both)).status < 300, `${method} ${path}`);
  assert.equal((await d.answer("GET", `/${d.id}/versions`, undefined, { ...KEY, scopes: ["read"] })).status, 200);
  assert.equal((await d.answer("DELETE", `/${d.id}`, undefined, { ...KEY, scopes: ["read"] })).status, 403);
  assert.deepEqual((await d.answer("DELETE", `/${d.id}`, undefined, { ...KEY, scopes: ["write"] })).body, { ok: true });
});

test("the sites of a project are not for a key that only reads", options, async () => {
  const db = database();
  const ask = async (actor) => (await inProject(siteRoutes, db, null, "GET", "/sites", undefined, { actor })).status;
  assert.deepEqual([await ask({ ...KEY, scopes: ["read"] }), await ask({ ...KEY, scopes: ["write"] }), await ask({ ...KEY, scopes: ["read", "write"] })], [403, 403, 200]);
  const app = { type: "user", userId: "user-1", tokenId: "t", scopes: ["read"], oauthClientId: "app-1", oauthClientName: "App" };
  assert.deepEqual([await ask(app), await ask(undefined)], [200, 200]);
});

test("a base text that nobody approved is in no file of a delivery of approved texts", options, async () => {
  const d = await delivered({ state: "reviewed" });
  d.write({
    title: { vi: "một|reviewed", en: "one SECRET|translated" },
    plain: { vi: "chữ|reviewed", en: "a word|reviewed" },
    alone: { vi: "riêng|reviewed" },
    files: { vi: "{n, plural, other {# tệp}}|reviewed", en: "{n, plural, one {# file SECRET} other {# files SECRET}}|translated" },
  });
  const texts = () => Object.values(d.live().files).map((hash) => d.bucket.objects.get(`delivery/d/${d.id}/f/${hash}`)).join("\n");
  for (const format of DELIVERY_FORMATS) {
    const { missing, missing_strings } = await d.ask("PATCH", `/${d.id}`, { format, languages: ["vi"] });
    assert.doesNotMatch(texts(), /SECRET/, format);
    const left = missing.filter(({ reason }) => /beside/.test(reason));
    // what a format does not show is no reason to leave a text out
    const without = { xliff: ["files", "title"], "apple-xliff": ["files", "title"], po: ["files"] }[format] ?? [];
    assert.deepEqual(left.map(({ key }) => key).sort(), without, format);
    assert.ok(missing_strings >= left.length);
    for (const it of left) assert.deepEqual([it.namespace, it.language, it.reason], ["default", "vi", "needs its text in en beside it, and that one is not approved"]);
    // one without a base text has nothing to hide, but Android takes none
    if (/android|compose/.test(format)) assert.ok(missing.some(({ key }) => key === "alone"), format);
    else if (format !== "ios-stringsdict") assert.match(texts(), /riêng/, format);
  }
  // it comes with the approval, also into a delivery that leaves the base language out
  d.write({ title: { en: "one|reviewed" } });
  assert.deepEqual((await d.ask("PATCH", `/${d.id}`, { format: "xliff" })).missing.map(({ key }) => key), ["files"]);
  assert.match(texts(), /<source[^>]*>one<\/source>/);
});

test("a PO file leaves out only what would show a base text that nobody approved", options, async () => {
  const d = await delivered({ format: "po", state: "reviewed", languages: ["vi"] });
  const base = {
    choice: "{g, select, male {he SECRET} other {they SECRET}}",
    place: "{n, selectordinal, one {#st SECRET} other {#th SECRET}}",
    two: "{x, plural, one {SECRET} other {SECRETS}} {y, plural, one {SECRET} other {SECRETS}}",
    files: "{n, plural, one {# file SECRET} other {# files SECRET}}",
    word: "{n, plural, one {# word SECRET} other {# words SECRET}}",
  };
  const vi = { choice: "{g, select, male {Anh} other {Họ}}", place: "{n, selectordinal, other {thứ #}}", two: "cả hai", files: "{n, plural, other {# tệp}}", word: "chữ" };
  d.write(Object.fromEntries(Object.keys(base).map((key) => [key, { en: `${base[key]}|translated`, vi: `${vi[key]}|reviewed` }])));
  const { missing } = await d.ask("POST", `/${d.id}/publish`);
  const file = d.bucket.objects.get(`delivery/d/${d.id}/f/${d.live().files["vi.po"]}`);
  assert.doesNotMatch(file, /SECRET/);
  const left = missing.map(({ key }) => key).sort();
  assert.deepEqual(Object.keys(base).filter((key) => !file.includes(`msgid "${key}"`)).sort(), left);
  for (const key of ["choice", "place", "two"]) assert.ok(!left.includes(key), key);
  assert.ok(left.includes("files"));
});

test("formats that show no base text write the same file without one", options, async () => {
  const strings = [
    { key: "a.title", namespace: "default", texts: { en: "Pay", vi: "Trả {amount}" } },
    { key: "a.files", namespace: "default", texts: { en: "{n, plural, one {# file} other {# files}}", vi: "{n, plural, other {# tệp}}" } },
    { key: "b", namespace: "default", texts: { en: "Only here", vi: "<b>Đậm</b> & 'nháy'" } },
  ];
  const written = async (format, list) => JSON.stringify(await format.write(null, list, ["vi"], "en"));
  for (const id of DELIVERY_FORMATS) {
    const format = fileFormat(id);
    if (needsBaseTexts(format)) continue;
    assert.equal(await written(format, strings), await written(format, strings.map((it) => ({ ...it, texts: { vi: it.texts.vi } }))), id);
  }
});

test("a state that no text at an address has is refused", options, async () => {
  const d = await delivered();
  for (const state of ["untranslated", "translated,untranslated", "new"]) {
    for (const [method, path] of [["POST", ""], ["PATCH", `/${d.id}`]]) {
      const { status, body } = await d.answer(method, path, { state });
      assert.deepEqual([status, body.error.code], [400, "validation"], `${method} ${state}`);
    }
  }
  assert.deepEqual([d.row().state, d.row().version], ["translated,reviewed", 1]);
  assert.equal((await d.ask("PATCH", `/${d.id}`, { state: "" })).state, "translated,reviewed");
});

test("a change that leaves no string keeps the version at the address until somebody publishes", options, async (t) => {
  const d = await delivered();
  const { heard } = hears(t, d.db);
  const { status, body } = await d.answer("PATCH", `/${d.id}`, { tag: "relese-*" });
  assert.deepEqual([status, body.error.code], [400, "would_be_empty"]);
  assert.deepEqual([d.text(), d.row().version, d.row().tag], ["một", 1, "relese-*"]);
  // the list says why at once, and nothing is on its way
  const [{ error, pending }] = (await d.ask("GET", "")).data;
  assert.deepEqual([error, pending], [body.error.message, false]);
  assert.match(error, /no strings any more/);
  // the same once more is refused again, while strings that wait are nothing that another address answers for
  assert.equal((await d.answer("PATCH", `/${d.id}`, { tag: "relese-*" })).status, 400);
  d.db.sqlite.exec("UPDATE deliveries SET changes = changes + 1");
  const only = await d.answer("PATCH", `/${d.id}`, { new_address: true });
  assert.deepEqual([only.status, d.text()], [200, "một"]);
  assert.ok(only.body.url.endsWith(`/p/${d.row().key}`));
  // whoever publishes by hand from now on is told no reason that is over
  const byHand = await d.ask("PATCH", `/${d.id}`, { tag: "", automatic: false });
  assert.deepEqual([byHand.error, byHand.pending, byHand.version], [null, true, 1]);
  assert.equal((await d.answer("PATCH", `/${d.id}`, { tag: "relese-*", automatic: true })).status, 400);
  // taken back, it goes on as before
  const undone = await d.ask("PATCH", `/${d.id}`, { tag: "" });
  assert.deepEqual([undone.version, undone.error, undone.pending], [1, null, false]);
  // with another address in the same request, the answer has it
  const moved = await d.answer("PATCH", `/${d.id}`, { tag: "relese-*", new_address: true });
  assert.deepEqual([moved.status, moved.body.error.code], [400, "would_be_empty"]);
  assert.ok(moved.body.error.details.url.endsWith(`/p/${d.row().key}`));
  assert.deepEqual([d.text(), d.row().version], ["một", 1]);
  // the job does not publish it either
  d.db.sqlite.exec("UPDATE deliveries SET changes = changes + 1");
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), d.row().version], ["một", 1]);
  assert.match(d.row().error, /no strings any more/);
  const after = await d.ask("POST", `/${d.id}/publish`);
  assert.deepEqual([after.version, after.strings, after.error], [2, 0, null]);
  assert.deepEqual((await heard()).map(([, , version]) => version), [2]);
  // one that is empty already may stay so
  assert.equal((await d.ask("PATCH", `/${d.id}`, { tag: "release" })).version, 2);
});

test("a namespace that a delivery names has its files before it has strings", options, async () => {
  const d = await delivered({ namespaces: ["default", "later"] });
  assert.deepEqual(Object.keys(d.live().files), ["en.json", "later/en.json", "later/vi.json", "vi.json"]);
  d.write({ "later/title": { vi: "sau" } });
  await publishDue(d.bindings, null);
  assert.equal(JSON.parse(d.bucket.objects.get(`delivery/d/${d.id}/f/${d.live().files["later/vi.json"]}`)).title, "sau");
});

// ---------- the address, and who hears of it ----------

test("an address stays when storage fails while it gets another one", options, async () => {
  const d = await delivered();
  const { key } = d.row();
  d.bucket.before = async (name) => {
    if (name.startsWith("delivery/k/")) throw new Error("storage is down");
  };
  assert.equal((await d.answer("PATCH", `/${d.id}`, { new_address: true, name: "Other" })).status, 500);
  assert.deepEqual([d.row().key, d.row().name, d.row().claimed_until, d.text()], [key, "Website", null, "một"]);
  d.bucket.before = async () => {};
  await deleteNotedDeliveries(d.bindings);
  assert.deepEqual([d.stored("/k/"), d.count("deleted_deliveries")], [[`delivery/k/${key}`], 0]);

  // the database refuses after the new one is there: it goes again
  d.db.meanwhile((sqlite) => sqlite.exec("CREATE TRIGGER no_move BEFORE UPDATE OF key ON deliveries BEGIN SELECT RAISE(ABORT, 'full'); END"));
  assert.equal((await d.answer("PATCH", `/${d.id}`, { new_address: true })).status, 500);
  assert.equal(d.stored("/k/").length, 2);
  await deleteNotedDeliveries(d.bindings);
  assert.deepEqual([d.stored("/k/"), d.row().key], [[`delivery/k/${key}`], key]);
  d.db.sqlite.exec("DROP TRIGGER no_move");
  const moved = await d.ask("PATCH", `/${d.id}`, { new_address: true });
  assert.ok(!moved.url.includes(key));
  assert.deepEqual([d.stored("/k/").length, d.text()], [1, "một"]);
});

test("publishing by hand puts an address right that lost what it shows", options, async () => {
  const d = await delivered();
  d.bucket.objects.delete(`delivery/k/${d.row().key}`);
  assert.equal((await d.ask("POST", `/${d.id}/publish`)).version, 1);
  assert.equal(d.text(), "một");
});

test("webhooks hear of what is published, by whoever does it, and of nothing else", options, async (t) => {
  const d = await delivered();
  const { heard, ctx } = hears(t, d.db);
  d.say("hai");
  await publishDue(d.bindings, null, { ctx });
  assert.deepEqual(await heard(), [["delivery.published", "core", 2]]);
  // written, and as it was before
  d.say("hai");
  await publishDue(d.bindings, null, { ctx });
  await d.ask("POST", `/${d.id}/publish`);
  await d.ask("POST", `/${d.id}/versions/2/live`);
  assert.deepEqual([await heard(), d.row().version, d.row().changes - d.row().built], [[], 2, 0]);
  await d.ask("POST", `/${d.id}/versions/1/live`);
  await d.ask("POST", `/${d.id}/publish`);
  assert.deepEqual((await heard()).map(([, , version]) => version), [1, 2]);
});

test("a change that comes while others are published goes out with the same request, three rounds at most", options, async (t) => {
  const d = await delivered();
  const { heard, ctx } = hears(t, d.db);
  let n = 1;
  // somebody writes during each publishing, after its strings were read
  d.bucket.before = async (name) => {
    if (name.includes("/v/")) d.say(`text ${++n}`);
  };
  d.say(`text ${n}`);
  await publishDue(d.bindings, "project-1", { ctx });
  assert.deepEqual([(await heard()).map(([, , version]) => version), d.text(), d.row().changes - d.row().built], [[2, 3, 4], "text 3", 1]);
  // the job takes the rest
  d.bucket.before = async () => {};
  await publishDue(d.bindings, null, { ctx });
  assert.deepEqual([d.text(), d.row().version], ["text 4", 5]);
});

test("whoever has worked for 20 seconds begins no other delivery", options, async () => {
  const d = await delivered();
  const { id } = await d.ask("POST", "", { name: "Second" });
  const versions = () => [d.id, id].map((it) => d.db.sqlite.prepare("SELECT version FROM deliveries WHERE id = ?").get(it).version);
  d.say("hai");
  const since = Date.now() - 20_000;
  // the first is always done, so that something moves however late it is
  await publishDue(d.bindings, null, { since });
  assert.deepEqual(versions(), [2, 1]);
  // the one that waits the longest comes first, so the other has its turn although the first changed again
  d.say("ba");
  await publishDue(d.bindings, null, { since });
  assert.deepEqual(versions(), [2, 2]);
  await publishDue(d.bindings, null, { since });
  assert.deepEqual(versions(), [3, 2]);
});

// ---------- an attempt that ends early ----------

test("what an attempt read counts although it failed, and the slow pace goes by attempts", options, async () => {
  const d = await delivered();
  const used = () => d.db.sqlite.prepare("SELECT COALESCE(SUM(used), 0) AS n FROM usage_daily WHERE metric = 'delivery:user-1'").get().n;
  // D1 says how many rows a statement read
  const { prepare, batch } = d.db;
  const counted = (results) => results.map((it) => ({ ...it, meta: { ...it.meta, rows_read: it.results.length } }));
  d.db.batch = async (statements) => counted(await batch(statements));
  d.db.prepare = (sql) => {
    const of = (statement) => ({ ...statement, bind: (...values) => of(statement.bind(...values)), all: async () => counted([await statement.all()])[0] });
    return of(prepare(sql));
  };
  d.say("hai");
  d.bucket.down = new Error("storage is down");
  assert.equal(used(), 0);
  await publishDue(d.bindings, null);
  const once = used();
  assert.ok(once > 0, `${once} rows`);
  d.bucket.down = null;
  d.later();
  // over the limit, an attempt that failed is as good as one that did not
  d.db.sqlite.exec("UPDATE usage_daily SET used = 50000000 WHERE metric = 'delivery:user-1'");
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), used()], ["một", 50_000_000]);
  d.db.sqlite.exec(`UPDATE deliveries SET tried_at = '${new Date(Date.now() - 16 * 60_000).toISOString()}'`);
  await publishDue(d.bindings, null);
  assert.equal(d.text(), "hai");
  // each row counts once
  assert.equal(used() - 50_000_000, once);
  // and those of one that is refused count too
  d.db.sqlite.exec("DELETE FROM translations; UPDATE deliveries SET changes = changes + 1, tried_at = NULL");
  const before = used();
  await publishDue(d.bindings, null);
  assert.match(d.row().error, /no strings any more/);
  assert.ok(used() > before);
});

test("a version that is too large for one attempt is there after some", options, async () => {
  const d = await delivered();
  d.write(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`space${i}/title`, { vi: `text ${i}` }])));
  // storage takes 80 files from each attempt
  let left = 80;
  d.bucket.before = async () => {
    if (left-- <= 0) throw new Error("Too many subrequests");
  };
  let tries = 0;
  for (; d.row().version < 2 && tries < 10; tries++) {
    left = 80;
    await publishDue(d.bindings, null);
    // what went up is in no version yet, and an app sees nothing of it
    if (d.row().version < 2) assert.deepEqual([d.count("delivery_files", "last = 0") > 0, d.text()], [true, "một"]);
    d.later();
  }
  assert.deepEqual([d.row().version, tries], [2, 3]);
  // each file went up once: those of 200 namespaces, one of them for all that are empty, and those of the first version
  assert.equal(new Set(d.bucket.writes).size, d.bucket.writes.filter((name) => !name.includes("/k/")).length + 1);
  assert.equal(d.count("delivery_files", "last IS NOT NULL"), 0);
  assert.deepEqual(new Set(d.stored("/f/").map((name) => name.split("/f/")[1])), new Set(Object.values(d.live().files)));
});

test("an attempt that dies without a word leaves its files to the next", options, async () => {
  const d = await delivered();
  d.write(Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`space${i}/title`, { vi: `text ${i}` }])));
  // its Worker is gone after 100 files: nothing of it runs any more
  let n = 0;
  d.bucket.before = async () => {
    if (++n > 100) await new Promise(() => {});
  };
  publishDue(d.bindings, null);
  // it has six on their way at once
  while (n < 106) await new Promise((resolve) => setImmediate(resolve));
  const noted = d.count("delivery_files", "last = 0");
  assert.ok(noted >= 50, `${noted} are noted`);
  d.bucket.before = async () => {};
  const before = d.bucket.writes.length;
  d.later();
  await publishDue(d.bindings, null);
  assert.equal(d.row().version, 2);
  // the files that were not noted, the version and the address
  assert.ok(d.bucket.writes.length - before <= 121 - noted + 2, `${d.bucket.writes.length - before} writes after ${noted}`);
});

test("files of a version that never came go with the hourly job", options, async () => {
  const d = await delivered();
  const kept = d.stored("");
  d.write({ "a/title": { vi: "một" }, "b/title": { vi: "hai" } });
  d.bucket.before = async (name) => {
    if (name.includes("/v/")) throw new Error("storage is down");
  };
  await publishDue(d.bindings, null);
  assert.ok(d.stored("/f/").length > kept.filter((name) => name.includes("/f/")).length);
  // nobody asks for these strings any more
  d.db.sqlite.exec("DELETE FROM keys WHERE namespace <> 'default'");
  d.later();
  await cleanDeliveries(d.bindings);
  assert.deepEqual([d.stored("").sort(), d.count("delivery_files"), d.row().claimed_until], [kept.sort(), 2, null]);
  d.bucket.before = async () => {};
  await publishDue(d.bindings, null);
  assert.deepEqual([d.row().version, d.text()], [1, "một"]);
});

test("an address never shows a version whose files are gone, or that the delivery does not have", options, async () => {
  const d = await delivered();
  d.say("hai");
  d.bucket.before = async (name) => {
    if (name.includes("/k/")) d.db.meanwhile(() => { throw new Error("the database is down"); });
  };
  await publishDue(d.bindings, null);
  d.bucket.before = async () => {};
  assert.deepEqual([d.text(), d.row().version], ["hai", 1]);
  // cleaning sets it back to the version that the delivery has, before the files of the other one go
  d.later();
  await cleanDeliveries(d.bindings);
  assert.deepEqual([d.text(), d.stored("/f/").length], ["một", 2]);
  // and so does the next attempt, when the strings are again as they were
  d.bucket.before = async (name) => {
    if (name.includes("/k/")) d.db.meanwhile(() => { throw new Error("the database is down"); });
  };
  await publishDue(d.bindings, null);
  d.bucket.before = async () => {};
  d.say("một");
  d.later();
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), d.live().version, d.row().version], ["một", 1, 1]);
  // the next version has the same number and other strings
  d.say("ba");
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), d.row().version, d.row().live], ["ba", 2, 2]);
  await cleanDeliveries(d.bindings);
  assert.equal(d.text(), "ba");
  await d.ask("POST", `/${d.id}/versions/1/live`);
  assert.equal(d.text(), "một");
});

test("a delivery that is deleted or refused while its files go up leaves none", options, async (t) => {
  const unheard = [];
  const listen = (e) => unheard.push(e);
  process.on("unhandledRejection", listen);
  t.after(() => process.off("unhandledRejection", listen));
  const d = await delivered();
  d.write(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`space${i}/title`, { vi: `text ${i}` }])));
  // deleted while the first of them are on their way
  let n = 0;
  d.bucket.before = async () => {
    if (++n === 3) await d.ask("DELETE", `/${d.id}`);
    else await new Promise((resolve) => setTimeout(resolve, 20));
  };
  await publishDue(d.bindings, null);
  d.bucket.before = async () => {};
  await deleteNotedDeliveries(d.bindings);
  assert.deepEqual([d.stored(""), d.count("delivery_files"), d.count("deleted_deliveries")], [[], 0, 0]);

  // some uploads fail at once
  d.bucket.before = async (name) => {
    if (!name.includes("/k/")) throw new Error("storage is down");
  };
  assert.equal((await d.answer("POST", "", {})).status, 500);
  // one that is too large is refused after some of its files went up
  d.bucket.before = async () => {};
  d.write(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`space${i}/title`, { vi: `${i} ${"x".repeat(900_000)}` }])));
  assert.equal((await d.answer("POST", "", {})).body.error.code, "too_large");
  await deleteNotedDeliveries(d.bindings);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual([d.stored(""), d.count("deliveries"), d.count("delivery_files"), d.count("deleted_deliveries")], [[], 0, 0, 0]);
  assert.deepEqual(unheard, []);
});

// ---------- what goes from storage ----------

test("a claim that runs out leaves no version without its files", options, async () => {
  const over = (d) => d.db.sqlite.exec("UPDATE deliveries SET claimed_until = '2020-01-01T00:00:00.000Z'");
  const gone = (d) => Object.values(d.live().files).filter((hash) => !d.bucket.objects.has(`delivery/d/${d.id}/f/${hash}`));
  const isFile = (names) => [names].flat().some((name) => name.includes("/f/"));

  // The job marks a file and dies. Somebody writes its text again, and the claim runs out while it goes up: the next
  // job takes the file away before the attempt has noted it.
  const d = await delivered();
  d.say("hai");
  await publishDue(d.bindings, null);
  d.db.sqlite.exec("UPDATE delivery_versions SET created_at = '2020-01-01T00:00:00.000Z'");
  const take = d.bucket.delete;
  d.bucket.delete = async (names) => {
    if (isFile(names)) throw new Error("storage is down");
    return take(names);
  };
  await assert.rejects(cleanDeliveries(d.bindings), /storage is down/);
  d.bucket.delete = take;
  assert.equal(d.count("delivery_files", "last = -1"), 1);
  d.later();
  d.say("một");
  const put = d.bucket.put;
  d.bucket.put = async (name, value) => {
    await put(name, value);
    if (!isFile(name)) return;
    d.bucket.put = put;
    over(d);
    await cleanDeliveries(d.bindings);
  };
  await publishDue(d.bindings, null);
  d.later();
  await publishDue(d.bindings, null);
  assert.deepEqual([d.text(), d.row().version, gone(d)], ["một", 3, []]);

  // The job takes longer than its claim, and a publishing brings the text back whose file is about to go
  const e = await delivered();
  e.say("hai");
  await publishDue(e.bindings, null);
  e.db.sqlite.exec("UPDATE delivery_versions SET created_at = '2020-01-01T00:00:00.000Z'");
  const { batch } = e.db;
  e.db.batch = async (statements) => {
    const results = await batch.call(e.db, statements);
    if (e.count("delivery_files", "last = -1")) {
      e.db.batch = batch;
      over(e);
      e.say("một");
      await publishDue(e.bindings, null);
    }
    return results;
  };
  await cleanDeliveries(e.bindings);
  assert.deepEqual([e.text(), e.row().version, gone(e)], ["một", 3, []]);

  // The same while storage deletes it. Nothing can keep the file then, so the next job puts it there again, for good.
  const f = await delivered();
  f.say("hai");
  await publishDue(f.bindings, null);
  f.db.sqlite.exec("UPDATE delivery_versions SET created_at = '2020-01-01T00:00:00.000Z'");
  const drop = f.bucket.delete;
  f.bucket.delete = async (names) => {
    if (isFile(names)) {
      f.bucket.delete = drop;
      over(f);
      f.say("một");
      await publishDue(f.bindings, null);
    }
    return drop(names);
  };
  await cleanDeliveries(f.bindings);
  await publishDue(f.bindings, null);
  assert.deepEqual([f.text(), f.row().version, gone(f)], ["một", 3, []]);
  await cleanDeliveries(f.bindings);
  assert.deepEqual([f.text(), gone(f)], ["một", []]);
});

test("whoever is at work for long holds the delivery anew, also with nothing to put into storage", options, async (t) => {
  const d = await delivered();
  d.say("một");
  const delivery = await claim(d.db, d.id);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  // each language takes 50 seconds to read
  const { prepare } = d.db;
  const held = [];
  d.db.prepare = (text) => {
    if (/FROM translations t JOIN keys k/.test(text)) {
      t.mock.timers.tick(50_000);
      held.push(Date.parse(d.row().claimed_until) > Date.now());
    }
    return prepare.call(d.db, text);
  };
  await publish(d.bindings, delivery, ITSELF);
  assert.deepEqual(held, [true, true]);
});

test("a file that went up although storage said otherwise goes with the hourly job", options, async () => {
  const d = await delivered();
  d.say("only this once");
  const { put } = d.bucket;
  d.bucket.put = async (name, value) => {
    await put(name, value);
    if (!name.includes("/f/")) return;
    d.bucket.put = put;
    throw new Error("the connection was lost");
  };
  await publishDue(d.bindings, null);
  d.later();
  d.say("another text");
  await publishDue(d.bindings, null);
  assert.equal(d.text(), "another text");
  await cleanDeliveries(d.bindings);
  const known = d.db.sqlite.prepare("SELECT hash FROM delivery_files").all().map(({ hash }) => hash);
  assert.deepEqual(d.stored("/f/").map((name) => name.split("/f/")[1]).sort(), known.sort());
});

test("the days of a version count from when the next one replaced it", options, async () => {
  const d = await delivered();
  const made = (number, days) => d.db.prepare("UPDATE delivery_versions SET created_at = ? WHERE number = ?").bind(new Date(Date.now() - days * DAY).toISOString(), number).run();
  for (const text of ["hai", "ba", "bốn"]) {
    d.say(text);
    await publishDue(d.bindings, null);
  }
  // the third was at the address for a year, until an hour ago
  for (const [number, days] of [[1, 500], [2, 400], [3, 365], [4, 0.04]]) await made(number, days);
  await cleanDeliveries(d.bindings);
  assert.deepEqual((await d.ask("GET", `/${d.id}/versions`)).data.map((it) => it.version), [4, 3]);
  await d.ask("POST", `/${d.id}/versions/3/live`);
  assert.equal(d.text(), "ba");
  await d.ask("POST", `/${d.id}/publish`);
  await made(4, 91);
  d.say("năm");
  await publishDue(d.bindings, null);
  await cleanDeliveries(d.bindings);
  assert.deepEqual((await d.ask("GET", `/${d.id}/versions`)).data.map((it) => it.version), [5, 4]);
});

test("every delivery has its old versions cleaned, however many there are", options, async () => {
  const d = await delivered();
  const [version, live] = [d.db.sqlite.prepare("SELECT * FROM delivery_versions").get(), d.row()];
  const insert = (table, row) => d.db.sqlite.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`).run(...Object.values(row));
  // 60 busy ones get two versions too many before each run
  const busy = Array.from({ length: 60 }, (_, i) => `busy-${String(i).padStart(2, "0")}`);
  for (const id of busy) insert("deliveries", { ...live, id, key: id, version: 0, live: 0 });
  const goOn = (more) => {
    for (const id of busy) {
      const { version: last } = d.db.sqlite.prepare("SELECT version FROM deliveries WHERE id = ?").get(id);
      for (let i = 1; i <= more; i++) insert("delivery_versions", { ...version, delivery_id: id, number: last + i });
      d.db.sqlite.prepare("UPDATE deliveries SET version = version + ?1, live = version + ?1 WHERE id = ?2").run(more, id);
    }
  };
  goOn(VERSIONS_KEPT + 1);
  for (let run = 0; run < 6; run++) {
    await cleanDeliveries(d.bindings);
    goOn(2);
  }
  const most = d.db.sqlite.prepare("SELECT MAX(n) AS n FROM (SELECT COUNT(*) AS n FROM delivery_versions GROUP BY delivery_id)").get().n;
  assert.ok(most <= VERSIONS_KEPT + 6, `one has ${most} versions`);
});

test("a version that loses its files is no longer one to go back to", options, async () => {
  const d = await delivered();
  d.write(Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`space${i}/title`, { vi: `text ${i}` }])));
  await d.ask("PATCH", `/${d.id}`, { languages: ["vi"] });
  d.db.sqlite.exec("DELETE FROM keys WHERE namespace <> 'default'");
  await d.ask("POST", `/${d.id}/publish`);
  assert.equal(d.row().version, 3);
  // more files than one run takes
  d.db.sqlite.exec(`UPDATE delivery_versions SET created_at = '${new Date(Date.now() - 100 * DAY).toISOString()}'`);
  const all = d.stored("/f/").length;
  await cleanDeliveries(d.bindings);
  assert.equal(d.stored("/f/").length, all - 1000);
  assert.deepEqual((await d.ask("GET", `/${d.id}/versions`)).data.map((it) => it.version), [3]);
  assert.equal((await d.answer("POST", `/${d.id}/versions/2/live`)).status, 404);
  // a text whose file is on its way out comes back with a file
  d.write(Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`space${i}/title`, { vi: `text ${i}` }])));
  await publishDue(d.bindings, null);
  for (const hash of Object.values(d.live().files)) assert.ok(d.bucket.objects.has(`delivery/d/${d.id}/f/${hash}`));
  await cleanDeliveries(d.bindings);
  for (const hash of Object.values(d.live().files)) assert.ok(d.bucket.objects.has(`delivery/d/${d.id}/f/${hash}`));
  assert.equal(d.stored("/f/").length, new Set(Object.values(d.live().files)).size);
});
