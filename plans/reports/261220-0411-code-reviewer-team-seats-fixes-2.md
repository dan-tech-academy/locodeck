# Code review: second round of fixes for teams and seats

Scope: `git diff ecb89ea 9b6cd8e` (six commits), checked against `plans/reports/261220-0337-code-reviewer-team-seats-fixes.md` (the findings), `plans/reports/261220-0339-fullstack-developer-team-review-fixes-2.md` (the fixer's report) and `plans/261220-15-team-seats/plan.md` (the contract).

## Outcome

0 blocker, 1 major, 0 minor, 3 nit.

Fixes 2 to 6 do what they claim. Fix 1 closes the attack the first review found, where a member alone redirects the owner's webhook. It does so on every path that writes a webhook's URL: the REST PATCH holds the only `UPDATE webhooks`, MCP has no webhook tool, and the CLI cannot PATCH a webhook.

One bypass is left, and it is the major finding. The dashboard's Edit dialog always sends the URL back, so an owner who changes only a webhook's events can become the creator of a URL a member set. I reproduced this deterministically on a billing-off server:

1. The member stores their URL with a leading space.
2. The owner ticks one more event in the dashboard.
3. The owner becomes the webhook's creator.
4. After the owner removes the member, the next event still goes to the member's server.

## Findings, most severe first

### 1. Major: an owner's events-only edit in the dashboard can make the owner the creator of a member's URL

Files:
- `public/js/views/settings.js:294-305`: the Edit dialog sends `{ url, events }` on every save, and trims the URL at line 295.
- `worker/webhooks.ts:253-269`: PATCH falls back to the URL it read, then compares the URL it writes with the stored one.
- `worker/webhooks.ts:227` and `:253`: URLs are stored exactly as sent, not normalized.

The rule in the OpenAPI PATCH text, README line 474 and plan.md line 30 says that a URL other than the current one makes the caller the creator, and that changing only events or active leaves the creator as it is. The server applies the rule to whatever `url` it receives. The dashboard, though, sends `url` with every edit. So whether an events-only edit counts as pointing the webhook somewhere depends on whether the URL the dialog sends is byte-for-byte equal to the stored one.

There are two ways it can differ. I reproduced both against a billing-off `wrangler dev` on port 8871.

a. Whitespace (deterministic):
- `checkUrl` parses with `new URL()`, which ignores leading and trailing spaces, but the route stores the raw string.
- A member PATCHes the owner's webhook (or their own) to `" http://<member-host>/member-ws"`. The list shows the webhook as created by the member.
- The owner opens Edit and ticks one more event. The `type="url"` input drops the space and line 295 trims, so the PATCH carries `http://<member-host>/member-ws`, which differs from the stored string.
- The webhook now reads `created_by: null` (the owner), with that URL and `paused: false`.
- The owner removes the member. The next `key.created` is delivered to `/member-ws`.
- In the table the URL is shown in a span, where HTML collapses the leading space, so the owner cannot see it.

b. A stale list:
- The member points the webhook at X.
- The owner's page loads and shows X as "Created by" the member.
- The member then points the webhook at Y.
- The owner edits events. The dialog sends X, which differs from the stored Y, so the owner becomes the creator of X, and X is still delivered to after the member is removed.
- Control case: the same edit made from a freshly loaded list leaves the member as creator.

A narrower variant is on the server side. The Active switch sends only `{ active }`, but the route still writes `url = row.url`, read a moment earlier. A member's URL change that lands between that SELECT and the UPDATE also makes whoever flipped the switch the creator. The effect is the same, but the window is milliseconds wide.

Effect: fix 1 exists so that a member cannot redirect the owner's webhook and keep its deliveries after removal. That guarantee breaks after one routine owner action that the documentation says leaves the creator alone. Because it needs the owner to edit that webhook, I rate it major and not blocker.

Fix (all three parts):

1. Store normalized URLs. Let `checkUrl` return `u.href`, and store that value in both POST and PATCH, so a stored URL never carries whitespace.
2. Write only the fields the body contains, and compare against the row as the UPDATE finds it. Bind NULL for each omitted `url`, `events` or `active`:

   ```sql
   UPDATE webhooks SET
     created_by = CASE WHEN ?1 IS NOT NULL AND ?1 <> url THEN ?4 ELSE created_by END,
     url = COALESCE(?1, url), events = COALESCE(?2, events), active = COALESCE(?3, active)
   WHERE id = ?5
   ```

   SQLite evaluates every SET expression against the old row, so the order of the assignments does not matter. This also stops an events-only PATCH from overwriting a URL changed in the meantime.
3. In the dashboard, send `url` only when the field differs from `hook.url.trim()`.

Add a team test with three steps:
- The member stores a URL with a leading space, or changes it after the owner's list was read.
- The owner sends both `{ events }` and the body the dialog would send.
- Check that the creator stays the member and that nothing is delivered after the member's removal.

### 2. Nit: the CLI reports an approver who lost access as a denial

File: `cli/bin/locodeck.mjs:456-461` and `:528-530`. On any 403 from `POST /v1/auth/device/token`, the CLI prints "someone with access to project '<slug>' denied this sign-in request". It drops the server's new message, "The person who approved this sign-in request no longer has access to the project, ...".

The flow still works: the CLI forgets the request and tells the user to run login again, which is the right next step. But the user, or an agent following the keyless setup, is told that someone refused the request, which is not what happened. Fix: print `res.body?.error?.message` when it is present. The fixer left the CLI out of scope on purpose, so this belongs with the next change to it.

### 3. Nit: the approver is checked before the insert, not inside it

File: `worker/device.ts:195-203` against `:217-232`. The owner may remove the approver between the read and the batch. The key is then made with a creator who has no access. Nothing leaks, because every request with it is refused. But the key takes one of the project's key slots (on Free, the only one) until someone deletes it.

The comment at lines 198-200 states this, and the fixer's report says the brief asked for the check before the insert. To close the window, add the creator condition to the `INSERT ... SELECT`: the approver is the owner, or has both a `project_members` row and a `team_members` row. On 0 changes, read again to choose between 403, 402 and 410. Two collects that race still produce one key, because the batch is a transaction and its DELETE removes the request.

### 4. Nit: after an unknown answer, the lowered seat count waits for the next read

File: `worker/billing.ts:474-488`. This matches the plan as amended (line 135). Suppose Polar answers 5xx without applying the change. No webhook follows, so the stored count stays below what the owner pays for. It stays there until the next seat change, upgrade or subscription event, and at the latest until renewal. Meanwhile invites get 402, and the Billing page shows the lower count.

Optional improvement: after a failure that is not a refusal, try `liveSubscriptionState` once and ignore any failure of that read. If the read fails as well, the lower count still stays, so the recorded decision holds.

## Checked and found correct

Fix 1 (the creator follows the URL):
- The CASE compares against the old row's `url`, because SQLite evaluates SET expressions on the row as it was before the update. Two PATCHes in either order therefore leave as creator whoever last wrote a changed URL. A member's PATCH that races with their removal still records the member, so the webhook pauses.
- Who counts as the editor: the user ID for people, including OAuth-delegated users, and the key's `createdBy` for a project API key.
- An owner's dashboard key (`created_by` = the owner's ID) and an older key with `created_by` NULL both make the webhook the owner's again. I checked the NULL case on the server: the URL changed, `created_by` became NULL, and delivery continued after the member's removal.
- A member's key is refused before any route runs once they lose access (`pausedKeyError`), so a removed member cannot PATCH with it.
- No other path changes a webhook's URL:
  - the only `UPDATE webhooks` and `INSERT INTO webhooks` statements are in `worker/webhooks.ts`;
  - the MCP tool list in `worker/mcp.ts` has no webhook tool;
  - the CLI's `webhooks` command only lists, adds, deletes, tests and reads deliveries;
  - projects have no transfer route.

