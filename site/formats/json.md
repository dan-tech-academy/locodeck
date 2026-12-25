---
title: Translate JSON locale files, nested or flat
description: Push locales/en.json, translate the gaps and pull one JSON file per language. Works with nested keys, flat keys, i18next plurals and namespaces.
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

- Only the texts that differ change. The order of the keys and the indentation stay as they are.
- A new file has two spaces of indentation and its keys sorted by name.
- Strings without a translation are left out, so your app can fall back to English.
- Characters such as `あ` are written as they are, not as escapes.
- A key can be a text or a group, not both. With `nav` and `nav.map` in one project, a new file has `{"nav": "Go", "nav.map": "Map"}`, and a push reads that back as the same two keys. If your framework does not, use flat JSON. In a file that has the group `nav` already, the text `nav` is left out and named.

## What the parser refuses

- Arrays, numbers, `true` and `null`. The error names the key, and nothing of that file is stored.
- Texts with a brace that never closes.

## Questions

### Do i18next plurals work?

Yes, with `--format i18next`. `stops_one` and `stops_other` are then one plural in locodeck, and Polish comes back with `stops_few` and `stops_many` too. `{{name}}` is `{name}` in the project and `{{name}}` again in the file. See [i18next](/docs/file-formats#i18next).

### Does it work with next-intl or FormatJS?

Yes. Their ICU messages are stored as one text each and come back unchanged. That includes `offset:1` and quoted braces such as `'{'`. A plural or `select` without `other` is refused, as those libraries do, and the file with it.

### Can locodeck read YAML or TypeScript files?

[YAML](/docs/file-formats#yaml-and-rails), yes, that of Ruby on Rails included. A TypeScript file has to be JSON first, which a coding agent can do when it [sets up the project](/docs/agent-setup).

### How many strings fit in one file?

As many as 10 MB hold. The dashboard and `locodeck push` send more than 2,000 strings in parts.
