# Review of the fixes after the first code review (d911513..claude/peaceful-gauss-waai4l)

## Verdict

Ready to merge as far as these fixes go. Every decided fix is in place and has tests, and I found no new blocker and no new major defect. Four minor findings remain, two of them reproduced:

- N1. At the words limit, a write that shortens a translation that was never counted is refused with 402. So is a write that only changes its state through `PUT /translations`. This comes from the decided m2 rule combined with the new guard, and it goes against the user's decision that shortening keeps working over the limit. The lead should decide whether to accept it (the README states the rule) or guard on the change in stored words.
- N2. Two states of one subscription that were read on either side of a change can still be applied in the wrong order. Polar's 2026-10 reference says a revocation after failed payment retries leaves the status `unpaid`, and `FINAL_SQL` does not include `unpaid`. So a stale `past_due` state applied after that revocation puts the account back on Plus with full credits, and nothing corrects it later. The timing window is narrow.
- N3. Rows written while billing is off are never counted if billing is switched off and on again between two cron runs after the counting pass has completed.
- N4. A subscription that Polar answers 404 for is ignored without a log line, and its delivery is recorded.

With billing off, the fixed request paths write and count nothing beyond what `main` does. The only additions are two hourly statements that write no rows, plus the one-time migration.

Tests:

- `npm test` on ports 8828 to 8830 passed 226 tests in five groups: 155, 22, 4, 14 and 31. None failed or was skipped. The state folders were deleted afterwards.
- `node --test test/core.test.mjs` passed 20, with 1 skipped (the test that needs the server).
- `node --test test/dashboard.test.mjs` passed 11.

## Scope and method

- Diff: `git diff d911513..claude/peaceful-gauss-waai4l`, 18 files. I read the changed regions of `worker/plans.ts`, `worker/core.ts`, `worker/billing.ts`, `worker/polar.ts`, `worker/index.ts`, `worker/routes/auth.ts`, `worker/routes/catalog.ts`, `worker/openapi.ts` and `migrations/0009_account_plans.sql`, plus the test and README changes.
- I also read the code the fixes rely on without changing it: the `/translate` refund path in `worker/routes/transfer.ts`, `grantCredits`, `listAccountPlans`, `releaseWords` and `apiKeyLimit`. For the billing-off comparison I diffed the write, sign-up and cron paths against `main`.
- Reproductions ran in scratch scripts that import the worker modules into Node 22 over `node:sqlite`, with the same D1 stand-in as `test/core.test.mjs` (a batch is one transaction). Nothing in the repository was changed except this report.
- I checked Polar's reference for `GET /v1/subscriptions/{id}`. The status values are incomplete, incomplete_expired, trialing, active, past_due, canceled, unpaid, paused and trial_ended. The response carries `customer.external_id`, `metadata`, `pending_update`, `modified_at`, `ended_at` and `current_period_start`.
- I checked the 2026-10 reference for `subscription.revoked`. It says the event "happens when the subscription is canceled or payment retries are exhausted (status becomes `unpaid`)".

## First-round findings

### B1. Subscription events applied out of order: fixed, with a narrow residual race (N2)

- `applySubscriptionEvent` (`worker/billing.ts:367-391`) ignores the payload. It reads the subscription with `getSubscription` (`worker/polar.ts:232-241`) and applies what Polar returns.
- `applySubscription` (`worker/plans.ts:746-818`) makes each decision in SQL against the row as the statement finds it:
  - An end moves the account to Free only from a live state of the stored subscription (`plans.ts:765`).
  - The end of a different subscription changes nothing (`WHERE subscription_id IS NULL OR subscription_id = ?1`).
  - A live state never overwrites the same subscription's stored `canceled` or `incomplete_expired` (`plans.ts:804`).
- Both orders from the first review are covered by server tests: "a late active event after a revocation leaves Free" and "a late event of an ended subscription changes nothing once the account has a newer one". The headers of the fetch are checked as well.
- Remaining: a state read before a change and written after a newer one still wins when the stored status is not final. See N2.

