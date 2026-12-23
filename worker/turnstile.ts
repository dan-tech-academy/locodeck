// Cloudflare Turnstile at sign-up (https://developers.cloudflare.com/turnstile/). It is off until
// both TURNSTILE_SITE_KEY (a var) and TURNSTILE_SECRET (a secret) are set. Then the sign-up form
// shows the widget, every sign-up with a password or a code carries the token it produced, and the
// Worker redeems that token at Siteverify before it creates the account, or sends a new address a login
// code that can. Google and GitHub check their people themselves. Tokens are single use and expire after
// 300 seconds.

import { err } from "./util.ts";

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// the widget's action on the sign-up form; Siteverify reports it back
export const SIGNUP_ACTION = "signup";
const MAX_TOKEN_LENGTH = 2048;
const SITEVERIFY_TIMEOUT_MS = 10_000;

export type TurnstileEnv = { TURNSTILE_SITE_KEY?: string; TURNSTILE_SECRET?: string; TURNSTILE_HOSTNAMES?: string };

// hostnames: where the widget may have been solved. Null means the host the request came to, which
// is where the dashboard runs: it calls the API on its own origin.
export type TurnstileConfig = { siteKey: string; secret: string; hostnames: string[] | null };

export function turnstileConfig(env: TurnstileEnv): TurnstileConfig | null {
  const siteKey = String(env.TURNSTILE_SITE_KEY ?? "").trim();
  const secret = String(env.TURNSTILE_SECRET ?? "").trim();
  if (!siteKey || !secret) return null;
  const hostnames = String(env.TURNSTILE_HOSTNAMES ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return { siteKey, secret, hostnames: hostnames.length > 0 ? hostnames : null };
}

// missing: no usable token was sent. failed: Siteverify refused it, or it was solved for another
// action or on another site. unavailable: Siteverify did not answer in time or answered with an
// error. Only "ok" lets a sign-up through.
export type TurnstileOutcome = "ok" | "missing" | "failed" | "unavailable";

export type VerifyOptions = {
  requestHost: string;
  remoteIp?: string | null;
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
};

export async function verifyTurnstile(config: TurnstileConfig, token: unknown, options: VerifyOptions): Promise<TurnstileOutcome> {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return "missing";
  const expected = new Set(config.hostnames ?? [options.requestHost.toLowerCase()]);
  const form = new URLSearchParams({ secret: config.secret, response: token });
  if (options.remoteIp) form.set("remoteip", options.remoteIp);
  const fetcher = options.fetcher ?? ((url: string, init: RequestInit) => fetch(url, init));
  let result: { success?: unknown; action?: unknown; hostname?: unknown } | null;
  try {
    const res = await fetcher(SITEVERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
    });
    if (!res.ok) return "unavailable";
    result = await res.json();
  } catch {
    return "unavailable";
  }
  if (
    result?.success !== true ||
    result.action !== SIGNUP_ACTION ||
    typeof result.hostname !== "string" ||
    !expected.has(result.hostname.toLowerCase())
  ) {
    return "failed";
  }
  return "ok";
}

// The browser check of a sign-up, where the instance has one: throws unless the token sent with it passes.
export async function requireBrowserCheck(env: TurnstileEnv, req: { url: string; header(name: string): string | undefined }, body: Record<string, unknown>): Promise<void> {
  const config = turnstileConfig(env);
  if (!config) return;
  const outcome = await verifyTurnstile(config, body["turnstile_token"], {
    requestHost: new URL(req.url).hostname,
    remoteIp: req.header("cf-connecting-ip") ?? null,
  });
  if (outcome === "missing") {
    throw err(400, "validation", "Complete the browser check on the sign-up form first", { field: "turnstile_token" });
  }
  if (outcome === "failed") {
    throw err(403, "captcha_failed", "The browser check did not pass or has expired. Complete it again and resubmit");
  }
  if (outcome === "unavailable") {
    throw err(503, "captcha_unavailable", "The browser check cannot be verified right now. Try again in a minute");
  }
}
