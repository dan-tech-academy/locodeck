# 0.12.0: the React package

Status: ready to release. Part of [plan.md](plan.md).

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
