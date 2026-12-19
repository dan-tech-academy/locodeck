import type { Actor } from "./auth.ts";
import type { WriteMeter } from "./limits.ts";

// Workers Rate Limiting binding (ratelimits in wrangler.jsonc)
export type RateLimiter = { limit(options: { key: string; delta?: number }): Promise<{ success: boolean }> };

export type Bindings = {
  DB: D1Database;
  ASSETS: Fetcher;
  AI?: Ai;
  SCREENSHOTS?: R2Bucket;
  // Rate limiters (optional: without one, nothing is limited). Limits and windows are set in
  // wrangler.jsonc; worker/limits.ts decides what each request counts against.
  OAUTH_RATE_LIMITER?: RateLimiter;
  AUTH_RATE_LIMITER?: RateLimiter;
  API_RATE_LIMITER?: RateLimiter;
  // most characters of source text machine translation may send to Workers AI per UTC day
  MT_DAILY_CHAR_LIMIT?: string | number;
  // most D1 rows the REST API and MCP may write per UTC day, for each account and for the instance
  ACCOUNT_DAILY_WRITE_LIMIT?: string | number;
  DAILY_WRITE_LIMIT?: string | number;
  // Turnstile at sign-up (worker/turnstile.ts): on when the site key var and the secret are both set
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  // comma-separated hostnames the widget may be solved on; unset means the host of the request
  TURNSTILE_HOSTNAMES?: string;
};

export type Variables = {
  actor: Actor | null;
  // the rate limit allowance this request counts against, when it is limited (worker/limits.ts)
  allowance?: string | null;
  // counts the D1 rows this request writes for today's write budgets (worker/limits.ts)
  writeMeter?: WriteMeter;
};
