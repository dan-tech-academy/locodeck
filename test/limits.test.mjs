// Rate limits and the daily limits of machine translation (worker/limits.ts), end to end against the
// local server. The server limits only requests that carry a client address (cf-connecting-ip),
// which Cloudflare adds to every request in production. The other suites send none, so they are
// never limited. Each allowance used here gets its own address from a documentation range
// (RFC 5737).
//
// test/run.mjs runs this suite after the others: it fills the instance-wide daily machine
// translation counter, which would make their translate calls fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { STATE, d1 } from "./local-d1.mjs";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const NEEDS_STATE = !STATE && "needs the local test database (run through npm test)";
const CLI = new URL("../cli/bin/locodeck.mjs", import.meta.url).pathname;
const RUN = randomBytes(4).toString("hex");
// MT_DAILY_CHAR_LIMIT and ACCOUNT_MT_DAILY_CHAR_LIMIT in wrangler.jsonc
const MT_DAILY_CHARS = 6_000_000;
const ACCOUNT_MT_DAILY_CHARS = 3_000_000;

let host = Math.floor(Math.random() * 200);
const address = () => `203.0.113.${(host++ % 254) + 1}`;

async function call(method, path, { token, body, ip, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(ip ? { "cf-connecting-ip": ip } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
}
const get = (path, opts) => call("GET", path, opts);
const post = (path, body, opts = {}) => call("POST", path, { ...opts, body });

// JSON-RPC over HTTP to the MCP endpoint
const mcp = (token, message, ip) =>
  call("POST", "/mcp", { token, body: message, ip, headers: { accept: "application/json, text/event-stream" } });

async function newUser(name) {
  const email = `limits-${name}-${RUN}@example.com`;
  const res = await post("/v1/auth/signup", { email, password: "password123", name });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { email, password: "password123", token: res.body.token };
}

async function newProject(token, name) {
  const slug = `limits-${name}-${RUN}`;
  const res = await post("/v1/projects", { name: slug, slug, base_language: "en" }, { token });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return slug;
}

const flat = (count, prefix, text = (i) => `Text ${i}`) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}.k${String(i).padStart(4, "0")}`, text(i)]));

// Locally (Miniflare) a limit window starts at a multiple of its period on the wall clock. A burst
// that has to fit in one window starts in a fresh one when too little of the current one is left.
async function freshWindow(periodSeconds, neededSeconds) {
  const period = periodSeconds * 1000;
  const left = period - (Date.now() % period);
  if (left < neededSeconds * 1000) await delay(left + 50);
}


const utcDay = () => new Date().toISOString().slice(0, 10);
const mtUsed = () => d1(`SELECT used FROM usage_daily WHERE day = '${utcDay()}' AND metric = 'mt_chars'`)[0]?.used ?? 0;
const setMtUsed = (n) =>
  d1(
    `INSERT INTO usage_daily (day, metric, used) VALUES ('${utcDay()}', 'mt_chars', ${n})
     ON CONFLICT (day, metric) DO UPDATE SET used = excluded.used`,
  );

// ---------- sign-in and sign-up ----------

test("sign-in attempts and sign-ups are limited per client address", async () => {
  const user = await newUser("signin");
  await freshWindow(60, 15);
  const ip = address();
  const attempt = (password, from = ip) => post("/v1/auth/login", { email: user.email, password }, { ip: from });

  // ten attempts a minute, and wrong passwords count as well
  for (let i = 1; i <= 10; i++) assert.equal((await attempt("wrong-password")).status, 401, `attempt ${i}`);
  const limited = await attempt("wrong-password");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.body.error.code, "rate_limited");
  assert.equal(limited.body.error.details.retry_after, 60);
  assert.match(limited.body.error.message, /Too many sign-in attempts from your network/);
  // the right password waits too, so guessing gains nothing
  assert.equal((await attempt(user.password)).status, 429);
  // another address, and a request that did not come through Cloudflare, are not affected
  assert.equal((await attempt(user.password, address())).status, 200);
  assert.equal((await post("/v1/auth/login", { email: user.email, password: user.password })).status, 200);

  // a sign-up costs two units: five a minute from one address
  const from = address();
  const signup = (i) =>
    post("/v1/auth/signup", { email: `limits-burst-${i}-${RUN}@example.com`, password: "password123" }, { ip: from });
  for (let i = 1; i <= 5; i++) assert.equal((await signup(i)).status, 201, `sign-up ${i}`);
  const sixth = await signup(6);
  assert.equal(sixth.status, 429);
  assert.match(sixth.body.error.message, /Too many sign-ups from your network/);
  // sign-ins from that address have an allowance of their own
  assert.equal((await attempt(user.password, from)).status, 200);
});

test("password reset links are limited per client address, and tries at deleting an account count as sign-in attempts", async () => {
  const user = await newUser("reset");
  await freshWindow(60, 15);
  const ip = address();
  const forgot = (from) => post("/v1/auth/password/forgot", { email: `limits-nobody-${RUN}@example.com` }, { ip: from });
  for (let i = 1; i <= 5; i++) assert.equal((await forgot(ip)).status, 200, `request ${i}`);
  const limited = await forgot(ip);
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error.code, "rate_limited");
  assert.match(limited.body.error.message, /Too many password reset requests from your network/);
  assert.equal((await forgot(address())).status, 200);

  // someone with a stolen token cannot use it to guess the password
  const remove = (password) => call("DELETE", "/v1/me", { token: user.token, body: { password }, ip });
  for (let i = 1; i <= 10; i++) assert.equal((await remove("wrong-password")).status, 403, `try ${i}`);
  assert.equal((await remove(user.password)).status, 429);
  assert.equal((await get("/v1/me", { token: user.token })).status, 200);
});

test("the instance sends so many reset links in 24 hours; past that it answers as usual and sends nothing", { skip: NEEDS_STATE }, async () => {
  // the links sent are other people's, so the account that asks is not at its own limit
  const others = await newUser("reset-cap-others");
  const user = await newUser("reset-cap");
  const LIMIT = 100; // RESET_EMAIL_DAILY_LIMIT in wrangler.jsonc
  const sent = (n, ago) => `
    INSERT INTO password_resets (token_hash, user_id, created_at, expires_at)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})
    SELECT 'limits-${ago}-' || i, id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${ago} hours'), '2000-01-01T00:00:00.000Z' FROM n, users WHERE email = '${others.email}'`;
  const links = () => d1(`SELECT COUNT(*) AS n FROM password_resets r JOIN users u ON u.id = r.user_id WHERE u.email = '${user.email}'`)[0].n;
  const mark = d1("SELECT COUNT(*) AS n FROM password_resets")[0].n;
  // yesterday's links do not count
  d1(`${sent(LIMIT, 25)}; ${sent(LIMIT - mark, 3)}`);
  try {
    // An answer that told the limit is reached would tell whose address has an account: someone who
    // had used up all links but one could ask for an address and see whether that took the last.
    for (const email of [user.email, `limits-nobody-${RUN}@example.com`]) {
      const res = await post("/v1/auth/password/forgot", { email });
      assert.deepEqual([res.status, res.body], [200, { ok: true }]);
    }
    await delay(500);
    assert.equal(links(), 0);

    // with one less sent today, the same request gets its link
    d1("DELETE FROM password_resets WHERE token_hash = 'limits-3-1'");
    assert.equal((await post("/v1/auth/password/forgot", { email: user.email })).status, 200);
    for (let i = 0; i < 20 && links() === 0; i++) await delay(100);
    assert.equal(links(), 1);
  } finally {
    d1("DELETE FROM password_resets WHERE token_hash LIKE 'limits-%'");
  }
});

