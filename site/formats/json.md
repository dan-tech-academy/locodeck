---
title: Translate JSON locale files, nested or flat
description: Push locales/en.json, translate the gaps and pull one JSON file per language. Works with nested keys, flat keys and i18next namespaces.
heading: Nested or flat, JSON either way.
label: JSON
summary: One file per language, nested or flat.
updated: 2026-12-24
next: /docs/quick-start, /features/github-actions, /formats/xliff
---

To translate JSON locale files, push `locales/en.json` to locodeck, fill in the other languages and pull. You get one file per language, with nested keys like yours or with flat ones.

```json
{
  "stop": {
    "next": "Next bus",
    "wait": "in {min} min"
  },
  "nav": {
    "map": "Map"
  }
}
```

JSON is the default, so no command needs a format:

```bash
locodeck init --project my-app
locodeck push
locodeck pull
```

## The same strings, flat

Add `--format flat-json` to `init` when your keys have dots in them. `locales/ja.json` is then:

```json
{
  "nav.map": "地図",
  "stop.next": "次のバス",
  "stop.wait": "あと{min}分"
}
```

## A folder per language

i18next often keeps `public/locales/en/common.json`. Name the file, its language and a namespace:

```bash
locodeck push --file public/locales/en/common.json \
  --lang en --namespace common
locodeck pull --file public/locales/ja/common.json \
  --lang ja --namespace common
```

## What pull does to the file

- It writes the file anew, with two spaces of indentation and keys sorted by name. Expect one large diff, then small ones.
- It leaves out strings without a translation, so your app can fall back to English.
- It writes characters such as `あ` as they are, not as escapes.
- A key can be a text or a group, not both. With `nav` and `nav.map` in one project, you get `{"nav": "Go", "nav.map": "Map"}`, and a push reads that back as the same two keys. If your framework does not, use flat JSON.

## What the parser refuses

- Arrays, numbers, `true` and `null`. The error names the key, and nothing of that file is stored.
- Texts with a brace that never closes.

## Questions

### Do i18next plurals work?

`stops_one` and `stops_other` go through as two ordinary keys. A language with more forms needs its extra keys added by hand.

### Does it work with next-intl or FormatJS?

Yes. Their ICU messages are stored as one text each and come back unchanged. That includes `offset:1` and quoted braces such as `'{'`. A plural or `select` without `other` is refused, as those libraries do, and the file with it.

### Can locodeck read YAML or TypeScript files?

No. Convert them to JSON first, or let a coding agent do that when it [sets up the project](/docs/agent-setup).

### How many strings fit in one file?

With `locodeck push`, any number: more than 2,000 go up in parts. In the dashboard a file holds up to 2,000.
