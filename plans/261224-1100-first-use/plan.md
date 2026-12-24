# The first ten minutes: type a line, see it translated: 0.7.0

Status: done, live since 2026-12-24

Objective: somebody new to locodeck sees their own words translated right after making a project. Until now each of the three ways in asked for something they may not have at hand: a file of strings, a coding agent, or a key for the text. Of the accounts on https://locodeck.app, none had stored a string.

## Done means

1. A project without strings opens with one large field. Typing a line and Enter shows its translation into every language of the project in place, within 15 seconds for three languages. No key is asked for. With no language to translate into, one can be picked right there.
2. On the Strings page, a string added without a key gets one from its text.
3. Drop a file: the file is chosen or dropped on the project's page itself. Once it is in, the languages stand there with Fill, one press.
4. A name that another account uses is no obstacle: the ID gets a number (`metro-bus-2`). The same over the API and MCP when no ID is given.
5. Each account gets 1,000 AI credits once, those that exist too. They do not expire. The pricing page, the docs and the app say so.
6. The whole suite passes, an isolated review is clean, merged, deployed, tried on the live site as somebody new, on a computer and a phone, 0.7.0 in the MCP Registry.

Out of scope: a project with sample strings, email to people who signed up, tracking, prices and the 100 credits a month, the home page, launch posts, translating a file without being asked.

## Pieces

| Piece | Owns |
|---|---|
| Server and docs | `migrations/0018_*.sql`, `worker/`, `cli/`, `public/sdk/`, `server.json`, `package.json`, `site/`, `README.md`, `public/js/plans.js`, `public/js/site.js`, `public/js/views/{pricing,legal,billing,landing}.js`, `public/og/`, their tests |
| Dashboard | the other files in `public/js/` and `public/css/`, `test/dashboard.test.mjs` |

## Contract

### Project ID

`POST /v1/projects` with a `slug` stays as it is: 409 when it is taken. Without one, the ID comes from the name, and when that is taken it gets the first free number from 2 to 9, then a random one of four digits: `metro-bus`, `metro-bus-2`, `metro-bus-4821`. It never answers 409 then, also not when two requests run at once. A name without a letter the ID can hold gives `project`, `project-2` and so on. The answer has the ID in `slug`, as before.

### Welcome credits

Once for each account, while the instance sells plans: 1,000 credits in the balance that does not expire (`account_plans.purchased_credits`), with a row in `credit_grants` (`kind` `welcome`, `external_id` `welcome:<user id>`), so nobody gets them twice. Accounts that exist get them from the migration.

## Record

Merged as https://github.com/dan-tech-academy/locodeck/pull/62, deployed as Worker version `ca01a84b` on 2026-12-24.

| Done means | What was seen |
|---|---|
| 1 | On the live site, as somebody new: "Good morning" stood in Spanish, Japanese and Vietnamese after 9.4 s on a computer and 5.6 s on a phone, a longer line after 6.0 s and 5.7 s |
| 2 | The keys `good_morning` and `your_seat_on_bus_number`, named from the texts |
| 3 | `en.json` went in on the project's page, and one press filled its 4 strings in 4.6 s and 4.9 s |
| 4 | A second project of one name got `metro-bus-2`; over the API and MCP `release-check-bus-2` and `-3`. An ID that is sent and taken still gets a 409 |
| 5 | 6 accounts with 1,000 credits each after `0018`, 6 grants. A new account starts with 1,100, of which 100 are the plan's |
| 6 | 728 tests pass, an isolated review in three rounds and counsel on the last fix, 0.7.0 is the latest in the MCP Registry |

Order of the release: assets, the version at 0% of the traffic, the checks against it, merge, 100%, a Time Travel bookmark and an export, then `0018`.

Decided on the way:

- "See N strings" stands below the translations and not in the page bar, where its coming made the page jump.
- The page of the first line stays while lines are typed, also when a language is added, and until the person leaves it.
- A file goes in at once only when its name tells a language of the project, or tells none and the project has one language. Everything else asks. Guessing by language and script put `pt-PT` into `pt-BR`.
- The CLI has no command that makes a project, so numbered IDs reach it through its MCP mode only.
- Deleting an account and signing up again gives the 1,000 credits again. They cost about 0.0023 USD, and the limits on sign-ups and on characters a day hold.

Found on the way and left open: https://github.com/dan-tech-academy/locodeck/issues/63 and https://github.com/dan-tech-academy/locodeck/issues/64.
