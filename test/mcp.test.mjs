import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const MCP_URL = new URL("/mcp", BASE);

const ALL_TOOLS = [
  "add_language",
  "create_project",
  "delete_key",
  "export_translations",
  "get_glossary",
  "get_project",
  "get_translation_history",
  "import_translations",
  "list_projects",
  "list_translations",
  "machine_translate",
  "review_translation",
  "run_qa",
  "set_translations",
  "update_glossary",
  "update_key",
  "update_project",
];

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// raw JSON-RPC over HTTP, for transport details the SDK hides
async function rpc(token, body, { method = "POST", headers = {} } = {}) {
  const res = await fetch(MCP_URL, {
    method,
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, headers: res.headers, text, body: parsed };
}

async function connect(token) {
  const client = new Client({ name: "locodeck-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(MCP_URL, {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return { client, transport };
}

async function ok(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  assert.ok(!res.isError, `${name} failed: ${res.content?.[0]?.text}`);
  assert.equal(res.content[0].type, "text");
  assert.deepEqual(JSON.parse(res.content[0].text), res.structuredContent);
  return res.structuredContent;
}

async function toolError(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  assert.equal(res.isError, true, `${name} should fail`);
  return res.content[0].text;
}

const state = {};

test("mcp setup: user with a personal access token", async () => {
  const signup = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: "mcp@example.com", password: "password123", name: "MCP" },
  });
  assert.equal(signup.status, 201);
  state.token = signup.body.token;
});

test("initialize negotiates the latest protocol and lists every tool for a signed-in user", async () => {
  const { client, transport } = await connect(state.token);
  assert.equal(transport.protocolVersion, "2025-11-25");
  assert.equal(client.getServerVersion().name, "locodeck");
  assert.ok(client.getServerCapabilities().tools);
  assert.match(client.getInstructions(), /set_translations/);

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ALL_TOOLS);
  for (const t of tools) {
    assert.equal(t.inputSchema.type, "object", t.name);
    assert.ok(t.title && t.description, t.name);
    assert.equal(typeof t.annotations.readOnlyHint, "boolean", t.name);
  }
  assert.equal(tools.find((t) => t.name === "delete_key").annotations.destructiveHint, true);
  await client.close();
});

