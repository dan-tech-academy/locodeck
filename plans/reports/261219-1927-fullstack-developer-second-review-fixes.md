# Second review fixes: the words limit for uncounted rows, subscription order, and smaller items

## Outcome

Every finding of the second review (`plans/reports/261219-1905-code-reviewer-review-fixes.md`) is fixed as decided, with tests. `npm test` passes 235 tests, none failing or skipped: the first server ran 161 in the main group, 22 in limits and 4 in writes, and the billing server ran 15 in plans and 33 in billing. The review counted 226, and this work adds 9: 6 in the core suite, 1 in plans and 2 in billing. `node --test test/core.test.mjs` passes 26 with 1 skipped (the test that needs the server), and `npx wrangler deploy --dry-run` bundles cleanly.

The new core tests were also run against the code before these fixes: the five that cover changed behaviour fail there (the words limit at an uncounted row, the shrinking batch under the guard, `modified_at` order, `unpaid` and revocation). The test that the guard refuses lengthening an uncounted row passes on both, as it should.

Commits, on top of `7d8bb42`:

- `fea1852` fix(plans): refuse a write at the words limit only when it lengthens its texts
- `d549dc4` fix(billing): apply subscription states in Polar's order and treat revocation as final
- `ba9d643` fix(billing): log webhooks naming a subscription Polar lacks, and read it within 5 seconds
- `6ba2703` docs: explain how to recount words after a short billing-off window

Files changed: `worker/plans.ts`, `worker/core.ts`, `worker/billing.ts`, `worker/polar.ts`, `migrations/0009_account_plans.sql`, `test/core.test.mjs`, `test/plans.test.mjs`, `test/billing.test.mjs`, and the README sections "How words are counted", "At the words limit", "Upgrades, downgrades and cancellation" and "Turn on plans and billing with Polar".

## Changes per finding

### Shortening an uncounted translation at the limit (N1)

- A write now carries two figures (`WordsChange` in `worker/plans.ts`):
  - `delta` moves the account's total as before. A row whose words are NULL adds its new words in full.
  - `growth` is how much longer in words the write makes the texts it changes, all cells together. For a NULL row, the old text's words are counted from the planning read's text.
- `WordsCell` gains a fifth element, `found`: the old text's words as the read saw them. It is the stored count, the count of the text for a NULL row, or 0 for a missing cell.
- The check before the write (`checkWords`) and the guard in the batch (`guardedTotal`) refuse only when `growth > 0` and `words_used + delta` passes the limit. `needed` in the 402 stays the delta, the figure the total would gain.
- The guard reads both figures from `CELLS_CHANGE` (formerly `CELLS_DELTA`) when the batch runs. A NULL row there uses `found`, and a counted row uses its stored count.
- So shortening, clearing, rewriting with as many words and a state-only change always pass, whatever the account's total. The total still gains an uncounted row's new words.
- Billing off is unchanged. Old texts are counted only with an account (billing on), and only for rows whose words are NULL.
- The machine translation fill (`fillWordsStatement`) fills only empty texts, so its growth equals its words.

### Stale subscription states, unpaid and revocation (N2)