test("sign-in requests for browser approval are limited per client address, code checks per account", async () => {
  const owner = await newUser("device");
  const slug = await newProject(owner.token, "device");
  await freshWindow(60, 20);
  const ip = address();
  const start = (from = ip) => post("/v1/auth/device", { project: slug }, { ip: from });

  // a request costs two units: five a minute from one address
  const codes = [];
  for (let i = 1; i <= 5; i++) {
    const res = await start();
    assert.equal(res.status, 201, `request ${i}: ${JSON.stringify(res.body)}`);
    codes.push(res.body.user_code);
  }
  const sixth = await start();
  assert.equal(sixth.status, 429);
  assert.equal(sixth.headers.get("retry-after"), "60");
  assert.equal(sixth.body.error.code, "rate_limited");
  assert.match(sixth.body.error.message, /Too many sign-in requests from your network/);
  // another address, and sign-ins from this one, have allowances of their own
  assert.equal((await start(address())).status, 201);
  assert.equal((await post("/v1/auth/login", { email: owner.email, password: owner.password }, { ip })).status, 200);

  // looking up, approving or denying a code costs one unit of ten a minute per account, from any address
  const check = (code, from) => get(`/v1/auth/device/${code}`, { token: owner.token, ip: from });
  for (let i = 1; i <= 9; i++) assert.equal((await check(codes[i % codes.length], address())).status, 200, `check ${i}`);
  assert.equal((await post(`/v1/auth/device/${codes[0]}/approve`, undefined, { token: owner.token, ip: address() })).status, 200);
  const limited = await post(`/v1/auth/device/${codes[1]}/deny`, undefined, { token: owner.token, ip: address() });
  assert.equal(limited.status, 429);
  assert.match(limited.body.error.message, /Too many sign-in codes checked from your account/);
  assert.equal((await check(codes[1], address())).status, 429);
  // another account has its own allowance
  const other = await newUser("device-other");
  assert.equal((await get(`/v1/auth/device/${codes[1]}`, { token: other.token, ip })).status, 200);
});

// ---------- REST API ----------

test("API requests are limited per account; other accounts and local requests are not", async () => {
  const a = await newUser("api-a");
  const b = await newUser("api-b");
  await freshWindow(10, 7);
  const ip = address();

  // a read costs one unit of 100 per 10 seconds
  for (let i = 1; i <= 100; i++) assert.equal((await get("/v1/me", { token: a.token, ip })).status, 200, `read ${i}`);
  const limited = await get("/v1/me", { token: a.token, ip });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "10");
  assert.equal(limited.body.error.code, "rate_limited");
  assert.equal(limited.body.error.details.retry_after, 10);
  assert.match(limited.body.error.message, /Too many requests for your account/);

  // the allowance belongs to the account, from any address
  assert.equal((await get("/v1/me", { token: a.token, ip: address() })).status, 429);
  // another account behind the same address has its own
  assert.equal((await get("/v1/me", { token: b.token, ip })).status, 200);
  // nothing is limited without a client address (local development)
  assert.equal((await get("/v1/me", { token: a.token })).status, 200);
  // a web page on another origin can read Retry-After
  const cors = await get("/v1/me", { token: a.token, ip, headers: { origin: "https://app.example" } });
  assert.equal(cors.status, 429);
  assert.match(cors.headers.get("access-control-expose-headers") ?? "", /retry-after/i);
});

test("requests without valid credentials count per client address", async () => {
  await freshWindow(10, 7);
  const ip = address();
  for (let i = 1; i <= 100; i++) assert.equal((await get("/v1/me", { ip })).status, 401, `request ${i}`);
  const limited = await get("/v1/me", { ip });
  assert.equal(limited.status, 429);
  assert.match(limited.body.error.message, /Too many requests for your network/);
  // a wrong token does not escape the address's allowance
  assert.equal((await get("/v1/me", { ip, token: "ldk_pat_not-a-real-token" })).status, 429);
});

