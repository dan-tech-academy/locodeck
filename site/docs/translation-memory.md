---
title: Translation memory: reuse approved texts, import TMX
description: A text you approved once fills the same string everywhere, without AI credits. See similar translations beside a string, and bring a TMX file from another tool.
heading: Translate it once.
label: Translation memory
summary: Reuse what was approved, and bring TMX files.
updated: 2026-12-24
next: /docs/ai-translation, /docs/review-and-qa, /docs/bulk-actions
---

The translation memory is every translation in the projects you own, plus what you import from other tools. When a new string has a base text that you translated and approved before, the approved translation fills it at once, without AI and without credits. There is nothing to set up.

## What fills by itself

An empty translation gets the approved translation of the same base text, in this project or in another one of yours that has the same base language. It arrives as `translated`, so it waits under Review, and its history says Memory.

- It fills when a base text is saved: in the dashboard, with `locodeck set`, by an agent, or in a batch over the API. Filling a language with AI looks in the memory first too, and AI translates what is left.
- It does not fill when you push or import files. Fill the languages after that.
- The base text has to be the same to the letter. For one that is only alike, you get a suggestion.
- When two approved translations of a text differ, nobody can tell which is right. Nothing is filled then. AI sees both, except for one short word, which can mean something else in another place.
- It fills every language that is empty, whoever saves the base text. A member who can edit only the base language sets it off too, as with [automatic translation](/docs/ai-translation).
- What it fills counts toward the [words of your plan](/docs/plans-and-limits#how-words-are-counted), like any other text.

`locodeck translate` says what came from it:

```text
vi: 2 translated (1 from the memory, without credits), 0 still missing
```

## Look beside a string

An open string in the dashboard shows up to 5 translations of the same text or one that is at least half alike, best first, each with how alike it is and where it comes from. Press one to take it. In a terminal:

```bash
locodeck memory "Save the changes" --lang vi
```

```text
 86%  Lưu thay đổi
      for "Save changes": settings.save (default) in my-app, approved, 2026-12-24
```

With the name of a string in place of a text, it looks for the base text of that string. It looks through texts that people wrote or approved. What AI wrote is there once somebody approved it. An agent has the `search_memory` tool, and a program `GET /v1/projects/:slug/memory`.

## Who sees what

You see matches from the projects that you can open. Someone on [your team](/docs/teams) sees those from the projects they are in, and a project API key only those of its project. Everyone who works in one of your projects gets the entries of your files too. An API key that can only read gets nothing from the memory, because it may stand in a public page.

> What fills by itself depends on who saves the base text. A text that you save can be filled from another project of yours, also from one that a member of this project cannot open. They then see that text, like any translation here, but not where it came from.

To keep the texts of a project to itself, open its settings and turn off that other projects get them, or run:

```bash
locodeck settings --shares-memory off
```

The project still uses its own texts and those that others share. To fill nothing by itself in a project, turn that off:

```bash
locodeck settings --memory-fill off
```

Filling is on for new projects. In a project from before version 0.9.0, it is on where automatic translation was on. Both settings take the right to manage the project.

## Bring a TMX file

TMX is the file that translation tools exchange memories in. Export one there, and import it here under Memory, or in a terminal:

```bash
locodeck memory import old.tmx
```

```text
old.tmx: 2 added, 0 replaced, 0 kept as they were
  1 left out: it has no translation
the memory has 2 entries from files
```

- Its entries count as approved. They fill empty translations in all of your projects.
- An entry that is there already stays. With `--replace`, the one from the file takes its place.
- A file can have up to 10,000 translations, and an account 50,000 entries. Split a larger file.
- When the file does not say which language it was translated from, add `--source en`.

The entries belong to your account and to no project. List, search and delete them under Memory, or in a terminal:

```bash
locodeck memory list --search bus --lang vi
locodeck memory delete <id>
```

## Take it with you

```bash
# the approved translations of your projects, and the entries from files
locodeck memory export --out memory.tmx

# one project, one language
locodeck memory export --project my-app --lang vi --out my-app.tmx
```

A project that keeps its texts to itself is not in the first file. You can export one that you own by its name.
