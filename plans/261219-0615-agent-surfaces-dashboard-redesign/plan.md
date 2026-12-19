# Agent surfaces (CLI, API, MCP + OAuth) and dashboard redesign

Status: deployed to production on 2026-12-19 from commit caf12b9, after the user's review. The two follow-ups below (setup prompt for empty projects, rate limits) were merged into main with PR #5 (9039365) and deployed later that day from 1b5ae7d. The review fixes, write budgets and Turnstile that came after are in [261219-1051-write-budget-turnstile-review-fixes](../261219-1051-write-budget-turnstile-review-fixes/plan.md).
Branch: claude/peaceful-gauss-waai4l

## Outcome

Users and AI agents can find and use every locodeck surface from the product itself:

1. The CLI installs with one command from any locodeck instance and defaults to that instance.
2. The REST API has an OpenAPI 3.1 document and a readable API reference inside the dashboard.
3. Agents connect over MCP at `<origin>/mcp`, either with OAuth (claude.ai, ChatGPT, Claude Code, Cursor, VS Code, Codex) or with a bearer token (PAT or project API key), or locally through `locodeck mcp` (stdio).
4. The dashboard is redesigned as an app shell with a dense translation grid, a Developers page and an OAuth consent screen, still zero-build.

## Decisions (accepted by the user on 2026-12-19)

- "No CLI / no API" means they are not exposed to users: make them installable and documented, plus a Developers page.
- MCP: remote Streamable HTTP endpoint on the Worker, OAuth 2.1 authorization server built in, and a `locodeck mcp` stdio bridge in the CLI.
- UI: app shell + grid translation editor; keep the zero-build dashboard (vanilla ES modules, no bundler).
- Deploy: do not deploy; push the branch, report screenshots and test results, ask before deploying.

## Technical choices

- OAuth state lives in D1 (new migration), not KV, so self-hosting still needs only D1 + R2 + AI and `wrangler deploy`.
- Access tokens are opaque (`ldk_oat_`), hashed at rest, audience-bound to `<origin>/mcp` (RFC 8707). `/v1` keeps accepting only PATs and project API keys.
- Client registration: Dynamic Client Registration (RFC 7591) and Client ID Metadata Documents (HTTPS `client_id`). PKCE S256 required. Refresh tokens rotate within a family (one per sign-in); a replayed code, a rotated refresh token reused after a 60-second grace period, or an RFC 7009 revocation ends that family only. Disconnecting the app on the Developers page revokes the whole grant.
- MCP server is hand-rolled JSON-RPC over stateless Streamable HTTP (JSON responses, no sessions). Tools dispatch in-process to the existing `/v1` routes with the resolved actor, so MCP behaviour equals REST behaviour.
- The Worker serves the CLI source (imported as a text module) with `DEFAULT_BASE_URL` set to the request origin.

## File ownership

| Owner | Files |
|---|---|
| Lead (main session) | `worker/**` except `worker/openapi.ts`, `migrations/**`, `cli/**`, `test/**` except `test/openapi.test.mjs`, `wrangler.jsonc`, `package.json`, `README.md`, this plan |
| OpenAPI agent | `worker/openapi.ts`, `test/openapi.test.mjs` |
| UI agent | `public/**` except `public/sdk/**` and `public/demo.html` |

## Endpoint contract

Public, no auth:

| Method | Path | Notes |
|---|---|---|
| GET | `/v1/openapi.json` | OpenAPI 3.1, `servers[0].url` = request origin |
| GET | `/install.sh` | POSIX installer, puts the CLI in `~/.local/bin/locodeck` |
| GET | `/install.ps1` | PowerShell installer |
| GET | `/cli/locodeck.mjs` | CLI single file, defaults to the serving origin |
| GET | `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp` | RFC 9728 |
| GET | `/.well-known/oauth-authorization-server` | RFC 8414 |
| POST | `/oauth/register` | RFC 7591 |
| GET | `/oauth/authorize` | validates, stores a pending request, 302 to `/#/authorize/<request_id>`; every error is an HTML page, never a redirect before consent |
| POST | `/oauth/token` | `authorization_code` (PKCE) and `refresh_token` |
| POST | `/oauth/revoke` | RFC 7009 |
| POST, GET, DELETE | `/mcp` | MCP; bearer = OAuth access token, PAT or project API key |

