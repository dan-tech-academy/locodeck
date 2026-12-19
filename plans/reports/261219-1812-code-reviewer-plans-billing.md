# Code review: account plans and Polar billing (main...claude/peaceful-gauss-waai4l)

## Verdict

Not ready to merge. One blocker: subscription webhooks are applied in whatever order they arrive, so a delayed retry can put a revoked account back on a paid plan with fresh credits. Polar's own documentation says delivery order is not guaranteed. Four major findings follow:

- The webhook claim can lose a payment for good.
- The words limit can be overshot by as many requests as a client sends in parallel, not by "one request" as documented.
- Admin rights hang on unverified email addresses.
- An admin-set Plus or Pro plan never renews its credits for an account that once had a subscription.

With billing off, behaviour is close to identical, with three exceptions: the CPU cost of counting words on every write (measured, impact on the Workers Free plan unverified), the backfill's D1 writes, and one webhook path that is no longer rate limited. The dashboard's handling of API strings and URLs is sound. The migration is safe to apply ahead of the deploy, and the old Worker keeps working on the new schema.

All tests pass: `npm test` (205 tests across both servers), `node --test test/core.test.mjs` (16) and `node --test test/dashboard.test.mjs` (11). None of them covers event order.

## Scope and method

- Diff: 47 files, +6,544/-218. I read every line of `worker/plans.ts`, `worker/polar.ts`, `worker/billing.ts` and `migrations/0009_account_plans.sql`, the diffs of `worker/core.ts`, `worker/index.ts`, `worker/device.ts`, `worker/routes/*.ts`, `cli/bin/locodeck.mjs` and `test/run.mjs`, plus the new and changed dashboard views and UI helpers.
- I checked every write and delete path for `translations`, `keys`, `languages` and `projects` by searching the worker for writes to those tables. There is no project ownership transfer route and no account deletion route, so I found no path that misses the words accounting.
- I reproduced findings with scratch scripts that import the worker modules into Node 22 over `node:sqlite`. They use the same harness as `test/core.test.mjs`, where a batch is one transaction as in D1. Nothing was written to the repository except this report.
- I checked Polar's delivery contract at https://polar.sh/docs/integrate/webhooks/delivery. It says: "Order isn't guaranteed. Read timestamps and statuses from the payload". Endpoints get 10 seconds to answer. Failed deliveries are retried 10 times with exponential backoff, up to 20 minutes apart.

## Blocker

### B1. Subscription events are applied without regard to order, so stale retries overwrite newer state

- Where: `worker/billing.ts:360-379` (`applySubscriptionEvent`) and `worker/plans.ts:727-761` (the not-ended path of `applySubscription`).
- What is wrong: every event that is not an end is applied as the current truth. That covers the plan, `subscription_id`, status, `cancel_at_period_end` and `subscription_plan`, plus full credits whenever the event reads as an upgrade. Nothing compares the event's recency with the stored state, even though Polar subscriptions carry `modified_at`. Nothing keeps a terminal state for a subscription ID, and nothing checks that the event's subscription is the account's current one. The code even spots an older event (`start < storedStart` at `plans.ts:729-733`) but only skips the period fields. It still applies the stale plan and status.
- Reproduced (verified):
  1. `subscription.active` (Plus) arrives, then `subscription.revoked` takes the account to Free with 100 credits. A delayed retry of an earlier event with `status: "active"` then arrives (for example the `subscription.canceled` sent at cancel time, or the original `subscription.active`). Result: `plan plus, credits 1000, status active`. The subscription is revoked, so no later event will ever correct this.
  2. Subscription A ends. The customer buys subscription B on Pro. A late active event for A then arrives. Result: `plan plus, subscription_id sub-A`, and plan credits capped from 10,000 to 1,000. The Billing page now switches plans against the dead subscription A, and Polar refuses with 502.
- Impact: a paid plan and monthly AI credits with no payment, after a refund, a chargeback or a failed renewal. Or a paying Pro customer silently downgraded. Polar retries a failed delivery for up to several hours, so one transient D1 error, deploy or timeout during an earlier event is enough.
- Fix: the most robust option is to treat each `subscription.*` event as a notification and apply the current state from `GET /v1/subscriptions/{id}`. That needs the `subscriptions:read` scope, which README step 4 does not list. If the payload stays the source of truth instead:
  - store the subscription's `modified_at` and ignore older events for the same ID;
  - make a terminal state final for that subscription ID;
  - ignore not-ended events for a subscription other than the stored one, unless the stored one is terminal and the event's subscription was created later.
  Add tests for each of the orders above.

## Major

### M1. Claiming the webhook-id before applying the event can drop a payment for good

