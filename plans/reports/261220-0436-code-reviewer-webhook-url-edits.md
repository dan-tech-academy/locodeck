# Code review: normalized webhook URLs, partial webhook updates and the CLI's sign-in message

Scope: `git diff a08a85c 216766d` (four commits, merged as c05397d), against the major finding in `plans/reports/261220-0411-code-reviewer-team-seats-fixes-2.md` and the fixer's report `plans/reports/261220-0413-fullstack-developer-webhook-url-edits.md`.

## Outcome

0 blocker, 0 major, 1 minor, 2 nit.

The bypass the major finding described is closed for every webhook that was stored after this change, on every path that writes a webhook: the dashboard's Edit dialog, a stale list, the Active switch, REST callers with a session or a project API key. MCP has no webhook tool and the CLI cannot PATCH a webhook. I reproduced the stale-list case and the project-API-key case against a billing-off server, and both now keep the member as creator and deliver nothing after the member's removal.

What is left concerns rows stored before this change. The minor finding: a URL stored in a form the parser would rewrite, such as a host with no path, counts as a new URL even when the caller sends it back exactly as the API lists it. The two nits are an error message for URLs that grow when encoded, and the CLI's sign-in errors losing the exact command to run again.

## Findings, most severe first

### 1. Minor: on a webhook stored before this change, sending its URL back as listed makes the sender its creator

Files:
- `worker/webhooks.ts:276-281`: the CASE compares the normalized URL that was sent with the stored string as it is.
- `worker/webhooks.ts:268-271`: the comment says "sending the URL it has leaves its creator as it is". For these rows that is not true.

Rows written before this change keep the string exactly as it was sent. The dashboard trimmed it but did not normalize it, so for example `https://hooks.example.com`, with no path, is stored as typed. Migration 0010 is not on `origin/main`, so every webhook in production is such a row, with `created_by` NULL.

I reproduced this on a billing-off server (scratch test, scenario 2). I set a webhook's stored URL to `http://127.0.0.1:<port>` with no slash and `created_by` NULL, as such a row would be. Then:

1. The owner's list shows `url: "http://127.0.0.1:<port>"`, `created_by: null`.
2. A member PATCHes `{ url: <that exact string>, events: [...] }`, which is what a script or client sends when it writes back the object it read.
3. The URL becomes `http://127.0.0.1:<port>/`, and `created_by` becomes the member.
4. The owner removes the member. The webhook is listed `paused: true`, and the next `key.created` reaches nobody.

Effect: the owner's own integration goes on hold because a member echoed the URL while changing events. Nothing is redirected, and a hostile member could already get this by deleting the webhook, so this is not a security issue. But the member did not mean to point the webhook anywhere, and that contradicts the rule that changing only events leaves the creator alone. The dashboard is not affected: its Edit dialog compares the field with the URL it loaded and sends `{ events }`. The fixer's report notes this case and leaves it. The new evidence is the end-to-end effect on the owner's webhook and the comment that now misstates the behaviour.

Fix, either of:
- Compare against the normalized form of the stored URL too, without reintroducing the read-then-write race. Read `url` in the SELECT, bind it as `?6`, bind `new URL(row.url).href` as `?7` (skip if it does not parse), and use `CASE WHEN ?1 IS NOT NULL AND ?1 <> url AND NOT (url = ?6 AND ?1 = ?7) THEN ?4 ELSE created_by END`. If another request changed the URL after the SELECT, `url = ?6` fails and the plain comparison applies.
- Or normalize stored URLs once before the team release, with a script that reads each row, computes `href` in JS, and writes it back. The list then also shows what is delivered to.

If neither is done, fix the comment at lines 268-271 and add "for a webhook stored before URLs were normalized, any url sent counts as new" to the PATCH description in `worker/openapi.ts:4072-4079`.

### 2. Nit: a URL under 1000 characters can now be refused as "Field too long: url (max 1000)"

File: `worker/webhooks.ts:178-179`. The new check measures `u.href`, after percent-encoding. A raw URL of 223 characters (a path of 200 `é`) is now refused on both POST and PATCH with "Field too long: url (max 1000)" (scratch test, scenario 3). Before this change it was accepted and stored raw.

Bounding the stored form is reasonable. But the message names a limit the client already met, and the OpenAPI `maxLength: 1000` (`worker/openapi.ts:1558`, `:1597`) describes the raw string, so a client cannot predict the refusal.

Fix: use a message such as "url is longer than 1000 characters once encoded", and add one sentence to the url description saying that the limit applies to the normalized form.

### 3. Nit: the CLI's sign-in errors lost the exact command to run again

Files: `cli/bin/locodeck.mjs:456-459` and `:527-530`; `worker/device.ts:159-160` and `:191`.

The exit code (1) and `code: "access_denied"` are unchanged on both paths, and the saved request is dropped. Only the text changed:

- Saved-request path, denied: it used to end with "run `locodeck login --project <p> [--base-url ..] [--replace]` to ask again". It now prints the server's "The project's owner or one of its members denied this sign-in request", which gives no next step.
- Both paths, approver gone: the server's message suggests "`locodeck login --project <slug>`", with a literal placeholder and no `--base-url` or `--replace`. Suppose a machine that signed in with `--base-url` and no linked repository follows it as written. It then asks the default instance instead of its own. The CLI's `again` string has the right flags.

Fix: print the server's message, then the CLI's own next step, for example `${noKeyReason(res, denied)}. Run \`${again}\` to ask again.` Or keep the CLI's own command and drop the command from `APPROVER_GONE_MESSAGE`.

## Checked and found correct

