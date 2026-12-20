# Code review: seat decrease hold (issue 20)

Branch `claude/peaceful-gauss-waai4l`, commits 53f9d92 and d455694 on top of origin/main (b1c1653). Read-only review; nothing in the repository was changed apart from this report.

## Outcome

The fix does what issue 20 asks for in the case it describes. A webhook, or the route's own read, that carries the same `modified_at` as the state the decrease started from no longer writes the previous seat count back. Polar's answer, or any newer state, ends the hold. The SQL is correct: SQLite evaluates every SET against the row as it was, NULLs fall through to the non-held branch, and the parameter numbers match the binds. The seats suite passed (21 of 21, run on the working tree; see Verification runs), and a scratch copy confirmed the production path, where `modified_at` is already set, works too.

There are no blockers. One major finding: a decrease whose answer is lost and which Polar did not apply leaves the lower count with no automatic end. The README and OpenAPI text say the hold lasts "for 10 minutes", but nothing re-reads Polar after that. During those 10 minutes the owner's one recovery path, asking for Polar's count again, gets a 409 that blames a change in Polar that never happened. Two minor findings: any newer state ends the hold, including one that does not carry the decrease, so the issue's race remains for a second decrease in flight or an unrelated Polar change; and the tests never assert the hold with a non-null `modified_at`. There is one nit.

Verdict: mergeable after the docs are corrected for the major finding. Shortening the hold is recommended but optional.

Note on the working tree. While this review ran, another session left uncommitted changes in the working tree (file times 06:14 to 06:16 UTC). They add an hourly `settleSeatHolds` in `worker/billing.ts`, wire it into `worker/index.ts`, and update the README, OpenAPI text and the "did not answer" test. They are not part of the two commits and I did not review them. They address the persistence half of finding 1 (the count now settles at the next hourly run after the hold ends) and its doc wording. They do not change the 10-minute retry block, the misleading 409 messages or the dashboard comment. See "Uncommitted changes seen during the review" below.

## Blockers

None.

## Major

### 1. A lost decrease that Polar did not apply keeps the lower count until something re-reads Polar, and the docs say 10 minutes

Where: `worker/plans.ts:913-928` (SEAT_DECREASE_HOLD_MINUTES, holdsDecrease), `worker/billing.ts:479-492` (live read, `expected` check, `seats === purchased` check), `README.md:476`, `worker/openapi.ts:4622-4627`, and the assumption in `public/js/views/billing.js:556`.

Failure scenario. Polar has 5 seats (4 member seats), and the subscription's `modified_at` is T0. The owner lowers to 1. The PATCH gets a 5xx or times out, and Polar did not apply it. The account now stores `seats_purchased = 1` with a hold. Polar sends no webhook because nothing changed. For the next 10 minutes:

- If the owner asks for 4 seats again (the count Polar has), the route's live read is held, so the account stays at 1. The answer is 409 "The subscription already has 4 seats for the people you invite."
- The Billing page sends `expected: 1` (the stored count), which gets 409 "The subscription now has 4 seats for the people you invite: its seats were changed in Polar since this was confirmed." Nothing in Polar changed. The card then shows 4 (`seatsAfterConflict`), but `GET /v1/billing`, the sidebar and the Team page still show 1. The comment at `public/js/views/billing.js:556` ("the server stored Polar's count too") is no longer true while a hold is in force.
- Invites stop at 1 seat while the owner pays for 4.

After 10 minutes the hold stops clamping, but the stored count stays at 1. The hourly cron does not re-read subscriptions (`worker/index.ts:154-171`), and Polar sends nothing. The count settles only on the next seat change attempt, plan switch, or Polar change such as the renewal. Before this change, the next seat change settled it at once. The README ("the lower count stays until Polar reports a newer state of the subscription, or for 10 minutes") and the OpenAPI text say the same thing, and both describe an automatic end that does not exist. The comment on SEAT_DECREASE_HOLD_MINUTES ("A state no newer than the one the decrease started from arriving after that is Polar's word that the decrease never applied") depends on such a state arriving, and none comes by itself.

