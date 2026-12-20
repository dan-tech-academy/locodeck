# Team and seats backend: implementation report

Plan: `plans/261220-15-team-seats/plan.md`, piece A (backend). Status: done. The full suite passes (267 tests, 0 failures) and `wrangler deploy --dry-run` bundles.

## Outcome

- Migration `migrations/0010_team_seats.sql` is the contract's SQL with a header comment. Project delete also deletes `project_members` and `team_invite_projects` rows (D1 does not enforce the foreign key actions).
- `worker/core.ts`: `getProjectForActor(env, actor, slug, { allowSuspended })` returns the project with `role` (`owner`, `member`, or `null` for a project API key). Owners pay no extra query; non-members get 404; suspended members get 403 `seat_suspended` with the contract's message. `requireOwner(project, action)` guards rename, delete and member management.
- `worker/team.ts` (new) serves `/v1/team`, `/v1/invites` and `/v1/projects/:slug/members` as the contract describes. Seats are computed at each request from the seat order and never stored.
- `worker/plans.ts` holds the seat rules (allowance, position SQL, used count, the 402 `seats` error), `seats_purchased` from subscription states (`max(0, seats - 1)`, 0 when null or ended) and the admin `seats_limit` override.
- `worker/polar.ts` reads seat-based prices, sets a subscription's seats and returns the subscription Polar reports after a PATCH. `worker/billing.ts` adds `seat_price`, the `seats` views, `POST /v1/billing/seats`, seat restoring after an immediate upgrade, and admin seats.
- Device sign-in approval is open to the owner and active members.
- `worker/openapi.ts` documents every new path and field, the 402 seats examples and 403 `seat_suspended`. README has a "Teams and seats" section, the REST tables, and the per-seat Polar product setup.

## Decisions where the contract was silent

- `getProjectForActor` now takes `env` instead of `db`, because whether billing is on decides suspension. All call sites were updated.
- The seat helpers live in `worker/plans.ts`, which avoids an import cycle between `core.ts` and `team.ts`.
- The two 402 `seats` messages: on Free, "Inviting people needs the Plus or Pro plan: each person on a team holds a seat, which those plans sell. Upgrade on the Billing page, then add a seat for each person." Otherwise, "All N seats are in use: each person on the team and each pending invite holds one. Add a seat on the Billing page or cancel a pending invite."
- `seat_price` is on every plan entry. It is null for Free, Enterprise, with billing off, and when Polar cannot be reached.
- `for_sale` means Plus or Pro with a live subscription (active, trialing, past_due) that is not set to end. A 409 for seats not for sale names the reason: Enterprise, no subscription, or a subscription set to end.
- Admin `seats`: null or absent means the plan's seats, -1 means unlimited, and 0 or more is the limit. -1 and numbers are accepted on Enterprise only (400 with `field: "seats"` on other plans). The admin list shows the stored value as `override`.
- After an immediate upgrade, missing seats are restored with `invoice`. A downgrade scheduled for the next period is not restored. If the restore fails, the answer is 502 `billing_unavailable` saying that the plan changed and the seats should be set again. A switched subscription without seats logs a warning.
- `POST /v1/billing/seats` applies Polar's PATCH answer through the same function the webhook path uses, with the id forced to the account's subscription id.
- `GET /v1/invites` uses `requireUser` with no scope, as the contract reads. `GET /v1/team` and `GET /v1/projects/:slug/members` need the read scope. Every change, and answering an invite, needs a signed-in session.
- `PUT /v1/projects/:slug/members/:userId` answers 200 with the member view, also when the person is already in the project.
- A member left with none of an owner's projects leaves that owner's team, whether the owner removed them from their last project or they left it. `PATCH /v1/team/members/:id` with an empty list keeps the seat, as the contract says. Deleting a project keeps its members on the team.
- Invite emails are trimmed and lowercased, with at most 254 characters. An invite names at most 500 projects, and duplicate slugs collapse. A slug the caller does not own gets 400 with `details: { field: "projects", slug }`. The invite insert counts used seats in its own condition, so invites sent at the same time cannot pass the limit together.
- Project list order is `created_at` DESC, then `id`, with owned and member projects mixed.
- The device approval page shows the project to the owner and to active members. The deny message is now "The project's owner or one of its members denied this sign-in request". The CLI, outside this piece's ownership, still prints its own "the owner of project ... denied" text.
- The MCP tools and the CLI are unchanged, since the contract adds no team commands to them. `get_project` keeps its shape.

## Tests

Full run: `LOCODECK_TEST_PORT=8801 LOCODECK_TEST_BILLING_PORT=8802 LOCODECK_TEST_POLAR_PORT=8803 ak host gate -- npm test`, exit 0.

| Run | Tests | Result |
|---|---|---|
| api, cli, core, dashboard, device, mcp, oauth, openapi, team, turnstile | 178 | pass |
| limits | 22 | pass |
| writes | 4 | pass |
| plans | 16 | pass |
| billing | 36 | pass |
| seats | 11 | pass |

- `test/team.test.mjs` (13 tests, billing off) covers:
  - invite validation and conflicts, plus accept, decline, cancel and invite edits;
  - that invites are visible only to their address;
  - that member reads and writes work across keys, languages, translations, import, export, screenshots, webhooks, API keys, MCP and device approval;
  - the member 403s on rename, delete and member management;
  - 404s for people outside the team;
  - project list roles;
  - removal and Leave taking effect at once;
  - project delete cleanup, checked with SQL;
  - unlimited invites.
- `test/seats.test.mjs` (11 tests, billing on) covers:
  - Free getting 402 seats;
  - seat prices;
  - the PATCH body and proration for buying and removing seats;
  - refusing to lower seats below `used`;
  - seat counts from webhooks, including null and ended subscriptions;
  - suspension order, keep, automatic return, Leave while suspended, and accepting after seats shrank;
  - a subscription's end suspending everyone;
  - member writes counting against the owner's words and credits;
  - Enterprise and admin overrides;
  - the plan switch keeping and restoring seats.
- `test/polar-stand-in.mjs` (new) holds the Polar stand-in, webhook signing, the subscription builder and the SQL helpers. `test/billing.test.mjs` uses it and gained one unit test for `seatPriceOf` and `planPrice`, which covers fixed-only, seat-only and fixed-plus-seat products. Its expected shapes now include `seats` and `seat_price`.
- `test/run.mjs` adds `team` to the first group and runs `["seats"]` after `["billing"]`. The server caches prices per isolate, so both suites serve the same per-seat catalog, and billing's first test still needs an empty cache.
- A type check with `tsc --strict` against `wrangler types` shows only the two errors that were already on the base commit, in `worker/routes/catalog.ts` (`ExecutionContext` generics). The project has no typecheck or lint script.
- One bug was found and fixed while testing (commit `347f045`). The project list's compound SELECT ordered by unaliased columns, which SQLite refuses.

## Unverified

- The name and shape of the seat count field and of the seats PATCH in Polar API version 2026-10. The stand-in follows the 2027-01 schema (`seats`, `proration_behavior`), as the plan's open questions note.
- Whether Polar keeps seats when a subscription moves to another product. Both cases are handled and tested against the stand-in.
- Whether one Polar product can carry a fixed price and a seat-based price together, as the contract's Pro needs. The price readers handle it.
- Workers AI is not available locally, so the credits a member's machine translation spends were checked through the 402 path and the refund path only.
- The dashboard (piece C) was not touched or read.
