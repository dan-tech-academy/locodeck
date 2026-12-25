# 0.12.0: the React package

Status: live since 2026-12-25, 10:06 UTC. Part of [plan.md](plan.md).

## Done means

1. `@locodeck/react` is on npm, published by this repository's workflow with npm's trusted publishing, without a stored token.
2. A fresh install in a Next.js app built for production shows strings from a delivery, and a change is there without a new build.
3. Somebody with the right to it changes a text on the page with nothing but their sign-in.
4. Its size is measured the same way as Tolgee's, by [a script that anybody can run](../../packages/react/size/measure.mjs).
5. The docs, the Delivery page, the comparison and the README say what is there.
6. Suite, isolated review, merge, deploy, checks on the live site, MCP Registry.

`packages/react/EDITING.md` is the contract for editing on a page. The server's side of it, `/sites` and `/edit`, is live since 0.11.0. There is no migration and no new setting.

The package was on npm as 0.11.0 on 2026-12-25 already, published with a token, since a package has to be there before it can have a trusted publisher.

AI translation stays as it is: a new version of it was measured and not released ([release-0.9.0.md](release-0.9.0.md#measuring)).

## Record

Merged as https://github.com/dan-tech-academy/locodeck/pull/74, deployed as Worker version `90a13826` on 2026-12-25, 10:06 UTC. No migration.

| Done means | What was seen |
|---|---|
| 1 | `@locodeck/react@0.12.0` is on npm with `trustedPublisher.id` `github` and a signed attestation. The workflow has no token any more |
| 2 | On the live site, with the package from npm in a Next.js 16.5 app built for production: the server's HTML has the texts, and a change was there after 59 seconds without a new build |
| 3 | In the same app: a text was changed on the page with a sign-in only. It showed at once there, and for everybody else after 53 seconds |
| 4 | 6.6 kB against 25.7 kB for `@tolgee/react` 7.4.1, measured by the script |
| 5 | `/docs/react`, the Delivery page, the comparison and the README, looked at on the live site |
| 6 | 1,511 tests passed before the review. The suites that its fixes touch passed again after them. 0.12.0 is the latest in the MCP Registry. No request failed in the first ten minutes |

- `test/public-pages.test.mjs` needs the prices that the billing suite puts into the cache, so it fails when it runs without `billing` before it.
