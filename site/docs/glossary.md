---
title: Glossary: keep names, translate terms your way
description: Tell AI which words to leave alone and how to translate your own terms. How to add them, what AI does with them, and the check that finds a slip.
heading: Your words, your way.
label: Glossary
summary: Names to keep, terms with one translation.
updated: 2026-12-24
next: /docs/ai-translation, /docs/review-and-qa, /docs/mcp
---

The glossary of a project holds the words AI must not translate, such as the name of your product, and the words it should always translate your way. Every project has one, on every plan, with up to 500 words.

## Add a word

1. Open Strings and press Glossary. Settings has a tile that leads there too.
2. Press New word and write the word as your base language has it. Add a note if it can mean two things.
3. Turn on Never translated for a name. For any other word, write its translation in the languages you know. The rest can wait.

| Word | Note | In the translation |
|---|---|---|
| Night Pass | | Never translated |
| stop | Where a bus stops | Vietnamese: trạm |

Press a word to change it. Everyone who works in the project can edit the glossary, and its words do not count toward the words of your plan.

## What AI does with it

When a text holds a word of the glossary, AI gets that word, its note and its translation along with the text. Capital letters make no difference, and an English plural such as "stops" is found too.

- A word that is never translated has to come back as it is. If it does not, AI is asked once more, and if it is still missing nothing is stored.
- A translation may change its ending to fit the sentence, as many languages need.
- Only texts translated from now on follow a change. For one that is there, open it and press Fill.

The check `glossary_term` reports a translation that uses other words than yours, whether AI or a person wrote it. Words in the address of a link do not count, and in Markdown code only those that are never translated. `locodeck qa` lists them, as a warning unless you [choose otherwise](/docs/review-and-qa#choose-what-matters).

## In an open text

Open a translation on Strings, and the words of the glossary that its base text holds are buttons under it. Press one to put it in.

## From a terminal

```bash
locodeck glossary set stop --lang vi --text "trạm" --note "Where a bus stops"
locodeck glossary set "Night Pass" --keep
locodeck glossary
locodeck glossary rm stop
```

`set` adds a word or changes the one that is there, one language at a time. [The CLI](/docs/cli) needs an instance with version 0.6.0 or newer for this.

## From your code or an agent

| Do this | REST API | MCP tool |
|---|---|---|
| Read all of it | `GET /v1/projects/:slug/glossary` | `get_glossary` |
| Add, change and delete words | `PATCH /v1/projects/:slug/glossary` | `update_glossary` |

One change adds or edits up to 100 words and deletes up to 100, all of them or none:

```bash
curl -X PATCH https://locodeck.app/v1/projects/my-app/glossary \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"set": [{"term": "Night Pass", "keep": true}, {"term": "stop", "translations": {"vi": "trạm"}}]}'
```

An agent that writes translations itself, with `set_translations`, has to read the glossary first, so ask it to. It can also add the words of a list you have in a file. [The REST API](/docs/rest-api) and [the MCP server](/docs/mcp) have the details.

## Limits

| What | At most |
|---|---|
| Words in a project | 500 |
| A word, and its translation in each language | 100 characters |
| A note | 200 characters |
