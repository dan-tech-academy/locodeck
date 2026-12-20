# Teams and seats: dashboard report

Date: 2026-12-20. Scope: `public/**` and `test/dashboard.test.mjs`. Plan: `plans/261220-15-team-seats/plan.md`, contract sections "REST API" and "Dashboard". Preview: `plans/reports/261220-0133-advise-team-seats-preview.html`.

## Outcome

Every screen of the contract's Dashboard section is built, using the dashboard's existing components. The dashboard suite passes 24 of 24 (13 new) through `test/run.mjs` reduced to `runs = [["dashboard"]]` and `billingRuns = []`, on ports 8804 to 8806. Every dashboard module passes `node --check`. The backend was not in this worktree, so a throwaway stand-in in the session scratchpad served `public/` and answered the contract's shapes. Against it, headless Chrome showed every screen at 1280 px in the light theme and 390 px in the dark theme with no page errors. The only console lines were the network log for the deliberate 402, 403 and 409 answers. Keyboard order on the invite form runs email, each project checkbox, then Create invite. A signed-out visit to `#/invites/<id>` lands on `#/login?next=#/invites/<id>`, the sign-up link keeps that `next`, and signing in returns to the invite.

## What was built

| Piece | Where |
|---|---|
| Nav item Team (`#/team`, new `users` icon), always shown | `public/js/shell.js`, `public/js/ui/icons.js` (also `user-plus`, `mail`, `minus`, `pause-circle`) |
| Team page: invite form, seats line, people table in seat order, pending invites, suspended notice | `public/js/views/team.js` (new), route in `public/js/app.js` |
| Invites for the invited person, `#/invites` and `#/invites/:id` | `public/js/views/invites.js` (new), protected routes in `public/js/app.js` |
| Projects page: invites banner, member cards with "Member, owned by <name>", Suspended and Leave | `public/js/views/projects.js` |
| Project settings: Members section; rename and delete hidden for members | `public/js/views/settings.js` |
| Paused state for 403 `seat_suspended` on every project page | `errorState()` in `public/js/ui/widgets.js`, title and breadcrumb in the shared error path of `public/js/app.js` |
| Billing Seats card: in use of allowed, stepper, Update seats, price per seat, next charge; Free and Enterprise variants | `public/js/views/billing.js` (`seatsPanel`, `seatFormState`) |
| Pricing and Billing plan cards: "+ $9 per seat a month for each person you invite" | `planCard()` in `public/js/plans.js` |
| Admin: Seats column and a seats override field in the plan dialog | `public/js/views/admin.js` (`seatsCell`) |
| Pure helpers | `public/js/plans.js`: `seatSummary`, `readSeatCount`, `seatTotal`, `seatChargeLabel`, `seatPriceLabel`, `planLimitActionLabel`, `parseSeatsOverride`, `seatsOverrideValue`. `public/js/team.js` (new): `roleLabel`, `isMemberProject`, `ownedProjects`, `personLabel`, `projectNames`, `inviteTitle`, `inviteLink` |
| Styles for member cards, invite rows, the stepper and the seat line | `public/css/views.css` |

## Decisions where the contract was silent

