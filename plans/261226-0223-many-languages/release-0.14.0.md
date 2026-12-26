# 0.14.0: the app and its emails in Vietnamese

Part of [plan.md](plan.md). How texts are kept and written is in [docs/translations.md](../../docs/translations.md).

## What changes for people

- The app speaks Vietnamese: every screen, what the server refuses, what the checks find, and the emails. English stays as it was, and is there for whatever has no translation.
- The first visit follows the browser. The language is chosen in the account menu, or at the foot of the pages in front of the app, and stays with the account, so another browser and the emails have it too.
- The public pages are still English. They follow in 0.15.0.

## What changes in the code

- `public/js/languages.js` is the list of languages, and the texts stand in `public/locales/`. Another language is one line and its files.
- The column `users.language`, in migration 0023. It is only added, so the version before runs on the new schema. Apply it before the deploy: this version reads it at sign-up and at `GET /v1/me`.
- `PATCH /v1/me` sets the language.
- The answers of the API stay English. The app finds the sentence by its English pattern, and a test reads the Worker's source for sentences that have none.

## How it is kept

- `test/texts.test.mjs` finds text that stands in the code, and texts that are missing, unused or lack a value.
- `test/screens-in-languages.test.mjs` opens every screen in each language with everything that its buttons open, and finds what is still English.
- `test/error-texts.test.mjs` holds the sentences of the server.

## Checks

- Two reviews by readers who did not write it, one of the core and the Worker, one of the views. Nothing that blocks. What they found is put right: an account whose language locodeck does not speak was stored as English, a language that arrived late could replace the one that is spoken, a public page was wiped where a file of texts did not come, the walk through the screens did not see a missing text, and the name of a language could be stored in the language of whoever added it.

## Live

On locodeck.app since 2026-12-26, 04:40 UTC, as [#85](https://github.com/dan-tech-academy/locodeck/pull/85), Worker version `5fcaf54e-a2f1-4a1a-b210-9a0793cf67df`. The database was saved before migration 0023. The version was opened at the real address in both languages before it got visitors, and again afterwards.

## The way back

Give the traffic back to the version of 0.13.0 (it begins with `96f4c8f3`). The new column can stay.
