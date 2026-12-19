import type { Actor } from "./auth.ts";

export type Bindings = {
  DB: D1Database;
  ASSETS: Fetcher;
  AI?: Ai;
  SCREENSHOTS?: R2Bucket;
  // Workers Rate Limiting binding for the anonymous OAuth endpoints (optional)
  OAUTH_RATE_LIMITER?: { limit(options: { key: string; delta?: number }): Promise<{ success: boolean }> };
};

export type Variables = {
  actor: Actor | null;
};
