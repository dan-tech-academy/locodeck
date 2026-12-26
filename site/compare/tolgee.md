---
title: Tolgee alternative with every feature on every plan
description: 5 people with 100,000 words pay $45 a month on locodeck and $119 on Tolgee. QA checks, a shared memory and delivery within a minute are on every plan.
heading: Every feature, for less than half.
label: locodeck vs Tolgee
summary: Every feature on every plan, from $0.
updated: 2026-12-26
rival: Tolgee
checked: 2026-12-25
cost: 5 people, 100,000 words, a month
ours: $45
theirs: $119
next: /pricing, /docs/quick-start, /features/mcp-server
---

locodeck is an open source alternative to Tolgee for teams that ship apps. Five people with 100,000 words pay $45 a month, against $119 on Tolgee's Translate plan, and no feature waits behind a bigger plan.

## Why locodeck

### Every feature on every plan

QA checks and a memory over all your projects come with the free plan. In Tolgee both start with Optimise, $220 a month at 100,000 words.

### Live within a minute

A changed text is in your app within a minute, and one press brings back any of the last 50 versions. Tolgee's docs give a change up to 15 minutes, usually less, and name no way back.

### About a quarter of the JavaScript

[The React package](/docs/react#size) is 6.6 kB with plurals, dates and rich text. Tolgee's is 25.7 kB for the same.

### Fix a text on the live site

With React, hold Alt, press the text and sign in. Nobody has to install a browser extension.

### Mistakes can be taken back

Bulk actions have an undo for 24 hours, and deleted strings wait 30 days in the trash. Tolgee keeps them for 7, and its docs name no undo.

### Host it for any number of people

MIT, on your own Cloudflare account, without a seat limit. Tolgee on your own server is free up to 10 seats.

## Side by side

| | locodeck | Tolgee |
|---|---|---|
| 5 people, 100,000 words | $45 a month on Plus | $119 a month on Translate |
| 10 people, 100,000 words | $90 a month on Plus | $119 a month on Translate |
| [QA checks](/docs/review-and-qa#qa-checks) | Every plan: 27 kinds, such as placeholders, tags, plural forms, numbers and links; AI reads for spelling and grammar | From Optimise, $220 a month at 100,000 words |
| [Translation memory](/docs/translation-memory) | Every plan, over all your projects, with TMX files in and out | One for each project on every plan, shared ones from Optimise |
| Glossary | Every plan | From Translate |
| [Strings from a CDN](/docs/delivery) | Every plan, up to 10 addresses a project, live within a minute, with the last 50 versions of 90 days to go back to | One on Free, several from Optimise. A change can take up to 15 minutes, usually less. |
| [React and Next.js](/docs/react#size) | 6.6 kB | 25.7 kB for the same |
| [Editing on the page](/docs/in-context-editing) | On your public React site with nothing but your sign-in, or with a script on any page | On your public site with its browser extension, or with its tools for those you let in |
| MCP server | 37 tools, sign in or use a key | 26 tools, sign in or use a key |
| AI translation | On locodeck.app, frontier models from Anthropic, OpenAI and Google on every plan, with your screenshots, descriptions, nearby keys, notes and glossary | Claude and GPT models, with descriptions, screenshots and nearby keys |
| [Comments](/docs/comments) | On every string, also from the CLI and MCP | On every translation; its MCP tools have none |
| [Bulk actions](/docs/bulk-actions#change-many-strings) | With undo for 24 hours | Its docs name no undo |
| [Trash](/docs/bulk-actions#the-trash) | 30 days. A string whose name is taken comes back under another one. | 7 days. Restoring fails while the name is taken. |
| [Rights](/docs/teams#what-members-can-do) | Five, three of them for chosen languages | The same five, two of them for chosen languages; single permissions from Manage |
| [File formats](/docs/file-formats) | 19. `locodeck pull` changes a file in place, so its comments and order stay. | The same ones |
| License | MIT, all of it | Apache 2.0, with paid features under a license of its own |
| Self-hosting | Any number of people, no server to look after | Docker, free up to 10 seats; more seats, QA checks and branching need a license |

By the year, locodeck costs $378 for 5 people. Tolgee's Translate costs $1,188.

## When Tolgee fits better

- 14 people or more: its paid plans have no price for a seat
- You need branching, or an SDK for Angular, Vue, Svelte, iOS or Android
- You need an SLA, ISO 27001 or single sign-on

## Moving from Tolgee

Open Export in Tolgee and pick the format of your app: locodeck [reads all of them](/docs/file-formats). For JSON, keep the ICU message format. Import the base language first, then the others. The memory comes along as a [TMX file](/docs/translation-memory#bring-a-tmx-file), and the words of the glossary are [added once by hand](/docs/glossary). Merge your branches before you export.

## Sources

- [Tolgee pricing](https://tolgee.io/pricing) and [its plans as data](https://app.tolgee.io/v2/public/billing/plans)
- [Tolgee self-hosted plans](https://tolgee.io/pricing/self-hosted)
- [AI Translator](https://docs.tolgee.io/platform/translation_process/ai_translator)
- [MCP server setup](https://docs.tolgee.io/platform/integrations/mcp_server/setup)
- [QA checks](https://docs.tolgee.io/platform/translation_process/qa_checks)
- [In-context translating](https://docs.tolgee.io/js-sdk/in-context) and [its SDKs](https://docs.tolgee.io/js-sdk)
- [Export](https://docs.tolgee.io/platform/projects_and_organizations/export) and [formats](https://docs.tolgee.io/platform/supported_formats)
- [Security policy](https://tolgee.io/info-security-policy)
- Read on 24 December 2026: [support and SLA](https://tolgee.io/enterprise), [status page](https://status.tolgee.io/), backups in the security policy, [batch operations](https://docs.tolgee.io/platform/translation_keys/batch_operations), [trash](https://docs.tolgee.io/platform/translation_keys/trash), [members and permissions](https://docs.tolgee.io/platform/projects_and_organizations/members), tags in its export, [translation memory](https://docs.tolgee.io/platform/translation_process/managing_translation_memories), [MCP tools](https://docs.tolgee.io/platform/integrations/mcp_server/usage), [comments](https://docs.tolgee.io/platform/translation_process/comments)
- Read on 25 December 2026: the prices, [content delivery](https://docs.tolgee.io/platform/projects_and_organizations/content_delivery)
- The size of both packages: [the script that measures them](https://github.com/dan-tech-academy/locodeck/blob/main/packages/react/size/measure.mjs)

## Questions

### Is locodeck cheaper than Tolgee?

Yes, for teams of up to 13. With 100,000 words, paid by the month, each person costs $9, and Tolgee's Translate plan $119 for the whole team. From 14 people Tolgee costs less.

### What does the free plan leave out?

Only other people. It is for one person, with 20,000 words, one API key for each project and 100 AI credits a month. QA checks, the translation memory, delivery, editing on the page and the MCP server are all there. Tolgee's free plan has 30,000 words and 3 seats, without QA checks or a shared memory.

### Can I use frontier models from Anthropic, OpenAI or Google?

Yes, on locodeck.app you can, on every plan and without a key of your own. One of them has the last word on what Fill writes, up to a [daily limit](/docs/plans-and-limits#rate-limits). You can also connect your agent, such as Claude, ChatGPT or Gemini CLI, to [the MCP server](/features/mcp-server), and it writes and checks translations without using AI credits.

### Can I host locodeck myself for free?

Yes, on your own Cloudflare account, under MIT and without a limit on people.
