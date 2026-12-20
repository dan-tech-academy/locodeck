# Fixes from the second review of teams and seats

Scope: the findings of `plans/reports/261220-0337-code-reviewer-team-seats-fixes.md` that the orchestrator asked for (items 1 to 6 below), on top of `ecb89ea`. All six are implemented with tests. The full suite passes and the Worker bundles with `wrangler deploy --dry-run`.

## Changes

### 1. A webhook follows whoever points it somewhere (`1077c8a`)

`PATCH /v1/projects/:slug/webhooks/:id` now sets `created_by` to the caller when the URL changes: the user's ID for a user (the owner's own ID when the owner does it), or the key's `createdBy` for a project API key (NULL for an owner's or an older key). The comparison runs in the UPDATE itself (`CASE WHEN url <> ?1 THEN ?4 ELSE created_by END`), so it uses the stored URL at write time. A PATCH that changes only `events` or `active`, or sends the same URL, leaves `created_by` alone.

The Remove dialogs (Team page, project Members) and the Leave dialog now say the webhooks a person "created or last pointed at a new URL" stop working. README (the members paragraph and the webhook rows), the OpenAPI PATCH description, the Webhook `created_by` description and the Teams overview say the same.

Test (`test/team.test.mjs`): a member makes three changes to the owner's webhook that leave the owner as creator (events only, active off and on, the same URL). The member then redirects one webhook with their token and another with their project API key, and both list as theirs. After the owner removes them, the next event reaches neither, and the list shows both on hold and created by the member. The owner takes them back, one with their token and one with their own project API key, and both are delivered to again.

### 2. Member names stay away from project API keys (`1077c8a`)

`GET /v1/projects/:slug/webhooks` returns `created_by` only to user actors. A project API key gets every other field, `paused` included. In OpenAPI, `created_by` is no longer required on `Webhook`, and both its description and the list operation explain the rule.

Test: the same team test lists the webhooks with the owner's project API key. Each item has exactly `active, created_at, events, id, paused, url`, `paused` is right for a webhook a member redirected before leaving, and neither the member's ID nor their name appears.

Decision: I left out the key instead of returning `null`. The reviewer offered `null`, and the brief said "leave it out". Leaving it out also keeps `null` meaning only "the owner or an older row" for people.

### 3. A CLI sign-in a member approved is not handed out after they lose access (`84085d3`)

`POST /v1/auth/device/token` now reads the approver's access in the same query that reads the request. It reuses `creatorJoinsSql` and `CREATOR_COLUMNS_SQL` with `device_logins.user_id` as the creator, then calls `creatorAccess`, so the seat logic is not duplicated. `creatorJoinsSql` gained an optional column argument, `created_by` by default, and its other callers are unchanged. If the approver is removed, has left or is suspended, no key is made, no key slot is taken, and the poll gets 403 `access_denied` with "The person who approved this sign-in request no longer has access to the project, so it gives no key. ...". A request whose project was deleted still gets 410 from the insert, as before.

Test: a member approves, the owner removes them, and two polls get 403 `access_denied` with that message while the project still has no key. After the member rejoins, the poll gives a key once and the next poll gets 410.

Decisions:
- The request stays approved, so no write happens on the poll. It gives a key if the approver regains access before it expires. The CLI drops a request on 403, so in practice the user starts a new one, and the message says so.
- The check runs before the INSERT rather than inside it, as the brief asked. If someone removes the approver between that read and the INSERT, the key is made but every request with it is refused, which is the state before this fix. Nothing leaks.
- The CLI prints its own wording on any 403 ("someone with access ... denied this sign-in request") and not the server's message. I left the CLI alone because it is outside this scope.

### 4. A plan upgrade re-checks the live subscription (`2bbd7dc`)

The checks of the checkout's switch path moved into `planSwitch(account, plan)`: Enterprise, already on the plan, already switching to it, set to end, and no live subscription (null, which means a checkout). The function runs on the stored state, as before. For an upgrade, the route then reads and applies Polar's live subscription, re-reads the account and runs `planSwitch` again, as `POST /v1/billing/seats` does. It also recomputes whether the change is still an upgrade. If the live state shows the subscription has ended, the route falls through to a checkout, which is what the stored state would have done after the webhook. Downgrades are unchanged: they are not billed now, so they are not re-read.

