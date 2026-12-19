# Fourth review: a same-text state change keeps the stored word count

## Outcome

The fix is correct whenever no other request rewrites the same cell between the write's read and its batch. It also leaves every path you listed unchanged: inserts, rows with NULL words, billing off, the auto-MT fill and bulk machine translation. The new test is sound and tells the fixed code from the old.

There is one minor finding. The fix decides "same text" from the planning read. The batch then applies that read's stored count to the row as it is when the batch runs. Suppose another request rewrites the same cell, ending with the same text but a different count, inside that window. Then a same-text state change can still get 402, or the total can drift. This needs both a runtime word-break change and two other writes to the same cell within milliseconds. There is no blocker or major finding.

## Scope

- `worker/core.ts:160-163`: 4 lines changed in `planTranslationWrites`.
- `test/plans.test.mjs:308-324`: one new server test, 18 lines.
- `plans/261219-1639-account-plans-billing/plan.md:54-57`: read only to check its claim against the code.

## Verification

- `node --test test/core.test.mjs`: 26 passed, 0 failed, 1 skipped. The skipped test needs the billing-off server.
- In-process reproductions are in `/tmp/claude-0/s/787855995193/scratchpad/review4/repro.mjs`. They use the same SQLite stand-in for D1 as `test/core.test.mjs`. I ran each scenario against four versions:
  - the fixed worker
  - HEAD (`old-worker`)
  - a prototype that decides sameness in the batch (`proto-worker`)
  - a variant of that prototype (`proto2-worker`)
- The full suite was not run, as instructed, and no server or port was used.

| Scenario | HEAD | Fix | Prototype |
| --- | --- | --- | --- |
| R0: stored 1, fresh count 3, at the limit, state change | 402 needed 2 | 200, row 1, total 1 | same as fix |
| R0b: stored 5, fresh count 3, over the limit, state change | 200, row recounted to 3 | 200, row keeps 5 | same as fix |
| R1: before the batch, the cell becomes the same text and the target state with 3 words (total 3) | total 3, rows 3 | total 1, rows 3 (drift of 2) | total 3, rows 3 |
| R2: as R1, but the state is still `translated` | row 3, total 3 | row written back to 1, total 1 | row 3, total 3 |
| R3: stored 5, limit 4, total 5; before the batch the cell becomes the same text with 3 words (total 3) | 200 | 402 needed 2 | 200 |
| R4: before the batch, the text changes to 4 words (total 4) | row 3, total 3 | row 1, total 1 | row 3, total 3 |
| R5: the row is deleted before the batch | unchanged, total 0 | same | same |
| R6: row with NULL words, same text, at the limit | 200, adds 3 | same | same |
| R7: billing off, state change | words NULL, total unchanged | same | same |
| R8: a same-text change (stored 5, fresh count 3) plus a 1-word lengthening elsewhere, at the limit | 200 | 402 needed 1 | 402 needed 1 |
| R9: before the batch, the cron counts a NULL row as 2 (fresh count 3), at the limit | 402 needed 1 | 402 needed 1 | 402 in `proto-worker`, 200 in `proto2-worker` |

The existing core tests also pass against both prototypes: 26 passed, 0 failed, 1 skipped.

## Blocker

None.

## Major

None.

## Minor

### m1. The same-text decision comes from the read, but the batch applies to the row as it is then (verified in-process: R1, R2, R3)

- Where:
  - `worker/core.ts:162-163` puts the read's stored count S into the cell as its new words.
  - `CELLS_CHANGE` (`worker/plans.ts:423-433`) computes `c.words - t.words` against the row at batch time.
  - `UPDATE_CELL` (`worker/core.ts:89`) writes `words = S` whenever it changes the row.
- Trigger: between the read and the batch, the same cell ends up with the same text but a different count.
  - Under the fix, a same-text write keeps its count. So this needs the text to change away and back (T, then X, then T) through other requests.
  - It also needs the runtime to count T differently from when S was stored.
  - A key or language that is deleted and recreated gets a new id, so recreating the cell is not a path; R5 covers deletion.
- Failure scenarios:
  - R1: the state change finds the row already at the target state, so `UPDATE_CELL` matches nothing. The delta `S - t.words` (here -2) still moves the total. The account is then under-counted by 2 until the hourly `recountWords`. I verified that the recount restores the total.
  - R2: the update applies and writes the read's count 1 over the newer count 3. The total and the rows agree, so `recountWords` never corrects it. The text stays under-counted until its text changes.
  - R3: the stored count is higher than the fresh one, and the account is over its limit. The guard sees growth `5 - 3 = 2` and refuses a same-text state change with 402. This breaks the decided rule and `README.md:427` ("changing only a translation's state, always pass"). A retry passes.
  - R4 stays consistent, but stores the stale count 1 for what is a text change at batch time.
