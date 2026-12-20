# Teams: invite people into owned projects, paid per seat

Status: shipped and deployed on 2026-12-20 (pull request 19, `main` 67bdb80). Tracking issue: https://github.com/dan-tech-academy/locodeck/issues/15

## Outcome

A project owner invites other people into the projects they own. On an instance that sells plans, each invited person takes one seat, sold on Plus and Pro at $9 a month. Members work inside the owner's projects, and what they write counts against the owner's plan. An instance without Polar (self-hosted, and production until the Polar organization exists) has unlimited members.

Preview of the agreed end state: `plans/reports/261220-0133-advise-team-seats-preview.html`.

## Decisions (user, 2026-12-20)

- One person is one seat, however many of the owner's projects they join.
- Seats sell on Plus and Pro only, at $9 per seat per month, with no seats included. Free cannot invite. An instance admin sets Enterprise seats (billed outside the system). With billing off, teams are unlimited.
- The owner buys seats ahead on the Billing page. Pending invites hold a seat. The owner cannot lower seats below the people holding them.
- Invites go by email address; no email is sent. A person who signs in (or signs up) with that address sees the invite and can decline it. Accepting also needs the link the owner copies and sends, which carries a secret. (Changed by the user on 2026-12-20, after the isolated review found that sign-up does not verify addresses, so whoever registered an address first could accept invites to it.)
- One member role: everything inside a project except renaming or deleting it, managing members, and billing.
- Writes by members count against the owner's words, AI credits and API key limits.
- When fewer seats are paid than people hold them, the people added last are suspended until seats return. The owner can choose whom to keep. No data is deleted.
- Dashboard: a Team page, a Members section in project settings, invites for the invitee, Leave, seats on Billing and Pricing. REST and OpenAPI. The CLI and MCP keep working on shared projects; no team commands in them.
- Done includes merge to main and a production deploy (billing still off there, so teams are free and unlimited until it turns on).
- Out of scope: sending email, several roles, seats on Free, seats included in a plan, team commands in the CLI and MCP, transferring ownership, Polar's own seat assignment and claim flow.

Defaults chosen by the orchestrator (reversible):

- Invites do not expire; the owner cancels them. The invite link is `#/invites/<id>?t=<secret>`; the ID alone is not enough. Accepting needs the secret and an account signed in with the invited address (approved by the user on 2026-12-20, see the decision above). The secret is 32 random bytes in base64url, stored as it is, like a webhook secret, because the owner must be able to copy the link again from the Team page; without an account with the invited address it accepts nothing.
- Accepting adds the person to every project in the invite that the inviter still owns.
- Seat order is the join order; "keep" moves a person to the front. Adding a team member to another project takes no new seat. Removing someone from the Team removes them from all the owner's projects. A member who leaves their last project of an owner leaves that owner's team.
- Members may toggle `auto_mt`; only the owner renames or deletes.
- Members use their personal tokens, OAuth connections and device logins on shared projects. A project API key or a webhook records who created it (`created_by`; for a device sign-in, the person who approved it), and one a member created works only while that member has access to the project: removed or gone, its requests get 401 and nothing is delivered to it; suspended, 403 `seat_suspended`. Nothing is deleted, and it works again once they have access again; NULL (rows from before) and the owner always work. Pointing a webhook at a new URL makes whoever did it its creator (for a project API key, that key's creator), so a member cannot redirect the owner's webhook and keep its deliveries after removal; changing only its events or its Active switch changes nothing about who created it. Webhook URLs are stored normalized (`new URL(url).href`), a PATCH writes only the fields it sends, and the dashboard sends the URL only when it was edited, so an owner's events-only edit cannot take over a URL a member set. A CLI sign-in whose approver lost access before the CLI collected it gives no key. (Changed on 2026-12-20: this replaces "Project API keys stay with the project when a member leaves", because the isolated review found that a removed member could keep reading and writing the owner's projects through a key they had made, which made removal ineffective.)
- Team management needs a signed-in session or a personal token (`requireSessionUser`), not a connected OAuth app.
- Polar: the first seat of a plan's subscription is the owner. Plus = seat-based price $9 per seat, minimum 1. Pro = fixed $20 + seat-based $9 per seat, minimum 1. Member seats = subscription `seats` - 1. Polar requires a minimum of at least 1 seat (`minimum_units` has `minimum: 1` in the 2027-01 schema), which is why the owner fills the first seat. Added seats are billed now (`invoice`), removed seats are credited (`prorate`).

