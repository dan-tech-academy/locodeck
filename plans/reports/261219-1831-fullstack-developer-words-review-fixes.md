# Words and credits review fixes

Status: done. Findings M2, M4, m2, m3, m6 and S1 from `plans/reports/261219-1812-code-reviewer-plans-billing.md` are fixed as decided after the review, with tests. The full suite passes (214 tests on both servers).

## What changed per finding

### S1 and m3: billing off costs nothing more than before

- Words are counted only while billing is on. With billing off, `planTranslationWrites` (`worker/core.ts`) calls no `Intl.Segmenter`, sends no account statement, and binds `words = NULL` on every insert and update, so a changed row that had a count loses it. Auto-MT (`worker/routes/catalog.ts`) counts neither the source credits nor the output's words with billing off and stores NULL words.
- `migrations/0009_account_plans.sql` (edited in place) no longer creates `idx_translations_words_uncounted`. It adds `billing_state (name TEXT PRIMARY KEY, value TEXT NOT NULL)` for the counting pass's place.
- `countUncountedWords` (`worker/plans.ts`) now walks `translations` by rowid from the saved cursor, 1,000 rows a run. It reads text and tag only for rows whose words are NULL, counts those, and saves the cursor in the same batch as the counts. A run that reads fewer rows than the batch size stores `complete`, and later runs read nothing more. A cursor that is not a rowid starts the pass over.
- The cron runs counting and the recount only while billing is on. With billing off it calls `forgetWordsCursor`, a DELETE that writes nothing when there is no cursor. A later switch on therefore starts a new pass from the beginning.

### M2: the words limit is exact

- `wordsDeltaStatement` and `fillWordsStatement` take the plan's limit as a parameter (NULL when unlimited). They set `words_used` to NULL when the write adds words and the new total would pass the limit. The NOT NULL constraint then aborts the whole batch.
- `checkWords` stays as the early check and now returns the limit for the guard. It reads the plan for every write with cells, so a write the read estimates as non-positive still gets the guard.
- `runBatch` in `worker/core.ts` maps the constraint failure to the usual 402 `plan_limit` for words. This covers every path that sends the words statement: single upsert, batch, import and `/translate`. The figures are read after the failure (`wordsLimitRefusal`): `used` and `allowed` from the account, `needed` from the same delta SQL run read-only. `/translate` still refunds its credits on that error.
- In auto-MT, a guard abort stops the work quietly, and the credits of that language go back.
- The wording that racing requests can pass the limit is gone from `worker/plans.ts`, the auto-MT comment and README "At the words limit".

### m2: a row never counted adds its full new words

`CELLS_DELTA` counts `c.words` when `t.words IS NULL` and subtracts nothing. The early estimate follows the same rule (`existing.words ?? 0`). The `found` element of `WordsCell` is gone.

### M4: calendar renewal without a live subscription

`renewsByCalendar` renews by calendar month when the plan is Free or Enterprise, when `subscription_id` is NULL, or when `subscription_status` is not active, trialing or past_due. I did not touch `applySubscription` or `SubscriptionUpdate`.

### m6: cron tasks run on their own

The scheduled handler in `worker/index.ts` runs each task in its own try/catch and logs `hourly task failed: <task>` as structured JSON. The tasks are OAuth cleanup, sign-in request cleanup, usage pruning, word counting, word recount and billing event pruning. The /v1 middleware is untouched.

### README

Updated "How words are counted", "At the words limit", "Rate limits and costs" (cron writes with plans on, none with plans off) and the paragraph of "Turn on plans and billing with Polar" about counting existing words (pass rate, restart after billing was off). "AI credits" needed no change.

## Tests

- `test/core.test.mjs` (node:sqlite stand-in) covers these cases:
  - the in-batch guard aborts a `writeCells` batch whose total another request raised after the read: 402 with figures read after the failure, no key, no translation, no history, total unchanged;
  - the same for a single upsert;
  - the fill guard aborts its batch, and there is no guard when the plan is unlimited;
  - the m2 delta and the early estimate for an uncounted row;
  - the cursor pass across three runs at 2 rows a run, a complete pass that reads nothing more, `forgetWordsCursor` restarting the pass, and a corrupt cursor restarting it;
  - calendar renewal of an admin-set Plus after an ended subscription, plus a table of statuses;
  - billing off storing NULL words and moving no total.
  A new server test, skipped without `LOCODECK_TEST_BASE` and `LOCODECK_TEST_STATE`, runs in the first group against the billing-off server. It checks that an import stores NULL words, that an edit clears an earlier count, and that two cron runs leave the account row unchanged, remove a seeded cursor and count no words.
- `test/plans.test.mjs` (billing-on server) covers these cases:
  - 8 parallel imports of 5 words on a 22-word limit give exactly 4 successes. The other 4 get 402 `plan_limit` (used 20, allowed 22, needed 5), and the account and the project both hold 20 words with 4 keys.
  - A trigger adds words inside the write's own transaction. This makes the guard fire deterministically in workerd: 402, nothing written, and the same import then fits.
  - Editing an uncounted row adds its full words, and deleting an uncounted key frees nothing.
  - An admin-set Plus with a canceled subscription renews in the current month with 1,000 credits.
  - The cron test loops until the cursor reads `complete`. A trigger then makes counting fail, and the test checks that the recount and pruning still run.
  - The existing subscription-renewal test now sets `subscription_status: "active"`, since a live subscription is what waits for Polar.
- Results:
  - `npm test` on ports 8848 to 8850: 154 tests in the first group (api, cli, core, dashboard, device, mcp, oauth, openapi, turnstile), 22 in limits, 4 in writes, 14 in plans and 20 in billing. All pass and none are skipped.
  - `node --test test/core.test.mjs` alone: 20 pass, and the server test is skipped.
  - `npx wrangler deploy --dry-run`: 530.94 KiB, 131.16 KiB gzipped.

## Not confirmed

- The 402 mapping matches the error text `NOT NULL constraint failed: account_plans.words_used`. I confirmed it on local D1 and node:sqlite. Remote D1 should carry the same SQLite text, prefixed with `D1_ERROR:`, but I did not check it there.
- The cursor relies on rowids staying stable. SQLite's VACUUM may renumber the rowids of a table without an INTEGER PRIMARY KEY. If D1 ever did that during a pass, some rows could stay uncounted.
- Rows written in a billing-off period that no cron run saw stay uncounted once the pass is complete. This can happen when billing is switched off and on within the hour. Totals then read low for those rows.
- With billing on, every write with cells now reads the account's plan, including shortening writes, which skipped the read before. This costs one more D1 read per such write.
- With billing off, sign-up still inserts the `account_plans` row (`worker/routes/auth.ts`, not in my files). The README figure "a sign-up writes about 7 rows" is probably one or two rows low. I did not measure or change it.
- Counting 1,000 rows in one cron run took about 12 ms in the review's measurement. That may exceed the Workers Free CPU limit while billing is on. The faster backfill is issue 11.
