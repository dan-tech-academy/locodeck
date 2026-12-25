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

// ---------- the document against real answers ----------

const typeOf = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value);

// What a value has that the schema does not say, and lacks of what it says. Fields that the schema does
// not name count as well: a client that reads the document would never learn of them.
function differences(doc, schema, value, at) {
  const { $ref, ...beside } = schema;
  const said = $ref ? { ...deref(doc, schema), ...beside } : schema;
  if (said.$ref) return differences(doc, said, value, at);
  const out = [];
  for (const options of [said.anyOf, said.oneOf].filter(Boolean)) {
    const tried = options.map((option) => differences(doc, option, value, at)).sort((a, b) => a.length - b.length);
    out.push(...tried[0]);
  }
  const type = typeOf(value);
  const types = [said.type ?? []].flat();
  if (types.length && !types.includes(type) && !(type === "integer" && types.includes("number"))) return [...out, `${at} is ${type}, not ${types.join(" or ")}`];
  if ("const" in said && said.const !== value) out.push(`${at} is ${JSON.stringify(value)}, not ${JSON.stringify(said.const)}`);
  if (said.enum && !said.enum.includes(value)) out.push(`${at} is ${JSON.stringify(value)}, none of ${said.enum.join(", ")}`);
  if (said.format === "date-time" && type === "string" && Number.isNaN(Date.parse(value))) out.push(`${at} is no time`);
  if (type === "array" && said.items) value.forEach((item) => out.push(...differences(doc, said.items, item, `${at}[]`)));
  if (type === "object") {
    for (const name of said.required ?? []) if (!Object.hasOwn(value, name)) out.push(`${at}.${name} is missing`);
    for (const [name, inner] of Object.entries(value)) {
      const property = said.properties?.[name] ?? said.additionalProperties;
      if (typeof property === "object") out.push(...differences(doc, property, inner, `${at}.${name}`));
      else if (said.properties) out.push(`${at}.${name} is not in the document`);
    }
  }
  return out;
}

// Calls an operation by its ID, and holds the request and the answer to what the document says of them.
function caller(doc, problems) {
  const operations = new Map([...pathOperations(doc)].map((o) => [o.op.operationId, o]));
  return async (id, token, { path: params = {}, query = {}, body } = {}, expected = 200) => {
    const { where, path, item, op } = operations.get(id);
    const [method] = where.split(" ");
    const url = new URL(path.replace(/\{([^}]+)\}/g, (_, name) => encodeURIComponent(params[name])), BASE);
    url.search = new URLSearchParams(query);
    const res = await fetch(url, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const answer = await res.json();
    assert.equal(res.status, expected, `${where}: ${JSON.stringify(answer)}`);
    const said = deref(doc, op.responses[res.status]);
    if (!said) problems.add(`${where}: ${res.status} is not documented`);
    else for (const problem of differences(doc, said.content["application/json"].schema, answer, "answer")) problems.add(`${where} ${res.status}: ${problem}`);
    const known = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p) => deref(doc, p).name);
    for (const name of Object.keys(query)) if (!known.includes(name)) problems.add(`${where}: the parameter ${name} is not documented`);
    if (body !== undefined && res.ok) {
      const request = op.requestBody?.content["application/json"].schema;
      if (!request) problems.add(`${where}: takes a body that is not documented`);
      else for (const problem of differences(doc, request, body, "request")) problems.add(`${where}: ${problem}`);
    }
    return answer;
  };
}

test("every example is as its schema says", async () => {
  const doc = await fetchDocument();
  const problems = new Set();
  for (const { where, op } of pathOperations(doc))
    for (const [status, response] of Object.entries(op.responses)) {
      const { schema, example, examples } = deref(doc, response).content?.["application/json"] ?? {};
      const given = [...(example === undefined ? [] : [example]), ...Object.values(examples ?? {}).map((it) => deref(doc, it).value)];
      if (schema) for (const value of given) for (const problem of differences(doc, schema, value, "example")) problems.add(`${where} ${status}: ${problem}`);
    }
  assertNoProblems([...problems], "Examples that differ from the schema");
});