## Contract

### Database: `migrations/0010_team_seats.sql`

```sql
-- people on an owner's team: each holds one seat of the owner's plan
CREATE TABLE team_members (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- the seat order: the first `allowed` people are active, the rest suspended
  seat_order INTEGER NOT NULL,
  joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (owner_id, user_id)
);
CREATE INDEX idx_team_members_user ON team_members(user_id);

-- which of the owner's projects a team member works in
CREATE TABLE project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX idx_project_members_user ON project_members(user_id);

CREATE TABLE team_invites (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  -- the secret of the invite link, which accepting needs
  token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (owner_id, email)
);
CREATE INDEX idx_team_invites_email ON team_invites(email);

CREATE TABLE team_invite_projects (
  invite_id TEXT NOT NULL REFERENCES team_invites(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (invite_id, project_id)
);

-- member seats bought through Polar (the subscription's seats less the owner's), and an admin's
-- seat limit: NULL means the plan's, -1 unlimited
ALTER TABLE account_plans ADD COLUMN seats_purchased INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account_plans ADD COLUMN seats_limit INTEGER;

-- who created a project API key or a webhook; NULL (rows from before) and the owner always work
ALTER TABLE api_keys ADD COLUMN created_by TEXT;
ALTER TABLE webhooks ADD COLUMN created_by TEXT;
```

D1 does not enforce foreign key actions: deleting a project must also delete its `project_members` and `team_invite_projects` rows explicitly (the project delete batch in `worker/routes/projects.ts`).

### Seats

- `allowed`: billing off: `null` (unlimited). Billing on: the admin's `seats_limit` when set (`-1` is unlimited), else by plan: Free 0, Plus and Pro `seats_purchased`, Enterprise unlimited.
- `used` = team members + pending invites of the owner.
- A new invite needs `allowed === null || used < allowed`; else 402 `plan_limit` with `details.limit = "seats"`, `plan`, `used`, `allowed`, `needed: 1`, `upgrade_url: <origin>/#/billing`. Message on Free: inviting needs Plus or Pro. On Plus or Pro with no seats bought: the plan has no seats yet; add one on the Billing page. Otherwise: all N seats are in use; add a seat on the Billing page or cancel a pending invite.
- Suspended: a team member whose 0-based position in `seat_order` (ties by `user_id`) is at least `allowed`. Computed at each access check, never stored, so reordered Polar webhooks cannot leave a stale state.
- Joining sets `seat_order` to the owner's max + 1; "keep" sets it to the owner's min - 1.
- Accepting an invite is always allowed (its seat was held); if seats shrank since, the new member is last and so suspended until seats return.

### Access (`worker/core.ts`, new `worker/team.ts`)

