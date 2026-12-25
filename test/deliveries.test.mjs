// Deliveries: strings at an address of their own. The first tests run against the test server, which serves the
// files itself; the last ones play storage and the cache for the Worker of the address (cdn/worker.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { BASE, call, join, newProject, signUp } from "./strings-api.mjs";
import { liveObject, serveDelivery } from "../worker/delivery/serve.ts";
import worker from "../cdn/worker.ts";

const owner = await signUp("deliveries");
const problem = ({ status, body }) => [status, body.error?.code];

async function shop(name, languages = ["vi"]) {
  const p = await newProject(owner, name, languages);
  await p.write({
    "default/title": { en: "Pay", vi: "Trả tiền" },
    "default/nav.home": { en: "Home", vi: "Trang chủ" },
    "checkout/total": { en: "Total: {sum}", vi: "Tổng: {sum}" },
  });
  return p;
}
const file = async (url, name, headers = {}) => {
  const res = await fetch(`${url}/${name}`, { headers });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: text && res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
};
// The address asks storage every ten seconds.
async function shows(url, name, wanted, seconds = 40) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    last = await file(url, name);
    if (wanted(last)) return last;
    await delay(400);
  }
  assert.fail(`${name} stays ${last.status} ${last.text}`);
}
const only = async (p, id) => (await p.ok("GET", "/deliveries")).data.find((it) => !id || it.id === id);

test("a delivery is at its address as soon as it is made", async () => {
  const p = await shop("delivery-new");
  const made = await p.ok("POST", "/deliveries", { name: "Shop" });
  assert.deepEqual(
    { ...made, id: 0, url: 0, published_at: 0, created_at: 0 },
    { id: 0, name: "Shop", url: 0, format: "json", extension: "json", languages: null, namespaces: null, tag: null, state: "translated,reviewed", automatic: true, version: 1, live_version: 1, held: false, pending: false, waits_until: null, published_at: 0, files: 4, strings: 6, bytes: made.bytes, missing_strings: 0, missing: [], error: null, created_at: 0 },
  );
  assert.match(made.url, new RegExp(`^${BASE}/p/[A-Za-z0-9_-]{22}$`));

  const vi = await file(made.url, "vi.json", { origin: "https://shop.example" });
  assert.equal(vi.status, 200);
  assert.deepEqual(vi.json, { nav: { home: "Trang chủ" }, title: "Trả tiền" });
  assert.deepEqual((await file(made.url, "checkout/en.json")).json, { total: "Total: {sum}" });
  assert.deepEqual(
    ["access-control-allow-origin", "cache-control", "content-type", "x-content-type-options", "content-security-policy"].map((name) => vi.headers.get(name)),
    ["*", "public, max-age=15, must-revalidate", "application/json; charset=utf-8", "nosniff", "default-src 'none'; sandbox"],
  );
  const index = (await file(made.url, "index.json")).json;
  assert.deepEqual([index.version, index.languages, Object.keys(index.files)], [1, ["en", "vi"], ["checkout/en.json", "checkout/vi.json", "en.json", "vi.json"]]);
  // nothing that names the project or somebody in it
  assert.deepEqual(Object.keys(index).sort(), ["files", "languages", "published_at", "version"]);

  // a browser that has the file is told so, also when the way there made its tag a weak one
  const tag = vi.headers.get("etag");
  for (const known of [tag, `W/${tag}`, `"other", W/${tag}`, "*"]) {
    const again = await file(made.url, "vi.json", { "if-none-match": known });
    assert.deepEqual([again.status, again.text, again.headers.get("etag"), again.headers.get("access-control-allow-origin")], [304, "", tag, "*"], known);
  }
  assert.equal((await file(made.url, "vi.json", { "if-none-match": '"other"' })).status, 200);
  const head = await fetch(`${made.url}/vi.json`, { method: "HEAD" });
  assert.deepEqual([head.status, await head.text()], [200, ""]);
  const ask = await fetch(`${made.url}/vi.json`, { method: "OPTIONS", headers: { origin: "https://shop.example", "access-control-request-method": "GET", "access-control-request-headers": "x-any" } });
  assert.deepEqual([ask.status, ask.headers.get("access-control-allow-origin")], [204, "*"]);
  assert.equal((await fetch(`${made.url}/vi.json`, { method: "POST" })).status, 405);
  for (const name of ["fr.json", "checkout", "checkout/fr.json", "%", "__proto__", "constructor", "../vi.json", "vi.json/"]) {
    const none = await file(made.url, name);
    assert.deepEqual([none.status, none.headers.get("access-control-allow-origin")], [404, "*"], name);
  }
  assert.equal((await file(`${BASE}/p/${"A".repeat(22)}`, "vi.json")).status, 404);
});

