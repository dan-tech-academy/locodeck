# Code review: legacy webhook URLs, the encoded-length message and the CLI's re-run hint

Scope: `git diff 9713028 fcf2905 -- worker cli test` (commits 37de96c, b1e475f, 670f78e and fcf2905), checked against the three findings in `plans/reports/261220-0436-code-reviewer-webhook-url-edits.md` and the fixer's report `plans/reports/261220-0451-fullstack-developer-legacy-webhook-urls.md`. Plan and report files are out of scope.

## Outcome

0 blocker, 0 major, 0 minor, 2 nit.

All three claims hold.

1. The new CASE keeps the creator only while the row still holds the URL the SELECT read, and only when the URL sent is that URL's normalized form. It cannot keep the old creator while the webhook's address changes. That holds when the row changed between the SELECT and the UPDATE, and for a stored URL that does not parse. I ran the exact UPDATE from `worker/webhooks.ts` on SQLite in 12 scenarios, and against three mutants. Each part of the condition is needed.
2. A URL within 1000 characters that grows past that once encoded gets "Field too long: url (max 1000 characters once encoded)" on POST and on PATCH. A raw URL over 1000 characters keeps the old message.
3. Both 403 paths end with the CLI's own command, including `--base-url` and `--replace` when they apply. No repo test reaches the `--wait` path, so I checked it with a scratch test.

The two nits:
- The approver-gone message still includes the server's placeholder command before the CLI's correct one.
- The `--wait` branch changed in fcf2905 has no test.

The team, api and cli suites each pass when run alone: 20, 45 and 34 tests.

## Findings

### 1. Nit: when the approver has lost access, the CLI prints two commands, and the first is wrong for this machine

Files:
- `cli/bin/locodeck.mjs:458-460` and `:529-530` add the CLI's command to the end of the server's message.
- `worker/device.ts:159-160`: `APPROVER_GONE_MESSAGE` already contains "Start a new one with `locodeck login --project <slug>` and ask ...".
- `test/cli.test.mjs:877-881` checks only how the message starts and ends.

This is the message from the `--wait` path in my scratch test (base URL `http://127.0.0.1:8911`, `--replace` given):

```
The person who approved this sign-in request no longer has access to the project, so it gives no key. Start a new one with `locodeck login --project <slug>` and ask the project's owner or one of its members to approve it; run `locodeck login --project rv5-waitgone-618192 --base-url http://127.0.0.1:8911 --replace` to ask again
```

The saved-request path builds the same text. The correct command is now there, so the earlier nit is mostly addressed. But the first command still has a placeholder and no `--base-url` or `--replace`. On a machine that signed in with `--base-url` and has no linked repository, someone who follows the first command asks the default instance. The earlier review offered "the server's message, then the CLI's next step" as an acceptable fix, so this is how that option renders, not a new defect.

Fix, one of:
- End the server's message without a command, in `worker/device.ts:160` and in the OpenAPI example at `worker/openapi.ts:2545`. For example: "...so it gives no key. Ask the project's owner or one of its members to approve a new sign-in request." Each client then adds its own next step, as the CLI now does. Third-party clients lose the generic hint, which is the trade-off.
- Leave it and accept the duplicate.

### 2. Nit: the `--wait` loop's 403 branch has no test

Files:
- `cli/bin/locodeck.mjs:528-531` changed in fcf2905, and that commit adds no test.
- `test/cli.test.mjs:718-733`.

The only `--wait` denial in the repo is in the device sign-in test, and it denies the request before `login --wait` starts. So the CLI's first collect, on the saved-request path (`cli/bin/locodeck.mjs:456-461`), gets the 403 and exits before the loop. The fixer's report says so. The comment at `test/cli.test.mjs:718` says "a denial ends the wait", which describes a path the test never takes. If the loop's branch lost its hint again, no test would fail.

My scratch test covers the branch. It denies the request while `login --wait --json` is waiting, after stderr shows "Waiting for the decision". Separately, a member approves while the CLI waits and the owner then removes that member. In both cases the CLI exits 1 with `access_denied`, drops the saved request, and the message ends with the CLI's command, with `--replace` when it was given.

Fix: in the device sign-in test or a new one:
1. Start `login --wait --json` as a child process.
2. Wait about a second. By then the first collect has returned 202, and the CLI is sleeping for `interval` seconds before its next poll.
3. Deny the request.
4. Assert the exact message, and that stderr contains "Waiting for the decision", which proves the loop ran.

## Checked and found correct

### Claim 1: webhooks stored before normalization keep their creator (`worker/webhooks.ts:263-299`)

SQL behaviour. `case-sql.mjs` takes the UPDATE text from `worker/webhooks.ts` and runs it on SQLite (`node:sqlite`). It passes the handler's seven bindings and computes `?7` as `normalizedUrl` does. All 12 scenarios give the expected creator and URL:
- Legacy URL with no path, sent back as stored or spelled another way (spaces around it, capitals): the creator is kept and the normalized URL is stored.
- A legacy URL moved somewhere else, and an unparsable stored URL moved: the editor becomes the creator.
- Only events sent, on a legacy row and on an unparsable row: the creator and the URL are unchanged.
- A normalized row sent the same URL is unchanged. Sent a new URL, the editor becomes the creator.
- Race: the owner moved the webhook after the SELECT, then the member sends the old URL's normalized form. The member becomes the creator, because `url = ?6` is false.
- Race: another request normalized the row after the SELECT. Nothing changes, because `?1` equals `url`.
- Race: an unparsable row was replaced after the SELECT. The member becomes the creator.
- Race: the row was deleted after the SELECT. Nothing is written.

Mutants. Each fails at least one scenario:
- With `= ?7`, the creator is kept on the unparsable row. The team test catches this.
- Without `url = ?6`, the owner stays the creator while the URL moves back to the old address in the race. No repo test catches this; see below.
- With the old CASE, the member becomes the creator on the legacy echo. The team test catches this.

When the URL changes and the creator is kept:
- The clause keeps the creator while the stored string changes only from R to `new URL(R).href`, which is the same address.
- Delivery calls `fetch(w.url)` (`worker/webhooks.ts:43`), which parses the string with the same URL parser, so it reaches the same target.
- `?1` has already passed `checkUrl`, so it is http(s) and passes the host checks.

ABA. The guard compares the stored string, so a row that left R and came back to R would pass it. This cannot happen:
- Only two statements write webhooks (`worker/webhooks.ts:254` and `:293`), and both store normalized URLs. So a raw R cannot be written back.
- If R was already normalized, `?7` equals R. The clause then matters only when `?1` equals the stored URL, and that case already keeps the creator.

Comparisons. `url` is `TEXT NOT NULL` with no collation (`migrations/0002_webhooks.sql:4`), so the comparisons are byte-for-byte and never NULL.

End to end on the server:
- The new team test passes. It ran; it was not skipped.
- A scratch test stored `http://127.0.0.1:9/legacy path?q=a b` raw. A member's PATCH with `  HTTP://127.0.0.1:9/legacy%20path?q=a b  ` kept the creator null and stored `http://127.0.0.1:9/legacy%20path?q=a%20b`. Sending the raw string again kept the creator. A different query made the member the creator.