### M1. Webhook-id claimed before the event applied: fixed

- `billing.ts:506-512` checks `billing_events`, applies the event, and only then records the id with `ON CONFLICT DO NOTHING`. A failed apply records nothing, so Polar's retry and a manual redelivery both apply the event.
- The handlers are idempotent under concurrent duplicates:
  - Purchases: `grantCredits` puts the grant (unique `external_id`) and the balance change in one batch. The balance changes only when that batch's own grant row exists.
  - Refunds: one statement inserts the refund only while the order's earlier refunds are below the target. The balance update checks for that row.
  - Subscriptions: the credit decisions are taken in SQL. A second application of the same state is neither a new period nor an upgrade, so it only caps the credits.
- Tests: "a delivery that fails is not recorded, and Polar's retry of it applies the event", "the same subscription state applied again, in turn or at once, gives its credits once", and "two partial refunds of one order processed at once".

### M2. Words limit overshot by parallel requests: fixed

- `wordsDeltaStatement` and `fillWordsStatement` set `words_used` to NULL when the write adds words and the new total would pass the limit (`guardedTotal`, `plans.ts:411-413`). The NOT NULL constraint then aborts the whole batch. I checked that the column uses the default ABORT conflict resolution (`migrations/0009_account_plans.sql:33`).
- Each write path maps the abort and returns credits where it must:
  - Single upsert, batch upsert, import and `/translate` all go through `runBatch` (`worker/core.ts:198-205`), which turns the abort into the 402 (`core.ts:193`).
  - The `writeCells` retry rethrows the 402, because only `UNIQUE constraint failed: keys.` is retried.
  - `/translate` returns the translated strings' credits when the write throws (`worker/routes/transfer.ts:343-349`).
  - Auto-MT returns quietly on the abort (`worker/routes/catalog.ts:802`), and the outer `finally` returns that language's credits because `kept` is still false (`catalog.ts:821`).
  - No other code writes `translations.text`. I searched the worker for INSERT and UPDATE statements on translations.
- The guard cannot fire for a counted row that is shortened or kept: it requires `delta > 0`. For an uncounted row it can, see N1.
- Tests: "8 parallel imports ... exactly 4 successes", the trigger-based guard test in `test/plans.test.mjs`, and three in-process tests in `test/core.test.mjs`.

### M3. Admin rights for whoever registers a listed address first: fixed

- Sign-up refuses a listed address after the same user lookup, with the same 409 body as a taken address (`worker/routes/auth.ts:52`), and before the password is hashed.
- `isAdminEmail` and sign-up use the same normalisation: sign-up lowercases the address, and `isAdminEmail` trims and lowercases. So any variant that `requireAdmin` would accept is refused at sign-up. That includes characters that lowercase to ASCII, such as the Kelvin sign.
- No other code inserts users or changes an email.
- Plan changes and credit grants log one JSON line with user IDs only (`billing.ts`, `logAdminAction`).
- The test compares the listed-address answer with the taken-address answer in two cases. The log line has no test, as the developer said.

### M4. Admin-set Plus or Pro never renewed after a subscription ended: fixed

`renewsByCalendar` (`plans.ts:222-230`) now also renews when the stored status is not active, trialing or past_due. It is covered by a table of statuses in `test/core.test.mjs` and by a server test through `GET /v1/billing`. `listAccountPlans` uses the same function, so the admin list agrees.

### m1. Webhook path never rate limited: fixed

- The exemption applies only while billing is on (`worker/index.ts:71`). In that case no credentials are resolved for the path.
- With billing on, a body over 1 MiB and a bad or stale signature are both charged against the client address (`billing.ts:479-488`).
- With billing off the path is charged before its 404, as on `main`, where it is an unknown endpoint.
- Tests exist for both cases.

### m2. Editing an uncounted row under-counted: fixed, with a side effect (N1)

