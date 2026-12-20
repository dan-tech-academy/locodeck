# Webhook URLs stored before normalization, the encoded-length message and the CLI's re-run hint

Scope: the three findings in `plans/reports/261220-0436-code-reviewer-webhook-url-edits.md`, on top of 9713028. That review is not on this branch; I read it from 76136e0 with `git show` and did not copy it.

## Outcome

All three are fixed, each with tests, in three commits:

- 37de96c `fix(webhooks): say that a URL is too long once encoded`
- b1e475f `fix(webhooks): keep the creator when a webhook's stored URL is sent back`
- 670f78e `fix(cli): say how to ask again when a saved sign-in request gives no key`

The full `npm test` passes and the dry-run deploy bundles.

## Changes

### A stored URL sent back keeps the creator (`worker/webhooks.ts`, `worker/openapi.ts`)

- PATCH now selects `url` with the row. A new helper, `normalizedUrl`, returns `new URL(url).href`, or null when the URL does not parse.
- The UPDATE binds the stored URL as read as `?6`, and its normalized form as `?7`:
  `created_by = CASE WHEN ?1 IS NOT NULL AND ?1 <> url AND NOT (url = ?6 AND ?1 IS ?7) THEN ?4 ELSE created_by END`.
  The extra clause counts only while the row still holds the URL that was read. If another request changed the URL after the SELECT, the plain comparison applies as before. In the case this fix covers, `url = COALESCE(?1, url)` writes the normalized form over the raw one.
- `?1 IS ?7` is used rather than `=`. With `?7` NULL, `=` makes the whole condition NULL. The CASE would then keep the creator for any URL sent to a row whose stored URL does not parse. The test covers this case.
- The comment above the UPDATE now describes both comparisons. In the OpenAPI document, the PATCH description says that a webhook stored before URLs were normalized may list its raw URL, and that sending that URL back, or another spelling of the same address, leaves the creator as it is and stores the normalized form. The `url` description of `WebhookUpdateRequest` no longer says such a URL "keeps the stored URL". It now says the URL points the webhook at the same address and leaves the creator as it is.

### Encoded length (`worker/webhooks.ts`, `worker/openapi.ts`)

- `checkUrl` now refuses an `href` over 1000 characters with "Field too long: url (max 1000 characters once encoded)". The error is still 400 `validation` with `details.field` `url`. A raw URL over 1000 characters still gets the old message, from `reqString` on POST and from the length check on PATCH.
- The creation `url` description says that the limit applies to the normalized form, and that a shorter URL that grows past it once encoded is refused. The update `url` description already says "same rules as on creation".

### CLI re-run hint (`cli/bin/locodeck.mjs`)

- On the saved-request path, a 403 now prints the server's reason without a trailing period, then "; run \`<again>\` to ask again". `<again>` is the command the CLI already builds, with `--base-url` when the instance is not the default, and `--replace` when that flag was given. If the server sends no message, the CLI's own "someone with access to project '<p>' denied this sign-in request" is used. The exit code (1), `code: "access_denied"` and dropping the saved request are unchanged.
- The `--wait` loop's 403 is unchanged, as its old text had no hint either.

## Tests

- `test/team.test.mjs`, new test "a webhook stored before URLs were normalized stays the owner's when a member sends its URL back as listed". It is skipped without the local database, like the other D1 test. Through the suite's `d1` helper it inserts three webhooks with no creator: `http://127.0.0.1:<port>` (no path), `HTTP://127.0.0.1:<port>/legacy`, and `not a url`.
  - A member PATCHes the first with its URL exactly as listed, plus new events. It is still the owner's, listed as `http://127.0.0.1:<port>/`.
  - The member points the other two at new URLs and becomes their creator.
  - After the member's removal, only the first is delivered to, and the other two are on hold.
  - Checked against the code: with the original CASE (and five bindings), the test fails because the member becomes the creator of the first webhook. With `= ?7` instead of `IS ?7`, it fails on the unparsable row.
- `test/api.test.mjs`, in "webhooks: crud, real delivery with valid HMAC signature": a 222-character URL whose 200 `é` grow it to 1222 characters is refused on POST and PATCH with exactly `{ code: "validation", message: "Field too long: url (max 1000 characters once encoded)", details: { field: "url" } }`. The webhook list is unchanged afterwards.
- `test/cli.test.mjs`:
  - The approver-gone test now also checks that the message ends with "; run \`locodeck login --project gone-approver --base-url <BASE>\` to ask again".
  - The device sign-in test's denial also goes through the saved-request path, because the denied request is still saved when `login --wait` runs. Its exact expected message now includes the hint.

## Verification

`LOCODECK_TEST_PORT=8901 LOCODECK_TEST_BILLING_PORT=8902 LOCODECK_TEST_POLAR_PORT=8903 ak host gate -- npm test`: exit 0.

| Group | Tests |
|---|---|
| api, cli, core, dashboard, device, mcp, oauth, openapi, team, turnstile (billing off) | 203 passed |
| limits | 22 passed |
| writes | 4 passed |
| plans (billing on) | 16 passed |
| billing | 36 passed |
| seats | 18 passed |

The first group had 202 tests before this work. The new one is in the team suite.

Build and type check:
- `npx wrangler deploy --dry-run --outdir <scratch dir>` bundles 621.01 KiB, 151.82 KiB gzipped.
- The project has no TypeScript compiler. The changed worker modules load under `node --experimental-transform-types`, and the changed `.mjs` files pass `node --check`.

Cleanup:
- While iterating, I used a copy of `test/run.mjs` in the scratchpad, limited to one suite, on port 8911 with its state in the scratchpad.
- The copy, its state, the logs and the bundle output are deleted, and so is the worktree's `.wrangler` folder.
- No test server is left running.
- The dependencies installed with `npm ci` stay in the worktree's ignored install folder.

## Unresolved questions

1. The `--wait` path still prints the server's approver-gone message as it is. That message suggests `locodeck login --project <slug>` with a literal placeholder and no `--base-url` or `--replace`. The task limited the hint to the saved-request path, as the old text was. Adding the same hint on the `--wait` path is a one-line change if it is wanted.
2. These commits are on the worktree branch `worktree-agent-af249a5bc3ddde441`, based on 9713028. That commit is one commit behind `claude/peaceful-gauss-waai4l` (76136e0, which only adds the review report), so merging should not conflict.
