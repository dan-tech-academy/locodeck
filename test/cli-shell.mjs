// The CLI run as people run it, for the suites about its commands: against the test server, against a server
// that a test plays, or against the real routes in process with the AI played by a function.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE } from "./strings-api.mjs";
import { mounted } from "./sqlite-d1.mjs";
import { VERSION } from "../worker/util.ts";

const CLI = fileURLToPath(new URL("../cli/bin/locodeck.mjs", import.meta.url));

// `script` runs a command on a terminal of its own; without it nothing can be asked
export const NO_TERMINAL = (process.platform !== "linux" || spawnSync("script", ["--version"]).status !== 0) && "needs `script` of util-linux";

function start(command, args, { stdin = "", ...options }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

// The CLI of somebody signed in as `user`, in a folder and with a config of its own. `keys` are the project
// API keys saved there.
export function shell(p, user, { base = BASE, keys = {}, link = null } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "locodeck-strings-"));
  mkdirSync(join(cwd, ".locodeck"));
  writeFileSync(join(cwd, ".locodeck", "config.json"), JSON.stringify({ base_url: base, token: user.token, api_keys: { [base]: keys } }));
  if (link) writeFileSync(join(cwd, ".locodeck.json"), JSON.stringify({ project: p.slug, base_url: base, ...link }));
  const env = { ...process.env, HOME: cwd, LOCODECK_BASE_URL: base, LOCODECK_PROJECT: p.slug };
  delete env.LOCODECK_API_KEY;
  const run = (...args) => start(process.execPath, [CLI, ...args], { cwd, env });
  return {
    cwd,
    run,
    // what a command that works says, with nothing on stderr
    text: async (...args) => {
      const res = await run(...args);
      assert.deepEqual([res.status, res.stderr], [0, ""], `${args.join(" ")}: ${res.stdout}`);
      return res.stdout;
    },
    json: async (...args) => {
      const res = await run(...args, "--json");
      assert.equal(res.status, 0, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
      return JSON.parse(res.stdout);
    },
    fails: async (status, ...args) => {
      const res = await run(...args, "--json");
      assert.equal(res.status, status, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
      return JSON.parse(res.stdout).error;
    },
    // what a terminal shows when this is typed there
    typed: (stdin, ...args) => {
      const line = [process.execPath, CLI, ...args].map((word) => `'${word}'`).join(" ");
      return start("script", ["-qefc", line, "/dev/null"], { cwd, env, stdin });
    },
  };
}

// Serves `answer` on a port of its own.
export async function serve(answer) {
  const server = createServer(answer);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
export async function bodyOf(req) {
  let body = "";
  for await (const part of req) body += part;
  return body || undefined;
}

// The real routes with the AI played by `ai`, served as an instance.
export async function instance(db, ai, vars = {}) {
  const { Hono } = await import("hono");
  const [projects, catalog, transfer, bulk, qa] = await Promise.all(["projects", "catalog", "transfer", "bulk", "qa"].map((file) => import(`../worker/routes/${file}.ts`)));
  const routes = new Hono();
  for (const part of [projects.projectRoutes, catalog.catalogRoutes, transfer.transferRoutes, bulk.bulkRoutes, qa.qaRoutes]) routes.route("/", part);
  const app = mounted("/v1/projects", routes);
  // what AI was asked for: the bodies of /translate, and of /qa/read
  const [asked, readings] = [[], []];
  const server = await serve(async (req, res) => {
    const body = await bodyOf(req);
    if (req.url === "/v1/health") return res.end(JSON.stringify({ ok: true, version: VERSION }));
    if (req.url.endsWith("/translate")) asked.push(JSON.parse(body));
    if (req.url.endsWith("/qa/read")) readings.push(JSON.parse(body));
    const background = [];
    const bindings = { ...vars, DB: db, AI: ai };
    const answer = await app.request(req.url, { method: req.method, headers: { "content-type": "application/json" }, body }, bindings, {
      waitUntil: (work) => background.push(work),
      passThroughOnException() {},
    });
    const text = await answer.text();
    await Promise.all(background);
    res.writeHead(answer.status, { "content-type": "application/json" }).end(text);
  });
  return { ...server, asked, readings, me: shell({ slug: "core" }, { token: "anything" }, { base: server.base }) };
}
export function addString(db, namespace, key, texts) {
  const id = `${namespace}-${key}`;
  db.sqlite.prepare("INSERT INTO keys (id, project_id, namespace, key) VALUES (?, 'project-1', ?, ?)").run(id, namespace, key);
  const add = db.sqlite.prepare("INSERT INTO translations (id, key_id, language_id, text, state) VALUES (?, ?, ?, ?, 'translated')");
  for (const [tag, text] of Object.entries(texts)) add.run(`${tag}-${id}`, id, `lang-${tag}`, text);
}