Fix 2 (no names for project API keys):
- `created_by` is added to the response only when `a.type === "user"`, and `paused` stays for everyone.
- The other webhook responses name nobody: POST returns no creator, deliveries carry none, and the 409 test message names no one.
- The API key list requires a session user.
- OpenAPI drops `created_by` from `required`.
- The dashboard reads the list with a session, so its table still shows creators.

Fix 3 (device collection):
- `creatorJoinsSql` gained a column argument whose default is the old column. Its three other callers (`worker/auth.ts:125`, `worker/webhooks.ts:74`, `worker/routes/projects.ts:221`) are unchanged.
- The new SELECT keeps the unique `device_code_hash` lookup and adds only primary-key joins.
- Each kind of request gets the right answer:
  - a pending row has `user_id` NULL, so nothing joins;
  - when the owner approved, the check passes;
  - a deleted project skips the check and still gets 410 from the insert;
  - with billing on, a suspended approver gets 403.
- The CLI drops the request on 403 in both of its paths (a saved pending request and `--wait`), so nothing loops.
- The new test fails on the old code, where the first collect answered 200, and it proves that no key slot is used.

Fix 4 (upgrade re-check):
- `planSwitch` contains the old checks unchanged. `liveSubscription` is the same predicate as the old `LIVE_SUBSCRIPTION_STATUSES` test.
- Unchanged paths:
  - new subscribers (no subscription) and credit packs reach the checkout without any Polar read;
  - downgrades are not re-read and get no `keepSeats`, as before.
