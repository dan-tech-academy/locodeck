# locodeck in many languages, Vietnamese first

Status: done, 2026-12-26.

## Outcome

The app, its emails and every public page can be read in Vietnamese, and any other language is added without a change of code: its texts and one line in the list of languages. locodeck manages its own strings, in the project `loco-deck` on locodeck.app.

## Decisions (owner, 2026-12-26)

- Vietnamese opens for the app and for all public pages. This changes the decision of 2026-12-22 for English only.
- Very many languages will follow. The switch is a dropdown in the footer. Inside the app, which has no footer, the same list is in the account menu.
- Claude writes the translations and sends them to locodeck. locodeck's own AI translation is not used on this project.
- Words that developers use every day stay English in Vietnamese: key, project, push, pull, API key, webhook, token. The reader is "bạn".
- Merging into `main` and deploying are part of this work, in two releases: 0.14.0 for the app and the emails, 0.15.0 for the public pages.

## Done means

1. Every screen of the app opened in Vietnamese shows no text that is not from the language files; a test walks them. English stays as it was.
2. The language can be changed, is remembered with the account, and emails go out in it.
3. Every public page has its twin under `/vi` that answers 200, with `hreflang` both ways, Markdown, sitemap, `llms.txt` and share image.
4. `loco-deck` has Vietnamese at 100%, `run_qa` without errors, no machine translation, a glossary and a description of the app.
5. A push followed by a pull changes no file, and the GitHub Actions workflow has run green once.
6. All tests pass, and a review by somebody who did not write the code finds nothing that blocks.
7. Both releases are live on locodeck.app.

Out of scope: texts of the CLI, the REST API and MCP, the README, the status page, and other languages than Vietnamese.

## How it is built

- `public/js/languages.js` is the one list of languages. A new language is one line there.
- Texts are flat JSON in `public/locales/<namespace>/<language>.json`, in ICU MessageFormat: `common` (what every page needs), `app`, `errors`, `emails`, `site` (landing, pricing, terms, privacy and what stands around the pages), and `docs`, `formats`, `features`, `compare`, `blog` for the pages of `site/`. The app reads them from its own address, never from locodeck.app, so it works while locodeck.app does not and for everybody who hosts a copy.
- `public/js/i18n.js` has `t(key, values)` and `rich(key, values)` for texts with markup in them. It throws where a text is asked for before a language is set, so no module can keep a text of one language from its start: the Worker draws pages of many languages with the same modules. The rules for texts are in `docs/translations.md`.
- A text that a language lacks shows in English.
- The language of a page in the app: what somebody chose, else that of the account, else the browser's. A public page has the language of its address and never sends anybody elsewhere.
- Changing the language draws the page again in place, so a text that somebody is writing is saved first, as when they leave the page.
- `users.language` holds the language of an account, for the emails that others cause. A person who is not signed in gets emails in the language of the request (`Accept-Language`, which the app sends).
- The API answers in English. The app finds the Vietnamese of an API error by its English pattern (`errors`), and a test reads the Worker's source for patterns that are missing there.
- The pages of `site/` stay the English source. Each block of a page is a string whose key ends in a hash of its English text, so a paragraph that changes in English shows in English until it is translated again, and never beside a wrong translation.

## Phases

| | What | State |
|---|---|---|
| 1 | Foundation: languages, `i18n.js`, account language, a test that finds texts in the code | done |
| 2 | Texts of the app and the emails, English and Vietnamese | done |
| 3 | [0.14.0](release-0.14.0.md) | live |
| 4 | Public pages under `/vi`, dropdown in the footer, share images | done |
| 5 | Translation of the pages | done |
| 6 | [0.15.0](release-0.15.0.md) | live |
| 7 | Sync with `loco-deck` through GitHub Actions | live: the [first run with the key](https://github.com/dan-tech-academy/locodeck/actions/runs/51916304242) was green |