test("tools cover the translation workflow end to end", async () => {
  const { client } = await connect(state.token);
  const created = await ok(client, "create_project", { name: "MCP Demo", slug: "mcp-demo", base_language: "en" });
  assert.equal(created.slug, "mcp-demo");
  const project = "mcp-demo";
  // without an ID a second one of the same name is numbered, and with one that is taken it is refused
  assert.equal((await ok(client, "create_project", { name: "MCP Demo" })).slug, "mcp-demo-2");
  const taken = await client.callTool({ name: "create_project", arguments: { name: "MCP Demo", slug: "mcp-demo" } });
  assert.equal(taken.isError, true);
  assert.match(taken.content[0].text, /already taken/);

  const listed = await ok(client, "list_projects");
  assert.ok(listed.data.some((p) => p.slug === project));

  await ok(client, "add_language", { project, tag: "vi", name: "Vietnamese" });

  const base = await ok(client, "set_translations", {
    project,
    language: "en",
    items: [
      { key: "home.title", text: "Home" },
      { key: "cart.count", text: "{count, plural, one {# item} other {# items}}" },
      { key: "legal.terms", text: "Terms", namespace: "legal" },
    ],
  });
  assert.equal(base.results.length, 2, "one import per language/namespace pair");
  assert.equal(base.results.reduce((n, r) => n + r.created_keys, 0), 3);

  await ok(client, "set_translations", { project, items: [{ key: "home.title", text: "Trang chủ", language: "vi" }] });

  const missing = await ok(client, "list_translations", { project, missing: true });
  assert.deepEqual(missing.languages, ["vi"], "defaults to the non-base languages");
  const cart = missing.data.find((r) => r.key === "cart.count");
  assert.equal(cart.base_text, "{count, plural, one {# item} other {# items}}");
  assert.equal(cart.translations.vi, null);
  assert.ok(!missing.data.some((r) => r.key === "home.title"));

  const info = await ok(client, "get_project", { project });
  assert.equal(info.key_count, 3);
  const vi = info.languages.find((l) => l.tag === "vi");
  assert.equal(vi.translated, 1);
  assert.equal(info.languages[0].tag, "en");
  assert.ok(info.languages[0].is_base, "the base language comes first");

  const reviewed = await ok(client, "review_translation", { project, key: "home.title", language: "vi", action: "approve" });
  assert.equal(reviewed.state, "reviewed");

  const imported = await ok(client, "import_translations", {
    project,
    language: "vi",
    format: "flat-json",
    data: JSON.stringify({ "cart.count": "{count, plural, other {# món}}" }),
  });
  assert.equal(imported.inserted, 1);

  const qa = await ok(client, "run_qa", { project, language: "vi" });
  assert.ok(Array.isArray(qa.data ?? qa.issues ?? []), "QA returns a list of issues");

  const history = await ok(client, "get_translation_history", { project, key: "home.title", language: "vi" });
  assert.ok(history.data.length >= 1);

  const exported = await ok(client, "export_translations", { project, language: "vi", format: "flat-json" });
  assert.equal(JSON.parse(exported.content)["home.title"], "Trang chủ");

  // the files of a phone app: read, and written back into the file the app has
  const app = '<resources>\n    <!-- top -->\n    <string name="start">Bắt đầu</string>\n    <string name="tip" product="tv">x</string>\n</resources>\n';
  const android = await ok(client, "import_translations", { project, language: "vi", format: "android-xml", data: app, namespace: "app" });
  assert.deepEqual(android.left_out, [{ key: "tip", language: "vi", reason: "differs by product" }]);
  await ok(client, "set_translations", { project, language: "vi", items: [{ key: "start", text: "Đi thôi", namespace: "app" }] });
  const back = await ok(client, "export_translations", { project, language: "vi", format: "android-xml", namespace: "app", data: app });
  assert.equal(back.content, app.replace("Bắt đầu", "Đi thôi"));
  assert.deepEqual(back.left_out, []);
  const catalog = await ok(client, "export_translations", { project, format: "xcstrings", namespace: "app" });
  assert.equal(JSON.parse(catalog.content).strings.start.localizations.vi.stringUnit.value, "Đi thôi");
  assert.match(await toolError(client, "export_translations", { project, format: "po" }), /Missing required argument: language/);
  assert.match(await toolError(client, "export_translations", { project, language: "vi", data: "{}" }), /leave out data/);

  await ok(client, "update_key", { project, key: "home.title", description: "Main heading of the home screen" });
  const keyRow = await ok(client, "list_translations", { project, q: "home.title" });
  assert.equal(keyRow.data[0].description, "Main heading of the home screen");

  assert.match(await toolError(client, "delete_key", { project, key: "legal.terms", namespace: "legal" }), /confirm/);
  await ok(client, "delete_key", { project, key: "legal.terms", namespace: "legal", confirm: true });

  await ok(client, "update_project", { project, auto_mt: true });
  const after = await api(`/v1/projects/${project}`, { token: state.token });
  assert.equal(after.body.auto_mt, true);

  // local wrangler dev has no Workers AI; either way the tool must answer, not crash
  const mt = await client.callTool({ name: "machine_translate", arguments: { project, language: "vi" } });
  if (mt.isError) assert.match(mt.content[0].text, /mt_unavailable|Machine translation/);
  else assert.equal(typeof mt.structuredContent.translated, "number");
  // the later tests write base-language texts: none of them should start machine translation
  await ok(client, "update_project", { project, auto_mt: false });
  await client.close();
});