- Migration 0009 gains `account_plans.subscription_modified_at TEXT`. It was edited in place, since 0009 has not been applied anywhere persistent.
- `SubscriptionUpdate` gains `modifiedAt` (Polar's `modified_at`, normalised to ISO with milliseconds) and `revoked`.
- Both UPDATEs in `applySubscription` skip a state of the stored subscription whose `modified_at` is older than the stored one. The check sits in the UPDATE's own WHERE, so concurrent deliveries cannot interleave. Equal times pass, so the same state applies again without giving its credits twice.
- A state without `modified_at` applies by the earlier rules, and the stored time stays. The state of another subscription is not compared and stores its own time.
- `unpaid` is final, together with `canceled` and `incomplete_expired`.
- `subscription.revoked`:
  - It ends the stored subscription even when the state read from Polar is live, and however old that state is.
  - It moves the account to Free when the subscription gave the plan while live, and stores the status as `canceled` when the state read is not final.
  - A revocation read live changes nothing for a subscription the account does not hold, including an account without one.
  - When the state read has already ended, the earlier rules apply, so the end is still recorded for an account without a subscription.
- The live statuses are defined once in `worker/plans.ts` (`LIVE_SUBSCRIPTION_STATUSES`, with `LIVE_SQL` built from the same list), and `worker/billing.ts` imports them.

### Words written in a short billing-off window (N3)

"Turn on plans and billing with Polar" now explains that switching billing off and on within the hour leaves a completed pass complete. It gives the command that starts the pass again:

```bash
npx wrangler d1 execute locodeck --remote --command "DELETE FROM billing_state WHERE name = 'words_cursor'"
```

### Nits

- A subscription that Polar answers 404 for now logs one JSON line, with `level: "warn"`, a message that points at `POLAR_ACCESS_TOKEN`, the event type and the subscription ID, and no emails. The delivery is still recorded, as decided. A scratch run of the webhook route in Node over `node:sqlite`, with a stand-in that answers 404, showed exactly one such line, no `@` in it, and a 200 answer.
- The comments in migration 0009 and in `worker/plans.ts` (`accountPlanInsert`, `getAccountPlan`) now say that sign-up writes the plan row only while billing is on, and that the hourly recount adds the missing rows.
- `getSubscription` gives up after 5 seconds. The other Polar calls keep 10 seconds.

## Tests added

- core (`node:sqlite`):
  - At the limit, a NULL-words row can be shortened (the total gains its 3 new words), given a state (the total gains its 2 words) and cleared. One word more is refused before anything is sent.
  - The guard passes a batch that shrinks its texts while another request takes the total 100 words past the limit.
  - The guard refuses lengthening a NULL-words row when another request adds words between the check and the batch.
  - States with an older `modified_at` change nothing, whether live or ended. An equal one applies without credits, a newer one applies, and so do a state without a time and another subscription.
  - `unpaid` ends a live plan, and a `past_due` state applied after it changes nothing.
  - A revocation read live ends the stored subscription, even with an older `modified_at`, and a later live state changes nothing. It changes nothing for another subscription or for an account without one.
- plans (billing-on server): at the limit, shortening a legacy row (words NULL in the database) gets 200, and so does a same-text `PUT /translations` with `state: "reviewed"`. Lengthening gets 402, both for a counted row and for an uncounted one.
- billing (Polar stand-in):
  - A state with an older `modified_at`, applied after an upgrade, changes nothing, and a later one applies.
  - A revocation whose fetched state is still active ends the plan, and later deliveries that read it active change nothing.
  - A revocation of a subscription the account does not hold changes nothing.
- One existing core test asserted the old refusal ("changing a row whose words were never counted adds its new words in full"). Its last part moved into the new limit test with the decided behaviour.

## Not confirmed, and known limits

- `public/js/views/billing.js` keeps its own list of live statuses for the dashboard. The browser cannot import worker code without a build step, so it is not shared. The worker defines the list once.
- Polar's `modified_at` is null for a subscription never modified since it was created. Such states apply by the earlier rules, as decided, so a creation-time state read late can still be applied over a later one. The stored time stays, so the states after it are still compared with it.
- `modified_at` is compared at millisecond precision, while Polar sends microseconds. Two changes within the same millisecond compare as equal, so both apply by the earlier rules.
- A revocation read live is stored as `canceled`, even when Polar's own status is `unpaid`. The next delivery that reads the true state with a newer `modified_at` corrects it. Both statuses are final, so access is the same.
- The plan's contract sections still describe the earlier design, as the review noted (sign-up row, "Every write path sets it", the cron row). I did not edit `plan.md`. The new decisions belong in its "Decisions" list when the lead records them.
- The 402 mapping on remote D1, which the review lists as a suspicion, is unchanged and still to be checked once after the first deploy with billing on.
