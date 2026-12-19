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
  // Account plans and Polar billing (worker/plans.ts): plans apply only when the access token, the
  // webhook secret and both subscription products are set; without them the instance is unlimited.
  // secret: the Polar organization access token
  POLAR_ACCESS_TOKEN?: string;
  // secret: the webhook endpoint's whsec_… secret
  POLAR_WEBHOOK_SECRET?: string;
  // production (default) or sandbox
  POLAR_SERVER?: string;
  // overrides the Polar API base URL (tests point it at a local stand-in)
  POLAR_API_URL?: string;
  // product IDs of the Plus and Pro subscriptions
  POLAR_PRODUCT_PLUS?: string;
  POLAR_PRODUCT_PRO?: string;
  // credit packs: productId:credits,productId:credits,…
  POLAR_CREDIT_PACKS?: string;
  // where Enterprise's "Contact us" leads (mailto: or https:)
  BILLING_CONTACT_URL?: string;
  // comma-separated emails of instance admins, matched ignoring case (a secret or a var)
  ADMIN_EMAILS?: string;
};

export type Variables = {
  actor: Actor | null;
  // the rate limit allowance this request counts against, when it is limited (worker/limits.ts)
  allowance?: string | null;
  // counts the D1 rows this request writes for today's write budgets (worker/limits.ts)
  writeMeter?: WriteMeter;
};
