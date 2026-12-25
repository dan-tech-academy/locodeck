# Formats

Status: in progress. Part of [plan.md](plan.md), released with 0.10.0.

## Done means

1. Every file format of Tolgee's list goes in and out. New beside the nine that are there: `i18next`, `yaml`, `flat-yaml`, `rails-yaml`, `properties`, `resx`, `xlsx`, `ios-stringsdict`, `compose-xml`, `apple-xliff`. `po` takes and gives plurals (`msgid_plural`), and `csv` takes and gives several languages.
2. For each format, sample files as the real tools write them come back without losing a string, a plural or a note: file → project → file, read again by an independent reader where one is at hand.
3. A pull into a file that exists changes only what differs. Comments, order, quoting and indentation of the rest stay, for every format that has comments.

## Contract

Texts are stored in ICU MessageFormat, whatever file they come from, as for the phone apps' formats today. What a file says in its own way is turned into ICU and back:

| Format | Placeholders | Plurals |
|---|---|---|
| `i18next` | `{{name}}`, `{{- name}}`, `{{n, number}}` | keys with `_one`, `_other`, `_ordinal_one` (JSON v4). A `_context` suffix stays a key of its own |
| `yaml`, `flat-yaml`, `properties` | ICU as it is | ICU as it is |
| `rails-yaml` | `%{name}`, `%<n>d` | maps of `zero`, `one`, `other` and so on. The language is the root key |
| `resx` | `{0}` as it is | none in the format: ICU as it is. `<comment>` is the description |
| `xlsx`, `csv` | ICU as it is | ICU as it is. Columns: `key`, then `namespace` and `description` when there are any, then one for each language tag. `key,text` for one language stays |
| `ios-stringsdict` | as `ios-strings` | `NSStringLocalizedFormatKey` with one or more variables |
| `compose-xml` | `%1$s`, `%1$d` | `<plurals>`, and `<string-array>` as Android does |
| `apple-xliff` | as `ios-strings` | the units that Xcode writes for `.stringsdict` and `.xcstrings`. `original` files, notes and states stay |
| `po` | with a `c-format`, `php-format` or `python-format` flag, as those do. Otherwise as it is | `msgid_plural`, by the `Plural-Forms` of the file and the language |

- What a format cannot hold is left out and named with a reason, as today (`unread`, `left_out`). Never dropped without a word and never written wrong.
- Reading is safe against hostile files: deep nesting, entity and alias bombs, zip bombs, names such as `__proto__`. The limits that are there (10 MB, 2,000 strings a request) hold.
- `xlsx` travels as base64 in JSON bodies.

## Pieces

| Piece | Owns |
|---|---|
| Readers and writers (now) | `worker/formats.ts`, new `worker/formats/`, `worker/mobile/`, `test/formats.test.mjs`, `test/mobile-formats.test.mjs`, new `test/file-formats.test.mjs`, sample files in `test/samples/` |
| Wiring (with 0.10.0) | `worker/routes/transfer.ts`, CLI, MCP, OpenAPI, dashboard, docs |

## State

Reading and writing is done for all 19 formats, on the branch `wt/formats` until its turn comes: `fileFormat(id)` in `worker/formats/index.ts`, with `languagesOf`, `read` and `write`. Still open: routes, CLI, MCP, OpenAPI, dashboard and docs.

What the wiring has to do:

- `write` gets all strings of the project, also those without a text in the language, and `source` is the file of the base language: a string that is gone from it goes from the other files too.
- The limit of 2,000 strings a request stays with the routes; files over 10 MB answer 413.
- The release notes say that a PO file with a broken line is refused now, with the number of the line. Before, such an entry came in empty and cleared the translation.
- The package `yaml` is new and adds about 30 KB, compressed, to the Worker.
- No sample went through Xcode, Excel, Flutter, .NET or an Android build. The docs say nothing that would claim it.

## Wiring contract

What the routes, the CLI, the MCP server and the dashboard keep to, so that they can be written side by side.

`POST /v1/projects/{slug}/import`:

