# 0.8.0: rights by language, tags, bulk actions with undo, trash

Status: done, live since 2026-12-24 20:40 UTC. Part of [plan.md](plan.md).

## Done means

1. Each member of a project has one of five rights: can view, translate, review, edit or manage. The first four that write are held to the languages chosen for the person. The server refuses what a right does not allow, on every route, for a session, a personal token, a connected app and a project API key.
2. Strings carry tags. They filter lists, the dashboard and exports; `release-*` matches every tag that starts so.
3. Up to all the strings a filter finds can be approved, sent back, filled by AI, tagged, untagged, moved to a namespace, copied from a language, cleared, deleted and exported at once, with a look at the count before.
4. Every one of those that changes something can be undone right after, by whoever did it, and texts that somebody changed meanwhile stay.
5. A deleted string stays in the trash for 30 days with its translations, history, tags and pictures, whoever deleted it: a person, the CLI's `push --prune` or an agent. It comes back in full, under another name when its name is taken.
6. All of it works from the dashboard, the REST API, the CLI and the MCP server, on every plan.
7. The whole suite passes, an isolated review is clean, merged, deployed, checked on the live site, in the MCP Registry.

## Pieces

| Piece | Owns |
|---|---|
| Foundation (done first) | `migrations/0019_rights_tags_trash.sql`, `worker/permissions.ts` |
| Rights, server (done) | `worker/core.ts` (reaching a project), `worker/auth.ts`, `worker/team.ts`, `worker/device.ts`, `worker/webhooks.ts`, `worker/routes/{projects,glossary,screenshots}.ts`, the guards in `worker/routes/{catalog,transfer}.ts`, `test/rights.test.mjs`, `test/team.test.mjs` |
| Strings, server (done) | `worker/deletion.ts`, `worker/core.ts` (writing cells), new `worker/routes/{tags,bulk,trash}.ts`, `worker/operations.ts`, filters in `worker/routes/{catalog,transfer}.ts`, `worker/index.ts`, `test/{tags,bulk,trash}.test.mjs` |
| CLI, MCP, OpenAPI, docs | `cli/`, `worker/mcp.ts`, `worker/openapi.ts`, `site/docs/`, `site/compare/tolgee.md`, `README.md`, their tests |
| Dashboard: strings | `public/js/views/{translations,string-editor,string-pictures,io}.js`, new `public/js/views/{bulk,trash,tags}.js`, `public/css/project.css`, `test/dashboard.test.mjs` (its own parts) |
| Dashboard: people (done) | `public/js/views/{team,settings,invites}.js`, `public/js/team.js`, `public/js/rights.js`, and hiding what a right does not allow in the other views |

## Contract

### Rights

Five rights, each holding everything of the one before it:

| `permission` | In the app | May |
|---|---|---|
| `view` | Can view | read everything in the project: strings, history, QA, glossary, pictures, trash, exports |
| `translate` | Can translate | write and clear texts, and fill with AI, in their languages. Not the base language |
| `review` | Can review | also approve and send back, in their languages |
| `edit` | Can edit | also add, rename, describe, tag, move, delete and restore strings, write base texts, the glossary, pictures, imports that add strings, API keys of their own |
| `manage` | Can manage | also languages, the project's settings, webhooks, every API key, emptying the trash |

The owner stands above them: renaming and deleting the project, its people and paying stay with the owner.

`languages` is a list of language tags, or `null` for every language, also those added later. It holds for `translate`, `review` and `edit`; for `view` and `manage` it is always `null`. A tag of a language that is gone is kept and does nothing.

- `edit` with a list writes texts only in those languages. Adding a string without a text is allowed; with a base text the base language has to be in the list.
- Somebody with `translate` who writes to a string leaves it `translated`, never `reviewed`. Sending `state: "reviewed"`, or taking `reviewed` away without changing the text, needs `review`.
- `PUT /translations/batch` and `POST /import` write in one transaction, so one language outside the list, or a string that would have to be created without `edit`, refuses the whole request.
- `POST /import` with `create_keys: false` needs `translate` for its language.
- The refusal is 403 `forbidden`, with `details: { permission: "<the one it needs>", language?: "<tag>" }` and a message that says what the person can do and whom to ask. Reading never needs more than `view`, with one exception: webhooks, whose addresses can be secrets, show only to `manage`. The list of API keys shows each person their own, and all of them to `manage`.
- Whoever gives a right names it: an object without `permission`, or a project named twice with rights, is refused with 400, so a slip of the pen gives nobody more than was meant.
- Translations of glossary words are held to the person's languages too.