- Impact: very unlikely to happen. When it does, the result is a one-off 402 that a retry clears, or an under-count of a few words. HEAD was consistent in every one of these races, because fresh counts within one runtime agree. HEAD needed no race at all to refuse R0, so the fix is still a net improvement.
- Options:
  - (a) Accept it. Change the code comment at `core.ts:160-161` and the line at `plan.md:56` to say the rule holds against the write's read. Add that a cell rewritten at the same moment can still be counted with the read's count.
  - (b) Decide sameness in the batch. I verified this as a prototype in `/tmp/claude-0/s/787855995193/scratchpad/review4/proto-worker/`. It is about 10 lines:
    - The cell keeps the fresh count as its words. It gets a sixth element: the new text when the read found the same text with a stored count, else null. Imports skip unchanged texts and never produce such cells, so the JSON stays small.
    - `CELLS_CHANGE`, in both sums: add a first branch `WHEN c.kept IS NOT NULL AND t.text = c.kept AND t.words IS NOT NULL THEN 0`.
    - `UPDATE_CELL`: `words = CASE WHEN ?9 = 1 AND text = ?1 AND words IS NOT NULL THEN words ELSE ?8 END`, with `?9 = 1` for those cells.
    - The planner still adds 0 to delta and growth for those cells, as the fix does now.
    - With no race, the results match the fix. R1 to R4 become consistent, and R3 passes.
    - `proto2-worker` also sets the flag for same-text rows with NULL words. For those rows the planner's estimate still adds the new words in full. This variant also closes R9, a race that HEAD already had.
- My lean is (b). It is verified and small, and it makes `README.md:427` exact for concurrent requests, which that paragraph claims. (a) is acceptable given how unlikely the case is.

## Nits

### n1. A cast where the condition could do the narrowing (not verified: the repo has no typecheck script)

- Where: `worker/core.ts:163`, `existing.words as number`.
- Fix: write the condition inline, `existing && existing.text === it.text && existing.words !== null ? existing.words : countWords(it.text, it.tag)`. TypeScript then narrows it without the cast.

### n2. Comments that now say slightly more than the code does (verified by reading)

- `worker/core.ts:110` says "every cell written stores the words of its text". A same-text cell now stores its earlier stored count.
- `worker/core.ts:160-161` and `plan.md:56` ("never moves the total or meets the limit") overclaim under m1. They are accurate if (b) is taken.

### n3. No test runs without the billing server (verified by reading)

- Where: the new test is in `test/plans.test.mjs`, which skips without the billing server (`NEEDS_STATE`).
- Gap: `test/core.test.mjs:255-293` already holds the NULL-row twin of this case, but nothing covers the counted row there. R0 shows that a counted-row twin in `test/core.test.mjs` would run under `node --test test/core.test.mjs`. It could also hold the R1 and R3 races if (b) is taken.

### n4. One text counted twice (verified by reading; existed before this diff)

- Where: `worker/core.ts:163,165`.
- What: for a row with NULL words and the same text, `countWords` runs twice on the same string. `found` could reuse `words` when the texts are equal. The cost is small.

## Notes (no action)

- R0b: a stored count higher than a fresh count is no longer corrected by a state change. HEAD recounted it; the fix keeps it. This follows the decided rule. Counts that drift either way with a runtime change stay until the text changes, and `recountWords` sums the stored counts, so it never corrects them.
- R8: at the limit, a batch with a same-text change on a row whose stored count is above its fresh count, plus a lengthening elsewhere, used to pass. The state change acted as a shrink that did not exist. The batch is now refused with `needed` 1. This is correct under the decided rule, but it is a change in behaviour.
- R9: a race that HEAD already had and this diff does not touch. It belongs to the same class as m1, and `proto2-worker` closes it.

## The listed checks

- Another request changing the row between the read and the batch: see m1. Deletion (R5) and a changed text (R4) stay consistent.
- Rows with NULL words: the new branch requires a stored count. These rows still get a fresh count, the full delta and zero growth. R6 matches HEAD.
- Inserts: there is no existing row, so the cell is counted afresh, as before.
- Auto-MT fill: `worker/routes/catalog.ts:780-800` does not use the planner, and `fillWordsStatement` is untouched. Bulk machine translation (`worker/routes/transfer.ts:345`) does use the planner. When its output equals the existing text, the cell now keeps its stored count, as intended.
- Billing off: the change sits inside `if (account)`, so words stay NULL and the total does not move. R7 matches HEAD.
- Cron consistency: with billing on, the fix never writes NULL words, so `countUncountedWords` never revisits these rows. `recountWords` sums the stored counts, and in R0 the total equals that sum. The drift in m1 R1 is repaired by the recount; the stale row count in R2 is not.
- The review endpoint (`worker/routes/catalog.ts:859-870`) already changes the state without touching the words. The fix makes the PUT path agree with it.

## The test

- It tells the fixed code from the old: HEAD refuses the state change with 402 `needed` 2 (R0 in-process, and your server run).
- It checks both the total (1) and the stored count (`projectWords` 1). The lengthening that follows expects `needed` 3, which is 4 less 1, so it proves a second way that the row kept 1.
- It uses its own user and project. The project has no other languages, so the auto-MT that a changed base-language text starts has nothing to fill.
- No plan IDs appear in its name or comments.

## Metrics

- Tests: `test/core.test.mjs` had 26 passed, 0 failed, 1 skipped. The server test was not run here; you ran it.
- Types and lint: the repo has no typecheck or lint script.

## Unresolved questions

- Should the same-text rule hold exactly when another request rewrites the same cell at the same moment (option b)? Or is a rule that holds against the write's read enough (option a)?