- After the live read, the account is read again, the upgrade flag is recomputed, and `keepSeats` runs only for an upgrade.
- A live state with the stored `modified_at` applies again, because `notOlder` lets equal times pass, so the second read sees it.
- Each of the three new test cases fails on the old code, which sent a PATCH after the live read.

Fix 5 (seats are restored only on a refusal):
- `PolarStatusError` is thrown only for a non-OK status. Timeouts, network errors and unreadable answers stay plain `ApiError`, so they keep the lower count.
- `PolarStatusError` is still an `ApiError` for the error handler, which serializes only code, message and details, so `polarStatus` never reaches a response. The cached failure in `productPrices` is unaffected.
- The restore binds (user, n, previous count) against `WHERE seats_purchased = n`.
- The lowered count can never drop below the people holding seats, so it suspends nobody.
- The new 500 case fails on the old code.

Fix 6 ("On hold"):
- The badge reads "On hold" for both keys and webhooks, and the Active switch's toast still says "Webhook paused".
- The 409 message and its OpenAPI example match, and the README says "on hold".
- The dashboard test renders the exported `createdCell`.

Tests and cleanup:
- I ran `test/team.test.mjs` alone against a billing-off server on port 8871 through `ak host gate`: 18 of 18 pass, including the two new tests.
- I did not run the seats, billing or dashboard suites. I read their new assertions against the code, as described above.
- Reproductions are in `/tmp/claude-0/s/604457144160/scratchpad/review-team-3/repro.test.mjs`: the stale list, the leading space, the control case and the take-back with a NULL-creator key.
- The runner copy and its `.wrangler` state folder are deleted, and the server was stopped. The repository is unchanged apart from this report.

## Unresolved questions

1. For finding 1: is it acceptable to normalize stored webhook URLs? A URL would be stored as `new URL(url).href`, so for example `https://x.com` becomes `https://x.com/`. If not, trimming alone covers the whitespace case, and parts 2 and 3 of the fix cover the stale list.
2. This is outside the diff and follows the plan's rule (line 30). A CLI key that the owner approves for a member's machine is recorded as the owner's, because the creator is whoever approved it. So the key keeps working after the member is removed, and any webhook PATCH made with it makes the owner the creator. Should the approval page warn the owner that the key will count as theirs?
