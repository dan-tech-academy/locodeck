// The Turnstile check at sign-up (worker/turnstile.ts), with Siteverify played by a stub. Cloudflare's
// test keys cannot stand in for it: their answers carry hostname example.com and no action, which
// the check rightly refuses. Runs in Node directly, without the test server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SITEVERIFY_URL, turnstileConfig, verifyTurnstile } from "../worker/turnstile.ts";

const CONFIG = { siteKey: "site-key", secret: "secret-key", hostnames: null };
const TOKEN = "token-from-the-widget";

// a Siteverify stand-in that records what it was sent
function siteverify(answer) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init, form: Object.fromEntries(new URLSearchParams(init.body.toString())) });
    if (answer instanceof Error) throw answer;
    if (typeof answer === "function") return answer();
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { calls, fetcher };
}

const passed = (extra = {}) => ({ success: true, action: "signup", hostname: "locodeck.example.com", "error-codes": [], ...extra });

test("Turnstile is on only when both the site key and the secret are set", () => {
  assert.equal(turnstileConfig({}), null);
  assert.equal(turnstileConfig({ TURNSTILE_SITE_KEY: "k" }), null);
  assert.equal(turnstileConfig({ TURNSTILE_SECRET: "s" }), null);
  assert.equal(turnstileConfig({ TURNSTILE_SITE_KEY: " ", TURNSTILE_SECRET: "s" }), null);
  assert.deepEqual(turnstileConfig({ TURNSTILE_SITE_KEY: "k", TURNSTILE_SECRET: "s" }), { siteKey: "k", secret: "s", hostnames: null });
  assert.deepEqual(
    turnstileConfig({ TURNSTILE_SITE_KEY: "k", TURNSTILE_SECRET: "s", TURNSTILE_HOSTNAMES: " App.Example.com, ,www.example.com " }),
    { siteKey: "k", secret: "s", hostnames: ["app.example.com", "www.example.com"] },
  );
});

test("a sign-up without a usable token is refused before Siteverify is asked", async () => {
  for (const token of [undefined, null, "", 42, { token: TOKEN }, "x".repeat(2049)]) {
    const stub = siteverify(passed());
    assert.equal(await verifyTurnstile(CONFIG, token, { requestHost: "locodeck.example.com", fetcher: stub.fetcher }), "missing");
    assert.equal(stub.calls.length, 0);
  }
});

test("a token passes when Siteverify accepts it for the sign-up action on this host", async () => {
  const stub = siteverify(passed());
  const outcome = await verifyTurnstile(CONFIG, TOKEN, { requestHost: "LOCODECK.example.com", remoteIp: "203.0.113.7", fetcher: stub.fetcher });
  assert.equal(outcome, "ok");
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].url, SITEVERIFY_URL);
  assert.equal(stub.calls[0].init.method, "POST");
  assert.deepEqual(stub.calls[0].form, { secret: "secret-key", response: TOKEN, remoteip: "203.0.113.7" });
  assert.ok(stub.calls[0].init.signal instanceof AbortSignal, "the call has a timeout");
  // no client address: Siteverify is asked without one
  const bare = siteverify(passed());
  assert.equal(await verifyTurnstile(CONFIG, TOKEN, { requestHost: "locodeck.example.com", fetcher: bare.fetcher }), "ok");
  assert.deepEqual(bare.calls[0].form, { secret: "secret-key", response: TOKEN });
});

test("a token Siteverify refuses, or one solved for another action or site, fails", async () => {
  const answers = [
    { success: false, "error-codes": ["invalid-input-response"] },
    { success: false, "error-codes": ["timeout-or-duplicate"] },
    passed({ success: "true" }),
    passed({ action: "login" }),
    passed({ action: undefined }),
    // what Cloudflare's test secret answers
    { success: true, hostname: "example.com", "error-codes": [] },
    passed({ hostname: "localhost" }),
    passed({ hostname: undefined }),
  ];
  for (const answer of answers) {
    const stub = siteverify(answer);
    assert.equal(await verifyTurnstile(CONFIG, TOKEN, { requestHost: "locodeck.example.com", fetcher: stub.fetcher }), "failed", JSON.stringify(answer));
  }
});

test("TURNSTILE_HOSTNAMES replaces the request's own host", async () => {
  const config = { ...CONFIG, hostnames: ["app.example.com", "www.example.com"] };
  const www = siteverify(passed({ hostname: "www.example.com" }));
  assert.equal(await verifyTurnstile(config, TOKEN, { requestHost: "api.example.com", fetcher: www.fetcher }), "ok");
  const own = siteverify(passed({ hostname: "api.example.com" }));
  assert.equal(await verifyTurnstile(config, TOKEN, { requestHost: "api.example.com", fetcher: own.fetcher }), "failed");
});

test("when Siteverify cannot answer, the sign-up fails closed", async () => {
  const cases = [
    new TypeError("network down"),
    () => new Response("upstream error", { status: 500 }),
    () => new Response("not json", { status: 200 }),
    () => new Response("null", { status: 200, headers: { "content-type": "application/json" } }),
  ];
  const outcomes = [];
  for (const answer of cases) {
    const stub = siteverify(answer);
    outcomes.push(await verifyTurnstile(CONFIG, TOKEN, { requestHost: "locodeck.example.com", fetcher: stub.fetcher }));
  }
  // a JSON null is an answer, but not a pass
  assert.deepEqual(outcomes, ["unavailable", "unavailable", "unavailable", "failed"]);
});
