# Third review: the fixes after the second review (7d8bb42..e6b23d7)

## Verdict

Ready to merge as far as this diff goes. N1, N2, N3 and the four nits are fixed as decided. Their tests check the decided behaviour, and I found no blocker and no major defect. One new minor finding and two suspicions remain:

- m1 (verified in-process with a simulated count difference). A same-text state change on a counted row is refused at the limit when the row's stored count is lower than a fresh count of the same text. That happens only when the runtime's word-break data changed between the two counts, so it is rare. It still breaks the decided rule that same-text and state-only changes never get 402. The fix is a few lines in the planner.
- Before the first deploy, confirm that migration 0009 has not been applied to any persistent D1, sandbox included. It was edited in place again, and every read of a plan row now selects the new column.
- During a deploy that switches billing on, a stale `found` can let one lengthening write pass. I reproduced this in-process with a simulated concurrent billing-off write.

With billing off, writes still count nothing and send nothing beyond what they sent before this diff, which the second review compared with `main`.

Tests:

- `npm test` on ports 8828 to 8830 passed 235 tests in five groups: 161, 22, 4, 15 and 33. None failed or was skipped. The folders `.wrangler/review3-state` and `.wrangler/review3-state-billing` were deleted afterwards, and nothing listens on those ports.
- `node --test test/core.test.mjs` passed 26, with 1 skipped (the test that needs the server).

## Scope and method

- Diff: `git diff 7d8bb42..e6b23d7`, 10 files. The branch head is now `2eb0f08`, which only adds the decisions to `plans/261219-1639-account-plans-billing/plan.md`. The code I reviewed is the same.
- I read the changed regions of `worker/plans.ts`, `worker/core.ts`, `worker/billing.ts`, `worker/polar.ts` and `migrations/0009_account_plans.sql`, the README sections and the three test files.
- I also read code the fixes depend on without changing it: the auto-MT fill (`worker/routes/catalog.ts:749-822`), the counting pass and recount (`worker/plans.ts:967-1040`), `wordSegmenter` and `countWords`, `polarRequest`, and the `late` option of the Polar stand-in (`test/billing.test.mjs:201-205`).
- Reproductions ran in scratch scripts outside the repository. They import the worker modules into Node 22 over `node:sqlite`, with the same D1 stand-in as `test/core.test.mjs`: a batch is one transaction, and another request can act between the read and the batch. I also checked how V8's `Date.parse` and SQLite's `julianday` handle the timestamp forms Polar may send.
- Nothing in the repository was changed except this report.

## Second-review findings

### N1. Shortening an uncounted translation at the limit: fixed

- How it works:
  - A write carries two figures (`WordsChange`, `worker/plans.ts:395`): `delta` moves the total, and `growth` decides refusal.
  - For a row whose words are NULL, `found` is the read's count of the old text (`worker/core.ts:162`). Growth is the new words less the old text's, while delta still adds the new words in full (`core.ts:165-166`).
  - The early check refuses only when `growth > 0` and `words_used + delta` passes the limit (`plans.ts:406`).
  - The guard in the batch uses the same condition (`plans.ts:440-442`). It reads both figures from `CELLS_CHANGE` (`plans.ts:423-433`), over the rows as they are when the batch runs.
- `delta >= growth` holds for every cell, because they differ only by `found` on NULL rows, which is never negative. So a refused write always has `delta >= 1`, and `needed` in the 402 is never below 1 (`plans.ts:407`, `plans.ts:497`).
- Reproduced, all as decided:
  - S1: an insert at the limit is refused by the check.
  - S1b: an update planned for a row that another request deleted before the batch counts 0 and writes nothing.
  - S2: another request inserts a 5-word counted row between this write's read and its batch, so this write's planned insert becomes an update. At a total of 10 with limit 10, the write shortens the row to 3 words. It passes, and the total goes to 8.
  - S3: the cron counts a NULL row between the read and the batch, and the write then shortens it. The guard uses the stored count, the write passes, and the total moves by the new words less the counted ones.
  - S4: at the limit, a batch that shortens an uncounted row by 3 words and lengthens a counted row by 2 passes (growth -1, total +5). This is the decided "counted together" rule.
  - S8: the read sees a write as shortening (5 to 3 words). Another request shortens the row to 1 word before the batch, so the write now lengthens it. The guard refuses it with `needed` 2.
- Auto-MT fill:
  - `fillWordsStatement` binds `?1` as both delta and growth (`plans.ts:476`). The fill writes only over an empty text, which has 0 words whether counted or not, so this is exact.
  - S6: a fill of 0 words passes at the limit, and a fill of 2 words aborts its batch.
  - The early check in `catalog.ts:781` already requires `words > 0`.
- Deletes are untouched (`releaseWords`).
- Tests:
  - Three core tests: shortening, a state-only change and clearing a NULL row at the limit; the guard passing a shrinking batch while another request takes the total 100 words past the limit; the guard refusing a lengthening after the total moved.
  - One billing-on server test.
