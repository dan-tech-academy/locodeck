// OpenAPI drift and integrity checks for GET /v1/openapi.json.
// The route table comes from the real Hono app (worker/index.ts imported in a child process with
// Node's TypeScript support) and the document from the running server, so a route added, removed or
// renamed without updating worker/openapi.ts fails here. Only /v1 routes are REST operations: the
// root-level protocol routes (/mcp, /oauth/*, /.well-known/*, /install.*, /cli/*) and method ALL
// entries (middleware, catch-alls) are deliberately outside the comparison.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const ORIGIN = new URL(BASE).origin;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const SCOPES = new Set(["read", "write", "translate"]);
const ROUTES_MARKER = "__LOCODECK_ROUTES__";

function registeredRoutes() {
  const entry = pathToFileURL(`${ROOT}worker/index.ts`).href;
  const code = [
    // wrangler bundles these files as text (the rules in wrangler.jsonc)
    `const { registerHooks } = await import("node:module");`,
    `const { readFileSync } = await import("node:fs");`,
    `registerHooks({ load: (url, context, next) => (/\\.(html|md)$/.test(url) ? { format: "module", shortCircuit: true, source: "export default " + JSON.stringify(readFileSync(new URL(url), "utf8")) } : next(url, context)) });`,
    `const { app } = await import(${JSON.stringify(entry)});`,
    `const routes = app.routes.filter((r) => r.method !== "ALL").map((r) => ({ method: r.method, path: r.path }));`,
    `process.stdout.write(${JSON.stringify(ROUTES_MARKER)} + JSON.stringify(routes) + "\\n", () => process.exit(0));`,
  ].join("\n");
  const res = spawnSync(
    process.execPath,
    ["--experimental-transform-types", "--no-warnings", "--input-type=module", "-e", code],
    { cwd: ROOT, encoding: "utf8", timeout: 60_000 },
  );
  if (res.error) throw res.error;
  assert.equal(res.status, 0, `importing worker/index.ts failed:\n${res.stderr}`);
  const line = res.stdout.split("\n").find((l) => l.startsWith(ROUTES_MARKER));
  assert.ok(line, `the route listing printed nothing:\n${res.stdout}\n${res.stderr}`);
  return JSON.parse(line.slice(ROUTES_MARKER.length));
}

// Hono ":name", ":name{regex}" and ":name?" segments become OpenAPI "{name}".
function toOpenApiPath(honoPath) {
  return honoPath.replace(/:([A-Za-z_][A-Za-z0-9_]*)(?:\{(?:[^{}]|\{[^{}]*\})*\})?\??/g, "{$1}");
}

let documentPromise;
function fetchDocument() {
  documentPromise ??= (async () => {
    const res = await fetch(`${BASE}/v1/openapi.json`);
    assert.equal(res.status, 200, `GET /v1/openapi.json returned ${res.status}`);
    assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
    return res.json();
  })();
  return documentPromise;
}

function* pathOperations(doc) {
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      if (item[method]) yield { where: `${method.toUpperCase()} ${path}`, path, item, op: item[method] };
    }
  }
}

function* allOperations(doc) {
  yield* pathOperations(doc);
  for (const [name, item] of Object.entries(doc.webhooks ?? {})) {
    for (const method of HTTP_METHODS) {
      if (item[method]) yield { where: `webhook ${name} ${method.toUpperCase()}`, path: null, item, op: item[method] };
    }
  }
}

// Resolves a local JSON pointer such as "#/components/schemas/Key"; undefined when it does not resolve.
function resolvePointer(doc, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined;
  let node = doc;
  for (const raw of ref.slice(2).split("/")) {
    const key = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
    if (node === null || typeof node !== "object" || !Object.hasOwn(node, key)) return undefined;
    node = node[key];
  }
  return node;
}

const deref = (doc, node) => (node && typeof node.$ref === "string" ? resolvePointer(doc, node.$ref) : node);

function collectRefs(node, at, out) {
  if (Array.isArray(node)) {
    node.forEach((value, i) => collectRefs(value, `${at}/${i}`, out));
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref") out.push({ at, ref: value });
      else collectRefs(value, `${at}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`, out);
    }
  }
}

