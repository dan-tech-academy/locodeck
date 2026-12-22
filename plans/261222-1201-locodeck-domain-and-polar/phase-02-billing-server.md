# Phase 2: yearly plans, monthly credits and one Polar customer per account

## What Polar does

Checked in Polar's sandbox on 2026-12-22 with API version 2026-10:

- A product's `recurring_interval` is `month` or `year`; a subscription carries its own `recurring_interval`, `current_period_start`, `current_period_end`, `seats` and `pending_update`.
- `proration_behavior: "invoice"` applies a product change at once and charges the difference. When the interval changes, a new period starts now; when it stays, the period stays. Seats are kept.
- `proration_behavior: "next_period"` schedules the change in `pending_update` (`product_id`, `applies_at`). Scheduling or clearing one sends `subscription.updated` but leaves `modified_at` as it was. A second scheduled change replaces the first, and a change that applies at once removes it. At the renewal the scheduled product applies with its own interval, and the seats stay.
- A subscription set to end refuses a product change with 403 `AlreadyCanceledSubscription`, and keeps its scheduled change when it is resumed.
- `GET /v1/customers/external/{id}` answers 404 for an unknown account. `POST /v1/customers/` answers 422 when the external ID or the email (in any case) already belongs to a customer, or when the email's domain takes no mail. After a customer is deleted, the same external ID and email can be used again.
- `modified_at` is null until a subscription changes for the first time; `created_at` is always there.
- Polar's API reads subscriptions and customers from a copy of its database, as its source shows, and that copy can be about half a second behind. Its events do not wait for the copy: in the sandbox some came 0.1 seconds after the change.
- A change that is billed at once charges the card inside the request, which took 1.4 to 3 seconds in the sandbox.
- An event that is not answered with a 2xx within 10 seconds is sent again, 10 times in all. After 10 events in a row that failed for good Polar turns the endpoint off. Redelivering one by hand sends the same `webhook-id`.
- The same product or seat count sent again bills nothing.
- An archived product refuses new checkouts of it and switches to it with 422 "Product is archived." Its subscriptions still renew, take seats and can be cancelled, and a change to it that was scheduled before still applies at the renewal.
- A checkout made with `customer_id` opens with that customer's email, locked.
- Polar sends the buyer back to `success_url` with `customer_session_token` added to its query, in front of the `#…` part, which it keeps.

## Settings

`POLAR_PRODUCT_PLUS_YEARLY` and `POLAR_PRODUCT_PRO_YEARLY`: the product of each plan paid by the year. Optional; a plan without one is sold by the month only. They stay for as long as somebody pays by the year: renewals and seats of a product that is not configured do not arrive. Already in `worker/types.ts` and in the billing server's settings in `test/run.mjs` (`prod_plus_yearly`, `prod_pro_yearly`).

## Data (`migrations/0015_yearly_plans.sql`)

Five nullable columns on `account_plans`, no backfill:

| Column | Holds |
|---|---|
| `billing_start`, `billing_end` | the period the subscription has been paid for |
| `billing_interval` | how it is paid now: `month` or `year` |
| `subscription_interval` | how it is paid from the next renewal, as `subscription_plan` is the plan from then |
| `subscription_asked_at` | when Polar was asked for the state stored here |

The first four are null without a subscription and after one ended. A row from before the migration has a live subscription and nulls until Polar's next word about it: it reads as paid by the month, and its paid period as the credit period.

`period_start` and `period_end` keep their meaning, the credit period, which every reservation and refund of credits depends on.

## Credit months

- `creditMonth(start, end, now)` gives the month of the paid period that `now` falls in. Month n runs from `start` plus n months to `start` plus n + 1 months, each counted from the original start and held to the month's last day (31 January, 28 February, 31 March).
- A rest shorter than 15 days belongs to the month before it, so a subscription paid by the month always has one credit month, exactly its paid period, also when Polar's anchor day makes that a few days longer than a calendar month.
- Before the start it is the first month, after the end the last one, so a state from an older period never starts a new month. A null start or end passes through, as today.
- `applySubscription` keeps its rules and gets the credit month's bounds where it had the billing period's: a later month gives the full allowance, the same one gives nothing twice. It also stores the five columns.
- Of two states of the same subscription the one Polar changed later is newer. A scheduled change leaves `modified_at` as it was, so between equal ones the state that was asked for later is newer. An older state changes nothing, also when its answer comes last.
- `getAccountPlan` starts the next credit month of a live subscription by itself when the month is over and the paid period is not. After the paid period's end it waits for Polar, as today, and a state that still names the period that is over starts no month either. The update holds only for the row it read (the old `period_end` and the plan), so two requests renew once and a plan changed meanwhile is not given another plan's allowance.

## API

