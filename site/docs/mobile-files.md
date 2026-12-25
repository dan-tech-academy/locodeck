---
title: Sync Android, iOS and Flutter translation files
description: Push and pull strings.xml, .strings, .stringsdict, .xcstrings and .arb straight from your app's folder. Comments, order and spacing stay as they are.
heading: Your app's own files. Untouched where it counts.
label: Mobile files
summary: Android, iOS and Flutter, in place.
updated: 2026-12-24
next: /formats/android-strings-xml, /formats/xcstrings, /blog/translate-flutter-app-claude-code
---

Run `locodeck init` with your app's format in its folder, then push and pull. locodeck reads the translation files the app already has and changes only the translations that differ, so comments, order and spacing stay.

## Link the app once

Install [the CLI](/docs/cli#install-the-cli), log in, and run this in the folder of the app:

```bash
# Android
locodeck init --project my-app --format android-xml

# iOS with Localizable.strings
locodeck init --project my-app --format ios-strings

# iOS with a String Catalog
locodeck init --project my-app --format xcstrings

# Flutter
locodeck init --project my-app --format arb

# Compose Multiplatform
locodeck init --project my-app --format compose-xml
```

Then add the languages the app has and send its files:

```bash
locodeck languages add vi pt-BR
locodeck push
```

These formats need an instance with version 0.3.0 or newer, `compose-xml`, `ios-stringsdict` and `apple-xliff` one with 0.10.0.

## Where the files are

| `--format` | Files | Folder, unless `--dir` names another |
|---|---|---|
| `android-xml` | `values/strings.xml` is the base language. `values-vi/strings.xml`, `values-pt-rBR/strings.xml` and so on are the others. | `app/src/main/res` |
| `ios-strings` | `vi.lproj/Localizable.strings` | the current one |
| `ios-stringsdict` | `vi.lproj/Localizable.stringsdict` | the current one |
| `xcstrings` | `Localizable.xcstrings`, one file for every language | the current one |
| `arb` | `app_vi.arb`. A new language follows the names that are there. | `lib/l10n` |
| `compose-xml` | The names of `android-xml` | `composeApp/src/commonMain/composeResources` |
| `apple-xliff` | `vi.xcloc`, as [Xcode exports it](/docs/file-formats#xliff-from-xcode) | the current one |

For a module or a target in another place, name its folder:

```bash
locodeck init --project my-app --format android-xml --dir feature/checkout/src/main/res
```

## Bring translations back

```bash
locodeck pull
```

- Only the translations that differ change in a file. Comments, order and spacing stay.
- Every string of the base language stays, also one that was deleted in the project, because your app does not build without them.
- A translation leaves its file when its string is gone from both the base language's file and the project, or when the project has the string without that translation.
- A translation the project could not take stays in the file.
- A language without a file gets one as soon as it has a text.

## Plurals and placeholders

Plurals become one ICU message in locodeck, and plurals of the app again on the way out:

```text
{count, plural, one {%d file} other {%d files}}
```

Placeholders such as `%1$s`, `%@` and `%lld` stay as they are. The [QA checks](/docs/review-and-qa#qa-checks) compare them with the base text.

## What is left out

Some things in an app's files have no place in a project, or the other way around, such as a text that differs by device or by product. Push and pull leave them out, print each one with the reason, and list them in `left_out` with `--json`. The rest goes through. [File formats](/docs/file-formats#android-ios-and-flutter-files) lists what each format leaves out.

## Another file than the usual one

Name the file, its language and a namespace of its own. Pull with the same options brings it back:

```bash
locodeck push --file ios/vi.lproj/InfoPlist.strings --lang vi --namespace infoplist
locodeck pull --file ios/vi.lproj/InfoPlist.strings --lang vi --namespace infoplist
```

## When values is not your base language

Android's `values` folder does not say which language it holds, so locodeck reads it as the base language of the project. If `values-vi` holds that language too, push and pull stop with `ambiguous_language`. Make the language of `values` the base first:

```bash
locodeck languages add en --base
```

## Keep it in step

[GitHub Actions](/docs/github-actions#for-a-phone-app) runs the same commands on every push and every weekday.
