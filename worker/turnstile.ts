// Cloudflare Turnstile at sign-up (https://developers.cloudflare.com/turnstile/). It is off until
// both TURNSTILE_SITE_KEY (a var) and TURNSTILE_SECRET (a secret) are set. Then the sign-up form
// shows the widget, every sign-up carries the token it produced, and the Worker redeems that token
// at Siteverify before it creates the account. Tokens are single use and expire after 300 seconds.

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
