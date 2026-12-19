# Account plan limits: implementation report

Date: 2026-12-19. Plan: `plans/261219-1639-account-plans-billing/plan.md` (account plans and limits).
Status: done. `npm test` passes (177 tests), and `wrangler deploy --dry-run` bundles.

## What was built

- `migrations/0009_account_plans.sql` adds a nullable `translations.words` column with a partial
  index on uncounted rows. It also adds `account_plans` (one row for every existing user, backfilled
  as Free for the current UTC month), `credit_grants` (unique `external_id`) and `billing_events`.
- `worker/plans.ts` holds the plan table, `billingEnabled`, `countWords`, `getAccountPlan` (creates
  the row, renews Free and Enterprise each calendar month), the words check and in-batch delta
  statement, the API key limit, credit reserve and refund, `setPlan`, `applySubscription`,
  `grantCredits`, `planLimitError` and the cron helpers.
- Enforcement: single, batch and import writes check words and move the owner's total in the same
  batch. Key, language and project deletes subtract their words in their own batch. `POST /translate`
  reserves credits before the model and refunds the ones it does not store; with billing on, its
  response gains `credits`, which is `null` when billing is off. Auto-MT, single and batch, reserves
  credits per target language and stops quietly. `POST /api-keys`, device approval and device
  collection enforce the key limit, and the count sits inside the INSERT condition. Signup inserts
  the plan row in the user's batch. The hourly cron backfills words (1,000 rows a run), recounts
  totals when billing is on and prunes billing events older than 30 days.
- `worker/types.ts`: optional `POLAR_*`, `BILLING_CONTACT_URL` and `ADMIN_EMAILS` bindings.
- OpenAPI: 402 `plan_limit` on the seven affected operations, the `credits` field on
  `TranslateResult`, and a "Plans" section in the description. No billing or admin routes were added.

## Decisions

- Account totals move only when billing is on. This keeps the exact `rows_written` the limits suite
  asserts and the cost of an instance without Polar unchanged. The cron recount corrects totals once
  billing is turned on.
- A write planned against a row with `words IS NULL` counts the words the planning read found,
  because SQL cannot count words. Deletes subtract only stored words, and the cron fixes the rest.
- Credits are reserved by a batch that selects the balances and runs a conditional UPDATE with
  RETURNING, which gives the exact split between buckets without a race. Plan credits are spent
  first.
- Refunds return purchased credits first, then plan credits only if the period has not renewed
  since the reservation, so a renewal cannot be topped up past its allowance.
- `/translate` answers 402 for credits only when some string fit today's character cap. Otherwise
  it keeps the existing 429 `quota_exceeded`.
- A device collection refused for the key limit leaves the approved request in place, so the client
  can collect once the owner revokes a key before the request expires.
- Plus or Pro without a `subscription_id` also renews by calendar month, so an account never stays
  stuck in an ended period.
- Enterprise defaults to unlimited words, 10,000 monthly credits and unlimited keys. Admins narrow
  these through overrides.
- `setPlan(db, env, userId, plan, overrides?, now?)` and `applySubscription(db, env, userId, update, now?)`
  take `env` in addition to the contract signature, because both return the `AccountPlan` that
  `getAccountPlan` builds, and that includes whether limits are enforced.
- `test/run.mjs` also passes `LOCODECK_TEST_POLAR_WEBHOOK_SECRET` (the `whsec_` value) to the
  billing-on suites, so the billing suite can sign webhooks without recomputing the secret.

## Tests

- `npm test`, second run: first group 141/141 (it includes 13 new unit tests in
  `test/core.test.mjs`), limits 22/22, writes 4/4, and the new plans suite 10/10 on the billing-on
  server (port 8789). The billing suite is picked up automatically once `test/billing.test.mjs`
  exists.
- The first full run had one failure in the device suite (test "an expired request cannot be decided
  or collected..."): a `wrangler d1 execute` call that the test makes exited non-zero with only the
  proxy warning on stderr. That code is untouched, and the failure did not come back on the rerun.
  It looks like a lock collision between parallel suites and the dev server.

## Not verified

- No Workers AI binding answers locally, so the tests cover the refusal before any model call and
  the refund after a failed call. The branches where the model succeeds (charging credits, storing
  output words, auto-MT fills) are asserted conditionally and ran only on the failure path here.
- The Polar side (webhooks, checkout, admin routes) is out of scope. `applySubscription` and
  `grantCredits` are covered only by unit tests against the in-memory stand-in.
- There is no TypeScript type check in the repository (no `tsc`). Types were kept consistent by
  hand, and the bundle and the Node type-stripping import of `worker/plans.ts` and `worker/core.ts`
  both succeed.
