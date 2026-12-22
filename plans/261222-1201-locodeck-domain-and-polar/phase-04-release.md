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

- Selling: delete the webhook secret from the Worker and every plan limit and buy button is gone; accounts keep their rows.
- Address: delete `SITE_OLD_HOSTS` and the old address serves its pages again.
- Code: roll back to the previous version. The new columns do not disturb it.
- Data: the restore point of step 2.
