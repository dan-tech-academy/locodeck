---
title: Translation file formats: JSON, YAML, PO, XLIFF, Excel
description: Nineteen formats go in and out: JSON, i18next, YAML, Rails, Java properties, .resx, CSV, Excel, PO, XLIFF and the files of phone apps. What each keeps.
heading: Nineteen formats, in and out.
label: File formats
summary: What each format keeps and leaves out.
updated: 2026-12-24
next: /formats/json, /docs/mobile-files, /docs/cli
---

locodeck reads and writes nineteen file formats of web apps, servers, phone apps and spreadsheets. You can bring texts in with one format and take them out with another.

## All formats

Every format works in both directions, on Files in the dashboard, in [the CLI](/docs/cli), in the [REST API](/docs/rest-api#files-and-ai-translation) and through the [MCP server](/docs/mcp).

| Format | File | What to know |
|---|---|---|
| [`json`](/formats/json) | `.json` | Nested objects. `{"home": {"title": "..."}}` is the key `home.title`. |
| `flat-json` | `.json` | One level, with full keys: `{"home.title": "..."}` |
| [`i18next`](#i18next) | `.json` | JSON with `{{name}}` and plurals such as `item_one` |
| [`yaml`](#yaml-and-rails) | `.yaml`, `.yml` | Nested groups |
| [`flat-yaml`](#yaml-and-rails) | `.yaml`, `.yml` | One level, with full keys: `home.title: ...` |
| [`rails-yaml`](#yaml-and-rails) | `.yml` | Ruby on Rails, with the language at the top |
| [`properties`](#java-properties) | `.properties` | Resource bundles of Java |
| [`resx`](#net-resx) | `.resx` | Resource files of .NET |
| [`csv`](/formats/csv) | `.csv` | A column `text`, or [one for each language](#csv-and-excel) |
| [`xlsx`](#csv-and-excel) | `.xlsx` | The same table as an Excel workbook |
| [`po`](/formats/po) | `.po`, `.pot` | `msgid` is the key and `msgstr` the text |
| [`xliff`](/formats/xliff) | `.xlf`, `.xliff` | XLIFF 1.2, with the base language as `<source>` |
| [`apple-xliff`](#xliff-from-xcode) | `.xliff` | What Xcode exports for each language |
| [`android-xml`](/formats/android-strings-xml) | `strings.xml` | Strings, plurals and string arrays |
| [`compose-xml`](#compose-multiplatform) | `strings.xml` | The same for Compose Multiplatform |
| [`ios-strings`](/formats/ios-strings) | `.strings` | Texts without plurals |
| [`ios-stringsdict`](#ios-stringsdict) | `.stringsdict` | The plurals that go with them |
| [`xcstrings`](/formats/xcstrings) | `.xcstrings` | Xcode's String Catalog, with every language in one file |
| [`arb`](/formats/flutter-arb) | `.arb` | The files Flutter's `gen-l10n` reads |

An instance older than version 0.10.0 knows nine of them: `json`, `flat-json`, `csv` with one language, `po`, `xliff`, `android-xml`, `ios-strings`, `xcstrings` and `arb`.

## What happens on import

- A file goes into one language and one namespace. Keys that do not exist are created.
- A text that is the same stays as it is and keeps its approval. A text that differs is replaced and waits for review again.
- An empty text clears the translation. In a table with a column for each language, an empty cell changes nothing.
- When a key appears twice, the last one counts. In a `strings.xml` it is the first one.
- One request takes up to 2,000 strings and 10 MB. `locodeck push` sends a file with more than 500 strings [in parts](/docs/cli#large-files), and so can a program with [`offset`](/docs/rest-api#files-and-ai-translation).
- `json`, `flat-json`, `csv`, `po` and `xliff` go in as a whole or not at all: one bad entry stops the file, and the message names it. When a file goes in parts, the parts before that one stay in. In the other formats, a string that does not fit is left out and named, and the rest goes in.
- An entry that is not translated yet is left out and named, such as a `fuzzy` one in a PO file or a unit without a `<target>`. The project keeps what it has for it.
- A note for translators becomes the description of a key that has none. Notes come from `.properties`, `.resx`, PO, XLIFF and `.arb` files, and from a `description` column.

The answer counts the strings as `inserted`, `updated` and `unchanged`. [Push](/docs/cli#push) shows how to keep what is there or to look before you write.

## What happens on export

An export holds the texts that are not empty, and a new file has them sorted by key. Without a namespace, it holds all of them. If two namespaces have a key of the same name, take out one namespace at a time. XLIFF puts the namespace before such a key instead, and a table with several languages has a column for it.

With the file you already have, only the texts that differ change in it. Comments, order, spacing and everything that is no translation stay. `locodeck pull` does that for every format, and so does the API when you send the file in `data`.

A text that the file has no place for is left out and listed with the reason.

## Plurals and placeholders

A plural is one text in ICU form, whatever file it comes from:

```text
{count, plural, one {# file} other {# files}}
```

`#` stands for the number. locodeck refuses a text whose braces do not balance and a plural, `selectordinal` or `select` without `other`. An `offset:1` and a quoted brace such as `'{'` are fine.

| Format | Plurals in the file | Placeholders in the file |
|---|---|---|
| `i18next` | `item_one` and `item_other`, or `item_ordinal_one` for "1st" | `{{name}}`, which is `{name}` in locodeck |
| `rails-yaml` | A group with `one`, `other` and so on | `%{name}`, which is `{name}` in locodeck |
| `po` | `msgid_plural` with `msgstr[0]`, `msgstr[1]` in the order of `Plural-Forms` | Such as `%s` and `%(name)s`, kept as they are. The `%d` of a plural is `#` in locodeck. |
| `android-xml`, `compose-xml` | `<plurals>` | Such as `%1$s`, kept as they are |
| `ios-stringsdict`, `xcstrings`, `apple-xliff` | A text for each form | Such as `%@` and `%lld`, kept as they are |
| `arb` | ICU | `{name}` |
| `json`, `flat-json`, `yaml`, `flat-yaml`, `properties`, `resx`, `csv`, `xlsx`, `xliff` | None of their own: the ICU text stands in the file | Such as `{0}`, kept as they are |

The formats in the first five rows have no place for a `select` or a plural with an `offset`. A PO file gets the ICU text in `msgstr`, and the others leave it out.

A plural that comes back in the words of the file and says the same counts as unchanged. So a pull and a push without an edit keep every approval.

## JSON, CSV, PO and XLIFF

- JSON: every value is a text or another object. Lists and numbers are refused. With the keys `nav` and `nav.map`, a new file has both side by side: `{"nav": "...", "nav.map": "..."}`. A file that has the group `nav` already leaves the text `nav` out and names it.
- CSV: the first row names the columns, and quoting is as in RFC 4180. Columns with other names are ignored and stay in your file.
- PO: a `msgctxt` is part of the key, as in `menu␄Open`, and is written back.
- XLIFF: inline tags such as `<x id="1"/>` stay in the text. An empty `<target>` clears the text. In a file of the base language, a unit without a `<target>` takes its `<source>` as the text. `maxwidth` with `size-unit="char"` is the [limit of the string](/docs/review-and-qa#a-limit-for-a-string). A 2.x file is refused.

## i18next

```json
{
  "greeting": "Hello {{name}}",
  "cart": {
    "item_one": "{{count}} item",
    "item_other": "{{count}} items"
  }
}
```

These are the keys `greeting`, with the text `Hello {name}`, and `cart.item`, with one plural. Numbers, `true` and `false` are left out, and `$t(key)` stays in the text as it is.

On Files and in the API, a `.json` file with `{{name}}` or such plurals counts as i18next by itself. The CLI only says that a file looks like it, until you add `--format i18next`.

If you pushed such a file as JSON before, the project has `item_one` and `item_other` as two strings. The first push as i18next adds the plural `item`, which the file follows from then on. Push every language that way, then delete the two old strings.

## YAML and Rails

```yaml
home:
  title: Find your bus
  start: Start
```

`yaml` reads this as `home.title` and `home.start`. In `flat-yaml`, the same file is `home.title: Find your bus` and `home.start: Start`. An item of a list is a key such as `days[0]`. Numbers and `true` are left out, so put quotes around those that are texts.

A file of Rails begins with its language:

```yaml
en:
  greeting: Hello %{name}
  cart:
    items:
      one: "%{count} item"
      other: "%{count} items"
```

These are the keys `greeting` and `cart.items`. Symbols such as `:year` are left out and stay in your file.

## Java properties

```properties
# Shown on the first page
home.title=Find your bus
greeting=Hello {0}
```

An escape such as `\u00e9` is read as its character. A file with such escapes and no other special characters, as Java 8 needs it, is written the same way.

## .NET resx

```xml
<data name="HomeTitle" xml:space="preserve">
  <value>Find your bus</value>
  <comment>Shown on the first page</comment>
</data>
```

Entries with a `type`, such as images and sizes, are passed over and stay in the file.

## CSV and Excel

One table can hold every language. The first row has `key` and a language tag over each column with texts. `namespace` and `description` can be there too:

```csv
key,description,en,vi
home.title,First page,Find your bus,Tìm xe buýt
home.start,,Start,Bắt đầu
```

An Excel workbook has the same columns, in one sheet or several. A CSV file with one language can have the columns `key,text` instead.

An import reads one language each time, and a dry run without a language says which ones the file has. In a workbook you already have, formulas, other columns and the look of the cells stay. A cell holds up to 32,767 characters, so a longer text is left out. An old `.xls` file or a workbook with a password cannot be read.

## Android, iOS and Flutter files

The [CLI](/docs/mobile-files) finds these in the folders of your app. What does not fit is left out and listed with the reason:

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

## iOS stringsdict

```xml
<key>items</key>
<dict>
  <key>NSStringLocalizedFormatKey</key>
  <string>%#@count@</string>
  <key>count</key>
  <dict>
    <key>NSStringFormatSpecTypeKey</key>
    <string>NSStringPluralRuleType</string>
    <key>NSStringFormatValueTypeKey</key>
    <string>d</string>
    <key>one</key>
    <string>%d item</string>
    <key>other</key>
    <string>%d items</string>
  </dict>
</dict>
```

This is the key `items` with the text `{count, plural, one {%d item} other {%d items}}`. A text without a plural belongs into a `.strings` file and is left out of this one. Turn a binary file into text first, with `plutil -convert xml1`.

## XLIFF from Xcode

Export Localizations in Xcode writes a folder such as `vi.xcloc` for each language, with an XLIFF file in it:

```xml
<file original="App/Localizable.strings" source-language="en"
      target-language="vi" datatype="plaintext">
  <body>
    <trans-unit id="home.title" xml:space="preserve">
      <source>Find your bus</source>
      <target>Tìm xe buýt</target>
      <note>Shown on the first page</note>
    </trans-unit>
  </body>
</file>
```

The units of one plural, such as `items|==|plural.one`, are one text here and separate units again in the file. Xcode takes back only what it exported, so a key that your file does not have is left out.

## Compose Multiplatform

```xml
<resources>
    <string name="greeting">Hello %1$s</string>
    <plurals name="items">
        <item quantity="one">%1$d item</item>
        <item quantity="other">%1$d items</item>
    </plurals>
</resources>
```

The file looks like that of Android, but its rules differ: quotes and white space are part of the text. Take `compose-xml` for files in `composeResources` and `android-xml` for those in `res`.