- `getProjectForActor` returns the project with the caller's `role`: `"owner"`, `"member"`, or `null` for a project API key actor. A user who is neither owner nor member gets 404 `not_found` as today. A suspended member gets 403 with code `seat_suspended` ("Your access to this project is paused: its owner's plan has fewer seats than people on the team. Ask the owner to add a seat.").
- `requireOwner(project)` throws 403 `forbidden` ("Only the project's owner can ...") for members. Owner-only: `PATCH /v1/projects/:slug` with `name`, `DELETE /v1/projects/:slug`, member management.
- Owners pay nothing extra in requests: the membership query runs only when the caller is not the owner.
- `worker/device.ts`: approving a device login is open to the owner and active members (the key it creates belongs to the project and counts against the owner's limit as today).
- Words, credits and API key limits stay charged to `project.owner_id` (unchanged code paths; tests prove member writes land on the owner).

### REST API

Project list and detail:

- `GET /v1/projects`: owned and member projects. Each item: `id, slug, name, created_at, role ("owner" | "member"), owner: { id, name }, suspended (boolean)`. Suspended member projects are listed so the UI can explain them.
- `GET /v1/projects/:slug`: adds `role` and `owner: { name }`.

Team (the caller as owner):

- `GET /v1/team` (`requireUser`, read scope): `{ seats: { allowed, used, enforced }, members: [{ user_id, name, email, joined_at, suspended, projects: [{ slug, name }] }], invites: [{ id, email, created_at, url, projects: [{ slug, name }] }] }`, members in seat order.
- `POST /v1/team/invites` (`requireSessionUser`) `{ email, projects: [slug] }` -> 201 invite. 400 `validation` for a bad email, an empty or non-array `projects`, or a slug the caller does not own (`field: "projects"`). 409 `conflict` for the caller's own address, a person already on the team, or a pending invite to that address. 402 `plan_limit` seats.
- `PATCH /v1/team/invites/:id` `{ projects }` -> 200 invite. `DELETE /v1/team/invites/:id` -> `{ ok: true }`.
- `PATCH /v1/team/members/:userId` `{ projects?: [slug], keep?: true }` -> 200 member (`projects` replaces the list; an empty list keeps the seat). `DELETE /v1/team/members/:userId` -> `{ ok: true }`, removing them from all the caller's projects.

Invitee:

- `GET /v1/invites` (`requireUser`, read scope): `{ data: [{ id, owner: { name, email }, projects: [{ slug, name }], created_at }] }` for the caller's email (case-insensitive). It never carries the invite's link or secret.
- `POST /v1/invites/:id/accept` (`requireSessionUser`) `{ token }` -> `{ projects: [{ slug, name }] }`; 404 when no invite with that ID is addressed to the caller's email; 403 `forbidden` ("Open the invite link the project owner sent you to accept this invite.") when `token` is missing or is not the link's secret (compared in constant time). `POST /v1/invites/:id/decline` -> `{ ok: true }`, no token needed.
- The owner's views of an invite (`GET /v1/team`, `POST` and `PATCH /v1/team/invites`) carry the link with the secret in `url`: `<origin>/#/invites/<id>?t=<secret>`.

Project members:

- `GET /v1/projects/:slug/members`: owner and active members. `{ data: [{ user_id, name, email (owner callers only), role, suspended, added_at }] }`, owner first.
- `PUT /v1/projects/:slug/members/:userId`: owner only; the user must be on the owner's team (404 otherwise); no new seat.
- `DELETE /v1/projects/:slug/members/:userId`: the owner removes a member; a member removes themselves (Leave, suspended members too). A member left with none of that owner's projects leaves the owner's team. The owner cannot remove themselves (400).

Billing (`worker/billing.ts`, `worker/polar.ts`):

- `GET /v1/billing/plans`: plan entries gain `seat_price` (a `Price` or null): the per-seat price of Plus and Pro products that carry a seat-based price. A plan's `price` becomes its fixed price plus one seat (the owner's), so Plus shows $9 and Pro $29 either way.
- `GET /v1/billing`: adds `seats: { allowed, used, purchased, for_sale }`; `for_sale` is true on Plus or Pro with a live subscription that is not set to end.
- `POST /v1/billing/seats` (`requireSessionUser`) `{ seats: n }`, member seats, integer 0 to 1000. 409 `conflict` when not for sale (with the reason), when `n` < `used` (details `{ used }`), or when `n` equals `purchased`, where `purchased` comes from the subscription as Polar has it now: the route reads it (`GET /v1/subscriptions/{id}`) and applies it like a webhook's state before deciding. Lowering stores `n` first with `UPDATE account_plans SET seats_purchased = n WHERE user_id = ? AND <seats used> <= n` (409 `{ used }` when it changes nothing) and, when Polar then refuses the change (a 4xx answer), stores the previous count back only if the row still holds `n`; when Polar's answer is unknown (a timeout, a network error or a 5xx), the lower count stays, the stricter one for invites, until the webhook settles it; an invite's insert checks that `seats_purchased` is still at least what it read. Sends `PATCH /v1/subscriptions/{id}` `{ seats: n + 1, proration_behavior: n > purchased ? "invoice" : "prorate" }`, applies the subscription Polar returns the same way a webhook's fetched state applies (so the page shows it at once; the webhook applies it otherwise), and returns `{ seats: { allowed, used, purchased } }`.
- Subscription states: `seats_purchased = max(0, seats - 1)` when the subscription's `seats` is an integer, 0 when it is null or the subscription ended.
- Plan switch (`POST /v1/billing/checkout` on a live subscription): before an immediate upgrade, read and apply the subscription as Polar has it; after it, if the subscription Polar returns has fewer seats than the one read before, send a seats update restoring them (`invoice`).
- Admin: `PATCH /v1/admin/accounts/:id` accepts `seats` (null, -1, or an integer >= 0) like the other overrides. `GET /v1/admin/accounts` items add `seats: { allowed, used, purchased, override }`.
- `worker/openapi.ts` documents every new path and field, the 402 seats variant and the 403 `seat_suspended` response.

