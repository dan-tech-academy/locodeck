---
title: Comments on strings, mentions and notifications
description: Ask about a string in one language or as a whole, name the person who knows, and close the thread. What the bell shows, which emails come and how to stop them.
heading: Ask whoever knows.
label: Comments
summary: Ask about a string, name people, get told.
updated: 2026-12-24
next: /docs/review-and-qa, /docs/teams, /docs/webhooks
---

Write a comment on a string when its key does not say enough. Name somebody in it, and they hear of it in the app and by email. Everyone who can open the project reads the question and the answer.

## Ask, answer, close

A comment begins a thread, about a string in one language or about the string as a whole. Others answer in it. A thread is open until somebody closes it, and an answer opens it again.

In the dashboard, open a string to read and write its comments. In a terminal:

```bash
# about one language, and about the string as a whole
locodeck comment home.title "@Ana, is this a heading?" --lang vi
locodeck comment home.title "It stands above the map."

# what is open, in the project or on one string
locodeck comments
locodeck comments home.title

# answer and close, with the ID that comments shows
locodeck comment --reply <id> "Yes, the only one on the page."
locodeck comment --resolve <id>
```

The [REST API](/docs/rest-api#comments-and-notifications) does the same, and an agent uses `list_comments`, `add_comment` and `resolve_comment` of the [MCP server](/docs/mcp#the-tools).

| What | Who can |
|---|---|
| Read, ask, answer | Everyone who can open the project |
| Change a comment | Whoever wrote it |
| Delete a comment | Whoever wrote it, and whoever can manage the project |
| Close a thread or open it again | Whoever began it, and whoever can translate its language. For the base language and for a string as a whole, whoever can edit. |

- A comment is plain text, up to 5,000 characters. A thread takes 100 answers.
- When you delete the first comment of a thread, its answers stay.
- Comments go to [the trash](/docs/bulk-actions#the-trash) with their string and come back with it.

## Name somebody

Write `@` and the name of somebody in the project, such as `@Ana`. Only the owner of the project can write an email address instead, because members do not see each other's.

A name that nobody in the project has stays plain text. The CLI, the API and an agent then say which names reached nobody. When two people share a name, `locodeck comment` lists their IDs, and `--mention` says who is meant:

```bash
locodeck comment --edit <id> "@Sam, where is this?" --mention <user id>
```

Somebody who has left the project is shown as Former member.

A project API key can comment too, but it names nobody and sees people as `@someone`. A key that can only read sees no comments, because it may stand in a public page.

## Find what is open

```bash
locodeck keys --comments
locodeck qa --lang vi --comments
locodeck bulk tag question --comments
```

Each looks only at strings with an open thread. With `--lang`, that is a thread about this language, about the base language or about the string as a whole. In the API, `comments=open` does it in the lists, the checks and the exports, and `"comments": "open"` in the filter of a [bulk action](/docs/bulk-actions#change-many-strings).

## What you hear of

The bell in the dashboard and `locodeck inbox` show what is new in all your projects:

| What | When |
|---|---|
| A comment that names you | Always |
| An answer | You wrote in the thread |
| A new thread | You own the project, or you wrote or approved that text last |
| Texts to translate or to approve | Some wait in the languages you work in. One line counts them all. |
| An invite | Somebody invites you to a project |

You hear nothing of what you did yourself. What is about comments goes after 90 days.

A line is read when you open it, when its comment is on your screen in the dashboard, or when you answer in the thread.

```bash
locodeck inbox
locodeck inbox read --all
```

`--all` marks what `locodeck inbox` showed you last, and the button in the dashboard marks what its list shows. A comment that came after that stays unread.

## Emails

When a comment names you or answers you, you also get an email with its text and a link to the string. It comes about 20 seconds later. What else comes in that time is in the same email, and what you have read by then is not.

- Emails go only to an address that is proven to be yours. Log in with [a code by email](/docs/teams#a-code-by-email) once, or set a password with a reset link.
- You get at most 30 a day. After that, look at the bell.
- An instance that sends no email has the bell alone.

To stop them, use the link at the end of any of these emails. It needs no sign-in. Or change your notification settings: one kind of email, both, or everything about the comments of one project, at the bell too. With the API and a personal token:

```bash
curl -X PATCH https://locodeck.app/v1/notifications/settings \
  -H "Authorization: Bearer ldk_pat_..." \
  -H "Content-Type: application/json" \
  -d '{"email": {"reply": false}, "projects": {"old-app": "none"}}'
```
