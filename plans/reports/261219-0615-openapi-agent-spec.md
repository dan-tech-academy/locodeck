# OpenAPI 3.1 spec and drift test

Status: done. Date: 2026-12-19.

## Outcome

`worker/openapi.ts` now returns a complete OpenAPI 3.1.0 description of the /v1 REST API at `GET /v1/openapi.json`. It covers 50 operations on 36 paths: the 44 existing routes, `GET /v1/openapi.json` itself, and the 5 `/v1/oauth/*` routes. The document is about 104 KB of JSON. Components hold 69 schemas, 17 parameters and 9 shared responses; there are 13 tags and one outgoing webhook (`projectEvent`). The export name and signature `openApiDocument(origin)` are unchanged.

`test/openapi.test.mjs` passes 7 of 7 checks against a wrangler dev server running the current tree, which already registers the OAuth routes. The lead still needs to add the file to the `node --test` list in `test/run.mjs`.

Files changed: `worker/openapi.ts` (2883 lines, rewritten from the skeleton) and `test/openapi.test.mjs` (210 lines, new). No other project file was modified.

## Operations by tag

| Tag | Operations |
|---|---|
| Health | 2 |
| Auth | 4 |
| Tokens | 3 |
| Projects | 6 (includes stats) |
| API keys | 3 |
| Languages | 4 |
| Keys | 4 |
| Translations | 6 (includes matrix, QA, review, history) |
| Import and export | 2 |
| Machine translation | 1 |
| Screenshots | 4 |
| Webhooks | 6 |
| OAuth | 5 |
| Total | 50 |

## What the document contains

- `info`: the title, the version (imported from `VERSION` in `worker/util.ts`, so it cannot drift from `/v1/health`), MIT license and a description. The description covers authentication, the error envelope and codes, cursor pagination, natural-key addressing and idempotent writes. It also points to `<origin>/mcp`, the OAuth metadata, `curl -fsSL <origin>/install.sh | sh`, `irm <origin>/install.ps1 | iex` and `locodeck mcp`. Root-level protocol endpoints are only mentioned there, never documented as operations.
- `servers[0].url` is the request origin. One `bearer` scheme describes user PATs (`ldk_pat_`) and project API keys (`ldk_prj_`, scopes read, write and translate). It is applied globally, and the 4 public operations set `security: []`.
- Every operation has a camelCase `operationId`, one tag, a summary and an agent-oriented description. The description covers side effects, idempotency, webhooks fired, and a credentials sentence that is generated from the access level, so the wording is consistent.
- Every operation also carries two extensions:
  - `x-credentials` lists the accepted credentials: `[]` for public, `["user_pat"]` for user-only, `["user_pat", "project_api_key"]` otherwise.
  - `x-required-scope` appears on operations a project API key can call. It is an array of scopes that are all required: `["read"]`, `["write"]` or `["translate"]`, `["read", "write"]` for webhook creation, and `[]` for `getProject`, which any key of the project may call. I chose an array because webhook creation needs two scopes and `getProject` needs none.
- Errors reuse `components.responses` (BadRequest, Unauthorized, Forbidden, NotFound, Conflict, StorageUnavailable, MachineTranslationFailed, MachineTranslationUnavailable), each with named examples of the `{ error: { code, message, details? } }` envelope. 401 is added to every credentialed operation and 403 to every operation that accepts project API keys. The five OAuth operations also list 403, per the lead's note that a delegated (connected app) actor gets 403.
- Binary and text bodies:
  - Screenshot upload takes raw `image/png|jpeg|webp|gif` bytes, at most 5 MB, plus `namespace` and `filename` query parameters.
  - Screenshot download returns binary in those four types, with Content-Disposition and Cache-Control headers.
  - Export returns `application/json` for json and flat-json, `text/csv`, `text/plain` for PO and `application/xliff+xml`, with an example of each. `download=1` adds a Content-Disposition attachment header.
- Import has request examples for all five formats.
- The top-level `webhooks.projectEvent` documents the payload sent to webhook URLs: `{event, project, data, at}`, the `x-locodeck-event` and `x-locodeck-signature` headers, and the HMAC verification steps.

## Validation

- Redocly CLI 2.97.0, recommended ruleset, run on `/tmp/claude-0/s/604457144160/scratchpad/openapi.json`: valid, 0 errors, 2 warnings. Both warnings are `operation-4xx-response` on `getHealth` and `getOpenApiDocument`. Those endpoints cannot return a 4xx, so I did not add fake responses. The ruleset also validates every example against its schema, and they all pass.
- Strict `tsc` (TypeScript 5, run through npx, no dependency added) on `worker/openapi.ts`: clean.
- No em or en dashes in either file.