test("an agent says what the app is and keeps its glossary", async () => {
  const { client } = await connect(state.token);
  const project = "mcp-demo";
  assert.equal((await ok(client, "get_project", { project })).about, "");
  await ok(client, "update_project", { project, about: "A shop for students" });
  assert.equal((await ok(client, "get_project", { project })).about, "A shop for students");
  assert.match(await toolError(client, "update_project", { project, about: "x".repeat(501) }), /about is too long \(max 500\)/);

  assert.deepEqual((await ok(client, "get_glossary", { project })).data, []);
  // null means "not given", but for a translation it takes the language away
  const added = await ok(client, "update_glossary", {
    project,
    set: [
      { id: null, term: "cart", note: "where goods wait", keep: null, translations: { vi: "giỏ hàng" } },
      { term: "Shoply", keep: true },
    ],
  });
  assert.deepEqual(added.data.map(({ term, note, keep, translations }) => [term, note, keep, translations]), [
    ["cart", "where goods wait", false, { vi: "giỏ hàng" }],
    ["Shoply", "", true, {}],
  ]);
  const changed = await ok(client, "update_glossary", { project, set: [{ term: "CART", note: null, translations: { vi: null } }] });
  assert.deepEqual(changed.data, [{ ...added.data[0], translations: {}, updated_at: changed.data[0].updated_at }], "only what was set comes back");
  const renamed = await ok(client, "update_glossary", { project, set: [{ id: added.data[0].id, term: "basket" }], remove: ["shoply", "not there"] });
  assert.deepEqual(renamed.data.map(({ id, term }) => [id, term]), [[added.data[0].id, "basket"]]);
  assert.deepEqual((await ok(client, "get_glossary", { project })).data.map(({ term }) => term), ["basket"]);

  const refused = (args) => toolError(client, "update_glossary", { project, ...args });
  assert.match(await refused({}), /Nothing to change: pass set or remove/);
  assert.match(await refused({ set: [{ term: "a", translations: { vi: 1 } }] }), /set\[0\]\.translations\.vi must be a string/);
  assert.match(await refused({ set: [{ term: "a", text: "b" }] }), /Unknown argument: set\[0\]\.text \(accepted: id, term, note, keep, translations\)/);
  assert.match(await refused({ set: [{ term: "a", translations: { xx: "b" } }] }), /Language 'xx' not found/);
  assert.match(await refused({ set: [{ note: "a" }] }), /set\[0\]: Missing or invalid field: term/);
  await client.close();
});

test("bad arguments come back as tool errors the model can fix", async () => {
  const { client } = await connect(state.token);
  assert.match(await toolError(client, "set_translations", { project: "mcp-demo", language: "vi", items: [{ key: "a" }] }), /items\[0\]\.text/);
  assert.match(await toolError(client, "get_project", { project: "mcp-demo", lang: "vi" }), /Unknown argument: lang/);
  assert.match(await toolError(client, "get_project", { project: "no-such-project" }), /Project not found/);
  assert.match(await toolError(client, "get_project", {}), /project is required/);
  assert.match(await toolError(client, "update_key", { project: "mcp-demo", key: "..", description: "x" }), /Invalid name/);
  assert.match(await toolError(client, "list_translations", { project: "mcp-demo", languages: ["xx"] }), /Language 'xx' not found/);
  // null for an optional argument means "not given"
  await ok(client, "list_translations", { project: "mcp-demo", namespace: null });
  // members every object inherits are not arguments
  assert.match(await toolError(client, "get_project", { project: "mcp-demo", constructor: 1 }), /Unknown argument: constructor/);
  // keys named like those members are stored like any other key
  await ok(client, "set_translations", {
    project: "mcp-demo",
    language: "vi",
    namespace: "proto",
    items: [
      { key: "__proto__", text: "một" },
      { key: "constructor", text: "hai" },
    ],
  });
  const stored = await api("/v1/projects/mcp-demo/keys?namespace=proto", { token: state.token });
  assert.deepEqual(stored.body.data.map((k) => k.key).sort(), ["__proto__", "constructor"]);

  // more items in one group than a single D1 statement can bind as separate parameters
  const bulk = await ok(client, "set_translations", {
    project: "mcp-demo",
    language: "en",
    namespace: "bulk",
    items: Array.from({ length: 150 }, (_, i) => ({ key: `bulk.k${i}`, text: `Bulk ${i}` })),
  });
  assert.equal(bulk.results[0].inserted, 150);

  await assert.rejects(
    () => client.callTool({ name: "drop_database", arguments: {} }),
    (e) => e instanceof McpError && e.code === ErrorCode.InvalidParams,
  );
  await client.close();
});

