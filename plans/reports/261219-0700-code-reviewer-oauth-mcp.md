# Code review: OAuth 2.1 server, remote MCP endpoint, CLI MCP bridge

Date: 2026-12-19 (UTC). Scope: uncommitted changes in /home/user/locodeck. No files other than this report were modified.

## Code Review Summary

### Scope
- Files: worker/oauth.ts, worker/mcp.ts, worker/auth.ts, worker/index.ts, migrations/0005_oauth.sql, worker/routes/auth.ts, worker/routes/projects.ts, worker/cli-dist.ts, cli/bin/locodeck.mjs (mcp command, lines 528-628). Read for context: worker/core.ts, worker/routes/catalog.ts, worker/routes/transfer.ts, worker/util.ts, public/_headers, public/js/app.js, public/js/router.js, test/oauth.test.mjs, test/mcp.test.mjs.
- LOC in scope: about 1,900 new or changed lines.
- Focus: recent uncommitted changes.
- Verification: `ak host gate -- npm test` passed 72 of 72 (port 8788, harness cleaned up). Every finding marked "verified" was reproduced with an in-process harness (Node 22, a node:sqlite D1 shim with foreign keys on as in D1, `app.fetch` called directly, global fetch stubbed, no server and no port). The CLI bridge was exercised with a fetch-stubbing preload. Harness: /tmp/claude-0/s/604457144160/scratchpad/harness/ (probes.mjs, probes3.mjs, preload.mjs).
- The tree changed during the review: worker/routes/projects.ts gained `requireScope` checks (07:01 and 07:07 UTC), another session staged API fixes in catalog.ts, projects.ts, transfer.ts, util.ts, webhooks.ts and test/api.test.mjs, and worker/mcp.ts changed one type annotation (line 373). I re-read the changed parts and re-ran all probes at about 07:12 UTC; every finding reproduces on that tree.

### Overall Assessment
The core token logic holds: OAuth tokens never resolve on /v1, codes and refresh tokens are bound to client, redirect URI, PKCE S256 and resource, single use is enforced with conditional updates, and MCP tool arguments cannot leave their path segment or reach another tenant. No finding gives an attacker a token for another user without that user's consent. The defects are at the edges: the authorize endpoint is an open redirector for anyone who self-registers a client; refresh-token reuse detection and revocation act on the whole (user, client) grant, so a legitimate concurrent refresh or a second device's logout destroys the connection; the anonymous endpoints do unbounded work (full metadata download, full-table sweeps, unlimited 24 KB registrations); the inline sweep can delete the row a request is about to reference; the CIMD dot-segment guard is bypassable; and the CLI bridge can leave requests unanswered.

### Critical Issues
None found.

### High Priority

H1. Open redirector through /oauth/authorize for any self-registered client (verified)
- Where: worker/oauth.ts:571-584 (`back(...)` redirects every error found after redirect_uri validation).
- Scenario: an attacker registers a public client anonymously with `redirect_uris: ["https://locodeck-login.evil/"]` and sends victims `https://<instance>/oauth/authorize?client_id=<id>&redirect_uri=https://locodeck-login.evil/` with no response_type. The Worker answers 302 to the attacker's site at once, without any user interaction (probe A returned 302 with Location `https://evil.example/landing?error=unsupported_response_type&...`). The link shows the instance's own hostname and can land on a fake locodeck login page, which turns it into credential phishing for this service. RFC 9700 section 4.11.2 asks the server to take precautions, and with open registration no redirect URI can be trusted. test/oauth.test.mjs:300-331 asserts the redirect, so the suite currently locks this behavior in.
- Fix: before consent, answer these errors with `htmlError` instead of redirecting (optionally with a "Return to <redirect host>" link the user must click). Keep automatic redirects only for outcomes the user chose on the consent screen (approve and deny already go through `redirect_to`). Update the test to expect an HTML 400.

### Medium Priority

