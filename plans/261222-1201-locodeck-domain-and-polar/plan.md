# Move the hosted instance to locodeck.dantech.app and sell plans through Polar

Status: merged to `main` as https://github.com/dan-tech-academy/locodeck/pull/32 and live at https://locodeck.dantech.app since 2026-12-23 (see Deployment). Left for the owner: the Website field of the GitHub page, which a cloud session may not write, and asking Polar for its review, before which no card is charged.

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
- [x] Isolated review
- [x] Merged
- [x] Deployed and checked point by point

## Deployment (2026-12-23)

- Merged to `main` as `3589a39` ([pull request 32](https://github.com/dan-tech-academy/locodeck/pull/32), squashed) with every test passing (403) and the last isolated review leaving nothing blocking. Every comment of Devin Review was answered. Its trial ended before the last commit, which only changes README text, so it did not read that one.
- Remote D1: migration `0015_yearly_plans.sql` applied before the Worker. It only adds columns, and the previous Worker still answered on the new schema. Taken just before: the Time Travel bookmark `00000093-00000000-0000514a-967fd69bb9c2900b0d52054c9a18b326` (`wrangler d1 time-travel restore locodeck --bookmark=<bookmark>`) and an export.
- Worker: version `9d2ea00e-313b-4a7d-9796-00f71c6ce035`, replacing `a3fc5f68-b0be-45a2-8edc-f3e8f8426d9f`. It went up with its settings: who runs the instance, the sender of its email, the public address and the old host, the product IDs and the credit packs. The webhook secret came last, after the checks of the address, and made version `7c6532c5-9f27-45a4-97a9-533e5ec365c1`, the one that sells.
- How it went up: the changed files of `public/` went through the Cloudflare MCP server, since a cloud session's shell cannot upload them. `wrangler versions upload` then sent the rest, the version was checked at its preview address, and it got all traffic at 02:03 UTC.
- Checked on production, the address: the 59 served files match `main`. Landing, Pricing, Terms, Privacy, log in, sign up, password reset and the demo open without errors at 1440 and 375 px, and Terms and Privacy name the person, the contact and the law. Pages of the old address answer 301 to the same page of the new one. A test account signed up in the browser and used the API, the CLI installed from each address, its MCP bridge, and MCP over HTTP with a token and with OAuth, at both addresses. One reset email from `no-reply@locodeck.dantech.app` was delivered.
- Checked on production, selling: every buy button on Pricing and on the Plan page opens the right product at the right price with the email locked. One order with a 100% discount made its account Plus within a second. It was cancelled in Polar's portal and kept again, one seat was added and given back, and deleting the account ended the subscription and removed the customer from Polar. All 13 notices of Polar were answered 200 at the first try. The discount and the test accounts are deleted; the order of $0 stays in Polar's history.
- The portal asks for a card before it keeps a cancelled subscription, so the test order, which has none, was kept through Polar's API.
- The first hourly run on the new version, at 02:23 UTC, ended without an error.
- Not checked on production: anything that charges a card, since Polar takes no payment before it has reviewed the organization. Plans by the year, switches, renewals and credit packs ran against Polar's sandbox.
- Rolling back: "Going back" in [phase 4](phase-04-release.md).
