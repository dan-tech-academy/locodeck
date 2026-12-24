---
title: Translate your app: first project, first languages
description: Create a project, drop in your base language file, press Fill and pull every language back. What to click, what to type and what the words mean.
heading: Your first languages, today.
label: Quick start
summary: From a file of strings to every language.
updated: 2026-12-24
next: /docs/agent-setup, /docs/cli, /docs/ai-translation
---

Create a project on [locodeck.app](https://locodeck.app), drop the file with your app's texts on Files and press Fill on each language. AI translates what is missing, you correct it on Strings, and the finished files come back with one command or one click.

## Make a project

1. [Create an account](/#/signup). It is free for up to 20,000 words.
2. Press New project and name your app.
3. Under Written in, choose the language your texts are written in, such as English. This is the base language, and everything is translated from it.
4. Under Learning, add the languages your app should get, such as Vietnamese and Japanese. You can add more at any time.

The project also gets an ID, such as `my-app`. The CLI and the API call the project by it. It has lower case letters, digits and hyphens, 64 at most, and no other project may have the same one.

## Bring your strings

A project without strings offers three ways to get them in.

- Drop a file: JSON, CSV, PO, XLIFF, or a file from an Android, iOS or Flutter app. Start with the base language. locodeck guesses the language from the file name and asks you to confirm it. A file may hold up to 2,000 strings. Split a bigger one, or send it with [`locodeck push`](/docs/cli#large-files).
- Ask your agent: copy one prompt into Claude Code, Cursor, Codex or another coding agent, and it pushes the files your repository already has. See [agent setup](/docs/agent-setup).
- Type one: write a key and its text on Strings.

From a terminal, `locodeck push` does the same for a whole folder. See [the CLI](/docs/cli).

## Fill the gaps

1. Open the project. Every language shows how far it is and how many strings it lacks.
2. Press Fill on a language. AI translates each missing string from the base language, and never touches a text that is there.
3. Open Strings and read what came out. The filter Review shows the translations nobody has approved yet.

[AI translation](/docs/ai-translation) explains what a run costs and what stops it. [Review and QA](/docs/review-and-qa) covers approving and the checks.

## Take the translations out

- On Files, choose a language and a format, and save the file.
- In a repository, run `locodeck pull`. See [the CLI](/docs/cli).
- Every weekday as a pull request, with [GitHub Actions](/docs/github-actions).
- Live on a web page, with the [in-context editing SDK](/docs/in-context-editing).

## The words used here

| Word | What it means |
|---|---|
| Project | The texts of one app. You can have as many projects as you like. |
| Base language | The language the texts are written in. Every other language is translated from it. |
| Key | The name of a string, such as `home.title`. Dots group keys in nested JSON files. |
| Namespace | A group of keys, such as `errors`. Keys without one are in `default`. The same key can exist in two namespaces. |
| Description | A note on a key that tells translators and AI where the text appears. |
| State | `untranslated`, `translated` or `reviewed`, for each key in each language. |

A text can hold placeholders, such as `{name}`, and plurals in ICU form, such as `{count, plural, one {# file} other {# files}}`. locodeck checks when you save that braces balance and that a plural or a `select` has an `other` form.

## Find your way around

- Strings: every key, with the languages you choose side by side.
- Files: put files in and take them out.
- Settings: name, what your app is, the [glossary](/docs/glossary), automatic translation, API keys, webhooks and people.
- Team: who works in which of your projects.
- Connect: AI agents, terminal, in-context editing, API, your tokens and the apps that are signed in.
- Plan: your plan, what you use, seats and credit packs.

Light and dark, ways to sign in and deleting the account are in the account menu.