## Drift test

`test/openapi.test.mjs` runs under the existing harness (it reads `LOCODECK_TEST_BASE`) and only sends GET requests, so it is safe to run in parallel with the other suites. Its checks:

1. `GET /v1/openapi.json` without credentials returns 200, `openapi` is `3.1.0`, `servers[0].url` equals the test origin, and `info.description` links `<origin>/mcp` and `<origin>/install.sh`.
2. `info.version` equals the version reported by `GET /v1/health`.
3. Route drift in both directions. A child `node --experimental-transform-types` process imports `worker/index.ts` and prints `app.routes`. The test drops method `ALL` and anything outside `/v1/`, converts `:param` (including the regex and optional forms) to `{param}`, and diffs against the documented (method, path) pairs. A failure lists `+` for undocumented routes and `-` for documented operations that have no route.
4. operationIds are unique and camelCase, and every operation has a summary, a description, declared tags and a 2xx response.
5. `x-credentials`, `security`, `x-required-scope`, 401 and 403 agree with each other.
6. Path template parameters match the declared path parameters, and all of them are required.
7. Every `$ref` resolves.

Result against the current tree (wrangler dev on port 8791 with a private `--persist-to` state): 7 of 7 pass, with 50 /v1 routes and 50 documented operations. The OAuth routes were already registered when I ran it. The test stays strict, so it fails if any of them is removed or renamed.

To check that the test really fails on drift, I ran a scratch copy that changed the fetched document: it removed an operation, added an unregistered path, reused an operationId, used an unknown scope, left a `$ref` dangling and left a path parameter undeclared. Checks 3 to 7 all failed with readable lists. That copy lived in the scratchpad only. The server was stopped and its state directory removed afterwards.

## Not determinable from the code, and code observations

- Single-character project slugs skip slug validation in `worker/routes/projects.ts` (the regex is only applied when the slug is longer than one character), so a slug like `-` is accepted. The spec documents the intended pattern `^[a-z0-9]([a-z0-9-]*[a-z0-9])?$`.
- `GET .../translations/matrix` compares the requested tags case-sensitively in JavaScript, while every other language lookup ignores case (`COLLATE NOCASE`). The spec says the tags must match exactly.
- `POST .../translate` with non-string entries in `keys` would hit `checkKey` with a non-string and return 500 instead of 400. The spec types `keys` as an array of strings.
- Response shapes are inconsistent, and the spec documents them as they are:
  - `is_base` is 0 or 1 in language lists and project detail, but a boolean in stats.
  - Webhook `active` is 0 or 1 in lists, but `true` on create.
  - API key `scopes` and webhook `events` are comma-separated strings in lists, but arrays on create.
- `PATCH .../webhooks/{id}` does not enforce the 1000-character URL limit that creation enforces.
- Export without `namespace` merges namespaces. json and flat-json keep only one of two same-named keys, csv and po emit duplicate entries, and xliff prefixes unit ids with the namespace. The spec documents this.
- `GET .../webhooks/{id}/deliveries` returns an empty list, not 404, for an unknown webhook id. The 404 on `GET /v1/me` is practically unreachable but documented because the code has it. 500 `internal` is described once in `info.description` rather than on every operation.
- Over HTTP, `/v1` does not accept OAuth access tokens, so the 403 on the OAuth operations is only reachable through MCP dispatch.
- Delegated OAuth actors pass `requireUser`. The user-only routes the MCP tools wrap (list, create and update projects) therefore rely on the MCP tool scope gate, not a route-level check. Other user-only routes (`POST /v1/auth/tokens`, `POST .../api-keys`, `DELETE /v1/projects/{slug}`) are not wrapped by any MCP tool today. If one ever is, it should use `requireSessionUser`.

## Incident

My two-step edit of `worker/openapi.ts` at 06:50 left the module briefly referencing an undefined constant. The 8790 dev server reloaded in that window and exited. I reported it to the lead, who had the UI agent restart it. Every later edit kept the module valid on its own.

## Next steps

- Lead: add `test/openapi.test.mjs` to the `node --test` list in `test/run.mjs`.
- Any new or changed /v1 route needs a matching edit in `worker/openapi.ts`; the drift test enforces it.