- Counted rows still have one gap; see m1.

### N2. Stale states, unpaid and revocation: fixed

- Storage: `account_plans.subscription_modified_at` is in 0009 (`migrations/0009_account_plans.sql:51-54`), in `COLUMNS`, and in the admin list's default row (`plans.ts:314`).
- Normalisation:
  - `modifiedAt` goes through `dateOrNull` (`billing.ts:406`) and then `isoTime` (`plans.ts:822`), so stored and compared values are UTC ISO strings with milliseconds.
  - I checked that V8 gives the same millisecond UTC string for `...00.123456Z`, `...00.123456+00:00`, `12:00:00.123456+02:00`, a space instead of `T`, and seconds without a fraction.
  - The comparison uses `julianday`, which also parses offsets. Neither precision nor offset form changes the order.
  - Microseconds are truncated, so two states in the same millisecond compare equal and both apply (N2-1). The developer reported this.
- Comparison:
  - `notOlder` (`plans.ts:769-771`) is in the WHERE of both UPDATEs (`plans.ts:845`, `plans.ts:880`). An older state of the same subscription changes nothing, and the decision is taken in the same statement, so concurrent deliveries cannot interleave.
  - Equal times pass. A NULL new or stored time passes, as decided.
  - `latestModified` (`plans.ts:774-778`) keeps the later time for the same subscription, and the stored time when the new state has none. For another subscription it takes the new time, which may be NULL.
  - No code in the worker clears `subscription_id`, so a stored time is never paired with the wrong subscription.
- `unpaid` is in `FINAL_STATUSES` (`plans.ts:230`), so a live state applied after it changes nothing, whatever its time (N2-3b).
- Revocation:
  - `type === "subscription.revoked"` (`billing.ts:389`) sets `revoked`.
  - The ended branch then skips `notOlder` (`?11 = 1`) and touches only the account's own subscription. `?10` admits an account without a subscription only when the state read has ended (`plans.ts:844`).
  - A live status read on a revocation is stored as `canceled` (`plans.ts:832`), so later live states fail the final-status check.
  - N2-7: a revocation of `sub_1` after the account moved to `sub_2` changes nothing.
  - N2-3: a revocation that reads `unpaid` keeps `unpaid`.
- Both scenarios of the second review are closed:
  - `past_due` applied after `unpaid` changes nothing, both by status and by time.
  - A Plus state from before an upgrade, with an older `modified_at`, changes nothing after the upgrade.
- The revocation server test is meaningful. With `late: true` the Polar stand-in keeps answering the active state (`test/billing.test.mjs:205`), so it is the revocation flag that ends the plan.
- Remaining by decision: a state without `modified_at` applies by the earlier rules. That is a subscription Polar has not modified since creation.
  - N2-4 reproduces it: such a state, applied after an upgrade to Pro, puts the account back on Plus with 1,000 credits.
  - The window is the time between one delivery's read and its write, so it is narrow.
  - I am not reopening this. If the lead revisits it, Polar's `created_at` is a natural fallback for a missing `modified_at`.

### N3. Words written in a short billing-off window: fixed

`README.md:526-530` explains the case and gives the command. The database name matches `wrangler.jsonc:15`. The text matches `countUncountedWords`: a completed pass reads nothing until the cursor row is deleted.

### Nits

- Polar 404: fixed.
  - `billing.ts:375-386` logs one JSON line with the event type (at most 100 characters) and the subscription ID, and no personal data.
  - The delivery is still recorded, as decided.
  - No automated test covers the line. The developer checked it in a scratch run.
- Comments: fixed in 0009 (`:20-22`), `accountPlanInsert` and `getAccountPlan`.
- Live statuses defined once: fixed.
  - `plans.ts:224-225` defines them, and `LIVE_SQL` is built from the same list (`plans.ts:759`).
  - `billing.ts:249` and `billing.ts:391` import the set.
  - `FINAL_SQL` and the final set also share one list.
  - `public/js/views/billing.js` keeps its own list, as the developer reported; the browser cannot import worker code.
- 5-second timeout: fixed (`polar.ts:20-23` and `:239`). A timeout goes through the existing catch and becomes a 502 (`polar.ts:104-106`). The delivery is then not recorded, and Polar retries it.

## Billing off compared with before

- Writes:
  - Every change that does work in `planTranslationWrites` is inside `if (account)` (`core.ts:159-167`) or `if (account && cells.length)` (`core.ts:185-188`).
  - The planning read already selected `text` and `words` before this diff.
  - S7: two writes with billing off store NULL words and leave the account untouched.
- Webhooks and Polar: the changed code runs only for a delivery, and with billing off the webhook path answers 404 before reaching it.
- `COLUMNS` gains one column, which reads no extra rows.
- So with billing off, writes still count nothing and send nothing beyond what the second review compared with `main`.

## New findings

### Blockers

None.

### Majors