test("a project API key's reads count per client address, its writes once for the key", async () => {
  const owner = await newUser("keys");
  const slug = await newProject(owner.token, "keys");
  const seeded = await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data: { "home.title": "Home" } }, { token: owner.token });
  assert.equal(seeded.status, 200);
  const created = await post(`/v1/projects/${slug}/api-keys`, { name: "site", scopes: "read,write" }, { token: owner.token });
  assert.equal(created.status, 201);
  const key = created.body.key;
  const exportPath = `/v1/projects/${slug}/export?language=en&format=flat-json`;

  // a read key ships in public pages (the SDK): each visitor's address has its own allowance
  await freshWindow(10, 7);
  const visitor = address();
  for (let i = 1; i <= 100; i++) assert.equal((await get(exportPath, { token: key, ip: visitor })).status, 200, `read ${i}`);
  const limited = await get(exportPath, { token: key, ip: visitor });
  assert.equal(limited.status, 429);
  assert.match(limited.body.error.message, /Too many requests for this API key/);
  assert.equal((await get(exportPath, { token: key, ip: address() })).status, 200);

  // a write costs two units, and the key's writes share one allowance from every address
  await freshWindow(10, 7);
  const write = (i, ip) =>
    call("PUT", `/v1/projects/${slug}/translations`, { token: key, ip, body: { key: "home.title", language: "en", text: `Home ${i}` } });
  const writers = [address(), address()];
  for (let i = 1; i <= 50; i++) assert.equal((await write(i, writers[i % 2])).status, 200, `write ${i}`);
  const over = await write(51, address());
  assert.equal(over.status, 429);
  assert.match(over.body.error.message, /Too many requests for this API key/);
  // reads keep their own allowances
  assert.equal((await get(exportPath, { token: key, ip: address() })).status, 200);
});

test("an import adds the rows it changed to the allowance once it is done", async () => {
  const u = await newUser("import");
  const slug = await newProject(u.token, "import");
  const first = flat(1000, "a");
  const seeded = await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data: first }, { token: u.token });
  assert.equal(seeded.status, 200);

  await freshWindow(10, 8);
  const ip = address();
  // nothing changed: the import costs only its request
  const unchanged = await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data: first }, { token: u.token, ip });
  assert.equal(unchanged.status, 200);
  assert.equal(unchanged.body.unchanged, 1000);
  assert.equal((await get("/v1/me", { token: u.token, ip })).status, 200);

  // 1000 new keys and their 1000 texts: a unit per 20 rows, the whole allowance of the window
  const second = await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data: flat(1000, "b") }, { token: u.token, ip });
  assert.equal(second.status, 200, "the import itself finishes");
  assert.equal(second.body.created_keys, 1000);
  const next = await get("/v1/me", { token: u.token, ip });
  assert.equal(next.status, 429, "the requests after it wait");
});

test("a translations batch adds the rows it changed to the allowance once it is done", async () => {
  const u = await newUser("batch");
  const slug = await newProject(u.token, "batch");
  const items = (prefix) =>
    Array.from({ length: 500 }, (_, i) => ({ key: `${prefix}.k${String(i).padStart(3, "0")}`, language: "en", text: `Text ${i}` }));
  const batch = (prefix, ip) => call("PUT", `/v1/projects/${slug}/translations/batch`, { token: u.token, body: { items: items(prefix) }, ip });
  assert.equal((await batch("a")).status, 200);

  await freshWindow(10, 8);
  const ip = address();
  // nothing changed: the batch costs only its request
  const unchanged = await batch("a", ip);
  assert.equal(unchanged.status, 200);
  assert.equal(unchanged.body.results[0].unchanged, 500);
  // 500 new keys and their 500 texts: a unit per 20 rows, half of the window's allowance each time
  for (const prefix of ["b", "c"]) {
    const res = await batch(prefix, ip);
    assert.equal(res.status, 200, "the batch itself finishes");
    assert.equal(res.body.results[0].created_keys, 500);
  }
  const next = await get("/v1/me", { token: u.token, ip });
  assert.equal(next.status, 429, "the requests after it wait");
});

// ---------- MCP ----------

test("MCP requests and the API calls their tools make share the caller's allowance", async () => {
  const u = await newUser("mcp");
  await freshWindow(10, 7);
  const ip = address();
  const listProjects = (id) => mcp(u.token, { jsonrpc: "2.0", id, method: "tools/call", params: { name: "list_projects", arguments: {} } }, ip);

  // one unit for the MCP request and one for the GET /v1/projects the tool makes
  for (let i = 1; i <= 50; i++) {
    const res = await listProjects(i);
    assert.equal(res.status, 200, `call ${i}`);
    assert.ok(!res.body.result.isError, `call ${i}: ${JSON.stringify(res.body.result)}`);
  }
  const limited = await mcp(u.token, { jsonrpc: "2.0", id: 51, method: "ping" }, ip);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "10");
  assert.equal(limited.body.error.code, "rate_limited");
  assert.match(limited.headers.get("access-control-expose-headers") ?? "", /retry-after/i);
});

