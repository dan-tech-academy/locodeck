// OAuth 2.1 authorization server for remote MCP clients (claude.ai, ChatGPT, Claude Code, Cursor,
// VS Code, ...). The protected resource is the MCP endpoint at `${origin}/mcp`.
//
// - Discovery: protected resource metadata (RFC 9728) and authorization server metadata (RFC 8414).
// - Clients: dynamic registration (RFC 7591) or a client ID metadata document (an HTTPS client_id).
// - Authorization code flow with PKCE S256 only. The consent screen is the dashboard route
//   `/#/authorize/<request_id>`, which approves or denies through the /v1/oauth API below.
// - Tokens are opaque and hashed at rest. Access tokens are bound to the MCP resource (RFC 8707),
//   so /v1 never accepts them. Refresh tokens rotate, and replaying a spent one revokes the grant.
import { Hono } from "hono";
import type { Context } from "hono";
import { requireSessionUser, resolveActor, type Actor } from "./auth.ts";
import type { Bindings, Variables } from "./types.ts";
import { err, json, nowIso, randomToken, sha256hex, uuid } from "./util.ts";

type Env = { Bindings: Bindings; Variables: Variables };
type Ctx = Context<Env>;

export const OAUTH_SCOPES = ["read", "write", "translate"] as const;

const ACCESS_TOKEN_TTL = 60 * 60;
const REFRESH_TOKEN_TTL = 60 * 60 * 24 * 30;
const CODE_TTL = 60 * 5;
const REQUEST_TTL = 60 * 10;
const METADATA_DOC_TTL = 60 * 60 * 24;
const METADATA_DOC_MAX_BYTES = 10_000;
const UNUSED_CLIENT_TTL = 60 * 60 * 24 * 30;
const MAX_REDIRECT_URIS = 10;
const BLOCKED_SCHEMES = new Set(["javascript:", "data:", "file:", "vbscript:", "about:", "blob:", "ws:", "wss:", "ftp:"]);

type ClientRow = {
  id: string;
  kind: "dcr" | "cimd";
  name: string;
  uri: string | null;
  logo_uri: string | null;
  redirect_uris: string;
  auth_method: string;
  secret_hash: string | null;
  created_at: string;
  refreshed_at: string;
};

class OAuthError extends Error {
  constructor(
    public status: number,
    public error: string,
    public description: string,
    public headers: Record<string, string> = {},
  ) {
    super(description);
  }
}

const isoIn = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
const originOf = (c: Ctx) => new URL(c.req.url).origin;

export function mcpResourceUrl(origin: string): string {
  return `${origin}/mcp`;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function noStore(res: Response): Response {
  res.headers.set("cache-control", "no-store");
  res.headers.set("pragma", "no-cache");
  return res;
}

function oauthErrorResponse(e: OAuthError): Response {
  const res = json({ error: e.error, error_description: e.description }, e.status);
  for (const [k, v] of Object.entries(e.headers)) res.headers.set(k, v);
  return noStore(res);
}

// OAuth endpoints answer errors in the RFC 6749 shape, not the /v1 `{ error: { code } }` shape.
function oauthHandler(fn: (c: Ctx) => Promise<Response>) {
  return async (c: Ctx) => {
    try {
      return await fn(c);
    } catch (e) {
      if (e instanceof OAuthError) return oauthErrorResponse(e);
      throw e;
    }
  };
}

// ---------- scopes, resources, redirect URIs ----------

export function normalizeScope(raw: string | undefined | null): string[] {
  const asked = new Set((raw ?? "").split(/\s+/).filter(Boolean));
  const known = OAUTH_SCOPES.filter((s) => asked.has(s));
  // A client that asks for nothing we know (or nothing at all) gets the full set, shown on the
  // consent screen before the user decides.
  return known.length ? known : [...OAUTH_SCOPES];
}

// The MCP endpoint is the only protected resource. The bare origin is accepted too because a
// client that read root-level metadata names the resource by its origin.
function canonicalResource(raw: string | undefined, origin: string): string | null {
  if (raw === undefined || raw === "") return mcpResourceUrl(origin);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.origin !== origin || u.search || u.hash || u.username || u.password) return null;
  if (u.pathname === "/" || u.pathname === "" || u.pathname === "/mcp" || u.pathname === "/mcp/") {
    return mcpResourceUrl(origin);
  }
  return null;
}