- Where: `worker/billing.ts:466-477`.
- What is wrong: the claim `INSERT INTO billing_events` is committed on its own before `applyEvent` runs. If applying fails, the claim is released on a best-effort basis (`.catch(() => {})`). The claim survives with the event not applied in three cases:
  1. A D1 error makes the apply fail, and the release fails too (same cause).
  2. Polar's 10-second timeout hits. Polar disconnects and the runtime cancels the request after the claim and before the apply finishes.
  3. Polar sends a retry while the first attempt is still running. The retry gets 200 at once, so Polar marks the event delivered. The first attempt then fails and releases the claim, and no retry is left.
  In each case, every later retry, and a manual redelivery from Polar's dashboard (same webhook-id), answers 200 without effect.
- Scenario: a customer pays for a 25,000-credit pack, D1 hiccups during `grantCredits`, and the order is never credited. Only an admin grant by hand fixes it.
- Fix: the handlers are already idempotent. Purchases are keyed by order ID, refunds by refunded total, and replaying the same subscription event does not credit twice once B1 is fixed. So record the webhook-id after a successful apply, or inside the same D1 batch as the apply's writes. An alternative is a `processing` state with a timestamp that a later delivery may take over.

### M2. The words limit can be passed by any number of parallel requests, not by one

- Where: `worker/plans.ts:363-369` (`checkWords`) and `worker/core.ts:163-167`. The claim is at `worker/plans.ts:12-13` and `README.md:427`: "two requests racing at the limit can pass it by the size of one of them".
- What is wrong: each request checks `words_used` from its own read and then adds its exact delta in its batch. N requests in flight together all see the same total.
- Reproduced (verified): 8 parallel `writeCells` calls on a Free account (20,000 words), each adding 15,000 words, all succeed. `words_used` ends at 120,000.
- Real-world bound: the API allows 100 units per 10 seconds per account and a write costs 2. So about 50 imports of 2,000 entries each can start together, and each may add up to the remaining allowance. Data is never deleted, so the excess stays. The hourly recount only blocks later writes.
- Fix (verified pattern): guard inside the same batch. Make the delta `UPDATE` set `words_used = NULL` when the write adds words and the new total would exceed the limit, which is passed as a parameter. For example, `SET words_used = CASE WHEN delta > 0 AND words_used + delta > ?limit THEN NULL ELSE max(0, words_used + delta) END`. The NOT NULL constraint then aborts the whole batch, and I confirmed that nothing is written. Map `NOT NULL constraint failed: account_plans.words_used` to the 402.
- This bound was an orchestrator default, not a user decision. If it stays, the code comment and README must say that the overshoot grows with the number of concurrent requests.

### M3. Instance admin rights are granted to whoever registers an address in ADMIN_EMAILS first

- Where: `worker/billing.ts:79-83` (`isAdminEmail`) and `worker/billing.ts:483-487` (`requireAdmin`). Sign-up at `worker/routes/auth.ts:18-59` accepts any address that passes a regex. The repository has no email verification and no route to change an email.
- Scenario: the operator follows README step 6 and lists an address whose owner has no account on the instance yet. That covers a new instance, a colleague, or a typo. Whoever signs up first with that address becomes an instance admin. They can then:
  - list the email and name of every account (`GET /v1/admin/accounts` with an empty `q` returns the 50 newest, and `q` searches the rest);
  - put any account, their own included, on Enterprise with unlimited limits;
  - grant 10,000,000 credits per call, which the operator pays for in Workers AI.
  The admin routes also work with billing off, so this applies to every self-hosted instance that sets `ADMIN_EMAILS`.
- Fix: identify admins by user ID (for example `ADMIN_USER_IDS`), or verify email ownership before honouring the list. At minimum, the README must say to sign up with each admin address before adding it, and admin actions should be logged.

### M4. An admin-set Plus or Pro plan never renews for an account that once had a Polar subscription

- Where: `worker/plans.ts:214-217`. `renewsByCalendar` only treats `subscription_id === null` as having no subscription. An ended subscription leaves its ID in place (`worker/plans.ts:706-722`).
- Reproduced (verified): a subscription ends, so the account is on Free with `subscription_id` sub-A. An admin sets Plus, which gives 1,000 credits for December, and the account spends them. In February, `getAccountPlan` still reports the period 2026-12-01 to 2027-01-01 and 0 credits.
- This contradicts `README.md:447`: "An admin can also put an account on Plus or Pro without a subscription; its credits then renew each UTC calendar month."
- Fix: renew by calendar month when the plan is Free or Enterprise, or when the stored subscription is not live (status not active, trialing or past_due).

## Minor

### m1. The webhook path is the one /v1 path that is never rate limited, billing off included

