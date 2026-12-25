---
title: Translate app strings in a spreadsheet, CSV or Excel
description: Export translations as CSV or .xlsx, with a column for each language, edit them in Excel, Numbers or Google Sheets, and import them again.
heading: Key, text, done.
label: CSV and Excel
summary: For the person who lives in spreadsheets.
updated: 2026-12-24
next: /docs/file-formats, /docs/teams, /features/review
---

To translate app strings in a spreadsheet, export CSV or an Excel workbook from locodeck, fill in the column of your language and import the file again.

```csv
key,en,fr
stop.next,Next bus,Prochain bus
stop.wait,in {min} min,dans {min} min
stop.quote,"Say ""yes"", then go","Dites ""oui"", puis partez"
```

## Without a terminal

1. Open Files in your project. Under Take out, pick Excel or CSV and the languages, and download the file.
2. Edit the column `fr` in Excel, Numbers or Google Sheets.
3. Save, CSV from Excel as CSV UTF-8, and drop the file on the same page.

The page then counts what is new, changed and the same.

With the CLI, link a folder to the format once. `pull` then writes `locales/translations.xlsx` with every language:

```bash
locodeck init --project my-app --format xlsx
locodeck pull
locodeck push
```

## Start a new language

Take out English and French together. The French column is empty, next to the English text that the translator needs.

## Rules of the sheet

- The first row has `key` and a language tag over each column with texts. `namespace` and `description` can be there too, and other columns are ignored and stay.
- A CSV file with one language can have the columns `key,text` instead. An empty `text` then clears the translation. In a column of a language, an empty cell changes nothing.
- Commas, semicolons or tabs separate the columns, whichever the first row has.
- Commas, quotes and line breaks inside a text are fine when the cell is quoted, as spreadsheets do on their own.

An import never deletes keys that the sheet does not have.

## Texts that look like formulas

A spreadsheet runs a cell of a CSV file that begins with `=`, `+`, `-` or `@` as a formula. locodeck writes your texts as they are, so take out an Excel workbook when other people write in your project. Its cells are texts, and stay so.

## Questions

### Can one CSV hold all languages?

Yes, with a column for each. So can a workbook, in one sheet or several.

### Does Excel lose my colors and formulas?

No. When texts go back into a workbook you have, only the cells that differ change.

### Why do accents look broken in Excel?

The export is UTF-8 without a byte order mark, and Excel may guess another encoding. Open it through Data, From Text/CSV, and choose UTF-8.

### Is a spreadsheet better than the dashboard?

Only if your translator prefers it. The dashboard shows the English text next to each translation and points out a lost `{min}` while you type.

### Can I import plurals from CSV?

Yes, as one ICU message for each cell, such as `{count, plural, one {# stop} other {# stops}}`.
