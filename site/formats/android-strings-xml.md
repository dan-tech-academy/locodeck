---
title: Translate Android strings.xml with AI
description: Push strings.xml, fill in the gaps with AI and pull every language back. Plurals, arrays and comments stay as they are.
heading: strings.xml, in every language.
label: Android strings.xml
summary: Plurals, arrays and comments stay put.
updated: 2026-12-26
next: /docs/mobile-files, /features/ai-translation, /blog/android-plurals-strings-xml
---

To translate strings.xml with AI, push it to locodeck, fill each language with machine translation or an AI agent, and pull. Every language lands in its own `values` folder, and only the translations that differ change.

```xml
<!-- Title of the stop screen -->
<string name="next_bus">Next bus</string>
<plurals name="wait">
  <item quantity="one">%d minute</item>
  <item quantity="other">%d minutes</item>
</plurals>
```

## Three commands

In the folder of the app, with [the CLI](/docs/cli) installed:

```bash
locodeck init --project my-app --format android-xml
locodeck push
locodeck pull
```

The files are expected in `app/src/main/res`. For another module, add `--dir` to `init`.

## What comes back

Polish needs four plural forms, so `values-pl/strings.xml` gets four:

```xml
<string name="next_bus">Następny autobus</string>
<plurals name="wait">
    <item quantity="one">%d minuta</item>
    <item quantity="few">%d minuty</item>
    <item quantity="many">%d minut</item>
    <item quantity="other">%d minuty</item>
</plurals>
```

In locodeck, a plural is one ICU message: `{count, plural, one {%d minuta} few {%d minuty} many {%d minut} other {%d minuty}}`. AI writes a sentence for every form the language has, so an English `one` and `other` become the four of Polish.

## What stays as it is

- Comments, order and spacing
- Placeholders such as `%1$s`, tags such as `<b>…</b>`, and CDATA sections
- Strings marked `translatable="false"` and references such as `@string/app_name`
- `string-array` items, which become `days[0]`, `days[1]` and so on

An array is written once all its items are translated.

## What is left out

Strings that differ by `product`, and arrays that mix texts with references. `push` names each one:

```text
en: 5 entries, 5 new keys, 5 inserted, 0 updated, 0 unchanged
  left out: tip (en): differs by product
```

`xliff:g` marks stay in your English file, and translations are written without them.

## Questions

### Can I keep the translations I already have?

Yes. `push` reads every `values-<lang>/strings.xml`. Add the languages first, with `locodeck languages add pl ja`.

### Is AI good enough to translate an Android app?

Good enough for a first draft. It reads the key, your notes and your glossary, and sees the screen only where a string has a screenshot, so have a person read the result before you ship.

### How large can strings.xml be?

Up to 10 MB. The dashboard and `locodeck push` send more than 2,000 strings in parts.