None.

### Minor

#### m1 (verified in-process with a simulated count difference; the trigger was not reproduced). A same-text state change on a counted row can be refused at the limit

- Where:
  - `worker/core.ts:160-166` counts the new text again even when it equals the stored text, and takes the stored count as `found`.
  - The guard's branch for counted rows (`plans.ts:425` and `:428`, `c.words - t.words`) does the same at batch time.
- Scenario (S5):
  1. A row "one two three" has a stored count of 2.
  2. The account is Enterprise, with limit 10 and 10 used.
  3. `bulkUpsertTranslations` with the same text and `state: "reviewed"` gets 402 `plan_limit` with `needed` 1, and nothing is written.
- When it happens:
  - Tags cannot change (no code updates `languages.tag`), and `wordSegmenter` gives the same count for the same text and tag.
  - So a stored count differs from a fresh count of the same text only when the runtime's word-break data changed between the two counts.
  - workerd updates V8 and its ICU data over time. Dictionary-based scripts such as Japanese, Chinese and Thai are the most likely to shift.
  - Affected paths: `PUT /translations` with a state, batch upserts, and imports that resend unchanged texts with a state.
  - The dashboard and the CLI approve through `/translations/review`, which does not go through the planner.
- Why it matters: the decision says same-text and state-only changes never get 402, and `README.md:427` says so too. That holds only while counts are stable.
- Fix: in the planner, reuse the stored count for an unchanged text. Both figures are then exactly 0 for that cell, in the check and in the guard:

  ```ts
  const same = existing !== undefined && existing.text === it.text && existing.words !== null;
  words = same ? existing.words : countWords(it.text, it.tag);
  ```

  - `UPDATE_CELL` then stores the same count.
  - The guard's `c.words - t.words` is 0 unless another request changed the row meanwhile.
- Residual: a shortening under the same drift would still count as growth. For example, the stored count is 5, the old text now counts 7 and the new text counts 6, so the write grows by 1. Covering that needs `found` to be a fresh count of the old text for counted rows too, with the guard using it while `t.words` still equals the stored count the read saw. I would accept that residual.

### Nits

- The Polar 404 warning has no automated test. The existing server test for a missing subscription (`test/billing.test.mjs:851`, the `sub_gone_` case) could assert the line, if the test runner can read the server's output.

## Suspicions (not verified)

- Migration 0009 edited in place again:
  - If 0009 was already applied to a persistent D1, the new column is missing there. One example is a sandbox D1 from trying Polar's sandbox as the README suggests.
  - Every read of a plan row then fails with `no such column: subscription_modified_at`. `COLUMNS` is used at `plans.ts:219`, `:254` and `:293`. With billing on, writes, `GET /v1/billing` and the webhook all fail.
  - The only evidence that 0009 was never applied is the polar-billing report of 16:39. Locally, `.wrangler/state` has not applied 0009, and the test states are recreated each run. I did not check any remote database.
  - Before the first deploy, run `npx wrangler d1 execute locodeck --remote --command "SELECT name FROM d1_migrations WHERE name LIKE '0009%'"`. If it returns a row, move the column into a new migration.
- A stale `found` while a deploy rolls out:
  - The guard assumes that a row still NULL when the batch runs holds the text the read counted (`plans.ts:420-422`), because every write with billing on stores a count.
  - While a deploy that switches billing on rolls out, an isolate of the old version can write the row with NULL words between another write's read and its batch.
  - S9 reproduces the effect. The read saw 6 words, the old version stored 2, and this write's 4 words passed at the limit, because growth came out as -2. The total went from 10 to 14.
  - It needs two versions serving at once and a write to the same cell in that window. The next hourly recount corrects the total. I suggest no change, only awareness.
- Unchanged from the second review: the 402 mapping depends on D1's error text for the NOT NULL failure. That text is confirmed locally only.

## Recommended actions, in order

1. Before deploying, confirm that 0009 is not applied on any persistent D1 (first suspicion).
2. Decide m1. The fix is small and makes the decided rule for same-text changes exact.
3. Optionally, add a test for the 404 warning.

## Plan follow-ups (for the lead; plan files not edited)

- Commit `2eb0f08` records the decisions after the second review in `plan.md`, and each is implemented as recorded.
- The plan's contract sections still describe the earlier design that the second review listed: the sign-up row, "Every write path sets it", and the cron row. They are stateful records, and aligning them is the lead's decision.

## Metrics

- Type checking and linting: none configured. There is no `tsconfig.json`, no linter config and no such script in `package.json`.
- Tests: `npm test` passed 235 (161, 22, 4, 15 and 33). `node --test test/core.test.mjs` passed 26, with 1 skipped.
- Coverage: not measured, since the repository has no coverage tool.

## Unresolved questions

- Has migration 0009 been applied to any remote D1, sandbox included?
- Should m1 be fixed so that same-text changes are exact, or is a refusal after a runtime segmentation change acceptable?