test("a project API key implies its project and only sees tools its scopes allow", async () => {
  const readKey = await api("/v1/projects/mcp-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "mcp read", scopes: "read" },
  });
  assert.equal(readKey.status, 201);
  const { client } = await connect(readKey.body.key);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "export_translations",
    "get_glossary",
    "get_project",
    "get_translation_history",
    "list_projects",
    "list_translations",
    "run_qa",
  ]);
  const projects = await ok(client, "list_projects");
  assert.deepEqual(projects.data.map((p) => p.slug), ["mcp-demo"]);
  const info = await ok(client, "get_project");
  assert.equal(info.slug, "mcp-demo");
  assert.match(await toolError(client, "get_project", { project: "other" }), /only with project 'mcp-demo'/);
  await assert.rejects(
    () => client.callTool({ name: "set_translations", arguments: { language: "vi", items: [{ key: "x", text: "y" }] } }),
    (e) => e instanceof McpError && e.code === ErrorCode.InvalidParams,
  );
  await client.close();

  const writeKey = await api("/v1/projects/mcp-demo/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "mcp write", scopes: "read,write" },
  });
  const writer = await connect(writeKey.body.key);
  const names = (await writer.client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes("set_translations") && !names.includes("create_project") && !names.includes("machine_translate"));
  const res = await ok(writer.client, "set_translations", { language: "vi", items: [{ key: "home.subtitle", text: "Chào" }] });
  assert.equal(res.results[0].created_keys, 1);
  assert.equal((await ok(writer.client, "update_glossary", { set: [{ term: "home", translations: { vi: "nhà" } }] })).data[0].term, "home");
  await writer.client.close();
});

