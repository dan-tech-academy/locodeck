---
title: ICU plurals by language: forms and examples
description: Which plural forms 22 languages need, with example numbers from CLDR 48, the ICU syntax, how to nest select, and mistakes translators and machines make.
heading: How many ways can you say three files?
label: ICU plurals by language
summary: 22 languages, every form, with numbers.
published: 2026-12-23
updated: 2026-12-26
next: /blog/android-plurals-strings-xml, /docs/ai-translation, /features/qa-checks
---

An ICU plural message needs one text for each form its language uses, and always one for `other`. English has two forms, Japanese one, Russian four and Arabic six, so a good translation often has more or fewer forms than its source.

## The syntax

```text
{count, plural, =0 {No files} one {# file} other {# files}}
```

- `count` is the value your app passes.
- `one` and `other` are forms. There are six names: `zero`, `one`, `two`, `few`, `many` and `other`. Unicode's [CLDR](https://cldr.unicode.org/index/cldr-spec/plural-rules) says which of them a language uses, and for which numbers.
- `=0` matches the number 0 and nothing else. It goes before the forms.
- `#` prints the number the way the language writes it, so 1000 becomes 1,000 in English.
- `other` is required. [ICU](https://unicode-org.github.io/icu/userguide/format_parse/messages/) defines the format, and libraries refuse a plural without it.

The names are labels, not amounts. `few` does not mean "a few": in Polish, 22 is `few` and 12 is `many`.

## The table

Each cell holds the first whole numbers that take the form. Where no whole number does, it holds a decimal. A `-` means that the language does not use the form.

| Language | zero | one | two | few | many | other |
|---|---|---|---|---|---|---|
| Japanese `ja` | - | - | - | - | - | 0, 1, 2 |
| Vietnamese `vi` | - | - | - | - | - | 0, 1, 2 |
| Indonesian `id` | - | - | - | - | - | 0, 1, 2 |
| English `en` | - | 1 | - | - | - | 0, 2, 3 |
| German `de` | - | 1 | - | - | - | 0, 2, 3 |
| Turkish `tr` | - | 1 | - | - | - | 0, 2, 3 |
| Hindi `hi` | - | 0, 1 | - | - | - | 2, 3, 4 |
| French `fr` | - | 0, 1 | - | - | 1,000,000 | 2, 3, 4 |
| Spanish `es` | - | 1 | - | - | 1,000,000 | 0, 2, 3 |
| Italian `it` | - | 1 | - | - | 1,000,000 | 0, 2, 3 |
| Hebrew `he` | - | 1 | 2 | - | - | 0, 3, 4 |
| Czech `cs` | - | 1 | - | 2, 3, 4 | 1.5 | 0, 5, 6 |
| Polish `pl` | - | 1 | - | 2, 3, 4 | 0, 5, 6 | 1.5 |
| Russian `ru` | - | 1, 21, 31 | - | 2, 3, 4 | 0, 5, 6 | 1.5 |
| Croatian `hr` | - | 1, 21, 31 | - | 2, 3, 4 | - | 0, 5, 6 |
| Romanian `ro` | - | 1 | - | 0, 2, 3 | - | 20, 21, 22 |
| Lithuanian `lt` | - | 1, 21, 31 | - | 2, 3, 4 | 1.5 | 0, 10, 11 |
| Latvian `lv` | 0, 10, 11 | 1, 21, 31 | - | - | - | 2, 3, 4 |
| Slovenian `sl` | - | 1, 101, 201 | 2, 102, 202 | 3, 4, 103 | - | 0, 5, 6 |
| Irish `ga` | - | 1 | 2 | 3, 4, 5 | 7, 8, 9 | 0, 11, 12 |
| Welsh `cy` | 0 | 1 | 2 | 3 | 6 | 4, 5, 7 |
| Arabic `ar` | 0 | 1 | 2 | 3, 4, 5 | 11, 12, 13 | 100, 101, 102 |

The table was made with `Intl.PluralRules` in Node.js 22.23.5, which carries ICU 78.3 and CLDR 48. It covers cardinal numbers, the ones that count things. Unicode's [chart](https://www.unicode.org/cldr/charts/latest/supplemental/language_plural_rules.html) has every language, by the newest rules.

> [CLDR 49](https://cldr.unicode.org/downloads/cldr-49), from October 2026, gives Vietnamese a `one` for 0 and 1. A text with only `other` stays right, because a missing form falls back to it. The other 21 rows are the same in both versions.

A few rows surprise people:

- French and Hindi put 0 in `one`. So does Brazilian Portuguese, but not the Portuguese of Portugal.
- French, Spanish and Italian use `many` for exact millions, because a word comes in between: "1.000.000 de archivos".
- Czech and Lithuanian use `many` only for decimals. Polish and Russian keep `other` for them.
- In Latvian, `zero` is also 10 to 20, and then 30, 40 and every ten.

## Ask your own runtime

Rules change now and then, as they did for Vietnamese, and your app follows the version it ships with. In a browser or in Node.js:

```js
const rules = new Intl.PluralRules("pl");
console.log(rules.resolvedOptions().pluralCategories);
for (const n of [0, 1, 2, 5, 22, 1.5]) console.log(n, rules.select(n));
```

```text
[ 'few', 'many', 'one', 'other' ]
0 many
1 one
2 few
5 many
22 few
1.5 other
```

## Nest a plural in a select

`select` chooses by a word, such as a role or a gender. ICU's advice is to put `select` outside and `plural` inside, and to write whole sentences in every branch:

```text
{role, select,
  owner {{count, plural, one {You own # project} other {You own # projects}}}
  other {{count, plural, one {You work in # project} other {You work in # projects}}}
}
```

`select` needs `other` too. Its keywords are yours, so a translator must leave them alone, and may add plural forms inside each branch.

The branches multiply. Three roles and four Polish forms are twelve sentences. When it gets there, use one key for each role, which is easier to translate and to test.

## Mistakes translators and machines make

### The forms of the source are copied

English has `one` and `other`, so the Polish text gets `one` and `other`. It looks complete and no library complains, but 2 and 5 need different words, so one of them is wrong. A machine does this easily: the text arrives with two forms, and nothing says that four are needed.

### A number is written out in a form

"Один файл" (one file) in the Russian `one` also appears for 21 files. Keep `#` in every form. If you want words for a single number, use `=1`, and keep `one` as well.

### =1 takes the place of one

With `=1`, `few`, `many` and `other` but no `one`, Russian has nothing for 21 and falls to `other`: "21 файла" in place of "21 файл".

### The keywords are translated

`other` becomes the German `andere`, and the message no longer parses. A machine that gets the message as plain text cannot tell a keyword from a word.

### An apostrophe eats a placeholder

In ICU, a straight apostrophe before a brace starts quoted text. The French `L'{name}` prints the characters `L{name}`. Write the curly one, `L’{name}`, which is also the right character in print.

### The sentence is cut into pieces

`You have {count, plural, one {# item} other {# items}} in your cart` leaves no room for a language that changes the verb or the word order. Put the whole sentence in each form.

## Test ten numbers

The numbers 0, 1, 1.5, 2, 3, 5, 6, 7, 11 and 1,000,000 reach every form in the table. Add 21, which finds a number written out in `one`, and run them through the library your app uses. This one uses [intl-messageformat](https://formatjs.github.io/docs/intl-messageformat/):

```js
import { IntlMessageFormat } from "intl-messageformat";

const text = "{count, plural, one {# plik} few {# pliki} many {# plików} other {# pliku}}";
const message = new IntlMessageFormat(text, "pl");
for (const count of [0, 1, 1.5, 2, 5, 21, 22]) console.log(message.format({ count }));
```

Someone who speaks the language sees a wrong ending in that list at once.

## Where a tool helps

For two or three languages, this table and that loop are enough. With more, let the place where translations are written refuse the worst ones.

locodeck refuses a plural without `other` and braces that do not close. [Its checks](/docs/review-and-qa) name a placeholder that got lost, a form such as `few` that the language needs, and a keyword that was translated. They do not see a wrong ending or a number written out in `one`, so keep the loop.

If a model translates for you, put the forms in the request: "Polish needs one, few, many and other. Keep # in each." An [agent with access to your strings](/blog/mcp-for-localization) can look at the table and run the loop by itself.
