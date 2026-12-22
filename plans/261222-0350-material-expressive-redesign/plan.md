# Redesign: public pages and dashboard in Material 3 Expressive, with password reset and account deletion

Status: built on branch `claude/peaceful-gauss-waai4l` on 2026-12-22, all tests pass. In review as https://github.com/dan-tech-academy/locodeck/pull/29, not deployed.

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
- At deploy: `locodeck.dantech.app` is not set up for sending yet. `npx wrangler email sending enable locodeck.dantech.app` adds DNS records to the `dantech.app` zone, so it waits for the owner's go-ahead. Then `EMAIL_FROM`, and migration `0014` before the Worker. A Polar token needs the scope `customers:write`.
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
- [ ] The owner fills in the open facts, then deploy
