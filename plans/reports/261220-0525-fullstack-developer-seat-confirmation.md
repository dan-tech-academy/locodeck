# Seat changes are billed only as confirmed

Scope: the Billing page confirmed "Add N seats" or "Remove N seats" from the member seats it loaded, while `POST /v1/billing/seats` decided the change from Polar's live subscription. If the seats changed in Polar's customer portal after the page loaded, the owner could confirm one difference and be billed another. This work starts from c841657.

## Outcome

The charge now matches what the owner confirmed. There are two commits:

- 08c2fac `fix(billing): refuse a seat change confirmed from a count Polar no longer has`
- cae63be `fix(dashboard): confirm seat changes again when Polar's count has changed`

The full `npm test` passes, and `wrangler deploy --dry-run` bundles.

## Changes

### Server (`worker/billing.ts`)

- `POST /v1/billing/seats` accepts an optional `expected`, a whole number from 0 to 1000. It is validated the same way as `seats`; both now use the helper `isSeatCount`. An invalid value gets 400 `validation` with `details.field` `expected`, before Polar or the database is asked.
- The live subscription is read and applied as before. Then, if `expected` is present and differs from the live member seats, the route answers 409 `conflict` with `details: { purchased }`, where `purchased` is the live member seats. The message is: "The subscription now has N seats for the people you invite: its seats were changed in Polar since this was confirmed. Check the count and confirm again." Nothing is sent to Polar, and the route's own lowering UPDATE does not run. The stored count is the live one, because the read applied it.
- The check comes after the not-for-sale check, so an account that can no longer buy seats still gets that reason. It comes before the "already has N seats" check, so a stale confirmation always carries `details.purchased`.
- Without `expected`, the route behaves as before.

### Dashboard (`public/js/views/billing.js`)

- `seatChange(account, seats)` is a new export. It returns `{ more, diff, body }`. The confirmation dialog and the request now take their numbers from it, so `body.expected` is always the count the dialog showed.
- `seatsAfterConflict(account, err)` is a new export. For a 409 whose `details.purchased` is a whole number of at least 0, it returns the account with that count. It also moves `allowed` when `allowed` had been equal to `purchased`, which is the case on Plus and Pro. For any other error it returns null.
- When `updateSeats` gets such a 409, it sets the account to that count and clears the stepper value. It keeps the error and repaints, so the stepper, the price line and the summary show Polar's count, and the server's message appears under the stepper. Update seats stays disabled until the owner picks a count again. The input gets focus, and the cached billing account is fetched again in the background. Other errors are handled as before.

### Docs

- `worker/openapi.ts`: `SeatsUpdateRequest` documents `expected`, and the request example is `{ seats: 3, expected: 2 }`. The operation's 409 is a new named response, `SeatsConflict`, in place of the shared `Conflict`. It lists the four 409 cases with examples, including the one with `details.purchased`. The operation description covers `expected`.
- `README.md`: the seats row in the billing table documents the request body, so it now names `expected?` and the 409.

## Tests

- `test/seats.test.mjs` has a new test: "a seat change confirmed from a count Polar no longer has is refused with Polar's count, and goes through confirmed from it". It covers:
  - Invalid `expected` values (-1, 1001, 2.5, "5", null, true) get 400 with field `expected`, and Polar is not asked.
  - Each portal change below is made in the stand-in without a webhook. For each case, the test asserts a 409 with `details` exactly `{ purchased }` and the exact message. Polar gets only a GET, with no PATCH, and `GET /v1/billing` shows the live count.
    - "Remove 1 seat" from 5 while Polar has 2.
    - "Add 1 seat" from 5 while Polar has 2.
    - "Remove 1 seat" from 5 while Polar has 6, so the stored count is not lowered to 4.
  - With `expected` equal to the live count, the change goes through. Added seats are sent with `invoice` proration and removed seats with `prorate`. One case has a stored count that lags Polar's, which shows that the live count is what is compared.
  - A body without `expected`, after an unseen portal change, still starts from the live count, both lowering (`prorate`) and adding (`invoice`).
  - Against the old `worker/billing.ts`, this test fails at its first check: the old route accepted `expected: -1` and changed the seats. The other 18 pass.
- `test/dashboard.test.mjs` has a new test that needs no DOM: "a seat change sends the count it was confirmed from, and a refusal with Polar's count brings the card to it". It covers:
  - `seatChange` builds the body with `expected`.
  - `seatsAfterConflict` updates the seats without changing the account it was given.
  - `seatsPanel` then renders the stepper value, the price line and the summary from the new count, keeps Update seats disabled and shows the server's message.
  - Other errors give null: a 409 with `used`, a 409 without details, a 502, and a non-number or negative `purchased`.
- The `updateSeats` wiring (dialog, request, repaint, focus) is not run in a test, because it needs a DOM. Both helpers it relies on are tested.

Full run (`LOCODECK_TEST_PORT=8921 LOCODECK_TEST_BILLING_PORT=8922 LOCODECK_TEST_POLAR_PORT=8923 npm test`), exit 0:

| Group | Tests | Pass |
|---|---|---|
| api, cli, core, dashboard, device, mcp, oauth, openapi, team, turnstile | 204 | 204 |
| limits | 22 | 22 |
| writes | 4 | 4 |
| plans | 16 | 16 |
| billing | 36 | 36 |
| seats | 19 | 19 |

`npx wrangler deploy --dry-run --outdir <scratch dir>` bundled 624.51 KiB (152.74 KiB gzip).

## Notes

- Polar has no conditional update. A change made in the portal between the route's read and its PATCH can still be billed against the newer count. That window is the request's own few hundred milliseconds, not the time the page was open, and it was already there before this change.
- The worktree had no dependencies installed, so `npm ci` was run. The temporary seats-only runner and every `.wrangler` state directory were deleted, and no server is left running.