How verified. A scratch test (`/tmp/claude-0/s/604457144160/scratchpad/hold-review/hold-scratch.test.mjs`, the test named "after a lost answer Polar did not apply") ran against the real worker and the stand-in. It produced both 409 messages above, the account stayed at `[purchased 1, pending 1]` after each one, and the count was unchanged after `seats_pending_at` was aged by 11 minutes. Only a further `POST /v1/billing/seats` moved it to `[4, null]`. I also read `worker/index.ts` to confirm that no scheduled re-read exists.

Suggested fix.
- Minimum: correct `README.md:476` and `worker/openapi.ts:4622-4627`. For example: "When Polar's answer is lost, the lower count stays until Polar reports a newer state of the subscription or the subscription is read again (a seat change or a plan switch) after the hold ends." Also correct the comments on SEAT_DECREASE_HOLD_MINUTES and in `worker/billing.ts:440` and `:514-518` to match.
- Recommended: shorten the hold to the real in-flight bound. Only reads that started before Polar applied the PATCH need it. They start at most 10 s after `since` (TIMEOUT_MS) and take at most 5 s (SUBSCRIPTION_TIMEOUT_MS) plus a D1 write, so about 2 minutes is ample. That turns 10 minutes of blocked retries into 2.
- Optional: while a hold is in force, answer the `seats === purchased` and `expected` conflicts with a message that says Polar has not confirmed an earlier change yet, rather than one that says the seats changed in Polar. Then fix the dashboard comment at `public/js/views/billing.js:556`.

## Minor

### 2. Any newer state ends the hold, including one that does not carry the decrease

Where: `worker/plans.ts:924-928` (the `julianday(modified) <= julianday(subscription_modified_at)` condition) and `:1047-1049`. The README sentence at `README.md:476` ("a webhook or a read of the subscription from before Polar applied the change cannot put the previous count back") overclaims, and so does `worker/openapi.ts:4622-4623`.

Failure scenario. The hold treats "newer than the state the decrease started from" as "Polar has reported the decrease". Two cases break that:

- Two decreases in flight. A lowers 4 to 2 and B lowers to 1 (two tabs, or an API client). B's hold is set at 1. A's answer is newer, so it clears B's hold and stores 2. Two invites pass while B is still in flight. B then applies, and the team ends at `{allowed: 1, used: 2}`, so the person who accepts last is suspended. This is the symptom of issue 20.
- An unrelated Polar change during the PATCH, such as a payment method or metadata update, produces a newer state with the old seats. Its webhook clears the hold and stores 3 member seats. Two invites pass, then the PATCH applies 1 and leaves `{allowed: 1, used: 2}`.

Neither case is a regression, since the same race existed before the change. Both need a second change inside one Polar round trip, and the dashboard's confirm dialog and busy button make the first case unlikely from a single tab. The docs, however, now promise more than the code does.

How verified. Two scratch tests in the same file ("two decreases in flight", "an unrelated Polar change while the PATCH is in flight") use `polar.hold("PATCH")`. Both reproduced the outcomes above: after the first answer the stored state was `[2, null]`, then two invites got 201, and the final team was `{"allowed":1,"used":2}`.

Suggested fix. Either:
- Correct the README and OpenAPI wording to "a read of the subscription as it was when the decrease started cannot put the previous count back", and accept the narrow race; or
- Keep holding a newer state when it has more seats than the hold and Polar changed it shortly after the decrease started. Only a state that carries the decrease (`?13 <= seats_pending`), or one changed well after the PATCH must have finished, would end the hold. For example, add this as a third alternative in the last condition of holdsDecrease:
  `OR (?13 > seats_pending AND julianday(${modified}) < julianday(seats_pending_at) + 30.0 / 86400)`
  This compares Polar's clock with the Worker's, so the margin has to absorb clock skew. A portal increase in the first 30 s after a lost decrease would also be held until the hold ends. Write down that trade-off if you choose it.

### 3. The tests never assert the hold for a subscription whose `modified_at` is set