test("a tool whose API call is limited reports it as a tool error", async () => {
  const u = await newUser("mcp-tool");
  await freshWindow(10, 7);
  const ip = address();
  // 99 units: the MCP request itself still fits, the API call of its tool does not
  for (let i = 1; i <= 99; i++) assert.equal((await get("/v1/me", { token: u.token, ip })).status, 200, `read ${i}`);
  const res = await mcp(u.token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_projects", arguments: {} } }, ip);
  assert.equal(res.status, 200);
  assert.equal(res.body.result.isError, true);
  assert.match(res.body.result.content[0].text, /Too many requests for your account.*\(rate_limited\)/);
});

// ---------- the daily limits of machine translation ----------

test("machine translation stops at the instance's daily limit without calling the model", { skip: NEEDS_STATE }, async (t) => {
  const u = await newUser("mt");
  const slug = await newProject(u.token, "mt");
  assert.equal((await post(`/v1/projects/${slug}/languages`, { tag: "vi" }, { token: u.token })).status, 201);
  const data = { "mt.short": "Hi", "mt.long": "A sentence that is longer than what is left today." };
  assert.equal((await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data }, { token: u.token })).status, 200);
  const translate = () => post(`/v1/projects/${slug}/translate`, { language: "vi" }, { token: u.token });

  try {
    setMtUsed(MT_DAILY_CHARS);
    const res = await translate();
    assert.equal(res.status, 429);
    assert.equal(res.body.error.code, "quota_exceeded");
    assert.match(res.body.error.message, /this instance's daily limit of 6,000,000 characters is used up/);
    const now = new Date();
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const { retry_after: retryAfter, ...quota } = res.body.error.details;
    assert.deepEqual(quota, { metric: "mt_characters", scope: "instance", limit: MT_DAILY_CHARS, used: MT_DAILY_CHARS, resets_at: new Date(midnight).toISOString() });
    // Retry-After counts the seconds to 00:00 UTC
    assert.equal(res.headers.get("retry-after"), String(retryAfter));
    assert.ok(Math.abs(retryAfter - (midnight - Date.now()) / 1000) < 60, `retry-after ${retryAfter}`);
    assert.equal(mtUsed(), MT_DAILY_CHARS, "nothing was sent to the model");

    // the MCP tool reports the same, as a tool error an agent can read
    const tool = await mcp(u.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "machine_translate", arguments: { project: slug, language: "vi" } },
    });
    assert.equal(tool.body.result.isError, true);
    assert.match(tool.body.result.content[0].text, /\(quota_exceeded\)/);

    // ten characters left: the short text fits, the long one waits for tomorrow
    setMtUsed(MT_DAILY_CHARS - 10);
    const part = await translate();
    t.diagnostic(part.status === 200 ? "Workers AI answered: checked the charged characters" : "no Workers AI here: checked the refund");
    if (part.status === 200) {
      assert.deepEqual(part.body.deferred_keys, ["mt.long"]);
      assert.equal(part.body.translated + part.body.failed_keys.length, 1);
      const sent = part.body.translated ? "Hi".length : 0;
      assert.deepEqual(part.body.mt_quota, {
        limit: MT_DAILY_CHARS,
        used: MT_DAILY_CHARS - 10 + sent,
        resets_at: new Date(midnight).toISOString(),
      });
      assert.equal(mtUsed(), MT_DAILY_CHARS - 10 + sent);
    } else {
      // no Workers AI in this environment: the reserved characters are given back
      assert.equal(part.status, 502, JSON.stringify(part.body));
      assert.equal(part.body.error.code, "mt_unavailable");
      assert.equal(mtUsed(), MT_DAILY_CHARS - 10);
    }
  } finally {
    d1("DELETE FROM usage_daily WHERE metric = 'mt_chars'");
  }
});

test("an account's own daily limit stops its projects, whoever translates, and nobody else", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("mt-own");
  const slug = await newProject(u.token, "mt-own");
  assert.equal((await post(`/v1/projects/${slug}/languages`, { tag: "vi" }, { token: u.token })).status, 201);
  assert.equal((await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data: { hi: "Hi" } }, { token: u.token })).status, 200);
  const key = (await post(`/v1/projects/${slug}/api-keys`, { name: "k", scopes: "read,write,translate" }, { token: u.token })).body.key;
  assert.match(key, /^ldk_prj_/);
  const metric = `mt_chars:user:${(await get("/v1/me", { token: u.token })).body.user.id}`;
  const counters = () => Object.fromEntries(d1(`SELECT metric, used FROM usage_daily WHERE day = '${utcDay()}' AND metric IN ('mt_chars', '${metric}')`).map((r) => [r.metric, r.used]));
  try {
    setMtUsed(1000);
    d1(`INSERT INTO usage_daily (day, metric, used) VALUES ('${utcDay()}', '${metric}', ${ACCOUNT_MT_DAILY_CHARS - 1})`);
    for (const token of [u.token, key]) {
      const res = await post(`/v1/projects/${slug}/translate`, { language: "vi" }, { token });
      assert.deepEqual([res.status, res.body.error.code], [429, "quota_exceeded"]);
      assert.match(res.body.error.message, /the daily limit of 3,000,000 characters for the account that owns this project is used up/);
      const { metric: what, scope, limit, used } = res.body.error.details;
      assert.deepEqual([what, scope, limit, used], ["mt_characters", "account", ACCOUNT_MT_DAILY_CHARS, ACCOUNT_MT_DAILY_CHARS - 1]);
    }
    assert.deepEqual(counters(), { mt_chars: 1000, [metric]: ACCOUNT_MT_DAILY_CHARS - 1 }, "neither count moved");
  } finally {
    d1(`DELETE FROM usage_daily WHERE metric IN ('mt_chars', '${metric}')`);
  }
});