- `GET /v1/billing/plans`: every plan gains `yearly`, `{ price, seat_price }` in the shape of the monthly pair, or null when the plan is not sold by the year (Free, billing off, no yearly product). Its prices are null when Polar cannot be reached.
- `POST /v1/billing/checkout` takes `interval`, `month` or `year`. Without one a plan is paid the way the account pays now, or by the month. 400 `validation` with `field: "interval"` for another value, for a plan not sold that way, and with a credit pack.
- What is charged is what was confirmed. `POST /v1/billing/checkout` takes `expected`, what the page said a press does (`checkout`, `now` or `next_period`), and `seats`, the member seats the price was for; `POST /v1/billing/seats` takes `plan` and `interval`, what the price of a seat was for, next to its `expected` count. When the account or Polar has something else by now, the answer is 409 `conflict` with what it has, nothing is sent to Polar, and the page shows the account as it is now. All of them are optional.
- `GET /v1/billing`: `plan.interval` is how the plan is paid now, null for a plan without a live subscription. `subscription.interval` is how it is paid from the next renewal, null once it ended. `subscription.current_period_end` is the paid period's end; `credits.period_start` and `credits.period_end` are the credit month's.
- A product stands for a plan and an interval. The interval paid now is the subscription's `recurring_interval` when that is month or year, else its product's; the next one is that of the scheduled product.

## Changing a live subscription

- At once, charging the difference: a plan of the same or a higher rank whose interval is not shorter (Plus to Pro, month to year, Plus by the month to Pro by the year).
- At the next renewal: everything else (Pro to Plus, year to month, Plus by the year to Pro by the month).
- 409 `conflict` for the plan and interval the account is on, for the ones already scheduled, and while the subscription is set to end.
- Every change is decided again from the subscription as Polar has it now. The seats stay, as Polar keeps them.
- A change that charges the card waits 30 seconds for Polar's answer, any other request 10. When no answer comes, or a 5xx, the change may have gone through: 502 `billing_unavailable` with `details.unconfirmed`. The page then claims no plan and waits for Polar's notice. Asking again charges nothing twice, since the request names the plan or the count to have and Polar is read first.
- The Plan page makes one change of the subscription at a time.

## Notices from Polar

- An event says only that something changed, and the state comes from Polar's API. When that state is older than the one in the event, or Polar has no subscription that was only just made, the delivery gets 502 and Polar sends it again. An event older than 10 minutes takes the state as it is, so nothing fails for long. A revocation does not wait for the read.
- An event can be lost for good, as when the instance is down for hours. Every hour a task reads up to ten live subscriptions from Polar and applies them: those whose paid period ended more than an hour ago, and any other that was not read for a week. A renewal then gives its credits, and an end puts the account on Free. When Polar does not have the subscription, or its product is not one the instance sells, the account keeps its plan and the log says so.

## One Polar customer per account

Every account has its own customer in Polar, made before its first checkout, so the payment page opens with the account's email and nobody types it. Before a checkout the server asks for the customer by the account's ID and makes one with that ID and the email when there is none. It sends no name: the privacy policy lists what Polar sees. If Polar refuses, it is asked once more, since another checkout of the same account may have made the customer meanwhile. When there is still none, the answer is 409 `conflict` with one message for both causes (the address belongs to another customer there, or takes no mail), and no checkout is made. The checkout names the customer by `customer_id` and keeps `metadata.user_id`.

An account can be deleted while a checkout of it is opening. The deletion asks Polar to forget the customer once more when the account is gone, and a checkout that made its customer looks whether the account is still there: if not, it deletes the customer and answers 401.

## Tests

- `creditMonth`: every month of a year from 22 December and from 31 January, a leap day, a paid month with a later anchor day, a rest of 14 and of 16 days, before the start, after the end, nulls.
- A yearly subscription: its state sets the paid period and the first credit month; later states of the same period give no credits again; a month later the first request refills once, also with two requests at a time; after the paid period's end nothing refills until Polar renews; a scheduled switch to monthly shows and then applies; the end of the subscription clears it all.
- Month to year on the same plan, both plans, all switches of the table above with the body sent to Polar, all refusals.
- A row from before the migration with a live subscription.
- Customers: made once and reused, found when it exists, two checkouts at once, refusal, Polar unreachable, an account deleted meanwhile. The stand-in keeps customers and refuses as Polar does.
- States read before a change and applied after it, with and without `modified_at`.
- An event ahead of Polar's API, an answer lost after the card was charged, and a paid period that ended without a word (renewed, ended, unknown to Polar, Polar failing).
- A plan or seats confirmed on a page older than the account: refused, nothing sent to Polar.
- `GET /v1/billing/plans` with and without yearly products, and with billing off.
- The stand-in follows Polar: `modified_at` does not move for a scheduled change, an interval change starts a new period, a change at once removes a scheduled one.
- The API document describes every field and the README's API table matches.

## README

"Plans and billing", "Teams and seats" where prices are named, the API rows, and "Turn on plans and billing with Polar": the yearly products and their settings, private products and why, the token's scopes, what an account's customer is, and that Polar takes only email addresses that receive mail.
