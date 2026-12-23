# Move the hosted instance to locodeck.dantech.app and sell plans through Polar

Status: in progress.

## Outcome

The hosted instance runs at `locodeck.dantech.app` and sells Plus, Pro and AI credit packs through Polar, by the month and by the year.

## Done when

1. The new address opens the landing page, Pricing, Terms and Privacy. Terms and Privacy name who runs the instance, how to reach them and the law that applies.
2. Sign up, log in, the CLI, the API and MCP work at the new address. Pages of the old `workers.dev` address move there by themselves; the CLI, the API and MCP keep answering at the old one.
3. README, CLI, SDK and the GitHub page give the new address.
4. A password reset email sent from `no-reply@locodeck.dantech.app` arrives.
5. Prices in Polar: Plus $9 a person a month or $75.60 a person a year; Pro $20 plus $9 a person a month, or $168 plus $75.60 a person a year; credit packs at $5, $20 and $60.
6. A yearly plan gets its AI credits every month.
7. In Polar's sandbox: buying by the month, buying by the year, adding a person, moving up, moving down, cancelling, buying credits and deleting the account all work.
8. In production: the buy buttons open the right product at the right price with the email locked, and Polar's notices reach the instance.
9. Tests pass, an isolated review leaves nothing blocking, and the work is merged and deployed.

## Decisions

- Owner, 2026-12-22: the prices above; pages move while programs keep their address; yearly plans refill monthly; the buy buttons are on from the day this is deployed; the owner submits the organization for Polar's review; deleting a paying account ends the plan at once with no refund.
- The public address, the old hosts and the Polar product IDs are settings of the Worker, stored with `wrangler secret put` like `SITE_OPERATOR`. They describe one instance, and `wrangler.jsonc` is shared by everyone who hosts a copy.
- The custom domain is attached through Cloudflare's API and stays out of `wrangler.jsonc`: with a route there, `wrangler deploy` would turn the `workers.dev` address off.
- A plan paid by the year keeps monthly credits by splitting the paid period into credit months. Nothing in Polar has to change for that.
- Products in Polar are private, so a plan changes only on the Plan page, where the rules below hold.

## Pieces

| Piece | File | Owns |
|---|---|---|
| Address | [phase-01-address.md](phase-01-address.md) | `worker/site.ts`, `worker/index.ts`, `worker/oauth.ts`, `wrangler.jsonc`, the CLI's default address, the SDK's comment, address lines of `README.md`, `test/site.test.mjs`, `test/oauth.test.mjs`, the suite list in `test/run.mjs` |
| Billing server | [phase-02-billing-server.md](phase-02-billing-server.md) | `worker/plans.ts`, `worker/billing.ts`, `worker/polar.ts`, `worker/openapi.ts`, `migrations/0015_yearly_plans.sql`, `test/polar-stand-in.mjs`, `test/plans.test.mjs`, `test/billing.test.mjs`, `test/seats.test.mjs`, `test/account-billing.test.mjs`, billing sections of `README.md` |
| Pages | [phase-03-pricing-and-plan-pages.md](phase-03-pricing-and-plan-pages.md) | `public/js/plans.js`, `public/js/views/pricing.js`, `public/js/views/billing.js`, `public/js/views/team.js`, `public/js/app.js`, `public/css/`, `test/dashboard.test.mjs` |
| Release | [phase-04-release.md](phase-04-release.md) | Cloudflare, Polar and GitHub settings, the deployment record |

`worker/types.ts` and the server settings in `test/run.mjs` are changed before the pieces start, so no two pieces touch the same lines. The address and pages pieces do not wait for the billing one: the shape of the API they share is fixed in phase 2.

## Progress

- [x] Facts about Polar checked in its sandbox (phase 2, "What Polar does")
- [x] Address
- [x] Billing server
- [x] Pages
- [x] The whole flow of point 7 through a local instance connected to Polar's sandbox
- [ ] Isolated review
- [ ] Merged
- [ ] Deployed and checked point by point
