// The Worker in process, against SQLite, the engine under D1: a small stand-in for the D1 binding, Workers
// AI played by a function, and the routes as worker/index.ts mounts them. It lets another request act at a
// chosen moment, after a write read the database and before its batch runs. Needs no server; the suites
// skip these tests where Node has no node:sqlite.
import { readdirSync, readFileSync } from "node:fs";
import { Hono } from "hono";

const sqlite = await import("node:sqlite").catch(() => null);
export const NO_SQLITE = !sqlite && "this Node has no node:sqlite";
export const MIGRATIONS = new URL("../migrations/", import.meta.url);

// Polar configured, so plans apply
export const BILLING = { POLAR_ACCESS_TOKEN: "test-token", POLAR_WEBHOOK_SECRET: "whsec_test", POLAR_PRODUCT_PLUS: "prod_plus", POLAR_PRODUCT_PRO: "prod_pro" };

// The D1 binding over an in-memory SQLite database: a batch is one transaction, as in D1.
// `beforeBatch` runs before each batch, outside it, like a request that commits in between.
// `before` stops at the migration whose file name starts with it, so a test can apply it later.
export function database(beforeBatch = () => {}, { before = null } = {}) {
  const db = new sqlite.DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    if (before !== null && file >= before) break;
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  db.exec(`
    INSERT INTO users (id, email, name, password_hash) VALUES ('user-1', 'core@example.com', 'Core', 'x');
    INSERT INTO projects (id, slug, name, owner_id) VALUES ('project-1', 'core', 'Core', 'user-1');
    INSERT INTO languages (id, project_id, tag, name, is_base) VALUES ('lang-en', 'project-1', 'en', 'English', 1);
    INSERT INTO languages (id, project_id, tag, name, is_base) VALUES ('lang-vi', 'project-1', 'vi', 'Vietnamese', 0);
  `);
  const statement = (sql, params = []) => ({
    sql,
    params,
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: db.prepare(sql).all(...params), meta: {} }),
    first: async () => db.prepare(sql).get(...params) ?? null,
    run: async () => ({ results: [], meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
  });
  let batches = 0;
  const acting = [];
  return {
    sqlite: db,
    batches: () => batches,
    // what another request does right before the next batch, once
    meanwhile: (act) => acting.push(act),
    prepare: (sql) => statement(sql),
    async batch(statements) {
      batches++;
      beforeBatch(db, batches);
      for (const act of acting.splice(0)) act(db);
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => {
          const prepared = db.prepare(s.sql);
          // statements that return rows (SELECT, RETURNING) report them, as D1 does
          if (prepared.columns().length === 0) return { results: [], meta: { changes: Number(prepared.run(...s.params).changes) } };
          const rows = prepared.all(...s.params);
          return { results: rows, meta: { changes: /^\s*select\b/i.test(s.sql) ? 0 : rows.length } };
        });
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

// Workers AI as worker/translate.ts calls it: `vi: <text>` for each text, unless `answers` has another one
// for it: "" for none, or a function that is told the language. An Error in place of `answers` is what
// every call fails with. `calls` lists what each call was asked: its entries, what
// stands beside them, and the instructions. A second look at drafts leaves them as they are, and stands in
// `looks` in the same way.
export function model(answers = {}) {
  const calls = [];
  const looks = [];
  return {
    calls,
    looks,
    // the texts that were sent, each once: the engine asks again for those without a good answer
    texts: () => [...new Set(calls.flatMap(({ entries }) => entries.map(({ text }) => text)))],
    async run(_name, { messages: [system, user] }) {
      const { texts: entries, ...beside } = JSON.parse(user.content);
      const [, language] = /([\w-]+)\)?, as a native speaker/.exec(system.content);
      const isLook = "draft" in entries[0];
      (isLook ? looks : calls).push({ entries, beside, language, instructions: system.content });
      if (answers instanceof Error) throw answers;
      if (isLook) return { choices: [{ message: { content: JSON.stringify({ translations: entries.map(({ n }) => ({ n, means: "what it means", text: "" })) }) } }] };
      const translations = [];
      for (const { n, text } of entries) {
        const answer = answers[text] ?? `vi: ${text}`;
        translations.push({ n, text: typeof answer === "function" ? await answer(language) : answer });
      }
      return { choices: [{ message: { content: JSON.stringify({ translations }) } }] };
    },
  };
}

// The routes mounted at `path`, called as user-1 or `actor`. Errors answer as worker/index.ts answers them.
export function mounted(path, routes, actor = { type: "user", userId: "user-1", tokenId: "token-1" }) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("actor", actor);
    await next();
  });
  app.route(path, routes);
  app.onError((e, c) =>
    typeof e.status === "number"
      ? c.json({ error: { code: e.code, message: e.message, details: e.details } }, e.status)
      : c.json({ error: { code: "internal", message: "Internal error" } }, 500),
  );
  return app;
}

// Calls a route of the project with Workers AI played by `ai`, and waits for what it does afterwards.
// `vars` are the instance's settings: plans are on without others.
export async function inProject(routes, db, ai, method, path, body, { actor, vars = BILLING } = {}) {
  const app = mounted("/v1/projects", routes, actor);
  const background = [];
  const res = await app.request(
    `/v1/projects/core${path}`,
    { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) },
    { ...vars, DB: db, AI: ai },
    { waitUntil: (promise) => background.push(promise), passThroughOnException() {} },
  );
  while (background.length) await Promise.all(background.splice(0));
  return { status: res.status, body: await res.json() };
}
