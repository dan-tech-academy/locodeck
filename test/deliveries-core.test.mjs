// Publishing in process, with a database in memory and a storage that can fail: two that publish at once, what a
// request leaves behind, versions that get too old, and the files of deliveries that are gone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_SQLITE, database, inProject } from "./sqlite-d1.mjs";

const options = { skip: NO_SQLITE };
const { claim, publish, publishDue, withDelivery, ITSELF } = NO_SQLITE ? {} : await import("../worker/delivery/publish.ts");
const { VERSIONS_KEPT, cleanDeliveries, deleteNotedDeliveries } = NO_SQLITE ? {} : await import("../worker/delivery/clean.ts");
const { deliveryRoutes } = NO_SQLITE ? {} : await import("../worker/routes/deliveries.ts");
const { watchOf } = NO_SQLITE ? {} : await import("../worker/delivery/watch.ts");
const { deleteProjects } = NO_SQLITE ? {} : await import("../worker/deletion.ts");

const DAY = 86_400_000;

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
  const ask = async (method, path, body) => {
    const res = await inProject(deliveryRoutes, db, null, method, `/deliveries${path}`, body, { vars });
    assert.ok(res.status < 300, `${method} ${path}: ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const made = await ask("POST", "", body);
  const row = () => db.sqlite.prepare("SELECT * FROM deliveries WHERE id = ?").get(made.id);
  const live = () => JSON.parse(bucket.objects.get(`delivery/k/${row().key}`) ?? "null");
  const text = () => JSON.parse(bucket.objects.get(`delivery/d/${made.id}/f/${live().files["vi.json"]}`)).title;
  return { db, bucket, bindings: { ...vars, DB: db }, id: made.id, ask, say, row, live, text };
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
  await publishDue(d.bindings, null);
  assert.equal(d.text(), "một");
  d.db.sqlite.exec(`UPDATE deliveries SET published_at = '${new Date(Date.now() - 16 * 60_000).toISOString()}'`);
  await publishDue(d.bindings, null);
  assert.equal(d.text(), "hai");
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
