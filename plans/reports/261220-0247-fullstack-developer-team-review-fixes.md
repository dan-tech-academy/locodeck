# Teams and seats: fixes from the isolated review

Plan: `plans/261220-15-team-seats/plan.md`. Review: `plans/reports/261220-0242-code-reviewer-team-seats.md`. Status: done. The full suite passes (291 tests, 0 failures) and `wrangler deploy --dry-run` bundles.

Test counts per group of `npm test`: billing off 196, limits 22, writes 4; billing on: plans 16, billing 36, seats 17.

## Commits

- `1bb07ff` fix(team): accepting an invite needs the secret in its link
- `bf524d5` fix(team): pause the keys and webhooks of members without access
- `c4ecee8` fix(billing): start seat changes from Polar's live subscription
- `daad6e5` fix(admin): offer the seats override only for Enterprise
- `00f2b97` fix(device): say members with access can approve a sign-in too
- `5c4e88c` docs: note that turning billing on suspends existing team members
- `db99f4f` test(dashboard): cover the creator and pause labels of keys and webhooks

## What changed

Invite links are credentials (review section 1, added by the orchestrator).
- `team_invites.token` holds 32 random bytes in base64url. The owner's views carry it in the existing `url` (`<origin>/#/invites/<id>?t=<token>`); no invitee response contains it.
- Accepting takes `{token}` and compares it in constant time; a missing or wrong one gets 403 forbidden "Open the invite link the project owner sent you to accept this invite." Declining needs no token.
- The dashboard keeps the token through sign-in, offers Accept only when it has one, and shows the link in a dialog after an invite is created.

Keys and webhooks a member created stop working while that member has no access (review section 2).
- `api_keys.created_by` and `webhooks.created_by` are added in `0010_team_seats.sql`. NULL, and the owner's ID, always work.
- REST key creation records the caller. A device sign-in records whoever approved it. A webhook records the caller, or the key's creator when a project API key creates it.
- The key lookup in `resolveActor` reads the creator's access with LEFT JOINs in the same query (`creatorJoinsSql`, `creatorAccess` in `worker/core.ts`), using the same seat computation as `getProjectForActor`.
- A removed or departed creator gives 401 unauthorized with a message saying so. A suspended creator gives 403 seat_suspended with the existing message. Both apply on /v1 and on /mcp, after the rate-limit charge. A refused key does not update `last_used_at`.
- Webhook dispatch skips paused webhooks. The test endpoint answers 409 conflict with the reason. Nothing is deleted.
- The key and webhook lists return `created_by` ({id, name} or null) and `paused`. Project settings show "Created by <name>" and a Paused badge with a one-line reason.
- The copy changed in the removal and Leave dialogs, the README Teams section, the plan's defaults (with why the earlier default was reversed) and OpenAPI.

Seat decreases cannot race new invites.
- When `POST /v1/billing/seats` lowers seats, it first runs `UPDATE account_plans SET seats_purchased = n WHERE user_id = ? AND <seats used> <= n`. If that changes nothing, the answer is 409 with `{used}` counted again. Only then does it PATCH Polar. If Polar fails, the previous count is stored again only if the row still holds `n`. Raising seats keeps the old order.
- The invite insert also checks that `seats_purchased` is still at least the value it read. If seats were lowered in between, it reads them again, up to three times. Without this check an invite could read the old allowance and insert after the decrease's statement.

Seat decisions use Polar's live state.
- `POST /v1/billing/seats` first makes the checks the stored state can answer without Polar (not for sale, below the people holding seats). It then reads the subscription from Polar, applies it through `applySubscriptionState` (with the `modified_at` guard), checks again, and decides from that subscription's seats.
- Before an immediate upgrade, checkout reads and applies the subscription. After the switch it restores the seats that subscription had. If Polar does not know the subscription, the answer is 502 billing_unavailable.

Smaller items.
- The admin plan dialog shows the seats field only among the Enterprise limits, and sends `seats` only for Enterprise.
- README: turning billing on suspends members of existing teams until their owners buy seats or an admin sets Enterprise seats, with no data lost. This is in the Teams section and in the Polar go-live steps. Each person's requests use their own daily write budget (the Teams section and the rate-limit table).
- `GET /v1/invites` needs the read scope for a connected app.
- The device approval page says that the owner, or a member with access, can approve.
- The 402 seats message for Plus or Pro with no seats now reads "The <plan> plan has no seats yet: ... Add a seat on the Billing page to invite someone."

The Polar stand-in gained `failSeats` (seat PATCHes answer 500) and `hold(method)` (holds a subscription request until released), which make the race and failure tests deterministic.

## Decisions

- Creator access is computed inside the key lookup and the webhook queries with joins, so it costs no extra query and cannot drift from the member check: it uses the same `memberSeatSql` and `memberSuspended` helpers as `getProjectForActor`.
- The refusal of a paused key comes after the rate-limit charge, so a paused key cannot be used to send uncounted requests.
- `created_by` is stored for the owner too and treated as always active. The lists show `created_by: null` for the owner, so that only members' items are named.
- The stored-state checks run before the live Polar read, so Free and Enterprise accounts, and a decrease below the people holding seats, are refused without asking Polar, as before.
- For the restore after an upgrade, the comparison is with the seats read just before the switch, as asked, not with the stored count.
- The invite-side guard re-reads up to three times and then answers 402 with fresh figures. A retry is needed because a decrease that still leaves room should not refuse an invite sent at the same moment.
- The OAuth refusals on team routes are tested in process (the routes mounted as in `worker/index.ts`, with a database that fails if reached), because no MCP tool reaches team routes and /v1 does not accept OAuth tokens.

## Left undone or worth knowing

- Out of scope, as the brief says: review section 5 (unverified Polar behaviour), sending email, team commands in the CLI and MCP.
- A key whose creator is suspended gets the existing message, which reads "Your access to this project is paused...". For a CI key, "your" means the key's creator.
- If a creator's user row were gone, the lists would show that key or webhook with `created_by: null` and `paused: true`. The instance has no account deletion today, so this cannot happen yet.
- If the database fails while the decrease is being restored after Polar refused, the answer is a 500 instead of Polar's 502. The stored count is then the lowered one until the next webhook or seat change.
- Every seat change and every immediate upgrade now makes one more Polar request (the GET).
- No test covers the race on the invite side directly: the invite reads the old seats, a decrease commits, and then the invite inserts. That window has no Polar call to hold. The decrease side is covered deterministically, and so is an invite that arrives after the lower count is stored.
- The repository has no tsconfig. A scratch `tsc --noEmit` run with workers types reports only two errors, both outside this change: the `ExecutionContext` type in `worker/routes/catalog.ts` lines 554 and 717.
