# Phase 4: release

## Before the code is out

- [x] Attach `locodeck.dantech.app` to the Worker through Cloudflare's API, which makes its DNS record and certificate. The `workers.dev` address stays on.
- [x] Turn on Email Sending for `locodeck.dantech.app`. The records of `dantech.app` itself stay as they are: the zone had 30 records before and has the same 30 and 7 new ones now.
- [ ] Make the products and the webhook endpoint in the Polar organization of locodeck.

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
- Code: the previous version knows only plans paid by the month. It can come back until the first plan by the year is sold. After that a fault is fixed forward.
- Data: the restore point of step 2 takes the plan and the credits from everybody who bought after it, so it is for the time before the first sale.
- Events that were lost, or that the previous version answered: see in Polar that the endpoint is enabled, forget the ids of the subscription events (`DELETE FROM billing_events WHERE type LIKE 'subscription.%'`), then redeliver one event of each live subscription. Without the second step nothing happens, since Polar sends the same `webhook-id` again.
