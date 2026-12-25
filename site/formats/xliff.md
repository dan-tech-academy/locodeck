---
title: Translate XLIFF files or convert JSON to XLIFF
description: Export XLIFF 1.2 for a translation agency and import it when it comes back, while your app keeps its JSON or strings.xml. Inline tags and notes stay.
heading: JSON in. XLIFF out.
label: XLIFF
summary: Hand work to an agency and take it back.
updated: 2026-12-24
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
- A unit without any `<target>` is left out and named, and locodeck keeps the text it has. In the file of your base language, the `<source>` is the text.
- Inline tags such as `<x id="1"/>` and `<g id="2">` stay in the text as they are written, and an export writes them back as tags. The [QA checks](/docs/review-and-qa#qa-checks) report a translation that lost one, added one or left one open, as an error. A machine translation that changed or lost a tag is not stored.
- CDATA sections and entities such as `&#233;` are read as their characters.
- A `<note>` becomes the description of a key that has none.
- States and the marks of translation tools, such as `<mrk mtype="seg">`, are ignored. The text inside a mark is kept.

When `pull` finds the file, only the targets that differ change. Notes, attributes and the order of the units stay. A new file has one `<file>` element.

## Questions

### Which XLIFF version does locodeck support?

XLIFF 1.2 only. A 2.x file is refused with a message that names its version, so save it as 1.2 first.

### Can I import XLIFF from Xcode?

Yes, what Export Localizations writes, with [`--format apple-xliff`](/docs/file-formats#xliff-from-xcode).

### Can I import XLIFF from Angular?

Yes. Push `messages.xlf` as the file of your base language. Angular writes `{{name}}` and tags as `<x/>` elements, which stay in the text and are elements again in the file you pull.

### How do I convert JSON to XLIFF?

Push the JSON files, then run `locodeck pull --format xliff`. The Files page in the dashboard does the same without a terminal.

### Does the agency need a locodeck account?

No. It gets a file and sends one back. A reviewer who should work in the project needs an invite, which takes a seat on a [paid plan](/pricing).