A project API key does at most what the person who made it can do now, in the languages they have now, and no more than its scopes: the lookup of the key reads both. `edit` and up may make keys. A key made by the owner, or one from before creators were recorded, is held to its scopes alone. Approving `locodeck login --project` follows the same rule.

`role` in answers stays `owner`, `member` or `null`, as clients know it. New beside it:

- `GET /v1/projects/{slug}`: `access: { scopes, permission, languages }`, for every credential. `permission` is `manage` for the owner.
- `GET /v1/projects`: each project has `permission` and `languages`.
- `GET /v1/projects/{slug}/members`: each member has `permission` and `languages`; the owner `manage` and `null`.
- `GET /v1/team`: a member's and an invite's `projects` have `permission` and `languages` each. `GET /v1/invites` too.

Giving them:

- `POST /v1/team/invites` and `PATCH /v1/team/invites/{id}`, `PATCH /v1/team/members/{userId}`: an item of `projects` is a slug as before, or `{ slug, permission, languages }`. A slug alone keeps the right a person or invite has there, and gives `manage` where there is none yet, which is what a member could do before 0.8.0.
- `PUT /v1/projects/{slug}/members/{userId}` takes `{ permission, languages }`. Without a body it adds the person with `manage` if they are not in the project, and leaves them as they are otherwise.
- An invite's rights move to the person when they accept.
- `languages: []` for `translate`, `review` or `edit` is refused with 400, as is a list for `view` or `manage`. Tags have to be languages of the project, whatever their case, and are stored as the project spells them.

### Tags

A tag is 1 to 60 characters without a comma, control characters or an asterisk, trimmed, told apart without regard to the case of ASCII letters. The spelling of the first use in the project stays. At most 20 on a string and 500 in a project.

- `GET /v1/projects/{slug}/tags`: `{ data: [{ tag, keys }] }`, ordered by tag. `PATCH /v1/projects/{slug}/tags/{tag}` with `{ tag }` renames it everywhere, joining the other tag when that exists. `DELETE` takes it off every string. Both need `edit`.
- `POST /keys` and `PATCH /keys/{key}` take `tags`, which replaces the string's tags. `POST /import` and `PUT /translations/batch` take `tags` for the strings that the request creates.
- Strings in `GET /keys`, `GET /translations`, `GET /translations/matrix` and QA findings have `tags: []`.
- Filter `tag` on those three, on `GET /qa`, `GET /export` and `POST /export`: one tag, or several with commas between, and a string with any of them fits. `release-*` fits every tag that starts with `release-`. `tag=-x` fits strings without the tag `x` (also with `*`), and has to hold together with the others.

### Filters and counting

`GET /translations/matrix` also takes `state` with several states between commas, and `count=1`, which adds `total`, the number of strings that fit, to the answer.

`GET /export` and `POST /export` take `state` (as above) and `tag`; `POST /export` takes every format and `keys: [{ namespace, key }]`, at most 2,000.

### Bulk actions

`POST /v1/projects/{slug}/bulk`

```json
{
  "action": "approve",
  "languages": ["vi", "ja"],
  "keys": [{ "namespace": "default", "key": "checkout.title" }],
  "filter": { "namespace": "checkout", "search": "pay", "tag": "release-*", "state": "translated", "missing": true, "languages": ["vi"] },
  "dry_run": false,
  "operation": null,
  "cursor": null
}
```

Either `keys` (at most 500) or `filter`. An empty `filter` means every string and has to be sent as `{}`. `filter.languages` is what the matrix calls `languages`: the ones `search`, `state` and `missing` look at.

| `action` | Fields | Needs | Does |
|---|---|---|---|
| `approve` | `languages` | `review` | `translated` texts become `reviewed` |
| `unapprove` | `languages` | `review` | `reviewed` texts become `translated` |
| `copy` | `from`, `languages`, `only_missing` (default false) | `translate` | the text of `from` goes into each language, `translated`. Empty texts of `from` are passed over |
| `clear` | `languages` | `translate` | empties the texts |
| `tag`, `untag` | `tags` | `edit` | adds or takes off tags. `untag` knows `*` |
| `move` | `namespace` | `edit` | moves the strings. One whose name is taken there stays and is named |
| `delete` | | `edit` | to the trash |

Filling with AI is `POST /translate`, which takes `keys` as before, and new `only_missing: true` (with `keys`: leave texts that are there), and `operation`.