M1. Refresh reuse detection and revocation act on the whole (user, client) grant; a legitimate concurrent refresh destroys it (verified)
- Where: worker/oauth.ts:691-695 (a spent refresh token calls `deleteGrant`), 709-714 (claim, then `issueTokens` in a separate round trip), 651-655 and 664-669 (same pattern for codes), 738 (revoking a refresh token deletes the grant), 825-831 (one grant row per user and client, reused by every authorization).
- Scenario 1: a client sends two refreshes with the same token, for example two Claude Code sessions sharing one credential store, or a retry after a lost response. With two concurrent token requests, request 1 marked the token rotated, request 2 saw `rotated_at` and deleted the grant, request 1's token insert then failed on the foreign key and returned 500 ("FOREIGN KEY constraint failed"), and request 2 returned invalid_grant. The user is left with no working token and must consent again.
- Scenario 2: a client ID metadata document URL is shared by every installation of an app, so one user's two devices share one grant. Logging out on device A (revoking its refresh token) also kills device B: B's ping went from 200 to 401 after A revoked.
- Scenario 3: a transient D1 error after the claim UPDATE (code or refresh) leaves the token spent with nothing issued; the client's retry is then treated as a replay and revokes the grant.
- Fix: add an authorization (token family) id to oauth_codes and oauth_tokens, set at approve time and carried through refreshes. Apply replay revocation and refresh-token revocation to that family only, and keep `deleteGrant` for the user's "disconnect app". Allow a short reuse window (30 to 60 seconds) in which a just-rotated refresh token gets invalid_grant without revocation. Put the claim and the issuance in one D1 batch, for example the conditional UPDATE followed by `INSERT ... SELECT ... WHERE EXISTS (SELECT 1 FROM oauth_tokens WHERE id = ? AND rotated_at = ?)`, and check the inserted row count.

M2. Client metadata documents are downloaded in full before the 10 KB cap applies, and body errors escape as 500 (verified)
- Where: worker/oauth.ts:229-240 (the content-length check, then `res.arrayBuffer()` outside the try).
- Scenario: an anonymous `GET /oauth/authorize?client_id=https://attacker.example/x` where the attacker streams a chunked response without content-length. The probe pulled 33,554,432 bytes before rejecting the document as too large. A fast sender can push hundreds of MB inside the 5 second timeout, beyond the 128 MB isolate limit, which evicts the isolate and fails other in-flight requests on it. A body that errors after the headers produced a 500 JSON response with the stack logged, instead of the HTML error page.
- Fix: read `res.body` with a reader, keep at most METADATA_DOC_MAX_BYTES + 1 bytes, call `reader.cancel()` on overflow, and wrap the read in try/catch mapped to `fail("could not be read")`. Optionally require a JSON content type.

