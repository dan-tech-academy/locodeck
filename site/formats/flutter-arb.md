---
title: Flutter ARB file translation with AI and review
description: Push app_en.arb, translate it with AI, an agent or a person, and pull one ARB file per language for gen-l10n. Your @ metadata stays in the file.
heading: app_en.arb in. app_pl.arb out.
label: Flutter .arb
summary: Metadata stays, ICU plurals included.
updated: 2026-12-24
next: /docs/mobile-files, /blog/translate-flutter-app-claude-code, /docs/ai-translation
---

Flutter ARB file translation with locodeck takes one push and one pull. It reads `lib/l10n/app_en.arb`, and after translation it writes `app_pl.arb`, `app_ja.arb` and so on, ready for `gen-l10n`.

```json
{
  "@@locale": "en",
  "nextBus": "Next bus",
  "@nextBus": {
    "description": "Title of the stop screen"
  },
  "wait": "in {min} min"
}
```

## Run it in your Flutter project

```bash
locodeck init --project my-app --format arb
locodeck push
locodeck pull
flutter gen-l10n
```

New files follow the names that are there. If yours is `intl_en.arb`, Brazilian Portuguese becomes `intl_pt_BR.arb`, with `"@@locale": "pt_BR"` inside.

## Plurals are ICU on both sides

An English `{n, plural, one{1 stop} other{{n} stops}}` needs four forms in Polish. `pull` writes them as Flutter reads them:

```json
{
  "@@locale": "pl",
  "nextBus": "Następny autobus",
  "stops": "{n, plural, one {{n} przystanek} few {{n} przystanki} many {{n} przystanków} other {{n} przystanku}}"
}
```

A translator may type `#` for the count, as ICU allows. Flutter would print that sign as it is, so `pull` turns it into `{n}`.

## Descriptions go along

The `description` in `@nextBus` becomes the description of the key, where translators, agents and [AI translation](/docs/ai-translation) see it. A key that has one already keeps it, and a new one is cut at 1,000 characters.

## What locodeck leaves alone

- `@nextBus` and every other metadata entry in your file. New files start without them.
- `@@locale` and the order of your keys.
- `select` messages, which go in and out as they are.

Names have to be valid in Dart. A key such as `home.title` is fine in locodeck, but `pull` leaves it out of the ARB file and tells you.

## Questions

### Does locodeck replace gen-l10n?

No. It fills the `.arb` files, and Flutter generates the Dart code from them as before.

### Can Claude Code translate my ARB files?

Yes. Connect it to [the MCP server](/features/mcp-server) and it can read the missing strings and write the translations, plurals included.

### My ARB files are in another folder. What now?

Pass it once: `locodeck init --project my-app --format arb --dir assets/l10n`.

### What if a translation loses a placeholder?

The checks report it as missing, for example `{min}`, in the dashboard and with `locodeck qa --lang pl`.
