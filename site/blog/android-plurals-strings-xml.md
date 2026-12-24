---
title: Android plurals in strings.xml, by language
description: Which quantities each language needs in an Android plurals resource, why one is not the number 1, the mistakes that crash or mislead, and how to test them.
heading: One song, two songs, five piosenek.
label: Android plurals
summary: Which quantities each language needs, and why.
published: 2026-12-23
updated: 2026-12-24
next: /formats/android-strings-xml, /docs/mobile-files, /blog/icu-plurals-by-language
---

Give your English `strings.xml` the quantities `one` and `other` with `%d` in both, and give every other language exactly the quantities its grammar uses. Always include `other`: Android falls back to it, and throws an exception when it needs it and it is not there.

## The short version

```xml
<resources>
    <plurals name="songs_found">
        <item quantity="one">%d song found</item>
        <item quantity="other">%d songs found</item>
    </plurals>
</resources>
```

```kotlin
// in a composable
Text(pluralStringResource(R.plurals.songs_found, count, count))

// anywhere else
resources.getQuantityString(R.plurals.songs_found, count, count)
```

The count goes in twice. The first one picks the text, the second one fills `%d`. With only the first, the screen shows the characters `%d`.

## Which quantities each language needs

Android knows six: `zero`, `one`, `two`, `few`, `many` and `other`. [Its documentation](https://developer.android.com/guide/topics/resources/string-resource#Plurals) names them, and Unicode's [CLDR](https://cldr.unicode.org/index/cldr-spec/plural-rules) decides which a language uses. `getQuantityString` takes whole numbers only, so this table shows those.

| Languages | Quantities | Whole numbers |
|---|---|---|
| Chinese, Indonesian, Japanese, Korean, Thai, Vietnamese | `other` | all in `other` |
| English, German, Dutch, Swedish, Turkish | `one`, `other` | `one`: 1 |
| French, Brazilian Portuguese | `one`, `many`, `other` | `one`: 0, 1. `many`: 1,000,000 |
| Spanish, Italian | `one`, `many`, `other` | `one`: 1. `many`: 1,000,000 |
| Polish | `one`, `few`, `many`, `other` | `one`: 1. `few`: 2 to 4, 22 to 24. `many`: 0, 5 to 21 |
| Russian, Ukrainian | `one`, `few`, `many`, `other` | `one`: 1, 21, 31. `few`: 2 to 4, 22 to 24. `many`: 0, 5 to 20 |
| Czech, Slovak | `one`, `few`, `many`, `other` | `one`: 1. `few`: 2 to 4. `other`: 0, 5 and up |
| Slovenian | `one`, `two`, `few`, `other` | `one`: 1, 101. `two`: 2, 102. `few`: 3, 4, 103, 104 |
| Arabic | all six | `zero`: 0. `one`: 1. `two`: 2. `few`: 3 to 10. `many`: 11 to 99. `other`: 100 to 102 |

The numbers come from CLDR 48, tried one by one. Four rows need a word:

- Polish, Russian and Ukrainian use `other` for decimals such as 1.5, so no whole number reaches it. Write it anyway, as the fallback.
- Czech and Slovak use `many` for decimals. Android never picks it for a whole number, but lint asks for it.
- `many` in French, Spanish, Italian and Portuguese is for exact millions, as in "1 000 000 de chansons". It is newer than the others, and a phone that does not know it takes `other`.
- [CLDR 49](https://cldr.unicode.org/downloads/cldr-49), from October 2026, gives Vietnamese a `one` for 0 and 1. With only `other`, your text stays right on old and new phones.

## Why one is not 1

`one` is the name of a grammatical form. Russian uses that form for 1, 21, 31 and 101, and French uses it for 0 as well. A Russian text that says "Найдена одна песня" (one song found) in `one` tells a person with 21 songs that they have one.

This bites in English too. When a phone is set to Russian and your app has no Russian, Android shows your English strings but [picks the form](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/core/java/android/content/res/ResourcesImpl.java) by the rules of the phone's language. With "One song found" in the English `one`, that person reads it for 21 songs. With `%d`, they read "21 song found", which is clumsy and correct.

## Common mistakes

| Mistake | What people see | Who tells you |
|---|---|---|
| The number written out in `one` | "One song" for 21 songs | lint, [ImpliedQuantity](https://googlesamples.github.io/android-custom-lint-rules/checks/ImpliedQuantity.md.html) |
| `few` or `many` missing in Polish, Russian or Arabic | The `other` form, so wrong grammar for 2 or for 5 | lint, [MissingQuantity](https://googlesamples.github.io/android-custom-lint-rules/checks/MissingQuantity.md.html) |
| `other` missing | A crash, `Resources.NotFoundException`, at the first number without a form | neither lint nor the resource compiler |
| `zero` in English for an empty list | "0 songs found", because English never picks `zero` | lint, [UnusedQuantity](https://googlesamples.github.io/android-custom-lint-rules/checks/UnusedQuantity.md.html) |

The missing `other` is the dangerous one. Lint's [plural check](https://android.googlesource.com/platform/tools/base/+/refs/heads/mirror-goog-studio-main/lint/libs/lint-checks/src/main/java/com/android/tools/lint/checks/PluralsDetector.kt) does not look at `other`, so an English plural with only `one` passes it and fails at 2.

Lint reports a written out number only where `one` covers several numbers, as in Russian or Lithuanian. In English it says nothing, so put the `%d` there yourself.

Lint also reads the language from the folder. `values-pl` is Polish, but `values` has no language, so lint skips it until you add `tools:locale="en"` to `<resources>`.

For an empty list, use a string of its own and an `if (count == 0)`.

## Translate them

Tell the translator which numbers each form is for, not only its name. "`few`: 2, 3, 4, 22" is clear, and `few` alone reads like "a few". The result for Polish, in `values-pl/strings.xml`:

```xml
<resources>
    <plurals name="songs_found">
        <item quantity="one">Znaleziono %d piosenkę</item>
        <item quantity="few">Znaleziono %d piosenki</item>
        <item quantity="many">Znaleziono %d piosenek</item>
        <item quantity="other">Znaleziono %d piosenki</item>
    </plurals>
</resources>
```

Vietnamese or Japanese gets one `item` with `other`. Do not add a second to match English.

For one app and a language you can check yourself, that file is all you need. Edit it in Android Studio, or let a coding agent write it, and name the quantities in your prompt.

When translators work outside the repository, they need the plural as one text. In locodeck, `push` reads the resource as an ICU message:

```text
{count, plural, one {%d song found} other {%d songs found}}
```

The translator adds `few` and `many`, and `pull` writes one `item` for each into the right folder. Comments and order in your files stay. After you have [signed in](/docs/cli), it takes three commands:

```bash
locodeck init --project my-app --format android-xml
locodeck push
locodeck pull
```

locodeck refuses a plural without `other`, and [its checks](/docs/review-and-qa) report a `%d` that is missing from `other` and a quantity such as `few` that the language needs. They do not tell you that a number is written out in `one`. Lint does.

## Test them

1. Run [lint](https://developer.android.com/studio/write/lint). The first two mistakes in the table are errors there, and the report goes to `app/build/reports`.

```bash
./gradlew lintDebug
```

2. Test the numbers where forms change. An instrumented test can ask for any language, whatever the device is set to:

```kotlin
@Test
fun polishPlurals() {
    val app = ApplicationProvider.getApplicationContext<Context>()
    val config = Configuration(app.resources.configuration)
    config.setLocale(Locale.forLanguageTag("pl"))
    val pl = app.createConfigurationContext(config).resources

    fun found(n: Int) = pl.getQuantityString(R.plurals.songs_found, n, n)
    assertEquals("Znaleziono 1 piosenkę", found(1))
    assertEquals("Znaleziono 22 piosenki", found(22))
    assertEquals("Znaleziono 5 piosenek", found(5))
}
```

3. For every other language, try 0, 1, 2, 3, 5, 11, 21, 100 and 1,000,000. They reach every form that a whole number can have in the languages above.