M3. The sweep scans whole tables on every anonymous register and authorize call
- Where: worker/oauth.ts:355-374, called at 491 and 587; migrations/0005_oauth.sql has no index on any expires_at, on oauth_clients.created_at, on oauth_grants.client_id or on oauth_requests.client_id.
- Scenario: every unauthenticated POST /oauth/register and GET /oauth/authorize runs five DELETEs that scan oauth_requests, oauth_codes, oauth_tokens, oauth_grants (with NOT IN over all tokens and codes) and oauth_clients. oauth_tokens grows with use: each refresh adds two rows and rotated refresh tokens stay for 30 days, roughly 240 to 720 rows per active grant. With 1,000 active grants each anonymous call reads hundreds of thousands of rows; on the D1 free tier (5 million rows read per day) a handful of calls exhausts the daily quota, and on paid plans it is billing amplification. Together with M4 the cost grows quadratically, since each new registration rescans all earlier ones. Deleting a client also scans oauth_grants and oauth_requests for the cascade, because their client_id columns are not indexed.
- Fix: move the sweep to a Cron Trigger (`scheduled` handler plus `triggers.crons` in wrangler.jsonc) or run it with low probability. Add indexes on `oauth_tokens(expires_at)`, `oauth_codes(expires_at)`, `oauth_requests(expires_at)`, `oauth_clients(created_at)`, `oauth_grants(client_id)` and `oauth_requests(client_id)`. Delete rotated refresh tokens once a newer generation of the same family has been used (one indexed DELETE once M1's family id exists).

M4. Anonymous endpoints accept unbounded writes and trigger outbound fetches (verified for size)
- Where: worker/oauth.ts:445-520 (registration), 267-286 (CIMD upsert), 589-595 (request rows); worker/index.ts has no rate limiting.
- Scenario: one anonymous registration stored 23,943 bytes (10 redirect URIs of up to 2,000 characters plus client_uri and logo_uri), and unused registrations live 30 days. Roughly 20,000 requests fill a free-tier D1 (500 MB) and make every sweep in M3 slower. Each distinct metadata URL an attacker hosts adds a client row, and each authorize with an unknown or stale metadata URL makes the Worker send a GET whose upstream status code is echoed back ("returned HTTP 403"), which is a blind request oracle and reflector.
- Fix: rate limit /oauth/register and /oauth/authorize per IP (Workers Rate Limiting binding or a WAF rule), lower the limits (for example 512 characters per redirect URI and 4 KB of metadata in total), expire never-used registrations after about 24 hours, briefly cache metadata fetch failures, and drop the upstream status code from the error text.

M5. The sweep can delete the client or grant that the current request is about to reference (verified)
- Where: worker/oauth.ts:555, then 587, then 589-595 (authorize loads the client, sweeps, inserts the request); 823-845 (approve claims the request, upserts the grant without touching created_at, inserts the code); sweep conditions at 363-372.
- Scenario: a client row older than 30 days with no current grant (a metadata-document client after its users disconnected, or a DCR client that never completed a flow) is deleted by the sweep inside the authorize call that just loaded it. D1 enforces foreign keys by default, so the request insert fails: the first authorize returned 500 "Internal error" and the second returned "This app is not registered with this locodeck server.". A DCR app keeps its cached client_id and only gets an HTML page it cannot act on. Approve has the same race in a narrower window: a re-approved grant with no live tokens and an old created_at can be swept between the upsert and the code insert.
- Fix: if the sweep stays inline, run it before `loadClient`. Base client expiry on last use (`refreshed_at` for metadata clients, a new `last_used_at` set on authorize and token use for DCR clients) instead of `created_at`, and update the grant's activity timestamp in the approve upsert so the sweep cannot select it.

M6. The client ID metadata document dot-segment guard is bypassable with backslashes or tab characters (verified)
- Where: worker/oauth.ts:201-218 (`isMetadataDocumentClientId` inspects the raw string split on "/").
- Scenario: the client_id `https://docs.example/trusted-org/app/..\..\attacker\client.json` passes because no "/"-separated segment equals "..". The URL parser turns backslashes into slashes and resolves the dot segments, so the server fetches `https://docs.example/attacker/client.json`. The attacker's document repeats the raw client_id, the request is accepted, and GET /v1/oauth/requests/:id reports the misleading client_id. A tab inside a dot segment (`.<TAB>.`) works the same way. On shared hosts (raw.githubusercontent.com, gists, path-style buckets) the displayed identity names another tenant's path, which is the spoof the metadata-document rule against dot segments exists to prevent and falls inside the consent-phishing threat.
- Fix: require canonical input with `const u = new URL(clientId); if (u.href !== clientId) return false;`, which rejects backslashes, tabs, dot segments, default ports and case variants in one check. Keep the hash, credential and path-length checks, and also reject `%2e`, `%2f` and `%5c` in the path.

M7. The CLI bridge leaves requests unanswered on several HTTP failures (verified)
- Where: cli/bin/locodeck.mjs:564 (no timeout), 571 (`await res.text()` outside any try), 585-590 (a non-JSON 2xx body yields no replies), 600-604 (only replies that came back are written), 610 (serial queue).
- Scenario: with fetch stubbed, one ping produced no stdout line when (a) the server answered 200 with HTML (wrong base URL, captive portal or asset fallback), (b) the body failed after the headers (only logged as "unexpected error: socket hang up"), or (c) a batch reply omitted one id (id 2 was never answered). The MCP client waits forever for those ids. There is no request timeout (undici defaults to 300 seconds for headers and for the body), and the serial queue lets one slow tools/call block pings and every later message.
- Fix: in `forward`, wrap fetch and `res.text()` in one try/catch that calls `failAll`; after writing replies, answer every request id without a reply with -32603; write only objects with `jsonrpc: "2.0"`; add `signal: AbortSignal.timeout(...)` (for example 120 seconds); and process messages concurrently (replies are matched by id) or at least stop queuing notifications behind requests.

### Low Priority

L1. The connected-apps list understates live scopes after a narrower re-consent (verified)
- Where: worker/oauth.ts:825-831 (grant scope overwritten on re-consent), 865-879 (the list shows the grant scope).
- Scenario: the user approves "read write translate", later approves "read" for the same app; GET /v1/oauth/grants shows ["read"] while the first refresh token still yields "read write translate".
- Fix: on re-consent revoke or re-scope the grant's earlier tokens, or list the union of the scopes of live tokens (simple once M1's family id exists).