Where: `test/seats.test.mjs:110-112` (`onPlus`), `:726-790` (the two new tests), and `test/polar-stand-in.mjs:231-242` (`subscription()` has no `modified_at`).

Failure scenario. `onPlus` stores a state without `modified_at`, so in both new tests the held webhook passes the hold through the `${modified} IS NULL` branch. In production a subscription gets a `modified_at` on its first change, after which the hold relies on `julianday(modified) <= julianday(subscription_modified_at)`. No assertion covers that branch. It runs, unasserted, inside the last step of "seats follow the subscription as Polar has it now" (`test/seats.test.mjs:621`). A regression in that comparison, such as `<` instead of `<=`, would pass the suite. Also untested: a 4xx refusal after a held webhook (restore with the hold intact), a 4xx after a newer state cleared the hold (restore must do nothing), and a new subscription (another `subscription_id`) during a hold.

How verified. Reading the test setup and the stand-in. A scratch copy of the hold test with `onPlus(owner, 4, { modified_at: T0 })` passes ("the hold works when the stored modified_at is set"), so the code is right and only the coverage is missing. The SQL check (`/tmp/claude-0/s/604457144160/scratchpad/hold-review/sql-check.mjs`) covers the refusal and other-subscription cases at the SQL level.

Suggested fix. Give the subscription a `modified_at` in the setup of "a state Polar reported before a seat decrease" (or add a variant), and add a refusal-after-held-webhook case to the 4xx part of "seats follow the subscription as Polar has it now". If the fix for finding 2 is taken, the two scratch race tests can become regression tests.

## Nit

### 4. Whitespace slip in an unrelated line

`test/seats.test.mjs:93` changed `const team = async (owner)` to `const team =async (owner)`. It is unrelated churn; restore the space.

## Checked and found fine

- SQLite UPDATE semantics. Every SET expression reads the row as it was before the statement, so `held` sees the old `subscription_id` and `subscription_modified_at` even though the same statement sets them. Verified with node:sqlite (SQLite 3.54.1) running the `notOlder`, `holdsDecrease` and `latestModified` text taken from `worker/plans.ts`: a newer state cleared the hold, an equal one kept it, and an older one changed nothing (WHERE false, hold kept).
- NULL handling. A row with `subscription_id` NULL, `seats_pending_at` NULL, or an unparsable `seats_pending_at` makes `held` NULL or false, and every CASE then takes the clearing branch. `seats_purchased` never becomes NULL. A pending target of 0 counts as a hold (`IS NOT NULL`). Verified in the same SQL check.
- Parameter numbering. `holdsDecrease("?6", "?12", "?10")` matches the binds (subscriptionId, modifiedAt, stamp), and the decrease UPDATE (`?1` user, `?2` seats, `?3` since) and the restore (`?1` user, `?2` seats, `?3` account.seats_purchased, `?4` since) match theirs.
- The 10-minute boundary. `10 / 1440.0` is real division. A hold 9.99 minutes old was held and one 11 minutes old was cleared. Both sides of the comparison are Worker times, so Polar's clock is not involved.
- Restore on refusal. An intact hold restores and clears. A hold cleared by a newer state, or replaced by a later decrease (another `seats_pending_at`), leaves the row alone. When an earlier lost decrease held the account lower, the restore keeps that lower count and drops its hold. That is the stricter direction for invites, and the next state settles it.
- Other paths that end the hold: the end or revocation of the subscription (the ended branch clears it), another subscription (`subscription_id = id` is false), the route's own increase (its answer is newer), and a plan switch (its webhook is newer). `keepSeats` uses Polar's live seats, not the stored ones, so the hold does not affect it.
- Readers of `seats_purchased`. The invite guard (`worker/team.ts:229-248`), suspension (`seatAllowance`, `memberSuspended`), the account and admin views, and `ownerSeatAllowance` all read the clamped value, so none needed a change. Admin `setPlan` does not touch the seat columns.
- The `expected` check and the "seats cannot go below the people holding them" check are unchanged. Both compare with Polar's live count and the guarded UPDATE as before. Finding 1 covers their messages during a hold.
- Polar's `modified_at`. Polar's public source declares `RecordModel.modified_at` with `onupdate=utc_now`, nullable, default None. `update_seats` with `prorate` applies the change at once through `session.add` and `flush`; only `next_period` defers it, and decreases do not use that. A read before the flush returns the previous `modified_at` (or null), and the answer and later reads return a newer one, so the newer/older decision is right for the case the issue describes. `isoTime` cuts Polar's microseconds to milliseconds, so two changes within one millisecond would compare equal. That is negligible.
- Migration 0011 adds two nullable columns. The previous worker ignores them, and the README's deploy order applies migrations before `wrangler deploy`.
- Trust boundaries are unchanged. The route still requires a session user and writes only the caller's row, there is no new input, and no new data is exposed.
- A hold that has lapsed leaves its columns set until the next state applies. They have no effect, because the time condition fails.

