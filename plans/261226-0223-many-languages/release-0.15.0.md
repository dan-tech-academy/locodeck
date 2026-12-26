# 0.15.0: the public pages in Vietnamese

Part of [plan.md](plan.md). How texts are kept and written is in [docs/translations.md](../../docs/translations.md).

## What changes for people

- Every public page has a Vietnamese twin below `/vi`: the landing page, prices, terms, privacy, and all docs, formats, features, comparisons and blog posts. English addresses stay as they were, and nobody is sent from one language to the other.
- The languages stand in a dropdown at the foot of every public page. What is chosen there holds for the app too.
- The terms and the privacy policy say in Vietnamese that the English text is the one that counts. The privacy policy names the language as something that is kept with an account.

## What changes in the code

- `placeOf` and `addressIn` in `public/js/languages.js` turn an address into a language and a page, and back. `onPage` in `worker/pages/routes.ts` gives each page its addresses.
- A page has `lang`, a canonical address, `hreflang` for each language with `x-default`, Markdown, a share image, and a place in the sitemap and in `llms.txt`.
- `site/` stays the English source. `worker/pages/words.ts` takes a page apart into texts, and `scripts/site-texts.mjs` writes them. The key of a text ends in a hash of the English, so no paragraph stands beside the translation of an older one.
- A translation that would break its page, or has other links or code than the English, shows in English.
- `.github/workflows/translations.yml` keeps `public/locales/` and the project `loco-deck` the same. It does nothing until the secret `LOCODECK_API_KEY` is there.

## Checks

- `test/page-languages.test.mjs` opens every page in each language and compares addresses, links, code and texts with the English one.
- Two reviews by readers who did not write it, one of the pages and one of what was put right after it. Nothing that blocks.
- The workflow ran against a local server with a folder in place of GitHub: a first run, changes on both sides, a merge after a translator went back, a correction in the pull request, and a run that could not reach GitHub.
- [#86](https://github.com/dan-tech-academy/locodeck/pull/86) found three more things, all put right: the workflow wrote over a correction that a reviewer had committed to its pull request, links to a place of a page led nowhere in Vietnamese Markdown, and two links to the home page led to the English one.

## Live

On locodeck.app since 2026-12-26, 05:14 UTC, as Worker version `e330b754-82bc-480f-91c0-a2103717ddb1`. All 114 pages of the sitemap, 57 in each language, were opened at the real address before the version got visitors and again afterwards: status, language, canonical address, `hreflang`, share image and Markdown. The terms and the privacy policy have no Markdown in either language, as before.

## The project `loco-deck`

Filled on 2026-12-26 with the texts of this release: 5,906 strings, all of them in Vietnamese, none by machine translation. Pulling them back changed no file. `locodeck qa` has no errors and 229 warnings, none of which is a wrong translation.

The first push overloaded the database of locodeck.app: one import of 2,000 strings held it for 14 seconds, and everybody else got errors for five of them ([#87](https://github.com/dan-tech-academy/locodeck/issues/87)). Every row had a random ID, so each went to a page of its own in the tables and their indexes. The rest went in parts of 300 strings with 8 seconds between them, without an error. Most warnings are words inside code and addresses ([#88](https://github.com/dan-tech-academy/locodeck/issues/88)). 0.15.1 solves both: rows get IDs in the order they are made, a push goes up 500 strings at a time, and 83 of the 212 warnings of the glossary are left.

The workflow needs the secret `LOCODECK_API_KEY` (read and write, without translate) and the setting "Allow GitHub Actions to create and approve pull requests". Its [first run with the key](https://github.com/dan-tech-academy/locodeck/actions/runs/51916304242) was green and found both sides the same. The second one brought back a heading that was put right on locodeck.app, in [#92](https://github.com/dan-tech-academy/locodeck/pull/92).

## The way back

Give the traffic back to the version of 0.14.0 (it begins with `5fcaf54e`). There is no migration.
