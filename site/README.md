# The public pages

Every page of the hosted site that is mostly text is one Markdown file here. The Worker turns it into the
page, its `.md` version for AI readers, its line in `llms.txt` and `sitemap.xml`, its structured data and
the title on its share image, so all of them say the same.

| Folder | Address | What a page answers |
|---|---|---|
| `docs/` | `/docs/<name>` | How do I do this with locodeck? |
| `formats/` | `/formats/<name>` | What does locodeck do with my kind of file? |
| `features/` | `/features/<name>` | What does this part of locodeck do for me? |
| `compare/` | `/compare/<name>` | Should I pick locodeck or this other product? |
| `blog/` | `/blog/<name>` | How do I solve this problem, whatever tool I use? |

`index.md` in each folder is the page that lists the others.

## The top of a file

```
---
title: Translate Android strings.xml with AI
description: Push strings.xml, fill in the gaps with AI and pull every language back. Plurals, arrays and comments stay as they are.
heading: strings.xml, in every language.
label: Android strings.xml
summary: Plurals, arrays and comments stay put.
updated: 2026-12-23
next: /docs/mobile-files, /features/cli, /blog/android-plurals-strings-xml
---
```

- `title`: what a search result shows, 25 to 60 characters, without the name of the site. The words people search for come first.
- `description`: 110 to 160 characters, the answer in short and not a teaser.
- `heading`: the H1 on the page. Short, plain, and it may be playful.
- `label`: the name in menus, cards and breadcrumbs, at most 28 characters.
- `summary`: one line on a card, at most 60 characters.
- `updated`: the day the content last changed, as YYYY-MM-DD.
- `next`: two or three addresses of pages here that a reader wants after this one. Not in an `index.md`.
- `compare/` pages also have `rival: Tolgee` and `checked: 2026-12-23`, the day every fact about the rival was read at its source.
- `blog/` pages also have `published: 2026-12-23`.
- `features/` pages also have `art:`, the picture beside the heading: `terminal`, `agent`, `rows`, `fill`, `catch`, `edit` or `code`. With `code` it is the first code block of the page.

A value stands on one line, without quotes.

## The body

The first paragraph answers the question of the page in one to three sentences, so that a person or an AI can stop
reading there. It is the lead. Then come sections, each with a `##` heading.

Allowed: paragraphs, `##` and `###` headings, `-` and `1.` lists of one level, fenced code with its language named, tables,
`inline code`, links, and a `>` paragraph for a warning the reader must not miss. Nothing else: no HTML, images, bold,
italics, nested lists or `#` headings. The tests refuse them.

- Links to pages here start with a slash: `[the CLI](/docs/cli)`, with `#` and the slug of a heading to point at a section. Sign up is `/#/signup`.
- Write addresses of the hosted instance out: `https://locodeck.app/mcp`.
- What only the instance knows comes from its settings, and is never written here: `{{SITE_CONTACT}}` is the address for help and `{{SITE_STATUS_URL}}` the status page, both as links. Text between `{{#SITE_CONTACT}}` and `{{/SITE_CONTACT}}` shows only where the setting is there, and between `{{^SITE_CONTACT}}` and `{{/SITE_CONTACT}}` only where it is not. Always write both. `docs/support.md` does.
- `formats/` pages start with one code block right after the lead: a short sample of the file, at most nine lines of at most 46 characters.
- `formats/`, `features/` and `compare/` pages end with `## Questions`, three to five `###` questions as a person would type them, each answered in one or two sentences that make sense alone.
- `compare/` pages have `## Pick locodeck for` and `## Pick <rival> for`, each one list of three to five short lines, then one table with the columns empty, locodeck and the rival, then `## Sources` with a list of links before the questions.

## How it reads

- English. Short sentences, plain words, you and your. Say what happens, not how good it is.
- No over-explaining: when a sample or a command shows it, do not say it again in words.
- No em dashes, no exclamation marks, no words such as seamless, powerful, effortless, robust, unlock or supercharge.
- The name is written locodeck, in lower case, also at the start of a sentence.
- Every claim about locodeck is true of the code in this repository. Every claim about another product has its source on the page.
- Numbers, limits and prices as they are: Free 20,000 words, Plus $9 and Pro $29 a month for one person.
