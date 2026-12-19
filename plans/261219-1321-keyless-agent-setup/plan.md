# Keyless agent setup: sign in by approving in the browser

Status: merged into main with PR #8 (122cc1f) and deployed to production on 2026-12-19 at the user's request, after they reviewed the screenshots and test results, as Worker version `a700c4b3-f6b8-4f79-a9bc-5861eb4e8494`. The four points of the automated review of PR #8 are fixed in a follow-up (Follow-ups), merged into main with PR #9 (f991db8) and deployed to production on 2026-12-19 at the user's request as Worker version `61210e7c-6038-424e-90bd-0a617fc044f9`. The three points of the automated review of PR #9 are fixed on main, committed there directly at the user's request (Review of the follow-up, 61a4697), and deployed to production on 2026-12-19 at the user's request as Worker version `b5d21b83-2b26-49f1-a3a2-49da39dbd5c1`.

## Outcome

The "Set up with your AI agent" prompt holds no secret. It names only the instance and the project. The agent runs `locodeck login --project <slug>`, which prints a link with a short code; the project's owner opens it in any signed-in browser, checks that the code matches and approves; `locodeck login --project <slug> --wait` then receives a new project API key and saves it in `~/.locodeck/config.json`. The key never appears in the prompt, the chat, the terminal output or the repository. The MCP server the prompt configures (`locodeck mcp`) uses the saved key, so one approval covers both.

## Decisions

- The user asked for this on 2026-12-19 ("Làm luôn") after this flow was proposed: a request the owner approves, like `gh auth login`, in a new pull request, deployed only after their review.
- The flow follows the shape of the OAuth device authorization grant (RFC 8628) without claiming conformance: `POST /v1/auth/device` starts a request, `POST /v1/auth/device/token` collects the key, and the dashboard page `#/device?code=XXXX-XXXX` shows the request to a signed-in user.
- What the agent gets is a project API key with the read and write scopes, never translate (machine translation costs money), and only for the project it named. Only the project's owner can approve or deny, from a signed-in session; a connected app or a project key cannot.
- A request lasts 15 minutes (the proposal to the user said 10; 15 leaves time to sign in on another device first). An approval extends that to at least 5 minutes from the approval, so the agent has time to collect the key. The key is created when the agent collects it, once: the database holds only a hash of the secret device code and of the key.
- Starting a request does not tell whether the project exists: any well-formed slug is accepted, and the approval page tells the signed-in user whether their account owns it.
- Polling only reads, so an abandoned or hostile client cannot make the instance write; the general API allowance bounds it. Starting a request writes one row and counts against the sign-in limit of its client address (2 units, so 5 requests a minute), and pauses with sign-ups when the instance's daily write budget is used up.
- The code is 8 letters from BCDFGHJKLMNPQRSTVWXZ (no vowels, so no words, and no look-alike digits), shown as XXXX-XXXX and typed in any case, with or without the hyphen. Looking a code up, approving and denying count 1 unit each against a per-user allowance of the sign-in limiter, so codes cannot be guessed at speed.

## Work

| Area | Change |
|---|---|
| Database | `migrations/0008_device_logins.sql`: one table, removed hourly by the scheduled cleanup once expired, and with the project it names |
| Worker | `worker/device.ts`: start, collect, look up, approve, deny; OpenAPI entries; cleanup in `scheduled()`; project deletion removes its requests |
| CLI | `locodeck login --project <slug>` without a credential starts a request, prints the link and the code and saves the pending request; `--wait` waits for the decision and saves the key without printing it; a second run reuses a request that is still pending |
| Dashboard | `#/device` page (enter or confirm the code, see who asks for what, approve or deny); the setup card builds the prompt without creating a key |
| Prompt | step 2 becomes the browser approval; nothing in the prompt is secret |
| Docs | README (CLI sign-in, agent setup), API description |
| CLI config | `saveConfig` narrows an existing `~/.locodeck/config.json` to mode 0600 before writing keys into it; the mode given to `writeFileSync` only applies to a new file |

## Acceptance