test("the hourly cleanup keeps 30 days of daily totals", { skip: NEEDS_STATE }, async () => {
  d1(`INSERT INTO usage_daily (day, metric, used) VALUES ('2000-01-01', 'test_metric', 5), ('${utcDay()}', 'test_metric', 7)`);
  try {
    const res = await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`);
    assert.equal(res.status, 200);
    const days = d1("SELECT day FROM usage_daily WHERE metric = 'test_metric'").map((r) => r.day);
    assert.deepEqual(days, [utcDay()]);
  } finally {
    d1("DELETE FROM usage_daily WHERE metric = 'test_metric'");
  }
});

// ---------- last-used times ----------

test("a token's last-used time is written at most every five minutes", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("activity");
  // the token sign-up created
  const token = `user_id = (SELECT id FROM users WHERE email = '${u.email}') AND name = 'signup'`;
  const lastUsed = () => d1(`SELECT last_used_at FROM tokens WHERE ${token}`)[0]?.last_used_at ?? null;
  // the write happens after the response (waitUntil): wait for it
  const settled = async (check) => {
    for (let i = 0; i < 40; i++) {
      const value = lastUsed();
      if (check(value)) return value;
      await delay(100);
    }
    assert.fail(`last_used_at stayed ${lastUsed()}`);
  };

  assert.equal((await get("/v1/me", { token: u.token })).status, 200);
  const first = await settled((v) => v !== null);
  assert.equal((await get("/v1/me", { token: u.token })).status, 200);
  await delay(300);
  assert.equal(lastUsed(), first, "a second request within five minutes writes nothing");

  d1(`UPDATE tokens SET last_used_at = '2000-01-01T00:00:00.000Z' WHERE ${token}`);
  assert.equal((await get("/v1/me", { token: u.token })).status, 200);
  const refreshed = await settled((v) => v !== "2000-01-01T00:00:00.000Z");
  assert.ok(Date.parse(refreshed) >= Date.parse(first));
});

// ---------- the CLI and its MCP bridge ----------

// A stand-in server: answers each request with the next response of the script.
async function scriptedServer(script) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, body });
      const next = script[Math.min(seen.length, script.length) - 1](body);
      res.writeHead(next.status, { "content-type": "application/json", ...next.headers });
      res.end(JSON.stringify(next.body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, seen, close: () => server.close() };
}

const rateLimited = () => ({
  status: 429,
  headers: { "retry-after": "1" },
  body: { error: { code: "rate_limited", message: "Too many requests for your account. Wait 10 seconds, then try again.", details: { retry_after: 1 } } },
});
const busy = () => ({
  status: 503,
  headers: { "retry-after": "1" },
  body: { error: { code: "overloaded", message: "The database has too much to do at the moment.", details: { retry_after: 1 } } },
});
const quotaExceeded = () => ({
  status: 429,
  headers: { "retry-after": "3600" },
  body: {
    error: {
      code: "quota_exceeded",
      message: "Machine translation is paused until 00:00 UTC: the daily limit of 3,000,000 characters for the account that owns this project is used up.",
      details: { retry_after: 3600, metric: "mt_characters", scope: "account", limit: 600000, used: 600000, resets_at: "2026-12-20T00:00:00.000Z" },
    },
  },
});

// The CLI runs as a child process; the stand-in server answers from this process meanwhile.
function runCli(args, env, stdin = "") {
  return new Promise((resolve, reject) => {
    const home = mkdtempSync(join(tmpdir(), "locodeck-limits-"));
    const child = spawn(process.execPath, [CLI, ...args], { env: { HOME: home, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`the CLI did not finish: ${stdout} ${stderr}`));
    }, 30_000);
    child.on("exit", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

test("the CLI waits out a short rate limit and stops at the daily cap", async () => {
  const me = { status: 200, body: { user: { id: "u1", email: "stub@example.com", name: "Stub" } } };
  const once = await scriptedServer([rateLimited, () => me]);
  try {
    const res = await runCli(["whoami", "--token", "ldk_pat_stand_in"], { LOCODECK_BASE_URL: once.url });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /stub@example\.com/);
    assert.match(res.stderr, new RegExp(`note: rate limited by ${once.url}; retrying in 1s`));
    assert.equal(once.seen.length, 2);
  } finally {
    once.close();
  }

  // a limit that does not lift within a few tries ends the command
  const always = await scriptedServer([rateLimited]);
  try {
    const res = await runCli(["whoami", "--token", "ldk_pat_stand_in", "--json"], { LOCODECK_BASE_URL: always.url });
    assert.equal(res.status, 1);
    assert.equal(JSON.parse(res.stdout).error.code, "rate_limited");
    assert.equal(always.seen.length, 6, "the first try and five retries");
  } finally {
    always.close();
  }

  // what reads waits for a database that has too much to do, and a write that may have been done does not
  const reading = await scriptedServer([busy, () => me]);
  try {
    const res = await runCli(["whoami", "--token", "ldk_pat_stand_in"], { LOCODECK_BASE_URL: reading.url });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, new RegExp(`note: ${reading.url} has too much to do; retrying in 1s`));
  } finally {
    reading.close();
  }
  const writing = await scriptedServer([(body) => (body ? busy() : { status: 200, body: { ok: true, version: "0.15.1" } })]);
  try {
    for (const args of [["set", "home.title", "--text", "Hi", "--lang", "en"], ["comment", "home.title", "Hi"]]) {
      writing.seen.length = 0;
      const res = await runCli([...args, "--project", "demo", "--token", "ldk_pat_stand_in"], { LOCODECK_BASE_URL: writing.url });
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /The database has too much to do at the moment/);
      assert.equal(writing.seen.filter(({ method }) => method !== "GET").length, 1, args[0]);
    }
  } finally {
    writing.close();
  }

  // the daily machine translation cap lasts until midnight: no retry
  const capped = await scriptedServer([quotaExceeded]);
  try {
    const res = await runCli(["translate", "--lang", "vi", "--project", "demo", "--token", "ldk_pat_stand_in"], { LOCODECK_BASE_URL: capped.url });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /daily limit of 3,000,000 characters for the account that owns this project is used up/);
    assert.equal(capped.seen.length, 1);
  } finally {
    capped.close();
  }

  // when part of a run is left for tomorrow, the CLI stops and says so instead of failing
  const partial = await scriptedServer([
    () => ({
      status: 200,
      body: {
        language: "vi",
        namespace: "default",
        translated: 3,
        failed_keys: [],
        deferred_keys: ["a", "b"],
        remaining_missing: 2,
        mt_quota: { limit: 600000, used: 599998, resets_at: "2026-12-20T00:00:00.000Z" },
      },
    }),
  ]);
  try {
    const res = await runCli(["translate", "--lang", "vi", "--project", "demo", "--token", "ldk_pat_stand_in"], { LOCODECK_BASE_URL: partial.url });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /vi: 3 translated, 2 still missing/);
    assert.match(res.stderr, /note: the daily machine translation limit is reached; translate the rest after 2026-12-20T00:00:00\.000Z/);
    assert.equal(partial.seen.length, 1);
  } finally {
    partial.close();
  }
});

test("the MCP bridge waits out a short rate limit and passes the daily cap on", async () => {
  const pong = (body) => ({ status: 200, body: { jsonrpc: "2.0", id: JSON.parse(body).id, result: {} } });
  const bridge = (url) =>
    runCli(
      ["mcp"],
      { LOCODECK_BASE_URL: url, LOCODECK_API_KEY: "ldk_prj_stand_in" },
      `${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" })}\n`,
    ).then((res) => ({ ...res, replies: res.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line)) }));

  const once = await scriptedServer([rateLimited, busy, pong]);
  try {
    const res = await bridge(once.url);
    assert.deepEqual(res.replies, [{ jsonrpc: "2.0", id: 7, result: {} }]);
    assert.match(res.stderr, /rate limited; retrying in 1s[\s\S]*the instance has too much to do; retrying in 1s/);
    assert.equal(once.seen.length, 3);
  } finally {
    once.close();
  }

  const capped = await scriptedServer([quotaExceeded]);
  try {
    const res = await bridge(capped.url);
    assert.equal(res.replies.length, 1);
    assert.equal(res.replies[0].id, 7);
    assert.match(res.replies[0].error.message, /daily limit of 3,000,000 characters for the account that owns this project is used up/);
    assert.equal(capped.seen.length, 1);
  } finally {
    capped.close();
  }
});

