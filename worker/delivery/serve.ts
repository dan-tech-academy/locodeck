// The address of a delivery: GET /p/<key>/vi.json. It reads storage and nothing else, so that it answers when
// the database does not. Two Workers serve it: an instance itself (worker/index.ts), and the small one in cdn/,
// which has an address of its own and goes on when the instance is down.
import { limitedAddress } from "../client-address.ts";
import { sha256hex } from "../util.ts";

/** What stands at an address, in storage under liveObject(key). */
export type Live = {
  delivery: string;
  version: number;
  published_at: string;
  languages: string[];
  strings: number;
  content_type: string;
  // the hash of each file, by its name: "vi.json", "checkout/vi.json"
  files: Record<string, string>;
};

const ROOT = "delivery/";
export const liveObject = (key: string) => `${ROOT}k/${key}`;
export const filesOf = (delivery: string) => `${ROOT}d/${delivery}/`;
export const fileObject = (delivery: string, hash: string) => `${filesOf(delivery)}f/${hash}`;
export const versionObject = (delivery: string, version: number) => `${filesOf(delivery)}v/${version}.json`;

// How long a location goes without asking storage what is live, and a browser without asking the address.
// Together with the time that publishing takes they stay below a minute.
const LIVE_SECONDS = 10;
const BROWSER_SECONDS = 15;

type Storage = Pick<R2Bucket, "get">;
type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> };
type Serving = {
  storage: Storage | undefined;
  // of the location; without one, storage is asked each time
  cache?: Pick<Cache, "match" | "put">;
  limiter?: Limiter;
  waitUntil: (work: Promise<unknown>) => void;
};

const HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "etag",
  "cache-control": `public, max-age=${BROWSER_SECONDS}, must-revalidate`,
  "cross-origin-resource-policy": "cross-origin",
  "x-content-type-options": "nosniff",
  // the files are data, also when somebody opens one as a page
  "content-security-policy": "default-src 'none'; sandbox",
};
const asJson = { ...HEADERS, "content-type": "application/json; charset=utf-8" };

const refuse = (status: number, code: string, message: string, more: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { code, message } }), { status, headers: { ...asJson, ...more } });
const notFound = () => refuse(404, "not_found", "There is no such file");

export const isDeliveryPath = (path: string): boolean => path.startsWith("/p/");

/** An object of storage as text, or null, from the cache of the location for `seconds`. That there is none is kept too. */
async function kept({ storage, cache, waitUntil }: Serving, object: string, seconds: number): Promise<string | null> {
  const name = `https://delivery.invalid/${object}`;
  const hit = await cache?.match(name);
  if (hit) return hit.headers.has("x-none") ? null : hit.text();
  const found = await storage!.get(object);
  const text = found ? await found.text() : null;
  const copy = new Response(text ?? "", { headers: { "cache-control": `max-age=${text === null ? LIVE_SECONDS : seconds}`, ...(text === null && { "x-none": "1" }) } });
  if (cache) waitUntil(cache.put(name, copy).catch(() => {}));
  return text;
}

// The browser sends the tag back as it got it, which compression on the way marks as weak.
const hasTag = (header: string | null, tag: string) =>
  !!header && header.split(",").some((it) => it.trim() === "*" || it.trim().replace(/^W\//, "") === tag);

export async function serveDelivery(request: Request, serving: Serving): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...HEADERS, "access-control-allow-methods": "GET, HEAD, OPTIONS", "access-control-allow-headers": "*", "access-control-max-age": "86400" },
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") return refuse(405, "method_not_allowed", "Only GET and HEAD", { allow: "GET, HEAD, OPTIONS" });
  const [, key, path] = /^\/p\/([A-Za-z0-9_-]{22})\/(.+)$/.exec(new URL(request.url).pathname) ?? [];
  if (!key || !serving.storage) return notFound();
  const client = limitedAddress(request.headers);
  if (client && serving.limiter && !(await serving.limiter.limit({ key: client }).catch(() => ({ success: true }))).success) {
    return refuse(429, "rate_limited", "Too many requests from this address", { "retry-after": "10", "cache-control": "no-store" });
  }
  let name: string;
  try {
    name = decodeURIComponent(path);
  } catch {
    return notFound();
  }

  const raw = await kept(serving, liveObject(key), LIVE_SECONDS);
  if (raw === null) return notFound();
  const live = JSON.parse(raw) as Live;
  const isIndex = name === "index.json";
  if (!isIndex && !Object.hasOwn(live.files, name)) return notFound();

  const { version, published_at, languages, files } = live;
  const index = isIndex ? JSON.stringify({ version, published_at, languages, files }) : null;
  // Of what is in it, as a number can come twice: a publishing that failed at its end leaves the one it had for the next.
  const tag = `"${(index === null ? files[name] : await sha256hex(index)).slice(0, 32)}"`;
  const headers = { ...(isIndex ? asJson : { ...HEADERS, "content-type": live.content_type }), etag: tag };
  if (hasTag(request.headers.get("if-none-match"), tag)) return new Response(null, { status: 304, headers });
  const body = index ?? (await kept(serving, fileObject(live.delivery, files[name]), 30 * 86_400));
  // it was live ten seconds ago, and went since
  if (body === null) return notFound();
  return new Response(request.method === "HEAD" ? null : body, { headers });
}