1. The prompt contains no `ldk_` value, and every command in it runs as written (the CLI tests run the prompt's own lines).
2. A request can be approved or denied once, only by the owner of the project it names, before it expires; the key is handed out once.
3. The CLI never prints the key, also not with `--json`; the config file stays mode 0600.
4. The whole test suite passes; the openapi test sees every new route documented.
5. Screenshots of the approval page and the keyless setup card are sent to the user.

## Verification

- `npm test`: 147 tests pass (122, then 21 in the limits suite, then 4 in the writes suite), including the new `device` suite, the CLI tests that run the prompt's own commands with an approval in between, and the OpenAPI drift check.
- The Worker bundles with esbuild.
- A browser run against `wrangler dev --local` (23 checks): the card shows the prompt without creating a key, the CLI installed from the instance prints the link and the code, `GET /device` opens the approval page with focus on the title, approval lets `--wait` save a key that no output shows (config mode 0600, key named after the machine), the card sees the pushed keys, and the used, typed, malformed, denied, other-account, signed-out, dark and phone states render without console errors or sideways scrolling.

## Rollout (after the user's go-ahead)

Back up the database (Time Travel bookmark and an export), apply migration 0008 to the remote database, then deploy the Worker with the new dashboard files. The old setup prompts keep working: `login --api-key` is unchanged.

## Deployment (2026-12-19)

- Restore point before any change: Time Travel bookmark `00000015-00000000-00005146-4118c05861654ebdded6bc2475aba65e` (`wrangler d1 time-travel restore locodeck --bookmark=<bookmark>`), and a SQL export kept outside the repository.
- Remote D1: migration 0008 applied; `device_logins` and its two indexes exist.
- Worker: version `a700c4b3-f6b8-4f79-a9bc-5861eb4e8494` from main 122cc1f. It replaced `1abba45c-3585-4361-ad89-11d37b41107e` (`wrangler rollback <version-id>`). The five dashboard files that changed (`public/css/views.css`, `public/js/app.js`, `public/js/snippets.js`, `public/js/views/agent-setup.js` and the new `public/js/views/device.js`) were uploaded through the Cloudflare API first, as for the earlier deployments, and the temporary staging object was deleted afterwards.
- Checked on production without an account: `/v1/health`; `GET /device` sends the browser to the approval page, with and without a code; the five files are served byte for byte as in main; the OpenAPI document lists the five device routes; starting a request with a malformed slug answers 400, collecting with an unknown device code answers 410 (so the new table is queried), and looking a code up without a session answers 401; the served CLI defaults to the production origin and offers `login --project`; the approval page, opened signed out, asks to log in and logs no errors.
- Not checked on production: a whole approval, which needs an account there and leaves a key in a project.

## Follow-ups

The automated review of PR #8 raised four points. Each was checked against the code, and the first three were reproduced against a local instance. None exposes a key or lets anyone else into a project. The user asked on 2026-12-19 to fix all four in a new pull request; each fix comes with a test that fails on the old code.

1. A saved key that may only read counted as working: `login --project` asked nobody, the setup prompt then stopped at `languages add` or `push` with 403, and running the login again changed nothing.
   Fixed: `GET /v1/projects/:slug` returns `access.scopes`, what the credential that asks may do in the project (all three scopes for a signed-in user, the key's own, or a connected app's). `login --project` keeps a saved key only when it may read and write, and otherwise asks for approval; the approved key replaces it. An instance without `access` keeps the old behaviour.
2. The CLI dropped a saved request once the deadline it saved at the start had passed, without asking the instance. An approval moves the instance's deadline to at least 5 minutes after it, so an approval in the last minutes, collected after the 15 minutes, started a second request for the owner to approve.
   Fixed: the CLI asks the instance about a saved request every time (410 when it is really over) and takes the deadline from the answer, which also covers a clock that differs from the server's.
3. Collecting an approved key has no credentials, so its rows (5, measured) counted for the instance only, while a key the owner creates in the dashboard (4 rows) counts for both.
   Fixed: the collect route adds the project's owner to the request's write meter before it creates the key; the instance still counts the rows once.
4. The CLI sent passwords, tokens and keys to any `http://` instance, and the browser sign-in followed the same pattern. Production answers plain HTTP without redirecting, though browsers only open `*.dev` over HTTPS, so the setup prompt the dashboard builds always names an `https://` instance.
   Fixed: the CLI refuses an `http://` instance other than `localhost`, `127.0.0.1` or `[::1]` with exit code 2 (`insecure_base_url`) before anything is sent, for every command and the MCP bridge. There is no override. `logout` still asks the instance that issued a saved login to revoke it, since that only takes access away.

| Point | Test |
|---|---|
| 1 | `test/api.test.mjs` (`access` for a session, a read-only key and a full key); `test/cli.test.mjs` (a saved read-only key is replaced after an approval, then kept) |
| 2 | `test/cli.test.mjs` (an approved request is collected after the saved deadline) |
| 3 | `test/limits.test.mjs` (the owner's and the instance's totals grow by the same rows) |
| 4 | `test/cli.test.mjs` (password, token, key, browser sign-in, `whoami`, the environment and the MCP bridge are refused; `http://localhost` works) |

Verification of the follow-up:

- `npm test`: 151 tests pass (125, then 22 in the limits suite, then 4 in the writes suite).
- With the old `worker/` and `cli/` and the new tests, the six new or extended tests fail, for the reasons above, and pass with the fix.
- The Worker bundles with esbuild.
- Deployment needs no migration: the Worker and the served CLI change, the dashboard files do not.

## Deployment of the follow-up (2026-12-19)

- Restore point before the change: Time Travel bookmark `00000017-00000000-00005146-1f599e46af0f19ebc04031d4e226fb49`, and a SQL export kept outside the repository. No migration was applied and the database was not written.
- Worker: version `61210e7c-6038-424e-90bd-0a617fc044f9` from main f991db8. It replaced `a700c4b3-f6b8-4f79-a9bc-5861eb4e8494` (`wrangler rollback <version-id>`). No dashboard file changed, so wrangler had no assets to upload.
- Checked on production without an account: `/v1/health`; the served CLI defaults to the production origin and matches main's CLI apart from that line; the OpenAPI document has `ProjectAccess`, and `Project` requires `access`; reading a project without credentials answers 401; collecting with an unknown device code answers 410, so the query that now reads the project's owner runs; `install.sh`, the dashboard and `/device` answer as before; the served CLI, pointed at the production origin over `http://`, stops with `insecure_base_url` (exit code 2) for `login --project` and for a password login, and saves and sends nothing.
- Not checked on production: `access.scopes` with real credentials, and the owner's count when a key is collected. Both need an account there.

## Review of the follow-up

The automated review of PR #9 raised three points. Each was checked against the code, and the second was reproduced with local stand-in servers. None exposes a key. On 2026-12-19 the user asked to fix them directly on main, without a pull request.

1. Approving in the browser could take machine translation away. A saved key that may translate but not both read and write, such as `read,translate`, was replaced by the approved key, which may only read and write (machine translation costs money, see Decisions), so `locodeck translate` answered 403 on that machine afterwards.
   Fixed: `login --project` keeps such a key and exits with code 2 (`replace_required`), naming both ways on: `--replace` to replace it anyway, or a key with all three scopes created in the dashboard and saved with `login --api-key`. The commands it prints next carry `--replace`, and an approved request waits for a run that says it.
2. Redirects went around the HTTPS check. The CLI checked the address it was given, but fetch followed redirects: a 307 from an allowed address (HTTPS, or HTTP on this machine) to plain HTTP on another host sent the request body there again, a password included. The `Authorization` header did not follow, since fetch drops it on a redirect to another origin.
   Fixed: the CLI follows no redirect, in every request, the MCP bridge and `logout`. A redirect ends the command with code 2 (`redirected`) and names its target without the query string, with a `--base-url` hint when the target is HTTPS or on this machine; the bridge gives the client the same message.
3. `logout` sent a saved token over plain HTTP. That stays as it was, on purpose: such a login was saved by an older CLI, so its token had already crossed the network at every use, and this request only revokes it. What was wrong is that `logout` said "logged out" even when the instance never confirmed the revoke.
   Fixed: when the instance does not confirm (an error, a redirect or no answer; a 401 counts as confirmed, since the instance no longer knows the token), `logout` still removes the login from the machine, warns that it should be revoked in the dashboard and names the page, and its JSON output says `revoked: false` with the `warning`.

| Point | Test (`test/cli.test.mjs`) |
|---|---|
| 1 | a saved `read,translate` key is kept and no request starts without `--replace`; an approved request waits for `--replace`; with it the key is replaced |
| 2 | a password login, a project key, a browser sign-in, the MCP bridge and `logout` each meet a redirect, and nothing reaches its target; the query string is not shown |
| 3 | `logout` against the instance (revoked, then unknown to it), a server answering 500, and an address nothing listens on |

Verification:

- With the old CLI and the new tests, the three new tests fail (exit code 0 instead of 2, exit code 1 after following the redirect instead of 2, and no `revoked` field), and they pass with the fix.
- `npm test`: 154 tests pass (128, then 22 in the limits suite, then 4 in the writes suite).
- The Worker bundles with esbuild. Only the CLI changes, which the Worker serves at `/cli/locodeck.mjs`, so deploying the fixes means deploying the Worker: no migration, no dashboard file.

## Deployment of the review fixes (2026-12-19)

- Restore point before the change: Time Travel bookmark `00000018-00000000-00005146-1e79766355deeb5bd37425f1cdc13e0b`, and a SQL export kept outside the repository. No migration was applied and the database was not written.
- Worker: version `b5d21b83-2b26-49f1-a3a2-49da39dbd5c1` from main 61a4697. It replaced `61210e7c-6038-424e-90bd-0a617fc044f9` (`wrangler rollback <version-id>`). No dashboard file changed, so wrangler had no assets to upload.
- Checked on production without an account: `/v1/health`; the served CLI is byte for byte main's (its default instance is production already); the dashboard, `install.sh`, `/device` and the OpenAPI document answer as before. The served CLI, run against production: a redirect from `/device` stops it with `redirected` (exit code 2), naming the target; `logout` with a token production does not know reports `revoked: true` (401) and empties the config; plain HTTP is still refused with `insecure_base_url`; `--replace` without `--project` exits with code 2.
- Not checked on production: `replace_required`, which needs an account and a saved key that may translate, and the `logout` warning, which needs an instance that fails to confirm. Both are covered by the tests above.