// The example of an operation: what it is sent, and what it answers.
function operationExample(doc, id) {
  const { op } = [...pathOperations(doc)].find((o) => o.op.operationId === id);
  return { request: op.requestBody.content["application/json"].example, answer: op.responses[200].content["application/json"].example };
}

const newAccount = async (call, name) => {
  const body = { email: `openapi-${name}@example.com`, password: "password123", name };
  return { email: body.email, token: (await call("signup", undefined, { body }, 201)).token };
};

test("answers about keys, tags, bulk actions, the trash and people have the fields that the document names", async () => {
  const doc = await fetchDocument();
  const problems = new Set();
  const call = caller(doc, problems);
  const owner = await newAccount(call, "owner");
  const member = await newAccount(call, "member");
  const slug = "openapi-answers";
  await call("createProject", owner.token, { body: { name: "Answers", slug } }, 201);
  const own = (id, rest = {}, expected = 200) => call(id, owner.token, { ...rest, path: { slug, ...rest.path } }, expected);
  const theirs = (id, rest = {}, expected = 200) => call(id, member.token, { ...rest, path: { slug, ...rest.path } }, expected);
  for (const tag of ["vi", "de"]) await own("createLanguage", { body: { tag } }, 201);

  await own("createKey", { body: { key: "home.title", description: "Heading", tags: ["home"] } }, 201);
  await own("createKey", { body: { key: "home.title" } }, 409);
  await own("importTranslations", { body: { language: "en", format: "flat-json", data: { "home.title": "Find your bus", start: "Start", old: "Old" }, tags: ["release-2"] } });
  await own("upsertTranslationsBatch", { body: { items: [{ key: "home.title", language: "vi", text: "Tìm" }], tags: ["release-2"] } });
  await own("updateKey", { path: { key: "old" }, body: { tags: ["old", "release-1"] } });
  assert.equal((await own("listKeys", { query: { tag: "release-*,-old" } })).data.length, 1);
  await own("listTranslations", { query: { language: "vi", tag: "home", state: "translated,reviewed" } });
  assert.equal((await own("getTranslationMatrix", { query: { languages: "vi,de", tag: "home", count: "1" } })).total, 1);
  await own("listQaIssues", { query: { language: "vi", tag: "release-*" } });
  await own("exportIntoFile", { body: { language: "en", format: "csv", tag: "release-*", state: "translated", keys: [{ key: "old" }] } });
  await own("exportIntoFile", { body: { language: "en", format: "csv", data: "x" } }, 400);
  // a file by its name, part by part, of several languages, and too large
  await own("importTranslations", { body: { language: "vi", file_name: "locales/vi.yml", data: "start: Bắt đầu\nyear: 2026\n", offset: 0, only_missing: true, create_keys: false } });
  const table = "key,en,vi,fr\nstart,Start,Bắt đầu,Début\n";
  await own("importTranslations", { body: { format: "csv", data: table, dry_run: true } });
  await own("importTranslations", { body: { language: "vi", format: "csv", data: table, dry_run: true } });
  await own("importTranslations", { body: { language: "vi", format: "resx", data: "x".repeat(10 * 1024 * 1024 + 1) } }, 413);
  await own("exportIntoFile", { body: { language: ["en", "vi"], format: "csv", data: table } });
  await own("exportIntoFile", { body: { format: "xlsx" } });

  await own("listTags");
  await own("renameTag", { path: { tag: "release-1" }, body: { tag: "release-2" } });
  await own("deleteTag", { path: { tag: "release-2" } });
  await own("deleteTag", { path: { tag: "release-2" } }, 404);

  await own("bulkUpdate", { body: { action: "copy", from: "en", languages: ["de"], only_missing: true, filter: {}, dry_run: true } });
  const filter = { namespace: "default", q: "home", search: "bus", tag: "home", state: "untranslated", missing: true, languages: ["de"] };
  const copied = await own("bulkUpdate", { body: { action: "copy", from: "en", languages: ["de"], filter } });
  await own("bulkUpdate", { body: { action: "delete", filter: {}, operation: copied.operation } }, 409);
  const named = await own("bulkUpdate", { body: { action: "delete", keys: [{ key: "start" }, { namespace: "web", key: "gone" }] } });
  assert.deepEqual(named.skipped, [{ namespace: "web", key: "gone", reason: "not_found" }]);
  assert.equal((await own("listOperations", { query: { mine: "1" } })).data.length, 2);
  const { search, state, missing, ...rest } = filter;
  for (const refused of [{ filter: { ...filter, tag: "" } }, { filter: rest }, { filter: { missing: false } }, { filter: {}, dryRun: true }]) {
    await own("bulkUpdate", { body: { action: "delete", ...refused } }, 400);
  }
  await own("undoOperation", { path: { id: copied.operation }, body: { cursor: "3" } }, 400);
  await own("undoOperation", { path: { id: copied.operation }, body: {} });
  await own("undoOperation", { path: { id: copied.operation }, body: {} }, 409);
  await own("createKey", { body: { key: "start" } }, 201);
  const undone = await own("undoOperation", { path: { id: named.operation } });
  assert.equal(undone.renamed[0].renamed_from, "start");

  await own("deleteKey", { path: { key: "old" } });
  await own("deleteKeys", { body: { keys: ["start", "nothing"] } });
  const trash = await own("listTrash", { query: { search: "old", limit: "1" } });
  // a key that only reads may stand in a public page
  for (const [scopes, status] of [["read", 403], ["read,translate", 200]]) {
    const { key } = await own("createApiKey", { body: { name: scopes, scopes } }, 201);
    for (const id of ["listTrash", "listOperations"]) await call(id, key, { path: { slug } }, status);
  }
  await own("restoreKeys", { body: { ids: [trash.data[0].id, "nothing"] } });
  await own("deleteTrash", { body: { ids: [trash.data[0].id] } });
  await own("deleteTrash", { body: { all: true } });

  const rights = [{ slug, permission: "translate", languages: ["VI"] }];
  const invite = await call("createTeamInvite", owner.token, { body: { email: member.email, projects: rights } }, 201);
  await call("updateTeamInvite", owner.token, { path: { id: invite.id }, body: { projects: rights } });
  await call("listInvites", member.token);
  await call("acceptInvite", member.token, { path: { id: invite.id }, body: { token: new URLSearchParams(invite.url.split("?")[1]).get("t") } });
  const [, { user_id: userId }] = (await own("listProjectMembers")).data;
  await theirs("listProjectMembers");
  await own("addProjectMember", { path: { userId }, body: { permission: "translate", languages: ["vi"] } });
  await call("updateTeamMember", owner.token, { path: { userId }, body: { projects: rights } });
  await call("getTeam", owner.token);
  await call("listProjects", member.token);
  assert.deepEqual((await theirs("getProject")).access, { scopes: ["read", "write", "translate"], permission: "translate", languages: ["vi"] });
  await theirs("upsertTranslation", { body: { key: "home.title", language: "de", text: "Bus" } }, 403);

  // who made a key revokes it, also without the right to make one any more
  const may = (permission) => own("addProjectMember", { path: { userId }, body: { permission } });
  await may("edit");
  const { id } = await theirs("createApiKey", { body: { name: "theirs" } }, 201);
  await may("view");
  await theirs("deleteApiKey", { path: { id: (await own("listApiKeys")).data.find((key) => key.id !== id).id } }, 403);
  await theirs("deleteApiKey", { path: { id } });
  assertNoProblems([...problems], "The document and the answers differ");
});

