---
title: AI translation for app strings, ready to review
description: Fill missing app strings with AI. On locodeck.app, a frontier model from Anthropic, OpenAI or Google has the last word. 1,000 credits to start.
heading: Fill the gaps. Then read them.
label: AI translation
summary: A first draft for every empty string.
updated: 2026-12-26
next: /docs/ai-translation, /features/mcp-server, /features/qa-checks
art: fill
---

AI translation in locodeck fills every empty string of a language from your base language, with one button or one command. On locodeck.app, a frontier model from Anthropic, OpenAI or Google has the last word, on every plan, up to a [daily limit](#what-it-costs). It gets what your screenshots show, what you say about your app and the words of your glossary, and what it writes is a draft for someone to read. A text you approved before is filled from [the memory](/docs/translation-memory) instead, without credits.

## One button, or three lines

In the dashboard, press Fill on a language. In a terminal:

```bash
locodeck translate --lang ja
locodeck qa --lang ja
locodeck pull --lang ja
```

`translate` needs your account login or a key with the `translate` scope; the key saved by `login --project` only reads and writes. Only empty strings are filled, and machine texts carry a mark until someone rewrites them.

## What it reads

| With each text | For example |
|---|---|
| Its key | `ticket.open` |
| The note on the key | Button that opens the ticket |
| Its screenshots | A button under the map |
| Strings near it | `ticket.title` and `ticket.close` |
| What you approved for the same text or one like it | Open tickets |
| What it said before you changed the source | Open ticket |
| Your note on the language | Say bạn, never quý khách. |
| What you say about your app | Bus tickets for commuters. Friendly, short sentences. |
| Its words in [your glossary](/docs/glossary) | Night Pass is never translated |

The history of a text says which of these were read for it, and which model wrote it.

## What comes back

- A sentence for every plural form the language has: four in Polish, from an English text with two.
- Every placeholder and tag. An answer that lost one is asked for once more. If it is still wrong, it is not stored and costs nothing.
- One way to speak to people in each language, such as "vous" in French, unless your note on the language names another.
- The language of the region, such as `pt-BR` or `pt-PT`.

In locodeck's own trial on 25 December 2026, 80 app texts that nobody had worked with before went into 4 languages, with the last word of a frontier model on all of them. 186 translations came out different from those of an older version, locodeck 0.7.0. Three AI models that did not know which was which preferred the new one in 69% of these pairs on average and the old one in 21%, and saw no difference in the rest.

## What it does not know

- Your code, and screens that nobody added a screenshot of.
- Whether it kept to your glossary. Before a text is stored, only a word that is never translated is checked. [The checks](/features/qa-checks) report the others.

## Bring your own agent

Connect your agent to [the MCP server](/features/mcp-server). It can look at your code and read all the translations you have, and it uses no AI credits. Read those texts too.

## What it costs

One AI credit is one source word in one language. "Next bus" into five languages takes 10 credits. Every account has 1,000 to start with, which do not expire, and the credits of its plan each month:

| Plan | AI credits a month |
|---|---|
| Free | 100 |
| Plus, $9 | 1,000 |
| Pro, $29 | 10,000 |

The hosted instance also has a [daily limit](/docs/plans-and-limits#rate-limits) of 3,000,000 characters for each account. The last word of a frontier model takes more of it, so you get it for up to about 5,000 words a day, each language counted. After those, the smaller model that writes the drafts goes on alone. Strings that do not fit stay empty, and you can run the command again the next day. [Prices](/pricing) has the credit packs.

## Questions

### Is AI translation good enough to publish?

Not unread. Treat every text as a draft, and let a speaker of the language approve it before a release.

### Where do my texts go?

To Cloudflare, and on locodeck.app also to Anthropic, OpenAI or Google, and to the next of them when one gives no answer. None of them trains AI on your texts: see [Privacy](/privacy).

### Can new strings be translated on their own?

Yes, with `locodeck settings --auto-mt on`. It covers texts of the base language that are saved in the dashboard, over the API or MCP; after a file push, run `locodeck translate`.

### Will it overwrite my translations?

No. Fill on a language and `locodeck translate` skip every string that has a text. Only Fill in a text that you opened writes that one anew.

### Can I use frontier models from Anthropic, OpenAI or Google?

Yes. On locodeck.app they have the last word on what Fill writes, up to a [daily limit](#what-it-costs), and you need no key or account with any of them. You can also connect your own agent, such as Claude, ChatGPT or Gemini CLI, to [the MCP server](/features/mcp-server): it reads your code too and uses no AI credits.