User session (PAT) only, used by the consent screen and the Developers page:

| Method | Path | Response |
|---|---|---|
| GET | `/v1/oauth/requests/:id` | `{ id, client: { client_id, name, uri, logo_uri, kind }, redirect_uri, redirect_host, scopes, expires_at }` |
| POST | `/v1/oauth/requests/:id/approve` | `{ redirect_to }` |
| POST | `/v1/oauth/requests/:id/deny` | `{ redirect_to }` |
| GET | `/v1/oauth/grants` | `{ data: [{ id, client_id, client_name, client_uri, scopes, created_at, last_used_at }] }` |
| DELETE | `/v1/oauth/grants/:id` | `{ ok: true }` |

OAuth scopes: `read` (projects, keys, translations), `write` (create and edit keys and translations, import, review), `translate` (machine translation).

## Acceptance

- `npm test` green, including new suites: MCP (official SDK client over Streamable HTTP), OAuth (discovery, DCR, CIMD, PKCE, refresh rotation, denial paths), OpenAPI drift (every Hono route documented, nothing extra), CLI install + `locodeck mcp` bridge.
- Dashboard renders without console errors at 1440 and 390 px, light and dark; every feature of the old dashboard still works.
- After review: OAuth endpoints are rate limited (Workers Rate Limiting binding) and cleaned up hourly (Cron Trigger), so neither runs in the request path.
- Found during integration: imports, MCP set_translations and machine translation stay within D1's 100 bound parameters per statement (key lists bound through json_each), and history records the connected app behind an edit (migration 0006).
- README documents CLI install, MCP setup and the API reference, and its screenshots show the new dashboard.

## Phases

1. Contracts and skeletons (lead).
2. In parallel: OAuth + MCP + CLI (lead), OpenAPI spec (agent), dashboard (agent).
3. Integration: full test run, screenshots, review, fixes.
4. Docs, commit, push; ask the user before deploying.

## Deployment (2026-12-19)

- Remote D1: migrations 0005 and 0006 applied. Restore point taken just before: Time Travel bookmark `00000006-00000002-00005146-191568cca8e55f2039de0ea0d152439d` (`wrangler d1 time-travel restore locodeck --bookmark=<bookmark>`). The previous Worker code runs unchanged on the new schema (new tables and one nullable column).
- Worker: version `3e202d1e-ed14-43ca-9c72-49e7d52cd647`, with the hourly cron `23 * * * *` and the `OAUTH_RATE_LIMITER` binding. The version it replaced is `652f633c-df6e-4630-a422-b464deb83d5e` (`wrangler rollback <version-id>`).
- Checked on production without an account: the new dashboard and its assets, frame protection headers, `/v1/health`, the OpenAPI document, both OAuth metadata documents, `/mcp` answering 401 with `resource_metadata`, the HTML error page of `/oauth/authorize`, and the CLI installer and source defaulting to the instance.
- Deploying from a Claude Code cloud session: the session proxy replaces the `Authorization` header on every request to `api.cloudflare.com`, including the asset upload token, so `wrangler deploy` fails with 401 on `workers/assets/upload` when static assets changed. Upload the changed assets through the Cloudflare MCP server (`assets-upload-session`, then `workers/assets/upload` with the upload token), then run `wrangler deploy`, which then finds nothing to upload. From a normal machine `wrangler deploy` works as is.
- There is no built-in admin account; everyone signs up. With the user's go-ahead, the 21 test accounts and 8 test projects left by earlier verification runs were deleted (with their 23 sessions, 22 languages, 17 keys, 33 translations and 33 history rows; no screenshots, webhooks or API keys). The owner's own account, created that morning, was kept. Restore point taken just before: Time Travel bookmark `00000007-00000020-00005146-d76416bd83329b4f4b40e57a145438a0`.

## Follow-up: setup prompt for empty projects (2026-12-19)

Requested by the user after the deployment: every project without keys offers a prompt to paste into a coding agent, which then installs the CLI and the MCP server, links the repository to that project and pushes the translations the repository already has.

