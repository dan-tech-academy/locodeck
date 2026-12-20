# Code review: fixes from the isolated review of teams and seats

Scope: `git diff 0ab8577 ecb89ea` (8 commits merged as ecb89ea), judged against `plans/reports/261220-0242-code-reviewer-team-seats.md` (the findings), `plans/reports/261220-0247-fullstack-developer-team-review-fixes.md` (the fixer's report) and `plans/261220-15-team-seats/plan.md` (the contract).

## Outcome

0 blocker, 1 major, 2 minor, 5 nit.

The invite secret, the seat race and the live Polar reads close their findings. The creator check on API keys and webhooks is correct where it applies: it runs on every path a project API key can take (the `/v1/*` middleware and `/mcp`, MCP's internal requests included), its SQL matches `getProjectForActor` in every case I tried, and the lookup uses only index searches. One bypass is left, and it is the major finding. A member can point a webhook the owner created at their own server with `PATCH /webhooks/:id`. That webhook keeps `created_by` = owner, so it is never paused, and after the member is removed it keeps delivering translation text to them. I reproduced this on a server with billing off.

## Findings, most severe first

### 1. Major: a member can redirect an owner's webhook, which still delivers to them after removal

File: `worker/webhooks.ts:238-257`. `PATCH /v1/projects/:slug/webhooks/:id` lets any member with write access change `url`, and leaves `created_by` as it was.

Scenario (reproduced on a billing-off `wrangler dev`, port 8851): the owner creates a webhook for CI (`created_by` = owner). A member PATCHes its `url` to `http://<member-host>/member-exfil`. The owner removes the member from the team; the member's own token now gets 404. The owner then creates a key, and the `key.created` payload goes to `/member-exfil`. The owner's webhook list shows `{"url": ".../member-exfil", "created_by": null, "paused": false}`, so nothing tells the owner that this webhook is now the member's. The same works on any webhook with `created_by` NULL. With a member's project API key, the key's `createdBy` is used.

Effect: removal again fails to stop a removed member from getting the owner's translations, which was the point of review finding 2. Three places now claim more than the code does: the Remove dialogs, README line 474 ("nothing is delivered to their webhooks") and the OpenAPI text.

Fix: when a PATCH changes `url`, store the caller as the creator, the same way POST does:

```ts
const editor = a.type === "user" ? a.userId : a.createdBy;
// url changed: the new destination is the editor's
UPDATE webhooks SET url = ?, events = ?, active = ?, created_by = CASE WHEN ? <> url THEN ? ELSE created_by END WHERE id = ?
```

A webhook a member has redirected then pauses when they lose access, and the list names them. If the owner edits it, it becomes the owner's again. Add a team test: the member redirects the owner's webhook, is removed, and nothing is delivered to the new URL.

### 2. Minor: the webhook list now shows who the members are to read-only project API keys, including keys in public pages

File: `worker/webhooks.ts:194-213` (`requireScope(actor(c), "read")`, then `created_by: creatorView(w)`).

`GET /v1/projects/:slug/members` requires a user (`requireUser`, `worker/team.ts:567-568`), so project keys never see the people in a project. The webhook list accepts any key with read scope and now returns `created_by: { id, name }`, which is each member's user ID and display name. The README tells users to put read-scoped keys in public web pages for the SDK (README "In-context editing SDK"). Anyone who opens such a page can now list the names and user IDs of the members who created webhooks. (The webhook URLs were already readable this way before these fixes. That is outside this scope, but worth a look: such URLs often hold secrets.)

Fix: return `created_by` only to user actors, and `null` to a project API key. `paused` can stay, since it names nobody. Another option is to require a user, or write scope, to list webhooks.

### 3. Minor: no test covers the invite's half of the seat-decrease guard

File: `worker/team.ts:243-249` (`AND (?7 IS NULL OR (SELECT seats_purchased FROM account_plans WHERE user_id = ?2) >= ?7)`).

The race fix has two halves, and only the decrease half is tested (`test/seats.test.mjs`, "lowering seats counts the people holding them..."). The fixer's report says so. I checked the other half against the real schema in SQLite. An invite reads purchased = 3 and used = 1, and then a decrease to 1 commits. The insert with the guard changes 0 rows. The insert without it, as in the old code, changes 1 row and leaves used = 2 with seats = 1. So this guard is the only thing that keeps the race closed on the invite side, and nothing would catch its removal. Add a test for it: a test DB hook, or a `d1()` UPDATE of `seats_purchased` between a read and the insert in an in-process call. Or factor the insert SQL out and test it as a unit, as the OAuth refusals are tested in process.

### 4. Nit: checkout reads the live subscription but checks only its seats

File: `worker/billing.ts:316-336`. The checks for "already on this plan" and "set to end, resume first" (lines 318-330) use the stored `account`. The live state is read and applied at line 333, after those checks. Nothing checks it again before `switchSubscription`, although `POST /v1/billing/seats` does check again (`seatsNotForSale(account)` after `liveSubscriptionState`). Scenario: the owner cancels in Polar's portal, and before the webhook arrives clicks Upgrade to Pro. The live read stores `cancel_at_period_end = true`, and the switch still bills an immediate upgrade on a subscription that is about to end. The comment at line 320 says this should never happen. This was already true before the fix, but the fix now has the live state in hand. Fix: after `liveSubscriptionState`, read the account again and repeat the plan and cancel checks.

### 5. Nit: a sign-in a member approved can still be collected after they lose access, and takes a key slot

File: `worker/device.ts:196-203`. Reproduced: the member approves, the owner removes them, and then `POST /v1/auth/device/token` answers 200 with a key that gets 401 on first use. Nothing leaks, because the lookup refuses it. But the CLI stores a key that does not work, and the key counts against `api_keys_per_project`. On Free that is the only slot, until the owner deletes the paused key. Review finding 2 suggested checking the approver again at collect time. Fix: add the creator condition to the `INSERT ... SELECT` (the approver is the owner, or has both a `project_members` row and a `team_members` row; the seat check is optional) and answer 403 when it fails.

### 6. Nit: when the Polar PATCH times out after applying, the restore puts back the old count

File: `worker/billing.ts:450-460`. A PATCH that Polar applies but answers after the 10-second timeout throws, and the catch stores the old count again. Until the `subscription.updated` webhook arrives, invites can take the seats that Polar has already removed, and the people invited then are suspended once it lands. The window is small. Fix: in the catch, try `getSubscription` and apply what it returns. Store the old count again only if that read fails too.

### 7. Nit: migration 0010 was changed in place

File: `migrations/0010_team_seats.sql`. These fixes added `team_invites.token TEXT NOT NULL` and the two `created_by` columns to 0010 itself, not to a new 0011. 0010 is not on `origin/main`, so this is fine if no D1 database, production or preview, has applied it yet. If one has, wrangler will not run 0010 again, and every invite and key lookup there will fail on the missing columns. Unverified: I did not check any remote D1. Check before the production step in acceptance 7.

### 8. Nit: "Paused" now means two things on the webhooks table

File: `public/js/views/settings.js:496` and `createdCell` (lines 30-35). Turning off the Active switch shows the toast "Webhook paused". A webhook whose creator lost access shows a "Paused" badge, and its Active switch still reads on. Use "Webhook off" or "inactive" for the switch, so that "Paused" means only the creator case.

## Checked and found correct

- Invite secret: 32 bytes from `crypto.getRandomValues`, 43 characters of base64url. `sameSecret` compares the SHA-256 digests of both values over their full length. A missing, non-string, empty, too-long, wrong or ID-valued token gets 403, and the invite stays pending. Only `readTeam` (`GET /v1/team`, the invite PATCH) and the invite POST put the token in `url`. `GET /v1/invites`, the members list, admin views and logs never include it. Accept takes it in the JSON body, so it does not show in request URLs. The dashboard keeps it only in the hash, which is not sent to the server or in Referer, and does not use localStorage for it. It survives `#/login?next=` and the switch to sign-up (`safeNext` accepts it), and "Use another account" keeps it (`invitePage`). The banner and the list offer Decline only. The OpenAPI examples use a made-up token.
- Creator SQL (`creatorJoinsSql`, `creatorAccess`), run against the real migrations in SQLite. NULL creator and owner as creator: active. A member on the team and in the project: active, or suspended by seat position, the same as `getProjectForActor` with billing off, with no `account_plans` row (Free), with Plus at 1 and 3 seats, and with Enterprise. On the team but not in this project: removed. In `project_members` but not on the team: removed. A user ID that does not exist: removed. Another owner's ID: removed. One row per key, with no join fan-out.
- Performance: `EXPLAIN QUERY PLAN` of the key lookup and of the webhook dispatch query uses only index searches (`key_hash` unique, the `project_members` and `team_members` primary keys, `account_plans` by `user_id`, and the correlated seat count on `team_members(owner_id)`). For owner keys and NULL keys, the joins match nothing.
- Every path a key can take: `resolveActor` is called only from the `/v1/*` middleware and from `resolveMcpActor`. `pausedKeyError` runs in both, after `chargeRequest`. MCP's internal requests go through the `/v1` middleware again. No other route reads a bearer token: `/oauth/*` handles only client credentials, `cliDistRoutes` and the static assets take none, and the scheduled handler fires no webhooks. Every `fireWebhooks` or `fireWebhookEvents` call site (catalog, transfer, auto-translate) goes through the filtered query. The only `INSERT INTO api_keys` and `INSERT INTO webhooks` statements (the REST POSTs and the device collect) record a creator. Key creation needs a session user.
- Seat decrease: the conditional UPDATE and the restore (`WHERE seats_purchased = n`) bind their parameters correctly. Billing off, Enterprise and admin overrides never reach the UPDATE, because seats are not for sale there. A missing account row leads to 402 before the invite insert. The fix keeps the invariant `used <= seats_purchased` in both orders of a race with an invite (checked in SQLite).
- Live Polar reads: `/seats` refuses what the stored state already refuses before asking Polar, then applies the live state with the `modified_at` guard, checks again, and uses Polar's seats for the 409 and the proration. `keepSeats` compares with the seats from before the switch.
- Admin: the seats field is inside the Enterprise fieldset and is sent only for Enterprise. Moving an account to another plan clears `seats_limit`, because `setPlan` writes NULL when `seats` is left out.
- API shape: `ApiKey` and `Webhook` add `created_by` and `paused`, and the list routes map their fields explicitly (no `key_hash` or `secret`). The create responses use their own schemas. `InviteAcceptRequest`, the 403 on `GET /v1/invites`, the 409 on webhook tests, and the 401/403 examples match the code. The CLI and MCP keep working with owner keys and NULL-creator keys (active in every case above). The CLI does not delete stored credentials on a 401.
- Tests: the new team, seats and dashboard tests prove what their names say: token refusals and the list without a token, pause and return on removal, Leave and suspension, MCP refusal of paused keys, the decrease race (made deterministic with `hold`), Polar failure and restore, the live seat read, member keys counting against the owner's limit, parallel invites at the limit, and OAuth refusals done in process against a DB that throws when reached. The negative delivery checks rest on a 500 ms wait, which is acceptable.

## Verification

- `node:sqlite` scripts against `migrations/*.sql` for the creator semantics, the query plans and the invite guard: `/tmp/claude-0/s/604457144160/scratchpad/review-team-2/sql-semantics.mjs`, `/tmp/claude-0/s/604457144160/scratchpad/review-team-2/sql-check.mjs`, `/tmp/claude-0/s/604457144160/scratchpad/review-team-2/invite-guard.mjs`.
- Reproductions of findings 1 and 5 against a billing-off `wrangler dev` on port 8851, run through `ak host gate`: `/tmp/claude-0/s/604457144160/scratchpad/review-team-2/repro.test.mjs`. The server was stopped. The copy of the runner and its state folder were deleted, and the repository is unchanged apart from this report.
- I did not run the full suite or a type check (the orchestrator runs the suite, and the repository has no tsconfig).

## Unresolved questions

1. For finding 1: should a member's URL change move the webhook to them (as suggested), or should only the webhook's creator or the owner be able to change its URL?
2. For finding 2: should project API keys be able to list webhooks at all? Their URLs were readable with a read key before these fixes.
3. Has migration 0010 been applied to any remote D1 database (finding 7)?
