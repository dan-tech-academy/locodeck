---
title: Bulk edit translations with tags, undo and a trash
description: Approve, fill, copy, clear, tag, move or delete many strings at once. Take it back for 24 hours, and bring deleted strings back for 30 days.
heading: Many strings. One move.
label: Tags and bulk actions
summary: Change many strings at once, and take it back.
updated: 2026-12-24
next: /docs/review-and-qa, /docs/cli, /docs/teams
---

Choose strings by name, by tag or by any filter, and change them all in one go. You can take an action back for 24 hours, and a deleted string stays in the trash for 30 days with everything it had.

## Tags

A tag puts strings into a group, whatever namespace they are in: those of a release, a screen or a platform. On Strings, the tags stand under each key, and pressing one shows only its strings.

```bash
# tag the strings that this push creates
locodeck push --tag release-2

# all tags, a new name for one, and one taken off every string
locodeck tags
locodeck tags rename release-2 release-2.1
locodeck tags rm old

# the approved Vietnamese texts of one release, as a file
locodeck pull --lang vi --tag release-2.1 --state reviewed
```

> A pull with `--tag` or `--state` writes JSON, CSV, PO and XLIFF files that hold only what fits. With `--state`, the file of your base language is left alone unless `--lang` names it. With `--tag`, it is written like the others.

Lists, exports and bulk actions take the same filter, on Strings, in the CLI, in the API and from an agent:

| Filter | Strings it finds |
|---|---|
| `ios` | Those with the tag `ios` |
| `ios,android` | Those with at least one of the two |
| `release-*` | Those with any tag that starts with `release-` |
| `ios,-old` | Those with the tag `ios` and without the tag `old` |
| `-*` | Those without a tag |

A tag has up to 60 characters, without a comma or an asterisk, and does not start with a hyphen. `iOS` and `ios` are the same tag. A string has room for 20 tags, and a project for 500.

In a terminal, write a filter that starts with a hyphen as `--tag=-old`.

## Change many strings

On Strings, press the box in a row. A press with Shift takes every row in between, and the box on top takes all rows on the page and then everything the filter finds. The bar at the bottom says how many there are and what you can do with them.

In a terminal, count first and then do it:

```bash
locodeck bulk approve --lang vi --tag release-2.1 --dry-run
locodeck bulk approve --lang vi --tag release-2.1
```

```text
approved 3 texts in 3 of 4 strings
to undo it within 24 hours: locodeck undo be76f075-0fab-449d-ba0f-9fa8cccf4393
```

| Action | What it does | Takes the right to |
|---|---|---|
| `approve --lang vi` | Marks translated texts as reviewed | review |
| `unapprove --lang vi` | Marks reviewed texts as translated | review |
| `copy en --lang de` | Copies the texts of one language into others, over the ones that are there. `--only-missing` keeps those. | translate |
| `fill --lang vi,ja` | Writes missing texts from [the memory](/docs/translation-memory), and with AI for [credits](/docs/ai-translation#what-it-costs) | translate |
| `clear --lang vi` | Empties texts | translate |
| `fix --code space_mismatch --lang vi` | Puts right what [these checks](/docs/review-and-qa#fix-what-has-one-right-answer) find, where there is one right answer | translate |
| `tag ios,release-2` | Adds tags | edit |
| `untag release-*` | Takes tags off | edit |
| `move checkout` | Moves strings to a namespace | edit |
| `delete` | Moves strings to the trash | edit |

The languages of a person's [right](/docs/teams#what-members-can-do) hold here too, and the base language takes the right to edit.

Say which strings with `--keys home.title,home.start`, with `--all`, or with any of these together:

| Flag | Strings it finds |
|---|---|
| `--namespace checkout` | Those of one namespace |
| `--tag release-*` | Those that a tag filter finds |
| `--state translated` | Those with a text in this state, or in one of several with commas between |
| `--missing` | Those without a text |
| `--search pay` | Those with this in the key or a text |

`--state`, `--missing` and `--search` look at the languages of `--lang`, or at all without it. `tag`, `untag`, `move` and `delete` change whole strings, in every language, so they take `--lang` only together with one of these three. In a linked folder, a filter stays in the namespace of the folder, and `--all` takes the whole project.

- An empty value, such as `--tag ""`, is an error. It never means every string.
- `clear`, `move`, `delete` and a `copy` without `--only-missing` ask before they change what a filter found. In a script, add `--yes`.
- When you name strings with `--keys` and one of them is not there, these four change nothing and say which one it is.
- Write a comma inside a name as `\,`, such as `--keys "Save\, then close"`.
- A string that an action cannot be done on is passed over and named, such as one whose name is taken in the other namespace.
- An agent does the same with the `bulk_update` tool of the [MCP server](/docs/mcp#the-tools), and a program with [the REST API](/docs/rest-api#many-strings-at-once).

## Take it back

Press Undo in the message that follows an action, or run:

```bash
locodeck undo
```

This takes back your last action in the project that still stands. To choose another one, add the ID that its last line showed.

- It works for 24 hours, for whoever did the action and for people who can manage the project.
- A text that somebody changed since stays as it is, and the answer says how many those are.
- It covers bulk actions, AI translation started by hand and every deleted string, also those that `push --prune` deleted.
- It goes on past the [daily limit of changes](/docs/plans-and-limits#what-happens-at-a-rate-limit), up to twice of it, and what does not fit into one day goes on the next. A deleted string stays in the trash for 30 days either way.
- It does not cover a renamed tag, an import or a text you typed. A text has its [history](/docs/review-and-qa#history).

## The trash

A deleted string goes to the trash with its texts, history, tags and pictures, whoever deleted it: a person, `push --prune` or an agent. After 30 days, it is deleted for good.

On Strings, the bin at the top opens it, and Restore brings a string back. In a terminal:

```bash
locodeck trash
locodeck trash restore home.start

# under another name
locodeck trash restore home.start --as home.begin
```

- When another string has the name by now, the old one comes back as `home.start_2`.
- Strings in the trash are in no export and do not count toward the [words of your plan](/docs/plans-and-limits#how-words-are-counted). They count again once they are back.
- Everyone in the project sees the trash. An API key that can only read does not, because it may stand in a [public page](/docs/in-context-editing#choose-the-right-key).
- Restoring takes the right to edit, and emptying it before the 30 days are over the right to manage.

> Deleting a language or a project does not go through the trash. It cannot be undone.