test("answers about the checks, the memory and the limits of keys have the fields that the document names", async () => {
  const doc = await fetchDocument();
  const problems = new Set();
  const call = caller(doc, problems);
  const { token } = await newAccount(call, "memory");
  const slug = "openapi-memory";
  await call("createProject", token, { body: { name: "Memory", slug } }, 201);
  const own = (id, rest = {}, expected = 200) => call(id, token, { ...rest, path: { slug, ...rest.path } }, expected);
  for (const tag of ["vi", "de"]) await own("createLanguage", { body: { tag } }, 201);

  await own("updateProject", { body: { memory_fill: true, shares_memory: false, checks: { spelling: "error", missing_number: "off" } } });
  await own("updateProject", { body: { checks: { spelling: null } } });
  await own("updateLanguage", { path: { tag: "vi" }, body: { note: "Say bạn, never quý khách.", checks: { case_mismatch: "off" } } });
  await own("updateLanguage", { path: { tag: "vi" }, body: { note: "x".repeat(501) } }, 400);
  await own("updateProject", { body: { checks: { nothing: "off" } } }, 400);
  const { checks, languages } = await own("getProject");
  const { QACode, QASeverity } = doc.components.schemas;
  assert.deepEqual(Object.keys(checks).sort(), [...QACode.enum].sort(), "the document names every check");
  assert.ok(Object.values(checks).every((severity) => QASeverity.enum.includes(severity)));
  assert.deepEqual([checks.spelling, checks.missing_number, languages.find(({ tag }) => tag === "vi").checks], ["warning", "off", { case_mismatch: "off" }]);
  await own("listLanguages");

  assert.equal((await own("createKey", { body: { key: "hello", max_length: 5 } }, 201)).max_length, 5);
  await own("createKey", { body: { key: "save" } }, 201);
  await own("updateKey", { path: { key: "save" }, body: { max_length: null } });
  const texts = { hello: ["Hello {name}", "Xin  chào"], save: ["Save changes", "Lưu thay đổi"] };
  await own("upsertTranslationsBatch", {
    body: { items: Object.entries(texts).flatMap(([key, [en, vi]]) => [{ key, language: "en", text: en }, { key, language: "vi", text: vi }]) },
  });
  await own("reviewTranslation", { body: { key: "save", language: "vi", action: "approve" } });
  assert.equal((await own("upsertTranslationsBatch", { body: { items: [{ key: "again", language: "en", text: "Save changes" }] } })).from_memory, 1);
  await own("getTranslationHistory", { query: { key: "again", language: "vi" } });

  await own("listKeys");
  await own("listTranslations", { query: { language: "vi", checks: "1", ignored: "1" } });
  await own("getTranslationMatrix", { query: { languages: "en,vi,de", checks: "1" } });
  assert.deepEqual((await own("listTranslations", { query: { language: "vi", checks: "1", findings: "error" } })).data.map(({ key }) => key), ["hello"]);
  assert.deepEqual((await own("getTranslationMatrix", { query: { languages: "vi,de", checks: "1", codes: "too_long,spelling" } })).data.map(({ key }) => key), ["hello"]);
  for (const query of [{ findings: "error" }, { checks: "1", findings: "off" }, { checks: "1", codes: "nothing" }, { checks: "1", codes: "too_long", count: "1" }]) {
    await own("getTranslationMatrix", { query: { languages: "vi", ...query } }, 400);
  }
  await own("listQaIssues", { query: { language: "en" } });
  const [{ issues }] = (await own("listQaIssues", { query: { language: "vi", missing: "0" } })).data;
  assert.deepEqual(issues.map(({ code }) => code).sort(), ["missing_placeholder", "space_mismatch", "too_long"]);
  const { code, detail } = issues[0];
  await own("ignoreQaIssue", { body: { key: "hello", language: "vi", code, detail, ignored: true } });
  assert.ok((await own("listQaIssues", { query: { language: "vi", ignored: "1" } })).data[0].issues.some((issue) => issue.ignored));
  await own("ignoreQaIssue", { body: { key: "hello", language: "vi", code, detail: "Nothing like it", ignored: true } }, 404);
  await own("bulkUpdate", { body: { action: "fix", codes: ["space_mismatch"], languages: ["vi"], filter: {}, dry_run: true } });
  assert.equal((await own("bulkUpdate", { body: { action: "fix", codes: ["space_mismatch"], languages: ["vi"], filter: {} } })).changed, 1);
  await own("bulkUpdate", { body: { action: "fix", languages: ["vi"], filter: {} } }, 400);
  await own("listOperations");
  assert.equal((await own("readWithAi", { body: { language: "vi", dry_run: true } })).texts, 3);

  const importing = operationExample(doc, "importMemory");
  assert.deepEqual(await call("importMemory", token, { body: importing.request }), importing.answer, "the example says what happens");
  await own("searchMemory", { query: { language: "vi", key: "save" } });
  const alike = (await own("searchMemory", { query: { language: "vi", text: "Find your bus" } })).data;
  assert.deepEqual(alike.map(({ from }) => from), [{ type: "file", name: "old-tool.tmx" }]);
  await own("searchMemory", { query: { language: "vi" } }, 400);
  const { data } = await call("listMemoryEntries", token, { query: { search: "bus", language: "vi", limit: "1" } });
  await call("deleteMemoryEntries", token, { body: { ids: [data[0].id] } });
  await call("deleteMemoryEntries", token, { body: { all: true } });
  const file = await fetch(new URL("/v1/memory/export", BASE), { headers: { authorization: `Bearer ${token}` } });
  const { content } = doc.paths["/v1/memory/export"].get.responses[200];
  assert.deepEqual([file.status, Object.keys(content)], [200, [file.headers.get("content-type").split(";")[0]]]);

  // what stands in a public page gets nothing from the memory, and no project key the account's files
  const { key } = await own("createApiKey", { body: { name: "read", scopes: "read" } }, 201);
  await call("searchMemory", key, { path: { slug }, query: { language: "vi", key: "save" } }, 403);
  await call("listMemoryEntries", key, {}, 401);
  await call("importMemory", key, { body: importing.request }, 403);
  assertNoProblems([...problems], "The document and the answers differ");
});

