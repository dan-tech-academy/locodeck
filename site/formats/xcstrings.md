---
title: xcstrings translation tool for Xcode string catalogs
description: Translate Localizable.xcstrings with people, AI or an agent. locodeck reads every language in the catalog and writes translations back into the same file.
heading: One catalog, every language.
label: Xcode .xcstrings
summary: Plural variations go both ways.
updated: 2026-12-24
next: /docs/mobile-files, /formats/ios-strings, /blog/icu-plurals-by-language
---

locodeck is an xcstrings translation tool: it reads `Localizable.xcstrings`, lets people, AI or an agent fill in each language, and writes the translations into the same catalog. The rest of the file keeps the layout Xcode gave it.

```json
"Next bus" : {
  "comment" : "Title of the stop screen"
},
"Tramly" : {
  "shouldTranslate" : false
}
```

## After one pull

```json
"Next bus" : {
  "comment" : "Title of the stop screen",
  "localizations" : {
    "ja" : {
      "stringUnit" : {
        "state" : "translated",
        "value" : "次のバス"
      }
    }
  }
}
```

`Tramly` is marked as not for translation, so it never enters the project.

## Set it up

```bash
locodeck init --project my-app --format xcstrings
locodeck push
locodeck pull
```

Run it where `Localizable.xcstrings` is, or name that folder with `--dir`. One push reads all the languages in the catalog, and one pull writes them all. Every language in it has to be in the project; if one is missing, `push` stops and prints the command that adds it.

## Plurals and states

- Plural variations become one ICU message and come back as `one`, `few`, `other` and the rest.
- A text that Xcode marks `new` counts as missing.
- A text that changes in locodeck comes back as `translated`. Approvals stay in locodeck.
- A key that starts in locodeck is added as `manual`, the way Xcode marks strings a person added.

## Left out

Strings that vary by device and strings with `substitutions` stay in your catalog as they are. `push` lists them with the reason. ICU `select` messages and plurals with an `offset` have no place in a catalog, so `pull` leaves those out.

## Questions

### Can I translate InfoPlist.xcstrings as well?

Yes, by name: `locodeck push --file InfoPlist.xcstrings --namespace infoplist`, and `pull` with the same options.

### Will my Git diff be huge?

No. Only translations that differ change. The spaces around colons and the order of the strings stay.

### Can AI translate a string catalog?

Yes. Use the built-in [machine translation](/features/ai-translation), or let an agent write the texts over MCP. Have someone read them before release.

### Do translators see the comments from Xcode?

No. Comments stay in the catalog and are not copied to the project.
