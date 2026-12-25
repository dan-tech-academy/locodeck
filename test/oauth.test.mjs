import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { STATE, d1 } from "./local-d1.mjs";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const NEEDS_STATE = !STATE && "needs the local test database (run through npm test)";
const MCP_URL = new URL("/mcp", BASE);
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const READ_TOOLS = ["export_translations", "get_glossary", "get_project", "get_translation_history", "list_comments", "list_deliveries", "list_members", "list_notifications", "list_projects", "list_tags", "list_translations", "list_trash", "run_qa", "search_memory"];

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}

async function rpc(token, body) {
  const res = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function register(metadata) {
  const res = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(metadata),
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
}

async function authorize(params) {
  const url = new URL("/oauth/authorize", BASE);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  const res = await fetch(url, { redirect: "manual" });
  return {
    status: res.status,
    location: res.headers.get("location"),
    contentType: res.headers.get("content-type") ?? "",
    text: await res.text(),
  };
}

async function form(path, params, headers = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(params),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const LONG_AGO = "2000-01-01T00:00:00.000Z";

const token = (params, headers) => form("/oauth/token", params, headers);
const refresh = (clientId, refreshToken, extra = {}) =>
  token({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, ...extra });
const revoke = (params, headers) => form("/oauth/revoke", params, headers);
const basic = (id, secret) => ({ authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` });

const state = {};

// Runs the authorization request and approves it on the consent API, as the dashboard does.
async function approvedCode({ clientId, redirectUri, scope = "read write translate", inspect }) {
  const { verifier, challenge } = pkce();
  const step = await authorize({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st",
    scope,
    resource: `${BASE}/mcp`,
  });
  assert.equal(step.status, 302, step.text);
  const requestId = step.location.split("/").pop();
  if (inspect) inspect((await api(`/v1/oauth/requests/${requestId}`, { token: state.token })).body);
  const approved = await api(`/v1/oauth/requests/${requestId}/approve`, { method: "POST", token: state.token });
  assert.equal(approved.status, 200);
  const back = new URL(approved.body.redirect_to);
  return { code: back.searchParams.get("code"), verifier, redirectUri, redirectTo: approved.body.redirect_to };
}

const exchange = (clientId, flow, extra = {}) =>
  token({
    grant_type: "authorization_code",
    code: flow.code,
    code_verifier: flow.verifier,
    client_id: clientId,
    redirect_uri: flow.redirectUri,
    ...extra,
  });

// In-memory OAuth client provider for the MCP SDK.
class MemoryProvider {
  constructor(redirectUrl) {
    this._redirectUrl = redirectUrl;
  }
  get redirectUrl() {
    return this._redirectUrl;
  }
  get clientMetadata() {
    return {
      client_name: "Test Agent",
      redirect_uris: [this._redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  state() {
    return "state-123";
  }
  clientInformation() {
    return this._client;
  }
  saveClientInformation(info) {
    this._client = info;
  }
  tokens() {
    return this._tokens;
  }
  saveTokens(tokens) {
    this._tokens = tokens;
  }
  redirectToAuthorization(url) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier) {
    this._verifier = verifier;
  }
  codeVerifier() {
    return this._verifier;
  }
}

test("oauth setup: user, project and a project API key", async () => {
  const signup = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: "oauth@example.com", password: "password123", name: "OAuth" },
  });
  assert.equal(signup.status, 201);
  state.token = signup.body.token;
  const project = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "OAuth Demo", slug: "oauth-demo" } });
  assert.equal(project.status, 201);
  const key = await api("/v1/projects/oauth-demo/api-keys", { method: "POST", token: state.token, body: { name: "k", scopes: "read" } });
  state.apiKey = key.body.key;
});

test("discovery metadata (RFC 9728, RFC 8414)", async () => {
  const prm = await api("/.well-known/oauth-protected-resource/mcp");
  assert.equal(prm.status, 200);
  assert.equal(prm.body.resource, `${BASE}/mcp`);
  assert.deepEqual(prm.body.authorization_servers, [BASE]);
  assert.deepEqual(prm.body.scopes_supported, ["read", "write", "translate"]);
  assert.deepEqual(prm.body.bearer_methods_supported, ["header"]);

  const root = await api("/.well-known/oauth-protected-resource");
  assert.equal(root.body.resource, BASE);

  const as = await api("/.well-known/oauth-authorization-server");
  assert.equal(as.body.issuer, BASE);
  assert.equal(as.body.authorization_endpoint, `${BASE}/oauth/authorize`);
  assert.equal(as.body.token_endpoint, `${BASE}/oauth/token`);
  assert.equal(as.body.registration_endpoint, `${BASE}/oauth/register`);
  assert.equal(as.body.revocation_endpoint, `${BASE}/oauth/revoke`);
  assert.deepEqual(as.body.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(as.body.grant_types_supported, ["authorization_code", "refresh_token"]);
  assert.equal(as.body.client_id_metadata_document_supported, true);
  assert.equal(as.body.authorization_response_iss_parameter_supported, true);

  const cors = await fetch(`${BASE}/.well-known/oauth-authorization-server`, { headers: { origin: "https://inspector.example" } });
  assert.equal(cors.headers.get("access-control-allow-origin"), "*");
});

test("the MCP SDK client signs in end to end", async () => {
  const provider = new MemoryProvider("http://127.0.0.1:53682/callback");
  const transport = new StreamableHTTPClientTransport(MCP_URL, { authProvider: provider });
  await assert.rejects(new Client({ name: "oauth-test", version: "1.0.0" }).connect(transport), (e) => e instanceof UnauthorizedError);

  const authUrl = provider.authorizationUrl;
  assert.ok(authUrl, "the SDK registered a client and built an authorization URL");
  assert.equal(authUrl.searchParams.get("resource"), `${BASE}/mcp`);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");

  // the browser part, headless: authorize hands over to the dashboard's consent screen
  const step = await fetch(authUrl, { redirect: "manual" });
  assert.equal(step.status, 302);
  const location = step.headers.get("location");
  assert.match(location, /^\/#\/authorize\/[0-9a-f]{48}$/);
  const requestId = location.split("/").pop();

  const details = await api(`/v1/oauth/requests/${requestId}`, { token: state.token });
  assert.equal(details.status, 200);
  assert.equal(details.body.client.name, "Test Agent");
  assert.equal(details.body.client.kind, "dcr");
  assert.equal(details.body.redirect_host, "127.0.0.1:53682");
  assert.deepEqual(details.body.scopes, ["read", "write", "translate"]);

  const approved = await api(`/v1/oauth/requests/${requestId}/approve`, { method: "POST", token: state.token });
  assert.equal(approved.status, 200);
  const back = new URL(approved.body.redirect_to);
  assert.equal(`${back.origin}${back.pathname}`, "http://127.0.0.1:53682/callback");
  assert.equal(back.searchParams.get("state"), "state-123");
  assert.equal(back.searchParams.get("iss"), BASE);

  await transport.finishAuth(back.searchParams.get("code"));
  const tokens = provider.tokens();
  assert.match(tokens.access_token, /^ldk_oat_/);
  assert.match(tokens.refresh_token, /^ldk_ort_/);

  const client = new Client({ name: "oauth-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(MCP_URL, { authProvider: provider }));
  assert.equal((await client.listTools()).tools.length, 37);
  const projects = await client.callTool({ name: "list_projects", arguments: {} });
  assert.ok(!projects.isError);
  assert.ok(projects.structuredContent.data.some((p) => p.slug === "oauth-demo"));
  await client.close();

  // the token is for the MCP endpoint only, and cannot manage connected apps
  assert.equal((await api("/v1/me", { token: tokens.access_token })).status, 401);
  assert.equal((await api("/v1/oauth/grants", { token: tokens.access_token })).status, 401);
  // a request is decided once
  assert.equal((await api(`/v1/oauth/requests/${requestId}/approve`, { method: "POST", token: state.token })).status, 404);
  state.sdk = provider;
});

test("connected apps: list and disconnect", async () => {
  assert.equal((await api("/v1/oauth/grants")).status, 401);
  assert.equal((await api("/v1/oauth/grants", { token: state.apiKey })).status, 401);
  const grants = await api("/v1/oauth/grants", { token: state.token });
  assert.equal(grants.status, 200);
  const row = grants.body.data.find((g) => g.client_name === "Test Agent");
  assert.ok(row);
  assert.deepEqual(row.scopes, ["read", "write", "translate"]);
  assert.ok(row.last_used_at);

  assert.equal((await api(`/v1/oauth/grants/${row.id}`, { method: "DELETE", token: state.token })).status, 200);
  const after = await rpc(state.sdk.tokens().access_token, PING);
  assert.equal(after.status, 401);
  assert.match(after.headers.get("www-authenticate"), /error="invalid_token"/);
  const refresh = await token({
    grant_type: "refresh_token",
    refresh_token: state.sdk.tokens().refresh_token,
    client_id: state.sdk.clientInformation().client_id,
  });
  assert.equal(refresh.body.error, "invalid_grant");
  assert.equal((await api(`/v1/oauth/grants/${row.id}`, { method: "DELETE", token: state.token })).status, 404);
});

test("dynamic client registration validates metadata (RFC 7591)", async () => {
  const rejects = async (metadata, error) => {
    const res = await register(metadata);
    assert.equal(res.status, 400, JSON.stringify(metadata));
    assert.equal(res.body.error, error);
  };
  await rejects({}, "invalid_redirect_uri");
  await rejects({ redirect_uris: ["http://evil.example/cb"] }, "invalid_redirect_uri");
  await rejects({ redirect_uris: ["javascript:alert(1)"] }, "invalid_redirect_uri");
  await rejects({ redirect_uris: ["https://app.example/cb#fragment"] }, "invalid_redirect_uri");
  await rejects({ redirect_uris: ["https://app.example/cb"], grant_types: ["client_credentials"] }, "invalid_client_metadata");
  await rejects({ redirect_uris: ["https://app.example/cb"], token_endpoint_auth_method: "private_key_jwt" }, "invalid_client_metadata");
  await rejects({ redirect_uris: ["https://user:pw@app.example/cb"] }, "invalid_redirect_uri");
  await rejects({ redirect_uris: [`https://app.example/${"a".repeat(600)}`] }, "invalid_redirect_uri");
  await rejects({ redirect_uris: Array.from({ length: 6 }, (_, i) => `https://app.example/cb${i}`) }, "invalid_redirect_uri");
  const oversized = await fetch(`${BASE}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: ["https://app.example/cb"], client_name: "x".repeat(9000) }),
  });
  assert.equal(oversized.status, 413);

  // names lose control and invisible formatting characters (bidi overrides, zero-width spaces)
  const disguised = await register({
    client_name: "Trusted\u202Eppa\u200B",
    redirect_uris: ["https://app.example/cb"],
    token_endpoint_auth_method: "none",
  });
  assert.equal(disguised.body.client_name, "Trusted ppa");

  const native = await register({
    client_name: "Cursor",
    redirect_uris: ["cursor://anysphere.cursor-retrieval/oauth/callback"],
    token_endpoint_auth_method: "none",
  });
  assert.equal(native.status, 201);
  assert.equal(native.body.token_endpoint_auth_method, "none");
  assert.equal(native.body.client_secret, undefined);

  // RFC 7591 default: a confidential client with a secret
  const confidential = await register({ client_name: "Server app", redirect_uris: ["https://app.example/cb"] });
  assert.equal(confidential.status, 201);
  assert.equal(confidential.body.token_endpoint_auth_method, "client_secret_basic");
  assert.match(confidential.body.client_secret, /^ldk_ocs_/);
  assert.equal(confidential.headers.get("cache-control"), "no-store");
});

test("registration and authorization requests are rate limited per client address", async () => {
  // the Workers Rate Limiting binding: 30 calls a minute per address and endpoint
  const address = `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
  const registerFrom = () =>
    fetch(`${BASE}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": address },
      body: JSON.stringify({ redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" }),
    });
  let limited = null;
  for (let attempt = 1; attempt <= 70 && !limited; attempt++) {
    const res = await registerFrom();
    if (res.status === 429) limited = { attempt, res, body: await res.json() };
    else assert.equal(res.status, 201);
  }
  assert.ok(limited, "registrations from one address are limited");
  assert.ok(limited.attempt > 30, `limited after ${limited.attempt} registrations`);
  assert.equal(limited.body.error, "temporarily_unavailable");
  assert.equal(limited.res.headers.get("retry-after"), "60");

  const authorizeFrom = () =>
    fetch(`${BASE}/oauth/authorize?client_id=unknown`, { headers: { "cf-connecting-ip": address }, redirect: "manual" });
  let page = null;
  for (let attempt = 1; attempt <= 70 && !page; attempt++) {
    const res = await authorizeFrom();
    if (res.status === 429) page = await res.text();
    else assert.equal(res.status, 400);
  }
  assert.match(page ?? "", /Too many sign-in attempts/);
});

test("authorization endpoint: nothing goes back to the app before the user decides", async () => {
  const reg = await register({ client_name: "Errors", redirect_uris: ["https://app.example/cb"], token_endpoint_auth_method: "none" });
  const { challenge } = pkce();
  const base = {
    response_type: "code",
    client_id: reg.body.client_id,
    redirect_uri: "https://app.example/cb",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s1",
  };

  const unknownClient = await authorize({ ...base, client_id: "not-registered" });
  assert.equal(unknownClient.status, 400);
  assert.match(unknownClient.contentType, /text\/html/);
  const otherRedirect = await authorize({ ...base, redirect_uri: "https://evil.example/cb" });
  assert.equal(otherRedirect.status, 400);
  assert.match(otherRedirect.text, /redirect_uri/);

  // Anyone can register a client with any redirect URI, so errors found before consent are shown
  // on this server's page; redirecting them would make it an open redirector (RFC 9700 4.11.2).
  const staysHere = async (params, text) => {
    const res = await authorize({ ...base, ...params });
    assert.equal(res.status, 400, JSON.stringify(params));
    assert.equal(res.location, null);
    assert.match(res.contentType, /text\/html/);
    assert.match(res.text, text);
  };
  await staysHere({ response_type: undefined }, /response_type/);
  await staysHere({ response_type: "token" }, /response_type/);
  await staysHere({ code_challenge: "" }, /PKCE/);
  await staysHere({ code_challenge_method: "plain" }, /PKCE/);
  await staysHere({ code_challenge: "too-short" }, /code_challenge/);
  await staysHere({ resource: "https://other.example/mcp" }, /resource/);

  // a loopback redirect may pick its port, but carries no fragment and no credentials
  const loopback = await register({ client_name: "Loopback", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const viaLoopback = (redirectUri) => authorize({ ...base, client_id: loopback.body.client_id, redirect_uri: redirectUri });
  assert.equal((await viaLoopback("http://127.0.0.1:5555/cb")).status, 302);
  assert.equal((await viaLoopback("http://127.0.0.1:5555/cb#frag")).status, 400);
  assert.equal((await viaLoopback("http://user:pw@127.0.0.1:5555/cb")).status, 400);

  // the user declines on the consent screen
  const pending = await authorize(base);
  const denied = await api(`/v1/oauth/requests/${pending.location.split("/").pop()}/deny`, { method: "POST", token: state.token });
  const u = new URL(denied.body.redirect_to);
  assert.equal(u.searchParams.get("error"), "access_denied");
  assert.equal(u.searchParams.get("state"), "s1");

  // the consent API needs a signed-in user
  const another = await authorize(base);
  const requestId = another.location.split("/").pop();
  assert.equal((await api(`/v1/oauth/requests/${requestId}`)).status, 401);
  assert.equal((await api(`/v1/oauth/requests/${requestId}`, { token: state.apiKey })).status, 401);
  assert.equal((await api("/v1/oauth/requests/does-not-exist", { token: state.token })).status, 404);
});

test("the registered redirect URI comes back unchanged, with the outcome appended", async () => {
  const redirectUri = "https://app.example/cb?x=a%20b&y=c'd";
  const reg = await register({ client_name: "Query", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" });
  const flow = await approvedCode({ clientId: reg.body.client_id, redirectUri });
  assert.ok(flow.redirectTo.startsWith(`${redirectUri}&code=ldk_oac_`), flow.redirectTo);
  assert.equal(new URL(flow.redirectTo).searchParams.get("iss"), BASE);
});

// an app that reached the instance at an address it had before; node:http can name that host
const askAtOldHost = (path, { method = "GET", headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = httpRequest(`${BASE}${path}`, { method, headers: { ...headers, host: "old.locodeck.example.com" } });
    req.once("error", reject);
    req.once("response", async (res) => {
      let text = "";
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode, location: res.headers.location, text });
    });
    req.end(body);
  });

test("iss names the address the sign-in began at, whichever address the consent page is open at", async () => {
  const { issuer } = JSON.parse((await askAtOldHost("/.well-known/oauth-authorization-server")).text);
  assert.equal(issuer, "http://old.locodeck.example.com");

  const reg = await register({ client_name: "Set up earlier", redirect_uris: ["https://app.example/cb"], token_endpoint_auth_method: "none" });
  const query = new URLSearchParams({
    response_type: "code",
    client_id: reg.body.client_id,
    code_challenge: pkce().challenge,
    code_challenge_method: "S256",
    resource: `${issuer}/mcp`,
  });
  for (const decision of ["approve", "deny"]) {
    const step = await askAtOldHost(`/oauth/authorize?${query}`);
    assert.equal(step.status, 302, step.text);
    const requestId = step.location.split("/").pop();
    const decided = await api(`/v1/oauth/requests/${requestId}/${decision}`, { method: "POST", token: state.token });
    assert.equal(decided.status, 200);
    assert.equal(new URL(decided.body.redirect_to).searchParams.get("iss"), issuer, decision);
  }
});

test("an access token opens MCP only at the address it was made for", async () => {
  const resource = "http://old.locodeck.example.com/mcp";
  const redirectUri = "https://app.example/cb";
  const reg = await register({ client_name: "Old address", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" });
  const { verifier, challenge } = pkce();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: reg.body.client_id,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  });
  const step = await askAtOldHost(`/oauth/authorize?${query}`);
  const decided = await api(`/v1/oauth/requests/${step.location.split("/").pop()}/approve`, { method: "POST", token: state.token });
  const signedIn = await askAtOldHost("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: reg.body.client_id,
      code: new URL(decided.body.redirect_to).searchParams.get("code"),
      code_verifier: verifier,
      redirect_uri: redirectUri,
      resource,
    }).toString(),
  });
  assert.equal(signedIn.status, 200, signedIn.text);
  const token = JSON.parse(signedIn.text).access_token;

  const there = await askAtOldHost("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify(PING),
  });
  assert.equal(there.status, 200, there.text);
  assert.equal((await rpc(token, PING)).status, 401);
});

test("token endpoint: PKCE, single-use codes, redirect binding", async () => {
  const reg = await register({ client_name: "Tokens", redirect_uris: ["http://127.0.0.1/callback"], token_endpoint_auth_method: "none" });
  const clientId = reg.body.client_id;
  // a loopback redirect may use any port (RFC 8252)
  const flow = await approvedCode({ clientId, redirectUri: "http://127.0.0.1:43123/callback" });

  const wrongVerifier = await exchange(clientId, { ...flow, verifier: "x".repeat(43) });
  assert.equal(wrongVerifier.status, 400);
  assert.equal(wrongVerifier.body.error, "invalid_grant");
  const wrongRedirect = await exchange(clientId, { ...flow, redirectUri: "http://127.0.0.1:43124/callback" });
  assert.equal(wrongRedirect.body.error, "invalid_grant");
  const wrongResource = await exchange(clientId, flow, { resource: "https://other.example/mcp" });
  assert.equal(wrongResource.body.error, "invalid_target");

  const good = await exchange(clientId, flow, { resource: `${BASE}/mcp` });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  assert.equal(good.body.token_type, "Bearer");
  assert.equal(good.body.expires_in, 3600);
  assert.equal(good.body.scope, "read write translate");
  assert.match(good.body.access_token, /^ldk_oat_/);
  assert.match(good.body.refresh_token, /^ldk_ort_/);
  assert.equal(good.headers.get("cache-control"), "no-store");
  assert.equal((await rpc(good.body.access_token, PING)).status, 200);

  // a replayed code revokes what it produced
  const replay = await exchange(clientId, flow);
  assert.equal(replay.body.error, "invalid_grant");
  assert.equal((await rpc(good.body.access_token, PING)).status, 401);

  assert.equal((await token({ grant_type: "password", client_id: clientId })).body.error, "unsupported_grant_type");
  const noClient = await token({ grant_type: "authorization_code", code: "x", code_verifier: "y" });
  assert.equal(noClient.status, 401);
  assert.equal(noClient.body.error, "invalid_client");
});

test("refresh tokens rotate; a narrower scope applies to the new access token only", async () => {
  const reg = await register({ client_name: "Refresher", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const clientId = reg.body.client_id;
  const first = await exchange(clientId, await approvedCode({ clientId, redirectUri: "http://127.0.0.1/cb", scope: "read write" }));
  assert.equal(first.status, 200);
  assert.equal(first.body.scope, "read write");

  const second = await refresh(clientId, first.body.refresh_token);
  assert.equal(second.status, 200);
  assert.notEqual(second.body.refresh_token, first.body.refresh_token);
  assert.notEqual(second.body.access_token, first.body.access_token);

  const narrowed = await refresh(clientId, second.body.refresh_token, { scope: "read" });
  assert.equal(narrowed.body.scope, "read");
  const tools = await rpc(narrowed.body.access_token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.deepEqual(tools.body.result.tools.map((t) => t.name).sort(), READ_TOOLS);
  // RFC 6749 section 6: the refresh token keeps the scope of the original grant
  const restored = await refresh(clientId, narrowed.body.refresh_token);
  assert.equal(restored.body.scope, "read write");
  const widened = await refresh(clientId, restored.body.refresh_token, { scope: "read write translate" });
  assert.equal(widened.body.error, "invalid_scope");

  // write access does not include switching on machine translation, which spends Workers AI
  const autoMt = await rpc(restored.body.access_token, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "update_project", arguments: { project: "oauth-demo", auto_mt: true } },
  });
  assert.equal(autoMt.body.result.isError, true);
  assert.match(autoMt.body.result.content[0].text, /translate/);

  const stranger = await register({ client_name: "Stranger", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const stolen = await refresh(stranger.body.client_id, restored.body.refresh_token);
  assert.equal(stolen.body.error, "invalid_grant");
  assert.equal((await refresh(clientId, restored.body.refresh_token)).status, 200);
});

test("two refreshes racing with one token: one wins and the sign-in survives", async () => {
  const reg = await register({ client_name: "Racer", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const clientId = reg.body.client_id;
  const signedIn = await exchange(clientId, await approvedCode({ clientId, redirectUri: "http://127.0.0.1/cb" }));
  const results = await Promise.all([1, 2, 3].map(() => refresh(clientId, signedIn.body.refresh_token)));
  const winners = results.filter((r) => r.status === 200);
  assert.equal(winners.length, 1, JSON.stringify(results.map((r) => r.body)));
  for (const r of results.filter((x) => x.status !== 200)) assert.equal(r.body.error, "invalid_grant");

  // within the grace period a spent token is refused without revoking anything
  assert.equal((await refresh(clientId, signedIn.body.refresh_token)).body.error, "invalid_grant");
  assert.equal((await rpc(winners[0].body.access_token, PING)).status, 200);
  assert.equal((await refresh(clientId, winners[0].body.refresh_token)).status, 200);
});

test("each sign-in is its own token family: revoking one leaves the others", async () => {
  const reg = await register({ client_name: "Three devices", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const clientId = reg.body.client_id;
  const signIn = async (scope) => {
    const flow = await approvedCode({ clientId, redirectUri: "http://127.0.0.1/cb", scope });
    return { flow, tokens: (await exchange(clientId, flow)).body };
  };
  const laptop = await signIn("read write translate");
  const desktop = await signIn("read write translate");
  const phone = await signIn("read");
  const listed = async () => (await api("/v1/oauth/grants", { token: state.token })).body.data.find((g) => g.client_id === clientId);
  // one connected app, with what its live sign-ins can do (the latest consent was read only)
  assert.deepEqual((await listed()).scopes, ["read", "write", "translate"]);

  // a replayed code revokes the tokens it produced, and only those
  assert.equal((await exchange(clientId, laptop.flow)).body.error, "invalid_grant");
  assert.equal((await rpc(laptop.tokens.access_token, PING)).status, 401);
  assert.equal((await rpc(desktop.tokens.access_token, PING)).status, 200);

  // signing out on one installation (RFC 7009) leaves the others signed in
  assert.equal((await revoke({ token: desktop.tokens.refresh_token, client_id: clientId })).status, 200);
  assert.equal((await rpc(desktop.tokens.access_token, PING)).status, 401);
  assert.equal((await refresh(clientId, desktop.tokens.refresh_token)).body.error, "invalid_grant");
  assert.equal((await rpc(phone.tokens.access_token, PING)).status, 200);
  assert.deepEqual((await listed()).scopes, ["read"]);
  assert.equal((await refresh(clientId, phone.tokens.refresh_token)).status, 200);
});

test("a spent refresh token presented after the grace period ends that sign-in", { skip: NEEDS_STATE }, async () => {
  const reg = await register({ client_name: "Replayed", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const clientId = reg.body.client_id;
  const first = await exchange(clientId, await approvedCode({ clientId, redirectUri: "http://127.0.0.1/cb" }));
  const second = await refresh(clientId, first.body.refresh_token);
  assert.equal(second.status, 200);
  const other = await exchange(clientId, await approvedCode({ clientId, redirectUri: "http://127.0.0.1/cb" }));

  d1(
    `UPDATE oauth_tokens SET rotated_at = '${LONG_AGO}' WHERE rotated_at IS NOT NULL
       AND grant_id IN (SELECT id FROM oauth_grants WHERE client_id = '${clientId}')`,
  );
  const replay = await refresh(clientId, first.body.refresh_token);
  assert.equal(replay.body.error, "invalid_grant");
  assert.match(replay.body.error_description, /sign in again/);
  assert.equal((await rpc(second.body.access_token, PING)).status, 401);
  assert.equal((await refresh(clientId, second.body.refresh_token)).body.error, "invalid_grant");
  // the user's other sign-in with the same app is untouched
  assert.equal((await rpc(other.body.access_token, PING)).status, 200);
});

test("the scheduled cleanup removes clients nobody uses", { skip: NEEDS_STATE }, async () => {
  const idle = await register({ client_name: "Idle", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const used = await register({ client_name: "Used", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const signedIn = await exchange(used.body.client_id, await approvedCode({ clientId: used.body.client_id, redirectUri: "http://127.0.0.1/cb" }));
  d1(`UPDATE oauth_clients SET last_used_at = '${LONG_AGO}' WHERE id IN ('${idle.body.client_id}', '${used.body.client_id}')`);

  const run = await fetch(`${BASE}/__scheduled?cron=23+*+*+*+*`);
  assert.equal(run.status, 200);

  const { challenge } = pkce();
  const attempt = (clientId) =>
    authorize({ response_type: "code", client_id: clientId, redirect_uri: "http://127.0.0.1/cb", code_challenge: challenge, code_challenge_method: "S256" });
  const gone = await attempt(idle.body.client_id);
  assert.equal(gone.status, 400);
  assert.match(gone.text, /not registered/);
  // an app with a live sign-in stays, whenever it was last authorized
  assert.equal((await rpc(signedIn.body.access_token, PING)).status, 200);
  assert.equal((await attempt(used.body.client_id)).status, 302);
});

test("a read-only grant exposes only read tools", async () => {
  const reg = await register({ client_name: "Reader", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const clientId = reg.body.client_id;
  // unknown scopes are ignored
  const flow = await approvedCode({
    clientId,
    redirectUri: "http://127.0.0.1/cb",
    scope: "read profile",
    inspect: (details) => assert.deepEqual(details.scopes, ["read"]),
  });
  const granted = await exchange(clientId, flow);
  assert.equal(granted.body.scope, "read");

  const list = await rpc(granted.body.access_token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.deepEqual(list.body.result.tools.map((t) => t.name).sort(), READ_TOOLS);
  const write = await rpc(granted.body.access_token, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "set_translations", arguments: { project: "oauth-demo", language: "en", items: [{ key: "a", text: "b" }] } },
  });
  assert.equal(write.body.error.code, -32602);
  const read = await rpc(granted.body.access_token, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "get_project", arguments: { project: "oauth-demo" } },
  });
  assert.equal(read.body.result.structuredContent.slug, "oauth-demo");
});

test("history names the connected app that made a change, even after the app is removed", async () => {
  const reg = await register({ client_name: "History Agent", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  assert.equal(reg.status, 201);
  const clientId = reg.body.client_id;
  const granted = await exchange(clientId, await approvedCode({ clientId, redirectUri: "http://127.0.0.1/cb" }));
  assert.equal(granted.status, 200);
  let id = 0;
  const call = async (name, args) => {
    const res = await rpc(granted.body.access_token, { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } });
    assert.ok(res.body.result && !res.body.result.isError, JSON.stringify(res.body));
    return res.body.result.structuredContent;
  };
  const history = async (language) =>
    (await api(`/v1/projects/oauth-demo/translations/history?language=${language}&key=hist.title`, { token: state.token })).body.data;

  // the user writes the base text; the app translates it and approves its translation
  assert.equal((await api("/v1/projects/oauth-demo/languages", { method: "POST", token: state.token, body: { tag: "de" } })).status, 201);
  const imported = await api("/v1/projects/oauth-demo/import", {
    method: "POST",
    token: state.token,
    body: { language: "en", format: "flat-json", data: { "hist.title": "Hello" } },
  });
  assert.equal(imported.status, 200);
  await call("set_translations", { project: "oauth-demo", language: "de", items: [{ key: "hist.title", text: "Hallo" }] });
  await call("review_translation", { project: "oauth-demo", key: "hist.title", language: "de", action: "approve" });

  const edits = [
    ["oauth_app", "History Agent", "Hallo"],
    ["oauth_app", "History Agent", "Hallo"],
  ];
  assert.deepEqual((await history("de")).map((h) => [h.actor_type, h.actor_name, h.new_text]), edits);
  assert.deepEqual((await history("en")).map((h) => [h.actor_type, h.actor_name]), [["user", null]]);
  // agents read the same entries through MCP
  const viaMcp = await call("get_translation_history", { project: "oauth-demo", key: "hist.title", language: "de" });
  assert.deepEqual(viaMcp.data.map((h) => h.actor_name), ["History Agent", "History Agent"]);

  // the name was recorded with each change, so it outlives the app's registration
  if (STATE) {
    d1(`DELETE FROM oauth_clients WHERE id = '${clientId}'`);
    assert.deepEqual((await history("de")).map((h) => [h.actor_type, h.actor_name, h.new_text]), edits);
  }
});

test("confidential clients authenticate with their secret; revocation (RFC 7009)", async () => {
  const reg = await register({ client_name: "Backend", redirect_uris: ["https://backend.example/cb"] });
  const { client_id: clientId, client_secret: secret } = reg.body;
  const flow = await approvedCode({ clientId, redirectUri: "https://backend.example/cb" });
  const params = { grant_type: "authorization_code", code: flow.code, code_verifier: flow.verifier, redirect_uri: flow.redirectUri };

  const noSecret = await token({ ...params, client_id: clientId });
  assert.equal(noSecret.status, 401);
  assert.equal(noSecret.body.error, "invalid_client");
  const wrongSecret = await token(params, basic(clientId, "ldk_ocs_wrong"));
  assert.equal(wrongSecret.status, 401);
  assert.match(wrongSecret.headers.get("www-authenticate"), /^Basic /);

  const good = await token(params, basic(clientId, secret));
  assert.equal(good.status, 200, JSON.stringify(good.body));
  const refreshed = await token({ grant_type: "refresh_token", refresh_token: good.body.refresh_token, client_id: clientId, client_secret: secret });
  assert.equal(refreshed.status, 200);

  assert.equal((await revoke({ token: refreshed.body.refresh_token }, basic(clientId, "nope"))).status, 401);
  assert.equal((await revoke({ token: "ldk_ort_unknown" }, basic(clientId, secret))).status, 200);
  assert.equal((await revoke({ token: refreshed.body.refresh_token }, basic(clientId, secret))).status, 200);
  assert.equal((await rpc(refreshed.body.access_token, PING)).status, 401);
  const dead = await token({ grant_type: "refresh_token", refresh_token: refreshed.body.refresh_token, client_id: clientId, client_secret: secret });
  assert.equal(dead.body.error, "invalid_grant");
});

test("client ID metadata documents identify a client by its URL", async () => {
  let origin = "";
  const docs = () => ({
    "/client.json": {
      client_id: `${origin}/client.json`,
      client_name: "Metadata Agent",
      redirect_uris: ["http://127.0.0.1:41000/cb"],
      token_endpoint_auth_method: "none",
    },
    "/impostor.json": {
      client_id: "https://somebody-else.example/client.json",
      client_name: "Impostor",
      redirect_uris: ["http://127.0.0.1:41000/cb"],
    },
  });
  const server = createServer((req, res) => {
    if (req.url === "/huge.json") {
      // chunked, with no content-length to check up front
      res.writeHead(200, { "content-type": "application/json" });
      for (let i = 0; i < 20; i++) res.write(" ".repeat(1000));
      res.end("{}");
      return;
    }
    if (req.url === "/broken.json") {
      res.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
      res.write('{"client_id":');
      setTimeout(() => res.destroy(), 20);
      return;
    }
    const doc = docs()[req.url];
    res.writeHead(doc ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(doc ?? { error: "not found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const clientId = `${origin}/client.json`;
    const flow = await approvedCode({
      clientId,
      redirectUri: "http://127.0.0.1:41000/cb",
      inspect: (details) => {
        assert.equal(details.client.kind, "cimd");
        assert.equal(details.client.name, "Metadata Agent");
        assert.equal(details.client.client_id, clientId);
      },
    });
    const granted = await exchange(clientId, flow);
    assert.equal(granted.status, 200, JSON.stringify(granted.body));

    const { challenge } = pkce();
    const attempt = (id) =>
      authorize({
        response_type: "code",
        client_id: id,
        redirect_uri: "http://127.0.0.1:41000/cb",
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
    const impostor = await attempt(`${origin}/impostor.json`);
    assert.equal(impostor.status, 400);
    assert.match(impostor.text, /client_id/);
    const missing = await attempt(`${origin}/missing.json`);
    assert.equal(missing.status, 400);
    assert.match(missing.text, /must answer 200/);
    assert.doesNotMatch(missing.text, /404/);
    const huge = await attempt(`${origin}/huge.json`);
    assert.equal(huge.status, 400);
    assert.match(huge.text, /too large/);
    const broken = await attempt(`${origin}/broken.json`);
    assert.equal(broken.status, 400);
    assert.match(broken.text, /Client metadata document/);
    // only the canonical spelling of a document URL identifies a client: these would all be
    // fetched from /client.json while naming another address
    for (const spelling of ["/a/../client.json", "/a/..\\client.json", "/a/.\t./client.json", "/a/%2e%2e/client.json"]) {
      const dotted = await attempt(`${origin}${spelling}`);
      assert.equal(dotted.status, 400, spelling);
      assert.doesNotMatch(dotted.text, /Metadata Agent/);
    }
  } finally {
    server.close();
  }
});
