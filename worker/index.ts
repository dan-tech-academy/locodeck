import { Hono } from "hono";
import { cors } from "hono/cors";
import { resolveActor } from "./auth.ts";
import { authRoutes, meHandler } from "./routes/auth.ts";
import { projectRoutes } from "./routes/projects.ts";
import { catalogRoutes } from "./routes/catalog.ts";
import { transferRoutes } from "./routes/transfer.ts";
import { screenshotRoutes } from "./routes/screenshots.ts";
import { webhookRoutes } from "./webhooks.ts";
import type { Bindings, Variables } from "./types.ts";
import { ApiError, json } from "./util.ts";

const VERSION = "0.2.0";

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

// SDK on customer sites calls the API cross-origin with bearer tokens (no cookies)
app.use(
  "/v1/*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["authorization", "content-type"],
    maxAge: 86400,
  }),
);

app.use("/v1/*", async (c, next) => {
  const actor = await resolveActor(c.env.DB, c.req.header("authorization") ?? null);
  c.set("actor", actor);
  await next();
});

app.onError((e, c) => {
  if (e instanceof ApiError) {
    return json({ error: { code: e.code, message: e.message, details: e.details } }, e.status);
  }
  console.error(JSON.stringify({ level: "error", message: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack : undefined }));
  return json({ error: { code: "internal", message: "Internal error" } }, 500);
});

app.get("/v1/health", (c) => json({ ok: true, version: VERSION }));
app.get("/v1/me", meHandler);

app.route("/v1/auth", authRoutes);
app.route("/v1/projects", projectRoutes);
app.route("/v1/projects", catalogRoutes);
app.route("/v1/projects", transferRoutes);
app.route("/v1/projects", screenshotRoutes);
app.route("/v1/projects", webhookRoutes);

app.all("/v1/*", (c) => json({ error: { code: "not_found", message: "Unknown endpoint" } }, 404));

// everything else -> static dashboard assets
app.all("*", async (c) => {
  if (c.env.ASSETS) return c.env.ASSETS.fetch(c.req.raw);
  return json({ error: { code: "not_found", message: "Not found" } }, 404);
});

export default app;
