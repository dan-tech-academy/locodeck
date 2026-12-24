---
title: Translate PO files for gettext with AI
description: Translate PO files with AI, an agent or by hand. msgid is the key, msgstr the text. Plural entries are refused, and comments are not kept.
heading: msgid in. msgstr out.
label: Gettext .po
summary: Simple catalogs, without msgid_plural.
updated: 2026-12-24
next: /docs/file-formats, /blog/icu-plurals-by-language, /formats/json
---

locodeck can translate PO files that hold plain `msgid` and `msgstr` pairs. The `msgid` becomes the key and the `msgstr` the text. A file with plural entries is refused, so read the limits below before you start.

```po
#: src/stop.py:12
msgid "Next bus"
msgstr "Next bus"

#: src/stop.py:20
msgid "Remind me"
msgstr "Remind me"
```

## Give English a text first

In most gettext projects, English lives in the `msgid` and its `msgstr` is empty. locodeck would see English as untranslated and have nothing to translate from. `msgen`, a gettext tool, copies one to the other:

```bash
msgen messages.pot -o locales/en.po
locodeck init --project my-app --format po
locodeck push
locodeck pull
```

`locales/de.po` comes back with a UTF-8 header and its entries sorted by `msgid`:

```po
msgid ""
msgstr ""
"Content-Type: text/plain; charset=UTF-8\n"
"Language: de\n"

msgid "Next bus"
msgstr "Nächster Bus"
```

## What gets lost

- Comments and source references. Run `msgmerge de.po messages.pot -o de.po` after a pull to put the references back.
- Flags. An entry marked `fuzzy` is left out and named, as `msgfmt` does it, and locodeck keeps the text it has. If it has none, the next `pull` writes the file without that entry, so check your fuzzy entries first.

## The same msgid twice

A `msgctxt` becomes part of the key, so two entries with one `msgid` stay apart. This one has the key `menu␄Open`, and `pull` writes its `msgctxt` back:

```po
msgctxt "menu"
msgid "Open"
msgstr "Open"
```

The sign in the middle is U+2404. gettext itself uses a character that cannot be seen.

Up to version 0.4.1 such an entry had the key `Open`. That key stays in your project with its translations, also with `--prune`, and the new one starts empty. Copy the translations over, delete the old key, and run `locodeck pull` before the next push, so that your files no longer have it either.

## Plural entries

One `msgid_plural` stops the whole file, and the error names the entries. locodeck stores plurals as ICU messages, which `ngettext` cannot read. If your app depends on `ngettext`, keep those entries in a PO file of their own, outside locodeck.

## Questions

### Can I push the .pot file?

No, its `msgstr` lines are empty, so it creates keys without a text and clears English texts that are there. Push the file `msgen` makes from it.

### Does it work with Django and Python?

For entries without plurals, yes. The checks compare `%s` and `%d`, but not named ones such as `%(name)s`, so look at those yourself.

### Do I still need msgfmt?

Yes. locodeck returns `.po` files, and you compile them to `.mo` as before.

### Is there a better format for a new project?

If your framework can format ICU messages, use [JSON](/formats/json). Plurals then work in every language.
