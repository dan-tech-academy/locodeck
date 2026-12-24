---
title: Check placeholders in translations automatically
description: Find translations that lost {min}, %1$s or a tag, miss a plural form or grew too long. In the dashboard, your agent and CI, where an error stops the build.
heading: Lost a {min}?
label: QA checks
summary: Placeholders, tags, plurals, spelling and more.
updated: 2026-12-24
next: /docs/review-and-qa, /features/review, /blog/icu-plurals-by-language
art: catch
---

locodeck can check placeholders in translations against the source text: it finds a lost `{min}`, an extra `%s` or a `%d` that became `%@`. It also finds lost tags, missing plural forms, numbers, links and spaces that went wrong, and AI reads for spelling when you ask. Every check is on every plan.

```text
$ locodeck qa --lang ja
stop.wait [ja]
  error missing_placeholder: {min} is missing
```

## What gets caught

| Check | Source | Translation |
|---|---|---|
| Missing placeholder | `in {min} min` | `あと分` |
| Extra placeholder | `in {min} min` | `あと{minute}分` |
| Wrong type | `%1$s of %2$d` | `%2$s / %1$s` |
| Lost tag | `See <b>all</b>` | `Xem tất cả` |
| Tag that is not closed | `See <b>all</b>` | `Xem <b>tất cả` |
| Missing plural form | `one` and `other` in English | Polish without `few` and `many` |
| Lost number | `120 buses` | `xe buýt` |
| Other mark at the end | `Saved.` | `Đã lưu` |
| Two spaces | `Find a bus` | `Tìm  xe` |
| Too long | A limit of 10 characters | 11 or more |

Moving `%1$s` and `%2$d` around is fine, since they are numbered. `1,000.5` may become `1.000,5`, and a question in Japanese may end in `？`. The checks were measured on 302,829 translations that 13 open source projects ship: over all languages, each speaks up on less than 1 text of 100.

[Review and QA](/docs/review-and-qa#qa-checks) lists all 27.

## Error, warning or off

An error breaks the app or loses a part of the text. A warning is worth a look. You choose what each check is, for the project and for one language. A finding that is no mistake can be ignored, and one with a single right answer takes one press to fix.

## Where you see it

- In the dashboard, under the text and on a page of its own, by kind.
- In a terminal, with `locodeck qa`. An error ends it with exit code 1, so it stops a build.
- In your agent, with `run_qa` over [MCP](/features/mcp-server).

The checks do not block a save, a push or a pull. A text that no app can read, with a brace that does not close, is refused when you save it.

## What they do not find

- Whether a translation means what the source says, and tone. That is what [review](/features/review) is for.
- Every spelling mistake. AI reads for them when you ask, and [misses some](/docs/review-and-qa#let-ai-read-for-spelling-and-grammar), more in Vietnamese than in German.
- Placeholders written as `:name`.

## Questions

### Which placeholder styles are checked?

`{name}`, `{{name}}`, `%{name}`, `%(name)s`, and the printf style of Android and iOS, such as `%s`, `%1$d`, `%@` and `%lld`.

### Can a failed check stop my build?

Yes. `locodeck qa` ends with exit code 1 when it finds an error. With `--fail-on warning` a warning is enough, and with `--fail-on never` it only reports.

### Do I have to turn the checks on?

No. They run on every project and every plan, whenever you open a language or ask for them. Only spelling and grammar wait until you ask AI to read, for one credit per word.

### Do the checks find AI mistakes?

A built-in AI translation that lost a placeholder, a tag or a plural form is not stored in the first place. The checks find those slips in what an agent or a person wrote. Apart from a word of your glossary, they cannot tell a wrong word from a right one.
