---
title: Sync translations with GitHub Actions, both ways
description: One workflow file. New strings on main go to your project, and finished translations come back every weekday as a pull request. No app to install.
heading: Strings out, translations in, every weekday.
label: GitHub Actions
summary: One workflow file, no app to install.
updated: 2026-12-26
next: /features/github-actions, /blog/translations-github-actions, /docs/cli
---

Add one workflow file and one secret to your repository. When strings change on `main`, the workflow sends them to your project, and every weekday it opens a pull request with the new translations.

## The workflow

Save this as `.github/workflows/translations.yml`:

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

## Set it up

1. In your project's settings on locodeck, make an API key that can read and write.
2. In the repository, open Settings, Secrets and variables, Actions, and add the key as the secret `LOCODECK_API_KEY`.
3. In the repository, open Settings, Actions, General. Under Workflow permissions, turn on "Allow GitHub Actions to create and approve pull requests".
4. Save the file with the ID of your project in `LOCODECK_PROJECT`. Change `main` and `locales` where your branch and folder have other names, and `en` if your base language is another one. On your own instance, change `LOCODECK_BASE_URL` too.
5. Start it once from the Actions tab.

## Who decides what

Each side decides one thing, so nobody's work is lost.

- English texts come from the repository. A text edited in locodeck is overwritten by the next run.
- Translations come from locodeck. One that locodeck lacks is taken from the repository. One that it has stays, and the pull request brings it to the files.
- Keys come from the English file on `main`. Any other key goes to [the trash](/docs/bulk-actions#the-trash) in locodeck, where it stays for 30 days.

> The last rule also deletes a key that someone added in the dashboard, or that was pushed from a branch that is not merged yet. Leave out `--prune` if you work that way.

If you edit English in locodeck instead, leave out the first `push`. Texts that are there then stay as they are in locodeck, and new ones still come in.

## For a phone app

This goes for every other format than JSON too, such as `rails-yaml` or `xlsx`.

1. Write `locodeck push --lang en` instead of the first `push`.
2. Add `--format`, such as `--format android-xml`, to every `push` and `pull`. You can skip this if a `.locodeck.json` in the repository names the format.
3. Put your files' folder in `paths` and in `git add`.

[Mobile files](/docs/mobile-files) and [the CLI](/docs/cli#where-the-files-are) show the formats and their folders.

## Good to know

- `pull` changes only the translations that differ, so the pull request shows those and nothing else. Your files keep their order and comments.
- GitHub holds back the workflows of a pull request that another workflow opened. Select "Approve workflows to run" on it to start them.
- A new run updates the pull request that is open instead of opening a second one.
- The workflow translates nothing by itself. Fill a language in the dashboard, or see [AI translation](/docs/ai-translation) for a step you can add.