The bypass, path by path:
- Dashboard Edit dialog (`public/js/views/settings.js:41-43`, `:311`). The `type="url"` field strips only newlines and leading and trailing ASCII whitespace. A normalized `href` contains neither: the parser percent-encodes spaces and every non-ASCII code point, and drops tabs and newlines. So an untouched field always equals `hook.url`, and the dialog sends `{ events }`.
- Stale list: the member points the webhook at X, the owner's list loads, then the member points it at Y. The body the dialog builds through `webhookPatch` is `{ events }`, the server keeps Y and the member as creator, and nothing is delivered after the member's removal (scratch test, scenario 5).
- Active switch (`settings.js:502`): sends only `{ active }`. The server binds NULL for url, so the CASE leaves `created_by` alone.
- Project API keys: an owner's key that sends the member's URL back with a leading space and new events leaves the member as creator (scratch test, scenario 6).
- MCP has no webhook tool (`worker/mcp.ts` tool list). The CLI's `webhooks` command has no PATCH. The only `INSERT INTO webhooks` and `UPDATE webhooks` are in `worker/webhooks.ts`.
- The invariant holds the other way too: the stored URL cannot change without `created_by` becoming the editor. COALESCE writes `?1` only when it is not NULL, and the CASE fires on exactly the same condition, against the old row, because SQLite evaluates SET expressions on the row before the update.

Normalization:
- `checkUrl` runs the private and link-local checks on `u.hostname` from the same parse whose `href` is stored. Re-parsing `href` gives the same host. I checked this in Node for `0x7f.1`, `0177.0.0.1`, `127.1`, `0`, `169.254.169.254.` (trailing dot), full-width and circled digits, backslashes, embedded tab and newline, IDN, default ports and dot segments. All are idempotent, and the dotted forms are checked after the parser rewrote them to `127.0.0.1`, `169.254.169.254` and so on. So normalization opens no bypass.
- Delivery: `fetch` parses the stored string with the same URL standard (compatibility date 2026-12-04), so delivering to `href` hits the same target the raw string did.
- A URL with credentials and a fragment, sent with spaces inside: stored and listed as `http://user:pa%20ss@127.0.0.1:<port>/cred%20path?q=a%20b#frag%20x`. The test ping got 200, and the receiver saw path `/cred%20path?q=a%20b`, no fragment and no Authorization header, the same as the raw string would give. Storing credentials in a listed URL is how it was before.

Partial PATCH, run against the server. Each result matches `a08a85c` read line by line:
- `{}`, `{url: ""}`, `{url: null}`, `{url: 5}` and an unparseable body: 200, nothing changes.
- `{events: []}` and `{events: ""}` give 400 "events must be a non-empty list". `{events: null}` gives 400 "Missing or invalid field: events".
- `{url: "   "}`: 400 "Invalid webhook url".
- `{active: null}` pauses the webhook, and `{active: "false"}` turns it on. This is unchanged from before, since `null` is not `undefined`. It may surprise a client now that the docs say an omitted field keeps its value, but it is not a regression.
- 404 still comes before any validation error.
- An omitted url is no longer checked again. The old route ran `checkUrl` on the stored URL on every PATCH. `git log -S` shows that the private and link-local checks have existed since webhooks were added (c2171e9), so no stored row fails them, and delivery never checked again anyway.

CLI:
- `noKeyReason` reads `res.body?.error?.message` from the parsed body. `collectDeviceKey` returns null on a non-JSON 403, such as a proxy page, and the old text is then used.
- Both paths still clear the pending request before `die(..., 1, ..., { code: "access_denied" })`.
- Printing a server message matches `apiErrorMessage`, which the CLI already uses for every other error.

Tests:
- `test/team.test.mjs`, the new test: 19 of 19 pass in the suite. The test covers creation with spaces and capitals, a member's leading space, the owner's five bodies, and delivery before and after removal. On the old route, the trimmed-URL body would make the owner the creator, so the test would catch the original bug if it got that far. It stops earlier, at the normalization assertion. It does not exercise rows stored before normalization (finding 1).
- `test/dashboard.test.mjs`, the new test: passes. It proves `webhookPatch` and not the dialog's call to it. The harness has no DOM, and the report says so. The name says "the Edit dialog", which claims slightly more than the test checks.
- `test/cli.test.mjs`: the setup test and the two changed tests pass. The new test fails on the old CLI because of its `assert.match` on the message, and it checks exit 1, `access_denied`, the dropped request and that no key was saved.

How I ran it:
- One billing-off `wrangler dev` on port 8891, with its D1 state in the scratchpad.
- Through `ak host gate`, I ran `test/team.test.mjs`, a scratch test and three CLI tests selected by name. I ran the dashboard test alone without a server.
- The scratch files are `/tmp/claude-0/s/604457144160/scratchpad/review-team-4/repro.test.mjs`, `/tmp/claude-0/s/604457144160/scratchpad/review-team-4/run-review.mjs` and `/tmp/claude-0/s/604457144160/scratchpad/review-team-4/norm.mjs`. The log is `/tmp/claude-0/s/604457144160/scratchpad/review-team-4/run.log`.
- The server is stopped and its state folder is deleted. Nothing was written to the repository's `.wrangler`, and the repository is unchanged apart from this report.

Outside this diff, not counted: `isPrivateHost` (`worker/webhooks.ts:143-154`) does not catch IPv4-mapped IPv6 such as `http://[::ffff:127.0.0.1]/`, which parses to host `[::ffff:7f00:1]`, nor IPv6 ULA or link-local addresses. The code is the same before and after this change, and normalization does not cause it.

## Unresolved questions

1. Finding 1: is it acceptable that rows stored before this change behave differently until someone changes their URL? If yes, only the comment and the OpenAPI text need changing. If not, choose between the comparison with the stored URL's normalized form and a one-off normalization before the team release.