`CELLS_DELTA` (`plans.ts:398-404`) adds the full new words for a row whose `words` is NULL, and the early estimate does the same (`core.ts:160`).

### m3 and S1. Costs with billing off: fixed

- Words are counted only with an account (billing on) in `core.ts`, `catalog.ts` and `transfer.ts`. With billing off, every insert and update stores NULL words, and no account statement is sent.
- There is no partial index on `words`.
- The cron counts and recounts only while billing is on. With billing off it runs `forgetWordsCursor`, a DELETE by primary key that writes no rows when no cursor exists.
- With billing off, sign-up writes only the user row. `recountWords` adds the missing Free rows while billing is on, in the same batch as the recount.
- See "Billing off compared with main" below for the comparison with `main`.

### m4. Revocation ignored for an unconfigured product: fixed

`billing.ts:377` applies an end whatever the product. `SubscriptionUpdate.plan` may be null only when the subscription ended, which `applySubscription` checks. There is a test.

### m5. Concurrent partial refunds: fixed

The refund INSERT works out the amount from the order's refunds recorded so far, in the same statement, and inserts only a positive amount. I checked the SQL: the upsert on `INSERT ... SELECT` has the WHERE clause that SQLite requires. A concurrent server test covers it.

### m6. One failing cron task skipped the rest: fixed

`index.ts:149-163` runs each task in its own try/catch and logs a JSON line. A server test makes counting fail with a trigger and checks that the recount and the pruning still run.

### Nits from the first round

- https-only Polar addresses unless `POLAR_API_URL` is set: fixed in `addressIn` (`worker/polar.ts`), with a unit test.
- 60-second cache of price failures: fixed in `productPrice`, with a unit test and a server test.
- Cancelling a scheduled downgrade: deferred to issue 12 by decision, so not expected here.
- S2 (several live subscriptions): README step 1 now tells operators to keep "Allow multiple subscriptions" off.

## Billing off compared with main

I compared the branch's billing-off request paths with `main`:

- Writes: the planning read also selects `words`, and the cell statements bind NULL to it. The row count is the same, and `words` has no index. No `Intl.Segmenter` runs.
- Deletes: `releaseWords` returns no statement without an account.
- `/translate` and auto-MT: no credit read and no word count.
- API keys and device collection: `apiKeyLimit` returns null before any read.
- Sign-up: a batch of one INSERT. The only new work is the `isAdminEmail` string comparison.
- Cron: two statements per hour that write no rows: `forgetWordsCursor`, and `pruneBillingEvents` over an empty table through its index. `main` has neither. This is negligible, but it is not literally nothing.
- One-time cost: migration 0009 still inserts a Free row for every existing user. That is a one-time cost, not a per-request one.

## Dashboard and admin list for an account without a plan row

- With billing off, the dashboard never calls `GET /v1/billing` (`public/js/shell.js`). The admin list builds a Free entry for a missing row (`listAccountPlans`).
- Admin plan changes create the row through `getAccountPlan`, and admin grants through `accountPlanInsert` in the grant's batch.
- With billing on:
  - `GET /v1/billing`, writes, credits, API keys and subscription webhooks all go through `getAccountPlan`, which creates the row.
  - Purchases go through `grantCredits`, which inserts the row.
  - A refund needs an earlier purchase, so its row exists.
  - A delete for an account without a row changes nothing, which is correct because such an account has no counted words.
- I found nothing that breaks.

## New findings

### Blockers

None.

### Majors

None.

### Minor

#### N1 (verified). Shortening an uncounted translation at the limit is refused

- Where: `worker/plans.ts:398-404` (`CELLS_DELTA`, the `t.words IS NULL` branch), `worker/core.ts:156-161` (the early estimate) and the guard at `plans.ts:411-413`. `test/core.test.mjs`, in the test "changing a row whose words were never counted adds its new words in full", asserts the refusal.
- Scenario 1 (reproduced in-process with `bulkUpsertTranslations`):
  - The account is Enterprise with `words_limit` 10 and `words_used` 8. A row stored before migration 0009 holds "a b c d e f": 6 words, with `words` NULL.
  - Shortening it to "a b c" gets 402 `plan_limit`, with `needed` 3 and `used` 8, and nothing is written. The stored text would have dropped by 3 words.
