---
title: Sync translations with GitHub Actions
description: A workflow pushes new English strings on every merge and brings translations back as a pull request. One YAML file, one secret, nothing else to install.
heading: Translations, as a pull request.
label: GitHub Actions
summary: Push on merge, get translations as a PR.
updated: 2026-12-23
next: /docs/github-actions, /blog/translations-github-actions, /features/cli
art: code
---

You can sync translations with GitHub Actions in one workflow file. It pushes your English strings to locodeck when they change on `main`, and opens a pull request with the translations that came in.

```yaml
- name: Sync
  run: |
    locodeck push --file locales/en.json
    locodeck push --missing --prune
    locodeck pull
```

## What the three lines do

1. The first push makes the English in your repository win.
2. The second adds translations that locodeck lacks, keeps the ones it has, and deletes keys that `en.json` no longer has.
3. The pull writes everything back into `locales`.

If nothing changed, there is no pull request. If one is open already, the workflow updates it.

> `--prune` also deletes keys that exist only in locodeck, such as one added in the dashboard. Leave it out if you create keys there.

## Set it up

1. In your project's settings, make an API key with the `read` and `write` scopes. Save it in the repository as the secret `LOCODECK_API_KEY`.
2. On GitHub, under Settings, Actions, General, allow GitHub Actions to create and approve pull requests.
3. Copy the [whole workflow](/docs/github-actions), put in your project and folder, and start it once from the Actions tab.

It runs on a push to `main` and every weekday morning, so finished translations arrive even when nobody touches the code.

## For a phone app

```bash
locodeck push --lang en --format android-xml
locodeck push --missing --prune --format android-xml
locodeck pull --format android-xml
```

`ios-strings`, `xcstrings` and `arb` work the same way.

## Questions

### Does the workflow translate new strings too?

Not as it is. Add `locodeck translate --lang ja` before the pull and give the key the `translate` scope; someone should still read the pull request.

### Can it merge the pull request for me?

It only opens it. Merging stays with you, or with the auto-merge of your repository.

### Why is the first pull request so large?

`pull` writes JSON files with their keys sorted by name. After that first time, only changed strings show up.

### Does it work with GitLab or another CI?

Yes. The CLI runs wherever Node.js 18 does; only the step that opens the pull request is made for GitHub.
