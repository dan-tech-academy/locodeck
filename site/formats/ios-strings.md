---
title: Localizable.strings translation for iOS and macOS
description: Push Localizable.strings from en.lproj, translate it by hand, with AI or with an agent, and pull a file for every language into its own .lproj folder.
heading: Localizable.strings, quotes and all.
label: iOS .strings
summary: One .lproj folder per language.
updated: 2026-12-26
next: /docs/mobile-files, /formats/xcstrings, /features/qa-checks
---

locodeck translates the `Localizable.strings` files of iOS and macOS apps. Push `en.lproj`, translate, and pull: each language gets its own `.lproj` folder, with quotes and line breaks escaped for you.

```text
/* Title of the stop screen */
"next_bus" = "Next bus";

// Buttons
"Remind me" = "Remind me";
"wait" = "in %d min";
```

## From Xcode and back

Name the folder that holds your `.lproj` folders once. After that, two commands are enough.

```bash
locodeck init --project my-app --format ios-strings --dir MyApp
locodeck push
locodeck pull
```

`MyApp/ja.lproj/Localizable.strings` then reads:

```text
"Remind me" = "通知する";
"next_bus" = "次のバス";
"wait" = "あと%d分";
```

A new file starts without comments, sorted by key. In a file that exists, `pull` replaces the texts that differ, adds new strings at the end and keeps comments, order and spacing. Files in UTF-16 stay in UTF-16.

## Permission texts too

`InfoPlist.strings` goes by its name, in a namespace of its own so that its keys do not mix with the app's:

```bash
locodeck push --file MyApp/en.lproj/InfoPlist.strings \
  --namespace infoplist
```

`pull` with the same options and the path of `ja.lproj` brings the Japanese one.

## What does not fit

- Plurals. A `.strings` file has no place for them, so `pull` leaves them out and says so. A [`.stringsdict` file](/docs/file-formats#ios-stringsdict) has.
- Values that are lists or dictionaries. They stay in your file and out of the project.
- Property lists in XML or binary form. Only `"key" = "text";` is read.

## Questions

### How do I translate a .stringsdict file?

Push it with [`--format ios-stringsdict`](/docs/file-formats#ios-stringsdict). Its plurals become ICU messages in locodeck, and every form that a language needs is in the file you pull.

### Can the key be the English sentence?

Yes. Any key of up to 500 characters works, with spaces and punctuation.

### Are placeholders such as %@ safe?

They are stored as you wrote them, and [the checks](/features/qa-checks) report a translation that lost one or changed its type, such as `%@` to `%d`.

### Do I have to switch to .xcstrings first?

No. locodeck handles both, and a project can move to a catalog later.
