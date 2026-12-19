# PR review fixes: early credit pack refunds, credits held by machine translation, the portal for pack buyers

## Outcome

All three defects are fixed, with tests, in three commits on `claude/peaceful-gauss-waai4l` (not pushed):

- `af0d29f` fix(translate): give back held AI credits when the call fails before storing
- `7cdeec1` fix(billing): apply a credit pack refund that arrives before its purchase
- `713404d` fix(billing): show the customer portal to credit pack buyers without a subscription

The full suite passes: 241 tests, none failing or skipped (first server 165, limits 22, writes 4; billing server: plans 16, billing 34). Every new test that covers changed behaviour was run against the code before its fix and fails there. `npx wrangler deploy --dry-run` bundles cleanly, and a strict `tsc` against `wrangler types` from a scratch tsconfig reports only the two `ExecutionContext` errors in `worker/routes/catalog.ts` that earlier reports already noted.

Files changed: `worker/billing.ts`, `worker/routes/transfer.ts`, `worker/openapi.ts`, `public/js/views/billing.js`, `test/billing.test.mjs`, `test/core.test.mjs`, `test/dashboard.test.mjs`, `README.md`. `worker/plans.ts` did not need a change.

## A refund delivered before its purchase

- `applyOrderRefunded` now takes the billing config. The pack's credits come from the purchase grant when it exists, else from `config.packs` for the order's product. An order that is neither (a subscription's order, an unknown product) still records nothing.
- Its batch inserts the refund grant exactly as before (one grant per refunded total under the `refund:<orderId>:` prefix, worked out in the statement from the order's recorded refunds). The balance update now also requires the order's purchase grant to exist when the batch runs.
- `applyOrderPaid` has its own batch instead of `grantCredits`: the account row insert, the purchase grant insert with `ON CONFLICT DO NOTHING`, and an update that adds the pack's credits plus the sum of the order's recorded refund grants, floored at 0, only when this batch inserted the purchase grant.
- Since D1 runs each batch as one transaction, one at a time, a refund either finds the purchase and moves the balance itself, or the later purchase subtracts it. Either order and any replay end with the same balance, and an early refund never touches the account's other credits.
- The prefix and the SQL summing an order's refunds are shared by both handlers (`refundPrefix`, `orderRefundsSql`). The JSDoc of both functions describes the new behaviour.

## Credits stranded by an error in POST /translate

- From the credit reservation to the write, one `try { ... } finally { refundCredits(held, batchCredits - spentCredits) }`. `spentCredits` becomes the credits of the translated strings only after `bulkUpsertTranslations` returns, so any throw before the store (characters reservation, its 429, the model's 502, `chargeWork`, the second quota read, the words limit, a database error) gives every held credit back, and after the store only the credits of failed or empty strings go back.
- The characters refund is unchanged: an inner `finally` gives back the characters of failed or empty strings right after the model calls, before the quota is read again, so `mt_quota` in the response still reflects it.
- The credits summary in the response is read after the `finally`, so after the refund.

## The portal for credit pack buyers

- One helper in `worker/billing.ts`, `portalAvailable(db, account)`: true with a subscription or a recorded `purchase` grant. `POST /v1/billing/portal` and `GET /v1/billing` both use it; admin grants alone do not count.
- `GET /v1/billing` adds `portal` (billing on only; with billing off it still answers `{enabled, admin}`). The OpenAPI `BillingAccount` schema, its example and the two operation descriptions mention it. The README's API table row for `GET /v1/billing` names the field.
- The Billing page renders the button through an exported `portalButton(account)`: shown when `portal` is true, labelled "Manage subscription" with a live subscription and "Invoices and payments" otherwise (no subscription, or one that ended). The error toast now says "Could not open the customer portal". README text that tells subscribers to choose Manage subscription stays true.

## Tests

- `test/billing.test.mjs`:
  - New: a half refund delivered before its 25,000 pack, then the purchase, then both replayed with the same and with new delivery IDs, ends at the pack less half; the later full refund takes the rest; a full refund first leaves the purchase adding nothing; another pack's 5,000 credits stay throughout. Grants are checked too.
  - The race test now also sends two refunds at once before the purchase, which then adds nothing.
  - The old "never credited" assertion is now explicit: refunds of a non-pack order and of a subscription order record no grant and take nothing, and a pack refund that arrives first leaves the balance unchanged until its purchase.
  - `portal` is false for a new Free account (in the existing deep-equal), true with a subscription, true for a pack buyer with `subscription: null`, and false with only an admin grant (whose portal request still gets 409).
  - Against the old `worker/billing.ts` on a running billing server, the two portal tests and the two early refund tests fail. The existing refund test passes on both versions, as intended.
- `test/core.test.mjs`: POST /translate runs in process over the SQLite stand-in for D1, with Workers AI and failing statements played by the test.
  - The characters reservation fails: every credit is back, no model call is made.
  - The second quota read fails after the model translated everything: every credit is back, nothing is stored, and the characters sent stay counted.
  - A regression test for the paths that already worked: one string stored, one failing and one empty keep 2 credits and report the balance after the refund; a first-string failure (502) and the words limit (402) give everything back.
  - The first two fail against the old route; the third passes on both.
- `test/dashboard.test.mjs`: `portalButton` shows no button without `portal: true`, "Manage subscription" with a live subscription, and "Invoices and payments" for a pack buyer without one or after it ended. It fails when the helper uses the old rule (`Boolean(account.subscription)`).

## Not covered

- `chargeWork` cannot throw in practice: `take` in `worker/limits.ts` swallows rate limiter errors. It sits inside the same `try`, but no test makes it throw. A database error inside the write's own batch is not simulated either; the words-limit refusal exercises the same exit from the write.
- `worker/limits.ts` uses a TypeScript parameter property, which Node's default type stripping refuses. The core suite therefore loads the route's modules through `module.registerHooks` with `stripTypeScriptTypes` in transform mode. Both are experimental in Node 22 and print an ExperimentalWarning; on a Node without them the three route tests are skipped.
- A refund whose purchase never arrives stays recorded as a grant without effect on the balance. Nothing reads grant totals, so it has no other effect.
- The Billing page was not opened in a browser; the button markup is checked in Node only.
