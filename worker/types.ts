import type { Actor } from "./auth.ts";

export type Bindings = {
  DB: D1Database;
  ASSETS: Fetcher;
  AI?: Ai;
};

export type Variables = {
  actor: Actor | null;
};