- Scenario 2 (reproduced): with `words_used` 9 and a 2-word uncounted row, a `PUT /translations` with the same text and `state: "reviewed"` gets 402 with `needed` 2. The dashboard and the CLI approve through `/translations/review`, which this does not affect.
- Why it matters:
  - `plan.md` records the user's decision that reading, export, deleting and shortening keep working over the limit.
  - Uncounted rows are every row written before billing is on, and the pass counts only 1,000 of them an hour. So this happens mostly in the days after billing is switched on in production. That is when the counters climb past the limits, and users try to make room.
  - Deleting and clearing still work.
- Fix options:
  - Keep m2's accounting for the total, but guard on the change in stored words. Carry the read's word count of the old text for uncounted rows again (only while billing is on), and use it only in the guard and the early check. For example: `growth = SUM(CASE WHEN t.id IS NULL THEN c.inserts * c.words WHEN t.words IS NULL THEN c.words - c.found ELSE c.words - t.words END)`, firing only when `growth > 0`. The total still moves by `CELLS_DELTA`.
  - Or accept the behaviour. Then "At the words limit" in the README should say plainly that shortening a translation not counted yet counts as adding its words. This touches a user decision, so the lead decides.

#### N2 (verified in-process; reaching it needs two deliveries straddling a change). A stale state can win after a revocation for unpaid, and after a plan switch

- Where: `worker/plans.ts:719-720` (`LIVE_SQL` and `FINAL_SQL`), `plans.ts:804` (the non-ended WHERE), and `worker/billing.ts:370-375`.
- Scenario 1 (reproduced with `applySubscription`):
  1. The account is on Plus through sub-A, with status `past_due` and its credits spent.
  2. Delivery Y reads `unpaid` (the revocation after failed retries) and applies it: Free, 100 credits.
  3. Delivery X read `past_due` just before the revocation and writes after Y: the account is back on Plus with 1,000 credits and status `past_due`.

  The revocation's own events were the last ones, so nothing corrects this. `past_due` counts as live, so the M4 calendar renewal does not apply either, and the account keeps Plus's words and key limits indefinitely.
- Scenario 2 (reproduced; the developer reported it too): after an upgrade to Pro is applied, a state read before the upgrade sets Plus with 1,000 credits until the next event, which may be the next renewal.
- Polar also has `paused` and `trial_ended`. The code treats both as ended but not as final.
- Fix:
  - Store Polar's `modified_at` for the subscription. Apply a state of the same subscription only when it is not older than the stored one, in both UPDATEs. For example: `AND (subscription_id IS NOT ?6 OR subscription_modified_at IS NULL OR julianday(?new) >= julianday(subscription_modified_at))`.
  - The polar-billing report says migration 0009 has not been applied anywhere persistent, and the words fix already edited it in place, so the column can go into 0009 now.
  - At minimum, add `'unpaid'` to `FINAL_SQL`, since Polar's reference describes it as the status of a revocation.

#### N3 (verified by code and an existing test). Words written during a short billing-off window are never counted

- Where: `worker/index.ts:153` and `worker/plans.ts:890-925`.
- Scenario:
  1. The counting pass has completed.
  2. The operator deploys with billing off, for example after a broken secret, and switches it back on 30 minutes later. No cron run sees billing off.
  3. Writes in that window store NULL words, including updates of rows that had a count.
  4. The cursor still reads `complete`, so those rows are never counted. The account totals stay low by their words until each row is edited.

  The core test "a complete pass reads nothing more" shows that the pass ignores such rows. The developer listed this under "Not confirmed".
