---
title: Translation REST API: tokens, paging, all endpoints
description: Read and write translations over HTTPS with a bearer token. How to sign in, page through lists, handle errors and limits, with a curl example that works.
heading: Every string is one call away.
label: REST API
summary: Tokens, errors, paging and all endpoints.
updated: 2026-12-26
next: /docs/webhooks, /docs/plans-and-limits, /docs/mcp
---

Send requests to `https://locodeck.app/v1` with `Authorization: Bearer <token>`, and get JSON back. You name a string by its key, namespace and language, so you never have to look up an internal ID.

The full reference, with every field, is the OpenAPI 3.1 document at [/v1/openapi.json](/v1/openapi.json). It needs no token, and you can import it into Postman, Insomnia or a client generator. In the dashboard, Connect, API, All calls shows the same reference as forms you can fill in and send.

## Authentication

| Token | Where to get it | What it can do |
|---|---|---|
| Project API key, `ldk_prj_...` | The project's settings, API keys | One project, within its scopes |
| Personal token, `ldk_pat_...` | Connect, Tokens, or the answer to a login | Everything your account can do |

A project API key has one or more scopes: `read`, `write` and `translate`. `translate` lets it run [AI translation](/docs/ai-translation). A key with `read` alone may stand in a public page, so it sees neither comments nor the trash nor the list of bulk actions, and gets 403 `forbidden` there. An app connected to the [MCP server](/docs/mcp) gets a token of its own kind, which does not work here.

In someone else's project, a token also does no more than [your right](/docs/teams#what-members-can-do) there allows, and so does a project API key you made in it. `GET /v1/projects/:slug` shows both under `access`.

The key itself is shown once, when you make it. The time it was last used is written every five minutes at most.

## A worked example

Set your key and your project first:

```bash
export KEY=ldk_prj_...
export API=https://locodeck.app/v1/projects/my-app
```

Write two texts. Keys that do not exist yet are created, and either all of it is written or nothing:

```bash
curl -X PUT "$API/translations/batch" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"items": [
    {"key": "home.title", "language": "en", "text": "Find your bus"},
    {"key": "home.title", "language": "vi", "text": "Tìm xe buýt"}
  ]}'
```

```json
{
  "results": [
    { "language": "en", "namespace": "default", "total_entries": 1, "created_keys": 1, "inserted": 1, "updated": 0, "unchanged": 0 },
    { "language": "vi", "namespace": "default", "total_entries": 1, "created_keys": 0, "inserted": 1, "updated": 0, "unchanged": 0 }
  ],
  "auto_mt": null
}
```