test("whatever writes a string brings it to the address", { concurrency: true }, async (t) => {
  // Each way to change a string has a project of its own, and says what the Vietnamese file has then.
  const ways = {
    "a text": async (p) => (await p.ok("PUT", "/translations", { key: "title", language: "vi", text: "Thanh toán" }), { title: "Thanh toán" }),
    "many texts": async (p) => (await p.write({ "default/title": { vi: "Thanh toán" }, "default/new": { vi: "Mới" } }), { title: "Thanh toán", new: "Mới" }),
    "a text that goes": async (p) => (await p.ok("PUT", "/translations", { key: "title", language: "vi", text: "" }), { title: undefined }),
    "a tool of an agent": async (p) => {
      const args = { project: p.slug, items: [{ key: "title", language: "vi", text: "Từ công cụ" }] };
      const res = await fetch(`${BASE}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_translations", arguments: args } }),
      });
      const text = await res.text();
      assert.ok(res.ok && !text.includes('"isError":true'), text);
      return { title: "Từ công cụ" };
    },
    "an import": async (p) => (await p.ok("POST", "/import", { format: "json", language: "vi", data: { title: "Từ tệp" } }), { title: "Từ tệp" }),
    "a new name": async (p) => (await p.ok("PATCH", "/keys/title", { key: "pay" }), { title: undefined, pay: "Trả tiền" }),
    "the trash": async (p) => (await p.ok("DELETE", "/keys/title"), { title: undefined }),
    "out of the trash": async (p) => {
      await p.ok("DELETE", "/keys/title");
      const [{ id }] = (await p.ok("GET", "/trash")).data;
      await p.ok("POST", "/trash/restore", { ids: [id] });
      await p.write({ "default/after": { vi: "Sau" } });
      return { title: "Trả tiền", after: "Sau" };
    },
    "an action on many": async (p) => (await p.ok("POST", "/bulk", { action: "copy", from: "en", languages: ["vi"], filter: {} }), { title: "Pay" }),
    "an action that is taken back": async (p) => {
      const { operation } = await p.ok("POST", "/bulk", { action: "copy", from: "en", languages: ["vi"], filter: {} });
      await p.ok("POST", `/operations/${operation}/undo`);
      await p.write({ "default/after": { vi: "Sau" } });
      return { title: "Trả tiền", after: "Sau" };
    },
    "the memory": async (p) => {
      await p.ok("PUT", "/translations", { key: "title", language: "vi", text: "Trả tiền", state: "reviewed" });
      await p.ok("POST", "/keys", { key: "pay" });
      await p.ok("PUT", "/translations", { key: "pay", language: "en", text: "Pay" });
      return { pay: "Trả tiền" };
    },
  };
  await Promise.all(
    Object.entries(ways).map(([name, change], i) =>
      t.test(name, async () => {
        const p = await shop(`delivery-way-${i}`);
        const { url } = await p.ok("POST", "/deliveries", {});
        const wanted = await change(p);
        const { json } = await shows(url, "vi.json", ({ json }) => json && Object.entries(wanted).every(([key, text]) => json[key] === text));
        assert.equal(json.nav.home === undefined, false);
      }),
    ),
  );
});

test("languages and namespaces come and go", async () => {
  const p = await shop("delivery-languages", ["vi", "de"]);
  const all = await p.ok("POST", "/deliveries", { name: "All" });
  const some = await p.ok("POST", "/deliveries", { name: "Some", languages: ["VI", "de"], namespaces: ["checkout"], format: "flat-yaml" });
  assert.deepEqual([some.languages, some.namespaces, some.files, some.strings], [["de", "vi"], ["checkout"], 2, 1]);
  // a language without a text has its file, so that an app which asks for it gets an answer
  assert.deepEqual((await file(all.url, "de.json")).json, {});
  assert.equal((await file(some.url, "checkout/vi.yaml")).text, 'total: "Tổng: {sum}"\n');
  assert.equal((await file(some.url, "checkout/en.yaml")).status, 404);

  await p.ok("POST", "/languages", { tag: "fr" });
  await p.ok("DELETE", "/languages/de");
  await shows(all.url, "index.json", ({ json }) => json.languages.join() === "en,fr,vi");
  assert.deepEqual((await only(p, some.id)).languages, ["vi"]);
  await shows(some.url, "index.json", ({ json }) => json.languages.join() === "vi");
});

test("tags and states pick the strings, and a tag that gets another name still does", async () => {
  const p = await shop("delivery-tags");
  await p.ok("PATCH", "/keys/title", { tags: ["web"] });
  await p.ok("PUT", "/translations", { key: "title", language: "vi", text: "Trả tiền", state: "reviewed" });
  const web = await p.ok("POST", "/deliveries", { tag: "web, -draft", state: "reviewed" });
  assert.deepEqual([web.tag, web.state, web.strings], ["web, -draft", "reviewed", 1]);
  assert.deepEqual((await file(web.url, "vi.json")).json, { title: "Trả tiền" });

  await p.ok("PATCH", "/tags/web", { tag: "site" });
  await p.ok("PATCH", "/keys/nav.home", { tags: ["site"] });
  await p.ok("PUT", "/translations", { key: "nav.home", language: "vi", text: "Trang chủ", state: "reviewed" });
  await shows(web.url, "vi.json", ({ json }) => json.title && json.nav?.home);
  assert.equal((await only(p)).tag, "site, -draft");

  // a delivery that would lose every string keeps the last version until somebody means it
  await p.ok("DELETE", "/tags/site");
  let row;
  for (let i = 0; i < 40 && !(row = await only(p)).error; i++) await delay(250);
  assert.match(row.error, /no strings any more/);
  assert.equal((await file(web.url, "vi.json")).json.title, "Trả tiền");
  const empty = await p.ok("POST", `/deliveries/${web.id}/publish`);
  assert.deepEqual([empty.strings, empty.error], [0, null]);
});

test("an older version comes back and stays until somebody publishes", async () => {
  const p = await shop("delivery-back");
  const { id, url } = await p.ok("POST", "/deliveries", {});
  await p.write({ "default/title": { vi: "Hai" } });
  await shows(url, "vi.json", ({ json }) => json.title === "Hai");
  const versions = (await p.ok("GET", `/deliveries/${id}/versions`)).data;
  assert.deepEqual(
    versions.map(({ version, live, by, files, strings, changed, changed_files }) => ({ version, live, by, files, strings, changed, changed_files })),
    [
      { version: 2, live: true, by: { type: "delivery", name: null }, files: 4, strings: 6, changed: ["vi.json"], changed_files: 1 },
      { version: 1, live: false, by: { type: "user", name: "deliveries" }, files: 4, strings: 6, changed: ["checkout/en.json", "checkout/vi.json", "en.json", "vi.json"], changed_files: 4 },
    ],
  );

  const held = await p.ok("POST", `/deliveries/${id}/versions/1/live`);
  assert.deepEqual([held.version, held.live_version, held.held], [2, 1, true]);
  await shows(url, "vi.json", ({ json }) => json.title === "Trả tiền");
  await p.write({ "default/title": { vi: "Ba" } });
  await delay(5000);
  assert.deepEqual([(await only(p)).pending, (await only(p)).live_version], [true, 1]);
  assert.equal((await file(url, "vi.json")).json.title, "Trả tiền");

  const on = await p.ok("POST", `/deliveries/${id}/publish`);
  assert.deepEqual([on.version, on.live_version, on.held, on.pending], [3, 3, false, false]);
  await shows(url, "vi.json", ({ json }) => json.title === "Ba");
  // nothing changed since, so there is nothing new to publish
  assert.equal((await p.ok("POST", `/deliveries/${id}/publish`)).version, 3);
  // back and forth without a change ends at the newest one there is
  await p.ok("POST", `/deliveries/${id}/versions/2/live`);
  assert.deepEqual([(await p.ok("POST", `/deliveries/${id}/publish`)).live_version, (await only(p)).version], [3, 3]);
  assert.deepEqual(problem(await p.api("POST", `/deliveries/${id}/versions/9/live`)), [404, "not_found"]);
  assert.deepEqual(problem(await p.api("POST", `/deliveries/${id}/versions/x/live`)), [400, "validation"]);
});

test("a delivery that goes out by hand, another address, and one that is deleted", async () => {
  const p = await shop("delivery-hand");
  const made = await p.ok("POST", "/deliveries", { automatic: false });
  await p.write({ "default/title": { vi: "Hai" } });
  await delay(4500);
  assert.deepEqual([(await only(p)).version, (await only(p)).pending], [1, true]);
  await p.ok("POST", `/deliveries/${made.id}/publish`);
  await shows(made.url, "vi.json", ({ json }) => json.title === "Hai");

  const moved = await p.ok("PATCH", `/deliveries/${made.id}`, { new_address: true, name: "Moved" });
  assert.notEqual(moved.url, made.url);
  assert.equal(moved.name, "Moved");
  assert.equal((await file(moved.url, "vi.json")).json.title, "Hai");
  await shows(made.url, "vi.json", ({ status }) => status === 404);

  assert.deepEqual(await p.ok("DELETE", `/deliveries/${made.id}`), { ok: true });
  await shows(moved.url, "vi.json", ({ status }) => status === 404);
  assert.deepEqual((await p.ok("GET", "/deliveries")).data, []);

  // and with the project
  const last = await p.ok("POST", "/deliveries", {});
  assert.equal((await file(last.url, "vi.json")).status, 200);
  assert.equal((await call(owner.token, "DELETE", `/v1/projects/${p.slug}`)).status, 200);
  await shows(last.url, "vi.json", ({ status }) => status === 404);
});

test("changing what is in a delivery publishes it", async () => {
  const p = await shop("delivery-edit");
  const { id, url } = await p.ok("POST", "/deliveries", {});
  const edited = await p.ok("PATCH", `/deliveries/${id}`, { format: "android-xml", languages: ["vi"] });
  assert.deepEqual([edited.version, edited.format, edited.files, edited.extension], [2, "android-xml", 2, "xml"]);
  const { text, headers } = await shows(url, "vi.xml", ({ status }) => status === 200);
  assert.match(text, /<string name="title">Trả tiền<\/string>/);
  // Android has no plural in such a text, so the string is not in the file, and the delivery says so
  await p.write({ "default/files": { en: "{n, plural, one {# file} other {# files}} of {m, plural, one {# box} other {# boxes}}", vi: "{n, plural, other {# tệp}} của {m, plural, other {# hộp}}" } });
  const { missing_strings, missing } = await p.ok("POST", `/deliveries/${id}/publish`);
  assert.deepEqual([missing_strings, missing[0].key, missing[0].language, missing[0].namespace], [1, "files", "vi", "default"]);
  assert.match(missing[0].reason, /\w/);
  assert.equal(headers.get("content-type"), "application/xml; charset=utf-8");
  assert.equal((await p.ok("PATCH", `/deliveries/${id}`, { name: "Only a name" })).version, 2);
  assert.deepEqual((await p.ok("PATCH", `/deliveries/${id}`, { languages: null })).languages, null);
});

test("what a request may say, and who may ask", async () => {
  const p = await shop("delivery-rights");
  for (const body of [{ name: "" }, { format: "csv" }, { format: "xlsx" }, { format: "none" }, { languages: [] }, { languages: "vi" }, { namespaces: [1] }, { state: "new" }, { automatic: "yes" }]) {
    assert.deepEqual(problem(await p.api("POST", "/deliveries", body)), [400, "validation"], JSON.stringify(body));
  }
  assert.deepEqual(problem(await p.api("POST", "/deliveries", { languages: ["fr"] })), [404, "not_found"]);
  const { id } = await p.ok("POST", "/deliveries", {});

  const editor = await join(owner, p, "delivery-editor", "edit");
  assert.equal((await p.ok("GET", "/deliveries", undefined, editor.token)).data.length, 1);
  assert.equal((await p.ok("GET", `/deliveries/${id}/versions`, undefined, editor.token)).data.length, 1);
  const writes = [["POST", "", {}], ["PATCH", `/${id}`, { name: "x" }], ["DELETE", `/${id}`], ["POST", `/${id}/publish`], ["POST", `/${id}/versions/1/live`]];
  for (const [method, path, body] of writes) {
    assert.deepEqual(problem(await p.api(method, `/deliveries${path}`, body, editor.token)), [403, "forbidden"], method + path);
    assert.deepEqual(problem(await p.api(method, `/deliveries${path}`, body, await p.key("read"))), [403, "forbidden"], method + path);
    // the address would show it what it may not read
    if (method !== "DELETE") assert.deepEqual(problem(await p.api(method, `/deliveries${path}`, body, await p.key("write"))), [403, "forbidden"], method + path);
    assert.deepEqual(problem(await p.api(method, `/deliveries${path}`, body, (await signUp("delivery-stranger")).token)), [404, "not_found"], method + path);
  }
  for (let i = 1; i < 10; i++) await p.ok("POST", "/deliveries", { name: `D${i}` });
  assert.deepEqual(problem(await p.api("POST", "/deliveries", {})), [409, "limit_reached"]);
});

// ---------- the Worker of the address ----------

const KEY = "k".repeat(22);
const LIVE = { delivery: "d1", version: 3, published_at: "2026-12-24T00:00:00.000Z", languages: ["vi"], strings: 1, content_type: "application/json; charset=utf-8", files: { "vi.json": "ab".repeat(32), "a b/vi.json": "cd".repeat(32) } };

function location(objects) {
  const reads = [];
  const entries = new Map();
  const work = [];
  return {
    reads,
    entries,
    settle: () => Promise.all(work.splice(0)),
    storage: {
      get: async (name) => {
        reads.push(name);
        if (objects[name] instanceof Error) throw objects[name];
        return name in objects ? { text: async () => objects[name] } : null;
      },
    },
    cache: { match: async (name) => entries.get(name)?.clone(), put: async (name, response) => void entries.set(name, response) },
    waitUntil: (it) => work.push(it),
  };
}
const objects = { [liveObject(KEY)]: JSON.stringify(LIVE), [`delivery/d/d1/f/${"ab".repeat(32)}`]: '{"a":1}', [`delivery/d/d1/f/${"cd".repeat(32)}`]: '{"b":2}' };
const get = (path, headers) => new Request(`https://cdn.example/p/${path}`, { headers });

test("the address asks storage once for each file, and for what is live every ten seconds", async () => {
  const at = location(objects);
  for (let i = 0; i < 3; i++) {
    const res = await serveDelivery(get(`${KEY}/vi.json`), at);
    assert.deepEqual([res.status, await res.text()], [200, '{"a":1}']);
    await at.settle();
  }
  assert.deepEqual(at.reads, [liveObject(KEY), `delivery/d/d1/f/${"ab".repeat(32)}`]);
  const ages = [...at.entries.values()].map((it) => it.headers.get("cache-control"));
  assert.deepEqual(ages, ["max-age=10", "max-age=2592000"]);
  // that there is nothing is kept as well, so that asking for it costs nothing
  for (let i = 0; i < 3; i++) {
    assert.equal((await serveDelivery(get(`${"x".repeat(22)}/vi.json`), at)).status, 404);
    await at.settle();
  }
  assert.equal(at.reads.length, 3);
  assert.equal(await (await serveDelivery(get(`${KEY}/a%20b/vi.json`), at)).text(), '{"b":2}');
});

test("the index has another tag whenever something else is in it", async () => {
  const index = async (live, tag) => {
    const res = await serveDelivery(get(`${KEY}/index.json`, tag && { "if-none-match": tag }), location({ [liveObject(KEY)]: JSON.stringify({ ...LIVE, ...live }) }));
    return [res.status, res.headers.get("etag")];
  };
  const [status, tag] = await index({});
  assert.equal(status, 200);
  assert.deepEqual(await index({}, `W/${tag}`), [304, tag]);
  // the same number with other files, after a publishing that failed at its end
  const [again, other] = await index({ files: { "vi.json": "ef".repeat(32) } }, tag);
  assert.deepEqual([again, other !== tag], [200, true]);
});

test("one address cannot ask without end, and a limiter that is down stops nobody", async () => {
  const client = { "cf-connecting-ip": "192.0.2.1" };
  const asked = [];
  const limited = await serveDelivery(get(`${KEY}/vi.json`, client), { ...location(objects), limiter: { limit: async ({ key }) => (asked.push(key), { success: false }) } });
  assert.deepEqual([limited.status, limited.headers.get("retry-after"), limited.headers.get("cache-control"), asked], [429, "10", "no-store", ["192.0.2.1"]]);
  // a home has a /64 of IPv6, so its addresses count together
  for (const address of ["2001:db8:1:2::1", "2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:3::1"]) {
    await serveDelivery(get(`${KEY}/vi.json`, { "cf-connecting-ip": address }), { ...location(objects), limiter: { limit: async ({ key }) => (asked.push(key), { success: true }) } });
  }
  assert.deepEqual([asked[1] === asked[2], asked[2] === asked[3]], [true, false], asked.join());
  const down = await serveDelivery(get(`${KEY}/vi.json`, client), { ...location(objects), limiter: { limit: async () => Promise.reject(new Error("down")) } });
  assert.equal(down.status, 200);
});

test("the Worker of the address has nothing else", async () => {
  const at = location(objects);
  globalThis.caches ??= { default: at.cache };
  const ask = (path) => worker.fetch(new Request(`https://cdn.example${path}`), { STORAGE: at.storage, HOME: "https://app.example/docs" }, { waitUntil: at.waitUntil });
  assert.equal(await (await ask(`/p/${KEY}/vi.json`)).text(), '{"a":1}');
  assert.deepEqual([(await ask("/")).status, (await ask("/")).headers.get("location")], [302, "https://app.example/docs"]);
  for (const path of ["/project/key/image", "/delivery/k/x", "/p/", "/p/short/vi.json"]) assert.equal((await ask(path)).status, 404, path);
});