### Dashboard (`public/**`)

- Global nav "Team" (`#/team`, icon `users`), always shown. The Team page: invite form (email + project checkboxes), seats line ("2 of 3 seats in use", or "Unlimited" with billing off), members table (projects, Active or Suspended, Edit projects, Keep this person instead when suspended, Remove), pending invites (Copy invite link, Edit projects, Cancel). A 402 seats error offers the Billing page.
- `#/invites` and `#/invites/:id`: pending invites with Accept and Decline; an invite for another address explains that. Signed-out visitors go to sign-in or sign-up and come back.
- Projects page: a banner when invites are pending; member projects show "Member, owned by <name>", Suspended when paused, and Leave.
- Project settings: a Members section. Owners: list, add a person from the team, remove. Members: the list and Leave; rename and delete are hidden.
- A project view answering 403 `seat_suspended` shows the paused state instead of a generic error.
- Billing: a Seats card on Plus and Pro (in use of allowed, a stepper, Update seats, price per seat from `/v1/billing/plans`, the next charge), a hint on Free that inviting needs Plus or Pro, the allowed count on Enterprise.
- Pricing: Plus and Pro show "+ $9 per seat a month for each person you invite" when `seat_price` is set.
- Admin: the seats override field and the seats in use of allowed.

### Tests

- `test/team.test.mjs` (billing off, first group of `runs` in `test/run.mjs`): invite, accept, decline, cancel; member reads and writes keys, languages, translations, import, export, screenshots, webhooks, API keys; member gets 403 on rename, delete and member management; non-members get 404; removal and Leave revoke access at once; projects list roles; invites for other addresses are invisible; unlimited invites.
- `test/seats.test.mjs` (billing on, its own run in `billingRuns`, with a Polar stand-in that sells seat-priced Plus and Pro products and answers subscription PATCHes): Free gets 402 seats; buying seats sends the right PATCH and proration; lowering below `used` is refused; webhook seat counts apply; suspension order, keep, and automatic return when seats come back; ending the subscription suspends everyone; member writes count against the owner's words and credits; Enterprise and admin overrides; plan switch restores seats.
- Existing suites keep passing; `test/dashboard.test.mjs` covers the new pure helpers; the OpenAPI drift test covers the new routes.

## Pieces

| Piece | Owns | Depends on |
|---|---|---|
| A backend | `migrations/0010_team_seats.sql`, `worker/**`, `test/run.mjs`, `test/team.test.mjs`, `test/seats.test.mjs`, other `test/*.test.mjs` except `test/dashboard.test.mjs`, `README.md` | the contract |
| C dashboard | `public/**`, `test/dashboard.test.mjs` | the contract |

A and C run in parallel in separate worktrees; the orchestrator merges A, then C, then runs the full suite and a browser check.

## Acceptance

1. Billing off: every existing test passes; teams are unlimited; access rules hold (team suite).
2. Billing on: seat limits, purchases, webhook seat counts, suspension order and keep are proven (seats suite).
3. Member writes count against the owner's words and credits.
4. The dashboard pages above checked in a browser, with screenshots.
5. OpenAPI covers every new route; README documents teams, seats and the Polar product setup.
6. `npm test` passes; an isolated review leaves no blocker; the pull request is merged; issue 15 is labelled shipped.
7. Production: D1 restore point recorded, migration 0010 applied, Worker deployed, health and OpenAPI checked, invite and accept work with billing off.

## Unverified (check in the Polar sandbox once the organization exists)