The answer:

```json
{
  "action": "approve", "operation": "<id>", "matched": 500, "changed": 812, "changed_keys": 431,
  "skipped": [{ "namespace": "default", "key": "a", "reason": "name_taken" }],
  "next_cursor": "…", "undo_until": "2026-12-25T12:00:00.000Z"
}
```

One request does at most 500 strings. With `next_cursor`, send it again with `cursor` and `operation`, and it goes on as one operation. `changed` counts texts for actions with languages and strings for the others. A dry run answers the same without `operation` and changes nothing; with a `filter` it counts all that fit in one request. Nothing to change gives no operation (`null`).

`operation` is also in the answers of `DELETE /keys`, `DELETE /keys/{key}` and `POST /translate`.

Webhooks: new events `bulk.completed` (`{ action, operation, languages, matched, changed }`, once for each request that changed something) and `key.restored` (`{ keys: [{ namespace, key }] }`). A bulk delete also sends `key.deleted` for each namespace, as `DELETE /keys` does.

What the server settled beyond that:

- A tag cannot start with a hyphen. A filter, and `untag`, take at most 50 tags. Going over 500 tags in a project answers 409 with `{ tags, limit }`. `PATCH /tags/{tag}` answers `{ tag, keys }`, `DELETE` `{ ok, keys }`, both 404 when no string has the tag.
- `skipped` has the reasons `not_found`, `name_taken` and `too_many_tags`; a dry run names at most 500 and has `operation`, `next_cursor` and `undo_until` `null` and `dry_run: true`. It does not look at the plan's words.
- The filter also takes `q`. A field it does not know answers 400, as `languages` does with tag, untag, move and delete. `filter` and `dry_run` need the scope `read` too.
- Going on with somebody else's operation answers 403; with one of another action, or one that is being taken back, 409.
- The answer to an undo has `renamed` when strings came back under another name. It sends `bulk.completed` with the action `undo`, and `key.restored`. A key with only the scope `translate` can take its own AI filling back.
- `GET /operations` goes back 24 hours and tells with `yours` whether the caller did it.
- Undo and restoring go on past the day's write budget, up to twice of it.
- An action on texts writes at most 5,000 of them a request: with `filter` it takes fewer strings a page, with `keys` more answer 400 with `max`. It takes the rows it is about to write from the day's budget before it starts, so requests sent at the same time cannot pass it together. An undone deletion goes by the project's languages in the same way.
- A field of the filter that is there but says nothing (`""`, `","`, `null`) answers 400: it would mean every string.
- A project key that has neither `write` nor `translate` cannot read the trash or the list of actions, since such a key may stand in a public page.
- Undo with a cursor before the undo has begun answers 400. Whoever made a key can revoke it, whatever their right is now.
- Batch and import plan again when something changed meanwhile, and answer 409 after three tries. `PUT /translations` answers 404 when the string was deleted meanwhile.

### Undo

`POST /v1/projects/{slug}/operations/{id}/undo` takes back an operation for 24 hours: `{ undone, kept, next_cursor }`. `undone` counts what went back, `kept` what somebody changed since and so stays. Called again with `cursor` while `next_cursor` is there. An operation that is undone already answers 409 `conflict`, one that is older or unknown 404. Whoever did it may undo it, and anyone with `manage`; both still need the right the action needs. `GET /v1/projects/{slug}/operations` lists the last 50: `{ id, action, languages, changed, created_at, by, undone_at }`.

Undo writes texts, states and the AI mark back as they were, with a history entry. Undoing a deletion restores the strings from the trash. Undoing never counts as going over the plan's words.

### Trash

Deleting a string moves it with its translations, history, tags and pictures into tables of their own (`trashed_*`), so nothing that reads strings can meet it: not a list, a count, an export, the words of the plan or a name that is taken.

- `GET /v1/projects/{slug}/trash?search=&cursor=&limit=`: newest first, `{ data: [{ id, namespace, key, description, tags, base_text, languages, deleted_at, deletes_at, by }], total, next_cursor }`. `languages` lists the tags that have a text. `by` is `{ type, name }` as in the history: a person's name only for people.
- `POST /v1/projects/{slug}/trash/restore` with `{ ids: [...] }`, at most 500, needs `edit`: `{ restored: [{ id, namespace, key, renamed_from? }], missing: [...] }`. A name that is taken gets `_2`, `_3` and so on. With one id, `key` and `namespace` choose the name; taken then answers 409. The words count again: over the plan's limit it answers 402 and restores nothing. Texts of a language that is gone are left out.
- `DELETE /v1/projects/{slug}/trash` with `{ ids }` or `{ all: true }` deletes for good, needs `manage`.
- The hourly job deletes for good what is older than 30 days, and then its pictures from storage.
- Deleting a language takes its texts out of the trash too. Deleting a project or an account takes its trash with it, at once.