Comments and docs. The comment at `worker/webhooks.ts:278-289` and the OpenAPI text (`worker/openapi.ts:1601-1605` and `:4083-4085`) describe this behaviour correctly.

Gap, not counted as a finding: no repo test covers the `url = ?6` guard. An HTTP test cannot force the SELECT and the UPDATE to interleave. The SQL check above is the evidence.

### Claim 2: the encoded-length message

- `checkUrl` (`worker/webhooks.ts:180-182`) uses the new message.
- A raw URL over 1000 characters still gets "Field too long: url (max 1000)": from `reqString` (`worker/util.ts:101-102`) on POST, and from `worker/webhooks.ts:274` on PATCH.
- The new assertions in `test/api.test.mjs:764-779` check the exact error object on both methods. They then check that the list still has one webhook with its old URL, so a POST or PATCH that went through would fail the test.
- The `WebhookCreateRequest.url` description (`worker/openapi.ts:1563-1566`) states the limit on the normalized form.

### Claim 3: the CLI's re-run hint

- `again` (`cli/bin/locodeck.mjs:403`) is in scope on both paths. It carries `--base-url` when the instance is not the default, and `--replace` when that flag was given.
- `reason.replace(/\.$/, "")` removes the final period of the approver-gone message. The denied message and the CLI's fallback have none.
- The exit code (1), `code: "access_denied"` and dropping the saved request are unchanged on both paths.
- The JSON and the human output both carry the message through `die` (`cli/bin/locodeck.mjs:46-54`).
- In the test of the browser-approved sign-in, the exact expected message (`test/cli.test.mjs:727-732`) proves the saved-request path's hint. In the approver-gone test, the suffix check (`test/cli.test.mjs:878-881`) proves the same for that case.
- Neither `docs/` nor any README quotes the changed messages.

### Regressions

None found.
- PATCH reads one more column of the row it already read. There is no extra query.
- Authorization (`requireScope` write and `getProjectForActor`) and the 404 before validation are unchanged.
- The dashboard's `webhookPatch` (`public/js/views/settings.js:42`) still sends `{ events }` for an untouched field.
- Nothing else compares webhook URLs as strings.

## How I ran it

- A copy of `test/run.mjs` in the scratchpad, cut to one billing-off server on port 8911, ran each named suite alone through `ak host gate`. The D1 state was in the scratchpad. The billing and Polar ports (8912 and 8913) were set but not used.
- First run: team 20/20 (0 skipped), api 45/45, cli 34/34. Second run: the scratch test alone, 3/3.
- Both servers stopped with the runner. I deleted the runner copy, its state and the scratch test's temporary home folders. The repository's `.wrangler/tmp` has the same entries as before, and `git status` is clean apart from this report.
- Another session's `workerd` was running on this checkout during the review. I did not touch it.
- Kept for reference:
  - `/tmp/claude-0/s/604457144160/scratchpad/review-team-5/case-sql.mjs`
  - `/tmp/claude-0/s/604457144160/scratchpad/review-team-5/scratch.test.mjs`
  - `/tmp/claude-0/s/604457144160/scratchpad/review-team-5/run.log`
  - `/tmp/claude-0/s/604457144160/scratchpad/review-team-5/run2.log`

  In `run.log`, the scratch file failed to load because of a name clash in my own harness. `run2.log` is the corrected run.

## Unresolved questions

1. Finding 1: should the server's approver-gone message lose its command, so each client adds its own? Or is the duplicate acceptable? This changes text that third-party clients see.
