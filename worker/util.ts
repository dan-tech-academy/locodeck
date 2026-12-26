import type { MiddlewareHandler } from "hono";

export { VERSION } from "../public/js/version.js";

// Fields are assigned in the constructor rather than declared as parameter properties, so that
// Node can load this module by stripping the types, as the tests that run without a server do.
export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  // response headers that go with the error, such as Retry-After on a 429
  headers?: Record<string, string>;

  constructor(status: number, code: string, message: string, details?: unknown, headers?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers;
  }
}

export function err(status: number, code: string, message: string, details?: unknown): ApiError {
  return new ApiError(status, code, message, details);
}

// D1 refuses what comes after more work than it does in ten seconds. The request that hears of it may have written
// before: then only something that it read afterwards was refused.
const OVERLOAD_SECONDS = 10;

/** What to answer when the database is overloaded, or null for any other error. */
export function overloadOf(e: unknown): ApiError | null {
  if (!(e instanceof Error) || !/D1 DB is overloaded/.test(e.message)) return null;
  // those that were refused together do not all come back at once
  const seconds = OVERLOAD_SECONDS + Math.floor(Math.random() * 6);
  return new ApiError(503, "overloaded", `The database has too much to do at the moment. Wait ${seconds} seconds, and look whether a change went in before you make it again.`, { retry_after: seconds }, {
    "retry-after": String(seconds),
  });
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** What the API answers when a request fails, in the shape that every error has. */
export function errorResponse(e: unknown, path: string): Response {
  const refusal = e instanceof ApiError ? e : overloadOf(e);
  if (refusal !== e) console.error(JSON.stringify({ level: "error", path, message: messageOf(e), stack: refusal || !(e instanceof Error) ? undefined : e.stack }));
  if (!refusal) return json({ error: { code: "internal", message: "Internal error" } }, 500);
  const res = json({ error: { code: refusal.code, message: refusal.message, details: refusal.details } }, refusal.status);
  for (const [name, value] of Object.entries(refusal.headers ?? {})) res.headers.set(name, value);
  return res;
}
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Lets work go on after the answer is sent, or when the client has gone: Cloudflare may stop a request
// at either. Work that can fail handles its own failure.
export function inBackground(c: { readonly executionCtx: { waitUntil(work: Promise<unknown>): void } }, work: Promise<unknown>): void {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    /* no execution context (in-process callers): the work still runs, unawaited */
  }
}

/**
 * For a route that takes credits first and stores what they paid for at the end: it runs to that end also when the
 * client goes away in the middle.
 */
export const toItsEnd: MiddlewareHandler = (c, next) => {
  const work = next();
  inBackground(c, work.catch(() => {}));
  return work;
};

export function uuid(): string {
  return crypto.randomUUID();
}

let made = { ms: 0, n: 0 };

/**
 * An ID for the rows that a request can make thousands of: strings, texts and their history. It is a UUID that begins
 * with the time and a counter (version 7), so that what is made together stands together in the tables and their
 * indexes. With random IDs each row goes to a page of its own: an import of 2,000 texts then reads and writes seven
 * times as many pages, and every other request waits for that.
 */
export function rowId(): string {
  // the clock of a Worker stands still while it computes, and can go back between two requests
  const ms = Math.max(Date.now(), made.ms);
  made = ms > made.ms ? { ms, n: 0 } : { ms, n: made.n + 1 };
  // the counter has 18 bits, and goes on in the next millisecond
  if (made.n >= 1 << 18) made = { ms: ms + 1, n: 0 };
  const time = made.ms.toString(16).padStart(12, "0");
  const high = (made.n >> 6).toString(16).padStart(3, "0");
  const low = (0x80 | (made.n & 0x3f)).toString(16);
  return `${time.slice(0, 8)}-${time.slice(8)}-7${high}-${low}${crypto.randomUUID().slice(21)}`;
}

const te = new TextEncoder();

export async function sha256hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", te.encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `ldk_${prefix}_${hex}`;
}

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// A secret for a link: 32 random bytes in base64url without padding (43 characters), safe in a URL
// as it is.
export function randomSecret(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

// Whether a secret someone sent is the stored one, compared in constant time: the SHA-256 digests of
// both have the same length whatever was sent, and every byte of them is compared.
export async function sameSecret(sent: string, stored: string): Promise<boolean> {
  const [a, b] = await Promise.all(
    [sent, stored].map(async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(s)))),
  );
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export const isoAt = (ms: number): string => new Date(ms).toISOString();

// Cursor for lists of keys ordered by (namespace, key), a pair that is unique within a project.
// base64url of the JSON pair, so any key text survives a query string unescaped.
export function encodeKeyCursor(namespace: string, key: string): string {
  return base64url(te.encode(JSON.stringify([namespace, key])));
}

export function decodeKeyCursor(cursor: string): [string, string] {
  try {
    const b64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const pair: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))));
    if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string") {
      return [pair[0], pair[1]];
    }
  } catch {
    // not base64 or not JSON: same answer as a well-formed but wrong cursor
  }
  throw err(400, "validation", "Invalid cursor");
}