- The overview of a project without keys shows "Set up with your AI agent"; the empty translation editor opens the same flow in a dialog. "Create setup prompt" creates a project API key named "AI agent setup" with `read,write` (no `translate`), shown once inside the prompt and revocable in Settings. Nothing is created before that click.
- The agent saves the key with `locodeck login --api-key <key> --project <slug>`. The CLI keeps it in `~/.locodeck/config.json` by instance and project and sends it only for that project on that instance, so fresh shells and `locodeck mcp --project <slug>` work without environment variables, and neither the repository nor the MCP configuration holds a secret.
- The prompt adds the MCP server as that stdio bridge rather than the OAuth URL: it needs no sign-in step from the user and is bound to the one project. The OAuth route stays on the Developers page.
- Imports need existing languages, so the CLI gained `languages` (list, and an idempotent `add` with `--base`). `push` checks every file's language before writing anything and names the command that adds the missing ones; with a key that may only write it pushes unchecked, as before.
- While the prompt is on screen, the page checks the key count every 4 seconds (visible tab only, up to 30 minutes, stopped on navigation) and offers "Open editor" once keys arrive.
- Checked: `npm test` 87/87, including a test that runs the prompt's own commands against an empty project; a browser run on the local dev server (installer from the instance, the prompt's commands in a fresh HOME, the page noticing the keys, the dialog reloading the editor behind it, 390 px and dark theme, no console errors), 20/20 checks.

## Follow-up: rate limits and the machine translation cap (2026-12-19)

Requested by the user to keep Cloudflare costs down. The account's plan (Free or Paid) could not be read from the session, so the limits are meant to help either way.

- Workers Rate Limiting bindings, free and counted per Cloudflare location: `AUTH_RATE_LIMITER` (10 units a minute per client address; a sign-in attempt costs 1, counted before the password check, a sign-up 2) and `API_RATE_LIMITER` (100 units per 10 seconds). The API allowance belongs to the signed-in account (all its tokens and OAuth grants), to the project API key for writes, to the key and client address for reads (a read key ships in public pages with the SDK), and to the client address without valid credentials. A read costs 1 unit and a write 2. Imports, machine translation and screenshot uploads add units after the work, by rows changed, strings sent and bytes stored, so a large request finishes and the next ones wait. Namespace ids 7412 and 7413 were free in the account; 7411 stays with `OAUTH_RATE_LIMITER`.
- MCP requests cost 1 unit; the API calls their tools make carry the client address and count like REST calls, so a tool call cannot get around the account's allowance.
- Requests without `cf-connecting-ip`, or with a loopback address, are not limited: that is `wrangler dev`, and the existing suites. Production always has the header.
- Machine translation is capped per UTC day for the whole instance by a counter in D1 (migration 0007, table `usage_daily`), since a binding window is at most a minute. Characters are reserved before the model runs and given back when it fails or returns nothing. A call translates what fits and lists the rest in `deferred_keys`; when nothing fits it answers 429 `quota_exceeded` with `Retry-After` until 00:00 UTC. `MT_DAILY_CHAR_LIMIT` (default 300,000, `0` turns machine translation off) keeps short strings near Workers AI's free daily neurons. Automatic machine translation of new keys skips silently once the cap is reached. The hourly cron keeps 30 days of totals.
- The last-used times of tokens and API keys are written at most every 5 minutes, which removes a D1 write from most requests.
- Clients: 429 responses carry `Retry-After` (exposed through CORS) and `details.retry_after`. The CLI and the `locodeck mcp` bridge wait and retry `rate_limited` up to 5 times when the wait is at most a minute and stop on anything else; `locodeck translate` stops and says so when keys are deferred. The dashboard's machine translation dialog waits out short limits and names the daily cap with its local reset time. The OpenAPI document lists 429 on every operation and describes the limits.
- Not covered, documented in the README: Cloudflare bills Worker invocations answered with 429; D1, R2 and Workers AI have no spend limit; WAF rate limiting needs a custom domain (the instance runs on `workers.dev`). The user is advised to set Billing > Spend limits and budget alerts.
- Checked: `npm test` 100/100 (13 new tests in `test/limits.test.mjs`, run after the other suites because they fill the instance-wide counter); `wrangler deploy --dry-run` lists the three bindings and the variable.
- Deploying needs migration 0007 on the remote database before the new code, with a restore point first.
