# Polar billing: implementation report

Date: 2026-12-19. Plan: `plans/261219-1639-account-plans-billing/plan.md` (billing and admin API).
Status: done. `npm test` passes on both servers (205 tests), and `wrangler deploy --dry-run` bundles.

## What was built

- `worker/polar.ts`: the Polar client. It picks the base URL from `POLAR_API_URL`, else the sandbox or production server, and sends `Authorization: Bearer`, `Polar-Version: 2026-10` and JSON. It covers product prices (first fixed, non-archived price, cached 10 minutes per isolate), checkouts, subscription switches and customer sessions. Failures become 502 `billing_unavailable`; a message keeps only Polar's error name, never the token or Polar's `detail`. The module also parses `POLAR_CREDIT_PACKS` and checks webhook signatures in both key forms with `crypto.subtle.verify`, which compares in constant time.
- `worker/billing.ts`: `GET /v1/billing/plans`, `GET /v1/billing`, `POST /v1/billing/checkout`, `POST /v1/billing/portal`, `POST /v1/billing/webhook`, and `GET /v1/admin/accounts`, `PATCH /v1/admin/accounts/:id`, `POST /v1/admin/accounts/:id/credits`. The shapes match the contract and the dashboard.
- `worker/index.ts` mounts both route groups. The `/v1/*` middleware skips the rate limit and the write budget for `POST /v1/billing/webhook`; the route charges a request that fails the signature check against its client address.
- `GET /v1/auth/config` gains `billing`.
- `worker/plans.ts` additions: the `SubscriptionPlanId` type, `AccountPlan.subscription_plan`, an optional `nextPlan` on `SubscriptionUpdate`, which `applySubscription` stores, and `listAccountPlans` (many accounts in one read query, no writes).
- `migrations/0009_account_plans.sql` gains `account_plans.subscription_plan`, put in 0009 at the coordinator's request.
- OpenAPI covers the eight routes, with tags Billing and Admin, schemas, examples, the `billing_disabled`, `billing_unavailable` and webhook signature responses, and a billing paragraph under Plans.

## Decisions

- `subscription.plan` in `GET /v1/billing` is the plan the subscription renews on: `pending_update.product_id` when Polar scheduled a switch, else the product. Polar's proration docs say `next_period` keeps the product until the next cycle, so the dashboard's "Changes to Plus" needs this column.
- A plan switch writes nothing locally and answers `{ changed, effective }`. The webhook stays the single source of plan changes, and an `invoice` upgrade is not granted before Polar confirms it.
- Webhook delivery: the signature is checked first, then the `webhook-id` is claimed in `billing_events`, then the event applies. A failure releases the claim, so Polar's retry applies it instead of being dropped as a duplicate.
- Statuses `active`, `trialing` and `past_due` keep the plan. Any other status, `subscription.revoked`, or a past `ended_at` ends it. `incomplete` (not paid yet) is ignored, so it cannot knock an account back to Free.
- With a live subscription, the same plan, a plan already scheduled, or a subscription set to end get 409. I chose the last one myself: resuming in the portal comes first, rather than leaving the result to Polar.
- The portal answers 409 to an account with no subscription and no purchase, because Polar has no customer for it.
- Refunds take back credits from the recorded purchase, never from the current config. A partial refund takes the share `refunded_amount / net_amount`, and refunds of one order add up to the pack at most. The balance never goes below 0.
- A failed price lookup is not cached, so the pricing page recovers as soon as Polar does.
- With billing off, `GET /v1/billing` answers `{ enabled: false, admin }`, so an admin can still reach the admin page.
- The admin search uses `instr` on the lowercased email (no LIKE wildcards) and orders newest first by `created_at`, then `rowid`. An empty `q` lists the 50 newest accounts.
- `creditPacks` lives in `polar.ts`, so Node can import it for unit tests (`limits.ts` cannot be type-stripped).
- `test/api.test.mjs`: an existing deep-equal on `/v1/auth/config` now includes `billing: false`.

## Tests

- `npm test`, second run: 149/149 in the first group (it includes one new billing-off test), limits 22/22, writes 4/4, plans 10/10, and billing 20/20 against the billing-on server with the Polar stand-in. The first run failed only on the old `/v1/auth/config` deep-equal, which is now updated.
- The rate limit test failed when the middleware exemption was removed, so it tests the change.
- Type check: the global `tsc` 6.0.2 against `wrangler types`, from a scratch tsconfig. The changed files are clean. The two errors in `worker/routes/catalog.ts` (ExecutionContext) were already there.

## Not verified

- Nothing ran against the real Polar API. Payload fields follow the brief and Polar's docs. In particular, `refunded_amount` is taken to exclude tax like `net_amount`; that comes from the schema descriptions, not from a real payload.
- That the `2026-10` value of `Polar-Version` is accepted (taken from the contract).
- Whether Polar would refuse to switch a subscription set to cancel at period end. The API answers 409 before asking.
- The `paused` and `trial_ended` statuses are treated as giving no access.
- Two `order.refunded` deliveries for one order with different totals, processed at the same moment, could each take back a share. The 0 floor bounds it.
- Setting a plan through the admin API does not cancel a Polar subscription. The OpenAPI text tells admins to cancel it in Polar.

## For the docs piece and the deploy

- Polar setup: webhook endpoint `<origin>/v1/billing/webhook` with events `subscription.*`, `order.paid` and `order.refunded`. Secrets: `POLAR_ACCESS_TOKEN` and `POLAR_WEBHOOK_SECRET`. Vars: `POLAR_PRODUCT_PLUS`, `POLAR_PRODUCT_PRO`, `POLAR_CREDIT_PACKS`, `POLAR_SERVER`, `BILLING_CONTACT_URL` and `ADMIN_EMAILS`.
- Migration 0009 now also adds `account_plans.subscription_plan`. It has not been applied anywhere persistent.
