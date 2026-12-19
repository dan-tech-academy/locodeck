# Account plans: dashboard report

Date: 2026-12-19. Scope: `public/**` and `test/dashboard.test.mjs`. Plan: `plans/261219-1639-account-plans-billing/plan.md`, contract sections "Billing and admin API" and "Dashboard".

## Outcome

The dashboard has the Pricing, Billing and Admin pages, the Billing and Admin sidebar entries, the Pricing link on sign-in and sign-up, and one shared way to show a `plan_limit` error with an Upgrade action. `node --test test/dashboard.test.mjs` passes 11 of 11 (7 new). Every changed module passes `node --check`. The real API was not available, so a throwaway stand-in served `public/` with sample JSON. Against it, Playwright found no JS errors and no sideways scrolling at 1280 px and 360 px, in light and dark. The only console lines were the browser's network log for the deliberate 402 and 403 answers.

## What was built

| Piece | Where |
|---|---|
| Plan, price, limit, usage and plan-limit helpers, and the plan card markup | `public/js/plans.js` (new) |
| `getAuthConfig()` (once per page load) and `getBilling()` (per session, cleared on sign-out) | `public/js/session.js`; `auth.js` now uses the shared config cache for Turnstile |
| `#/pricing` (public, focus layout) | `public/js/views/pricing.js` |
| `#/billing` (signed in) | `public/js/views/billing.js` |
| `#/admin` (signed in, 403 shows "Only instance admins can open this page") | `public/js/views/admin.js` |
| Sidebar: Billing when `billing` is true, Admin when `GET /v1/billing` says `admin: true` | `public/js/shell.js`, new `credit-card` icon |
| Pricing link on sign-in and sign-up, shown only when `billing` is true | `public/js/views/auth.js` |
| plan_limit handling: `errorState()`, `errorDetail()`, `showErrorBox()` (widgets), `toast({ error })` and `toastError()`, dialog `setError(err)` | `public/js/ui/*.js` |
| Callers routed through them | device approval, file import, translation editor, add key with base text, machine translation dialog; API key creation goes through the dialog |

## Decisions

- Upgrade actions use the hash route `#/billing`, not `details.upgrade_url`. That URL names the same page, and the hash route keeps navigation inside the app.
- A plan_limit error is detected by `code === "plan_limit"` alone. A 402 with another code stays a plain error.
- Checkout and portal addresses are followed only when they use `https:` or `http:`, and contact links may also use `mailto:`. This way a `javascript:` URL from the API can never run.
- After a checkout or an immediate switch, the page polls `GET /v1/billing` every 3 seconds for 30 seconds at most. It stops at the first change a payment causes: a different plan, subscription state or period, or more purchased credits. Spent credits or words written meanwhile do not count as a confirmation. The `checkout` parameter is removed from the URL on arrival, so a reload does not wait again.
- Usage bars show consumption: words used of the limit, and credits used of the allowance, with "N left" as text. They turn amber at 80 % and red at 100 %. Unlimited figures get no bar.
- A switch inside a live subscription (`active`, `trialing`, `past_due`) asks for confirmation first, because Polar bills an upgrade immediately. A first purchase goes straight to Polar's checkout page, which is the confirmation.
- There is no button for going back to Free. That is a cancellation, which happens in the portal under "Manage subscription".
- `GET /v1/billing` is requested for the sidebar only when billing is on. That keeps self-hosted instances free of a 404 in the console. Admins on an instance without billing can still open `#/admin` by its address.
- `#/pricing` was added to the pages that stay put when a stored token is refused. A stale token then makes the page read as signed out instead of redirecting to log in.
- Enterprise cards read "Custom" for every limit, because an admin sets those limits per account.

## Endpoints and fields relied on

- `GET /v1/auth/config`: `billing` (boolean), and `turnstile_site_key` as before.
- `GET /v1/billing/plans`: `enabled`, `plans[].{id, name, price{amount, currency, interval}|null, words, monthly_credits, api_keys_per_project}`, `credit_packs[].{id, credits, price}`, `contact_url`. Amounts are in the currency's smallest unit, and the number of decimals comes from Intl.
- `GET /v1/billing`: `enabled`, `admin`, `plan{id, name}`, `limits{words, monthly_credits, api_keys_per_project}`, `usage.words`, `credits{plan_left, plan_allowance, purchased, period_end}`, `subscription{status, plan, cancel_at_period_end, current_period_end}|null`. `{ enabled: false }` or a 404 with `billing_disabled` shows "Billing is off on this instance".
- `POST /v1/billing/checkout {product}`: `{url}` or `{changed, effective: "now"|"next_period"}`. Any other answer shows an error.
- `POST /v1/billing/portal`: `{url}`.
- `GET /v1/admin/accounts?q=`: reads `{data: [...]}`, a bare array or `{accounts: [...]}`. Items are `{id, email, name, plan, limits{words, monthly_credits, api_keys_per_project}, usage{words}, credits{plan_left, purchased}}`, and missing fields show as "Unknown". A 403 shows the admins-only state. A 400 or 422 on an empty search shows the search prompt.
- `PATCH /v1/admin/accounts/:id`: sends `{plan}` alone for Free, Plus and Pro. For Enterprise it adds `words_limit`, `monthly_credits` and `api_keys_per_project`, each a whole number or `null` (an empty field).
- `POST /v1/admin/accounts/:id/credits`: `{credits, note?}`, where credits is a whole number above 0.
- The 402 envelope: `error.code`, `error.message` and `error.details.limit` (used for the title: words, credits or api_keys).

## Not verified

- Nothing ran against the real backend. The shapes above follow the contract, and the admin list shape was assumed as the brief described it.
- Whether Enterprise accounts get 409 for credit packs as well as plan checkouts. Packs show for every plan, and a 409 appears as an error toast.
- Whether `POST /v1/billing/checkout` with `effective: "now"` updates the plan at once or after the webhook. The page polls either way.
- The bfcache path (Back from Polar re-renders the page) was checked in Chromium only.
