# 0.10.0: comments, notifications, every file format

Status: live since 2026-12-25, 03:33 UTC. What was checked is under [Record](#record). Part of [plan.md](plan.md), with the formats in [formats.md](formats.md).

## Done means

1. Anyone who can open a project can ask about a string, answer, name a person, and close the question; from the dashboard, the REST API, the CLI and the MCP server.
2. Whoever is named or answered sees it at the bell and gets an email, which goes straight to the string. Each person can turn the emails off, for all projects or one. At most 500 such emails a day for the instance.
3. Every file format of Tolgee's list goes in and out, by [formats.md](formats.md).
4. Suite, isolated review, merge, deploy, checks on the live site, MCP Registry.

## Comments

- A thread stands on a string, in one language or for the string as a whole (`language: null`). A thread has a first comment and answers, one level deep. It is open or resolved; an answer opens it again.
- Who may: `view` writes, answers and edits their own; the one who began a thread and anyone with `translate` in that language (for the whole string: `edit`) resolves and opens it; people delete their own, `manage` deletes any.
- Text: 1 to 5,000 characters, plain, line breaks stay, links can be pressed. Naming a person: `@` and their email or name in the API, CLI and MCP; a list of the project's people in the dashboard. It is stored by the person's id, so a new name shows everywhere. Only people of the project can be named; anything else stays plain text and is listed in `not_found`.
- `by` is `{ type, name }` as in the history: people's names only for people. A project API key can comment as "API key", and sees who is named as `@someone`.
- Comments go to the trash and come back with their string, and stay when it is renamed or moved.

| Route | |
|---|---|
| `GET /v1/projects/{slug}/comments?key=&namespace=&language=&state=open&cursor=` | threads, newest first, for a string or the whole project. `language=` empty for the string as a whole |
| `POST /v1/projects/{slug}/comments` | `{ namespace, key, language, text }`, or `{ thread, text }` for an answer |
| `PATCH /v1/projects/{slug}/comments/{id}` | `{ text }`, or `{ resolved }` for a thread |
| `DELETE /v1/projects/{slug}/comments/{id}` | the first comment takes its thread along when nobody answered; otherwise its text goes and the answers stay |

A thread: `{ id, namespace, key, language, resolved_at, resolved_by, comments: [{ id, by, text, mentions: [{ name, start, end }], created_at, edited_at }] }`. Lists of strings have `comments: <open threads>` for each cell. Filter `comments=open` on the lists. Webhook events: `comment.created`, `comment.resolved`.

CLI: `comments [key] [--lang vi] [--all]`, `comment <key> "text" [--lang vi]`, `comment --reply <id> "text"`, `comment --resolve <id>`. MCP: `list_comments`, `add_comment`, `resolve_comment`.

## Notifications

- Kinds: `mention` (named), `reply` (an answer in a thread they wrote in), `comment` (a new thread, for the project's owner and for whoever wrote or approved that text last), `strings` (strings that wait for them: new or emptied ones in the languages they translate, texts to approve in those they review), `invite`.
- `strings` are not sent for each string: one line for each project and kind, whose number is counted when it is read, so it goes down when the work is done.
- Nobody hears about what they did themselves, nor about a project they can no longer open.
- The bell stands in the rail, on phones too, with the number of unread ones. Pressing one opens the string with its thread.
- Email: `mention` and `reply`, on by default, sent within a minute; several within that time are one email. It holds the text of the comment, the string and the project's name, and links to the string and to turning them off (`List-Unsubscribe`, one press, no sign-in). The names in it are what people typed, so they are shown as text and cut at 60 characters. Without email set up, an instance has the bell alone.
- `GET /v1/notifications?unread=1&cursor=`, `POST /v1/notifications/read` with `{ ids }` or `{ all: true }`, `GET` and `PATCH /v1/notifications/settings` with `{ email: { mention, reply }, projects: { <slug>: "all" | "none" } }`. For people only, not for project API keys. Kept for 90 days.
- CLI: `inbox`. MCP: `list_notifications` for a personal token or a connected app.

## What the server settled beyond that

Comments:

- `POST` answers 201 `{ id, thread, not_found }`, `PATCH` `{ id, thread }` and with `text` also `not_found`, `DELETE` `{ ok, thread }` with `thread: null` when it went along. Writing takes the scopes `read` and `write`. Each comment also has `yours`, each name in `mentions` also `user_id` (for people; `null` for somebody who is out of the project). `start` and `end` count as JavaScript does.
- `thread` may be the id of any comment in it. `thread` together with `key`, `namespace` or `language` answers 400, as do `text` and `resolved` in one `PATCH`, and `resolved` for an answer. A first comment that was deleted has `text: ""`; its thread goes with the last answer.
- **Different from above:** only the project's owner names people by email, and everybody themselves, since members do not see each other's addresses. For anybody else an address is `not_found`, whether it exists or not.
- **Different from above:** a project API key names nobody. Its `@name` stays text and is `not_found`, as a match would tell it a name. It reads people as `@someone`, with `name: null`.
- A name that two people have needs `mentions: [<user_id>, ...]` in `POST` or `PATCH`, in the order they are named; otherwise it is `not_found`. A change of the text keeps the one who was meant.
- A key that has neither `write` nor `translate` may be public: 403 for comments and for the filter, and no `comments` in its lists.
- `comments` in the lists: a number for each string in `GET /keys` (all languages) and `GET /translations` (that language and the string as a whole); in the matrix `{ "": n, "<tag>": n }` for each row, since a cell without a text is `null`. `comments=open` means the languages asked for and the string as a whole. It is on `/keys`, `/translations`, the matrix, `/qa`, the filter of `/bulk`, and both exports.
- Whoever is out of the project is "Former member" in it, also after deleting their account.
- At most 100 answers in a thread (409), 20 names in a comment (400), and 500 comments and changes a day for an account (429 `quota_exceeded`); a key counts for the project's owner.
- `comment.created` has `{ id, thread, namespace, key, language, text }` with people as `@someone`, `comment.resolved` `{ thread, namespace, key, language }`. Changes, deletions and opening again send nothing.

Notifications:

- A line about a comment: `{ id, kind, project: { slug, name }, namespace, key, language, thread, by, text, created_at, read_at }`; `id` is the comment's. `strings`: `{ id, kind, project, waiting: "translate" | "review", count, languages: [{ language, count }], created_at: null, read_at }`. `invite`: `{ id, kind, invite, by, projects, created_at, read_at }`. The last two come first, on the first page only. The answer also has `unread`, over all pages.
- One person hears of a comment once: `mention` before `reply` before `comment`. A changed text tells those it names now and did not before.
- A `strings` line is read until more texts wait than when it was read. The base language waits for nobody. The numbers of a project with more than 5,000 strings and texts are kept for 3 ms each: half an hour for 60,000 strings in ten languages, nine minutes in two.
- The settings also have `email_status`: `on`, `unconfirmed` (nobody proved the address yet: signing in with a code or a password reset does) or `unavailable` (the instance sends none). Changing them takes a sign-in, not an app. What came while a project was `none` is not told later.
- An email is sent 20 seconds after the comment, by the request that wrote it, with all that came for the person meanwhile; the hourly job sends what was missed. When Cloudflare stops the Worker between taking the lines and sending them, that email is lost and the bell has it. None is ever sent twice.
- Limits a UTC day: 500 emails for the instance (`NOTIFICATION_EMAIL_DAILY_LIMIT`, 0 turns them off), 30 to a person, and 150 people told by email for whoever writes. Past them there is the bell.
- `/v1/notifications/unsubscribe?t=<secret>`: `GET` shows a page with a button, as programs that check links open them; `POST` turns both emails off.
- The link to a string is `/#/p/{slug}/translations?q=<key>&open=<namespace>&langs=<tag>&thread=<id>`.
- The worst that somebody can do with names: only people who accepted an invite into a project with them hear of it. One account reaches at most 150 of them a day by email, and nobody gets more than 30. Several accounts together can use up the instance's 500 emails for the day; the bell goes on. Sign-in codes and reset links have limits of their own, but Cloudflare counts all email of its account against one daily quota, which it does not publish and which is small for a new account. Where it is below 100 + 200 + 500, comments could use up what the codes need, so the instance has to set `NOTIFICATION_EMAIL_DAILY_LIMIT` lower.

## Also in this release

- A file name that ends in a word such as `id` or `it` is taken for that language (issue 64).
- `locodeck push --lang en` without `--file` passes over `--lang` for JSON and pushes every file. It should push that language's alone.
- An import takes `max_length` where the format carries it: `maxwidth` with `size-unit="char"` in XLIFF 1.2, the size restriction module in XLIFF 2.0. An export writes it back.
- Emails about comments: at most 500 a day stays. Cloudflare allowed this account 1,000 a day on 2026-12-24 (`GET /accounts/{id}/email/sending/limits`), and reset links and login codes take at most 300 of them. Look again before the release.
- Only the owner of a project can name somebody by their email, and a project key names nobody: a match would tell what they may not know.

## Record

Merged as https://github.com/dan-tech-academy/locodeck/pull/71, deployed as Worker version `4cb07358` on 2026-12-25, 03:33 UTC. The database was exported before `0021`, and the counts of its rows were the same after it.

| Done means | What was seen |
|---|---|
| 1 | On the live site, in the API, the CLI, over MCP and in a browser on a computer and a phone: somebody was named, answered, and the thread was resolved. A key that can only read sees no comments |
| 2 | On the live site: the bell told of the name, the answer, the invite and the texts that wait. An email went out 20 seconds after the comment and was delivered. Who answers before that gets none |
| 3 | On the live site: 19 formats went out, in and out again unchanged. A YAML file kept its comment and its quotes, and a renamed key took its new name there |
| 4 | 1,369 tests passed on the commit that was merged. Four isolated reviews, whose findings are fixed. 23 kinds of answers of the live API agree with its OpenAPI document. A freshly installed CLI, MCP with 33 tools. 0.10.0 is the latest in the MCP Registry |

- A test address with a `+` in it, such as `hello+mate10@locodeck.app`, takes no email: Cloudflare answers `routing_unknown_address`. Ask with one that is routed.
- A key whose name ends in `_ordinal` can still read as an ordinal of i18next after a round trip.