L2. A refresh with a narrower scope narrows the grant for good (verified)
- Where: worker/oauth.ts:700-714 (the new refresh token gets the narrowed scope).
- Scenario: after one refresh with scope=read, a plain refresh returns only "read". RFC 6749 section 6 requires the new refresh token to keep the original scope; only the access token should be narrowed. A client that down-scopes one access token loses write access until the user consents again. test/oauth.test.mjs:394-397 asserts the current behavior.
- Fix: issue the access token with the narrowed scope and the refresh token with `row.scope`.

L3. MCP argument validation accepts unknown names that exist on Object.prototype, and set_translations drops a key named "__proto__" (verified)
- Where: worker/mcp.ts:89 (`props[name]` finds inherited members such as constructor or toString), 429 (`data[item.key] = item.text` on a plain object).
- Scenario: arguments `{constructor: 1, toString: 2}` pass validation instead of failing with "Unknown argument"; an item whose key is "__proto__" is silently lost (2 items produced 1 entry). No security impact found, because tools only read known arguments.
- Fix: use `Object.hasOwn(props, name)` and build `data` with `Object.create(null)` or a Map.

L4. A write-scoped connected app can switch on automatic machine translation
- Where: worker/mcp.ts:307-321 (update_project needs write), worker/routes/projects.ts:79-81.
- Scenario: the translate scope gates Workers AI spend (worker/routes/catalog.ts:520), but a write-only token can set auto_mt to true, after which base-language edits made by the user's own sessions consume AI. Product decision; consider requiring "translate" to enable auto_mt.

L5. Actions of connected apps are recorded as the user
- Where: worker/core.ts:141-145 (`actorLabel`).
- Scenario: history and webhooks cannot tell an agent's edit from the user's own, which weakens incident review after a phished consent. Consider recording the OAuth client (for example an actor type "oauth_app" with the client id).

L6. The registered redirect URI's query is re-serialized (verified)
- Where: worker/oauth.ts:538-542.
- Scenario: the registered `https://app.example/cb?x=a%20b&y=c'd` comes back as `https://app.example/cb?x=a+b&y=c%27d&code=...`. Clients that compare their callback URL strictly can fail.
- Fix: append the parameters to the raw string instead of rebuilding the query through `URL.searchParams`.

L7. Loopback matching ignores fragment and userinfo (verified)
- Where: worker/oauth.ts:135-157.
- Scenario: `http://127.0.0.1:5555/cb#frag` and `http://user:pw@127.0.0.1:5555/cb` are accepted against a registered `http://127.0.0.1/cb`. Harmless because the target is loopback, but inconsistent with the no-fragment rule.
- Fix: run `validRedirectUri` on the requested value and reject a username or password before matching.