- Impact: free storage for the words written in the window. No data loss and no wrong refusals.
- Fix: the cheapest is to document in "Turn on plans and billing with Polar" that after any billing-off period the operator should run `DELETE FROM billing_state WHERE name = 'words_cursor'`, so the pass starts again. An automatic alternative is to store the Worker version that last ran the pass (version metadata binding) and restart the pass when it changes. That re-reads the table at 1,000 rows an hour after each deploy, which costs reads only.

### Nits

- N4. A subscription that Polar answers 404 for is ignored silently, and its delivery is recorded (`worker/polar.ts:104-107`, `worker/billing.ts:370-371`).
  - When the token belongs to another organization, every subscription delivery is signed correctly but changes nothing, and nothing is logged.
  - A redelivery from Polar's dashboard after the token is fixed is also ignored for 30 days, because the webhook-id is recorded.
  - Checkout and prices would fail too in that setup, so the operator would likely notice.
  - Fix: log a warning with the path and status, and consider not recording the delivery on a 404.
- Stale comments. `migrations/0009_account_plans.sql:20` and `worker/plans.ts:200-201` say sign-up inserts the plan row, and `plans.ts:248-249` says a missing row means the migration missed it. With billing off, sign-up now writes no row.
- The live-status set exists three times: `billing.ts:226`, `plans.ts:217` and `plans.ts:719`. A change to one, for example if Polar's `paused` should count as live, would silently disagree with the others. Export one constant and build `LIVE_SQL` from it.
- `getSubscription` uses the general 10-second timeout (`polar.ts:19`), which equals Polar's delivery timeout. When Polar's API is slow, the delivery times out on Polar's side before the Worker answers 502. Thanks to M1 this is harmless, but a timeout of about 5 seconds for this call would give Polar a clear failure.

### Suspicions (not verified)

- `subscription.revoked` no longer ends a subscription by itself (`billing.ts:375`). Polar might answer the GET from a replica that lags behind the webhook. Then a revocation would be read as the earlier live state, and no later event would correct it. Revocation is terminal, so treating `type === "subscription.revoked"` as ended for the fetched subscription would be safe in any order. I did not find Polar documentation on read consistency.
- The 402 mapping matches the error text `NOT NULL constraint failed: account_plans.words_used`. That is confirmed locally, not on remote D1. If the text differed there, the write would fail with 500 and still store nothing, so the limit holds either way. Check it once after the first deploy with billing on.
- The cursor relies on stable rowids, as the developer noted. D1 does not expose VACUUM, so the risk looks low.

## Recommended actions, in order

1. Decide N1 with the user's shortening decision in mind. Either guard on the change in stored words, or document the exception in the README.
2. Add `'unpaid'` to `FINAL_SQL`. Preferably also store `modified_at` in 0009 and compare it, which closes N2 entirely.
3. Document the cursor reset for N3.
4. Do the nits: the 404 log line, the stale comments, one live-status constant, and a shorter timeout for `getSubscription`.

## Plan follow-ups (for the lead; plan files not edited)

- Acceptance 3 is met for duplicates, retries and the reordering cases the first review raised. N2 is a narrow residual case.
- Acceptance 7: `npm test` passes, and this review leaves no blocker.
- The plan's contract sections still describe the earlier design:
  - "sign-up inserts one in the same batch as the user";
  - "Every write path sets it" for `translations.words`;
  - the hourly cron row of the enforcement table ("count NULL words (bounded)").

  They are stateful records, but the lead may want to align them with the decisions.

## Metrics

- Type checking: the repository has no type checker configured.
- Tests: 226 passing in `npm test` (155, 22, 4, 14 and 31 per group). `node --test test/core.test.mjs` passes 20 with 1 skipped, and `node --test test/dashboard.test.mjs` passes 11.
- Linting: no linter is configured.

## Unresolved questions

- Can a subscription with status `unpaid` become active again in Polar? The 2026-10 reference reads as no, which makes adding it to `FINAL_SQL` safe.
- N1: should shortening an uncounted translation pass at the limit, as the user's decision says, or is the documented rule enough?