// ---------- the API description ----------

test("the OpenAPI document describes 429 on every operation and the cap in translate results", async () => {
  const doc = (await get("/v1/openapi.json")).body;
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (typeof op !== "object" || !op.responses) continue;
      assert.equal(op.responses["429"]?.$ref, "#/components/responses/TooManyRequests", `${method.toUpperCase()} ${path}`);
    }
  }
  assert.ok(doc.components.responses.TooManyRequests.headers["Retry-After"]);
  const result = doc.components.schemas.TranslateResult;
  assert.ok(result.required.includes("deferred_keys") && result.required.includes("mt_quota"));
  assert.match(doc.info.description, /## Rate limits/);
});

// ---------- signing out ----------

test("a signed-in client can sign out after using up its allowance", async () => {
  const u = await newUser("signout");
  await freshWindow(10, 7);
  const ip = address();
  let limited = null;
  for (let i = 0; i < 120 && !limited; i++) {
    const res = await get("/v1/me", { token: u.token, ip });
    if (res.status === 429) limited = res;
  }
  assert.ok(limited, "the allowance ran out");
  const out = await post("/v1/auth/logout", undefined, { token: u.token, ip });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  // the token is gone; without valid credentials the address's own allowance applies
  assert.equal((await get("/v1/me", { token: u.token, ip })).status, 401);
});

// ---------- the daily write budget ----------

// ACCOUNT_DAILY_WRITE_LIMIT and DAILY_WRITE_LIMIT in wrangler.jsonc
const ACCOUNT_DAILY_WRITES = 200_000;
const DAILY_WRITES = 1_000_000;
const rowsUsed = (metric) => d1(`SELECT used FROM usage_daily WHERE day = '${utcDay()}' AND metric = '${metric}'`)[0]?.used ?? 0;
const setRowsUsed = (metric, n) =>
  d1(
    `INSERT INTO usage_daily (day, metric, used) VALUES ('${utcDay()}', '${metric}', ${n})
     ON CONFLICT (day, metric) DO UPDATE SET used = excluded.used`,
  );
const accountMetric = async (token) => `rows:user:${(await get("/v1/me", { token })).body.user.id}`;
// the totals are written after the response: wait until a metric reaches a value
async function rowsReach(metric, n) {
  for (let i = 0; i < 40 && rowsUsed(metric) < n; i++) await delay(250);
  return rowsUsed(metric);
}

test("the rows a request writes count for its account and for the instance", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("rows");
  const metric = await accountMetric(u.token);
  const slug = await newProject(u.token, "rows");
  // the project, its base language and their index entries
  assert.equal(await rowsReach(metric, 8), 8);

  const instanceBefore = rowsUsed("rows");
  const imported = await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data: flat(10, "rows") }, { token: u.token });
  assert.equal(imported.status, 200);
  // a new key with its text: the key, the translation, the history entry and their indexes
  assert.equal(await rowsReach(metric, 8 + 120), 8 + 120);
  assert.ok(rowsUsed("rows") >= instanceBefore + 120);

  // an unchanged import writes nothing
  await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data: flat(10, "rows") }, { token: u.token });
  await delay(1500);
  assert.equal(rowsUsed(metric), 128);

  // a project API key writes for the project's owner
  const key = (await post(`/v1/projects/${slug}/api-keys`, { name: "writer", scopes: "read,write" }, { token: u.token })).body.key;
  const withKey = await rowsReach(metric, 129);
  const changed = await call("PUT", `/v1/projects/${slug}/translations`, {
    token: key,
    body: { key: "rows.k0000", language: "en", text: "Changed" },
  });
  assert.equal(changed.status, 200);
  // the text with its place in the index by text, and the history entry with its two
  assert.equal(await rowsReach(metric, withKey + 5), withKey + 5);
});

test("a text that the memory fills and one that a fix changes count their rows like any other", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("rowsmemory");
  const slug = await newProject(u.token, "rowsmemory");
  await post(`/v1/projects/${slug}/languages`, { tag: "vi", name: "Vietnamese" }, { token: u.token });
  const save = (items) => call("PUT", `/v1/projects/${slug}/translations/batch`, { token: u.token, body: { items } });
  await save([{ key: "a", language: "en", text: "Save" }, { key: "a", language: "vi", text: "Lưu " }]);
  await post(`/v1/projects/${slug}/translations/review`, { key: "a", language: "vi", action: "approve" }, { token: u.token });
  const metric = await accountMetric(u.token);
  // what a request adds to the count, once nothing more comes
  const rowsOf = async (request) => {
    let before = -1;
    while (before !== rowsUsed(metric)) {
      before = rowsUsed(metric);
      await delay(1500);
    }
    const answer = await request();
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    await rowsReach(metric, before + 1);
    await delay(1500);
    return { rows: rowsUsed(metric) - before, body: answer.body };
  };
  const alone = await rowsOf(() => save([{ key: "b", language: "en", text: "Open" }]));
  const filled = await rowsOf(() => save([{ key: "c", language: "en", text: "Save" }]));
  assert.deepEqual([alone.body.from_memory, filled.body.from_memory], [0, 1]);
  // a new text with four places in indexes, and its history with two
  assert.equal(filled.rows - alone.rows, 8);

  const fix = { action: "fix", languages: ["vi"], codes: ["trailing_space_mismatch"], filter: {} };
  const fixed = await rowsOf(() => post(`/v1/projects/${slug}/bulk`, fix, { token: u.token }));
  assert.equal(fixed.body.changed, 2);
  // six for each text, and the action itself
  assert.ok(fixed.rows >= 12 && fixed.rows <= 18, `${fixed.rows} rows for two texts`);
});

