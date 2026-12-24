---
title: Review translations and run QA checks on strings
description: Approve translations one by one or many at once, see who changed what, and catch a lost placeholder before it ships. States, history and nine checks.
heading: Read it once. Approve it. Done.
label: Review and QA
summary: Approve texts and catch broken ones.
updated: 2026-12-24
next: /features/review, /features/qa-checks, /docs/ai-translation
---

Open Strings, choose Review and press Approve on each text that is right. A text goes from untranslated to translated to reviewed, and the QA checks point out the ones where something got lost on the way.

## States

| State | On Strings | What it means |
|---|---|---|
| `untranslated` | Missing | There is no text |
| `translated` | Review | There is a text and nobody has approved it. AI translations start here, with a mark of their own. |
| `reviewed` | Done | Someone approved it |

A reviewed text that changes goes back to `translated`, and a text saved without a change keeps its state. An empty text cannot be approved.

## Work on Strings

Strings is a grid with one row for each key and one column for each language.

- The filters All, Missing, Review and Done choose what you see, and Search looks in keys and texts.
- Languages shown chooses the columns.
- Press the namespace of a string to see only that namespace.
- The menu of a row copies the key, edits its name and note, holds its pictures and deletes it. A deleted string goes to [the trash](/docs/bulk-actions#the-trash).
- The boxes choose rows, to [approve or change many strings](/docs/bulk-actions#change-many-strings) at once.

Open a text to edit it. The placeholders it has to keep are buttons, and so are the words of [the glossary](/docs/glossary) that its base text holds. Fill asks AI, and what you typed is saved when you leave. Approve marks it as reviewed, and pressing it again takes that back.

| Keys | What they do |
|---|---|
| Arrows, Home, End | Move in the grid |
| Page Up, Page Down | Move 10 rows |
| F2 | Open a text |
| Ctrl + Enter, on a Mac Cmd + Enter | Save |
| Ctrl + Shift + Enter, on a Mac Cmd + Shift + Enter | Save and approve |
| Escape | Close |

Approving takes the [right to review](/docs/teams#what-members-can-do) the language. Whoever can only translate leaves a text under Review.

From elsewhere, use `locodeck review home.title approve --lang vi` in [the CLI](/docs/cli), the `review_translation` tool of the [MCP server](/docs/mcp), or `POST /v1/projects/:slug/translations/review` with `{key, language, action}`. The action is `approve` or `reject`. Reject puts a text back to `translated`.

The project's page and `locodeck stats` count how many texts of each language are translated, reviewed and from AI.

## History

Each text keeps its history. Press History in an open text to see the last 50 changes, each with the old and the new text, the time and who made it: a person, AI, an API key or a connected app. An approval is an entry too.

The names of people show only to someone who is signed in. An API key sees that a person made the change, without the name.

## Screenshots

A picture of the screen tells a translator more than a key does. Choose Pictures in the menu of a row to add some, or run `locodeck shot home.title --file home.png`. A picture is PNG, JPEG, WebP or GIF, up to 5 MB, and only people with access to the project can open it.

## QA checks

The checks compare each translation with the text of the base language. The project's page counts what they found, and Strings shows it on the text itself.

| Check | What it finds |
|---|---|
| `missing_placeholder` | A placeholder of the base text is gone, such as `{name}`, `%s` or `%1$d`. Those inside the forms of a plural count too. |
| `extra_placeholder` | A placeholder the base text does not have |
| `malformed_text` | Braces, a plural or a `select` that no app can read. It says what is wrong. |
| `missing_plural_form` | A plural form the language needs is not there, such as `few` in Polish |
| `unknown_plural_form` | A plural form no language has, such as `eins` for `one` |
| `brace_mismatch` | Braces that do not match those of the base text |
| `trailing_space_mismatch` | A space at the end of one text and not of the other |
| `length_outlier` | A text longer than 5 times the base text plus 40 characters |
| `empty_target` | No translation yet |

The forms are those the language uses for the whole numbers from 0 to 200, so French is not asked for `many`, which is for millions. A form is not missing when each of its numbers has a text of its own, as `=1` can be all there is to the English `one`. The checks look at `plural` and at `selectordinal`, which has forms of its own.

In a terminal, `locodeck qa --lang vi` checks every key and prints those with issues. With the API, `GET /v1/projects/:slug/qa?language=vi` lists them, and `missing=0` leaves out keys without a translation. An agent uses the `run_qa` tool. The base language has nothing to be compared with, so it cannot be checked.

No check looks at [the glossary](/docs/glossary): a translation that uses other words than yours is not reported.

The checks warn and stop nothing. What is refused at once, however it comes in, is a text with braces that do not balance, or a plural, a `selectordinal` or a `select` without `other`.
