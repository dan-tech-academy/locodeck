# Review fixes, daily write budgets and Turnstile at sign-up

Status: merged into main with PR #6 (1b5ae7d) and deployed to production on 2026-12-19 at the user's request, as Worker version `57f8b6af-53e3-4d91-9137-68471b46a0f7`. The review points in Follow-ups were handled in PR #7, merged as a871c32 and deployed the same day at the user's request, as Worker version `1abba45c-3585-4361-ad89-11d37b41107e` (Deployment of the follow-up). Turnstile is not configured in production, so it stays off.

## Outcome

1. Every finding of the automated review on PR #5 is checked against the code, fixed, and covered by a test.
2. D1 writes have a daily budget per account and one for the whole instance, so no number of clients can make the instance write without bound.
3. Sign-up can require a Cloudflare Turnstile check, off until the instance owner configures it.

## Decisions

- The user asked on 2026-12-19 to merge PR #5 and do the rest in a new pull request; their earlier rule stands: push, report screenshots and test results, and deploy only after they say so.
- The per-account budget was asked for; the instance-wide budget on top of it is this session's decision, to report to the user so they can change it. Defaults: 200,000 rows per account and 1,000,000 for the instance per UTC day. A month at the instance budget (30 million rows) stays within the 50 million rows the Workers Paid plan includes. The account's plan could not be read from the session (the subscriptions endpoint answered Forbidden), so the README tells Free-plan owners to lower both.
- Turnstile stays off unless both `TURNSTILE_SITE_KEY` (var) and `TURNSTILE_SECRET` (secret) are set. This session creates no widget and stores no secret: that needs the user's go-ahead.

## Review findings and fixes

| Finding | Fix | Test |
|---|---|---|
| Regional imports overwrite base strings | `detectLanguage` matches the most specific project tag first (`pt-BR` before `pt`) | `test/dashboard.test.mjs` |
| Unusable Unix CLI on Node 18 | `install.sh` installs `locodeck.mjs` plus a `sh` launcher and checks that the CLI starts | `test/cli.test.mjs` (installer under a Node 18 stand-in) |
| Free-plan MCP writes stop mid-batch | `set_translations` sends one `PUT /translations/batch` request for every language and namespace | `test/api.test.mjs`, `test/mcp.test.mjs` |
| Agent edits skip automatic translation | the batch endpoint starts auto-MT for changed base-language texts, as single edits do, within 40 model calls per request | `test/api.test.mjs` |
| MCP rejects its own pagination cursors | cursor `maxLength` is 6,000, above the longest cursor the encoder can make (5,610) | `test/mcp.test.mjs` |
| SDK example loads the wrong namespace | the overview's sample key carries its namespace into the snippet | `test/dashboard.test.mjs` |
| Installed CLI exposes keys across instances | a key from `--api-key`, `LOCODECK_API_KEY` or `--token` goes to `--base-url`/`LOCODECK_BASE_URL`, or to the one instance the CLI copy, the saved login and the linked project agree on; otherwise exit 2 `base_url_required` | `test/cli.test.mjs` |
| SDK example turns translations into markup | the snippet escapes HTML text and JavaScript strings | `test/dashboard.test.mjs` |
| Setup pushes mixed files incorrectly | the prompt passes `--format`, and `push --file` takes the format from the file's extension | `test/cli.test.mjs` |
| Setup silently drops gettext plurals | PO import refuses plural entries with 400 and lists them; the prompt says how to convert them to ICU | `test/api.test.mjs`, `test/cli.test.mjs` |
| Saved project key overrides the login in linked repos | `projects` and `settings` use the login | `test/cli.test.mjs` |
| Write-only keys cannot add languages | `languages add` treats 409 as "already there" when the key cannot list languages | `test/cli.test.mjs` |
| Inherited property overrides saved login | saved keys are looked up with `Object.hasOwn` | `test/cli.test.mjs` |
| Fitting translations blocked until midnight | machine translation selects texts that fit the rest of the day's characters first | `test/limits.test.mjs` |
| Rate-limited logout leaves sessions active | `POST /v1/auth/logout` with a valid user token skips the rate limit and the write budget | `test/limits.test.mjs` |

## Write budget design

