# README: plans and billing

Date: 2026-12-19. Plan: `plans/261219-1639-account-plans-billing/plan.md` (piece D, docs). Scope: `README.md` only.

## Outcome

The README documents account plans and Polar billing. Every internal link resolves to a heading, and no test reads the README.

## What was added

- Contents: "Plans and billing", after "Rate limits and costs".
- "Plans and billing": plans are off without Polar, the plans table, credit packs, prices from the Polar products, the 402 `plan_limit` envelope, and subsections for how words are counted, the words limit, AI credits, API keys per project, upgrades and cancellation, and Enterprise and instance admins.
- "Deploy your own", "Turn on plans and billing with Polar": try it in the sandbox first, then seven numbered steps (organization, products, `wrangler.jsonc` vars, access token, webhook endpoint and events, `ADMIN_EMAILS`, migrations and deploy). It also says when billing turns on and how the hourly cron counts words on an instance that already has data.
- REST API: a "Billing and admin" table, and the `GET /v1/auth/config` row now names `billing`.
- "Rate limits and costs": one sentence saying plans are separate from these guards and that the guards stay in place.
- "Development & testing": the `npm test` line no longer gives a test count. The paragraph describes the second server with billing on and the Polar stand-in.

## Evidence

- Code in this branch: the plan figures, word counting, the words, credits and API key checks, the `credits` field of `POST /translate`, device approval and collection, the cron, the dashboard pages, and `test/run.mjs`. The two ICU word counts in the README come from running `countWords` in Node 22.
- From the contract only, because `worker/billing.ts` and `worker/polar.ts` are not in this branch: the billing and admin routes, the `billing` flag of `GET /v1/auth/config`, webhook verification, how plan switches take effect, and what the billing suite covers.
- From Polar's documentation: the dashboard menus (Catalog, Settings > Access Tokens, Settings > Webhooks), the Raw format, the ten event names, the sandbox having its own organization and tokens, and the scope that each API operation in the contract needs.

## Where the code differs from the contract (the README follows the code)

- Until an admin sets them, Enterprise defaults to unlimited words and keys and 10,000 credits a month. The README says this next to "Set by an admin".
- `POST /translate` answers 402 for credits only when some strings fit the day's character cap. Otherwise it answers 429 `quota_exceeded` as before.
- The `credits` field of `POST /translate` is null on an instance without plans.
- Account word totals move only while billing is on. The cron recounts them once billing is turned on.
- When an admin puts an account on Plus or Pro without a Polar subscription, its credits renew each calendar month.

## Not confirmed

- Token scopes. The README lists `products:read`, `checkouts:write`, `customer_sessions:write` and `subscriptions:write`, derived from the contract's Polar calls. If `worker/billing.ts` calls anything else, such as reading a subscription or a customer, the list must grow.
- Webhook API version. Polar's endpoint form asks for one (default `2026-10`). The contract fixes `Polar-Version: 2026-10` for requests but says nothing about webhook payloads, so the README does not mention it.
- Enterprise and credit packs. The contract gives Enterprise accounts 409 on checkout, but the dashboard offers credit packs to Enterprise. The README table repeats the contract.
- The 10-minute price cache, a plan default, is not in the README because no code in this branch has it.

## Findings for the lead

- The CLI `translate` command prints "this instance's daily machine translation limit is reached" whenever keys are deferred, which includes keys deferred for lack of credits. Its `--json` output also leaves out `credits`.
- The cron counts at most 1,000 translations from before the migration each hour, so 100,000 of them take about four days. Until the first recount after billing turns on, every account's total starts at 0, so stored data is not held to the limits yet. Production applies migration 0009 with billing off, so the backfill should be finished before billing is turned on there.
- The "Deploy your own" sentence about the hourly cron and the Features list were left unchanged, as instructed. Neither mentions plans.
