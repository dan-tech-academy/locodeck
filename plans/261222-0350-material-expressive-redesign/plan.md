# Redesign: public pages and dashboard in Material 3 Expressive, with password reset and account deletion

Status: merged to `main` as https://github.com/dan-tech-academy/locodeck/pull/29 and deployed to the hosted instance on 2026-12-22 (see Deployment). Its public pages and password reset stay off until the owner settles the points under Still open.

## Outcome

The clickable design the owner approved on 2026-12-22 runs as the real app: a landing page, pricing, terms and privacy for visitors, and the whole dashboard in the same look. Every feature of the current dashboard keeps working against the same API. Two flows the pages need are new: someone who lost their password gets back in by email, and anyone can delete their own account.

## Decisions (owner, 2026-12-22)

- No borders, no hairlines, one typeface, short copy, nothing over-explained. The interface shows the feature it performs. Style: Material 3 Expressive.
- The first call to action on the landing page is a free account on the hosted instance. Hosting it yourself is a secondary link to GitHub.
- Pricing shows prices while Polar is off, with a yearly plan at 30% off.
- English only, on public pages and in the app.
- Terms and Privacy stand in the owner's own name, as an individual.
- Password reset goes by email, sent from an address at `locodeck.dantech.app` through Cloudflare Email Sending.
- Deleting an account that pays ends the plan at once, and nothing is refunded.

## How it is built

- One document (`public/index.html`), the hash router and vanilla ES modules stay. No build step.
- One font, Google Sans Flex (OFL), served from `public/fonts/`.
- Colors are `light-dark()` pairs in `public/css/tokens.css`. The app follows the system theme; the account menu can pin light or dark.
- A language has one color and one shape everywhere (`public/js/ui/look.js`). A wave shows the translated share.
- Public pages (`#/`, `#/pricing`, `#/terms`, `#/privacy`) appear only when the instance names who runs it: `SITE_OPERATOR`, with `SITE_CONTACT` and `SITE_COUNTRY`. `GET /v1/auth/config` reports them as `site`. They are stored with `wrangler secret put`, not in `wrangler.jsonc`: they name a person, and everyone who hosts a copy starts from that file. A self-hosted copy without them opens on log in, as before.
- `/pricing`, `/terms` and `/privacy` redirect to the hash routes, like `/device`.
- Password reset is on when the instance has `EMAIL_FROM`; the log-in page offers it only then (`password_reset` in `GET /v1/auth/config`). The email's link opens `#/reset?token=…`.
- Account deletion (`DELETE /v1/me`) asks Polar to end the subscription first and deletes nothing when Polar cannot. The README's Accounts section says what goes and what stays.
- Prices come from Polar when billing is on. When it is off, Pricing shows the list prices in `public/js/plans.js`, and the plan buttons lead to sign up.

## Still open for the owner

- The full legal name, a public contact email and the governing country. The pages show a marked gap until they are set.
- Password reset on the hosted instance: `locodeck.dantech.app` is not set up for sending yet. `npx wrangler email sending enable locodeck.dantech.app` adds DNS records to the `dantech.app` zone, so it waits for the owner's go-ahead. Then the secret `EMAIL_FROM`.
- Billing, once it is turned on: the Polar token needs the scope `customers:write`.
- Selling the yearly plan through Polar: the Worker has no yearly products, and a yearly subscription would renew AI credits once a year. With billing on, Pricing offers only what the API sells.
- Terms and Privacy are drafts that no lawyer has read.

## Progress

- [x] Password reset and account deletion: Worker, tests, API reference, README
- [x] Foundation: tokens, font, base, components, shell, icons, dialog, menu, toast
- [x] Public pages
- [x] Sign up, log in, forgot and reset password, agent consent, device code, invites, delete account
- [x] Projects, new project, project page with its languages, files, agent setup
- [x] Strings, project settings
- [x] Team, connect, plan, API calls
- [x] Tests, checks on the running app, docs, screenshots
- [x] Merged and deployed to the hosted instance
- [ ] The owner fills in the open facts, then the public pages and password reset are turned on

## Deployment (2026-12-22)

- Merged to `main` as `546125e` (pull request 29, squashed) once every test passed (340) and Devin Review reported success.
- Remote D1: migration `0014_password_reset_and_account_deletion.sql` applied before the Worker. It only adds tables. Restore point taken just before: Time Travel bookmark `00000075-00000000-00005149-c0aac139edb493c0db058e646df4a05d` (`wrangler d1 time-travel restore locodeck --bookmark=<bookmark>`); no export this time. After it, the 26 tables of data hold as many rows as before, the three new ones are empty, and the previous Worker still answered `/v1/health` and `/v1/auth/config`.
- Worker: version `3bd3295c-fd35-405e-acc7-dfa3cb1f538c`, replacing `24fd0920-c3a3-41e4-8348-5790a185e870`. New in its configuration: the `send_email` binding `EMAIL`, `RESET_EMAIL_DAILY_LIMIT` and the year of caching for `/fonts/*`. Cloudflare took the binding although `locodeck.dantech.app` is not set up for sending. The hourly trigger is unchanged.
- How it went up: the cloud session's shell had no valid Cloudflare login, so `wrangler` could not deploy. What `wrangler deploy` sends for this commit was recorded against a stand-in API on the session's machine, carried into the account in a temporary D1 database, uploaded from there as a version through the Cloudflare MCP server, checked at its preview address, and then given all traffic. The temporary database is deleted.
- For at least 31 seconds after the switch, Cloudflare answered from both versions, so a page opened then could miss a file or load an old module next to a new one, and fail. Less than four minutes after the switch every file was the new one. Files keep their names from one version to the next, so any deployment that changes `public/` has such a moment.
- Checked on production after that: the 59 served files match `main`. `/v1/auth/config` reports `billing: false`, `password_reset: false` and no `site`; a reset request answers 503 `email_unavailable`, and signed-out calls to `/v1/projects`, `/v1/me` and `/mcp` answer 401. The OpenAPI document lists the reset and account deletion routes. Log in, sign up, password reset and the demo open without errors at 1440 and 375 px, light and dark. `#/pricing`, `#/terms` and `#/privacy` lead to log in, as they do while `SITE_OPERATOR` is not set. The first hourly run on the new version, at 10:23 UTC, ended without an error.
- Not checked on production: anything that needs an account. Those flows were tested on a local instance before the merge.
- Rolling back: `wrangler rollback 24fd0920-c3a3-41e4-8348-5790a185e870`. The previous Worker runs on the new schema, so migration `0014` can stay.
