---
title: Translation file formats: JSON, PO, XLIFF, CSV, apps
description: Nine formats go in and out: JSON, flat JSON, CSV, PO, XLIFF, Android strings.xml, iOS strings and String Catalogs, Flutter ARB. What each one keeps.
heading: Nine formats, in and out.
label: File formats
summary: What each format keeps and leaves out.
updated: 2026-12-24
next: /formats/json, /docs/mobile-files, /docs/cli
---

locodeck reads and writes nine formats: `json`, `flat-json`, `csv`, `po`, `xliff`, `android-xml`, `ios-strings`, `xcstrings` and `arb`. You can bring texts in with one format and take them out with another.

## All formats

Every format works in both directions, on Files in the dashboard, in [the CLI](/docs/cli), in the [REST API](/docs/rest-api#files-and-ai-translation) and through the [MCP server](/docs/mcp).

| Format | File | What to know |
|---|---|---|
| [`json`](/formats/json) | `.json` | Nested objects. `{"home": {"title": "..."}}` is the key `home.title`. |
| `flat-json` | `.json` | One level, with full keys: `{"home.title": "..."}` |
| [`csv`](/formats/csv) | `.csv` | A header row `key,text`, with quoting as in RFC 4180 |
| [`po`](/formats/po) | `.po`, `.pot` | `msgid` is the key and `msgstr` the text |
| [`xliff`](/formats/xliff) | `.xlf`, `.xliff` | XLIFF 1.2, with the base language as `<source>` |
| [`android-xml`](/formats/android-strings-xml) | `strings.xml` | Strings, plurals and string arrays |
| [`ios-strings`](/formats/ios-strings) | `.strings` | Texts, without `.stringsdict` |
| [`xcstrings`](/formats/xcstrings) | `.xcstrings` | Xcode's String Catalog, with every language in one file |
| [`arb`](/formats/flutter-arb) | `.arb` | The files Flutter's `gen-l10n` reads |

## What happens on import

- A file goes into one language and one namespace. Keys that do not exist are created.
- A text that is the same stays as it is and keeps its approval. A text that differs is replaced and waits for review again.
- An empty text clears the translation.
- When a key appears twice in one of the first five formats, the last one counts.
- One import takes up to 2,000 strings. `locodeck push` sends a bigger file [in parts](/docs/cli#large-files). In the dashboard and with the API, split it.
- The first five formats go in as a whole or not at all: one bad entry stops the file, and the message names it. In an app's file, a string that does not fit is left out and named, and the rest goes in.
- In a PO or XLIFF file, an entry that is not translated yet is left out and named: a `fuzzy` one, or a unit without a `<target>`. The project keeps what it has for it.

The answer counts the strings as `inserted`, `updated` and `unchanged`. [Push](/docs/cli#push) shows how to keep what is there or to look before you write.

## What happens on export

An export holds the texts that are not empty, sorted by key. Without a namespace, it holds all of them. If two namespaces have a key of the same name, take out one namespace at a time. XLIFF puts the namespace before such a key instead.

## JSON, CSV, PO and XLIFF

- JSON: every value is a text or another object. Lists and numbers are refused. With the keys `nav` and `nav.map`, an export has both side by side: `{"nav": "...", "nav.map": "..."}`.
- CSV: the header has to start with `key,text`. More columns are ignored.
- PO: a `msgctxt` is part of the key, as in `menu␄Open`, and is written back. An entry with `msgid_plural` is refused, because a key holds one text. Write it as an ICU plural and import it as JSON.
- XLIFF: inline tags such as `<x id="1"/>` stay in the text. An empty `<target>` clears the text. In a file of the base language, a unit without a `<target>` takes its `<source>` as the text. A 2.x file is refused.

## Plurals

A plural is one text in ICU form, whatever file it comes from:

```text
{count, plural, one {# file} other {# files}}
```

`#` stands for the number. locodeck refuses a text whose braces do not balance and a plural, `selectordinal` or `select` without `other`. An `offset:1` and a quoted brace such as `'{'` are fine. Plurals of Android, String Catalogs and Flutter are turned into this form and back.

## Android, iOS and Flutter files

These four are written into the file your app already has, so its comments, order and spacing stay. The [CLI](/docs/mobile-files) does that for a whole app. Without your file, you get a new one.

What does not fit is left out and listed with the reason:

| Format | Passed over or left out |
|---|---|
| `android-xml` | `translatable="false"` and strings that only point to another resource are passed over. Texts that differ by product, a `select`, a plural with an `offset`, a text with more than one plural and names Android does not take are left out. |
| `ios-strings` | Plurals, since those live in `.stringsdict`. An old file in property list form cannot be read. |
| `xcstrings` | Strings with `shouldTranslate` set to false are passed over. Texts that differ by device, substitutions and plurals with an `offset` are left out. |
| `arb` | Names Dart cannot use for a method and plurals with an `offset` are left out. `@key` entries stay in your file, and their `description` goes to a key that has none. |

More on each:

- Items of an Android string array are the keys `days[0]`, `days[1]` and so on. A list is written whole or not at all.
- An import of a String Catalog reads one language of it. An export writes one language or all of them. In a catalog, a string in the state `new` counts as not translated, and a string without a source text is its own key.
- Flutter writes the number in a plural as `{count}` where locodeck writes `#`. Both are changed for you.
- App files are UTF-8 or UTF-16, and the CLI writes them back the same way.