### CLI

```
tags                                          list tags and how many strings have each
tags rename <old> <new>  |  tags rm <tag>
bulk <action> [value] <which strings> [--lang vi,ja] [--dry-run]
    approve | unapprove | clear               --lang
    copy <from> [--only-missing]              --lang
    fill                                      --lang, with AI, empty translations only
    tag <tags> | untag <tags> | move <namespace> | delete
    which strings: --keys a,b  --namespace n  --tag release-*  --state translated  --missing  --search text, or --all
undo [operation]                              take back the last bulk action, or the one named
trash                                         list deleted strings
trash restore <id or key>... [--as name]
members                                       list the people of the project and what they can do
members set <email> --can translate [--lang vi,ja]
invite <email> --can translate [--lang vi,ja] make an invite link
```

`push --tag <tags>` tags the strings that the push creates, `push --prune` says that they went to the trash, `pull --tag <filter> --state reviewed` writes only what fits.

### MCP

New tools: `list_tags`, `bulk_update` (the actions above, `dry_run`), `undo_operation`, `list_trash`, `restore_keys`, `list_members`, `set_member_access`, `invite_member`. `list_translations`, `export_translations` and `run_qa` take `tag`; `set_translations` and `update_key` take `tags`; `machine_translate` takes `only_missing`. `delete_key` says that the string is in the trash for 30 days. People are managed with a personal token only, as over the API; with a connected app those two tools answer why.

### Dashboard

- Strings: a box in each row, a click with Shift takes the range, and the box on top takes all that are shown, then all that the filter finds, with the number. While strings are chosen, a bar floats at the bottom: the count, Approve, Fill, Tag, Move, Copy from, Clear, Delete, Export, and a way out. Each asks only what it needs. The answer comes as a message with Undo.
- A string's tags stand under its key as chips; one press filters by the tag. The string's page adds and takes off tags.
- Trash is a page reached from Strings: name, source text, who, when, how long it stays; Restore for one or for several.
- Team, invites and the project's people: one control with the five rights in plain words, and the languages below it where they count.
- What somebody's right does not allow is not there, instead of failing when pressed.

## Order of the release

The migration only adds, so it goes in before the Worker: bookmark and export, `0019`, assets, version at 0%, the checks, merge, 100%.

Going back to 0.7.0: its code runs on the new database, but it knows no rights by language, so everybody who was given less than everything could do everything until the new version is back, and an invite accepted meanwhile stays with all rights. Go back only while nobody has such a right (`SELECT COUNT(*) FROM project_members WHERE permission <> 'manage'`, and the same for the invites); afterwards fix forward. Pictures of strings in the trash stay in storage when 0.7.0 deletes their project.

## Record

Merged as https://github.com/dan-tech-academy/locodeck/pull/69, deployed as Worker version `bfdffb94` on 2026-12-24.

| Done means | What was seen |
|---|---|
| 1 | In the suites, on every route. On the live site only that an invite is refused without a seat, and that a right that does not exist is refused: a member needs a seat that is paid for |
| 2 | On the live site: tags by a search, a list by `release-*`, an export by tag, `tags` and `pull --tag` in the CLI |
| 3 | On the live site with 1,203 strings: copied in 3.7 s, approved, moved, sent to the trash. 6 strings filled by AI from the dashboard in 3 to 5 s, on a computer and a phone |
| 4 | On the live site: each of these taken back, and a text that was written meanwhile stayed |
| 5 | On the live site: 1,200 strings in the trash and back, a taken name came back as another, `push --prune` put its strings there |
| 6 | 29 checks of the API, MCP and a freshly installed CLI on the live site, 11 of the dashboard. 0.8.0 is the latest in the MCP Registry |

891 tests passed on the state before the last fixes, and 188 in the suites that those touched. There were three rounds of isolated review. The second found that a fix of the first let "Delete 1?" empty the whole trash; the third found nothing that blocks.

- Deleting 1,200 strings takes 23 s on the live site, taking it back as long: each request of 500 is done in a second, and the rate limit of 100 units in 10 s makes the next one wait.
- A script that checks the live site has to delete its account also when it is stopped.
