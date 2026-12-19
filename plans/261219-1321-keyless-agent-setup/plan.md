# Keyless agent setup: sign in by approving in the browser

Status: implemented on branch `claude/peaceful-gauss-waai4l` for a new pull request, waiting for the user's review. Not deployed: the user reviews screenshots and test results first, as for every change so far.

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