function assertNoProblems(problems, heading) {
  assert.ok(problems.length === 0, `${heading}:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
}

test("GET /v1/openapi.json is public and describes this instance", async () => {
  const res = await fetch(`${BASE}/v1/openapi.json`); // deliberately without credentials
  assert.equal(res.status, 200);
  const doc = await res.json();
  assert.equal(doc.openapi, "3.1.0");
  assert.equal(doc.servers?.[0]?.url, ORIGIN);
  assert.equal(doc.components?.securitySchemes?.bearer?.scheme, "bearer");
  const description = doc.info?.description ?? "";
  assert.ok(description.includes(`${ORIGIN}/mcp`), "info.description must point to the MCP endpoint");
  assert.ok(description.includes(`${ORIGIN}/install.sh`), "info.description must point to the CLI installer");
});

test("info.version matches the running worker", async () => {
  const doc = await fetchDocument();
  const health = await (await fetch(`${BASE}/v1/health`)).json();
  assert.equal(doc.info.version, health.version);
});

test("every /v1 route is documented and the document has no other operations", async () => {
  const doc = await fetchDocument();
  const registered = new Set(
    registeredRoutes()
      .filter((r) => r.path.startsWith("/v1/"))
      .map((r) => `${r.method.toUpperCase()} ${toOpenApiPath(r.path)}`),
  );
  const documented = new Set([...pathOperations(doc)].map((o) => o.where));
  const undocumented = [...registered].filter((r) => !documented.has(r)).sort();
  const unregistered = [...documented].filter((r) => !registered.has(r)).sort();
  const lines = [];
  if (undocumented.length > 0) {
    lines.push("Registered in Hono but missing from worker/openapi.ts:", ...undocumented.map((r) => `  + ${r}`));
  }
  if (unregistered.length > 0) {
    lines.push("Documented in worker/openapi.ts but not registered in Hono:", ...unregistered.map((r) => `  - ${r}`));
  }
  assert.ok(lines.length === 0, `OpenAPI drift (${registered.size} routes, ${documented.size} operations)\n${lines.join("\n")}`);
});

test("operations have unique camelCase ids, summaries, descriptions, declared tags and responses", async () => {
  const doc = await fetchDocument();
  const declaredTags = new Set((doc.tags ?? []).map((t) => t.name));
  const seen = new Map();
  const problems = [];
  for (const { where, op } of allOperations(doc)) {
    const id = op.operationId;
    if (typeof id !== "string" || !/^[a-z][A-Za-z0-9]*$/.test(id)) problems.push(`${where}: operationId must be camelCase`);
    else if (seen.has(id)) problems.push(`${where}: operationId '${id}' is also used by ${seen.get(id)}`);
    else seen.set(id, where);
    if (typeof op.summary !== "string" || op.summary.trim() === "") problems.push(`${where}: missing summary`);
    if (typeof op.description !== "string" || op.description.trim() === "") problems.push(`${where}: missing description`);
    if (!Array.isArray(op.tags) || op.tags.length === 0) problems.push(`${where}: missing tags`);
    for (const tag of op.tags ?? []) {
      if (!declaredTags.has(tag)) problems.push(`${where}: tag '${tag}' is not declared in the top-level tags`);
    }
    const statuses = Object.keys(op.responses ?? {});
    if (!statuses.some((s) => /^[23]\d\d$/.test(s))) problems.push(`${where}: no 2xx or 3xx response`);
  }
  assertNoProblems(problems, "Incomplete operations");
});

test("credential metadata agrees with security and error responses", async () => {
  const doc = await fetchDocument();
  const problems = [];
  for (const { where, op } of pathOperations(doc)) {
    const credentials = op["x-credentials"];
    if (!Array.isArray(credentials)) {
      problems.push(`${where}: missing x-credentials`);
      continue;
    }
    const isPublic = credentials.length === 0;
    const declaredPublic = Array.isArray(op.security) && op.security.length === 0;
    if (isPublic !== declaredPublic) problems.push(`${where}: x-credentials and security disagree about public access`);
    if (!isPublic && !op.responses?.["401"]) problems.push(`${where}: needs credentials but documents no 401`);
    const acceptsProjectKey = credentials.includes("project_api_key");
    const scopes = op["x-required-scope"];
    if (acceptsProjectKey) {
      if (!Array.isArray(scopes) || scopes.some((s) => !SCOPES.has(s))) {
        problems.push(`${where}: x-required-scope must list scopes out of read, write, translate`);
      }
      if (!op.responses?.["403"]) problems.push(`${where}: accepts project API keys but documents no 403`);
    } else if (scopes !== undefined) {
      problems.push(`${where}: x-required-scope on an operation project API keys cannot call`);
    }
  }
  assertNoProblems(problems, "Inconsistent credential metadata");
});

test("path templates and path parameters match", async () => {
  const doc = await fetchDocument();
  const problems = [];
  for (const { where, path, item, op } of pathOperations(doc)) {
    const templated = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]).sort();
    const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p) => deref(doc, p) ?? {});
    const inPath = params.filter((p) => p.in === "path");
    const defined = inPath.map((p) => p.name).sort();
    if (JSON.stringify(templated) !== JSON.stringify(defined)) {
      problems.push(`${where}: template has {${templated.join("}, {")}} but path parameters are [${defined.join(", ")}]`);
    }
    for (const p of inPath) if (p.required !== true) problems.push(`${where}: path parameter '${p.name}' must be required`);
  }
  assertNoProblems(problems, "Path parameter mismatches");
});

test("the table in the docs has the billing routes and what their requests take", async () => {
  const doc = await fetchDocument();
  const documented = [...pathOperations(doc)].filter(({ path }) => path.startsWith("/v1/billing"));
  // the table's rows by "METHOD path", each with what it says about the route
  const rows = new Map();
  for (const line of readFileSync(`${ROOT}site/docs/rest-api.md`, "utf8").split("\n")) {
    const row = /^\| ([A-Z]+) \| `(\/v1\/billing[^`]*)` \| /.exec(line);
    if (row) rows.set(`${row[1]} ${row[2]}`, line.slice(row[0].length));
  }
  assert.deepEqual([...rows.keys()].sort(), documented.map(({ where }) => where).sort());
  for (const name of ["checkout", "seats"]) {
    const { where, op } = documented.find(({ path }) => path === `/v1/billing/${name}`);
    // the request body the row starts with, such as `{seats, expected?}`
    const body = /^`\{([^`]*)\}`/.exec(rows.get(where))?.[1] ?? "";
    const { required, properties } = deref(doc, op.requestBody.content["application/json"].schema);
    assert.deepEqual(
      body.split(/,\s*/).map((field) => /^\w+\??/.exec(field)?.[0]).sort(),
      Object.keys(properties).map((field) => (required.includes(field) ? field : `${field}?`)).sort(),
      where,
    );
  }
});

test("every $ref resolves", async () => {
  const doc = await fetchDocument();
  const refs = [];
  collectRefs(doc, "#", refs);
  assert.ok(refs.length > 0, "the document uses no $ref at all");
  const unresolved = refs.filter(({ ref }) => resolvePointer(doc, ref) === undefined).map(({ at, ref }) => `${at}: ${ref}`);
  assertNoProblems(unresolved, "Unresolved $ref");
});