function validRedirectUri(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.hash || raw.includes("#")) return null;
  if (BLOCKED_SCHEMES.has(u.protocol)) return null;
  if (u.protocol === "https:") return raw;
  // plain http only for native apps listening on the loopback interface (RFC 8252 section 7.3)
  if (u.protocol === "http:") return isLoopbackHost(u.hostname) ? raw : null;
  // private-use schemes of native apps, e.g. cursor://anysphere.cursor-retrieval/oauth/callback
  return /^[a-z][a-z0-9+.-]*:$/i.test(u.protocol) ? raw : null;
}

// Exact match, except that a loopback redirect may use any port (RFC 8252 section 7.3).
function matchRedirectUri(requested: string, registered: string[]): boolean {
  if (registered.includes(requested)) return true;
  let r: URL;
  try {
    r = new URL(requested);
  } catch {
    return false;
  }
  if (r.protocol !== "http:" || !isLoopbackHost(r.hostname)) return false;
  return registered.some((candidate) => {
    try {
      const u = new URL(candidate);
      return (
        u.protocol === "http:" &&
        u.hostname === r.hostname &&
        u.pathname === r.pathname &&
        u.search === r.search
      );
    } catch {
      return false;
    }
  });
}

function redirectHost(redirectUri: string): string {
  const u = new URL(redirectUri);
  if (u.protocol === "https:" || u.protocol === "http:") return u.host;
  return u.host ? `${u.protocol}//${u.host}` : u.protocol;
}