test("collecting a key approved in the browser counts its rows for the project's owner, and once for the instance", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("device-rows");
  const metric = await accountMetric(u.token);
  const slug = await newProject(u.token, "device-rows");
  const started = await post("/v1/auth/device", { project: slug });
  assert.equal(started.status, 201);
  const approved = await post(`/v1/auth/device/${started.body.user_code}/approve`, undefined, { token: u.token });
  assert.equal(approved.status, 200);
  // the totals are written after each response
  await delay(1500);
  const before = { owner: rowsUsed(metric), instance: rowsUsed("rows") };

  // the request that collects the key has no credentials: it acts for the owner, who approved it
  const collected = await post("/v1/auth/device/token", { device_code: started.body.device_code });
  assert.equal(collected.status, 200);
  const owner = (await rowsReach(metric, before.owner + 1)) - before.owner;
  assert.ok(owner > 0, "the key and the removed request count for the owner");
  await delay(500);
  assert.equal(rowsUsed("rows") - before.instance, owner, "and for the instance, once");
});

test("writes stop at the account's daily budget; reading, deleting, taking an action back and signing out go on", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("budget");
  const metric = await accountMetric(u.token);
  const slug = await newProject(u.token, "budget");
  const apiKey = (await post(`/v1/projects/${slug}/api-keys`, { name: "writer", scopes: "read,write" }, { token: u.token })).body;
  const other = await newUser("budget-other");
  const createKey = (token) => post(`/v1/projects/${slug}/keys`, { key: "budget.new" }, { token });
  assert.equal((await post(`/v1/projects/${slug}/keys`, { key: "budget.old" }, { token: u.token })).status, 201);

  try {
    setRowsUsed(metric, ACCOUNT_DAILY_WRITES);
    const res = await createKey(u.token);
    assert.equal(res.status, 429);
    assert.equal(res.body.error.code, "quota_exceeded");
    assert.equal(
      res.body.error.message,
      "Your account has used its daily budget of 200,000 database rows written. Changes are paused until 00:00 UTC; reading still works.",
    );
    const now = new Date();
    const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    const { retry_after: retryAfter, used, ...details } = res.body.error.details;
    assert.deepEqual(details, { metric: "writes", scope: "account", limit: ACCOUNT_DAILY_WRITES, resets_at: new Date(midnight).toISOString() });
    assert.ok(used >= ACCOUNT_DAILY_WRITES);
    assert.equal(res.headers.get("retry-after"), String(retryAfter));
    assert.ok(Math.abs(retryAfter - (midnight - Date.now()) / 1000) < 60, `retry-after ${retryAfter}`);

    // the project's API key writes for the same account, and so do MCP tools
    const byKey = await createKey(apiKey.key);
    assert.equal(byKey.status, 429);
    assert.match(byKey.body.error.message, /^The account that owns this project has used its daily budget/);
    const tool = await mcp(u.token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "set_translations", arguments: { project: slug, language: "en", items: [{ key: "budget.mcp", text: "x" }] } },
    });
    assert.equal(tool.body.result.isError, true);
    assert.match(tool.body.result.content[0].text, /\(quota_exceeded\)/);

    // reading, deleting, taking that back and signing out go on, and other accounts are not affected
    assert.equal((await get(`/v1/projects/${slug}/keys`, { token: u.token })).status, 200);
    const deleted = await call("DELETE", `/v1/projects/${slug}/keys/budget.old`, { token: u.token });
    assert.equal(deleted.status, 200);
    assert.equal((await post(`/v1/projects/${slug}/operations/${deleted.body.operation}/undo`, {}, { token: u.token })).status, 200);
    assert.equal((await post(`/v1/projects/${slug}/bulk`, { action: "delete", filter: {} }, { token: u.token })).status, 429);
    // out of the trash too, and both up to twice the budget: deleting and bringing back in turns has an end
    const again = await call("DELETE", `/v1/projects/${slug}/keys/budget.old`, { token: u.token });
    const ids = (await get(`/v1/projects/${slug}/trash`, { token: u.token })).body.data.map((k) => k.id);
    const restore = () => post(`/v1/projects/${slug}/trash/restore`, { ids }, { token: u.token });
    setRowsUsed(metric, 2 * ACCOUNT_DAILY_WRITES);
    for (const refused of [await restore(), await post(`/v1/projects/${slug}/operations/${again.body.operation}/undo`, {}, { token: u.token })]) {
      assert.equal(refused.status, 429);
      assert.equal(refused.body.error.details.limit, ACCOUNT_DAILY_WRITES);
    }
    setRowsUsed(metric, ACCOUNT_DAILY_WRITES);
    assert.equal((await restore()).body.restored.length, 1);
    assert.equal((await post(`/v1/projects/${slug}/export`, { language: "en", format: "arb" }, { token: u.token })).status, 200);
    assert.equal((await call("DELETE", `/v1/projects/${slug}/api-keys/${apiKey.id}`, { token: u.token })).status, 200);
    const session = await post("/v1/auth/login", { email: u.email, password: u.password });
    assert.equal(session.status, 200);
    assert.equal((await post("/v1/auth/logout", undefined, { token: session.body.token })).status, 200);
    await newProject(other.token, "budget-other");
  } finally {
    d1(`DELETE FROM usage_daily WHERE metric = '${metric}'`);
  }
  assert.equal((await createKey(u.token)).status, 201);
});

test("large writes sent at the same time do not pass the daily budget together", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("burst");
  const metric = await accountMetric(u.token);
  const slug = await newProject(u.token, "burst");
  const languages = ["vi", "ja", "de", "fr"];
  for (const tag of languages) assert.equal((await post(`/v1/projects/${slug}/languages`, { tag }, { token: u.token })).status, 201);
  assert.equal((await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data: flat(50, "burst") }, { token: u.token })).status, 200);
  await delay(1500);
  const copy = (language) => post(`/v1/projects/${slug}/bulk`, { action: "copy", from: "en", languages: [language], filter: {} }, { token: u.token });
  try {
    // room for less than one of them
    const before = ACCOUNT_DAILY_WRITES - 10;
    setRowsUsed(metric, before);
    const answers = await Promise.all(languages.map(copy));
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 429, 429, 429]);
    for (const { body } of answers.filter((r) => r.status === 429)) {
      assert.deepEqual([body.error.code, body.error.details.scope], ["quota_exceeded", "account"]);
    }
    assert.equal(answers.find((r) => r.status === 200).body.changed, 50);
    // what it took ahead goes back, and what it wrote stays
    await delay(1500);
    const wrote = rowsUsed(metric) - before;
    assert.ok(wrote >= 50 * 3 && wrote <= 50 * 9 + 20, `${wrote} rows for 50 texts`);

    // those that find nothing to do take nothing, and are not in each other's way
    setRowsUsed(metric, before);
    const idle = () => post(`/v1/projects/${slug}/bulk`, { action: "unapprove", languages, filter: {} }, { token: u.token });
    assert.deepEqual((await Promise.all([idle(), idle(), idle(), idle()])).map((r) => [r.status, r.body.changed]), Array(4).fill([200, 0]));
  } finally {
    d1(`DELETE FROM usage_daily WHERE metric = '${metric}'`);
  }
});

