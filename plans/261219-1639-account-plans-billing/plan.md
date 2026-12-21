# Account plans: Free, Plus, Pro and Enterprise with Polar billing

Status: done, deployed with billing off (2026-12-19). Tracking issue: https://github.com/dan-tech-academy/locodeck/issues/10, pull request https://github.com/dan-tech-academy/locodeck/pull/13

Since 2026-12-20 the plans are Free, Plus and Pro, and there are no instance admins: see [Instance admins and Enterprise removed](#instance-admins-and-enterprise-removed-2026-12-20). The table and decisions below record the plan as first built.

## Outcome

Instances that sell locodeck as a service limit each account by plan; every plan has every feature. Plans apply only when the instance configures Polar. An instance without that configuration (self-hosted) has no plan limits and no billing UI, and behaves exactly as before.

| | Free | Plus | Pro | Enterprise |
|---|---|---|---|---|
| Price | $0 | $9 a month | $29 a month | Contact (`BILLING_CONTACT_URL`) |
| Words stored | 20,000 | 100,000 | Unlimited | Set by an admin |
| AI credits a month | 100 | 1,000 | 10,000 | Set by an admin |
| API keys per project | 1 | 5 | Unlimited | Set by an admin |

Credit packs, for any plan: 5,000 credits for $5, 25,000 for $20, 100,000 for $60.

## Decisions (user, 2026-12-19)

- Plans are on only when Polar is configured; self-hosted instances stay unlimited.
- Polar is the payment provider (merchant of record): subscriptions, one-time credit packs, customer portal, signed webhooks. The Polar organization does not exist yet: code first, production runs with billing off until the user creates it.
- Words: the words of every stored translation (base language, every target language, machine output included) in every project the account owns. Deleting frees them.
- 1 AI credit = 1 source word machine translated into 1 language. The plan's monthly credits renew each period and do not roll over; purchased credits never expire and are spent after the plan's credits.
- Over the words limit: the request that would add words is refused as a whole (HTTP 402 `plan_limit`, with an upgrade link). Reading, export, deleting and shortening keep working. Data is never deleted.
- Enterprise: "Contact us"; an instance admin (`ADMIN_EMAILS`) assigns the plan with custom limits and grants credits. Payment happens outside the system.
- Dashboard: a Billing page, a public Pricing page linked from sign-in, an upgrade button on limit errors.
- Done includes merge to main and a production deploy (billing off there).
- Out of scope: creating the Polar organization, products and webhook endpoint; API key concurrency; yearly billing; members and seats; new CLI commands; email notifications.

Defaults chosen by the orchestrator (reversible):

- Words are counted with `Intl.Segmenter(<language tag>, { granularity: "word" })`, counting segments with `isWordLike`; an invalid tag falls back to `"und"`. So Japanese, Chinese and Thai count by dictionary words. ICU messages count as written.
- Free and Enterprise credit periods are UTC calendar months; Plus and Pro follow the Polar billing period. An upgrade gives the new plan's full monthly credits at once.
- Keys that exist keep working after a downgrade; only creating keys is refused.
- Prices shown come from the Polar products (cached for 10 minutes), so a price change needs only Polar. Limits live in `worker/plans.ts`.

Decisions after the isolated review (orchestrator, 2026-12-19; report `plans/reports/261219-1812-code-reviewer-plans-billing.md`):

- Subscription webhooks are notifications: the current subscription is read from Polar (`GET /v1/subscriptions/{id}`, token scope `subscriptions:read`) and applied, so late or reordered deliveries cannot restore an ended plan or override a newer subscription.
- A webhook delivery is recorded only after it applied; every handler is idempotent.
- The words limit is exact, also for parallel requests: a guard in the write's own D1 batch aborts it when the total would pass the limit. This replaces the earlier default that racing requests could overshoot by one request.
- With billing off nothing costs more than before: words are counted only while billing is on, the cron backfills uncounted rows by a rowid cursor only while billing is on, and there is no partial index.
- Admins stay identified by `ADMIN_EMAILS` (as confirmed), but sign-up refuses a listed address the same way as a taken one, and admin actions are logged. Admins sign up first, then get listed.
- An admin-set Plus or Pro plan renews by calendar month when the account has no live subscription.
- Follow-ups filed instead of built: faster backfill of existing words (issue 11), calling off a scheduled downgrade (issue 12).

Decisions after the second review (orchestrator, 2026-12-19; report `plans/reports/261219-1905-code-reviewer-review-fixes.md`):

- At the words limit a write is refused only when it makes the texts it touches longer in words, so shortening, clearing and state-only changes always pass, also for rows counted later by the cron. The account total still moves by the accounting difference.
- Subscription states are applied in Polar's order: `subscription_modified_at` keeps the `modified_at` last applied, and an older state of the same subscription changes nothing. `unpaid` is final, and a `subscription.revoked` event ends the stored subscription.
- After billing is switched off and on within the hour, an operator recounts by deleting the counting cursor (README).
- Sign-up writes the plan row only with billing on; the hourly recount adds missing rows.

Decisions after the third review (orchestrator, 2026-12-19; report `plans/reports/261219-1945-code-reviewer-third-review.md`):

- No blocker or major. A write that keeps a translation's text, as its read finds it, keeps the text's stored word count, so a state change alone does not move the total or meet the limit, even after a runtime update changes how a text would be counted. A fourth review of that fix (`plans/reports/261219-1956-code-reviewer-fourth-review.md`) found no blocker or major.
- Accepted rather than built: the same-text decision comes from the write's read. Only if the runtime's word boundaries changed and other requests rewrite the same cell away and back within the same moment can a state change still get 402 (a retry passes) or the total drift until the hourly recount. Deciding it inside the batch would add conditions to every translation write for a case that needs all three at once.
- An automated review on the pull request (Devin) reported six points, checked against the code. Fixed (report `plans/reports/261219-2028-fullstack-developer-pr-review-fixes.md`): a credit pack refund delivered before its purchase is recorded and taken off the purchase when it arrives, so either order ends the same; machine translation gives back every held credit when the call fails before its output is stored, a database error included; `GET /v1/billing` reports `portal`, so pack buyers without a subscription get the portal button. Accepted: a refund landing in the seconds a translation run holds credits, when that run then fails to store, can give that run's reservation back; a translation call that finds no string of its page within the credits left answers 402 instead of searching further pages; the webhook path reads the body (1 MiB at most) and checks the signature before it charges a refused request to its address, so Polar is never throttled.
- A fifth isolated review of those fixes (`plans/reports/261219-2051-code-reviewer-pr-review-fixes.md`) found no blocker. Fixed after it: the in-process route tests load with Node's own type stripping (plain fields in `worker/limits.ts`), so they also run on Node 26; a pack purchase adds at least 0 credits, so a pack resized between an early refund and its purchase never takes other credits; a refund that names another account than the order's purchase is logged and skipped; `grantCredits` records admin grants only.
- The pull request bot's second pass confirmed the three fixes and reported that a pack shrunk between an early partial refund and its payment leaves the customer fewer credits than they kept paying for. Not built: the README now says to keep a pack's credits fixed once it has sold and to sell a different pack as a new product, which removes resizing altogether; an admin can grant credits if it ever happens.
- Not changed: while a deploy that turns billing on rolls out, a write from an instance still running with billing off can let one lengthening write pass the limit; the hourly recount corrects the total. Migration 0009 was checked as not applied on the production database before it was applied there.

## Contract

### Configuration (`Bindings` in `worker/types.ts`)

| Name | Kind | Meaning |
|---|---|---|
| `POLAR_ACCESS_TOKEN` | secret | Polar organization access token |
| `POLAR_WEBHOOK_SECRET` | secret | the webhook endpoint's `whsec_…` secret |
| `POLAR_SERVER` | var | `production` (default) or `sandbox` |
| `POLAR_API_URL` | var | overrides the Polar API base URL (tests point it at a local stand-in) |
| `POLAR_PRODUCT_PLUS`, `POLAR_PRODUCT_PRO` | var | product IDs of the two subscriptions |
| `POLAR_CREDIT_PACKS` | var | `productId:credits,productId:credits,…` |
| `BILLING_CONTACT_URL` | var | where Enterprise's "Contact us" leads (`mailto:` or `https:`) |
| `ADMIN_EMAILS` | secret or var | comma-separated emails of instance admins, matched ignoring case |

`billingEnabled(env)` is true only when `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_PRODUCT_PLUS` and `POLAR_PRODUCT_PRO` are all set. When false: no plan limit, no credit check, billing routes answer `{ enabled: false }` or 404 `billing_disabled`, admin routes still work.

### Database: `migrations/0009_account_plans.sql`

- `translations.words INTEGER` (nullable): the words of `text`. Every write path sets it. NULL means not counted yet (rows from before the migration); the hourly cron counts them in bounded chunks.
- `account_plans`: one row per user (`user_id` PK, FK users ON DELETE CASCADE), `plan` (`free|plus|pro|enterprise`, default `free`), overrides `words_limit`, `monthly_credits`, `keys_per_project` (NULL = plan default, -1 = unlimited; used for Enterprise), `words_used` (the account's counter), `period_start`, `period_end`, `plan_credits` (left this period), `purchased_credits`, `subscription_id`, `subscription_status`, `cancel_at_period_end`, `updated_at`. The migration inserts a Free row for every existing user; sign-up inserts one in the same batch as the user; code that needs a row creates it if missing (`INSERT … ON CONFLICT DO NOTHING`).
- `credit_grants`: credits added outside the monthly allowance (`kind` `purchase|refund|admin`, `credits`, `external_id` UNIQUE for Polar order IDs, `note`, `created_at`). Makes purchases idempotent and auditable.
- `billing_events`: Polar `webhook-id` values already processed (PK), with `type` and `received_at`; the hourly cron removes rows older than 30 days.

### `worker/plans.ts` (owned by piece A1, used by A2)

- `PLANS`: the table above (`null` = unlimited), `billingEnabled(env)`, `countWords(text, tag)`.
- `getAccountPlan(db, env, userId, now?)`: the row (created if missing) with effective limits; renews a Free or Enterprise period lazily when it has ended.
- Words: a check that throws `plan_limit` when a write would raise `words_used` above the limit (writes that keep or lower the total always pass), and the in-batch statement that moves `words_used` by the exact difference, computed in SQL from the cells' stored `words` when the batch runs.
- API keys: a check before creating a key in a project.
- Credits: reserve (atomic conditional UPDATE, plan credits first, then purchased), refund (back to the buckets they came from), and the period renewal.
- Plan changes and grants used by billing and admin: `setPlan`, `applySubscription`, `grantCredits(…, external_id?)`.
- `planLimitError(kind, figures, origin)`: HTTP 402, code `plan_limit`, `details: { limit: "words"|"credits"|"api_keys", plan, used, allowed, needed, upgrade_url: "<origin>/#/billing" }`, an English message saying what was refused and how to get room (upgrade, buy credits, delete, revoke a key).

### Enforcement points (piece A1)

| Path | File | Limit |
|---|---|---|
| single upsert `PUT /translations`, batch `PUT /translations/batch`, import, review (no words change) | `worker/core.ts`, `worker/routes/catalog.ts`, `worker/routes/transfer.ts` | words |
| key, language and project deletes | `catalog.ts`, `projects.ts` | subtract their words in the same batch |
| `POST /translate` | `transfer.ts` | credits (strings that fit go, others to `deferred_keys`; none fit: 402) and words on the write; response adds `credits: { plan, purchased, period_end }` |
| auto-MT (single and batch) | `catalog.ts` | credits per target language before the model call; words before the write; stops quietly when out |
| `POST /api-keys` | `projects.ts` | api_keys |
| device approve and collect | `worker/device.ts` | api_keys at approval (the owner sees 402), and inside the collect INSERT so races cannot pass |
| hourly cron | `worker/index.ts` | count NULL words (bounded); recount `words_used` per account when billing is on; prune `billing_events` |

MCP calls go through the same REST routes, so they get the same errors. The existing safety nets (rate limits, daily write budgets, instance machine translation cap) stay as they are.

### Billing and admin API (piece A2: `worker/billing.ts`, `worker/polar.ts`)

- `GET /v1/billing/plans` (no auth): `{ enabled, plans: [{ id, name, price: { amount, currency, interval } | null, words, monthly_credits, api_keys_per_project }], credit_packs: [{ id, credits, price }], contact_url }`. Amounts in cents.
- `GET /v1/billing` (signed-in user): `{ enabled, admin, plan: { id, name }, limits: { words, monthly_credits, api_keys_per_project }, usage: { words }, credits: { plan_left, plan_allowance, purchased, period_start, period_end }, subscription: { status, plan, cancel_at_period_end, current_period_end } | null }`.
- `POST /v1/billing/checkout` (session user) `{ product: "plus" | "pro" | <pack product id> }`: a new Polar checkout session (`external_customer_id` = user id, `success_url` `<origin>/#/billing?checkout={CHECKOUT_ID}`) → `{ url }`. With an active subscription, Plus and Pro switch it instead (`PATCH /v1/subscriptions/{id}`, `invoice` for an upgrade, `next_period` for a downgrade) → `{ changed: true, effective: "now" | "next_period" }`. Enterprise accounts get 409.
- `POST /v1/billing/portal` (session user) → `{ url }` from a Polar customer session.
- `POST /v1/billing/webhook` (Polar): verifies `webhook-id`, `webhook-timestamp` (5 minutes tolerance) and `webhook-signature` (`v1,<base64 HMAC-SHA256 of id.timestamp.body>`), trying the Standard Webhooks key (the base64 after `whsec_`) and Polar's original key (the UTF-8 bytes of the whole secret). Bad signature 401. Handles `subscription.*` (plan, status, period, credits on a new period or upgrade; revoked or ended → Free), `order.paid` for credit packs (idempotent on the order ID), `order.refunded` for packs. Customer = `data.customer.external_id`, else `data.metadata.user_id`. A duplicate `webhook-id` answers 200 without effect. Enterprise accounts keep their plan whatever the subscription says.
- Admin (session user listed in `ADMIN_EMAILS`, else 403): `GET /v1/admin/accounts?q=` (email search), `PATCH /v1/admin/accounts/:id` `{ plan, words_limit?, monthly_credits?, api_keys_per_project? }` (`null` = unlimited), `POST /v1/admin/accounts/:id/credits` `{ credits, note? }`.
- `GET /v1/auth/config` adds `billing: boolean`.
- Polar requests send `Authorization: Bearer`, `Polar-Version: 2026-10`, and use `products: [id]` arrays.

### Dashboard (piece C: `public/`)

- `#/pricing` (public, focus layout): four plan cards with live prices from `/v1/billing/plans`, credit packs, Enterprise contact; CTA "Sign up" signed out, "Upgrade" signed in. Linked from the sign-in and sign-up screens when `billing` is true.
- `#/billing` (signed in; sidebar entry only when billing is on): plan, usage bars for words and credits (plan credits and purchased shown apart), API keys per project, upgrade or switch buttons, credit packs, "Manage subscription" (portal), Enterprise contact; handles `?checkout=` on return with a notice that the change shows once Polar confirms.
- `#/admin` (admins only): find an account by email, set plan and custom limits, grant credits.
- Any API error with code `plan_limit` shows its message with an "Upgrade" action to `#/billing` (toast or the view's error state), including the device approval page.
- Same zero-build ES modules, light and dark themes, phone widths, no console errors.

### Tests

- `npm test` keeps today's server and suites unchanged (billing off) and adds a second `wrangler dev` with billing on: its own state directory, port `LOCODECK_TEST_BILLING_PORT` (default 8789), vars pointing Polar at a local stand-in on `LOCODECK_TEST_POLAR_PORT` (default 8790) with fake products, `ADMIN_EMAILS=admin@example.test`. Suites `plans` (A1) and `billing` (A2) run against it.
- Workers AI is not available locally: credit tests cover the 402 before any model call, the refund when the model fails, and the reservation arithmetic directly.

## Pieces

| Piece | Owns | Depends on |
|---|---|---|
| A1 limits | migration 0009, `worker/plans.ts`, `worker/core.ts`, `worker/routes/{catalog,transfer,projects,auth}.ts`, `worker/device.ts`, `worker/index.ts` (cron), `worker/types.ts`, `test/run.mjs`, `test/plans.test.mjs`, `test/core.test.mjs`, OpenAPI 402 responses on the affected operations | none |
| C dashboard | `public/**`, `test/dashboard.test.mjs` | the contract above |
| A2 billing | `worker/billing.ts`, `worker/polar.ts`, route mounts in `worker/index.ts`, `/v1/auth/config` flag, OpenAPI entries for the new routes, `test/billing.test.mjs` (with the Polar stand-in) | A1 merged |
| D docs | `README.md` | A1, A2, C |

## Acceptance

1. Billing off: every existing test passes unchanged; no limit applies; no billing UI shows.
2. Billing on: tests prove each limit on each path in the table, and the 402 `plan_limit` envelope.
3. Webhooks: bad or stale signatures refused; subscription and order events change plans and credits correctly and once.
4. Admin assigns Enterprise with custom limits and grants credits.
5. Billing, Pricing and Admin pages and the limit error's upgrade action checked in a browser, light and dark, desktop and phone.
6. OpenAPI covers every new route (drift test passes); README documents plans, billing and turning Polar on.
7. `npm test` passes; an isolated review leaves no blocker; the pull request is merged.
8. Production: D1 restore point recorded, migration 0009 applied, Worker deployed, behaviour unchanged with billing off.

## Deployment (2026-12-19)

- Merged to `main` as `0a23466` (pull request 13, squashed).
- Remote D1: migration `0009_account_plans.sql` applied. Restore points taken just before: Time Travel bookmark `00000022-00000000-00005146-5a07bea3611d7cecc69798c264430a02` (`wrangler d1 time-travel restore locodeck --bookmark=<bookmark>`) and a `wrangler d1 export` kept outside the repository. After it: 1 user with 1 Free plan row, 0 translations, 0 credit grants. The previous Worker answered `/v1/health` on the new schema before the deploy.
- Worker: version `1edba41c-0cdb-45c1-884b-0d1d41476911`, replacing `b5d21b83-2b26-49f1-a3a2-49da39dbd5c1` (`wrangler rollback <version-id>`). The 20 changed dashboard files went up through the Cloudflare MCP server first, as the cloud session requires, and `wrangler deploy` then found nothing to upload.
- No Polar secrets or product variables are set, so billing is off: `/v1/auth/config` reports `billing: false`, `/v1/billing/plans` reports `enabled: false` with no prices or packs, the webhook answers 404 `billing_disabled`, `/v1/health` is OK, the OpenAPI document lists the billing and admin routes, the served dashboard files match `main`, and the sign-in page keeps its Pricing link hidden, with no JavaScript errors.
- To turn billing on, follow README "Turn on plans and billing with Polar" once the Polar organization exists.

## Instance admins and Enterprise removed (2026-12-20)

Decision (user, 2026-12-20): no account manages other accounts. The instance trusts its database and its logic, so there are no instance admins and no admin routes or page. Enterprise goes with them: the plans are Free, Plus and Pro, "Contact us" and `BILLING_CONTACT_URL` are gone, and the per-account limit columns are dropped. Only Polar changes an account's plan, credits and seats. README "No account manages another" describes the result.

- Pull request https://github.com/dan-tech-academy/locodeck/pull/26 (`users.is_admin` in place of `ADMIN_EMAILS`, migration `0012_user_admin.sql`) had been deployed earlier that day as Worker `b94e66d8-26ec-4c73-be33-4e12404f1568`. https://github.com/dan-tech-academy/locodeck/pull/27 removes what it added.
- Pull request 27 merged to `main` as `24bec48` (squashed) once `npm test` passed (297 tests) and Devin Review reported success. Its first pass found three points, fixed before the merge: migration `0013` drops columns the previous Worker reads, so for this migration the Worker is deployed first and the migration applied after; an Enterprise account with a live Polar subscription moves to Pro, since `subscription_plan` stores the plan the subscription renews on, which may be a scheduled switch to Plus; and that account's period starts at the migration, so a later state of its current Polar period does not refill its credits early.
- Its second pass found three more, about the same accounts. One was rejected: a renewal handled after the migration leaves the same credits as one handled before it, since the previous Worker kept an Enterprise account's own credits through every Polar state. Two were accepted and stated in the migration's comment instead of built: the period keeps the calendar month's end until Polar's next renewal sets Polar's, and plan credits that a translation took before the migration and gives back after it stay spent. Fixing either needs each migrated subscription read from Polar. Production had no account on Enterprise, so neither applies there.
- Worker: version `24fd0920-c3a3-41e4-8348-5790a185e870`, replacing `b94e66d8-26ec-4c73-be33-4e12404f1568`. The 7 changed dashboard files went up through the Cloudflare MCP server first, and `wrangler deploy` then found nothing to upload; `public/js/views/admin.js` is no longer served (404). The hourly trigger `23 * * * *` is unchanged.
- Checked on production while the database still had the previous schema: `/v1/health` is OK, `/v1/billing/plans` lists `free`, `plus` and `pro` with no `contact_url`, `/v1/admin/*` answers 404, the OpenAPI document has no admin route and no Enterprise, and the served dashboard files match `main`.
- Remote D1: migration `0013_drop_admin_and_enterprise.sql` applied after the deploy. Restore points taken just before: Time Travel bookmark `00000043-00000000-00005147-aaac421b1ed4cedf88e27586a2e742fd` and a `wrangler d1 export` kept outside the repository. After it: `users.is_admin` and the four limit columns of `account_plans` are gone, and the one account's plan row is unchanged (Free, 100 plan credits, period 2026-12-01 to 2027-01-01, no subscription). The Worker logged no errors other than the 404s of those checks.
- Rolling back: the previous Worker reads the dropped columns, so restore D1 to the bookmark (`wrangler d1 time-travel restore locodeck --bookmark=<bookmark>`) before `wrangler rollback b94e66d8-26ec-4c73-be33-4e12404f1568`.