function httpsUrlOrNull(raw: unknown, max = 2000): string | null {
  if (typeof raw !== "string" || !raw || raw.length > max) return null;
  try {
    return new URL(raw).protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}

function cleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  // keep the name a single readable line on the consent screen
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  return name || fallback;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function pkceS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  let bin = "";
  for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const PKCE_RE = /^[A-Za-z0-9._~-]{43,128}$/;

// ---------- clients ----------

// A client ID metadata document URL: https with a path, no fragment, credentials or dot segments.
// Plain http on loopback is accepted only when this server itself runs on loopback (local dev).
function isMetadataDocumentClientId(clientId: string, origin: string): boolean {
  let u: URL;
  try {
    u = new URL(clientId);
  } catch {
    return false;
  }
  const localDev = isLoopbackHost(new URL(origin).hostname);
  if (u.protocol !== "https:" && !(localDev && u.protocol === "http:" && isLoopbackHost(u.hostname))) return false;
  if (u.hash || u.username || u.password || clientId.includes("#")) return false;
  if (u.pathname.length < 2) return false;
  // check the raw string: URL parsing already removed any dot segments from u.pathname
  const afterScheme = clientId.slice(clientId.indexOf("//") + 2);
  const slash = afterScheme.indexOf("/");
  const rawPath = slash < 0 ? "" : afterScheme.slice(slash).split("?")[0];
  if (rawPath.split("/").some((s) => /^(\.|%2e){1,2}$/i.test(s))) return false;
  return true;
}

async function fetchMetadataDocument(clientId: string): Promise<{
  name: string;
  uri: string | null;
  logo_uri: string | null;
  redirect_uris: string[];
}> {
  const fail = (why: string) => new OAuthError(400, "invalid_client", `Client metadata document ${why}`);
  let res: Response;
  try {
    res = await fetch(clientId, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw fail("could not be fetched");
  }
  if (res.status !== 200) throw fail(`returned HTTP ${res.status}`);
  if (Number(res.headers.get("content-length") ?? 0) > METADATA_DOC_MAX_BYTES) throw fail("is too large");
  const buf = await res.arrayBuffer();
  if (buf.byteLength > METADATA_DOC_MAX_BYTES) throw fail("is too large");
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    throw fail("is not valid JSON");
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw fail("is not a JSON object");
  if (doc.client_id !== clientId) throw fail("has a client_id that differs from its URL");
  const method = doc.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") {
    throw fail("asks for an unsupported token_endpoint_auth_method (only 'none')");
  }
  const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris : [];
  const redirectUris = uris.map(validRedirectUri);
  if (!redirectUris.length || redirectUris.length > MAX_REDIRECT_URIS || redirectUris.some((u) => !u)) {
    throw fail("has missing or invalid redirect_uris");
  }
  return {
    name: cleanName(doc.client_name, new URL(clientId).host),
    uri: httpsUrlOrNull(doc.client_uri),
    logo_uri: httpsUrlOrNull(doc.logo_uri),
    redirect_uris: redirectUris as string[],
  };
}

// Looks a client up. With `refresh`, a metadata-document client is fetched when unknown or stale.
async function loadClient(db: D1Database, origin: string, clientId: string, refresh: boolean): Promise<ClientRow | null> {
  if (!clientId || clientId.length > 2000) return null;
  const row = await db.prepare("SELECT * FROM oauth_clients WHERE id = ?").bind(clientId).first<ClientRow>();
  if (!isMetadataDocumentClientId(clientId, origin)) return row?.kind === "dcr" ? row : null;
  const fresh = row && Date.parse(row.refreshed_at) > Date.now() - METADATA_DOC_TTL * 1000;
  if (row && (fresh || !refresh)) return row;
  if (!refresh) return null;
  const doc = await fetchMetadataDocument(clientId);
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO oauth_clients (id, kind, name, uri, logo_uri, redirect_uris, auth_method, secret_hash, refreshed_at)
       VALUES (?, 'cimd', ?, ?, ?, ?, 'none', NULL, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, uri = excluded.uri, logo_uri = excluded.logo_uri,
         redirect_uris = excluded.redirect_uris, refreshed_at = excluded.refreshed_at`,
    )
    .bind(clientId, doc.name, doc.uri, doc.logo_uri, JSON.stringify(doc.redirect_uris), now)
    .run();
  return db.prepare("SELECT * FROM oauth_clients WHERE id = ?").bind(clientId).first<ClientRow>();
}

function decodeFormComponent(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

// Token and revocation requests: client_secret_basic, client_secret_post, or a public client_id.
async function authenticateClient(c: Ctx, params: Record<string, string>): Promise<ClientRow> {
  let clientId = params.client_id;
  let secret = params.client_secret;
  let usedBasic = false;
  const auth = c.req.header("authorization");
  if (auth && /^basic\s/i.test(auth)) {
    usedBasic = true;
    let decoded = "";
    try {
      decoded = atob(auth.slice(6).trim());
    } catch {
      /* falls through to invalid_client */
    }
    const i = decoded.indexOf(":");
    if (i > 0) {
      const id = decodeFormComponent(decoded.slice(0, i));
      if (clientId && clientId !== id) throw new OAuthError(400, "invalid_request", "client_id does not match the credentials");
      clientId = id;
      secret = decodeFormComponent(decoded.slice(i + 1));
    } else {
      clientId = "";
    }
  }
  const invalid = () =>
    new OAuthError(
      401,
      "invalid_client",
      "Client authentication failed",
      usedBasic ? { "www-authenticate": 'Basic realm="locodeck"' } : {},
    );
  if (!clientId) throw invalid();
  const client = await loadClient(c.env.DB, originOf(c), clientId, false);
  if (!client) throw invalid();
  if (client.auth_method === "none") return client;
  if (!secret || !client.secret_hash) throw invalid();
  if (!timingSafeEqualStr(await sha256hex(secret), client.secret_hash)) throw invalid();
  return client;
}

// Form-encoded per RFC 6749; JSON is accepted as a courtesy. Repeated parameters are an error.
async function readParams(c: Ctx): Promise<Record<string, string>> {
  const ct = c.req.header("content-type") ?? "";
  const out: Record<string, string> = {};
  if (ct.includes("application/json")) {
    const body = await c.req.json().catch(() => ({}));
    for (const [k, v] of Object.entries(body ?? {})) if (typeof v === "string") out[k] = v;
    return out;
  }
  const form = new URLSearchParams(await c.req.text());
  for (const [k, v] of form) {
    if (k in out) throw new OAuthError(400, "invalid_request", `Parameter '${k}' is repeated`);
    out[k] = v;
  }
  return out;
}

// Housekeeping on rare endpoints (register, authorize): expired requests, codes and tokens, grants
// left with nothing, and registrations that never produced a grant.
async function sweep(db: D1Database): Promise<void> {
  const now = nowIso();
  await db.batch([
    db.prepare("DELETE FROM oauth_requests WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM oauth_codes WHERE expires_at < ?").bind(now),
    db.prepare("DELETE FROM oauth_tokens WHERE expires_at < ?").bind(now),
    db
      .prepare(
        `DELETE FROM oauth_grants WHERE created_at < ?
           AND id NOT IN (SELECT grant_id FROM oauth_tokens) AND id NOT IN (SELECT grant_id FROM oauth_codes)`,
      )
      .bind(isoIn(-CODE_TTL * 2)),
    db
      .prepare(
        `DELETE FROM oauth_clients WHERE created_at < ?
           AND id NOT IN (SELECT client_id FROM oauth_grants) AND id NOT IN (SELECT client_id FROM oauth_requests)`,
      )
      .bind(isoIn(-UNUSED_CLIENT_TTL)),
  ]);
}

async function deleteGrant(db: D1Database, grantId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM oauth_tokens WHERE grant_id = ?").bind(grantId),
    db.prepare("DELETE FROM oauth_codes WHERE grant_id = ?").bind(grantId),
    db.prepare("DELETE FROM oauth_grants WHERE id = ?").bind(grantId),
  ]);
}

// ---------- metadata ----------

export function protectedResourceMetadata(origin: string, resource: string) {
  return {
    resource,
    authorization_servers: [origin],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "locodeck",
    resource_documentation: `${origin}/#/developers`,
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    scopes_supported: [...OAUTH_SCOPES],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${origin}/#/developers`,
  };
}

export const oauthProtocolRoutes = new Hono<Env>();

const metadataHeaders = { "cache-control": "public, max-age=300" };

oauthProtocolRoutes.get("/.well-known/oauth-protected-resource/mcp", (c) => {
  const o = originOf(c);
  return new Response(JSON.stringify(protectedResourceMetadata(o, mcpResourceUrl(o))), {
    headers: { "content-type": "application/json; charset=utf-8", ...metadataHeaders },
  });
});

// Root-level metadata describes the origin as the resource (RFC 9728 section 3.3); tokens for it
// are the same MCP tokens.
oauthProtocolRoutes.get("/.well-known/oauth-protected-resource", (c) => {
  const o = originOf(c);
  return new Response(JSON.stringify(protectedResourceMetadata(o, o)), {
    headers: { "content-type": "application/json; charset=utf-8", ...metadataHeaders },
  });
});

oauthProtocolRoutes.get("/.well-known/oauth-authorization-server", (c) =>
  new Response(JSON.stringify(authorizationServerMetadata(originOf(c))), {
    headers: { "content-type": "application/json; charset=utf-8", ...metadataHeaders },
  }),
);

// ---------- dynamic client registration (RFC 7591) ----------

oauthProtocolRoutes.post(
  "/oauth/register",
  oauthHandler(async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const bad = (error: string, description: string) => new OAuthError(400, error, description);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw bad("invalid_client_metadata", "Body must be a JSON object");
    }
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0) throw bad("invalid_redirect_uri", "redirect_uris is required");
    if (uris.length > MAX_REDIRECT_URIS) throw bad("invalid_redirect_uri", `At most ${MAX_REDIRECT_URIS} redirect_uris`);
    const redirectUris: string[] = [];
    for (const u of uris) {
      const ok = validRedirectUri(u);
      if (!ok) {
        throw bad(
          "invalid_redirect_uri",
          `Unsupported redirect URI: ${String(u).slice(0, 200)} (use https, http on localhost, or an app scheme; no fragment)`,
        );
      }
      redirectUris.push(ok);
    }
    const grantTypes = body.grant_types ?? ["authorization_code", "refresh_token"];
    if (
      !Array.isArray(grantTypes) ||
      !grantTypes.includes("authorization_code") ||
      grantTypes.some((g) => g !== "authorization_code" && g !== "refresh_token")
    ) {
      throw bad("invalid_client_metadata", "grant_types must be authorization_code, optionally with refresh_token");
    }
    const responseTypes = body.response_types ?? ["code"];
    if (!Array.isArray(responseTypes) || responseTypes.some((r) => r !== "code")) {
      throw bad("invalid_client_metadata", "response_types must be ['code']");
    }
    // RFC 7591 default is client_secret_basic; public clients send "none".
    const method = body.token_endpoint_auth_method ?? "client_secret_basic";
    if (method !== "none" && method !== "client_secret_basic" && method !== "client_secret_post") {
      throw bad(
        "invalid_client_metadata",
        "token_endpoint_auth_method must be none, client_secret_basic or client_secret_post",
      );
    }
    const name = cleanName(body.client_name, "Unnamed app");
    const uri = httpsUrlOrNull(body.client_uri);
    const logo = httpsUrlOrNull(body.logo_uri);

    await sweep(c.env.DB);
    const id = uuid();
    const secret = method === "none" ? null : randomToken("ocs");
    await c.env.DB
      .prepare(
        `INSERT INTO oauth_clients (id, kind, name, uri, logo_uri, redirect_uris, auth_method, secret_hash)
         VALUES (?, 'dcr', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, name, uri, logo, JSON.stringify(redirectUris), method, secret ? await sha256hex(secret) : null)
      .run();

    const out: Record<string, unknown> = {
      client_id: id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
      scope: OAUTH_SCOPES.join(" "),
    };
    if (uri) out.client_uri = uri;
    if (logo) out.logo_uri = logo;
    if (secret) {
      out.client_secret = secret;
      out.client_secret_expires_at = 0;
    }
    return noStore(json(out, 201));
  }),
);

// ---------- authorization endpoint ----------

function htmlError(message: string, status = 400): Response {
  const esc = message.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Authorization failed - locodeck</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#1f2328}h1{font-size:1.25rem}p{color:#59636e}</style></head><body><h1>This app could not be authorized</h1><p>${esc}</p><p>Return to the app and try connecting again. If it keeps failing, the app's sign-in settings do not match this locodeck server.</p></body></html>`;
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "x-frame-options": "DENY",
    },
  });
}

