---
title: Localization CLI to push and pull translations
description: Push app strings from your repository and pull translations back with one small CLI. Dry runs, JSON output and no prompts, so scripts can use it.
heading: Init. Push. Pull.
label: CLI
summary: Your files, in sync from a terminal.
updated: 2026-12-24
next: /docs/cli, /docs/quick-start, /features/github-actions
art: terminal
---

The locodeck CLI pushes the strings in your repository to a project and pulls translations back into the files your app reads. It is one Node.js file without dependencies, and it never stops to ask a question.

## Start in a minute

```bash
curl -fsSL https://locodeck.app/install.sh | sh
locodeck login --project my-app --wait
locodeck init --project my-app
```

`login` prints a link and a code. You approve in the browser, and a key for that one project is saved on your machine.

## Then two words

```text
$ locodeck push
en: 3 entries, 3 new keys, 3 inserted, 0 updated, 0 unchanged

$ locodeck pull
wrote locales/en.json (104 bytes)
wrote locales/ja.json (95 bytes)
```

For another kind of file, tell `init` once: `--format i18next`, `yaml`, `po`, `xlsx`, `android-xml`, `xcstrings` or another of [nineteen](/docs/file-formats).

## Look before you push

- `push --dry-run` shows what would change and changes nothing.
- `push --missing` fills empty translations and overwrites none.
- `push --prune` deletes the keys your base file no longer has. If that is more than half of them, it also wants `--force`.

Pushing the same files twice reports everything as `unchanged`.

## The rest of the job

- `locodeck stats` shows how complete each language is.
- `locodeck qa` finds lost placeholders, tags and more in every language, and ends with 1 when there is an error.
- `locodeck translate --lang ja` fills gaps by machine. It uses your login, or a key with the `translate` scope, which the one from `login --project` does not have. The Fill button in the dashboard does the same.
- `locodeck review stop.next approve --lang ja` approves one string.
- `locodeck shot stop.next --file stop.png` pins a screenshot to a string, which AI translation looks at too.
- `locodeck memory import old.tmx` brings the [translation memory](/docs/translation-memory) of another tool.

Each takes `--json`. Exit codes are 0 for done, 1 for an error and 2 for a wrong command.

## Questions

### What do I need to run it?

Node.js 18 or newer on macOS, Linux or Windows. In PowerShell, install it with `irm https://locodeck.app/install.ps1 | iex`.

### Does push overwrite what translators wrote?

Yes, when your file has a different text for the same key. Pull first, or push with `--missing`, which keeps every translation in the project.

### How do I use it in CI?

Set `LOCODECK_API_KEY`, `LOCODECK_PROJECT` and `LOCODECK_BASE_URL`, and skip the login. [GitHub Actions](/features/github-actions) has a workflow ready to copy.

### Is there a size limit?

Not for a file. `push` sends one with more than 2,000 strings in parts and answers as for one. If it stops half-way, run it again: what is in stays.
