# AI translation that knows the app, a glossary, fair limits and a status page: 0.6.0

Status: released on 2026-12-24

Objective: AI translation on hosted locodeck gets as good as a small app needs, follows a glossary, cannot be used up by one account, and customers can see whether the service works. Released as 0.6.0 on https://locodeck.app.

## Done means

1. AI translation runs on `@cf/google/gemma-4-26b-a4b-it` and reads the description of a key, what the project says about its app and the glossary. Tried on 40 texts in 8 languages: no stored text lacks a placeholder, a tag or a plural form its language needs; at least 95% are translated in the first run; a judge who does not know which is which prefers the new text in at least 90% of those that differ.
2. A glossary for each project, on every plan: a screen in the dashboard, REST, CLI and MCP. An open text shows the words of the glossary it holds.
3. One account translates at most 600,000 characters a day, the instance 6,000,000.
4. `status.locodeck.app`, a Worker of its own with a database of its own, tries the app every minute, keeps 90 days and writes down what was down. The docs say how backups work and that email is answered within 2 working days.
5. Docs, comparisons and the privacy policy match. The whole suite passes, an isolated review is clean, merged, deployed, checked live, 0.6.0 in the MCP Registry.

Out of scope: translating stored texts again, prices and credits, certificates and single sign-on, a QA check for the glossary (inflected words would give false alarms), launch posts.

## Pieces

| Piece | Owns |
|---|---|
| Engine | `worker/translate.ts`, `public/js/terms.js`, `test/translate.test.mjs`, exports in `worker/qa.ts` and `worker/icu.ts` |
| Server and clients | `migrations/0017_*.sql`, `worker/routes/*`, `worker/{core,limits,types,mcp,openapi,site,index}.ts`, `wrangler.jsonc`, `cli/`, `server.json`, `package.json`, their tests |
| Dashboard | `public/js/views/*` except `landing.js`, `legal.js` and `pricing.js`, `public/js/{app,shell,api}.js`, `public/css/*`, `test/dashboard.test.mjs` |
| Status | `status/`, `test/status.test.mjs`, its line in `test/run.mjs` |
| Docs | `site/`, `README.md`, `landing.js`, `legal.js`, `pricing.js`, `public/js/site.js`, `public/og/` |

## Contract

### Engine (`worker/translate.ts`)

`translateTexts(ai, jobs, context)` answers one string for each job, in order: the translation, or `""` when the model gave none that an app could show. It never throws for one bad answer. It throws only when every call to the model failed.

- `jobs`: `{ key, about, text }[]`, where `about` is the key's description.
- `context`: `{ source, target, about, terms }`: the two language tags as stored (`pt-BR` stays `pt-BR`), the project's text about its app, and the glossary for the target language, `{ term, note, keep, text }[]`, whole: the engine takes what the texts hold.

### Project

`GET /v1/projects/:slug` has `about` (a string, `""` when not set) and `PATCH` takes it: at most 500 characters. Members may change it. `write` scope.

### Glossary

- `GET /v1/projects/:slug/glossary` (`read`) answers `{ "data": [entry], "limit": 500 }`, by `term`.
- `PATCH /v1/projects/:slug/glossary` (`write`) takes `{ "set": [...], "remove": [...] }`, at most 100 of each, does all or nothing and answers the same as `GET`.
- An entry is `{ "id", "term", "note", "keep", "translations": { "vi": "trạm" }, "updated_at" }`.
- In `set`, an entry with an `id` changes that one, also its `term`. Without an `id` it goes by `term`, without regard to case: it changes the one there or makes a new one. Fields that are left out stay. `translations` is merged by language, and `null` or `""` takes a language away.
- `keep: true` means that the term is never translated: its translations go. Translations given for such an entry without `keep` turn `keep` off. Both together are refused.
- `remove` holds ids or terms. One that is not there is no error.
- Limits: 500 entries in a project, `term` and each translation 100 characters, `note` 200. Languages are those of the project without the base language. Glossary words count toward no plan.
- Two entries of one project cannot have the same term, without regard to case: 409.

