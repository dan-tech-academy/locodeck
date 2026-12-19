// Thin fetch wrappers for the locodeck REST API (/v1). The token is a user PAT kept in
// localStorage. Errors carry { status, code, details } from the API error envelope.
const TOKEN_KEY = "locodeck_token";
let unauthorizedHandler = null;

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function setToken(t) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

// Called once per failed request when a stored token is rejected (HTTP 401).
export function onUnauthorized(fn) {
  unauthorizedHandler = fn;
}

export class ApiError extends Error {
  constructor(message, { status = 0, code = "http", details } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function authHeaders(extra = {}) {
  const t = getToken();
  return { ...(t ? { authorization: `Bearer ${t}` } : {}), ...extra };
}

async function toError(res) {
  const j = await res.json().catch(() => null);
  const e = new ApiError(j?.error?.message || `Request failed (HTTP ${res.status})`, {
    status: res.status,
    code: j?.error?.code || "http",
    details: j?.error?.details,
  });
  if (res.status === 401 && getToken() && unauthorizedHandler) unauthorizedHandler(e);
  return e;
}

async function send(path, init) {
  try {
    return await fetch(path, init);
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw new ApiError("Cannot reach the server. Check your connection and try again.", { code: "network" });
  }
}

// Raw authenticated fetch, for endpoints outside the JSON envelope (MCP, downloads).
export function authFetch(path, init = {}) {
  return send(path, { ...init, headers: authHeaders(init.headers) });
}

export async function api(path, { method = "GET", body, signal, headers } = {}) {
  const res = await send(path, {
    method,
    signal,
    headers: authHeaders({ ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw await toError(res);
  return res.json().catch(() => null);
}

export async function apiText(path, { signal } = {}) {
  const res = await send(path, { signal, headers: authHeaders() });
  if (!res.ok) throw await toError(res);
  return res.text();
}

export async function apiUpload(path, bytes, contentType, { signal } = {}) {
  const res = await send(path, {
    method: "POST",
    signal,
    headers: authHeaders({ "content-type": contentType }),
    body: bytes,
  });
  if (!res.ok) throw await toError(res);
  return res.json().catch(() => null);
}

export async function apiBlobUrl(path, { signal } = {}) {
  const res = await send(path, { signal, headers: authHeaders() });
  if (!res.ok) throw await toError(res);
  return URL.createObjectURL(await res.blob());
}

export const enc = encodeURIComponent;

export function projectPath(slug, rest = "") {
  return `/v1/projects/${enc(slug)}${rest}`;
}
