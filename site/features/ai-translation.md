---
title: AI translation for app strings, ready to review
description: Fill every missing app string with a small open model, then read and approve the drafts. Free has 100 AI credits a month, one per word and language.
heading: Fill the gaps. Then read them.
label: AI translation
summary: A first draft for every empty string.
updated: 2026-12-24
next: /docs/ai-translation, /features/mcp-server, /features/qa-checks
art: fill
---

AI translation in locodeck fills every empty string of a language from your base language, with one button or one command. It runs on a small open model, so take the result as a draft and have someone read it.

## One button, or three lines

In the dashboard, press Fill on a language. In a terminal:

```bash
locodeck translate --lang ja
locodeck qa --lang ja
locodeck pull --lang ja
```

`translate` needs your account login or a key with the `translate` scope; the key saved by `login --project` only reads and writes. Only empty strings are filled, and machine texts carry a mark until someone rewrites them.

## What the model does not know

The model is `m2m100-1.2b`, which covers about 100 languages and runs on Cloudflare Workers AI. It gets one text at a time and nothing else.

- It does not see the screen, the key or the string next to it. "Open" may come back as the verb or the adjective.
- It can lose or translate a placeholder. [The checks](/features/qa-checks) find a missing `{min}`.
- It gets a plural message as plain text and can break it. A broken one is not stored and costs nothing, but it stays missing, so write plurals yourself.
- It knows languages, not regions. `pt-BR` and `pt-PT` get the same Portuguese, `zh-Hans` and `zh-Hant` the same Chinese.

## When you want better

Connect an AI agent to [the MCP server](/features/mcp-server). It can look at your code, follow your wording and write whole plural messages, and it uses no AI credits. Read those texts too.

## What it costs

One AI credit is one source word in one language. "Next bus" into five languages takes 10 credits.

| Plan | AI credits a month |
|---|---|
| Free | 100 |
| Plus, $9 | 1,000 |
| Pro, $29 | 10,000 |

The hosted instance also has a daily limit that all accounts share. Strings that do not fit stay empty, and you can run the command again the next day. [Prices](/pricing) has the credit packs.

## Questions

### Is AI translation good enough to publish?

Not unread. Treat every text as a draft, and let a speaker of the language approve it before a release.

### Can new strings be translated on their own?

Yes, with `locodeck settings --auto-mt on`. It covers English texts saved in the dashboard, over the API or MCP; after a file push, run `locodeck translate`.

### Will it overwrite my translations?

No. Fill and `locodeck translate` skip every string that has a text.

### Can I use Claude or ChatGPT instead?

Yes, as an agent over MCP. The Fill button always uses the built-in model.
