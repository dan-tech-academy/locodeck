---
title: Translate app strings in a spreadsheet with CSV
description: Export translations as CSV, edit them in Excel, Numbers or Google Sheets, and import them again. Two columns, key and text, and one file per language.
heading: Key, text, done.
label: CSV
summary: For the person who lives in spreadsheets.
updated: 2026-12-23
next: /docs/file-formats, /docs/teams, /features/review
---

To translate app strings in a spreadsheet, export a CSV from locodeck, edit the `text` column and import the file again. It has two columns and holds one language.

```csv
key,text
stop.next,Prochain bus
stop.wait,dans {min} min
stop.quote,"Dites ""oui"", puis partez"
```

## Without a terminal

1. Open Files in your project. Under Take out, pick French and CSV, and download the file.
2. Edit the `text` column in Excel, Numbers or Google Sheets.
3. Save as CSV, in Excel as CSV UTF-8, and drop the file on the same page, as French.

The page then counts what is new, changed and the same.

With the CLI, it is one line each way:

```bash
locodeck pull --file fr.csv --lang fr
locodeck push --file fr.csv --lang fr
```

## Start a new language

An export holds only strings that have a text, so an untranslated language gives an empty sheet. Export English instead, let the translator write over the `text` column, and import that file as French.

## Rules of the sheet

- The first row starts with `key,text`, in this order. Columns after them, such as notes, are ignored.
- Commas separate the columns. A file with semicolons, which Excel writes in some regions, is refused.
- Commas, quotes and line breaks inside a text are fine when the cell is quoted, as spreadsheets do on their own.
- An empty `text` clears the translation. Push with `--missing` to fill gaps only and change nothing else.

An import never deletes keys that the sheet does not have.

## Questions

### Can one CSV hold all languages?

No. Each file is one language, and a header such as `key,en,fr` is refused. Keep one sheet per language.

### Why do accents look broken in Excel?

The export is UTF-8 without a byte order mark, and Excel may guess another encoding. Open it through Data, From Text/CSV, and choose UTF-8.

### Is a spreadsheet better than the dashboard?

Only if your translator prefers it. The dashboard shows the English text next to each translation and points out a lost `{min}` while you type.

### Can I import plurals from CSV?

Yes, as one ICU message per cell, such as `{count, plural, one {# stop} other {# stops}}`.
