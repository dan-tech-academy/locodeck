# Android, iOS and Flutter files

Part 2 of [plan.md](plan.md).

## Outcome

The files a phone app already has go into locodeck and come back out in the same shape: Android `strings.xml` (`android-xml`), iOS `.strings` (`ios-strings`), Xcode string catalogs (`xcstrings`) and Flutter `.arb` (`arb`). In the API, the CLI, MCP and the dashboard.

## Rules

- **An export changes the file the app has.** The client sends the current file, and only the texts that differ are replaced in it. Comments, order, spacing and everything that is no translation stay byte for byte. Without a current file, the same code writes a new one.
- **Nothing is removed from the file of the base language.** The code needs those strings, and that file says which there are. In the files of the other languages, a translation goes when the project has its key without a text, or when neither the project nor the base language's file has the key. So a string deleted from the code leaves every language, and a translation the project could not take, or whose source text was left out, stays.
- **What one side cannot hold is left out and named, with the reason.** One such string does not refuse the file. A text that cannot be written leaves the file's own text as it is.
- **What is read can be written back.** A text goes into the project only if writing it and reading it again gives the same text.
- Placeholders such as `%1$s` and `%@` stay as written. The checks compare them by position and kind, since an extra one can crash an app.

## Plurals

`<plurals>` and the plural variations of a catalog become one ICU message, `{count, plural, one {%d file} other {%d files}}`. ARB texts are ICU already and keep their own names.

- A literal `#` in a plural form is stored as `'#'`, as ICU writes it, because `#` alone prints the count. On the way out `#` becomes `%d` (Android), `%lld` (iOS) or `{count}` (Flutter, which does not replace `#`). The app gives the count once, so a form that prints it twice gets `%1$d`.
- Text around a plural goes into each of its forms.
- Left out: several plurals in one text, `select`, and cases for an exact number (`=0`) on Android and iOS; every plural in a `.strings` file.
- Android keeps texts and plurals apart (`R.string`, `R.plurals`). The base language's text decides which a new string is, so a language with one form can be written without ICU.

## Android

Read and written by the rules of aapt2 (`ResourceParser.cpp`, `ResourceUtils.cpp`): whitespace collapses, quotes keep it, `\n \t \' \" \\ \@ \? \# \uXXXX`.

- Styling tags stay tags in the text. A tag that is only text, for `Html.fromHtml`, is shown as Android's documentation writes it: `&lt;b>`.
- `string-array` items have the keys `name[0]`, `name[1]`; a list is written once every item has a text. A list and a string may share a name.
- Not strings for translation, so passed over: `translatable="false"`, references such as `@string/app_name`, other resources.
- Left out: strings with a `product`, lists that mix texts and references, new strings without a text in the base language (Android's checks refuse those) or with a name Android does not take.
- A new string with several unnumbered placeholders gets `formatted="false"`, or aapt2 refuses it.

## iOS

- `.strings`: read by the rules of CoreFoundation's parser: both kinds of comments, unquoted words, `"key";`, `\n \r \t \" \\ \UXXXX`. UTF-16 files stay UTF-16.
- `.xcstrings`: one file for all languages. An entry without a text in the source language uses its key as the text. Passed over: `shouldTranslate: false`, and translations still marked `new`. Left out: texts that differ by device, substitutions, phrase sets.
- Keys there are often sentences, so a key may hold a `/` now, such as `N/A`.

## Flutter

`@key` metadata and `@@locale` stay. A new name has to be one `gen-l10n` takes.

## API

- `POST /import` takes the four formats, one language at a time, and answers `left_out: [{ key, language, reason }]`.
- `POST /v1/projects/:slug/export` with `{ format, language?, namespace?, data?, source? }`: `data` is the app's current file, `source` the one of the base language, which tells the strings that left the code. Each has at most 10,000,000 characters. Answers `{ format, language, namespace, data, total_entries, left_out }`. It writes nothing, needs the `read` scope and does not count against the daily write budget. For `xcstrings`, no `language` means every language.
- `GET /export` gives the new formats too, written from scratch.

## CLI

| Format | Files under `dir` | Default `dir` |
|---|---|---|
| `android-xml` | `values/strings.xml` (base language), `values-vi`, `values-pt-rBR`, `values-b+zh+Hant` | `app/src/main/res` |
| `ios-strings` | `vi.lproj/Localizable.strings` | `.` |
| `xcstrings` | `Localizable.xcstrings` | `.` |
| `arb` | `app_vi.arb`, with the prefix the files have | `lib/l10n` |

Other names and places go with `--file`, for `push` and now for `pull`. A file in another encoding than UTF-8 or UTF-16 stops both, since writing it back would lose letters. `values` next to a folder for the project's base language stops both too: it is most likely in another language, and its texts would go in as those of the base.

With `--file`, `pull` does not know the base language's file, so only translations the project has the key of are removed.

## Done when

1. For each format, a file with comments, odd spacing and escapes goes in, and coming out it is the same file, byte for byte. With one text changed in the project, only that text differs.
2. `push`, `pull`, `push --missing` and `push --prune` work on an Android, an iOS and a Flutter folder, in a test that runs the CLI against an instance.
3. The Files page takes and gives all four, and says what was left out.
4. The full test suite passes.

## Not in this change

Descriptions from comments, `.stringsdict`, more than 2,000 strings in one file, turning `{name}` into `%1$s`.
