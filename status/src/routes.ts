// What this Worker answers: the page, the same for programs, and the files the page needs. All of it is
// its own, so the page opens while the app is down.
import { sha256hex } from "../../worker/util.ts";
import { servicesOf, type Env } from "./checks.ts";
import { factsOf, jsonOf, type Facts } from "./facts.ts";
import { statusPage } from "./page.ts";
import { RENEW } from "./renew.ts";
import { read } from "./store.ts";
import { within } from "./time.ts";

export type Files = { style: string; icon: string; font: ArrayBuffer };

// The page does not wait longer than this for its figures.
const PATIENCE_MS = 5_000;

// The headers public/_headers gives the pages of the app, and a policy that lets the page load its own
// style, script, font and icon, ask for itself again, and nothing else.
const HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const FRESH = "public, max-age=0, must-revalidate";

function answer(body: BodyInit | null, type: string, cache: string, { status = 200, headers = {} }: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(body, { status, headers: { ...HEADERS, "content-type": type, "cache-control": cache, ...headers } });
}

// A file that may change with the next release: the browser asks each time and mostly hears that it has it.
async function file(request: Request, body: string, type: string): Promise<Response> {
  const etag = `"${(await sha256hex(body)).slice(0, 32)}"`;
  const known = (request.headers.get("if-none-match") ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, ""));
  return known.includes(etag) ? answer(null, type, FRESH, { status: 304, headers: { etag } }) : answer(body, type, FRESH, { headers: { etag } });
}

async function factsNow(env: Env, now: number): Promise<Facts | null> {
  try {
    return factsOf(await within(PATIENCE_MS, () => read(env.DB, now)), now, servicesOf(env));
  } catch (e) {
    console.error(JSON.stringify({ level: "error", message: "the figures could not be read", error: e instanceof Error ? e.message : String(e) }));
    return null;
  }
}

async function route(request: Request, env: Env, files: Files, now: number): Promise<Response> {
  switch (new URL(request.url).pathname) {
    case "/":
      return answer(statusPage(await factsNow(env, now), env, now), "text/html; charset=utf-8", FRESH);
    case "/status.json": {
      const facts = await factsNow(env, now);
      return answer(JSON.stringify(jsonOf(facts)), "application/json; charset=utf-8", facts ? "public, max-age=30" : "no-store", {
        status: facts ? 200 : 503,
        headers: { "access-control-allow-origin": "*" },
      });
    }
    case "/style.css":
      return file(request, files.style, "text/css; charset=utf-8");
    case "/renew.js":
      return file(request, RENEW, "text/javascript; charset=utf-8");
    case "/favicon.svg":
      return file(request, files.icon, "image/svg+xml");
    // the name tokens.css asks for it by; it never changes under it
    case "/fonts/google-sans-flex-latin.woff2":
      return answer(files.font, "font/woff2", "public, max-age=31536000, immutable");
    default:
      return answer("Not found\n", "text/plain; charset=utf-8", FRESH, { status: 404 });
  }
}

export async function respond(request: Request, env: Env, files: Files, now = Date.now()): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return answer("Only GET and HEAD\n", "text/plain; charset=utf-8", FRESH, { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const res = await route(request, env, files, Math.floor(now / 1000));
  return request.method === "HEAD" ? new Response(null, res) : res;
}
