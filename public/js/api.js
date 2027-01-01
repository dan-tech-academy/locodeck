// Thin fetch wrappers for the locodeck REST API (/v1). The token is a user PAT kept in
// localStorage. Errors carry { status, code, details } from the API error envelope.
import { ownLanguage, t } from "./i18n.js";
import { inOwnWords } from "./errors.js";
import { request } from "./version.js";

const TOKEN_KEY = "locodeck_token";
let unauthorizedHandler = null;
let refusedHandler = null;
let writtenHandler = null;

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function setToken(t) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
  // the public pages show Projects or Log in by this (css/site.css); the document sets it at first
  document.documentElement.toggleAttribute("data-signed-in", Boolean(t));
}

// Called once per failed request when a stored token is rejected (HTTP 401).
export function onUnauthorized(fn) {
  unauthorizedHandler = fn;
}

// Called with (error, project slug) when somebody's right in a project was not enough for a write. True
// means that the page is drawn again and says it: the error is `told` then, and toasts leave it out.
export function onRefused(fn) {
  refusedHandler = fn;
}

// Called with the path of each write that the API took. What was read before may be out of date then.
export function onWritten(fn) {
  writtenHandler = fn;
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

// Whether the API refused for want of a right. Other refusals, such as a seat that is suspended or a key
// of another project, are not of this kind.
export const isRefused = (err) => err?.status === 403 && Boolean(err.details?.permission);

function authHeaders(extra = {}) {
  const token = getToken();
  // An account gets this language, and so do the emails that a request causes. Without one the browser says
  // itself what it asks for.
  const language = ownLanguage();
  return { ...(language ? { "accept-language": language } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra };
}

// `token` is what the request was sent with: by now this browser may have signed in again.
async function toError(res, token) {
  const j = await res.json().catch(() => null);
  const said = j?.error?.message;
  const e = new ApiError(said ? await inOwnWords(said) : t("oops.request", { status: String(res.status) }), {
    status: res.status,
    code: j?.error?.code || "http",
    details: j?.error?.details,
  });
  // as the server wrote it, for whoever looks for something in it
  e.said = said;
  if (res.status === 401 && token && token === getToken() && unauthorizedHandler) unauthorizedHandler(e);
  return e;
}

async function send(path, init) {
  try {
    return await request(path, init);
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw new ApiError(t("oops.network"), { code: "network" });
  }
}

// Sends with the token, and throws what the API refuses.
async function ask(path, { headers, ...init } = {}) {
  const token = getToken();
  const res = await send(path, { ...init, headers: authHeaders(headers) });
  const isWrite = (init.method || "GET") !== "GET";
  if (res.ok) {
    if (isWrite) writtenHandler?.(path);
    return res;
  }
  const err = await toError(res, token);
  // Only a write: a page that is drawn again reads, and a refusal of that would draw it once more.
  const slug = /^\/v1\/projects\/([^/?]+)/.exec(path)?.[1];
  if (isRefused(err) && slug && isWrite && token === getToken()) err.told = refusedHandler?.(err, decodeURIComponent(slug)) === true;
  throw err;
}

// Raw authenticated fetch, for endpoints outside the JSON envelope (MCP, downloads).
export function authFetch(path, init = {}) {
  return send(path, { ...init, headers: authHeaders(init.headers) });
}

// `keepalive` is for a write that has to arrive also when the page is left right after it.
export async function api(path, { method = "GET", body, signal, headers, keepalive } = {}) {
  const res = await ask(path, {
    method,
    signal,
    keepalive,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return res.json().catch(() => null);
}

export async function apiText(path, { signal } = {}) {
  return (await ask(path, { signal })).text();
}

export async function apiUpload(path, bytes, contentType, { signal } = {}) {
  const res = await ask(path, { method: "POST", signal, headers: { "content-type": contentType }, body: bytes });
  return res.json().catch(() => null);
}

export async function apiBlobUrl(path, { signal } = {}) {
  return URL.createObjectURL(await (await ask(path, { signal })).blob());
}

export const enc = encodeURIComponent;

export function projectPath(slug, rest = "") {
  return `/v1/projects/${enc(slug)}${rest}`;
}
