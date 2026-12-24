# 0.10.0: comments, notifications, every file format

Status: the core of the formats is written ([formats.md](formats.md)), the server of comments and notifications in progress. Part of [plan.md](plan.md).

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

## Also in this release

- A file name that ends in a word such as `id` or `it` is taken for that language (issue 64).
- `locodeck push --lang en` without `--file` passes over `--lang` for JSON and pushes every file. It should push that language's alone.
- An import takes `max_length` where the format carries it: `maxwidth` with `size-unit="char"` in XLIFF 1.2, the size restriction module in XLIFF 2.0. An export writes it back.
- Emails about comments: at most 500 a day stays. Cloudflare allowed this account 1,000 a day on 2026-12-24 (`GET /accounts/{id}/email/sending/limits`), and reset links and login codes take at most 300 of them. Look again before the release.
- Only the owner of a project can name somebody by their email, and a project key names nobody: a match would tell what they may not know.