### Limits

`MT_DAILY_CHAR_LIMIT` (instance, now 6,000,000) and the new `ACCOUNT_MT_DAILY_CHAR_LIMIT` (600,000), counted for the project's owner. `mt_quota` in the answer of `/translate` keeps its fields and tells the one with less left. `quota_exceeded` gets `details.scope`: `account` or `instance`.

### CLI

`locodeck glossary` lists, `locodeck glossary set <term> [--note TEXT] [--keep] [--lang TAG --text TEXT]`, `locodeck glossary rm <term>`, all with `--json`. `locodeck settings --about TEXT`.

### MCP

`get_glossary` and `update_glossary` (`set`, `remove`), 17 tools in all. `update_project` takes `about`, `get_project` answers it.

### Health

`GET /v1/health/db` reads from the database and answers `{ "ok": true }`, or 503.

### Status page address

The setting `SITE_STATUS_URL` (stored on the hosted instance, like the other `SITE_*`) is `status_url` in the site's facts (`worker/site.ts`, `/v1/auth/config`), null when not set. The footer of the public pages links to it as Status only then.

## Decisions

- Code writes the syntax of plurals and selects, the model only the words: asked for whole ICU messages, Gemma left out `few` and `many` in Polish.
- An answer is stored only when it holds the same placeholders and tags as the source, has every plural form the language needs, and keeps the glossary's untranslated terms. Otherwise it is asked once more, and then counts as missing: its credits go back. Its characters of the day do not, since the model has read them: a text that always fails would else cost money without an end. They go back only when the model itself failed.
- A call counts at least one character for every 8 tokens that the model reads, a token it writes as 3. Ordinary texts stay below that. Without it, one account could have the model read long descriptions for 600,000 texts of one letter, which costs many times the 5 USD a day that the instance is meant to stay within.
- The status page draws nothing from the main Worker, so it opens when that one is down. Both stand on Cloudflare: an outage of Cloudflare itself takes both.

## Release record

- App: Worker version `67413468-2061-464c-96fc-8b4a497a8185`. The ones before it are `050c4e13-e5fa-45e7-ac75-d417d8df9240` (0.6.0 without the two prompt fixes below) and `1a298d23-e082-45ca-b463-22315f75bcb7` (0.5.0). `SITE_STATUS_URL` is stored from 0.6.0 on.
- Migration `0017_about_and_glossary.sql` was applied before the new Worker. It only adds, so 0.5.0 runs on it too. Time Travel bookmark from just before it: `000000d9-00000000-0000514b-7872fcc83d01dcedf2ea4b273fadddff`.
- Status page: Worker `locodeck-status` with a database of its own, live at https://status.locodeck.app. Its first run came about 7 minutes after the deploy: Cloudflare takes that long to start a new schedule.
- Translations, with the real model and the released wording: 320 of 320 texts of the set (40 texts, 8 languages) stored in the first round. Of 280 pairs that differ from the old model's, a judge who did not know which is which preferred the new one in 271, measured on an earlier wording. The judge was an AI, not a native speaker.
- The isolated review took three rounds, the last without a blocker. Its fuzz test ran again on the fixes: 16,676 stored translations, and none lost a number that the text shows, but for forms that stand for one number alone.
- Found in the live check and fixed at once: a glossary word with a note but no translation stayed in English, and "1 stop left" was asked for twice in French, since the model wrote the 1 as a word.
- Checked at the real address, first without traffic, then for everybody: translation into three languages, glossary and description through the API, CLI and MCP with a test account that deleted itself, 52 pages and 128 addresses.
- Known limits: a message with two plurals, or a plural in a select, is often left missing in languages with many forms: about half the tries in Arabic. Many calls of one account at the same moment can go past its daily limit, since the cost is known only after the answer.
