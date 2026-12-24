---
title: Translate a Flutter app with Claude Code
description: Set up gen-l10n, write app_en.arb so an agent understands it, let Claude Code write the second language, and catch what flutter gen-l10n lets through.
heading: Your Flutter app, in a second language today.
label: Flutter with Claude Code
summary: From app_en.arb to a tested second language.
published: 2026-12-23
updated: 2026-12-24
next: /formats/flutter-arb, /docs/agent-setup, /blog/icu-plurals-by-language
---

Keep your English texts in `app_en.arb` with a description for each, let Claude Code write the second file while it reads your code, then let `flutter gen-l10n` and a short plural test judge the result. For one person and a few languages, one prompt does it, without any service.

This guide goes from English to Polish, because Polish has four plural forms and shows mistakes that Spanish or German would hide. The commands were run with Flutter 3.50.4.

## Set up gen-l10n

Flutter's own generator turns `.arb` files into a Dart class. The [Flutter guide](https://docs.flutter.dev/ui/internationalization) explains every option.

```bash
flutter pub add flutter_localizations:"{sdk: flutter}" intl:any
```

Add `generate: true` under `flutter:` in `pubspec.yaml`, then create `l10n.yaml` in the root of the project:

```yaml
arb-dir: lib/l10n
template-arb-file: app_en.arb
output-localization-file: app_localizations.dart
untranslated-messages-file: untranslated.json
```

The last line writes a list of what is still missing. You need it later.

## Write English for someone who cannot see the screen

This is `lib/l10n/app_en.arb`:

```json
{
  "@@locale": "en",
  "saveButton": "Save",
  "@saveButton": {
    "description": "Button under the form that edits a stop. A verb."
  },
  "welcomeBack": "Welcome back, {name}",
  "@welcomeBack": {
    "description": "Title of the home screen",
    "placeholders": {
      "name": { "type": "String", "example": "Ana" }
    }
  },
  "stopsLeft": "{count, plural, =0{Last stop} one{{count} stop left} other{{count} stops left}}",
  "@stopsLeft": {
    "description": "Under the bus number, while the bus is moving",
    "placeholders": {
      "count": { "type": "int" }
    }
  }
}
```

Two details matter more than they look:

- Write the number as `{count}`. Flutter prints a `#` as it is, although other ICU libraries put the number there.
- Use `one`, not `=1`. The generator turns `=1` into `one`, and in Russian `one` is also 21. A text such as `=1{One stop left}` then appears for 21 stops.

## One prompt is enough for a small app

Open Claude Code in the project and paste this:

```text
Translate this app into Polish.

1. Read lib/l10n/app_en.arb, with its descriptions. For each key, look up
   where lib/ uses it, so you know if it is a button, a title or a sentence.
2. Write lib/l10n/app_pl.arb with "@@locale": "pl" and every key. Leave out
   the entries that start with @.
3. Keep placeholders such as {name} as they are. Give plurals the forms
   Polish needs: one, few, many and other. Write the number as {count}, not #.
4. Use the same word for the same thing everywhere, and list the words you
   chose for stop, line and departure.
5. Run flutter gen-l10n and fix what it reports. untranslated.json has to be {}.
```

The file should look like this:

```json
{
  "@@locale": "pl",
  "saveButton": "Zapisz",
  "welcomeBack": "Witaj ponownie, {name}",
  "stopsLeft": "{count, plural, =0{Ostatni przystanek} one{Został {count} przystanek} few{Zostały {count} przystanki} many{Zostało {count} przystanków} other{Zostało {count} przystanku}}"
}
```

Read it, then commit it like any other code. The list of words from step 4 belongs in your `CLAUDE.md`, so the next session uses the same ones.

## Use a project once other people join

Files stop being enough when a translator without Git joins, when an iOS or web app needs the same texts, or when you want to know who changed a line. Then keep the strings in a translation tool and let the agent work there.

With locodeck, open a project without strings, press Ask your agent and paste the prompt into Claude Code. It installs the CLI, asks for your approval in the browser, finds your `.arb` files and pushes them. [Agent setup](/docs/agent-setup) shows each step. By hand it is this:

```bash
curl -fsSL https://locodeck.app/install.sh | sh
locodeck login --project my-app
locodeck login --project my-app --wait
locodeck init --project my-app --format arb
locodeck languages add pl
locodeck push
claude mcp add locodeck -- locodeck mcp --project my-app --base-url https://locodeck.app
```

The first `login` prints a link and a code for you to approve, and the second waits and saves the key. Start Claude Code again and ask:

```text
Translate everything that is missing in Polish in locodeck. Read the
descriptions in lib/l10n/app_en.arb and the code that uses each key first.
Then run the QA checks and fix what they find.
```

The push also gave each description to its key, so a translator sees it in the project. The prompt still points to the file, where the code is close by. Bring the result home with `locodeck pull`. It writes `app_pl.arb` and turns each `#` back into `{count}`.

## Check the result

`flutter gen-l10n` finds broken syntax. It does not compare a translation with its source, so some mistakes pass:

| Mistake in `app_pl.arb` | What gen-l10n does |
|---|---|
| A message is missing | Lists it in `untranslated.json` |
| A plural without `other` | Stops with an ICU Syntax Error |
| `{name}` became `{imie}` | Passes. The method now wants a second value, so the code that calls it stops compiling |
| `{name}` is gone | Passes. The app greets nobody |
| `#` in place of `{count}` | Passes. The app shows a # |

For the last two you need another check. If the strings are in locodeck, `locodeck qa --lang pl` names a lost placeholder:

```text
welcomeBack [pl]
  error missing_placeholder: {name} is missing
```

It names a missing `few` too, as `missing_plural_form`. No tool tells you that a form holds the wrong ending, so test the numbers. Put this in `test/l10n_test.dart`, with your own package name:

```dart
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:my_app/l10n/app_localizations.dart';

void main() {
  test('Polish plurals', () {
    final pl = lookupAppLocalizations(const Locale('pl'));
    expect(pl.stopsLeft(0), 'Ostatni przystanek');
    expect(pl.stopsLeft(1), 'Został 1 przystanek');
    expect(pl.stopsLeft(2), 'Zostały 2 przystanki');
    expect(pl.stopsLeft(5), 'Zostało 5 przystanków');
    expect(pl.stopsLeft(22), 'Zostały 22 przystanki');
  });
}
```

Run it with `flutter test`. For another language, take the numbers from the [table of plural forms](/blog/icu-plurals-by-language#the-table).

## When the English changes

A new key shows up in `untranslated.json`. A changed one does not: the generator sees that Polish has a text, and cannot know that it belongs to an older sentence. Ask for it in the same commit:

```text
I changed texts in lib/l10n/app_en.arb. Look at git diff for that file, update
the same keys in every other .arb file, and leave all other keys alone.
```

locodeck does not mark such a translation as old either. When the meaning changes, and not only the wording, give the text a new key. Then every language lists it as missing.

## Before you ship

1. Give `MaterialApp` the generated lists: `AppLocalizations.localizationsDelegates` and `AppLocalizations.supportedLocales`. A new `.arb` file then needs no other code.
2. For iOS, add the language to the project in Xcode, as the Flutter guide [describes](https://docs.flutter.dev/ui/internationalization#localizing-for-ios-updating-the-ios-app-bundle). The App Store reads the list of languages from there.
3. Set `locale: const Locale('pl')` on `MaterialApp` for a moment and walk through the app. Look for cut texts on buttons and tabs.
4. Ask someone who speaks the language to read the main screens. The checks above see forms and placeholders. They do not see that a sentence sounds odd.