- Every `/v1` request gets the D1 binding wrapped in a meter (`worker/limits.ts`) that adds up `meta.rows_written` of each statement and batch, the background work the request starts included (auto-MT, webhook delivery logs). The total goes to `usage_daily` as `rows` (instance) and `rows:user:<id>` (the account; a project API key counts for the project's owner) once the response is ready, and at most once a second for later background writes. No migration: the table came with 0007.
- Before a POST, PUT or PATCH with credentials, one SELECT reads both totals; at the budget the request gets 429 `quota_exceeded` with `details.scope` (`account` or `instance`) and `Retry-After` until 00:00 UTC. A budget of 0 answers 503 `read_only`. Reads, deletes, sign-in and sign-out are never refused. Sign-ups pause while the instance's budget is used up.
- Measured locally (rows as D1 counts them, index entries included): sign-up 7, project 8, new key with text 12, new translation 8, changed 4, unchanged 0, deleting a project with 200 keys and 400 translations 1,204.
- Known limits, documented: a request that starts under budget runs to the end (an import of 2,000 entries writes about 24,000 rows); the OAuth endpoints, the hourly cron and last-used times are not counted; background auto-MT makes about 2 D1 queries per key plus 5 per target language, so on the Free plan's 50 queries per request it can stop part way, as it could before this change.

## Turnstile design

- `GET /v1/auth/config` returns `{turnstile_site_key}` (null when off). The sign-up form, also used by the OAuth consent screen, renders the widget explicitly with action `signup`, sends `turnstile_token`, and resets the widget after every attempt.
- `worker/turnstile.ts` posts to siteverify with a 10 second timeout and fails closed: no token 400 `validation` (field `turnstile_token`), failed or expired 403 `captcha_failed`, siteverify unreachable 503 `captcha_unavailable`. A token passes only with `success: true`, action `signup` and a hostname from `TURNSTILE_HOSTNAMES`, or else the request's own hostname.
- Turnstile's test secrets answer with hostname `example.com` and no action, so the strict check refuses them; the pass path is unit tested with a stand-in for siteverify, and the real flow needs real keys.

## Validation

- `npm test`: 124 tests pass (106 in the first group, 18 in the limits suite).
- Bundle check with esbuild for the Worker.
- Browser check against a local dev server, in two runs:
  - Turnstile on, with the always-pass test site key and secret: the sign-up form shows the widget, which solves itself. Submitting answers "The browser check did not pass or has expired. Complete it again and resubmit", because the strict check refuses test-key tokens (see above); the widget resets and solves again, and no account is created. Also seen in the phone layout with the dark theme.
  - Turnstile off: `GET /v1/auth/config` returns a null site key and sign-up works. With the account's write budget used up, editing a cell shows the budget message inline and keeps the text in the editor, and reading still works.

## Deployment (2026-12-19)

- Restore point before any change: Time Travel bookmark `0000000e-00000000-00005146-3a2c4b254e10b19b901aa78066cdffac` (`wrangler d1 time-travel restore locodeck --bookmark=<bookmark>`), and a SQL export kept outside the repository.
- Remote D1: migration 0007 applied, which adds `usage_daily`. The previous Worker ran unchanged on it.
- Worker: version `57f8b6af-53e3-4d91-9137-68471b46a0f7` from main 1b5ae7d, with the three rate limiters, the hourly cron and the budget variables at their defaults. It replaced `3e202d1e-ed14-43ca-9c72-49e7d52cd647` (`wrangler rollback <version-id>`). The 8 dashboard files that changed were uploaded through the Cloudflare API first, as the previous plan's deployment notes describe, and the temporary staging object was deleted afterwards.
- Checked on production without an account: `/v1/health`; `GET /v1/auth/config` with a null site key; the OpenAPI document with the batch endpoint and the write budget paragraph; the dashboard, its new modules and the frame protection header; the installer and the CLI source; `/mcp` answering 401 with `resource_metadata`; a sign-up with an invalid email reaching validation, so the sign-up budget check read the new table; a failed sign-in.
- Not done: Turnstile, which needs a widget and the secret, with the user. The budgets keep their defaults; the account's plan (Free or Paid) is still unknown.

## Deployment of the follow-up (2026-12-19)

- Restore point before any change: Time Travel bookmark `00000011-00000000-00005146-ec6a1ee13f88f45d032e8304ef658b69` (`wrangler d1 time-travel restore locodeck --bookmark=<bookmark>`), and a SQL export kept outside the repository.
- Remote D1: no migration.
- Worker: version `1abba45c-3585-4361-ad89-11d37b41107e` from main a871c32. It replaced `57f8b6af-53e3-4d91-9137-68471b46a0f7` (`wrangler rollback <version-id>`). The two dashboard files that changed (`public/js/views/io.js`, `public/js/snippets.js`) were uploaded through the Cloudflare API first, as before, and the temporary staging object was deleted afterwards.
- Checked on production without an account: `/v1/health`; the served CLI refuses ambiguous saved keys and an environment key paired with another instance, and defaults to the production origin; the served `io.js` and `snippets.js` are byte for byte main's; the OpenAPI document lists 409 on the batch and import endpoints; `/mcp` answers 401 without a token; the dashboard loads.
- Not checked on production: an import or a machine translation, which need an account there.

## Follow-ups

The automated review of PR #6 raised six points. Each was checked against the code and held; none blocked the deployment, since they need two instances, rare timing or unusual input, and none damages stored data. All six are fixed in the follow-up pull request, each with a test that fails on the old code:

1. The agent setup prompt pins only `login` to its instance: with the same project slug saved on two instances and a login on the other one, `init` and the MCP command can pick the other instance.
   Fixed: the prompt's `init` and every MCP form carry `--base-url`, and the CLI exits with code 2 (`base_url_required`) when keys for the project are saved for several instances and neither `--base-url`, `LOCODECK_BASE_URL` nor a link names one.
2. `detectLanguage` tries partial matches in the whole name before exact dot segments (`en_US.fr.po` picks en over fr), and can take a region subtag for a language (`en-CA.json` as Catalan when only `ca` exists).
   Fixed: an exact match of a whole segment wins first, then the longest match that starts at a language subtag; a region or script subtag is never read as a language.
3. The batch endpoint, like imports, is not atomic: when someone saves the same empty cell between its read and its insert, it fails after its new keys were created.
   Fixed: batches and imports write keys, translations and history in one D1 batch, which is one transaction. A cell found empty is inserted with `ON CONFLICT DO NOTHING` and then updated, and history rows read the stored text inside the transaction, so a save made meanwhile is updated and recorded instead of failing. When another request creates one of the same new keys first, the write is planned again, up to three times, and then answers 409 with nothing written.
4. The batch endpoint adds no work units for the rows it writes, unlike imports (`chargeWork`), so MCP `set_translations` costs less of the rate limit than it did through imports.
   Fixed: the batch charges the keys it created and the translations it inserted or updated, as imports do.
5. The batch endpoint compares language tags case-sensitively (`pt-br` against a stored `pt-BR` gives 404), unlike imports.
   Fixed: tags match ignoring case, items that differ only in the case of their tag name the same cell, and results use the project's spelling.
6. Batch auto-MT spends its 40 model calls on changed keys in order, including keys whose targets are already filled, so a later key with a missing target can be skipped.
   Fixed: each changed key costs one call per target language whose translation is empty; keys with none are not queued, and a key that does not fit no longer stops the keys after it.

The automated review of the follow-up pull request (PR #7) raised four more points, checked against the code before it was merged:

7. Detection read the `FR` of `app_FR.json` as the region of a language "app", so nothing was detected and the import kept the base language; production read French. This came from the fix to point 2.
   Fixed: a three-letter part counts as a language before a region only when the browser knows the code or the project has that language, so `app_FR.json` and `web-DE.json` name French and German again, while `fil_PH.json` stays Filipino and `en-CA.json` still names no Catalan.
8. A key deleted between the write's read and its batch loses that key's edits, which count as unchanged, while the other edits are saved.
   Not changed: the database ends as it would had the edits come before the deletion (the key and its translations gone), and a translation the write would insert for the deleted key fails its foreign key, so the whole batch rolls back. Only the counts in the answer differ.
9. Background auto-MT read each target language of a queued key with its own query. With point 6 queuing up to 40 keys, a project with many languages could pass the 1,000 D1 queries a request may make on the Paid plan.
   Fixed: a key's translations are read in one query, so a key costs 2 queries plus about 4 for each translation it fills, at most about 240 for a batch (30 languages with one empty: 6 queries instead of 36). The write returns the row it filled, so its history points at that row even when another request inserted the empty translation meanwhile. A translation saved during the model call is still never overwritten; its model call is spent. On the Free plan's 50 queries per request the work can still stop part way.
10. The generated MCP command names the instance with `--base-url`, so an MCP server that inherits `LOCODECK_API_KEY` and `LOCODECK_BASE_URL` for another instance sends that key to this one.
   Fixed: with both variables set, a `--base-url` naming another instance exits with code 2 (`base_url_required`) without sending the key.
