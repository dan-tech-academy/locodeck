import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const MCP_URL = new URL("/mcp", BASE);
const PING = { jsonrpc: "2.0", id: 1, method: "ping" };
const READ_TOOLS = ["export_translations", "get_project", "get_translation_history", "list_projects", "list_translations", "run_qa"];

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

const token = (params, headers) => form("/oauth/token", params, headers);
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
  return { code: back.searchParams.get("code"), verifier, redirectUri };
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
  assert.equal((await client.listTools()).tools.length, 15);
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

test("authorization endpoint: untrusted errors stay here, trusted ones go back to the app", async () => {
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

  const backWith = async (params, error) => {
    const res = await authorize({ ...base, ...params });
    assert.equal(res.status, 302, JSON.stringify(params));
    const u = new URL(res.location);
    assert.equal(`${u.origin}${u.pathname}`, "https://app.example/cb");
    assert.equal(u.searchParams.get("error"), error);
    assert.equal(u.searchParams.get("state"), "s1");
    assert.equal(u.searchParams.get("iss"), BASE);
  };
  await backWith({ response_type: "token" }, "unsupported_response_type");
  await backWith({ code_challenge: "" }, "invalid_request");
  await backWith({ code_challenge_method: "plain" }, "invalid_request");
  await backWith({ resource: "https://other.example/mcp" }, "invalid_target");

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

test("refresh tokens rotate, and a replayed one ends the grant", async () => {
  const reg = await register({ client_name: "Refresher", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const clientId = reg.body.client_id;
  const first = await exchange(clientId, await approvedCode({ clientId, redirectUri: "http://127.0.0.1/cb" }));
  assert.equal(first.status, 200);

  const second = await token({ grant_type: "refresh_token", refresh_token: first.body.refresh_token, client_id: clientId });
  assert.equal(second.status, 200);
  assert.notEqual(second.body.refresh_token, first.body.refresh_token);
  assert.notEqual(second.body.access_token, first.body.access_token);

  const narrowed = await token({ grant_type: "refresh_token", refresh_token: second.body.refresh_token, client_id: clientId, scope: "read" });
  assert.equal(narrowed.body.scope, "read");
  const widened = await token({ grant_type: "refresh_token", refresh_token: narrowed.body.refresh_token, client_id: clientId, scope: "read write" });
  assert.equal(widened.body.error, "invalid_scope");

  const stranger = await register({ client_name: "Stranger", redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" });
  const stolen = await token({ grant_type: "refresh_token", refresh_token: narrowed.body.refresh_token, client_id: stranger.body.client_id });
  assert.equal(stolen.body.error, "invalid_grant");

  // the first refresh token was spent; presenting it again ends the grant, newest tokens included
  const replay = await token({ grant_type: "refresh_token", refresh_token: first.body.refresh_token, client_id: clientId });
  assert.equal(replay.body.error, "invalid_grant");
  const latest = await token({ grant_type: "refresh_token", refresh_token: narrowed.body.refresh_token, client_id: clientId });
  assert.equal(latest.body.error, "invalid_grant");
  assert.equal((await rpc(narrowed.body.access_token, PING)).status, 401);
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
    assert.match(missing.text, /HTTP 404/);
    const dotted = await attempt(`${origin}/a/../client.json`);
    assert.equal(dotted.status, 400);
  } finally {
    server.close();
  }
});
