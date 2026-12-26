---
title: Review translations and run QA checks on strings
description: Approve translations one by one or many at once, see who changed what, and catch a lost placeholder before it ships. States, history and every check.
heading: Read it once. Approve it. Done.
label: Review and QA
summary: Approve texts and catch broken ones.
updated: 2026-12-26
next: /features/qa-checks, /docs/translation-memory, /docs/ai-translation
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

- The filters All, Missing, Review, Done and To fix choose what you see, and Search looks in keys and texts.
- Languages shown chooses the columns.
- Press the namespace of a string to see only that namespace.
- The menu of a row copies the key, edits its name, note and limit, holds its pictures and deletes it. A deleted string goes to [the trash](/docs/bulk-actions#the-trash).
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

## Ask about a text

When the key does not say enough, write [a comment](/docs/comments) on the string and name whoever knows. They get an email, and the thread stays with the string until somebody closes it. `locodeck qa --comments` checks only the strings with an open thread.

## History

Each text keeps its history. Press History in an open text to see the last 50 changes, each with the old and the new text, the time and who made it: a person, AI, [the memory](/docs/translation-memory), an API key or a connected app. An approval is an entry too. A text of AI also names its model and says [what was read for it](/docs/ai-translation#what-ai-reads), such as two pictures and the note of the language.

The names of people show only to someone who is signed in. An API key sees that a person made the change, without the name.

## Screenshots

A picture of the screen tells a translator more than a key does, and [AI looks at it too](/docs/ai-translation#what-ai-reads). Choose Pictures in the menu of a row to add some, or run `locodeck shot home.title --file home.png`. A picture is PNG, JPEG, WebP or GIF, up to 5 MB, and only people with access to the project can open it.

## QA checks

The checks compare each translation with the text of the base language, and look at the base texts too. An error breaks the app or loses a part of the text. A warning is worth a look.

| Error | What it finds |
|---|---|
| `missing_placeholder`, `extra_placeholder` | A placeholder of the base text is gone, such as `{name}`, `%s` or `%1$d`, or there is one that the base text does not have. It looks into every form of a plural and names the one with the mistake. |
| `malformed_text`, `brace_mismatch` | Braces, a plural or a `select` that no app can read, or braces that do not match those of the base text |
| `missing_plural_form` | A plural form the language needs is not there, such as `few` in Polish |
| `unknown_plural_form` | A plural form no language has, such as `eins` for `one` |
| `missing_tag`, `extra_tag` | A tag such as `<b>…</b>`, or an inline element of [XLIFF](/formats/xliff), is gone or was added |
| `broken_tag` | A tag that is not closed, not opened, or closed in the wrong order |
| `too_long` | More characters than the [limit of the string](#a-limit-for-a-string) |

| Warning | What it finds |
|---|---|
| `empty_target` | No translation yet |
| `trailing_space_mismatch`, `space_mismatch` | A space at the end of only one text, spaces at the start, two in a row, or one that breaks a line where the base text has one that does not |
| `untrimmed` | A base text that starts or ends with a space or a line break |
| `line_mismatch` | Line breaks missing or too many |
| `case_mismatch` | A small first letter where the base text has a capital, or the other way round |
| `missing_number` | A number of the base text is not there. `1,000.5` and `1.000,5` are the same number. |
| `punctuation_mismatch` | Another mark at the end, by the rules of the language: `？` is right in Japanese |
| `bracket_mismatch`, `unbalanced_brackets` | Brackets that the base text does not have or that are gone, and one that is not closed |
| `symbol_mismatch` | A `%`, a currency, `©`, an arrow or an emoji |
| `link_mismatch` | A web address or an email address |
| `repeated_word` | The same word twice, as in "the the" |
| `length_outlier` | A text longer than 5 times the base text plus 40 characters |
| `glossary_term` | A word of [the glossary](/docs/glossary) whose translation is not used |
| `spelling`, `grammar` | What AI found when you [asked it to read the texts](#let-ai-read-for-spelling-and-grammar) |

Plural forms are those the language uses for the whole numbers from 0 to 200, so French is not asked for `many`, which is for millions. A form is not missing when each of its numbers has a text of its own, as `=1` can be all there is to the English `one`. The checks look at `plural` and at `selectordinal`, which has forms of its own.

### See what they find

In the dashboard, Checks lists the findings of a project by kind, To fix on Strings lists the texts they are in, and an open string shows its own under each text. Findings in base texts are listed for whoever can edit those. In a terminal, `locodeck qa` checks every string in every language:

```text
$ locodeck qa
title [vi]
  warning space_mismatch: There are 2 spaces in a row
wait [vi]
  error missing_placeholder: {min} is missing
1 error and 1 warning in en, ja and vi. 1 has one right answer: `locodeck qa --fix` puts it right
```

`--lang vi,ja` and `--tag release-2` look at a part. With the API, `GET /v1/projects/:slug/qa?language=vi` lists the findings of a language. An agent uses the `run_qa` tool.

Nothing here stops a save, a push or a pull. What is refused at once, however it comes in, is a text with braces that do not balance, or a plural, a `selectordinal` or a `select` without `other`.

### Stop a build

`locodeck qa` ends with exit code 1 when it found an error, so a pipeline that runs it stops. Warnings let it pass.

```bash
# in CI: errors stop the build
locodeck qa

# warnings too, or nothing at all
locodeck qa --fail-on warning
locodeck qa --fail-on never
```

### Fix what has one right answer

Some findings have only one, such as two spaces in a row or a tag that is not closed. Press Fix, or let the CLI do all of them:

```bash
locodeck qa --fix
locodeck qa --fix --code space_mismatch --lang vi
```

It says which texts it changed, and `locodeck undo` takes all of it back within 24 hours. What only people can know has no fix: another link may be the right one for a language, and a title may do without the question mark of the base text. A text that was approved goes back to Review when a fix changes it. Fixing a translation takes the right to translate, and a base text the right to edit.

### Ignore a finding

A finding that is no mistake can go out of sight, for everybody in the project:

```bash
locodeck qa ignore wait --lang vi --code missing_placeholder
locodeck qa ignore wait --lang vi --code missing_placeholder --undo
```

It stays ignored when the text changes and the check says the same again. `locodeck qa --ignored` lists the ignored ones too.

### Choose what matters

Each check is an error, a warning or off. Set it for the project, and for one language where that differs. In Settings that is under Checks, and in a terminal:

```bash
locodeck settings --checks glossary_term=error,missing_number=off
locodeck settings --checks case_mismatch=off --lang vi

# back to what it is without a choice
locodeck settings --checks glossary_term=default
```

This takes the right to manage the project. `locodeck settings` shows what each check is now.

### A limit for a string

A button has room for a few words. Give a string the most characters a text may have, and `too_long` finds every text that has more. Choose Edit in the menu of its row, set `max_length` in the [REST API](/docs/rest-api#keys-and-translations), or let an agent do it with `update_key`.

## Let AI read for spelling and grammar

No rule finds a wrong word, so AI can read the texts of a language. It reads them when you ask and not by itself, for [one AI credit](/docs/plans-and-limits#ai-credits) per word of the text:

```bash
locodeck qa --lang vi --spelling
```

```text
this will read 45 texts in vi with AI, for 134 AI credits
```

It asks before it begins. In a script, add `--yes`. What it finds stands with the other findings until the text changes, and a text that was read once is not read again before that. In the dashboard, press Proofread under Checks.

It misses mistakes, more in some languages than in others. In a trial with mistakes planted on purpose, it found:

| Language | Found |
|---|---|
| German | 79 of 84 |
| French | 22 of 24 |
| Japanese | 74 of 84 |
| Korean | 31 of 36 |
| Polish | 68 of 84 |
| Spanish | 19 of 24 |
| Chinese | 27 of 36 |
| Vietnamese | 54 of 84 |

Of 100 correct texts that open source projects ship, it reported 0 to 2, depending on the language. So a finding is worth a look, and a text without one can still have a mistake. It does not say whether a translation means the same as the base text. That is for [review](#work-on-strings).