L8. Display strings for the consent screen are only partly sanitized
- Where: worker/oauth.ts:174-179 (`cleanName` strips C0 and DEL only); 488-489 and 260-261 (attacker-chosen client_uri and logo_uri).
- Scenario: bidi overrides (U+202E, U+2066 to U+2069), zero-width and C1 characters survive and help spoof app names; a logo URL acts as a tracking pixel when the victim opens the consent page.
- Fix: strip `/[\p{Cc}\p{Cf}]/gu`, and do not load logos of unverified clients (or proxy them).

L9. last_used_at updates are fire-and-forget
- Where: worker/oauth.ts:762-765 (same pattern as the existing `resolveActor`).
- Scenario: the promise is not passed to `waitUntil`, so the runtime may cancel it after the response is sent and the connected-apps list shows stale activity. Pass it to `c.executionCtx.waitUntil`.

### Informational
- I1. The consent screen does not exist yet. public/js/app.js:19 routes /authorize/:id to view("authorize"), but public/js/views/authorize.js is missing, so the browser flow cannot complete. All consent safety rests on that view: it should show the redirect host prominently, mark DCR clients as unverified, show the metadata-document host (after M6 is fixed), escape every field, avoid untrusted logos, and make deny as easy as approve. Review it when it lands.
- I2. No type checker or linter is configured (no tsconfig, no TypeScript or ESLint dependency); wrangler's esbuild strips types without checking them. All reviewed files parse under Node's TypeScript transform.

## Edge Cases Found by Scout
- Authorize without response_type for a self-registered client: immediate 302 to the attacker's URL (H1).
- Two concurrent refreshes with one token: one 500 (foreign key), one invalid_grant, grant deleted (M1).
- Revoking one installation's refresh token logs out every installation of the same client for that user (M1).
- Chunked metadata document without content-length: 32 MiB buffered before rejection; body error after headers gives 500 JSON (M2).
- Client older than 30 days without a grant: first authorize 500, then "not registered" (M5).
- Backslash and tab dot segments in a metadata client_id: accepted, different document fetched (M6).
- Bridge: HTML 200, body error and partial batch replies leave ids unanswered (M7).
- Re-consent with a narrower scope and refresh narrowing (L1, L2); prototype-named arguments and the "__proto__" key (L3); query re-encoding and loopback fragment or userinfo (L6, L7).

