# Webhook URL edits: normalized URLs, partial updates, and the CLI's 403 message

## Outcome

An owner who changes only a webhook's events, or flips its Active switch, no longer becomes the creator of a URL a member set, so the member's deliveries stop when the member is removed. Webhook URLs are stored normalized, PATCH writes only the fields it is sent, and the dashboard's Edit dialog sends the URL only when it was changed. The CLI now prints the server's reason when a browser sign-in gives no key. The full suite passes, and the dry run bundles.

Branch: `worktree-agent-a9c1ff179aa0a837e`, reset to `a08a85c` (claude/peaceful-gauss-waai4l) before the work. Commits:

- `018bf08` fix(webhooks): store webhook URLs normalized and write only the fields a PATCH sends
- `36d82e9` fix(dashboard): send a webhook's URL only when the Edit dialog changed it
- `0cc1d99` fix(cli): print the server's reason when a sign-in request gives no key
- this report

## What changed

1. Normalized URLs (`worker/webhooks.ts`). `checkUrl` now returns `new URL(url).href` after the existing checks, and create and PATCH store that value. POST returns the stored form. The parser percent-encodes what needs it, so the normalized form is checked against the 1000-character limit as well as the raw input.
2. Partial PATCH (`worker/webhooks.ts`). The route binds NULL for each of url, events and active that the body leaves out, and the UPDATE keeps the stored value with `COALESCE`. `created_by` changes only with `CASE WHEN ?1 IS NOT NULL AND ?1 <> url THEN ?4 ELSE created_by END`. SQLite evaluates every SET expression on the old row, so the comparison is with the URL stored when the update runs. The caller rule is unchanged: a user's ID, or a project API key's `created_by`. The SELECT before the update now only checks that the webhook belongs to the project, so 404 still comes before validation errors.
3. Dashboard (`public/js/views/settings.js`). The Edit dialog's PATCH body comes from a new exported helper, `webhookPatch(hook, url, events)`. It returns `{ events }` when the trimmed field equals `hook.url.trim()`, and `{ url, events }` otherwise. The Active switch already sent only `{ active }`.
4. CLI (`cli/bin/locodeck.mjs`). Both 403 paths of the browser sign-in (a saved request, and `--wait`) print the server's `error.message` when it is a non-empty string, through a small `noKeyReason` helper. Otherwise they print the old generic text. The `access_denied` code is kept.
5. OpenAPI (`worker/openapi.ts`). The create request's url says it is stored and returned normalized, with an example. The update request says that every field is optional and that an omitted one keeps its stored value. A url that is the stored URL once normalized counts as no change, and the creator rule compares the normalized URL. The README's webhook route table says the same in two short notes.

## Tests

New and changed tests:

- `test/team.test.mjs`, "webhook URLs are stored normalized, so the owner who sends a member's URL back in another spelling does not take it over". It covers these steps:
  - Creating a webhook with surrounding spaces and an upper-case scheme returns and lists the normalized URL.
  - A member's PATCH with a leading space is stored without it, and the member is listed as its creator.
  - The owner then sends each of these: events only, `{ active: false }`, `{ active: true }`, the trimmed URL with events (the old dialog's body), and an upper-case spelling with spaces. Each one leaves the member as the creator.
  - After the member's removal nothing reaches their URL, while the owner's own control webhook still gets the event.
  - Against the old `worker/webhooks.ts`, the test fails at its first assertion.
- `test/dashboard.test.mjs`, "saving a webhook's events in the Edit dialog sends its URL only when the field was changed". The dashboard harness runs in Node without a DOM, so it cannot open the dialog or drive its submit. The test checks `webhookPatch`, which the dialog's submit uses.
- `test/cli.test.mjs`:
  - The existing denial step (the `--wait` path) now checks the whole error: the `access_denied` code and the server's denial message.
  - A new test, "login --project says so when the member who approved the request has lost access, instead of calling it denied", covers the saved-request path. A member approves, the owner removes them, and the next `login --project` prints the server's message about the approver. It exits 1 and drops the saved request.
  - Against the old CLI, both tests fail.
- No existing test compared a stored URL with a non-normalized input. All of them already used URLs with a path.

Full run: `LOCODECK_TEST_PORT=8881 LOCODECK_TEST_BILLING_PORT=8882 LOCODECK_TEST_POLAR_PORT=8883 ak host gate -- npm test` exits 0.

| Group | Tests |
|---|---|
| api, cli, core, dashboard, device, mcp, oauth, openapi, team, turnstile (billing off) | 202 passed |
| limits | 22 passed |
| writes | 4 passed |
| plans (billing on) | 16 passed |
| billing | 36 passed |
| seats | 18 passed |

The first group had 199 tests before this work. The three new ones are in the team, dashboard and cli suites.

Build:
- `npx wrangler deploy --dry-run --outdir <scratch dir>` bundles 620.09 KiB, 151.53 KiB gzipped.
- The project has no TypeScript compiler. `worker/index.ts` and `worker/openapi.ts` load under `node --experimental-transform-types`.

Cleanup:
- While iterating, I used a limited copy of `test/run.mjs` in the scratchpad, on port 8871 with its own state folder.
- No test server is left running.
- The worktree's `.wrangler` folder and the bundle output are deleted.
- The dependencies installed with `npm ci` stay in the worktree's ignored install folder.

## Decisions made without asking

- "Return the stored form" is applied to POST, which echoes the URL, and to the list. PATCH still answers `{ ok: true }` as documented, because changing that response was not asked for.
- An empty `url` in a PATCH still keeps the stored URL, as the OpenAPI document already promised. A non-string `url` is still ignored, as before.
- Webhooks stored before this change keep their URL exactly as it was sent until the URL is next changed. For such a row, sending the same address in another spelling, or even in its stored spelling when that differs from the normalized form (for example `https://example.com` without the trailing slash), counts as a new URL. Before this branch no webhook had a creator (migration 0010 adds `created_by` as NULL), so every such row belongs to the owner. The only effect is that a member who sends the owner's URL back becomes its creator. A member can already get that by pointing the webhook elsewhere and back, so it gives nobody a new capability. I left it as specified rather than also comparing the normalized form of the stored URL.
- The CLI prints the server's message as it is. The server's denial message has no "run login again" hint, which the old first-path text had. The approver-gone message has its own hint, with `<slug>` as a placeholder.

## Unresolved questions

1. `plans/reports/261220-0411-code-reviewer-team-seats-fixes-2.md` (the review this work answers) is not in this branch. I read it from the main checkout and did not copy it.
2. `plans/261220-15-team-seats/plan.md` does not mention URL normalization or partial PATCH writes. I did not edit the plan.