- A `plan_limit` error with `details.limit = "seats"` is titled "No seat available". Its action reads "Add seats" when `details.plan` is plus or pro, and "Upgrade" otherwise. Every other plan_limit error keeps "Upgrade". The label is shared by `errorState`, `errorDetail`, dialog errors and toasts.
- The paused state is built into `errorState()`, which every project view already reaches for load errors other than 404. Its title is "Access paused", its text is the server's message, and it offers Go to projects and Try again. It offers no Billing link, because a member cannot add seats to the owner's plan.
- On the projects page, a card for a shared project is an `article` whose name is the link, stretched over the card, so the Leave button is a separate control. Owned cards stay single links as before. Paused cards skip the stats request, which would answer 403, and explain the pause instead.
- Leave and member removal send `DELETE /v1/projects/:slug/members/<id>`, using `GET /v1/me`'s `user.id` for the caller's own ID.
- "Add from your team" lists `GET /v1/team` members whose `user_id` is not already in the project's member list. It also links to "Invite someone new" (`#/team?project=<slug>`), which preselects that project on the Team page.
- A project with no `role` field counts as owned, so the dashboard still works against a server from before teams.
- Invite links use the invite's `url`. If `url` is missing, the link is built as `<origin>/#/invites/<id>`, the form the plan names.
- `#/invites/:id` with an ID that is not among the caller's invites shows one message: "This invite is not for the account you are signed in with". The API cannot tell a cancelled invite from one addressed to someone else, so the message covers both. A "Use another account" button signs out and returns to the same link after sign-in.
- A seat count is checked in the browser before it is sent: a whole number from 0 to 1,000, and not below `seats.used`. A change is confirmed first, because Polar charges added seats at once. A refusal such as 409 shows inline under the stepper, as the brief asked, not inside the dialog. On success the card applies the response's `seats` at once.
- The "next charge" line adds the current plan's `price` (fixed price plus the owner's seat) to `seat_price` times the member seats. It appears only when both prices share a currency and interval.
- `seats` with `allowed: 0` reads "No seats" (or "No seats, 2 in use" after a downgrade) instead of "0 of 0 seats in use".
- `seats.enforced` from `GET /v1/team` only decides whether the Team page links to Billing for more seats. `allowed: null` reads "Unlimited seats".
- Admin seats field: empty means `null` (the plan's own seats), `-1` means unlimited, and anything else must be a whole number of at least 0. It shows for every plan. `seats` is sent when the field holds a value, when it clears an existing override, or when the plan is Enterprise, so an unchanged non-Enterprise account sends no `seats`. Today's worker refuses the other overrides off Enterprise with a 400 naming the field (`worker/billing.ts`). If `seats` gets the same rule, that refusal shows in the dialog.
- `confirmDialog()` gained an optional `cancelLabel`, so the Cancel invite dialog offers "Keep invite" rather than a second "Cancel".

## Endpoints and fields relied on

- `GET /v1/projects`: `role`, `owner.{id,name}`, `suspended`.
- `GET /v1/projects/:slug`: `role`, `owner.name`.
- `GET /v1/projects/:slug/members`: `data[].{user_id, name, email?, role, suspended, added_at}`.
- `PUT` and `DELETE /v1/projects/:slug/members/:userId`.
- `GET /v1/team`: `seats.{allowed, used, enforced}`, `members[].{user_id, name, email, suspended, projects[].{slug,name}}` and `invites[].{id, email, created_at, url, projects}`.
- `POST /v1/team/invites {email, projects}`: the dashboard handles 400 (`details.field` email or projects marks the field), 409 and 402 seats.
- `PATCH /v1/team/invites/:id {projects}` and `DELETE /v1/team/invites/:id`.
- `PATCH /v1/team/members/:userId {projects}` or `{keep: true}`, and `DELETE /v1/team/members/:userId`.
- `GET /v1/invites`: `data[].{id, owner.{name,email}, projects, created_at}`. `POST /v1/invites/:id/accept` returns `{projects}`; `POST /v1/invites/:id/decline`.
- `GET /v1/billing`: `seats.{allowed, used, purchased, for_sale}`. `GET /v1/billing/plans`: `plans[].seat_price`. `POST /v1/billing/seats {seats}` returns `{seats}`.
- `GET /v1/admin/accounts`: `data[].seats.{allowed, used, purchased, override}`. `PATCH /v1/admin/accounts/:id`: `seats`.
- 403 `seat_suspended` (code and message).

## Tests

`test/dashboard.test.mjs` adds 13 tests:

- the seats line, including No seats and Unlimited
- seat count validation
- monthly totals and the next charge text
- the seat price line on plan cards
- the seats plan_limit title and action
- the paused state
- the admin seats override parser
- role, person, project and invite labels, and invite links
- the Billing Seats card for Free, Enterprise, Plus with the stepper, a refusal, and an ending subscription
- the stepper state
- the admin Seats cell
- a load check of the team, invites, projects and settings views

The 11 tests that existed before still pass.

## Not verified without the backend

- Nothing ran against the real API. The shapes follow the contract; the stand-in answered them as written.
- Whether `PATCH /v1/admin/accounts/:id` accepts `seats` on plans other than Enterprise. The dashboard sends it only when the admin sets or clears an override, or for Enterprise.
- Whether the invite `url` from the API points at `#/invites/<id>` on this origin. The dashboard copies it as given.
- Whether `GET /v1/projects/:slug/members` lists suspended members. The plan says it lists the owner and active members; a `suspended` member would show a Suspended badge.
- The accept, decline, keep, remove, leave and seat purchase round trips. Their requests match the contract, but their effects need the team and seats suites and a browser check after the merge.
