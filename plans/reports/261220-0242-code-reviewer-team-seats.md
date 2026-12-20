# Code review: team seats (branch claude/peaceful-gauss-waai4l)

Scope: `git diff origin/main...HEAD` (15 commits, 44 files, +5387/-494), judged against `plans/261220-15-team-seats/plan.md`.

## Outcome

0 blocker, 2 major, 6 minor, 4 nit.

The access model is sound where it is enforced: every route that loads a project goes through `getProjectForActor(env, ...)`, owner-only operations call `requireOwner`, team mutations need a session (`requireSessionUser`), and the seat-guarded invite insert holds under concurrency. The full suite passes (279 tests: 190 + 22 + 4 billing-off, 16 + 36 + 11 billing-on, including the new team and seats suites). The two major findings are trust-boundary gaps in the design as implemented: invites trust an email address the instance never verifies, and a removed or suspended member keeps working through the API keys, CLI keys and webhooks they created, while the dashboard tells the owner they lost access "at once". Both depend on product intent, so they are presented with options rather than as blockers.

## Findings, most severe first

### 1. Major: an invite goes to whoever registered the address first (no email verification)

Files: `worker/team.ts:432-441` (accept matches `team_invites.email` to the caller's stored email), `worker/team.ts:391-401` (`GET /v1/invites` lists every invite to that address), `worker/routes/auth.ts:46-58` (sign-up stores any address without proving ownership).

Scenario: an attacker signs up on a public instance as `bob@corp.example` before the real Bob does (squatting likely addresses of a target company). Later the owner invites `bob@corp.example`. The attacker sees the invite in `GET /v1/invites`, accepts it, and gets member access: read and write every translation, create project API keys and webhooks (which then survive removal, see finding 2). Reproduced on a billing-on server: squatter sees 1 invite, accept 200, `POST /keys` 201.

The code already guards against this exact threat for `ADMIN_EMAILS` ("admin rights go to an account that existed before its address was listed, never to whoever registers a listed address first", `worker/routes/auth.ts:46-48`), but invites grant project access on the same unverified basis. The plan's "only an account signed in with that address can accept" assumes the account proves the address; it does not.

Suggested fix (product decision; sending email is out of scope): make the copied link the credential. Store a hash of a random token with the invite, put the token in the URL the owner copies (`#/invites/<id>?t=<token>`), and require it on accept. The owner already has to send the link by hand, so a genuine invitee loses nothing; `GET /v1/invites` can still list invites for the banner but accept needs the link. Alternatives: owner confirms a join after acceptance (shows the account's sign-up date), or email verification once email sending exists.

### 2. Major: a removed or suspended member keeps working through keys, CLI sign-ins and webhooks they created; the UI says they lose access at once

Files: `worker/team.ts:372-384` (removal deletes only `project_members` and `team_members`), `migrations/0001_init.sql:64-72` and `migrations/0002_webhooks.sql:1-9` (no creator on `api_keys` or `webhooks`), `worker/device.ts:192-210` (collecting an approved sign-in does not re-check the approver), `public/js/views/team.js:227`, `public/js/views/settings.js:438`, `README.md:472` ("takes their access to every project of the owner at once").

Original decision (plan line 30): "Project API keys stay with the project when a member leaves." The README documents that keys keep working.

Concern: the member's normal CLI path is `locodeck login --project` (device sign-in), which a member may approve for themselves and which stores a project API key on the member's machine. After the owner removes them, that key keeps reading and writing, and any webhook the member created keeps posting translation text to the member's URL. The owner cannot tell which keys or webhooks were the member's: the key list returns `id, name, scopes, created_at, last_used_at` only. A sign-in the member approved just before removal can still be collected afterwards (within the collect window). Suspension does not apply to these keys either (`role: null` path in `worker/core.ts:51-53`), so a suspended member's CLI and agents keep working. Reproduced: after `DELETE /v1/team/members/:id`, the member's token gets 404, their API key `POST /keys` gets 201, their webhook stays active.

Trade-off: keys belonging to the project keep CI running when a person leaves; revoking them silently could break the owner's pipelines.

Options: (a) record `created_by` on `api_keys` (dashboard and device approvals) and `webhooks`, show it in settings, and offer "also revoke N keys and M webhooks this person created" in the Remove dialog; (b) at minimum, fix the copy in `team.js:227`, `settings.js:438` and `README.md:472` to say keys and webhooks they created keep working and must be revoked separately, and re-check the approver's access in `POST /v1/auth/device/token`.

### 3. Minor: lowering seats races a concurrent invite, leaving seats below the people holding them

Files: `worker/billing.ts:402-415`, `worker/team.ts:219-245`.

`POST /v1/billing/seats` checks `seats < used`, then waits on Polar's PATCH, then applies the answer. An invite created in that window passes its own guard against the old `seats_purchased`. Reproduced with a stand-in whose PATCH answers after 2 s: owner on Plus with 2 member seats and 1 member lowers to 1; an invite sent 0.7 s later gets 201; afterwards `GET /v1/billing` shows `{ allowed: 1, used: 2, purchased: 1 }`, and the invitee is suspended (403 `seat_suspended`) on accepting. Only the owner can trigger it (two tabs), and nothing is lost, so minor.

Fix: before the PATCH, record the target in the row (for example a `seats_pending` column that `seatsAllowed` takes the minimum with while set), or re-count after applying and, if `used > seats`, return 409 with a hint while the webhook path stays authoritative. The simplest acceptable change is to document that pending invites made during a seat decrease may end up suspended.

### 4. Minor: seat decisions sent to Polar use the local `seats_purchased`, which lags Polar until the webhook lands

Files: `worker/billing.ts:411-414` (409 "already has N seats" and the choice of `invoice` vs `prorate`), `worker/billing.ts:331` and `354-369` (`keepSeats` uses `account.seats_purchased`).

Scenario: the owner lowers seats from 3 to 1 in Polar's customer portal and, before the webhook applies, upgrades Plus to Pro in the dashboard. If Polar's switch answer reports 2 seats (the new count), `keepSeats` sees `2 < 3 + 1` and buys the removed seats back with `invoice`, charging the customer. Likewise the seats route may answer 409 "already has 3" or pick the wrong proration when the stored count is stale.

Fix: read the subscription from Polar (`getSubscription`) at the start of `POST /v1/billing/seats` and of `keepSeats`, and compare against its `seats` rather than the stored value; for `keepSeats`, compare the switched answer against the pre-switch Polar state, not the local row.

### 5. Minor: a scheduled downgrade has no seat restore (unverified Polar behaviour)

File: `worker/billing.ts:329-331` (`keepSeats` runs only on `upgrade`).

If Polar resets seats when the pending Pro to Plus change applies at the next period (the plan lists this as unverified), every member of that owner is suspended at renewal with no automatic restore and no notice to the owner. Fix: when a subscription state applies with a product change and fewer seats than the stored `seats_purchased + 1`, either restore them (as `keepSeats` does) or flag it on the Billing page; at minimum verify in the Polar sandbox before billing goes live, as the plan's Unverified list says.

### 6. Minor: the admin dialog offers a seat override on every plan; the API accepts it only on Enterprise

Files: `public/js/views/admin.js:196-222`, `worker/billing.ts:803-810`.

The "Seats for invited people" field is always visible and its help text lists Free, Plus and Pro defaults. Typing a number for a Plus account sends `{ plan: "plus", seats: 3 }` and gets 400 "seats applies to the enterprise plan only". Switching an Enterprise account with an override of 5 to Plus without clearing the field also gets 400. Fix: show the field only inside the Enterprise fieldset (`data-custom`) and send `seats: null` when the plan is not Enterprise, or let the API accept overrides on any plan as the contract's "`seats_limit` when set" wording allows.

### 7. Minor: turning billing on suspends every existing team member on the instance at once

Files: `worker/plans.ts:602-608` (`seatAllowance`: Free 0), `README.md` Teams and seats section.

Production deploys with billing off, so teams grow unlimited. The moment Polar is configured, every owner is on Free with `allowed = 0`, and every member of every team gets 403 `seat_suspended` with no grace period or notice. This follows the contract, but neither the README nor the plan's rollout notes say it. Fix: document it in the README's billing section and the go-live checklist, and consider a one-time grace (for example an admin seat override set for existing team owners, or a migration-time `seats_limit = -1` for accounts that already have members).

### 8. Minor: tests miss several contract points

- No test that a connected OAuth app gets 403 on team mutations, accept, decline and Leave (`requireSessionUser` is a stated contract decision, plan line 31).
- No billing-on test for concurrent invites at the limit. The guard works (manual reproduction: 8 parallel invites at 2 seats gave exactly 2 x 201 and 6 x 402), but a regression would go unnoticed; `test/team.test.mjs:403-411` only covers billing off.
- No test that API keys a member creates count against the owner's per-project limit (the contract names API key limits with words and credits; `test/seats.test.mjs:317-353` covers only words and credits).
- No test for Polar failing on `POST /v1/billing/seats` (502, nothing applied) or for the `keepSeats` 502 path after a successful switch.

### 9. Nit: `GET /v1/invites` has no scope check

File: `worker/team.ts:391-392`. `GET /v1/team` calls `requireScope(actor, "read")`; `GET /v1/invites` does not, so a connected app granted only `write` or `translate` can read the owner names and emails of invites to the user. Add `requireScope(actor, "read")`.

### 10. Nit: the device approval page still says only the owner can approve

File: `public/js/views/device.js:169`. "Only a project's owner can approve access to it" is now wrong for active members, and misleading for a suspended member, who also lands here. Update the hint.

### 11. Nit: "All 0 seats are in use" on Plus or Pro without purchased seats

File: `worker/plans.ts:387`. With `allowed = 0` on Plus, the 402 reads "All 0 seats are in use: each person on the team and each pending invite holds one." Special-case `allowed === 0` ("This plan has no seats for people you invite yet. Add a seat on the Billing page.").

### 12. Nit: a member's writes count against the member's own daily write budget, not the owner's

File: `worker/limits.ts:245-248` (`writeMetrics` charges `actor.userId`). Not in the contract's list (words, credits, API keys), so not a defect, but with billing off an owner's unlimited team multiplies the per-account row budget for the owner's projects. Note it in the README's rate-limit section if intended.

## Checked and found correct

- Authorization: every project route in `catalog.ts`, `transfer.ts`, `screenshots.ts`, `webhooks.ts`, `projects.ts`, `device.ts` and `team.ts` loads through `getProjectForActor(env, ...)`; no other code path grants access by `owner_id` (the only direct `owner_id` queries are the list, `ownedProjects`, deletes scoped to the caller, and the hourly recount). Non-members and strangers get 404, members 403 on rename, delete and member management, API keys 401 on team and member routes, MCP works through the same REST checks.
- Invite and team endpoints are scoped to the caller: PATCH and DELETE of invites check `owner_id`, accept and decline check the caller's email, self-invites and self-accepts are refused, slugs the caller does not own are refused (members cannot re-share).
- Seat accounting: the invite insert counts seats in its own `WHERE`, so parallel invites cannot pass the limit (reproduced). Accept is always allowed and places the person last (`MAX + 1`); keep uses `MIN - 1`; ties break on `user_id`; suspension is computed at access and never stored; Leave and removal free the seat; project deletion removes `project_members` and `team_invite_projects` in the same batch.
- Data integrity: invite create, invite update, accept, decline, cancel, member update, removal and Leave are single D1 batches with existence guards, so a raced cancel and accept cannot leave orphans or accept twice. Emails are lowercased on sign-up and invite and compared through `COLLATE NOCASE` columns.
- Billing: `seatsBought` treats null and non-integers as 0; an ended or revoked state zeroes seats; the ordering guard (`modified_at`) applies to seat counts too; `planPrice` adds fixed and seat prices and refuses mixed currencies or intervals. The PATCH body `{ seats, proration_behavior }` with `invoice` and `prorate`, and `seats` on the Subscription object, match Polar's documentation for API version 2026-10, which the code pins.
- Dashboard: all new markup interpolates through the escaping `html` tag (names, emails, project names, slugs, menu labels, dialog titles); response shapes used by the team, invites, projects, settings, billing, admin and pricing views match the API; 402 seats offers "Add seats" on Plus and Pro and "Upgrade" on Free; 403 `seat_suspended` renders the paused state.

## Verification

- `LOCODECK_TEST_PORT=8831 LOCODECK_TEST_BILLING_PORT=8832 LOCODECK_TEST_POLAR_PORT=8833 ak host gate -- npm test`, with test state outside the repository: exit 0, 279 tests, 0 failures.
- Throwaway reproductions (billing-on wrangler dev plus a Polar stand-in with a slow PATCH) for findings 1, 2 and 3 and the concurrent-invite guard; servers stopped and state removed afterwards.
- No type-check or lint script exists in `package.json`; none was run.

## Unresolved questions

1. Is an unverified-address invite acceptable on the public instance, or should accepting require the link's secret (finding 1)?
2. Should removing a member also offer to revoke the keys and webhooks they created, which needs creator attribution (finding 2)?
3. Does Polar keep a subscription's seats when a scheduled product change applies at renewal (finding 5)?

Sources consulted for Polar: https://polar.sh/docs/features/subscriptions/manage and https://polar.sh/docs/api-reference/subscriptions/update