test("answers about comments and notifications have the fields that the document names", async () => {
  const doc = await fetchDocument();
  const problems = new Set();
  const call = caller(doc, problems);
  const [owner, member] = [await newAccount(call, "talk"), await newAccount(call, "talk-member")];
  const slug = "openapi-talk";
  await call("createProject", owner.token, { body: { name: "Talk", slug } }, 201);
  const own = (id, rest = {}, expected = 200) => call(id, owner.token, { ...rest, path: { slug, ...rest.path } }, expected);
  const theirs = (id, rest = {}, expected = 200) => call(id, member.token, { ...rest, path: { slug, ...rest.path } }, expected);
  await own("createLanguage", { body: { tag: "vi" } }, 201);
  await own("upsertTranslationsBatch", { body: { items: [{ key: "start", language: "en", text: "Start" }, { key: "end", language: "en", text: "End" }, { key: "end", language: "vi", text: "Hết" }] } });
  const invite = await call("createTeamInvite", owner.token, { body: { email: member.email, projects: [{ slug, permission: "view" }] } }, 201);
  assert.deepEqual((await call("listNotifications", member.token)).data.map(({ kind }) => kind), ["invite"]);
  await call("acceptInvite", member.token, { path: { id: invite.id }, body: { token: new URLSearchParams(invite.url.split("?")[1]).get("t") } });

  const { id, not_found } = await theirs("createComment", { body: { key: "start", language: "vi", text: "@talk or @nobody, a verb?" } }, 201);
  assert.deepEqual(not_found, ["@nobody"]);
  const answer = await own("createComment", { body: { thread: id, text: "Yes" } }, 201);
  await own("createComment", { body: { key: "end", namespace: "default", text: "@talk-member", mentions: [] } }, 201);
  await own("createComment", { body: { text: "x" } }, 400);
  await own("createComment", { body: { key: "none", text: "x" } }, 404);
  assert.equal((await own("listComments", { query: { key: "start", namespace: "default", language: "vi", state: "open", limit: "1" } })).data[0].comments.length, 2);
  assert.equal((await own("listComments", { query: { language: "" } })).data.length, 1);
  await own("listComments", { query: { state: "closed" } }, 400);
  await theirs("updateComment", { path: { id }, body: { text: "@talk, a verb?" } });
  await theirs("updateComment", { path: { id: answer.id }, body: { text: "No" } }, 403);
  await own("updateComment", { path: { id: answer.id }, body: { resolved: true } }, 400);
  await own("updateComment", { path: { id: "nothing" }, body: { resolved: true } }, 404);

  // where strings are listed, checked, exported and changed
  assert.deepEqual((await own("listKeys", { query: { comments: "open" } })).data.map(({ comments }) => comments), [1, 1]);
  await own("listTranslations", { query: { language: "vi", comments: "open" } });
  assert.deepEqual((await own("getTranslationMatrix", { query: { languages: "vi", comments: "open" } })).data.map(({ comments }) => comments), [{ "": 1, vi: 0 }, { "": 0, vi: 1 }]);
  await own("listQaIssues", { query: { language: "vi", comments: "open" } });
  assert.equal((await own("readWithAi", { body: { language: "vi", comments: "open", dry_run: true } })).texts, 1);
  await call("exportTranslations", owner.token, { path: { slug }, query: { language: "vi", format: "json", comments: "open" } });
  assert.equal((await own("exportIntoFile", { body: { language: "vi", format: "json", comments: "open" } })).total_entries, 1);
  await own("bulkUpdate", { body: { action: "tag", tags: ["asked"], filter: { comments: "open", languages: ["vi"] }, dry_run: true } });

  // a project key names nobody, and one that only reads sees nothing of it
  const { key } = await own("createApiKey", { body: { name: "writes", scopes: "read,write" } }, 201);
  await call("createComment", key, { path: { slug }, body: { key: "end", text: "@talk" } }, 201);
  await call("listComments", key, { path: { slug } });
  await call("listNotifications", key, {}, 401);
  const { key: reads } = await own("createApiKey", { body: { name: "reads", scopes: "read" } }, 201);
  await call("listComments", reads, { path: { slug } }, 403);
  await call("listKeys", reads, { path: { slug } });

  assert.deepEqual((await call("listNotifications", member.token, { query: { unread: "1" } })).data.map(({ kind }) => kind), ["mention", "reply"]);
  assert.ok((await call("listNotifications", owner.token)).data.some(({ kind }) => kind === "strings"));
  assert.ok((await call("listNotifications", owner.token, { query: { limit: "1" } })).next_cursor);
  await call("markNotificationsRead", member.token, { body: { ids: [answer.id] } });
  await call("markNotificationsRead", member.token, { body: {} }, 400);
  await call("markNotificationsRead", member.token, { body: { all: true } });
  assert.equal((await call("listNotifications", member.token)).unread, 0);
  await call("getNotificationSettings", member.token);
  await call("updateNotificationSettings", member.token, { body: { email: { reply: false }, projects: { [slug]: "none" } } });
  await call("updateNotificationSettings", member.token, { body: { projects: { "not-theirs": "none" } } }, 404);
  await call("updateNotificationSettings", member.token, { body: { sms: true } }, 400);

  assert.equal((await own("updateComment", { path: { id }, body: { resolved: true } })).thread.resolved_by.name, "talk");
  await theirs("deleteComment", { path: { id: answer.id } }, 403);
  assert.equal((await theirs("deleteComment", { path: { id } })).thread.comments[0].text, "");
  assert.equal((await own("deleteComment", { path: { id: answer.id } })).thread, null);
  assertNoProblems([...problems], "The document and the answers differ");

  // the pages of the link in the emails are for a browser
  const link = `${BASE}/v1/notifications/unsubscribe?t=nothing`;
  for (const [method, status] of [["GET", 200], ["POST", 404]]) {
    const res = await fetch(link, { method });
    const { content } = doc.paths["/v1/notifications/unsubscribe"][method.toLowerCase()].responses[status];
    assert.deepEqual([res.status, Object.keys(content)], [status, [res.headers.get("content-type").split(";")[0]]]);
  }
});

