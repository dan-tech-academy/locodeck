# Phase 4: release

## Before the code is out

- [x] Attach `locodeck.dantech.app` to the Worker through Cloudflare's API, which makes its DNS record and certificate. The `workers.dev` address stays on.
- [x] Turn on Email Sending for `locodeck.dantech.app`. The records of `dantech.app` itself stay as they are: the zone had 30 records before and has the same 30 and 7 new ones now.
- [x] Make the products and the webhook endpoint in the Polar organization of locodeck. The endpoint comes last, after the deployment, since its secret starts the sale.

## Release

1. Merge when the tests pass and the isolated review leaves nothing blocking.
2. Take a D1 restore point and an export, then apply migration 0015, which only adds columns the current Worker ignores.
3. Deploy, check the version at its preview address, and give it all traffic.
4. Store the settings: who runs the instance, the sender of its email, the public address and the old host, the product IDs, the credit packs and the webhook secret. Selling starts with the last of them.
5. Set the address on the GitHub page.

## Checks

Every point of "Done when" in the plan, on production, with test accounts that are deleted afterwards. A test order with a 100% discount is cancelled and its discount deleted.

## Going back

- Selling: archive the products in Polar. Polar then refuses new checkouts of them and switches to them, while live plans, their seats, renewals, scheduled changes and events go on. The buttons stay, and a press answers 502. Keep the webhook secret and the product settings for as long as anybody pays: without them renewals, ends and seats that were paid for do not arrive.
- Address: delete `SITE_OLD_HOSTS` and the old address serves its pages again.
- Code: the previous version knows only plans paid by the month, so its code can come back until the first plan by the year is sold. Bring it back by deploying its commit, which keeps the stored settings. Do not roll back to the old version on Cloudflare: a version holds the settings of its own time, and the old one has none of Polar's, so billing would be off for everybody and Polar's events would get 404. After the first plan by the year a fault is fixed forward.
- Data: the restore point of step 2 takes the plan and the credits from everybody who bought after it, so it is for the time before the first sale.
- Events that were lost, or that the previous version answered. Polar tries an event ten times within about half an hour, and turns the endpoint off once ten events in a row have failed:
  1. See in Polar that the endpoint is enabled.
  2. Forget the ids of the subscription events: `DELETE FROM billing_events WHERE type LIKE 'subscription.%'`. Without this the next step does nothing, since Polar sends the same `webhook-id` again.
  3. Redeliver one event of each subscription, the ended ones too. Of the subscriptions an account already has, the hourly task finds a missed renewal by itself within hours, and any other change within a week.
  4. Redeliver the `order.paid` and `order.refunded` events that failed or were skipped. Their ids were not recorded, so nothing has to be forgotten.
  5. While the endpoint was off Polar made no events. The hourly task finds the plans bought in that time, and the credit packs when the access token has the scope `orders:read`. [README](../../README.md#after-polars-events-were-lost) says what it does not find and how to get that to its account.