// The JSON object a request sends; any other body reads as an empty object, so the field checks name
// what is missing.
export async function jsonObject(c: { req: { json(): Promise<unknown> } }): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null);
  return body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

export function reqString(obj: Record<string, unknown>, field: string, max = 1000): string {
  const v = obj[field];
  if (typeof v !== "string" || v.length === 0) {
    throw err(400, "validation", `Missing or invalid field: ${field}`, { field });
  }
  if (v.length > max) {
    throw err(400, "validation", `Field too long: ${field} (max ${max})`, { field });
  }
  return v;
}

// An email address as sign-up and team invites accept it: something@something.tld, no spaces.
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const MAX_EMAIL = 254;

// The address in a request that an email goes to, as accounts keep it: in lower case. It holds nothing
// that stands between addresses or names in an email's header, so it can only mean the one it says.
export function emailField(obj: Record<string, unknown>): string {
  const email = reqString(obj, "email", MAX_EMAIL).trim().toLowerCase();
  if (!EMAIL_RE.test(email) || /[<>()[\]",;:\\\p{C}]/u.test(email)) throw err(400, "validation", "Invalid email address", { field: "email" });
  return email;
}

export function optString(obj: Record<string, unknown>, field: string, max = 1000): string {
  const v = obj[field];
  if (v === undefined || v === null) return "";
  if (typeof v !== "string" || v.length > max) {
    throw err(400, "validation", `Invalid field: ${field}`, { field });
  }
  return v;
}

// A switch in a request body, `fallback` when it is left out. Anything but true and false is refused:
// "false" in quotes must not turn something on, nor a misspelled value pass for the default.
export function optBoolean(obj: Record<string, unknown>, field: string, fallback: boolean): boolean {
  const v = obj[field];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") throw err(400, "validation", `Invalid field: ${field} (true or false)`, { field });
  return v;
}

// A name a client gives itself, as one readable line for a consent or approval screen: no control,
// format (bidi overrides, zero-width), separator or unpaired surrogate characters that could
// disguise it, at most 100 characters.
export function cleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const name = raw.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  return [...name].slice(0, 100).join("") || fallback;
}

export const MAX_SLUG_LENGTH = 64;

// The same as slugify in public/js/ui/dom.js, which shows an ID while a name is typed.
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d") // a letter of its own, not a d with a mark
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, ""); // cutting at 64 can leave a trailing hyphen
}

/**
 * The slugs a project may get by its name, the best one first: the name itself, with a number from 2 to
 * 9, then with a random one of four digits. The last has ten digits, for a name so common that most of
 * its four-digit numbers are taken.
 */
export function slugsFor(name: string): string[] {
  const base = slugify(name) || "project";
  const random = (digits: number) => Math.floor((1 + Math.random() * 9) * 10 ** (digits - 1));
  const numbers = [2, 3, 4, 5, 6, 7, 8, 9, ...Array.from({ length: 20 }, () => random(4)), random(10)];
  return [base, ...numbers.map((n) => `${base.slice(0, MAX_SLUG_LENGTH - 1 - String(n).length).replace(/-+$/, "")}-${n}`)];
}

export function checkLangTag(tag: string): void {
  if (!/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(tag)) {
    throw err(400, "validation", "Invalid language tag", { tag });
  }
}

export const MAX_KEY_LENGTH = 500;

export function checkKey(key: string): void {
  if (key.length > MAX_KEY_LENGTH) {
    throw err(400, "validation", `Key too long: ${key.length} characters (max ${MAX_KEY_LENGTH})`, {
      key: `${key.slice(0, 60)}…`,
    });
  }
}

// D1 limits (https://developers.cloudflare.com/d1/platform/limits/): a statement binds at most 100
// parameters and a value holds at most 2 MB; on the Workers Free plan a request makes at most 50 D1
// calls, a batch counting as one. So a list of keys is bound as one JSON array per statement
// (`IN (SELECT value FROM json_each(?))`), and a request's writes go out in one batch, which is also
// one transaction.
export const D1_LIST_CHUNK = 500; // 500 keys of at most 500 characters stay far below 2 MB

// D1 takes 2 MB in one value. A character takes at most three bytes in it, or six as JSON writes some.
const MOST_OF_A_LIST = 300_000;

/** Splits what a statement gets as one JSON list, by the characters of each item, into lists that D1 takes. */
export function listsThatFit<T>(items: Iterable<T>, lengthOf: (item: T) => number): T[][] {
  const lists: T[][] = [];
  let left = 0;
  for (const item of items) {
    const length = lengthOf(item);
    if (!lists.length || length > left || lists[lists.length - 1].length === D1_LIST_CHUNK) {
      lists.push([]);
      left = MOST_OF_A_LIST;
    }
    lists[lists.length - 1].push(item);
    left -= length;
  }
  return lists;
}

export function limitParam(url: URL, def = 50, max = 200): number {
  const raw = url.searchParams.get("limit");
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw err(400, "validation", `Invalid limit (1-${max})`);
  }
  return n;
}