## Non-issues checked and ruled out
- OAuth tokens on /v1: `resolveActor` (worker/auth.ts:64-97) resolves only ldk_pat_ and ldk_prj_; access, refresh, code and client-secret strings all resolve to null. The suite confirms 401 on /v1/me and /v1/oauth/grants.
- internalActors: only `call()` (worker/mcp.ts:205-206) registers Requests, and only ones it builds; Hono's `c.req.raw` is that same object; internal paths always start with /v1/projects, and the `/v1/*` catch-all stops them before ASSETS. Network Requests are never WeakMap keys, and method, headers and body are fixed by each tool.
- Path traversal through `seg()`: encodeURIComponent encodes "/", "?", "#", backslash and "%", so no value can form a literal or percent-encoded dot segment; ".", ".." and "" are refused; Hono's getPath uses decodeURI, which keeps %2F, %3F and %23 encoded, so a value stays inside one route segment. Every probe variant (for example `a/../../api-keys`, `%2e%2e`, `..%2f`, `p/keys`) returned "not found".
- Query injection: parameter names are fixed and values go through `URLSearchParams.set`.
- Cross-tenant access: `getProjectForActor` (worker/core.ts:10-22) checks owner_id for user actors and the project id for API keys; `projectPath` pins API keys to their own project.
- Scope mapping: each tool's declared scope equals or exceeds its route's check; read tools call only read routes; project create and update are userOnly and now also check write at the route; machine_translate checks translate at the route; tools/call only finds tools from `visibleTools`, so a hidden tool is reported as unknown.
- Code and token binding: codes are bound to the client (through the grant join), redirect_uri (when sent), PKCE S256 with a format check, the resource and a 5 minute expiry; single use relies on `UPDATE ... WHERE used_at IS NULL` with a change check; refresh lookups filter kind 'refresh' and MCP lookups kind 'access'; `resolveMcpActor` checks the resource equals `${origin}/mcp` and the expiry.
- Another client or user: a code or refresh token presented with another client_id fails; grants are created only for the signed-in session; confidential client secrets are compared as SHA-256 digests in constant time.
- Error order at /oauth/authorize: client lookup and redirect_uri matching run before any redirect, and failures there return HTML 400.
- Redirect URI schemes: blocked schemes are checked on the parsed protocol, so case changes, leading whitespace and embedded tabs cannot slip javascript: through; plain http is loopback only; other matches are exact.
- Redirect-based SSRF: metadata fetches use redirect "manual" and require status 200; production Workers cannot reach private address space; plain http on loopback is allowed only when the instance itself runs on loopback.
- Clickjacking of the consent screen: assets are served before the Worker (no run_worker_first), so public/_headers applies X-Frame-Options DENY and frame-ancestors 'none' to the dashboard; `htmlError` sets its own CSP.
- CSRF and CORS: there are no cookies; approve, deny and connected-app management need a PAT in the Authorization header (`requireSessionUser`), so CORS `*` on `/mcp` and `/oauth/*` exposes nothing ambient. The MCP rule to validate Origin targets DNS rebinding of local servers and adds nothing for a public bearer-only endpoint.
- JSON-RPC handling: non-object messages, a wrong jsonrpc value, missing or null ids, non-object params, unknown methods and unparsable bodies get proper errors; unexpected exceptions map to -32603 "Internal error" without details (stack only in logs); batches are limited to 50 messages and to protocol 2025-03-26.
- Login return: `safeNext` (public/js/router.js:74-78) only allows in-app hash routes, so returning to /#/authorize/<id> after sign-in cannot be turned into an open redirect.
- CLI stdout: the bridge writes only JSON lines; logs, missing credentials and fatal errors go to stderr; 4xx, 5xx and network failures are answered for every request (verified).
- cli-dist: the origin is embedded with JSON.stringify in the CLI and checked against a strict pattern before it enters the shell and PowerShell scripts; it comes from the routed hostname.
- Session-only routes: token and API key management, logout, project deletion, consent and connected-app routes reject delegated actors through `requireSessionUser`.

## Recommended Actions
1. Fix H1 (no pre-consent error redirects) and update its test.
2. Fix M1: token families, a short reuse window, claim and issuance in one batch.
3. Fix M2: bounded streaming read with error handling.
4. Fix M3 and M4 together: scheduled sweep, indexes, rate limits and tighter size limits.
5. Fix M5: sweep before loading the client and expire clients by last use.
6. Fix M6: require the canonical URL form for metadata client IDs.
7. Fix M7: answer every request id, add a timeout, stop serializing.
8. Address L1 to L9 as convenient, and add regression tests for each verified case above (the harness probes can be ported to the suite).

## Metrics
- Tests: 72 of 72 passed (`ak host gate -- npm test`).
- Type coverage: not measured; no type checker is configured.
- Linting issues: not measured; no linter is configured.
- Test coverage: no coverage tooling; the new suites cover happy paths and main rejections, and none of the cases above.

## Unresolved Questions
1. Is the redirect on authorize errors (H1) a deliberate choice? The test title "trusted ones go back to the app" suggests a notion of trusted clients, but with open registration every client is untrusted.
2. Should a write-scoped connected app be able to enable auto_mt (L4)?
3. Is the 30-day expiry of never-granted registrations intended, given that apps cache their client_id and afterwards only see an HTML error (M5)?
4. Is a Cron Trigger acceptable for the sweep (M3)? It needs a `triggers.crons` entry in wrangler.jsonc.