test("writes stop at the instance's daily budget, for every account", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("instance");
  const slug = await newProject(u.token, "instance");
  const saved = rowsUsed("rows");
  try {
    setRowsUsed("rows", DAILY_WRITES);
    const res = await post(`/v1/projects/${slug}/keys`, { key: "instance.new" }, { token: u.token });
    assert.equal(res.status, 429);
    assert.equal(res.body.error.code, "quota_exceeded");
    assert.deepEqual([res.body.error.details.metric, res.body.error.details.scope], ["writes", "instance"]);
    assert.match(res.body.error.message, /^This instance has used its daily budget of 1,000,000 database rows written\./);
    // signing in and resetting a password still work, so people can read; sign-ups wait, as a new
    // account could not write
    assert.equal((await post("/v1/auth/login", { email: u.email, password: u.password })).status, 200);
    assert.equal((await post("/v1/auth/password/forgot", { email: u.email })).status, 200);
    const signup = await post("/v1/auth/signup", { email: `limits-paused-${RUN}@example.com`, password: "password123" });
    assert.equal(signup.status, 429);
    assert.equal(signup.body.error.code, "quota_exceeded");
    assert.equal(
      signup.body.error.message,
      "This instance has used its daily budget of 1,000,000 database rows written. Sign-ups are paused until 00:00 UTC.",
    );
    assert.equal(signup.body.error.details.scope, "instance");
    // so do sign-in requests for browser approval, whose key could not write either
    const device = await post("/v1/auth/device", { project: slug });
    assert.equal(device.status, 429);
    assert.equal(
      device.body.error.message,
      "This instance has used its daily budget of 1,000,000 database rows written. New sign-in requests are paused until 00:00 UTC.",
    );
  } finally {
    setRowsUsed("rows", saved);
  }
  assert.equal((await post(`/v1/projects/${slug}/keys`, { key: "instance.new" }, { token: u.token })).status, 201);
  assert.equal((await post("/v1/auth/signup", { email: `limits-paused-${RUN}@example.com`, password: "password123" })).status, 201);
  assert.equal((await post("/v1/auth/device", { project: slug })).status, 201);
});

// ---------- machine translation near the daily cap ----------

test("machine translation takes the strings that fit what is left today first", { skip: NEEDS_STATE }, async (t) => {
  const u = await newUser("mt-fit");
  const slug = await newProject(u.token, "mt-fit");
  assert.equal((await post(`/v1/projects/${slug}/languages`, { tag: "vi" }, { token: u.token })).status, 201);
  const data = { ...flat(6, "fit.long", () => "A sentence much longer than what is left today."), "fit.short": "Hi" };
  assert.equal((await post(`/v1/projects/${slug}/import`, { language: "en", format: "flat-json", data }, { token: u.token })).status, 200);
  try {
    setMtUsed(MT_DAILY_CHARS - 10);
    // one key per call, and only the short text fits: it is picked whatever the order of the keys
    const res = await post(`/v1/projects/${slug}/translate`, { language: "vi", limit: 1 }, { token: u.token });
    t.diagnostic(res.status === 200 ? "Workers AI answered" : "no Workers AI here: the call got past the quota");
    if (res.status === 200) {
      assert.deepEqual(res.body.deferred_keys, []);
      assert.equal(res.body.translated + res.body.failed_keys.length, 1);
      if (res.body.failed_keys.length) assert.deepEqual(res.body.failed_keys, ["fit.short"]);
    } else {
      assert.equal(res.status, 502, JSON.stringify(res.body));
      assert.equal(res.body.error.code, "mt_unavailable");
    }
  } finally {
    d1("DELETE FROM usage_daily WHERE metric = 'mt_chars'");
  }
});

test("auto-MT after a batch spends its texts on empty translations only", { skip: NEEDS_STATE }, async () => {
  const u = await newUser("batch-mt");
  const slug = await newProject(u.token, "batch-mt");
  for (const tag of ["vi", "fr"]) assert.equal((await post(`/v1/projects/${slug}/languages`, { tag }, { token: u.token })).status, 201);
  const batch = (items) => call("PUT", `/v1/projects/${slug}/translations/batch`, { token: u.token, body: { items } });
  const names = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}.k${String(i).padStart(2, "0")}`);
  // keys translated into both other languages, keys with French only, and keys with neither
  const full = names("full", 30);
  const half = names("half", 15);
  const none = names("none", 20);
  const seeded = await batch([
    ...full.flatMap((key) => ["en", "vi", "fr"].map((language) => ({ key, language, text: `${language} ${key}` }))),
    ...half.flatMap((key) => ["en", "fr"].map((language) => ({ key, language, text: `${language} ${key}` }))),
    ...none.map((key) => ({ key, language: "en", text: `en ${key}` })),
  ]);
  assert.equal(seeded.status, 200, JSON.stringify(seeded.body));
  assert.equal((await call("PATCH", `/v1/projects/${slug}`, { token: u.token, body: { auto_mt: true } })).status, 200);
  try {
    // today's allowance is used up, so the background work stops before calling the model
    setMtUsed(MT_DAILY_CHARS);
    const res = await batch([...full, ...half, ...none].map((key) => ({ key, language: "en", text: `Changed ${key}` })));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    // 40 texts, one per empty translation: none for the full keys, 15 for the half ones and 24 for
    // twelve of the empty ones; the other eight wait
    assert.deepEqual(res.body.auto_mt, { queued_keys: 27, skipped_keys: 8 });
  } finally {
    d1("DELETE FROM usage_daily WHERE metric = 'mt_chars'");
  }
});
