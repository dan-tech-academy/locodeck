# Billing review fixes: webhook order, delivery records, admin sign-up and smaller items

## Outcome

Every billing finding assigned to this piece is fixed, with tests, and `npm test` passes: 217 tests, none failing or skipped. The first server ran 150 tests in the main group, 22 in limits and 4 in writes. The billing server ran 10 in plans and 31 in billing. The review counted 205 before this piece, and this piece adds 12: 11 in the billing suite and 1 in the api suite. `node --test test/core.test.mjs` passes 16 of 16 against the rewritten `applySubscription`, and `npx wrangler deploy --dry-run` bundles cleanly.

Files changed: `worker/billing.ts`, `worker/polar.ts`, `worker/plans.ts` (only `SubscriptionUpdate` and `applySubscription`), `worker/index.ts` (only the /v1 middleware), `worker/routes/auth.ts`, `worker/openapi.ts`, `test/billing.test.mjs`, `test/api.test.mjs`, and three README sections: "Upgrades, downgrades and cancellation", "Enterprise and instance admins" and "Turn on plans and billing with Polar".

## Changes per finding

### Out-of-order subscription events (blocker)

- Every `subscription.*` event now counts only as a notice. The handler fetches `GET /v1/subscriptions/{id}` with the usual headers and applies that state, not the payload. The user comes from the fetched object's `customer.external_id`, or else from `metadata.user_id`.
- When Polar answers 404, the event is ignored with 200. Any other failure, whether network, 5xx or another 4xx, answers 502 `billing_unavailable`, so Polar retries.
- `applySubscription` now makes every decision in SQL, against the row as the UPDATE finds it. That covers a new period, an upgrade, Enterprise, and whether an end applies. As a result, applying the same state twice gives credits only once, even when both applications run at the same time.
- An end moves the account to Free only when the ended subscription is the stored one and its stored status was live. The end of a subscription the account has left changes nothing, as before. An end the account never got its plan from, such as an admin-set plan, only records the subscription.
- A state that is not ended is never applied over the same subscription's stored final status (`canceled`, `incomplete_expired`). This closes the narrow race in which one delivery fetched a state before the revoke but wrote it after.
- README step 4 now lists `subscriptions:read` among the token's scopes.

### Webhook-id recorded before the event applied

- The route answers 200 at once when the webhook-id is already in `billing_events`. Otherwise it applies the event and only then records the id (`ON CONFLICT DO NOTHING`).
- A failed or cancelled apply leaves no record, so Polar's retry and a manual redelivery both apply the event.
- Purchases stay keyed by the order ID, refunds by the refunded total, and subscriptions by the fetched state.

### Admin rights through ADMIN_EMAILS

- Sign-up refuses an address listed in `ADMIN_EMAILS` with exactly the answer a taken address gets: 409 `conflict`, "Email already registered". It runs the same user lookup first, so the two cases also take the same path.
- Each plan change and credit grant by an admin logs one JSON line with `action`, `admin_id`, `user_id` and the new values: the plan and limits, or the credits and the resulting purchased balance. The line holds no emails and no free-text note.
- The README now tells operators to sign each admin up first and only then list the address. The OpenAPI sign-up description mentions the 409.

### Webhook path never rate limited

- The middleware exempts `POST /v1/billing/webhook` only while `billingEnabled(env)`. In that case it also stops resolving credentials for the path.
- With billing off, the path is charged like any other: per credential, or per client address when there are none.
- With billing on, the route charges the client address both for a body over 1 MiB and for a bad or stale signature.

### Revocation ignored for a product no longer configured

- An event whose subscription has ended applies whatever its product. `SubscriptionUpdate.plan` may be `null` only when `ended` is true.
- A live state for a product the instance does not sell still changes nothing. The README asks operators to keep a product configured while it has subscribers, because the renewals of an unconfigured product give no credits.

### Concurrent partial refunds

- The refund grant and the balance change now run in one batch.
- The INSERT works out the credits to take back as the pack's share minus the order's refunds recorded so far, and inserts only when that amount is positive. Two refunds processed at the same time therefore take back the pack at most.

### Nits

- `addressIn` follows `https:` addresses only, unless `POLAR_API_URL` is set.
- `productPrice` caches a failure for 60 seconds and rethrows it from the cache. The plans route still shows `price: null` meanwhile.

### Several live subscriptions per customer

README step 1 now says to keep Settings > Subscriptions > "Allow multiple subscriptions" off. Polar's guide confirms both the name and the location (https://polar.sh/docs/guides/allow-multiple-subscriptions-per-customer). The setting is off by default, and the API field is `subscription_settings.allow_multiple_subscriptions`.

## Tests added

- The Polar stand-in in `test/billing.test.mjs` now serves `GET /v1/subscriptions/:id` from a map the tests set. `polar.failures` makes it answer 500 on demand. A subscription delivery sets the stand-in's state from its payload unless it passes `late: true`.
- Webhook ordering:
  - A late active event after a revocation leaves the account on Free, and the fetch is checked, headers included.
  - A late event of an old ended subscription after a newer Pro one changes nothing.
- Webhook delivery records:
  - A delivery whose apply fails (stand-in 500) answers 502 and is not recorded. The next delivery with the same webhook-id applies the event.
  - An event about a subscription Polar answers 404 for changes nothing, and its delivery is recorded.
- Subscription state:
  - Applying the same state twice gives credits once. This is tested in turn and side by side, for the same period, a new period and an upgrade.
  - An end event for an unconfigured product ends the stored subscription.
- Charges and refunds:
  - A body over 1 MiB is charged against the client address. 48 bad-signature refusals use 96 units, then the third oversized request gets 429.
  - With billing off, the webhook path is charged: in `test/api.test.mjs`, 120 requests from one address on the first server produce 429s.
  - Two concurrent partial refunds take back 25,000 credits in total, and the account's other pack stays.
- Sign-up and admins:
  - Sign-up with the listed admin address, in any case, gets a response identical to the one for a taken address.
  - The billing suite now creates its admin under another address and then renames it, through the new `adminUser()` helper.
- Polar client:
  - In-process unit tests, with `fetch` mocked, check the 60-second failure cache and the https-only rule.
  - The server price test is split. The first test checks that no prices show while Polar is down, and that Polar is not asked again within the minute. The last test checks the prices once that failure has aged out. It waits for whatever part of the 65 seconds since the first test is left, which was 32 seconds in this run.

## Not confirmed, or worth a look

- The full suite ran three times on the final code. Runs 1 and 3 passed all 217 tests. Run 2 had one failure in the device suite ("an expired request cannot be decided or collected..."). There, a `wrangler d1 execute` call exited non-zero, with only the proxy warning on stderr. This is the same flake that `261219-1639-fullstack-developer-plan-limits.md` records, in code this piece does not touch.

- Polar's reference for `GET /v1/subscriptions/{id}` lists the scopes `subscriptions:read` and `subscriptions:write`. It does not say whether `subscriptions:write` alone is enough, so the README asks for both, as decided.
- A small race remains for transitions that do not end the subscription. If two deliveries of one subscription fetch state on either side of a plan switch and write in the opposite order, the older state can win until the next event. Closing it fully means storing Polar's `modified_at`, which needs a column in a migration that this piece does not own.
- The admin action log line is not asserted by a test, because it goes to the `wrangler dev` output, which the suites cannot read.
- `test/core.test.mjs` was not changed. It is not in this piece's ownership, and it still passes against the new `applySubscription`.