test("Streamable HTTP transport details", async () => {
  const noAuth = await rpc(null, { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(noAuth.status, 401);
  const challenge = noAuth.headers.get("www-authenticate");
  assert.match(challenge, /^Bearer /);
  assert.ok(challenge.includes(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`));
  assert.ok(challenge.includes('scope="read write translate"'));
  assert.ok(!challenge.includes("invalid_token"));

  const badToken = await rpc("ldk_oat_0000", { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(badToken.status, 401);
  assert.match(badToken.headers.get("www-authenticate"), /error="invalid_token"/);

  assert.equal((await rpc(state.token, null, { method: "GET" })).status, 405);
  assert.equal((await rpc(state.token, null, { method: "DELETE" })).status, 405);

  const ping = await rpc(state.token, { jsonrpc: "2.0", id: "p1", method: "ping" }, { headers: { "mcp-protocol-version": "2025-06-18" } });
  assert.equal(ping.status, 200);
  assert.deepEqual(ping.body, { jsonrpc: "2.0", id: "p1", result: {} });

  const oldVersion = await rpc(state.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "old", version: "1" } } });
  assert.equal(oldVersion.body.result.protocolVersion, "2024-11-05");
  const futureVersion = await rpc(state.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "new", version: "1" } } });
  assert.equal(futureVersion.body.result.protocolVersion, "2025-11-25");

  const unsupported = await rpc(state.token, { jsonrpc: "2.0", id: 1, method: "ping" }, { headers: { "mcp-protocol-version": "1999-01-01" } });
  assert.equal(unsupported.status, 400);

  const notification = await rpc(state.token, { jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notification.status, 202);
  assert.equal(notification.text, "");

  const unknown = await rpc(state.token, { jsonrpc: "2.0", id: 7, method: "sampling/teleport" });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.error.code, -32601);

  const garbage = await rpc(state.token, "{not json");
  assert.equal(garbage.status, 400);
  assert.equal(garbage.body.error.code, -32700);

  const batch = [
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
  ];
  const oldBatch = await rpc(state.token, batch, { headers: { "mcp-protocol-version": "2025-03-26" } });
  assert.equal(oldBatch.status, 200);
  assert.deepEqual(oldBatch.body.map((r) => r.id), [1, 2]);
  const newBatch = await rpc(state.token, batch, { headers: { "mcp-protocol-version": "2025-11-25" } });
  assert.equal(newBatch.status, 400);

  const preflight = await fetch(MCP_URL, {
    method: "OPTIONS",
    headers: {
      origin: "https://inspector.example",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name",
    },
  });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-headers"), /mcp-protocol-version/);
  // the headers a client of 2026-07-28 has to send, which a browser asks about first
  const allowed = preflight.headers.get("access-control-allow-headers").split(/,\s*/);
  for (const name of ["mcp-protocol-version", "mcp-method", "mcp-name"]) assert.ok(allowed.includes(name), name);
  assert.match(preflight.headers.get("access-control-expose-headers"), /www-authenticate/);
});

test("the cursor after a long key name is accepted for the next page", async () => {
  const { client } = await connect(state.token);
  // 400 characters of two UTF-8 bytes each: a cursor of more than 1,000 characters
  const long = "é".repeat(400);
  const written = await ok(client, "set_translations", {
    project: "mcp-demo",
    language: "en",
    namespace: "long",
    items: [
      { key: long, text: "Long" },
      { key: `${long}.next`, text: "Next" },
    ],
  });
  assert.deepEqual(written, {
    results: [{ language: "en", namespace: "long", total_entries: 2, created_keys: 2, inserted: 2, updated: 0, unchanged: 0 }],
    auto_mt: null,
    from_memory: 0,
  });

  const first = await ok(client, "list_translations", { project: "mcp-demo", namespace: "long", limit: 1 });
  assert.deepEqual(first.data.map((r) => r.key), [long]);
  assert.ok(first.next_cursor.length > 1000, `a cursor of ${first.next_cursor.length} characters`);
  const second = await ok(client, "list_translations", { project: "mcp-demo", namespace: "long", limit: 1, cursor: first.next_cursor });
  assert.deepEqual(second.data.map((r) => r.key), [`${long}.next`]);
  assert.equal(second.next_cursor, null);
  await client.close();
});

// ---------- version 2026-07-28: no handshake, every request says what it speaks ----------

const MODERN = "2026-07-28";
const VERSIONS = [MODERN, "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const META = "io.modelcontextprotocol/";

// A request as a client of 2026-07-28 sends it. `meta` and `headers` change what it says of itself;
// null leaves one out.
async function modern(token, method, params = {}, { id = 1, meta = {}, headers = {} } = {}) {
  const present = (given) => Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null));
  const _meta = present({
    [`${META}protocolVersion`]: MODERN,
    [`${META}clientInfo`]: { name: "modern-test", version: "1.0.0" },
    [`${META}clientCapabilities`]: {},
    ...meta,
  });
  const named = present({ "mcp-protocol-version": MODERN, "mcp-method": method, "mcp-name": method === "tools/call" ? params.name : null, ...headers });
  return rpc(token, { jsonrpc: "2.0", id, method, params: { ...params, _meta } }, { headers: named });
}

test("2026-07-28: a client asks without a handshake, and each answer says who gives it", async () => {
  const discovered = await modern(state.token, "server/discover", {}, { id: "d-1" });
  assert.equal(discovered.status, 200);
  const { result, ...envelope } = discovered.body;
  assert.deepEqual(envelope, { jsonrpc: "2.0", id: "d-1" });
  const { instructions, ttlMs, _meta, ...rest } = result;
  assert.deepEqual(rest, { resultType: "complete", supportedVersions: VERSIONS, capabilities: { tools: { listChanged: false } }, cacheScope: "public" });
  assert.match(instructions, /set_translations/);
  assert.ok(Number.isInteger(ttlMs) && ttlMs > 0);
  const health = await api("/v1/health");
  const server = { name: "locodeck", title: "locodeck", version: health.body.version, websiteUrl: new URL(BASE).origin };
  assert.deepEqual(_meta, { [`${META}serverInfo`]: server });

  // the tools depend on who asks, so no cache may hand them to someone else
  const listed = (await modern(state.token, "tools/list")).body.result;
  assert.deepEqual([listed.resultType, listed.cacheScope, listed._meta], ["complete", "private", _meta]);
  assert.ok(Number.isInteger(listed.ttlMs) && listed.ttlMs > 0);
  assert.deepEqual(listed.tools.map((t) => t.name).sort(), ALL_TOOLS);
  const { body: key } = await api("/v1/projects/mcp-demo/api-keys", { method: "POST", token: state.token, body: { name: "modern read", scopes: "read" } });
  const fewer = (await modern(key.key, "tools/list")).body.result;
  assert.ok(fewer.tools.length > 0 && fewer.tools.length < ALL_TOOLS.length);

  const called = await modern(state.token, "tools/call", { name: "get_project", arguments: { project: "mcp-demo" } });
  assert.equal(called.status, 200);
  assert.deepEqual([called.body.result.resultType, called.body.result._meta], ["complete", _meta]);
  assert.equal(called.body.result.structuredContent.slug, "mcp-demo");
  assert.ok(!("ttlMs" in called.body.result), "a tool's answer is not cached");
  const wrong = (await modern(state.token, "tools/call", { name: "get_project", arguments: {} })).body.result;
  assert.deepEqual([wrong.resultType, wrong.isError], ["complete", true]);
  const unknown = await modern(state.token, "tools/call", { name: "drop_database", arguments: {} });
  assert.equal(unknown.body.error.code, -32602);

  // what a client sends without an id wants no answer
  const note = await rpc(state.token, { jsonrpc: "2.0", method: "notifications/whatever" }, { headers: { "mcp-protocol-version": MODERN } });
  assert.deepEqual([note.status, note.text], [202, ""]);
});

test("2026-07-28: a version the server does not speak is answered with those it does", async () => {
  const other = { "mcp-protocol-version": "2099-01-01" };
  const refused = await modern(state.token, "tools/list", {}, { id: 7, meta: { [`${META}protocolVersion`]: "2099-01-01", [`${META}clientCapabilities`]: null }, headers: other });
  assert.equal(refused.status, 400);
  assert.deepEqual([refused.body.id, refused.body.error.code, refused.body.error.data], [7, -32022, { supported: VERSIONS, requested: "2099-01-01" }]);
  const byHeader = await rpc(state.token, { jsonrpc: "2.0", id: 8, method: "ping" }, { headers: other });
  assert.deepEqual([byHeader.status, byHeader.body.id, byHeader.body.error.code], [400, 8, -32022]);
  // in a body it can be anything, even what cannot be turned into a text
  const odd = await rpc(state.token, { jsonrpc: "2.0", id: 9, method: "ping", params: { _meta: { [`${META}protocolVersion`]: { toString: 1, valueOf: 1 } } } });
  assert.deepEqual([odd.status, odd.body.id, odd.body.error.code, odd.body.error.data.requested], [400, 9, -32022, '{"toString":1,"valueOf":1}']);
  // a client that opens with a handshake speaks one of the versions that have it
  const init = await rpc(state.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: MODERN, capabilities: {}, clientInfo: { name: "x", version: "1" } } });
  assert.equal(init.body.result.protocolVersion, "2025-11-25");
});

test("2026-07-28: headers that do not say what the body says are refused", async () => {
  const mismatch = async (method, params, options) => {
    const res = await modern(state.token, method, params, { id: "h", ...options });
    assert.deepEqual([res.status, res.body.id, res.body.error?.code], [400, "h", -32020], JSON.stringify([options, res.body]));
    return res.body.error.message;
  };
  const call = { name: "list_projects", arguments: {} };
  assert.match(await mismatch("tools/list", {}, { headers: { "mcp-protocol-version": null } }), /MCP-Protocol-Version/);
  assert.match(await mismatch("tools/list", {}, { headers: { "mcp-protocol-version": "2025-11-25" } }), /MCP-Protocol-Version/);
  assert.match(await mismatch("tools/list", {}, { headers: { "mcp-method": null } }), /Mcp-Method/);
  assert.match(await mismatch("tools/list", {}, { headers: { "mcp-method": "Tools/List" } }), /Mcp-Method/);
  assert.match(await mismatch("tools/call", call, { headers: { "mcp-name": null } }), /Mcp-Name/);
  assert.match(await mismatch("tools/call", call, { headers: { "mcp-name": "delete_key" } }), /Mcp-Name/);
  assert.match(await mismatch("tools/call", call, { headers: { "mcp-name": "=?base64?%%%?=" } }), /Mcp-Name/);
  // a name may come in Base64, and is compared once decoded
  const encoded = (name) => `=?base64?${Buffer.from(name).toString("base64")}?=`;
  const res = await modern(state.token, "tools/call", call, { headers: { "mcp-name": encoded("list_projects") } });
  assert.ok(res.body.result.structuredContent.data.length);
  const odd = await modern(state.token, "tools/call", { name: "dịch", arguments: {} }, { headers: { "mcp-name": encoded("dịch") } });
  assert.match(odd.body.error.message, /Unknown tool: dịch/);
});

test("2026-07-28: a request that does not say what it speaks is malformed", async () => {
  for (const name of ["protocolVersion", "clientCapabilities"]) {
    const res = await modern(state.token, "tools/list", {}, { meta: { [META + name]: null } });
    assert.deepEqual([res.status, res.body.id, res.body.error.code], [400, 1, -32602], name);
    assert.ok(res.body.error.message.includes(META + name), res.body.error.message);
  }
  const headers = { "mcp-protocol-version": MODERN, "mcp-method": "tools/list" };
  for (const body of [[{ jsonrpc: "2.0", id: 1, method: "tools/list" }], { id: 1, method: "tools/list" }, { jsonrpc: "2.0", id: null, method: "tools/list" }, { jsonrpc: "2.0", id: 1, result: {} }]) {
    const res = await rpc(state.token, body, { headers });
    assert.deepEqual([res.status, res.body.error.code], [400, -32600], JSON.stringify(body));
    assert.notEqual(res.body.id, null, "an id that is not known is left out");
  }
  const garbage = await rpc(state.token, "{not json", { headers });
  assert.deepEqual([garbage.status, garbage.body.error.code, "id" in garbage.body], [400, -32700, false]);
});

test("2026-07-28: methods the version does not have, or this server does not offer, are not found", async () => {
  for (const method of ["initialize", "ping", "logging/setLevel", "resources/list", "prompts/list", "subscriptions/listen", "tools/teleport"]) {
    const res = await modern(state.token, method, {}, { id: method });
    assert.deepEqual([res.status, res.body.id, res.body.error.code], [404, method, -32601], method);
  }
  assert.equal((await modern(null, "server/discover")).status, 401);
});