- Whether Polar keeps the seat count when a subscription moves between two seat-priced products (the plan switch restores it if not).
- The name of the seat count field in API version 2026-10 (`seats` in 2027-01). The isolated review checked Polar's documentation for 2026-10 and found `seats` on the Subscription and in the seat update request, so this is settled on paper; a sandbox run would confirm it.
- Whether turning off "subscription seat management" in Polar's customer portal also hides seat count changes there (either way the webhook applies the count).

## Deployment (2026-12-20)

- Merged to `main` as `67bdb80` (pull request 19, squashed). Devin Review's last status stayed pending on its one finding left open, a seat decrease that a state Polar reported before it can undo for a moment; that is tracked in https://github.com/dan-tech-academy/locodeck/issues/20 and cannot happen while billing is off. Its other two findings were fixed before the merge: a seat change carries the count it was confirmed from (`expected`, 409 with `details.purchased` when Polar's count changed), and `expected` has no 1,000 cap.
- Remote D1: migration `0010_team_seats.sql` applied (12 statements). Restore points taken just before: Time Travel bookmark `00000031-00000000-00005147-d650915458ddc25956bb8577d8229088` (`wrangler d1 time-travel restore locodeck --bookmark=<bookmark>`) and a `wrangler d1 export` kept outside the repository.
- Worker: version `135087c0-3dee-424a-95af-6d9f9cd5d7c8`, replacing `1edba41c-0cdb-45c1-884b-0d1d41476911` (`wrangler rollback <version-id>`). The 17 changed dashboard files went up through the Cloudflare MCP server first, and `wrangler deploy` then found nothing to upload.
- Checked on production with billing off: `/v1/health` is OK, `/v1/auth/config` reports `billing: false`, the OpenAPI document lists the 10 team, invite, member and seat routes, and the served dashboard files match `main`. With two throwaway accounts, 21 of 21 checks passed: an invite with no 402, the owner's link carrying the secret, the invitee seeing the invite without it, accept refused without the secret, with a wrong one and from another account, accept with it, the member seeing and opening the project but not renaming it, the project's members and the team's one seat in use, and removal taking access away at once. The script then deleted the project and logged both sessions out.
- The two runs of that script (the first misread the list routes' `{data}` shape) left 4 user rows `seatcheck-*@example.com` and their 4 daily write counters (`rows:user:<id>`), with no sessions, projects, team rows, invites or plan rows. With the user's go-ahead they were deleted. Restore point taken just before: Time Travel bookmark `00000033-00000000-00005147-d6037e956a5530fd171ac15ea68a9160`. After it: 1 user, 1 project, 1 session.

## Deployment of the seat decrease hold (2026-12-20)

- https://github.com/dan-tech-academy/locodeck/issues/20 fixed in pull request 23, merged to `main` as `096d3d2` (squashed) once `npm test` passed (305 tests) and Devin Review reported success with no comments. Its two findings were fixed before the merge: a hold whose answer from Polar was lost is settled by the hourly task, which reads the subscription from Polar, and that read applies only while the same hold is still stored. The same kind of overtaken read for webhooks and the billing routes, which predates the change, is https://github.com/dan-tech-academy/locodeck/issues/24.
- Remote D1: migration `0011_seat_decrease_hold.sql` applied (3 statements); `account_plans` now has `seats_pending` and `seats_pending_at`. Restore points taken just before: Time Travel bookmark `00000035-00000000-00005147-a6fa1b5bfcb0f07f07eb99912c04f4d0` and a `wrangler d1 export` kept outside the repository.
- Worker: version `3c4b57ad-521f-4cd3-a970-a2f82915e516`, replacing `135087c0-3dee-424a-95af-6d9f9cd5d7c8` (`wrangler rollback <version-id>`). The one changed dashboard file (`public/js/views/billing.js`, a comment) went up through the Cloudflare MCP server first, and `wrangler deploy` then found nothing to upload. The hourly trigger `23 * * * *` is unchanged.
- Checked on production with billing off: `/v1/health` is OK, `/v1/auth/config` reports `billing: false`, the OpenAPI document describes the 2-minute hold and the new conflict message for `POST /v1/billing/seats`, and the served `billing.js` matches `main`. The seat route and the hourly settling do nothing until billing is on.
