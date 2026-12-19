# Fifth review: the fixes for the pull request bot's findings (dc93b0b..b117f85)

Saved by the orchestrator from the reviewer's hand-back; the reviewer's run could not write files.

## Verdict

All three fixes are correct for the cases they target, with no blocker in production code. The refund and purchase logic ends at the same balance in every ordering and replay tried, including a purchase that commits between a refund's read and its batch; the rewritten refund SQL computes the same as the old statement; the translate route returns every held credit on every error path that could be triggered, and its 402, 429 and 502 responses are unchanged. One major finding concerns the test suite only; three minor findings and four nits follow.

Checks run by the reviewer: `node --test test/core.test.mjs` (29 pass, 1 skipped, also on Node 24), `node --test test/dashboard.test.mjs` (12 pass), a strict `tsc` against `wrangler types` (only the two known `ExecutionContext` errors in `worker/routes/catalog.ts`), and in-process webhook and route reproductions on copies of the tree at b117f85, with and without each fix.

## Major

1. `test/core.test.mjs`: on Node 26 the in-process route tests make the whole core suite fail instead of being skipped. The hook called `stripTypeScriptTypes(source, { mode: "transform" })`, and Node 26 removed the transform mode; the guard only checked that the functions exist. Only erasable syntax is stripped, so the constructor parameter properties in `worker/limits.ts` throw and the top-level import rejects. Verified by simulation (a shim forcing strip mode). Fix: make `worker/limits.ts` use plain fields and drop the hook.

## Minor

2. `worker/billing.ts`: a refund recorded before its purchase sizes the pack from `POLAR_CREDIT_PACKS` when it arrives, and the purchase adds the size configured when it arrives. If the operator resizes the pack in between, the purchase can net below 0 and take the account's other credits (or credit a fully refunded order). Verified in-process. Fix: limit the purchase's net to 0 at least.
3. `worker/billing.ts`: a refund whose event resolves to another account than the purchase was recorded under that account. `external_id` is unique across accounts, so a later, correct report of the same refund changed nothing. Verified in-process in both orders. Fix: skip and log when the order's purchase belongs to another account.
4. `worker/plans.ts`: `grantCredits` still described and accepted pack purchases and refunds by order, though only the admin grant calls it; a future caller using it for a purchase would bring back the early refund defect. Fix: narrow it to admin grants.

## Nits

5. No in-repo test for the 429 when `reserveMt` returns null after another request took the day's characters; the reviewer's scratch test passes on old and new code.
6. The credits of failed or empty strings now go back after the write instead of right after the model loop, which slightly widens the window already accepted in the plan for a refund landing during a run.
7. The ExperimentalWarning that `stripTypeScriptTypes` prints adds noise; the fix for finding 1 removes it.
8. `test/billing.test.mjs` was not run against a server by the reviewer; its flows were reproduced in process and match the expected values, and the old code gives 30,000 instead of 17,500 for the early half refund.

## Checked without a defect

- The refund insert rewrite is algebraically the same as before; numbered parameters bind correctly.
- All six orderings of purchase, half refund and full refund, with replays, end with the other credits only and the pack taken back once.
- Two refunds before the purchase are serialised by the batch, so the cap holds; non-pack orders record nothing.
- `quotaAfter` and `counts` in `worker/routes/transfer.ts` are definitely assigned; `refundCredits` and `refundMt` catch their own errors, so the finally blocks cannot hide the original error; `chargeWork` cannot throw.
- Billing off: `held` is null and the response has `credits: null`; `GET /v1/billing` answers before `portalAvailable` runs.
- Portal: one helper for GET and POST; admin grants never make `portal` true.

## Orchestrator's follow-up

Findings 1 to 4 were fixed: `worker/limits.ts` uses plain fields and the core tests load the route with Node's own type stripping; the purchase adds at least 0; a refund naming another account than the purchase is logged and skipped; `grantCredits` records admin grants only. `test/billing.test.mjs` gained a test covering findings 2 and 3, which fails without either fix. Nits 5 and 6 were left as they are.