test("answers about deliveries and sites have the fields that the document names", async () => {
  const doc = await fetchDocument();
  const problems = new Set();
  const call = caller(doc, problems);
  const [owner, viewer] = [await newAccount(call, "deliveries"), await newAccount(call, "deliveries-viewer")];
  const slug = "openapi-deliveries";
  await call("createProject", owner.token, { body: { name: "Deliveries", slug } }, 201);
  const own = (id, rest = {}, expected = 200) => call(id, owner.token, { ...rest, path: { slug, ...rest.path } }, expected);
  await own("createLanguage", { body: { tag: "vi" } }, 201);
  await own("upsertTranslationsBatch", { body: { items: [{ key: "start", language: "en", text: "Start" }, { key: "start", language: "vi", text: "Bắt đầu" }, { key: "end", language: "en", text: "End" }] } });

  // {} is every text of the project, and what is set is as the examples show it
  assert.deepEqual(await own("listDeliveries"), { data: [] });
  const { id, url } = await own("createDelivery", { body: {} }, 201);
  await own("updateDelivery", { path: { id }, body: { automatic: false } });
  const chosen = { name: "Android", format: "android-xml", languages: ["vi"], namespaces: ["default"], tag: "app", state: "reviewed", automatic: false };
  const second = await own("createDelivery", { body: chosen }, 201);
  await own("createDelivery", { body: { format: "csv" } }, 400);
  await own("createDelivery", { body: { languages: [] } }, 400);
  assert.deepEqual((await own("listDeliveries")).data.map(({ name }) => name), ["Website", "Android"]);
  for (const operation of ["createDelivery", "updateDelivery"]) {
    const { op } = [...pathOperations(doc)].find((o) => o.op.operationId === operation);
    const { schema, examples } = op.requestBody.content["application/json"];
    for (const [name, { value }] of Object.entries(examples)) for (const problem of differences(doc, schema, value, name)) problems.add(`${operation}: ${problem}`);
  }

  // what a format cannot hold, versions by a person, a key and the delivery itself, and one that is held
  await own("updateDelivery", { path: { id: second.id }, body: { ...chosen, languages: null, namespaces: null, tag: null, state: "translated", new_address: true } });
  await own("upsertTranslationsBatch", { body: { items: [{ key: "sum", language: "en", text: "{n, plural, one {# file} other {# files}} of {m, plural, one {# box} other {# boxes}}" }] } });
  const { missing_strings, missing } = await own("publishDelivery", { path: { id: second.id } });
  assert.deepEqual([missing_strings, missing.map(({ key }) => key)], [1, ["sum"]]);
  const { key } = await own("createApiKey", { body: { name: "writes", scopes: "read,write" } }, 201);
  assert.equal((await call("publishDelivery", key, { path: { slug, id } })).live_version, 2);
  await own("updateDelivery", { path: { id }, body: { automatic: true } });
  await own("upsertTranslationsBatch", { body: { items: [{ key: "end", language: "vi", text: "Hết" }] } });
  let versions = [];
  for (let i = 0; i < 40 && versions.length < 3; i++) {
    await new Promise((done) => setTimeout(done, 250));
    versions = (await own("listDeliveryVersions", { path: { id } })).data;
  }
  assert.deepEqual(versions.map(({ version, by }) => [version, by]), [[3, { type: "delivery", name: null }], [2, { type: "api_key", name: null }], [1, { type: "user", name: "deliveries" }]]);
  assert.equal((await own("bringBackDeliveryVersion", { path: { id, version: 1 } })).held, true);
  await own("bringBackDeliveryVersion", { path: { id, version: 9 } }, 404);
  await own("bringBackDeliveryVersion", { path: { id, version: "first" } }, 400);
  await own("updateDelivery", { path: { id }, body: { name: "" } }, 400);

  // the sites, and a string that somebody picked on one
  const origin = "https://openapi.example.com";
  assert.deepEqual(await own("listSites"), { data: [] });
  await own("addSite", { body: { origin: `${origin}/vi` } }, 201);
  await own("addSite", { body: { origin: "http://openapi.example.com" } }, 400);
  assert.deepEqual((await own("listSites")).data.map((site) => site.origin), [origin]);
  const picked = { origin, address: url, languages: ["vi"], strings: [{ key: "start" }, { namespace: "default", key: "none" }] };
  const { site, strings } = await call("getStringsToEdit", owner.token, { body: picked });
  assert.deepEqual([site.listed, strings.map((string) => string.texts.map(({ text }) => text))], [true, [["Bắt đầu", "Start"]]]);
  await call("getStringsToEdit", owner.token, { body: { ...picked, languages: [] } }, 400);
  await call("getStringsToEdit", viewer.token, { body: picked }, 404);
  await call("getStringsToEdit", key, { body: picked }, 401);
  await own("removeSite", { query: { origin } });
  await own("removeSite", { query: { origin } }, 404);

  // what is public is for whoever manages the project, and there is an end to it
  const invite = await call("createTeamInvite", owner.token, { body: { email: viewer.email, projects: [{ slug, permission: "view" }] } }, 201);
  await call("acceptInvite", viewer.token, { path: { id: invite.id }, body: { token: new URLSearchParams(invite.url.split("?")[1]).get("t") } });
  assert.equal((await call("listDeliveries", viewer.token, { path: { slug } })).data.length, 2);
  await call("createDelivery", viewer.token, { path: { slug }, body: {} }, 403);
  await call("addSite", viewer.token, { path: { slug }, body: { origin } }, 403);
  for (let i = 2; i < 10; i++) await own("createDelivery", { body: { automatic: false } }, 201);
  assert.deepEqual((await own("createDelivery", { body: {} }, 409)).error.details, { limit: 10 });
  await own("deleteDelivery", { path: { id } });
  await own("deleteDelivery", { path: { id } }, 404);
  await own("listDeliveryVersions", { path: { id } }, 404);
  assertNoProblems([...problems], "The document and the answers differ");
});