function redirectWith(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
}

oauthProtocolRoutes.get("/oauth/authorize", async (c) => {
  const origin = originOf(c);
  const q = new URL(c.req.url).searchParams;
  for (const k of ["client_id", "redirect_uri", "response_type", "state", "scope", "code_challenge", "resource"]) {
    if (q.getAll(k).length > 1) return htmlError(`The '${k}' parameter is repeated.`);
  }
  const clientId = q.get("client_id") ?? "";
  if (!clientId) return htmlError("The request has no client_id.");

  let client: ClientRow | null;
  try {
    client = await loadClient(c.env.DB, origin, clientId, true);
  } catch (e) {
    if (e instanceof OAuthError) return htmlError(e.description);
    throw e;
  }
  if (!client) return htmlError("This app is not registered with this locodeck server.");

  const registered = JSON.parse(client.redirect_uris) as string[];
  let redirectUri = q.get("redirect_uri") ?? "";
  if (!redirectUri) {
    if (registered.length !== 1) return htmlError("The request has no redirect_uri.");
    redirectUri = registered[0];
  } else if (!matchRedirectUri(redirectUri, registered)) {
    return htmlError("The redirect_uri does not match any address registered for this app.");
  }

  // From here on, errors go back to the app on its redirect URI (RFC 6749 section 4.1.2.1).
  const state = q.get("state");
  const back = (error: string, description: string) =>
    c.redirect(redirectWith(redirectUri, { error, error_description: description, state, iss: origin }), 302);

  if (q.get("response_type") !== "code") return back("unsupported_response_type", "Only response_type=code is supported");
  const challenge = q.get("code_challenge") ?? "";
  if (!challenge || q.get("code_challenge_method") !== "S256") {
    return back("invalid_request", "PKCE with code_challenge_method=S256 is required");
  }
  if (!PKCE_RE.test(challenge)) return back("invalid_request", "Malformed code_challenge");
  if (state && state.length > 2000) return back("invalid_request", "state is too long");
  const resource = canonicalResource(q.get("resource") ?? undefined, origin);
  if (!resource) return back("invalid_target", `Unknown resource; use ${mcpResourceUrl(origin)}`);
  const scope = normalizeScope(q.get("scope")).join(" ");

  await sweep(c.env.DB);
  const requestId = randomToken("oar").slice("ldk_oar_".length);
  await c.env.DB
    .prepare(
      `INSERT INTO oauth_requests (id, client_id, redirect_uri, scope, state, code_challenge, resource, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(requestId, client.id, redirectUri, scope, state, challenge, resource, isoIn(REQUEST_TTL))
    .run();
  const res = c.redirect(`/#/authorize/${requestId}`, 302);
  res.headers.set("cache-control", "no-store");
  return res;
});

// ---------- token endpoint ----------

type TokenSet = { access_token: string; token_type: "Bearer"; expires_in: number; refresh_token: string; scope: string };

async function issueTokens(db: D1Database, grantId: string, scope: string, resource: string): Promise<TokenSet> {
  const access = randomToken("oat");
  const refresh = randomToken("ort");
  const insert = "INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, resource, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)";
  await db.batch([
    db.prepare(insert).bind(uuid(), grantId, "access", await sha256hex(access), scope, resource, isoIn(ACCESS_TOKEN_TTL)),
    db.prepare(insert).bind(uuid(), grantId, "refresh", await sha256hex(refresh), scope, resource, isoIn(REFRESH_TOKEN_TTL)),
    db.prepare("UPDATE oauth_grants SET last_used_at = ? WHERE id = ?").bind(nowIso(), grantId),
  ]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL, refresh_token: refresh, scope };
}

oauthProtocolRoutes.post(
  "/oauth/token",
  oauthHandler(async (c) => {
    const origin = originOf(c);
    const p = await readParams(c);
    const client = await authenticateClient(c, p);
    const db = c.env.DB;
    const invalidGrant = (why: string) => new OAuthError(400, "invalid_grant", why);
    let requestedResource: string | null | undefined;
    if (p.resource !== undefined) {
      requestedResource = canonicalResource(p.resource, origin);
      if (!requestedResource) throw new OAuthError(400, "invalid_target", `Unknown resource; use ${mcpResourceUrl(origin)}`);
    }

    if (p.grant_type === "authorization_code") {
      if (!p.code || !p.code_verifier) throw new OAuthError(400, "invalid_request", "code and code_verifier are required");
      const codeHash = await sha256hex(p.code);
      const row = await db
        .prepare(
          `SELECT c.grant_id, c.redirect_uri, c.code_challenge, c.scope, c.resource, c.expires_at, c.used_at, g.client_id
           FROM oauth_codes c JOIN oauth_grants g ON g.id = c.grant_id WHERE c.code_hash = ?`,
        )
        .bind(codeHash)
        .first<{
          grant_id: string;
          redirect_uri: string;
          code_challenge: string;
          scope: string;
          resource: string;
          expires_at: string;
          used_at: string | null;
          client_id: string;
        }>();
      if (!row || row.client_id !== client.id) throw invalidGrant("Invalid authorization code");
      if (row.used_at) {
        // a replayed code means it leaked: revoke everything issued from it (RFC 6749 section 4.1.2)
        await deleteGrant(db, row.grant_id);
        throw invalidGrant("Authorization code was already used");
      }
      if (row.expires_at < nowIso()) throw invalidGrant("Authorization code expired");
      if (p.redirect_uri !== undefined && p.redirect_uri !== row.redirect_uri) throw invalidGrant("redirect_uri does not match");
      if (!PKCE_RE.test(p.code_verifier) || (await pkceS256(p.code_verifier)) !== row.code_challenge) {
        throw invalidGrant("PKCE verification failed");
      }
      if (requestedResource && requestedResource !== row.resource) {
        throw new OAuthError(400, "invalid_target", "resource differs from the authorization request");
      }
      const claimed = await db
        .prepare("UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL")
        .bind(nowIso(), codeHash)
        .run();
      if (!claimed.meta.changes) throw invalidGrant("Authorization code was already used");
      return noStore(json(await issueTokens(db, row.grant_id, row.scope, row.resource)));
    }

    if (p.grant_type === "refresh_token") {
      if (!p.refresh_token) throw new OAuthError(400, "invalid_request", "refresh_token is required");
      const row = await db
        .prepare(
          `SELECT t.id, t.grant_id, t.scope, t.resource, t.expires_at, t.rotated_at, g.client_id
           FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
           WHERE t.token_hash = ? AND t.kind = 'refresh'`,
        )
        .bind(await sha256hex(p.refresh_token))
        .first<{
          id: string;
          grant_id: string;
          scope: string;
          resource: string;
          expires_at: string;
          rotated_at: string | null;
          client_id: string;
        }>();
      if (!row || row.client_id !== client.id) throw invalidGrant("Invalid refresh token");
      if (row.rotated_at) {
        // a spent refresh token came back: someone holds a copy, so end the whole grant
        await deleteGrant(db, row.grant_id);
        throw invalidGrant("Refresh token was already used; the app must sign in again");
      }
      if (row.expires_at < nowIso()) throw invalidGrant("Refresh token expired");
      if (requestedResource && requestedResource !== row.resource) {
        throw new OAuthError(400, "invalid_target", "resource differs from the original grant");
      }
      let scope = row.scope;
      if (p.scope !== undefined) {
        const granted = new Set(row.scope.split(" "));
        const asked = p.scope.split(/\s+/).filter(Boolean);
        if (!asked.length || asked.some((s) => !granted.has(s))) {
          throw new OAuthError(400, "invalid_scope", "Requested scope exceeds the original grant");
        }
        scope = OAUTH_SCOPES.filter((s) => asked.includes(s)).join(" ");
      }
      const spent = await db
        .prepare("UPDATE oauth_tokens SET rotated_at = ? WHERE id = ? AND rotated_at IS NULL")
        .bind(nowIso(), row.id)
        .run();
      if (!spent.meta.changes) throw invalidGrant("Refresh token was already used");
      return noStore(json(await issueTokens(db, row.grant_id, scope, row.resource)));
    }

    throw new OAuthError(400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
  }),
);

// ---------- revocation (RFC 7009) ----------

oauthProtocolRoutes.post(
  "/oauth/revoke",
  oauthHandler(async (c) => {
    const p = await readParams(c);
    const client = await authenticateClient(c, p);
    if (!p.token) throw new OAuthError(400, "invalid_request", "token is required");
    const row = await c.env.DB
      .prepare(
        `SELECT t.id, t.kind, t.grant_id, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
         WHERE t.token_hash = ?`,
      )
      .bind(await sha256hex(p.token))
      .first<{ id: string; kind: string; grant_id: string; client_id: string }>();
    // unknown tokens and other clients' tokens get the same 200, so nothing can be probed
    if (row && row.client_id === client.id) {
      if (row.kind === "refresh") await deleteGrant(c.env.DB, row.grant_id);
      else await c.env.DB.prepare("DELETE FROM oauth_tokens WHERE id = ?").bind(row.id).run();
    }
    return noStore(new Response(null, { status: 200 }));
  }),
);

// ---------- resource side: actors for /mcp ----------

// The MCP endpoint accepts OAuth access tokens bound to it, and also PATs and project API keys
// (for clients configured with a static bearer token).
export async function resolveMcpActor(db: D1Database, authHeader: string | null, origin: string): Promise<Actor | null> {
  if (!authHeader || !/^bearer\s/i.test(authHeader)) return null;
  const token = authHeader.slice(7).trim();
  if (!token.startsWith("ldk_oat_")) return resolveActor(db, `Bearer ${token}`);
  const row = await db
    .prepare(
      `SELECT t.id, t.scope, t.resource, t.expires_at, g.id AS grant_id, g.user_id, g.client_id
       FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
       WHERE t.token_hash = ? AND t.kind = 'access'`,
    )
    .bind(await sha256hex(token))
    .first<{ id: string; scope: string; resource: string; expires_at: string; grant_id: string; user_id: string; client_id: string }>();
  if (!row || row.expires_at < nowIso() || row.resource !== mcpResourceUrl(origin)) return null;
  db.prepare("UPDATE oauth_grants SET last_used_at = ? WHERE id = ?")
    .bind(nowIso(), row.grant_id)
    .run()
    .catch(() => {});
  return {
    type: "user",
    userId: row.user_id,
    tokenId: row.id,
    scopes: row.scope.split(" ").filter(Boolean),
    oauthClientId: row.client_id,
  };
}

// ---------- /v1/oauth: consent screen and connected apps (signed-in session only) ----------

export const oauthApiRoutes = new Hono<Env>();

type RequestRow = {
  id: string;
  client_id: string;
  redirect_uri: string;
  scope: string;
  state: string | null;
  code_challenge: string;
  resource: string;
  expires_at: string;
};

async function pendingRequest(db: D1Database, id: string): Promise<{ req: RequestRow; client: ClientRow }> {
  const req = await db.prepare("SELECT * FROM oauth_requests WHERE id = ?").bind(id).first<RequestRow>();
  if (!req || req.expires_at < nowIso()) {
    throw err(404, "not_found", "This authorization request expired or does not exist. Start again from the app.");
  }
  const client = await db.prepare("SELECT * FROM oauth_clients WHERE id = ?").bind(req.client_id).first<ClientRow>();
  if (!client) throw err(404, "not_found", "The app behind this request is no longer registered");
  return { req, client };
}

// Claims the request so it can be decided once, even if approve and deny race.
async function claimRequest(db: D1Database, id: string): Promise<void> {
  const res = await db.prepare("DELETE FROM oauth_requests WHERE id = ?").bind(id).run();
  if (!res.meta.changes) throw err(404, "not_found", "This authorization request was already decided");
}

oauthApiRoutes.get("/requests/:id", async (c) => {
  requireSessionUser(c.get("actor"));
  const { req, client } = await pendingRequest(c.env.DB, c.req.param("id"));
  return json({
    id: req.id,
    client: { client_id: client.id, name: client.name, uri: client.uri, logo_uri: client.logo_uri, kind: client.kind },
    redirect_uri: req.redirect_uri,
    redirect_host: redirectHost(req.redirect_uri),
    scopes: req.scope.split(" ").filter(Boolean),
    expires_at: req.expires_at,
  });
});

oauthApiRoutes.post("/requests/:id/approve", async (c) => {
  const user = requireSessionUser(c.get("actor"));
  const db = c.env.DB;
  const { req } = await pendingRequest(db, c.req.param("id"));
  await claimRequest(db, req.id);

  await db
    .prepare(
      `INSERT INTO oauth_grants (id, user_id, client_id, scope, resource) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, client_id) DO UPDATE SET scope = excluded.scope, resource = excluded.resource`,
    )
    .bind(uuid(), user.userId, req.client_id, req.scope, req.resource)
    .run();
  const grant = await db
    .prepare("SELECT id FROM oauth_grants WHERE user_id = ? AND client_id = ?")
    .bind(user.userId, req.client_id)
    .first<{ id: string }>();
  if (!grant) throw err(500, "internal", "Could not record the grant");

  const code = randomToken("oac");
  await db
    .prepare(
      `INSERT INTO oauth_codes (code_hash, grant_id, redirect_uri, code_challenge, scope, resource, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(await sha256hex(code), grant.id, req.redirect_uri, req.code_challenge, req.scope, req.resource, isoIn(CODE_TTL))
    .run();
  const origin = new URL(c.req.url).origin;
  return json({ redirect_to: redirectWith(req.redirect_uri, { code, state: req.state, iss: origin }) });
});

oauthApiRoutes.post("/requests/:id/deny", async (c) => {
  requireSessionUser(c.get("actor"));
  const { req } = await pendingRequest(c.env.DB, c.req.param("id"));
  await claimRequest(c.env.DB, req.id);
  const origin = new URL(c.req.url).origin;
  return json({
    redirect_to: redirectWith(req.redirect_uri, {
      error: "access_denied",
      error_description: "The user declined access",
      state: req.state,
      iss: origin,
    }),
  });
});

oauthApiRoutes.get("/grants", async (c) => {
  const user = requireSessionUser(c.get("actor"));
  const rows = await c.env.DB
    .prepare(
      `SELECT g.id, g.client_id, cl.name AS client_name, cl.uri AS client_uri, g.scope, g.created_at, g.last_used_at
       FROM oauth_grants g JOIN oauth_clients cl ON cl.id = g.client_id
       WHERE g.user_id = ? AND (EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id = g.id AND t.expires_at > ?)
         OR EXISTS (SELECT 1 FROM oauth_codes oc WHERE oc.grant_id = g.id AND oc.expires_at > ?))
       ORDER BY COALESCE(g.last_used_at, g.created_at) DESC`,
    )
    .bind(user.userId, nowIso(), nowIso())
    .all<{ id: string; client_id: string; client_name: string; client_uri: string | null; scope: string; created_at: string; last_used_at: string | null }>();
  return json({
    data: (rows.results ?? []).map((r) => ({ ...r, scopes: r.scope.split(" ").filter(Boolean), scope: undefined })),
  });
});

oauthApiRoutes.delete("/grants/:id", async (c) => {
  const user = requireSessionUser(c.get("actor"));
  const grant = await c.env.DB
    .prepare("SELECT id FROM oauth_grants WHERE id = ? AND user_id = ?")
    .bind(c.req.param("id"), user.userId)
    .first<{ id: string }>();
  if (!grant) throw err(404, "not_found", "Connected app not found");
  await deleteGrant(c.env.DB, grant.id);
  return json({ ok: true });
});
