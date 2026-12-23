---
title: Translate XLIFF files or convert JSON to XLIFF
description: Export XLIFF 1.2 for a translation agency and import it when it comes back, while your app keeps its JSON or strings.xml. Inline tags and notes are lost.
heading: JSON in. XLIFF out.
label: XLIFF
summary: Hand work to an agency and take it back.
updated: 2026-12-23
next: /docs/file-formats, /formats/json, /features/review
---

locodeck reads and writes XLIFF 1.2, the exchange file of translation agencies and CAT tools. Your app keeps its own format: push JSON or strings.xml, give the agency XLIFF, and import what comes back.

```xml
<trans-unit id="stop.wait">
  <source>in {min} min</source>
  <target>dans {min} min</target>
</trans-unit>
```

## Out and back

```bash
locodeck pull --file fr.xlf --lang fr
locodeck push --file fr.xlf --lang fr
```

Between the two lines, the agency works on `fr.xlf`. The `<source>` is always the text of your base language, and a changed `<target>` waits for [review](/features/review) once it is in.

Only strings that have a translation are in the file. Fill the gaps with machine translation first, and the agency corrects a draft instead of missing half the app.

## What an import takes

- The `id` becomes the key and the `<target>` becomes the text.
- An empty `<target/>` means not translated, and clears the text in locodeck. Add `--missing` to keep it.
- Notes and states are ignored.
- Inline tags such as `<x/>` and `<g>` are dropped, and only the text between them is kept.
- CDATA sections and numeric entities such as `&#233;` are not decoded.

> A unit without any `<target>` is read as its `<source>`. That is right for the file of your base language. In a French file it would store English as French.

An export is a new file with one `<file>` element. It does not carry over the names, notes or attributes of a file you imported.

## Questions

### Which XLIFF version does locodeck support?

XLIFF 1.2 only. A 2.0 file has no `trans-unit` elements, so the push reports `0 entries` and stores nothing.

### Can I import XLIFF from Angular?

Only when its texts hold no interpolations or HTML. Angular writes `{{name}}` and tags as `<x/>` elements, and locodeck drops those.

### How do I convert JSON to XLIFF?

Push the JSON files, then run `locodeck pull --format xliff`. The Files page in the dashboard does the same without a terminal.

### Does the agency need a locodeck account?

No. It gets a file and sends one back. A reviewer who should work in the project needs an invite, which takes a seat on a [paid plan](/pricing).