## Verification runs

- Seats suite: 21 of 21 passed (`/tmp/claude-0/s/604457144160/scratchpad/hold-review/seats-run.log`). This run started at about 06:19 UTC, after the uncommitted changes described below had appeared, so it ran the working tree (the commits plus those changes, including the changed "did not answer" test), not the commits alone. The parent session reports that the full `npm test` passed on the commits.
- Scratch tests: 5 of 5 ran and printed the outcomes quoted above. They also ran on the working tree, but the uncommitted changes do not touch the seats route, the webhook path or `applySubscription`, and the scratch tests never call the scheduled handler, so the outcomes are those of the commits (`/tmp/claude-0/s/604457144160/scratchpad/hold-review/hold-scratch.test.mjs`, runner `/tmp/claude-0/s/604457144160/scratchpad/hold-review/run-scratch.mjs`, log `/tmp/claude-0/s/604457144160/scratchpad/hold-review/scratch-run.log`).
- SQL check: `/tmp/claude-0/s/604457144160/scratchpad/hold-review/sql-check.mjs`.
- Both runs used ports 8931 to 8933, with `LOCODECK_TEST_STATE` and `LOCODECK_TEST_BILLING_STATE` pointed into the scratchpad. Another session was running tests on `.wrangler/test-state` (port 8798), and the runner deletes its state directory at start. Every wrangler process these runs started has exited.

## Uncommitted changes seen during the review

These are outside the commits under review. I only looked at them to see how they bear on finding 1, and did not test them separately.

- `settleSeatHolds` reads each hold older than SEAT_DECREASE_HOLD_MINUTES from Polar, applies the state, and then clears the hold only if it still has the same `seats_pending_at`. A decrease the route starts in the meantime therefore keeps its own hold. This closes the gap where nothing re-read Polar.
- Per hold it makes one Polar request and about five D1 queries (`eventUser`, two `getAccountPlan` reads, the apply UPDATE and the clearing UPDATE). With SEAT_HOLDS_PER_RUN at 20, a full run is about 20 fetches and 100 or more D1 queries in one cron invocation, on top of the other hourly tasks. That is fine on the Workers Paid limits, but on the Free plan's 50 queries per invocation it would fail partway through and could take later tasks in the same run with it. Holds should be rare, so in practice a run handles one or two. Worth checking against the plan the instance runs on (see the unresolved questions).
- The 10-minute window, the 409 messages during it and the comment at `public/js/views/billing.js:556` are unchanged, so those parts of finding 1 still apply.

## Unresolved questions

1. Is the 10-minute hold a deliberate trade-off? The reads it guards against finish within about 15 to 20 seconds of the decrease starting.
2. For finding 2, do you want the narrower rule, which compares Polar's clock with the Worker's, or only the corrected wording?
3. I read Polar's `update_seats` through a summary of the public source, not line by line. That the PATCH answer carries the `modified_at` set at flush follows from SQLAlchemy's handling of a Python-side `onupdate` and matches the stand-in, but I did not check it against a live Polar sandbox.
4. Which Workers plan do the instances run on? This decides whether the hourly settling task's worst case (about 100 or more D1 queries in one invocation) fits.
