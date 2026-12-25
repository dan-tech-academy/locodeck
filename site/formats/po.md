---
title: Translate PO files for gettext with AI
description: Translate PO files with AI, an agent or by hand. Plural forms, contexts, notes and source references stay in the file, and only the texts that differ change.
heading: msgid in. msgstr out.
label: Gettext .po
summary: Plurals, contexts and comments included.
updated: 2026-12-24
next: /docs/file-formats, /blog/icu-plurals-by-language, /formats/json
---

locodeck reads your PO files, translates what is missing and writes the texts back into the same files. The `msgid` is the key and the `msgstr` the text. Comments, source references, flags and the order of the entries stay.

```po
#. Title of the stop screen
#: src/stop.py:12
msgid "Next bus"
msgstr "Nächster Bus"

#: src/stop.py:20
#, python-format
msgid "%d stop"
msgid_plural "%d stops"
msgstr[0] "%d Halt"
msgstr[1] "%d Halte"
```

## Three commands

```bash
locodeck init --project my-app --format po
locodeck push
locodeck pull
```

The files are expected as `locales/en.po`, `locales/de.po` and so on. For another folder, add `--dir` to `init`. A file in another place goes in by its name:

```bash
locodeck push --file locale/de/LC_MESSAGES/messages.po --lang de
locodeck pull --file locale/de/LC_MESSAGES/messages.po --lang de
```

## English in the msgid

In most gettext projects, English stands in the `msgid` and its `msgstr` is empty. In the file of your base language, locodeck then takes the `msgid` as the text, so you can push the template as it is:

```bash
locodeck push --file messages.pot --lang en
```

A `msgid` that looks like a name, such as `home.title`, is not taken for a text.

## Plurals

A plural is one ICU message in locodeck, such as `{count, plural, one {# Halt} other {# Halte}}`. The `#` is the `%d` of the file, and a number with a name, such as `%(count)d`, stays as it is. On the way out, each form goes to the number that the `Plural-Forms` line of the file gives it. A new file gets the line of its language, so Polish has three forms and Japanese one:

```po
"Plural-Forms: nplurals=3; plural=(n==1 ? 0 : n%10>=2 && n%10<=4 && (n%100<10 || n%100>=20) ? 1 : 2);\n"
```

Gettext has no forms for a `select`, a plural with an `offset` or a case such as `=0`. These stand in `msgstr` as the ICU message they are.

## What push leaves out

- Entries marked `fuzzy`, as `msgfmt` does it. The project keeps the text it has. Once it has one, `pull` writes that and takes the mark away.
- Entries that are no longer in use, which begin with `#~`. They stay in the file.

A `#.` comment becomes the description of a key that has none, where translators and [AI translation](/docs/ai-translation) read it.

## The same msgid twice

A `msgctxt` becomes part of the key, so two entries with one `msgid` stay apart. This one has the key `menu␄Open`:

```po
msgctxt "menu"
msgid "Open"
msgstr "Öffnen"
```

The sign in the middle is U+2404. gettext itself uses a character that cannot be seen.

Up to version 0.4.1 such an entry had the key `Open`. That key stays in your project with its translations, also with `--prune`, and the new one starts empty. Copy the translations over, then delete the old key.

## Questions

### Does it work with Django and Python?

Yes, with plurals and contexts. The [checks](/docs/review-and-qa#qa-checks) compare placeholders such as `%s`, `%d` and `%(name)s` with the base text.

### Do I still need msgfmt?

Yes. locodeck returns `.po` files, and you compile them to `.mo` as before.

### Do I still need msgmerge?

Only to bring new strings of your code into the files, as before. Texts from locodeck go into the files without it.

### Does a self-hosted instance do all of this?

From version 0.10.0. An older one refuses plurals and writes each file anew, without its comments.