test("the document and the docs name every webhook event that can be chosen, and the document shows the ones about comments and deliveries as they are sent", async () => {
  const doc = await fetchDocument();
  const { WEBHOOK_EVENTS } = await import("../worker/webhooks.ts");
  const { WebhookEvent } = doc.components.schemas;
  assert.deepEqual([...WebhookEvent.enum].sort(), [...WEBHOOK_EVENTS].sort());
  const page = readFileSync(`${ROOT}site/docs/webhooks.md`, "utf8");
  assert.deepEqual([...page.matchAll(/^\| `(\w+\.\w+)` \| /gm)].map(([, event]) => event).sort(), [...WEBHOOK_EVENTS].sort());
  const examples = Object.values(doc.webhooks.projectEvent.post.requestBody.content["application/json"].examples).map(({ value }) => value);
  const fields = (event) => Object.keys(examples.find((example) => example.event === event).data);
  assert.deepEqual([fields("comment.created"), fields("comment.resolved")], [["id", "thread", "namespace", "key", "language", "text"], ["thread", "namespace", "key", "language"]]);
  assert.deepEqual(fields("delivery.published"), ["id", "name", "version"]);
});

test("the document names a right for every operation that writes in a project, and somebody who may only view gets 403", async () => {
  const doc = await fetchDocument();
  const problems = new Set();
  const call = caller(doc, problems);
  const [owner, viewer] = [await newAccount(call, "rights"), await newAccount(call, "viewer")];
  const slug = "openapi-rights";
  await call("createProject", owner.token, { body: { name: "Rights", slug } }, 201);
  await call("createLanguage", owner.token, { path: { slug }, body: { tag: "vi" } }, 201);
  await call("createKey", owner.token, { path: { slug }, body: { key: "home.title" } }, 201);
  const invite = await call("createTeamInvite", owner.token, { body: { email: viewer.email, projects: [{ slug, permission: "view" }] } }, 201);
  await call("acceptInvite", viewer.token, { path: { id: invite.id }, body: { token: new URLSearchParams(invite.url.split("?")[1]).get("t") } });

  let asked = 0;
  for (const { where, path, item, op } of pathOperations(doc)) {
    const right = op["x-required-permission"];
    if (op["x-required-scope"]?.some((scope) => scope !== "read") && right === undefined) problems.add(`${where}: no x-required-permission`);
    // where viewing is enough to write, there is nothing to refuse
    if (right === undefined || right === "view") continue;
    asked++;
    // as the document shows the request
    const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p) => deref(doc, p)).filter((p) => p.in === "path");
    const example = (name) => (name === "slug" ? slug : String(params.find((p) => p.name === name).example));
    const content = op.requestBody?.content ?? {};
    const json = content["application/json"];
    const body = json ? JSON.stringify(json.example ?? Object.values(json.examples)[0].value) : content["image/png"] ? "x" : undefined;
    const res = await fetch(BASE + path.replace(/\{([^}]+)\}/g, (_, name) => encodeURIComponent(example(name))), {
      method: where.split(" ")[0],
      headers: { authorization: `Bearer ${viewer.token}`, ...(body ? { "content-type": json ? "application/json" : "image/png" } : {}) },
      body,
    });
    const { error } = await res.json();
    // what an ID names is looked for before the right to change it, where the right depends on it
    if (res.status === 404 && /\{(id|code)\}/.test(path)) continue;
    if (res.status !== 403 || !error.details?.permission) problems.add(`${where}: ${res.status} ${JSON.stringify(error)}`);
  }
  assert.ok(asked > 25, `${asked} operations have a right`);
  assertNoProblems([...problems], "Rights in the document");
});
