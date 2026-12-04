import type { Actor } from "./auth.ts";

export type Bindings = {
  DB: D1Database;
  ASSETS: Fetcher;
  AI?: Ai;
  SCREENSHOTS?: R2Bucket;
};

export type Variables = {
  actor: Actor | null;
};
