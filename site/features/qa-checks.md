---
title: Check placeholders in translations automatically
description: Find translations that lost {min}, %1$s or %@, gained a placeholder, end in a stray space or grew far too long, in the dashboard, a terminal or your agent.
heading: Lost a {min}?
label: QA checks
summary: Placeholders, plural forms, spaces and length.
updated: 2026-12-24
next: /docs/review-and-qa, /features/review, /blog/icu-plurals-by-language
art: catch
---

locodeck can check placeholders in translations against the source text: it finds a lost `{min}`, an extra `%s` or a `%d` that became `%@`. It also points out plural forms the language needs and the translation lacks, stray spaces and texts that grew far too long.

```text
$ locodeck qa --lang ja
stop.wait [ja]
  missing_placeholder: {min}
```

## What gets caught

| Check | Source | Translation |
|---|---|---|
| Missing placeholder | `in {min} min` | `あと分` |
| Extra placeholder | `in {min} min` | `あと{minute}分` |
| Wrong type | `%1$s of %2$d` | `%2$s / %1$s` |
| Missing plural form | `one` and `other` in English | Polish without `few` and `many` |
| Unknown plural form | `one` | `eins` |
| Space at the end | `Save` | `Lưu` with a space after it |
| Much longer | `OK` | 51 characters or more |

Moving `%1$s` and `%2$d` around is fine, since they are numbered. A placeholder inside the forms of a plural is compared too. For the length, a translation may have five times the characters of its source plus 40.

Some mistakes never get that far. A text with a brace that does not close, or a plural or `select` without `other`, is refused when you save it. One that is in your project from before is listed as broken.

## Where you see it

- In the dashboard, on the row. In the open string, each missing placeholder is a button that puts it back.
- In a terminal, with `locodeck qa --lang ja`. It reads every string, as the dashboard does.
- In your agent, with `run_qa` over [MCP](/features/mcp-server).

The checks advise. They do not block a save, a push or a pull.

## What they do not look at

- Meaning, spelling and tone. That is what [review](/features/review) is for.
- Tags such as `<b>`.
- Placeholders written as `%(name)s` or `:name`.
- [Your glossary](/docs/glossary). A translation that uses another word than yours is not reported.

## Questions

### Which placeholder styles are checked?

`{name}`, `{{name}}`, `%{name}`, and the printf style of Android and iOS, such as `%s`, `%1$d`, `%@` and `%lld`.

### Can a failed check stop my build?

Not on its own, since `locodeck qa` exits with 0 either way. Run it with `--json` and let your script fail when `data` is not empty.

### Do I have to turn the checks on?

No. They run on every project and every plan, whenever you open a language or ask for them.

### Do the checks find AI mistakes?

A built-in AI translation that lost a placeholder or a plural form is not stored in the first place. The checks find those slips in what an agent or a person wrote. They cannot tell a wrong word from a right one.
