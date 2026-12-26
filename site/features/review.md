---
title: Translation review workflow for app strings
description: Review translations next to their source, approve them with one shortcut and see how much of each language a person has read. AI texts wait here too.
heading: Read it. Approve it. Next.
label: Review
summary: See what a person has read.
updated: 2026-12-26
next: /docs/review-and-qa, /features/qa-checks, /docs/teams
art: rows
---

A translation review workflow answers one question: has a person read this text? In locodeck every string is missing, waiting for review or approved, and AI translations wait in the same line as everything else.

## Work through a language

1. Open Strings and choose Review. Only texts that nobody approved are left.
2. Read the translation next to the source. What [the checks](/features/qa-checks) found stands with it.
3. Press Ctrl, Shift and Enter to approve, or ⌘, Shift and Enter on a Mac. The next one opens.

Fix a text in the same field first if it needs it; the shortcut saves and approves together.

## From a terminal

```text
$ locodeck review stop.next approve --lang ja
stop.next [ja] -> reviewed

$ locodeck stats
tag  translated  total_keys  percent  reviewed  machine
---  ----------  ----------  -------  --------  -------
en   3           3           100      0         0
fr   0           3           0        0         0
ja   3           3           100      1         0
```

An agent can approve as well, with `review_translation` over [MCP](/features/mcp-server). Decide whether you want that before you ask it to.

## What an approval holds

- Changing the text takes the approval away. Saving or pushing the same text again keeps it.
- History keeps the old text, the new text, the time and who did it: a person, an app, an API key or the AI.
- Pressing Approve once more takes an approval back.

## What it does not do

- It does not lock the text. Everyone who can translate that language can still edit it.
- It does not watch the source. When the English text changes, translations approved for the old one stay approved, so read them again.
- It does not hold back a `pull`. Files get every translation, approved or not, unless you ask for the approved ones.

## Questions

### Who can approve a translation?

The owner of the project, and members with the [right to review](/docs/teams#what-members-can-do) that language.

### Can I stop a release until everything is approved?

Yes, in your own script. `locodeck stats --json` gives `reviewed` and `total_keys` for every language, so compare the two before you ship. To ship only what is approved, pull with `--state reviewed`.

### Can translators see where a text appears?

Yes, if you add it. Attach a screenshot to a string, or write a note on it such as "button on the stop screen". AI translation reads both.

### Do I have to review my English texts?

No. Reviews are about the translations, and the Review list is for your other languages.
