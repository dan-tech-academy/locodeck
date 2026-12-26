---
title: SimpleLocalize alternative, open source under MIT
description: QA checks, glossary and translation memory are on locodeck's free plan. In SimpleLocalize they are paid. All of it is open source and runs on your account too.
heading: Open source, and nothing held back.
label: locodeck vs SimpleLocalize
summary: Checks, glossary and memory for free.
updated: 2026-12-26
rival: SimpleLocalize
checked: 2026-12-23
cost: 5 people, 10,000 short strings in 2 languages, a month
ours: $45
theirs: $79
next: /pricing, /docs/quick-start, /docs/self-hosting
---

locodeck is the open source alternative to SimpleLocalize. Its free plan has every feature, QA checks, glossary and translation memory too, which SimpleLocalize sells with its paid plans, and you can run the whole thing on your own account.

## Why locodeck

### Every feature for free

QA checks, a glossary and a memory over all your projects come with the free plan. In SimpleLocalize the first two start with Developer and the memory with Team.

### All of it is open

The dashboard, the API, the MCP server and the CLI are under MIT, and your own copy keeps your texts in your own Cloudflare account. Of SimpleLocalize, tools such as the CLI and the MCP server are open source, and the platform is not.

### Many strings, a lower price

10,000 strings of 5 words in 2 languages cost 5 people $45 a month, and $79 in SimpleLocalize, which counts keys.

### Editing without an extension

Hold Alt and press a text in your app, in any browser. SimpleLocalize now does this through a Chrome extension.

### Mistakes can be taken back

Bulk actions have an undo for 24 hours, and deleted strings wait 30 days in the trash.

### Your agent signs in and starts

37 MCP tools let Claude, ChatGPT or Cursor add a language, fill it and run the checks.

## Side by side

| | locodeck | SimpleLocalize |
|---|---|---|
| 5 people, 100,000 words in 2 languages | $45 a month on Plus | $79 a month on Team, with 4,000 extra keys |
| Free plan | 20,000 words for one person, every feature | 500 keys |
| QA checks | Every plan: 27 kinds, such as placeholders, tags, plural forms, numbers and links; AI reads for spelling and grammar | From Developer: over 30 kinds, with AI fixes |
| Glossary | Every plan | From Developer |
| [Translation memory](/docs/translation-memory) | Every plan, over all your projects, with TMX files in and out | From Team |
| In-context editing | [React package](/docs/react) or a script, in any browser | Chrome extension; an older script still works |
| MCP server | 37 tools, sign in or use a key | Every plan, sign in or use a key |
| AI translation | On locodeck.app, frontier models from Anthropic, OpenAI and Google on every plan, with your screenshots, descriptions, nearby keys, notes and glossary | Its own AI, OpenAI, Claude, Gemini, DeepL and more, with context |
| Open source | All of it, under MIT | Tools such as the CLI and the MCP server |
| Self-hosting | On your Cloudflare account, for any number of people | None found in its docs |
| [Status page](/docs/support#see-whether-it-is-up) | Checked every minute | [Yes](https://simplelocalize.statuspage.io/) |

SimpleLocalize counts keys, and locodeck words in every language. The prices take 5 words for each key, so 100,000 words in 2 languages are 10,000 keys. By the year, locodeck costs $378 for 5 people. All prices are before VAT.

## When SimpleLocalize fits better

- 4 languages or more, or long texts: a key costs the same in 2 languages or in 20, so 100,000 words in 10 languages cost 5 people $15 a month
- You want snapshots that bring back one project
- You need its plugins for Figma, Shopify, VS Code or IntelliJ
- You want to choose the AI model yourself

## Moving from SimpleLocalize

In SimpleLocalize, open Data, pick a format and start the export. JSON, Android XML, `.strings`, `.xcstrings` and ARB are [formats locodeck reads](/docs/file-formats). Import the base language first. If you can export its memory as a TMX file, [bring that too](/docs/translation-memory#bring-a-tmx-file). The words of the glossary are [added once by hand](/docs/glossary).

## Sources

- [SimpleLocalize pricing](https://simplelocalize.io/pricing/)
- [Auto-translation](https://simplelocalize.io/docs/general/auto-translation/)
- [MCP connector](https://simplelocalize.io/docs/integrations/model-context-protocol/)
- [In-context editor](https://simplelocalize.io/docs/integrations/in-context-editor/)
- [QA checks](https://simplelocalize.io/docs/translation-editor/qa-checks/)
- [File formats](https://simplelocalize.io/docs/general/file-formats/) and [export](https://simplelocalize.io/docs/general/export-translations/)
- Read on 24 December 2026: [support](https://simplelocalize.io/docs/general/support/), [status page](https://simplelocalize.statuspage.io/), [backups](https://simplelocalize.io/docs/general/backups/)

## Questions

### Is locodeck cheaper than SimpleLocalize?

With many short texts in 2 or 3 languages, yes: 100,000 words in 2 languages, at 5 words for each key, cost 5 people $45 a month against $79. With longer texts or from 4 languages on, SimpleLocalize costs less, because it counts keys.

### Is SimpleLocalize open source?

Tools such as its CLI and its MCP server are, and the platform is not. locodeck is open source as a whole, under MIT, and you can host it yourself.

### Can I use frontier models from Anthropic, OpenAI or Google?

Yes, on locodeck.app you can, on every plan and without a key of your own. One of them has the last word on what Fill writes, up to a [daily limit](/docs/plans-and-limits#rate-limits). You can also connect your agent, such as Claude, ChatGPT or Gemini CLI, to [the MCP server](/features/mcp-server), and it writes and checks translations without using AI credits.