Test (`test/seats.test.mjs`, using the stand-in's subscription map to play a portal change whose webhook has not arrived):
- A subscription set to end gets 409 "Resume it...". Polar sees one GET and no PATCH, and the stored state now shows `cancel_at_period_end`.
- A subscription already switched to Pro gets 409 "This account is already on Pro.".
- A subscription that has ended gets a checkout URL (GET, then `POST /v1/checkouts/`), and the account is on Free.

### 5. Lowering seats keeps the lower count when Polar's answer is unknown (`5550a0e`)

`worker/polar.ts` now throws a `PolarStatusError`, a subclass of `ApiError` that is still 502 `billing_unavailable`, whenever Polar answers with an error status. `polarRefused(e)` is true only for an HTTP 4xx. In `POST /v1/billing/seats`, the earlier count comes back only when `polarRefused(e)` is true. After a timeout, a network error, a 5xx or an unreadable answer, the lower count stays. The caller gets the same 502 in every case. OpenAPI, README and the `BillingUnavailable` text ("Nothing changed, unless the operation says otherwise") are updated.

The stand-in gained `polar.failSeatsStatus` (default 500) for the seat failures that `failSeats` triggers.

Test: a 422 refusal restores the stored count (4) while Polar keeps 5. A 500 keeps the lowered count (2) while Polar still has 5. The next change starts from Polar's state again: it reads 4, lowers to 1 and sends `seats: 2`. The test's name now describes this.

### 6. One word for one thing (`0464363`)

The badge for a key or webhook whose creator has no access now reads "On hold" on both tables, with the reason line under it unchanged. The Active switch keeps "paused". `createdCell` in `public/js/views/settings.js` is now exported so that `test/dashboard.test.mjs` can render it: the badge, the reason line for keys and for webhooks, no "paused" anywhere in the cell, and the exact cell of a working item. The 409 of a test delivery to such a webhook now starts "This webhook is on hold: ...", to match the dashboard, which shows that message in a toast. README says "which are on hold". The API field stays `paused`.

Decision: I changed the 409 message as well as the badge. The badge alone would have left the toast saying "paused" for the creator case, which is the clash the brief asked to remove.

## Verification

- Full suite: `LOCODECK_TEST_PORT=8861 LOCODECK_TEST_BILLING_PORT=8862 LOCODECK_TEST_POLAR_PORT=8863 ak host gate -- npm test`, exit 0, with no failures or skips:

  | Group | Tests |
  |---|---|
  | api, cli, core, dashboard, device, mcp, oauth, openapi, team, turnstile (billing off) | 199 passed |
  | limits | 22 passed |
  | writes | 4 passed |
  | plans (billing on) | 16 passed |
  | billing | 36 passed |
  | seats | 18 passed |

- `npx wrangler deploy --dry-run --outdir <scratch dir outside the repository>` bundles: 618.94 KiB in total, 151.18 KiB gzipped. Both test servers were stopped, and the test state folders under `.wrangler` were deleted.
- While iterating, I used a temporary copy of `test/run.mjs` limited to chosen suites, on its own state folders. The copy and its folders are deleted. One iteration had a failure in `test/device.test.mjs` ("an approval leaves the client at least five minutes"): a `wrangler d1 execute` call exited 1 while three suites ran in parallel. It passed on the rerun and in the full run. The test is unchanged by this work, and the cause looks like a database lock between the CLI and the dev server.
- The project has no TypeScript compiler or tsconfig. The changed modules load under Node's type stripping (`worker/polar.ts` in strip-only mode, as `test/billing.test.mjs` loads it), and `worker/index.ts` loads with its routes.
- Each commit holds one behaviour. Lines that several items touch (the README members paragraph, the OpenAPI Teams overview, the two new team tests) were staged with the intermediate text of each step. The last commit equals the tested working tree.

## Not done, as asked

- No HTTP-level test for the invite side of the seat-race guard (`worker/team.ts`, the `seats_purchased >= ?7` condition of the invite insert). There is no deterministic hook for it. The reviewer's SQLite check (`invite-guard.mjs` in their report) covers it: with the guard the racing insert changes 0 rows, and without it 1.
- Which actors may list webhooks at all is unchanged. It was there before these fixes and is filed separately.

## For the orchestrator

- `plans/261220-15-team-seats/plan.md` still describes two behaviours as they were before these fixes. Its Billing contract says that when Polar fails, the earlier seat count is stored back, but now only a refusal does that. Its creator rule does not mention that a webhook's URL change moves the creator. I did not edit the plan, since it was outside this brief.
- Finding 7 (migration 0010 was edited in place) is still open and needs a check of the remote D1 databases before the production step.

## Unresolved questions

1. Should the dashboard label of a redirected webhook say something other than "Created by <name>", for example "Pointed here by <name>"? The API field is `created_by`, and the label is accurate in the sense the API now defines, but an owner may read it literally.