`auto_mt` says how many texts were queued for AI when [automatic translation](/docs/ai-translation#translate-every-change-by-itself) is on.

List what Vietnamese still lacks, with the English text beside each key:

```bash
curl "$API/translations?language=vi&missing=1&limit=50" -H "Authorization: Bearer $KEY"
```

Take the language out as a file:

```bash
curl "$API/export?language=vi&format=json" -H "Authorization: Bearer $KEY"
```

## Errors

An error has a matching HTTP status and always this shape. `details` is there when it helps.

```json
{ "error": { "code": "validation", "message": "Missing or invalid field: language", "details": { "field": "language" } } }
```

| Status | Codes | What to do |
|---|---|---|
| 400 | `validation` | Fix the request. `details.field` often names the field. |
| 400 | `too_large` | The delivery is larger than it [may be](/docs/delivery#limits). Make two of it. |
| 400 | `would_be_empty` | The change would leave the [delivery](/docs/delivery) without any text. Publish it if you mean that. |
| 401 | `unauthorized` | The token is missing, wrong or revoked, or a member who made it has left the project |
| 402 | `plan_limit` | The owner's [plan](/docs/plans-and-limits#what-happens-at-a-plan-limit) has no room for this |
| 403 | `forbidden`, `seat_suspended` | The token may not do this. When a right is missing, `details.permission` names the one it takes, and `details.language` the language it is missing in. |
| 404 | `not_found`, `billing_disabled` | It does not exist, or you cannot see it |
| 409 | `conflict` | It exists already, or something changed meanwhile |
| 409 | `limit_reached` | The project has as many deliveries or sites as it may, which `details.limit` says |
| 410 | `expired` | A code, a link or a sign-in request ran out |
| 413 | `too_large` | A file of more than 10 MB. Split it. |
| 429 | `rate_limited`, `quota_exceeded` | Wait. See [limits](#limits). |
| 503 | `overloaded` | The database has too much to do at the moment. Wait as long as `Retry-After` says. Then send again what only reads, an export or an import. Any other write may have been done already, so look first. |
| 502, 503 | `mt_unavailable`, `billing_unavailable`, `database_unavailable`, `read_only` and others | A service behind the instance does not answer, or is turned off |

## Lists

Lists of translations, keys, QA issues and deleted keys come in pages. `limit` is 1 to 200 and 50 without it. When `next_cursor` is not null, send it as `cursor` to get the next page. A page of QA issues can be short or empty and still have a next one. Comments and notifications come in pages of 100 at most, newest first.

## Limits

A client gets 100 units per 10 seconds, where a read costs 1 and a write 2. Past that, the answer is 429 `rate_limited` with a `Retry-After` header, and the same number in `details.retry_after`. [Plans and limits](/docs/plans-and-limits#rate-limits) has every allowance.

| What | Most |
|---|---|
| Texts in one batch | 500, in up to 10 pairs of language and namespace |
| Strings in one import | 2,000, or a whole file in parts of 500 with `offset` |
| File in one import or export | 10 MB |
| Keys in one delete, one request of a bulk action or one restore | 500 |
| Texts in one request of a bulk action | 5,000, which is keys times languages |
| Keys named in one export | 2,000 |
| Tags | 20 on a key and 500 in a project, each up to 60 characters |
| Languages in one matrix request | 10 |
| Keys in one AI translation call | 100 |
| Screenshot | 5 MB |
| Text | 100,000 characters |
| Key | 500 characters |
| Namespace | 200 characters |
| Key description | 1,000 characters |
| What a project says about its app | 500 characters |
| Glossary of a project | 500 terms, of which one request changes 100 and deletes 100 |
| Glossary term, and its word in each language | 100 characters |
| Glossary note | 200 characters |
| Comment | 5,000 characters, naming up to 20 people |
| Answers in one thread | 100 |
| Deliveries of a project | 10, each with up to 25 MB in 2,000 files |
| Sites of a project | 20 |

## Use it from a browser

Any origin may call the API, so a web page can use it directly. Whoever opens the page can read the key in it: give that key the `read` scope only.

## Projects and languages

In every table, `:slug` is the ID of the project.

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/projects` | Your projects and those you are a member of, each with `role`, `permission`, `languages`, `owner` and `suspended` |
| POST | `/v1/projects` | Make a project: `{name, slug?, base_language?}`. Without `slug`, its ID comes from the name, with a number when that one is taken, and the answer has it in `slug`. A `slug` that is taken gets 409. |
| GET | `/v1/projects/:slug` | One project. `access` says what your token may do in it: `{scopes, permission, languages}`. |
| PATCH | `/v1/projects/:slug` | Rename it (owner only), set `auto_mt`, `memory_fill` and `shares_memory`, say what your app is in `about`, which AI translation reads, or how much each [check](/docs/review-and-qa#choose-what-matters) matters in `checks`. Needs a personal token and the right to manage. |
| DELETE | `/v1/projects/:slug` | Delete it with everything in it (owner only) |
| GET | `/v1/projects/:slug/stats` | Progress of every language. `namespace` looks at one namespace. |
| GET, POST | `/v1/projects/:slug/languages` | List languages, or add one: `{tag, name?}` |
| PATCH, DELETE | `/v1/projects/:slug/languages/:tag` | Rename it, make it the base with `is_base`, say in `note` what a translator into it has to know, set `checks` for it alone, or delete it. The base language cannot be deleted. |

`checks` is an object such as `{"glossary_term": "error", "missing_number": "off"}`. The checks you leave out stay as they are, and `null` puts one back.

## Glossary

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/projects/:slug/glossary` | The whole glossary, by term: `{data: [{id, term, note, keep, translations, updated_at}], limit}` |
| PATCH | `/v1/projects/:slug/glossary` | Add, change and delete terms, all of them or none: `{set?, remove?}`. The answer is the glossary as GET gives it. |

AI translation follows the glossary. This says how one word is translated, keeps a product name as it is, and deletes a term:

```bash
curl -X PATCH "$API/glossary" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"set": [{"term": "stop", "note": "where a bus halts", "translations": {"vi": "trạm"}}, {"term": "Night Pass", "keep": true}], "remove": ["ticket office"]}'
```

- An entry in `set` changes the one that has its term, in capitals or not, or adds one. To change the term itself, send the entry's `id` with the new `term`. A term that another entry has gets 409.
- With `new: true`, an entry is only added: a term that is there already gets 409, and nothing is written.
- What you leave out stays. In `translations`, an empty text takes a language away.
- `keep: true` means that the term is never translated, so its translations go. It ends when you give the term a translation.
- `remove` takes terms or IDs, and one that is not there is no error.

## Keys and translations

| Method | Path | What it does |
|---|---|---|
| GET, POST | `/v1/projects/:slug/keys` | List keys, filtered by `namespace`, `tag`, `q` and `comments=open`, or create one: `{key, namespace?, description?, tags?, max_length?}`. `max_length` is the most characters a text of it may have. |
| DELETE | `/v1/projects/:slug/keys` | Move up to 500 to [the trash](#tags-and-the-trash): `{keys, namespace?}`. Names that do not exist are passed over. |
| PATCH, DELETE | `/v1/projects/:slug/keys/:key?namespace=` | Rename, move, describe, tag or limit a key, or move it to the trash |
| GET | `/v1/projects/:slug/translations?language=` | One language with `base_text`, filtered by `missing=1`, `state`, `tag`, `q`, `namespace` and `comments=open` |
| GET | `/v1/projects/:slug/translations/matrix?languages=en,vi` | Up to 10 languages side by side. `search` finds a text in the key, the base text or any of them, and `count=1` adds the `total`. |
| PUT | `/v1/projects/:slug/translations` | Write one text of a key that exists: `{key, language, text, namespace?, state?}` |
| PUT | `/v1/projects/:slug/translations/batch` | Write up to 500 texts and create missing keys: `{items: [{key, language, text, namespace?}], tags?}` |
| POST | `/v1/projects/:slug/translations/review` | Approve or reject: `{key, language, action}` |
| GET | `/v1/projects/:slug/translations/history` | The last 50 changes of one key in one language, with who made each |

`state` takes several states with commas between, and `tag` a [filter of tags](/docs/bulk-actions#tags) such as `release-*,-old`. Where you send `tags` for a key, they replace the ones it has. An import and a batch put theirs on the keys they create.

In the answers, `mt` is 1 for a text AI wrote. An empty `text` clears a translation. A text that did not change keeps its state, and a changed one goes back to `translated`.

`comments` is the number of open [threads](#comments-and-notifications) on each row. In the matrix it is an object with a number for each language, and under `""` for the string as a whole. Threads about the base language count there too when you do not ask for that language. `comments=open` keeps the strings that have a thread about a language you ask for, about the base language or about the string as a whole. The checks and both exports take it too.

## Checks and memory

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/projects/:slug/qa?language=` | What the [checks](/docs/review-and-qa#qa-checks) find in a language, the base language too. `missing=0` leaves out keys without a translation, `ignored=1` adds what was ignored, and `ids` asks about up to 200 keys alone. |
| PUT | `/v1/projects/:slug/qa/ignored` | Ignore a finding, or bring it back: `{key, language, code, detail, ignored, namespace?}` |
| POST | `/v1/projects/:slug/qa/read` | Have AI read up to 20 texts for spelling and grammar: `{language, keys?, namespace?, tag?, comments?, limit?, cursor?}`. With `dry_run: true` it says how many are left and what they cost. |
| GET | `/v1/projects/:slug/memory?language=` | What [the memory](/docs/translation-memory) has for a `key` or a `text`, best first |
| GET, DELETE | `/v1/memory` | List the entries that came from files, filtered by `search` and `language`, or delete some: `{ids}` or `{all: true}` |
| POST | `/v1/memory/import` | Import a TMX file: `{data, name, conflict?, source_language?}`, where `conflict` is `keep` or `replace` |
| GET | `/v1/memory/export` | A TMX file of your memory, or with `project` of one project |

A finding has `code`, `severity`, `detail` and `ignored`. Where they are known, it also has the `form` of a plural, the place `at` as two positions in the text, and `fix`, which is the whole text put right.

With `checks=1`, both lists of translations have the findings of each text as `issues`. `findings=error` or `codes=missing_placeholder,too_long` then keep only the keys with such a finding. A page can be short or empty while `next_cursor` says that more follows, so go on until it is null.

`/v1/memory` belongs to an account and takes no project API key, and a connected app cannot delete entries. A key that can only read gets nothing from the memory of a project either.

## Many strings at once

| Method | Path | What it does |
|---|---|---|
| POST | `/v1/projects/:slug/bulk` | Do one action on many keys: `{action, keys or filter, languages?, from?, only_missing?, codes?, tags?, namespace?, dry_run?, operation?, cursor?}` |
| GET | `/v1/projects/:slug/operations` | What can be taken back: the bulk actions, deletions and AI runs of the last 24 hours, the latest 50. `mine=1` lists only your own. |
| POST | `/v1/projects/:slug/operations/:id/undo` | Take one back. The answer is `{undone, kept, next_cursor}`. |

This approves every Vietnamese text of a release that waits for a review:

```bash
curl -X POST "$API/bulk" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"action": "approve", "languages": ["vi"], "filter": {"tag": "release-2", "state": "translated"}}'
```

```json
{
  "action": "approve",
  "operation": "be76f075-0fab-449d-ba0f-9fa8cccf4393",
  "matched": 3,
  "changed": 3,
  "changed_keys": 3,
  "skipped": [],
  "next_cursor": null,
  "undo_until": "2026-12-25T09:30:00.000Z"
}
```

- `action` is `approve`, `unapprove`, `copy`, `clear`, `fix`, `tag`, `untag`, `move` or `delete`. [Tags and bulk actions](/docs/bulk-actions#change-many-strings) says what each one does and which right it takes.
- Send either `keys`, a list of `{key, namespace?}`, or `filter` with any of `namespace`, `q`, `search`, `tag`, `state`, `missing`, `comments` and `languages`. An empty `filter` is every key of the project. A field in it that says nothing, such as `"tag": ""`, is a 400. So are `languages` without `state`, `missing`, `search` or `comments`, because they only say where those look, and a field of the request that does not exist, such as `dryRun`.
- One request goes over 500 keys at most, and over fewer when it writes texts in more than 10 languages. A `filter` is cut to that for you. More in `keys` is a 400, and `details.max` says how many fit.
- While `next_cursor` is not null, send the same request with it as `cursor` and with the `operation` of the answer. All of them are then one action, which one undo takes back.
- `fix` puts right what the checks in `codes` find in `languages`, where there is one right answer. It checks 1,000 texts a request.
- `dry_run: true` counts all keys at once and changes nothing. With `fix` it goes on with `next_cursor` too. It needs the `read` scope too, and so does a filter.
- `skipped` names the keys the action could not be done on, each with a `reason`: `not_found`, `name_taken` or `too_many_tags`.

An undo works for 24 hours. Start it without a `cursor`. When its answer has a `next_cursor`, send it again with that as `cursor`. `kept` counts what somebody changed since, which stays. When a key came back under another name because its own was taken, `renamed` lists it.

## Tags and the trash

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/projects/:slug/tags` | The tags, and how many keys have each |
| PATCH | `/v1/projects/:slug/tags/:tag` | Rename it everywhere: `{tag}`. One that exists already takes its keys in. |
| DELETE | `/v1/projects/:slug/tags/:tag` | Take it off every key |
| GET | `/v1/projects/:slug/trash` | Deleted keys, newest first. `search` finds a text in the key or its translations. |
| POST | `/v1/projects/:slug/trash/restore` | Bring keys back: `{ids}`. With one ID, `key` and `namespace` give it another name. |
| DELETE | `/v1/projects/:slug/trash` | Delete for good: `{ids}`, or `{all: true}` for everything in it |

A deleted key stays in the trash for 30 days with its translations, history, tags and screenshots. The answer of a deletion has an `operation`, which can be undone like a bulk action.

## Files and AI translation

| Method | Path | What it does |
|---|---|---|
| POST | `/v1/projects/:slug/import` | Read a file: `{language, format or file_name, data, namespace?, tags?, only_missing?, create_keys?, dry_run?, offset?}` |
| GET | `/v1/projects/:slug/export` | Write a file: `language`, `format`, `namespace`, `tag`, `state`, `comments`, and `download=1` to get it as a download |
| POST | `/v1/projects/:slug/export` | Write a file of the keys you name, or write into the file you have: `{format, language?, namespace?, tag?, state?, comments?, keys?, data?, source?}` |
| POST | `/v1/projects/:slug/translate` | Fill missing translations from the memory and with AI: `{language, namespace?, keys?, only_missing?, skip_keys?, limit?, operation?}` |

An import answers with counters: `inserted`, `updated`, `unchanged` and `created_keys`. `only_missing` keeps every text that is there. `create_keys: false` passes over keys the project lacks. `dry_run` writes nothing, names the keys that only one side has, and needs the `read` scope too. An instance older than 0.3.0 ignores these three and imports, so check `GET /v1/health` first if that matters. `left_out` lists what did not go in: `{key, language, reason}`.

- `file_name`, such as `config/locales/vi.yml`, stands in for `format`: the name and the content tell it. Every answer says the `format`. A name that tells nothing is a 400 with `details.field` `format`.
- `data` is the text of the file, or for JSON formats the object. An `.xlsx` file goes in as base64. More than 10 MB is a 413 `too_large`.
- A file with more than 2,000 strings goes in part by part, 500 at a time. Send it with `offset: 0`, then again with the `next_offset` of each answer, until that is `null`. Each answer counts its own part, except `total_entries`, which is the whole file. Without `offset`, such a file is a 400.
- For `csv`, `xlsx` and `xcstrings`, a `dry_run` without `language` answers with `file_languages`, a list of `{tag, language}`. `tag` is what the file says, and `language` is the tag in your project, or `null` when it has none like it.

The POST export takes every format, and `keys` picks the strings by name. `data` is the file as it is now, and only the translations that differ change in it. `source` is the file of the base language, which tells which strings left the code. A name leaves the file too when its key was deleted, renamed or moved in the last 30 days, unless it is the base language's file of a phone app. The answer is `{format, language, namespace, encoding, data, total_entries, left_out}`, and the `read` scope is enough. `encoding` is `base64` for `xlsx` and `text` for the others. GET gives the file itself.

`csv`, `xlsx` and `xcstrings` can hold several languages: `language` is then a list, or in GET has commas between the tags. Without it, they hold every language. See [file formats](/docs/file-formats).

`translate` answers with `translated`, `failed_keys` (no answer that an app could show, so nothing is stored), `deferred_keys` (for later, when today's characters or your credits ran out) and `remaining_missing`. `operation` is what an [undo](#many-strings-at-once) takes back. `mt_quota` is the daily limit with less left, of your account or of the instance: `{limit, used, resets_at}`. When nothing fits any more, you get 429 `quota_exceeded`. Its `details.scope` says which of the two it was, `account` or `instance`, and `details.metric` is `mt_characters`, or `writes` when the daily [database rows](/docs/plans-and-limits#what-happens-at-a-rate-limit) ran out instead.

## Comments and notifications

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/projects/:slug/comments` | Threads of [comments](/docs/comments), newest first, filtered by `key`, `namespace`, `language`, `thread` and `state`, which is `open` or `resolved`. An empty `language=` finds those about a string as a whole. `thread=` with the ID of a comment finds its thread, also after the string was renamed or moved. |
| POST | `/v1/projects/:slug/comments` | Begin a thread: `{key, text, namespace?, language?, mentions?}`, or answer in one: `{thread, text, mentions?}`. The answer is `{id, thread, not_found}`. |
| PATCH | `/v1/projects/:slug/comments/:id` | Change your comment with `{text, mentions?}`, or close its thread with `{resolved: true}` and open it again with `false` |
| DELETE | `/v1/projects/:slug/comments/:id` | Delete a comment. `thread` is what is left, or null. |
| GET | `/v1/notifications` | What is new for you in all your projects: `{data, unread, next_cursor}`. `unread=1` leaves out what you have read. |
| POST | `/v1/notifications/read` | Mark as read: `{ids}` or `{all: true, until?}`. With `until`, what came after that time stays unread. |
| GET, PATCH | `/v1/notifications/settings` | Which emails you get, and which projects you hear of: `{email: {mention, reply, guide, news}, projects: {"my-app": "none"}}`. `email_status` says whether they reach you. |
| GET, POST | `/v1/notifications/unsubscribe?t=` | The page behind the link in an email, and turning these emails off: those about comments, or with `&emails=guide` those that help you start. They need no token. |

This asks Ana about a text:

```bash
curl -X POST "$API/comments" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"key": "home.title", "language": "vi", "text": "@Ana, is this a heading?"}'
```

- `not_found` lists the names that reached nobody. When two people share a name, send the `user_id` of the one you mean in `mentions`. `GET /v1/projects/:slug/members` has it.
- Writing takes the scopes `read` and `write`. A project API key names nobody, so with one the text above stays as it is and `@Ana` is in `not_found`. Use a personal token to name people.
- To close a thread, send the ID of its first comment, which is the ID of the thread. For an answer you get a 400 with the right one in `details.thread`.
- Notifications belong to a person, so they take a personal token.
- When your program marks all as read, send the `created_at` of the newest one it showed as `until`. Otherwise it also marks a comment that came meanwhile, and no email goes out about it.

## Deliveries and sites

| Method | Path | What it does |
|---|---|---|
| GET, POST | `/v1/projects/:slug/deliveries` | List [deliveries](/docs/delivery), or make one: `{name?, format?, languages?, namespaces?, tag?, state?, automatic?}`. It is published before the answer. |
| PATCH, DELETE | `/v1/projects/:slug/deliveries/:id` | Change it with the same fields, where null takes a limit away and `{new_address: true}` ends the old address, or delete it |
| POST | `/v1/projects/:slug/deliveries/:id/publish` | Publish what the project has now |
| GET | `/v1/projects/:slug/deliveries/:id/versions` | What was published, newest first |
| POST | `/v1/projects/:slug/deliveries/:id/versions/:version/live` | Show an older version again, until you publish |
| GET, POST | `/v1/projects/:slug/sites` | List the sites that show the strings of the project, or add one: `{origin}` |
| DELETE | `/v1/projects/:slug/sites?origin=` | Take a site off the list |
| POST | `/v1/edit` | The strings that somebody picked on a site, with their texts and what this person may do with each: `{origin, address, languages, strings}`. It takes a personal token. |

This puts the approved texts of two languages at an address:

```bash
curl -X POST "$API/deliveries" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "Website", "languages": ["en", "vi"], "state": "reviewed"}'
```

- The files are at `url` in the answer: `<url>/vi.json`, without a token.
- Changing deliveries and sites takes the right to manage. A project API key needs `read` and `write` to list, make, change and publish deliveries, since the address shows the texts, and to list sites. `read` is enough for the versions, and `write` to delete a delivery and to add or remove a site.
- `held` says that an older version was brought back, `pending` that something changed since the newest one, and `error` why the last publishing by itself or after a change of the delivery failed. `waits_until` is when changes go out on a day with [many of them](/docs/delivery#how-fast-a-change-arrives). `missing_strings` counts the texts that were [left out](/docs/delivery#formats).
- While somebody else publishes the same delivery, a call waits for up to 10 seconds and then answers 409 `conflict`. Try again.
- When a change makes a delivery too large, the answer is 400 `too_large`, and 400 `would_be_empty` when no text would be left. The new settings are kept, and the address shows what it did before. With `new_address`, the new one is in `details.url`.

## Screenshots

| Method | Path | What it does |
|---|---|---|
| POST | `/v1/projects/:slug/keys/:key/screenshots` | Upload the bytes of a PNG, JPEG, WebP or GIF, with its type as `Content-Type` |
| GET | `/v1/projects/:slug/keys/:key/screenshots` | List the screenshots of a key |
| GET, DELETE | `/v1/projects/:slug/screenshots/:id` | Download or delete one |

## API keys and webhooks

| Method | Path | What it does |
|---|---|---|
| GET, POST | `/v1/projects/:slug/api-keys` | List keys, or make one: `{name, scopes}`. `scopes` is one string, such as `"read,write"`. |
| DELETE | `/v1/projects/:slug/api-keys/:id` | Revoke a key. You can always revoke one you made. Someone else's takes the right to manage. |
| GET, POST | `/v1/projects/:slug/webhooks` | List [webhooks](/docs/webhooks), or make one: `{url, events, secret?}` |
| PATCH, DELETE | `/v1/projects/:slug/webhooks/:id` | Change `url`, `events` or `active`, or delete it |
| POST | `/v1/projects/:slug/webhooks/:id/test` | Send a test |
| GET | `/v1/projects/:slug/webhooks/:id/deliveries` | The last deliveries and how they went |

API keys need a personal token, and making one takes the right to edit. Without the right to manage, you see only your own. Webhooks take the right to manage. Both lists show `created_by` and `paused`: what a member made is on hold while that member has no access. An API key that lists webhooks gets no names. The address of a webhook is stored in the form `new URL(url).href` gives it.

## Teams

Changing a team or answering an invite needs a personal token, not a project API key or a connected app. [Teams and accounts](/docs/teams) explains seats and rights.

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/team` | Your team: `{seats, members, invites}`, members in the order of their seats, with `suspended` |
| POST | `/v1/team/invites` | Invite someone: `{email, projects}`. A project is its slug, which gives the right to manage it, or `{slug, permission, languages?}`. The answer has the `url` to send them. 409 for your own address, someone on the team, or an address that has an invite. |
| PATCH, DELETE | `/v1/team/invites/:id` | Change the `projects` of an invite, or cancel it |
| PATCH, DELETE | `/v1/team/members/:userId` | Change someone's `projects` and rights, where an empty list keeps their seat and a slug alone keeps their right, or put them ahead of others in the seats with `keep: true`. DELETE takes them off the team. |
| GET | `/v1/invites` | Invites to your address, without their links |
| POST | `/v1/invites/:id/accept` | Accept with `{token}`, the `t` in the invite link. The answer is `{projects}`. |
| POST | `/v1/invites/:id/decline` | Decline it |
| GET | `/v1/projects/:slug/members` | The people of a project, with `permission` and `languages`. Only the owner sees email addresses. |
| PUT, DELETE | `/v1/projects/:slug/members/:userId` | Say what someone from your team may do here, `{permission, languages?}`, which also adds them, or remove a member. Remove yourself to leave. |

## Sign-in and account

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/auth/config` | What the instance has turned on: `{turnstile_site_key, billing, password_reset, email_code, providers, claude, site}` |
| POST | `/v1/auth/signup` | Make an account: `{email, password, name?, turnstile_token?}`. The answer is `{user, token}`. |
| POST | `/v1/auth/login` | Log in: `{email, password}`. The answer is `{user, token}`. |
| POST | `/v1/auth/code` | Email a login code: `{email, signup?, name?, turnstile_token?}`. The answer is `{request, expires_in}`, whether an account has the address or not. |
| POST | `/v1/auth/code/verify` | Log in with it: `{request, code, other_access?}`. The answer is `{user, token, created}`. 403 `wrong_code` says how many tries are left. 409 `confirm_access` asks for `other_access`, `keep` or `end`. |
| POST | `/v1/auth/providers/:provider` | Log in with `google` or `github`: `{code, code_verifier}`. 409 `account_exists` when the address has an account that is not connected. |
| GET | `/v1/auth/providers/:provider/callback` | Where Google and GitHub send the browser |
| GET | `/v1/auth/methods` | The ways into your account |
| POST, DELETE | `/v1/auth/methods/:provider` | Connect or disconnect Google or GitHub. 403 `sign_in_again` asks for a fresh login, and 409 `last_method` keeps your only way in. |
| POST | `/v1/auth/logout` | Revoke the token you send |
| POST | `/v1/auth/password/forgot` | Email a reset link: `{email}`. The answer is always the same. |
| POST | `/v1/auth/password/reset` | Set a password with the token of the link: `{token, password}`. Every other sign-in ends. |
| GET, POST | `/v1/auth/tokens` | List your personal tokens, or make one |
| DELETE | `/v1/auth/tokens/:id` | Revoke one |
| PATCH | `/v1/me` | Change the language of the dashboard and of your emails: `{language}`, such as `vi` |
| GET, DELETE | `/v1/me` | Your account, or [delete it](/docs/teams#delete-your-account) with `{password}`, `{request, code}` or `{provider, code, code_verifier}`. 502 when Polar cannot end the subscription, and then nothing is deleted. |

These serve `locodeck login --project` and the page that approves it:

| Method | Path | What it does |
|---|---|---|
| POST | `/v1/auth/device` | Ask for access to a project: `{project, client_name?}`. The answer has `device_code`, `user_code`, `verification_uri`, `verification_uri_complete`, `expires_in` and `interval`. |
| POST | `/v1/auth/device/token` | Collect the key with `{device_code}`: 202 while it waits, 200 with the key once, 403 `access_denied`, 410 `expired` |
| GET | `/v1/auth/device/:code` | The request, for the person who approves |
| POST | `/v1/auth/device/:code/approve` | Approve it |
| POST | `/v1/auth/device/:code/deny` | Deny it |

These serve the consent page and the list of connected apps:

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/oauth/requests/:id` | What an app asks for |
| POST | `/v1/oauth/requests/:id/approve` | Allow it. The answer has `redirect_to`. |
| POST | `/v1/oauth/requests/:id/deny` | Refuse it |
| GET | `/v1/oauth/grants` | The apps connected to your account |
| DELETE | `/v1/oauth/grants/:id` | Disconnect one |

The OAuth protocol itself is outside `/v1`: `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/authorize`, `/oauth/token` and `/oauth/revoke`. So is `/device`, the short link the CLI prints.

## Billing

An instance without billing answers `{"enabled": false}` or 404 `billing_disabled`. Seats, checkout and the portal need a personal token, not a project API key or a connected app. Amounts are in cents.

| Method | Path | What it does |
|---|---|---|
| GET | `/v1/billing/plans` | Plans with prices, seat prices, limits and `yearly` prices, and the credit packs. No token needed. |
| GET | `/v1/billing` | Your plan, how it is paid, words, AI credits, subscription and seats. `portal` says whether the customer portal opens for you. |
| POST | `/v1/billing/seats` | `{seats, expected?, plan?, interval?}` sets the seats for people you invite, 0 to 1,000 |
| POST | `/v1/billing/checkout` | `{product, interval?, expected?, seats?}` buys a plan or a credit pack, or switches the plan you have |
| POST | `/v1/billing/portal` | Opens Polar's customer portal: `{url}` |
| POST | `/v1/billing/webhook` | Takes Polar's signed events |

For `checkout`, `product` is `plus`, `pro` or the product ID of a credit pack, and `interval` is `month` or `year`. Without `interval`, you keep paying the way you do now, or by the month. A first purchase answers `{url}`, the page to pay on. With an active subscription, the plan switches instead and the answer is `{changed: true, effective}`: `now`, `next_period`, or `keep` when it called off a switch that was waiting. A credit pack takes `product` alone.

`expected`, `plan`, `interval` and `seats` say what the person saw when they confirmed. `expected` is the number of seats before the change for `seats`, and `checkout`, `now`, `next_period` or `keep` for `checkout`. If something else is true by then, the answer is 409 and nothing is changed or billed.

## Health

`GET /v1/health` answers `{ok, version}` without a token.