- Where: `worker/index.ts:74-75` and `worker/billing.ts:442-444`. The middleware skips `chargeRequest` for every `POST /v1/billing/webhook`, but the route only charges after a failed signature check.
- What is wrong: with billing off, the route answers 404 `billing_disabled` without charging. With billing on, a body over 1 MiB gets 400 without charging. Meanwhile `resolveActor` still makes a D1 read for any `Bearer ldk_pat_...` header.
- Impact: on a self-hosted instance this path is a new unmetered way to spend Worker requests and D1 reads, which is a change from before.
- Fix: exempt the path only when `billingEnabled(env)`, and charge every refusal that happens before a valid signature.

### m2. Editing a row whose words were never counted under-counts the account

- Where: `worker/plans.ts:387` (`COALESCE(t.words, c.found)`) and `worker/core.ts:144`.
- What is wrong: a row stored before the migration (words NULL) was never in the total, yet the delta subtracts its old words. `releaseWords` follows the opposite, correct rule.
- Reproduced (verified): a 5-word legacy row is edited to 7 words. `words_used` becomes 2 while the stored count is 7. The next hourly recount corrects it.
- Fix: use `c.words` when `t.words IS NULL`.

### m3. The backfill costs D1 writes on billing-off instances, outside the write budget

- Where: `worker/index.ts:145`, `worker/plans.ts:818-836` and the partial index at `migrations/0009_account_plans.sql:11`.
- What is wrong: each hourly run updates up to 1,000 rows. Each update also removes an entry from the partial index, which D1 bills as a written row. That is about 2,000 rows an hour, or 48,000 a day, until every legacy row is counted. Building the index at migration time also writes one entry per existing translation.
- Impact: `README.md:392` tells Free-plan operators to leave about 50,000 of the 100,000 daily rows for writes the budget does not count. The backfill alone nearly uses that up.
- Fix: run the backfill only while billing is on (the totals matter only then), or make the chunk smaller. State the one-time cost in the upgrade notes.

### m4. A revocation is ignored when its product is no longer configured

- Where: `worker/billing.ts:364`. The `planOfProduct` gate also applies to events that end a subscription.
- Scenario: the operator points `POLAR_PRODUCT_PLUS` at a new product. Subscribers still on the old product never return to Free when revoked, and never get renewal credits.
- Fix: apply an end event whenever its `subscription_id` matches the stored one, whatever the product.

### m5. Two partial refunds processed at the same time can take back more than the pack

- Where: `worker/billing.ts:400-425` (already noted in the implementation report).
- What is wrong: both deliveries read `taken = 0`. The floor at 0 bounds the damage, but the excess can come out of other purchased credits.
- Fix: insert the refund grant with a condition on the SUM of earlier refunds, in the same statement.

### m6. One failing cron task skips the tasks after it

- Where: `worker/index.ts:145-147`. A throw in `countUncountedWords` skips `recountWords` and `pruneBillingEvents`.
- Fix: catch and log each task on its own.

## Nits

- A downgrade waiting for the next period cannot be cancelled from the dashboard: picking the current plan answers 409 (`worker/billing.ts:243-246`). Polar supports clearing it with `pending_update: null`.
- Checkout and portal addresses may be `http:` (`worker/polar.ts:114`, `public/js/plans.js` `safeUrl`). Require `https:` unless `POLAR_API_URL` points at a test stand-in.
- `GET /v1/billing/plans` is public, and failures are not cached. During a Polar outage, each request makes 2 plus one per credit pack calls to Polar, each with a 10-second timeout.

## Suspicions (measured or plausible, not verified end to end)

### S1. Counting words on every write may exceed the Workers Free CPU limit with billing off

- Where: `worker/core.ts:142-144` and `worker/plans.ts:84-89`.
- Measured in Node 22 (V8 with ICU, as in workerd):
  - `countWords` on 2,000 strings of about 115 characters (a full import) takes about 25 ms. Parsing and ICU validation of the same import take about 4 ms.
  - 500 strings of about 1,150 characters take about 51 ms.
  - One 100,000-character text takes about 8 ms, and twice that when it replaces a legacy row, because `found` counts the old text too.
  - One cron backfill chunk takes about 12 ms.
- Impact: the README supports the Workers Free plan, which allows 10 ms of CPU per invocation. Imports, batch writes and long saves that fit before could start failing with "exceeded CPU" on a self-hosted instance that never turns billing on. I did not reproduce this in workerd under Free limits.
- Fix: skip counting while billing is off, storing NULL and letting the backfill count once billing is on. Or count space-delimited scripts with a cheap splitter and keep `Intl.Segmenter` for CJK and Thai.

### S2. Parallel checkouts can create two live subscriptions