- `format` takes every id of `FORMAT_IDS`. In its place `file_name` may stand: the instance tells the format from the name and what is in the file (`Localizable.xcstrings`, `strings.xml` with or without what Compose adds, a `.yml` whose root is a language tag, a `.json` with `_one` and `{{name}}`). Every answer says `format`. A name that tells nothing answers 400 with `field: "format"`.
- `data` is the text of the file. `xlsx` goes as base64. JSON formats still take an object.
- A file larger than 10 MB answers 413. Today's answer for phone apps' files, 400, becomes 413 too.
- A file may have more than 2,000 strings. One request takes 2,000 of them from `offset` (0 when left out) and answers `next_offset`, `null` at the end. Without `offset` in the body a file with more than 2,000 strings is refused as today, so that no client that is out takes a part for the whole.
- A dry run also answers `file_languages`: `[{ tag, language }]`, where `tag` is what the file says and `language` the project's tag for it or `null`; `null` instead of the list for formats whose files name none. For `csv`, `xlsx` and `xcstrings` a dry run may leave `language` out, and then answers `{ dry_run, format, file_languages, total_entries }` alone. An import names one language each time.
- `max_length` of a string goes in where the file has one (`maxwidth` with `size-unit="char"` in XLIFF 1.2, the size restriction module in XLIFF 2.0), for whoever may edit the project.

`GET` and `POST /v1/projects/{slug}/export`:

- `POST` takes `data` and `source` for every format, not only those of phone apps. `data` is the file that is there and changes only where it differs.
- `language` may be a list, `["vi", "de"]`, or be left out for all languages, for `csv`, `xlsx` and `xcstrings`. In `GET` it repeats or has commas. A `csv` of one language stays `key,text`, as before, when `language` is one tag and no `data` says otherwise.
- `xlsx` comes as bytes from `GET`, and as base64 with `encoding: "base64"` from `POST`. For the others `encoding` is `"text"`.
- `left_out` as today: `[{ key, language, reason }]`.

What a client of 0.9.0 sends keeps its answer, apart from the 413, a PO file with a broken line and a plural in a PO file, which has `msgid_plural` now.

Settled in the review before the release:

- A message that gettext has no forms for (`select`, `offset`, `=0`) stands in `msgstr` as ICU, as in 0.9.0. The `%d` of a plural is `#` in the project; a number with a name keeps it.
- An import counts a text as unchanged when the project's own text, written into that file, reads as the same. So a pull and a push without an edit take back no approval, in every format with words of its own for plurals and placeholders.
- Names that a key had (deleted, deleted for good, renamed, moved) leave the files for 30 days: `trashed_keys` and `former_names` together. A key that can only read gets this as well, since it could read those names while they were in use.
- A name of that kind leaves a file also where it has no text, or the next push would make the string again.
- i18next: a plural of the project goes before strings that have the names of its forms, which are left out with that reason. A translation gets every form that its language has, since an app that asks for `files_one` does not take `files_other`. The same goes for Rails.
- A CSV file is written as the texts are, also where a cell begins with `=`. The page about CSV says so and names Excel workbooks, whose cells are texts.

CLI: `push` and `pull` take every format. Where the files of a format usually are:

| Format | Folder and name |
|---|---|
| `i18next` | `public/locales/<lang>/<namespace>.json`, or `locales/<lang>.json` when that is there |
| `yaml`, `flat-yaml` | `locales/<lang>.yaml` (`.yml` when that is there) |
| `rails-yaml` | `config/locales/<lang>.yml` |
| `properties` | `src/main/resources/messages_<lang>.properties`; the base language is `messages.properties` |
| `resx` | `Resources/Strings.<lang>.resx`; the base language is `Strings.resx` |
| `csv`, `xlsx` | one file for all languages, `locales/translations.csv` or `.xlsx`; `locales/<lang>.csv` when that is there |
| `ios-stringsdict` | `<lang>.lproj/Localizable.stringsdict` |
| `compose-xml` | `composeApp/src/commonMain/composeResources/values-<lang>/strings.xml`; the base language is `values` |
| `apple-xliff` | `<lang>.xcloc/Localized Contents/<lang>.xliff`, or `<lang>.xliff` |

A pull hands over the file that is there, for every format, so comments and order stay.

MCP: `import_translations` and `export_translations` take the same fields. Dashboard: the import tells the format and the languages of a file by itself and shows both before anything is written.
