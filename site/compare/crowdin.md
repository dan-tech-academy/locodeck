---
title: Crowdin alternative with in-context editing on every plan
description: In-context editing and webhooks start at $450 a month in Crowdin and at $0 in locodeck. 5 people with 100,000 words pay $45 a month instead of $89.
heading: Edit in your app, from $0.
label: locodeck vs Crowdin
summary: Everything on, without the Team plan.
updated: 2026-12-26
rival: Crowdin
checked: 2026-12-23
cost: 5 people, 100,000 words, a month
ours: $45
theirs: $89
next: /pricing, /docs/quick-start, /docs/github-actions
---

locodeck is the open source alternative to Crowdin for small app teams. Five people with 100,000 words pay $45 a month, about half of what Crowdin Pro costs. That includes in-context editing and webhooks, which Crowdin sells from $450 a month.

## Why locodeck

### In-context editing, included

Hold Alt, press a text in your app and change it there, on every plan. In Crowdin that starts with Team, $450 a month billed yearly.

### About half the price

$45 a month against $89 for 5 people and 100,000 words, and $108 from 6 languages.

### Webhooks on the free plan

Your build hears of every change from the first day. In Crowdin webhooks start with Team too.

### Pay by the month

Every plan can be paid by the month and ended any time. Crowdin sells Team by the year only, for $5,400.

### Small on purpose

Projects, languages, strings. Type a line and see it in every language, or run `locodeck push` and `locodeck pull`.

### Yours, if you want it

The whole code is open under MIT and runs on your own Cloudflare account.

## Side by side

| | locodeck | Crowdin |
|---|---|---|
| 5 people, 100,000 words | $45 a month on Plus | $89 a month on Pro, $108 from 6 languages |
| Free plan | 20,000 words for one person, every feature | 40,000 words, 1 private project |
| In-context editing | Every plan | From Team, $450 a month billed yearly |
| [Webhooks](/docs/webhooks) | Every plan | From Team |
| QA checks | Every plan: 27 kinds, such as placeholders, tags, plural forms, numbers and links; AI reads for spelling and grammar | Every plan; custom checks from Team |
| [Translation memory](/docs/translation-memory) | Every plan, over all your projects, with TMX files in and out | Every plan |
| Glossary | Every plan | Every plan |
| MCP server | 37 tools, sign in or use a key | Yes, sign in or use a token |
| AI translation | On locodeck.app, frontier models from Anthropic, OpenAI and Google on every plan, with your screenshots, descriptions, nearby keys, notes and glossary | OpenAI, Anthropic, Gemini and others, by your key or Crowdin's |
| [Rights](/docs/teams#what-members-can-do) | Five, three of them for chosen languages; $9 a person, whatever the right | Managers are extra on Pro, 5 included on Team |
| Self-hosting | MIT, on your Cloudflare account | None found in its docs |
| [Status page](/docs/support#see-whether-it-is-up) | Checked every minute | [Yes](https://status.crowdin.com/) |

The 100,000 words include the base language, as locodeck counts. Crowdin leaves it out: in up to 5 languages, the base one included, that is 80,000 words at most, which Pro holds for $89. With more languages it takes the step to 100,000. By the year, locodeck costs $378 for 5 people and Crowdin Pro $900.

## When Crowdin fits better

- 10 people or more, most of them translators, who are free on its paid plans
- A community translates your open source project, for which Crowdin gives a free license on request
- You need one of its more than 700 apps, or single sign-on
- You want to choose the AI model yourself

## Moving from Crowdin

Crowdin gives translations back in the format of the source files, so what you download is what your app already reads. Build and download the project as a ZIP, then import the base language and the others into locodeck in one of [its formats](/docs/file-formats). If you can export its memory as a TMX file, [bring that too](/docs/translation-memory#bring-a-tmx-file). The words of the glossary are [added once by hand](/docs/glossary).

## Sources

- [Crowdin pricing](https://crowdin.com/pricing): choose Monthly, then 80K or 100K hosted words on Pro
- [Apps and agencies](https://store.crowdin.com/) and [open source license](https://crowdin.com/page/open-source-project-setup-request)
- [AI providers](https://support.crowdin.com/ai-providers/) and [prompts](https://support.crowdin.com/ai-prompts/)
- [MCP server](https://support.crowdin.com/developer/crowdin-mcp-server/)
- [In-Context](https://support.crowdin.com/developer/in-context-localization/)
- [QA checks](https://support.crowdin.com/project-settings/qa-checks/)
- [Formats](https://support.crowdin.com/supported-formats/) and [downloads](https://support.crowdin.com/downloading-translations/)
- [Security](https://crowdin.com/security)
- Read on 24 December 2026: support on the pricing page, [status page](https://status.crowdin.com/), backups on the security page
- Read again on 25 December 2026: the prices

## Questions

### Is locodeck cheaper than Crowdin?

Yes, for 100,000 words and up to 9 people, and up to 11 if you have 6 languages or more. For larger teams Crowdin Pro costs the same or less, because translators are free.

### Which one has in-context editing for a small team?

Both have it, at different prices: locodeck on every plan, the free one too, and Crowdin from its Team plan at $450 a month billed yearly.

### Can I use frontier models from Anthropic, OpenAI or Google?

Yes, on locodeck.app you can, on every plan and without a key of your own. One of them has the last word on what Fill writes, up to a [daily limit](/docs/plans-and-limits#rate-limits). You can also connect your agent, such as Claude, ChatGPT or Gemini CLI, to [the MCP server](/features/mcp-server), and it writes and checks translations without using AI credits.

### Can an open source project use locodeck for free?

Yes: host it yourself under MIT, with nothing to apply for. The hosted free plan holds 20,000 words for one person.