- A Free account that opens checkouts for Plus and Pro in two tabs may end up with two live subscriptions. Whether Polar allows that depends on an organization setting for multiple subscriptions per customer.
- If it does, the account follows whichever event arrived last while both subscriptions bill. The README setup does not mention the setting.
- Fix: document the setting, or ask Polar for the customer's live subscriptions before opening a plan checkout.

### S3. The hourly recount reads every translation

- `recountWords` reads every translation, key and project each hour while billing is on. The query plan uses indexes throughout. This is fine on D1 Paid, but reads grow linearly with the data.

## Checks against the six focus areas

1. Accounting:
   - Every path that writes or deletes translations sets or releases words: single and batch upsert, import, `/translate`, auto-MT fill, and key, language and project deletes. Clears and shortening lower the total, and review changes nothing.
   - Duplicates within a request are removed by the batch route (by namespace, key and lowercased language) and by import (by key), so the delta cannot count a cell twice.
   - Credits are reserved atomically and plan credits are spent first. Refunds return purchased credits first, and plan credits only within the same period. `/translate` and auto-MT refund on model failure, empty output, a refused write and a daily cap refusal.
   - Every statement binds at most 13 parameters. Lists travel as one JSON parameter, and each write path's account update is in the same batch as its cells.
   - Defects: B1, M2, M4, m2.
2. Billing off: no new refusals, no account writes, no `getAccountPlan` calls, and no billing UI. The sidebar links stay hidden, and `/translate` and the CLI JSON only gain a `credits: null` field. Sign-up writes one more row. Exceptions: m1, m3 and S1.
3. Webhooks:
   - The signature check is correct: both key forms, HMAC compared in constant time with `crypto.subtle.verify`, a 5-minute window and at most 8 candidate signatures.
   - A forged or unsigned payload changes nothing. Bodies over 1 MiB are refused before parsing.
   - Duplicates are harmless.
   - Defects: order and retries (B1) and the claim (M1). Customers are mapped to users through the external ID set by checkout, and unknown users are ignored with 200.
4. Authorization:
   - Checkout and portal act on the caller's own account and need a signed-in session; connected apps and project keys are refused.
   - The admin `:id` routes have no IDOR beyond the admin check itself. Project API keys and connected apps with the `translate` scope spend the owner's credits, as designed.
   - Defect: M3.
5. Dashboard:
   - Every new view builds markup through the escaping `html` tag.
   - The error boxes that moved from `textContent` to `innerHTML` go through `errorDetail`, which escapes.
   - Plan card heading IDs are sanitised. Checkout, portal and contact URLs pass through `safeUrl` or `contactUrl` before `location.assign` or `href`.
   - `plan_limit` gets an Upgrade action in toasts, dialogs, error states, the import box, the grid editor and the device page. There is no import cycle with `router.js`.
6. Migration:
   - `ADD COLUMN` with a NULL default does not rewrite the table.
   - The new tables are additive, and the Free rows for existing users use the same ISO time format as the code. The previous Worker runs unchanged on the new schema (rows it writes get counted later), so rollback needs only a redeploy.
   - Cost: the partial index initially holds every existing translation (m3).

## Recommended actions, in order

1. Fix B1, and add tests for a stale active event after a revoke and an old subscription's event after a new one.
2. Fix M1 by recording the webhook-id after a successful apply.
3. Decide M3 with the user (admin by user ID, or document "sign up first"), and fix M4.
4. Either add the in-batch guard from M2 or correct the documented bound.
5. Settle S1 by running an import of 2,000 entries on a Workers Free deploy, or skip word counting while billing is off. Then decide m3 the same way.
6. Do m1, m2, m4, m5 and m6, and the nits.

## Plan follow-ups (for the lead; plan files not edited)

- Acceptance 1, 2, 4 and 6 are met by the test suites as far as I checked.
- Acceptance 3 is not met: "change plans and credits correctly and once" fails under out-of-order delivery (B1), and once can become never (M1).
- Acceptance 5: I did not do the browser checks, and the dashboard report says that nothing ran against the real backend.
- Acceptance 7 and 8 are pending.

## Metrics

- Type checking: the repository has no type checker (wrangler bundles with esbuild), so no figure.
- Tests: 205 passing in `npm test` (both servers), 16 in core and 11 in dashboard. No test covers event order, concurrent writes at the limit, or renewal of an admin-set plan.
- Linting: no linter is configured.

## Unresolved questions

- Does production run on Workers Free or Workers Paid? That decides the severity of S1 and m3.
- Is an overshoot that grows with parallel requests acceptable (M2), or should the limit be exact?
- Should admins be identified by user ID instead of email (M3)?
