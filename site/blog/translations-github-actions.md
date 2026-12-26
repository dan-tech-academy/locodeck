---
title: Keep translations in sync with GitHub Actions
description: A naive push and pull overwrites a translator's fix and brings deleted keys back. Give each side one thing to own, with a workflow you can copy as it is.
heading: Two robots, and nobody's work lost.
label: Sync with GitHub Actions
summary: Push and pull without losing anyone's work.
published: 2026-12-23
updated: 2026-12-26
next: /docs/github-actions, /docs/cli, /features/github-actions
---

Give each side one thing to own: the repository owns the source texts and the list of keys, and the translation tool owns the translations. A job that only pushes and pulls ignores that and loses work in two ways, and three commands in the right order avoid both.

## Two ways a push and a pull lose work

Take a repository with `locales/en.json` and `locales/vi.json`, and a job that does the obvious thing on every change:

```bash
locodeck push
locodeck pull
```

The commands are locodeck's, but any tool that uploads and downloads files can do this to you.

### A translator's fix is overwritten

1. A translator changes "Tìm xe" to "Tìm xe buýt" in the tool.
2. `vi.json` in the repository still says "Tìm xe".
3. A developer changes something else, and the job uploads every file.

```text
en: 3 entries, 1 new keys, 1 inserted, 1 updated, 1 unchanged
vi: 3 entries, 0 new keys, 0 inserted, 1 updated, 2 unchanged
```

That "1 updated" in the second line is the translator's fix, gone. Nothing failed, so nobody looks.

Pulling first does not help. The download then replaces the developer's new English text with the old one from the tool.

### A deleted key comes back

1. A developer deletes `old_banner` from `en.json`, because no code uses it.
2. The upload sends the keys that are there. It says nothing about the one that is not.
3. The download writes every key the tool has, so `old_banner` is back in both files.

Delete it again and it comes back again. After a year, translators work on texts that nobody can see.

## One owner for each thing

| What | Owner | What the job does |
|---|---|---|
| Source texts | the repository | overwrites them in the tool |
| List of keys | the source file on `main` | deletes every other key from the tool |
| Translations | the tool | uploads only those it lacks, then downloads all |

Look for these options in whatever tool you use. In the Tolgee CLI, for example, [push](https://docs.tolgee.io/tolgee-cli/push-pull-strings) has `--force-mode KEEP` and `--remove-other-keys`.

## The workflow

This is the whole file for locodeck. It runs when strings change on `main`, and every weekday morning for the translations.

```yaml
# .github/workflows/translations.yml
name: Translations

on:
  push:
    branches: [main]
    paths: ["locales/**"]
  schedule:
    - cron: "23 5 * * 1-5"
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write

# one run at a time
concurrency: translations

env:
  LOCODECK_BASE_URL: https://locodeck.app
  LOCODECK_PROJECT: my-app
  LOCODECK_API_KEY: ${{ secrets.LOCODECK_API_KEY }}

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          # the newest files, also when an old run is started again
          ref: main

      - name: Install the CLI
        run: |
          curl -fsSL "$LOCODECK_BASE_URL/install.sh" | sh
          echo "$HOME/.local/bin" >> "$GITHUB_PATH"

      - name: Sync
        run: |
          locodeck push --file locales/en.json
          locodeck push --missing --prune
          locodeck pull

      - name: Open a pull request
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          git add locales
          if git diff --cached --quiet; then exit 0; fi
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git commit --message "Update translations"
          git push --force origin HEAD:refs/heads/locodeck-translations
          if [ -z "$(gh pr list --head locodeck-translations --state open --json isCrossRepository --jq '.[] | select(.isCrossRepository | not)')" ]; then
            gh pr create --base main --head locodeck-translations --title "Update translations" --body "Translations from locodeck."
          fi
```

## What the three commands do

1. `push --file locales/en.json` sends the English file and overwrites. The repository owns those texts.
2. `push --missing --prune` sends every file, but writes a text only where the project has none. Then it deletes the keys that `en.json` does not have.
3. `pull` writes every language back. The fix is in the files now, and the deleted key is not.

For the same two changes as above, the second command prints:

```text
en: 3 entries, 0 new keys, 0 inserted, 0 updated, 3 unchanged, 0 kept
vi: 3 entries, 0 new keys, 0 inserted, 0 updated, 2 unchanged, 1 kept
deleted 1 key not in en:
  old_banner
```

"1 kept" is the translator's fix.

Look before the first real run. This prints the same report, with the name of every key it would delete, and changes nothing:

```bash
locodeck push --missing --prune --dry-run
```

When more than half of the keys would go, `--prune` stops with an error. A wrong path or an empty file cannot wipe a project that way.

> A deleted key goes to the trash for 30 days, with its translations, history and screenshots. That includes a key someone added in the dashboard, or pushed from a branch that is not merged. Leave out `--prune` if you work that way.

## Set it up

1. Create an API key that can read and write in the project's settings, and add it to the repository as the secret `LOCODECK_API_KEY`.
2. In the repository's settings, under Actions, General, turn on ["Allow GitHub Actions to create and approve pull requests"](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository). New personal repositories have it off.
3. Save the workflow with your project, branch and folder, and start it once from the Actions tab.

The first pull request shows every text that differs between the project and your files. Read that one with care. The next ones show only what changed since.

Then try both losses yourself. Change one translation in the dashboard, delete one key from `en.json` on `main`, and wait for the run. The pull request should bring the new translation, and remove the key from the other languages.

For Android, iOS and Flutter files, the first command becomes `locodeck push --lang en`. [The docs](/docs/github-actions#for-a-phone-app) have the other two changes.

## What it leaves to you

- A changed English text keeps its old translations, also reviewed ones. When the meaning changes, use a new key, so every language shows up as missing.
- Your checks do not start by themselves on the pull request. GitHub [holds them](https://docs.github.com/en/actions/concepts/security/github_token) until someone selects "Approve workflows to run", because the pull request comes from a workflow.
- Nothing here translates. New keys arrive empty in the other languages until a person, [a model](/docs/ai-translation) or an agent fills them.

## When you need none of this

If translators send pull requests, or an agent edits the files in the repository, the files are the only copy and there is nothing to sync. Check in CI that every language has the same keys, and stop there:

```bash
keys() { jq -r 'paths(scalars) | join(".")' "$1" | sort; }
for file in locales/*.json; do
  diff <(keys locales/en.json) <(keys "$file") || exit 1
done
```
