---
title: Lokalise alternative for small teams: locodeck vs Lokalise
description: Lokalise starts at $149 a month, billed yearly, and counts words processed. locodeck costs $9 a person and counts words stored. Prices and limits compared.
heading: locodeck or Lokalise?
label: locodeck vs Lokalise
summary: Small and plain, or a full localization suite.
updated: 2026-12-24
rival: Lokalise
checked: 2026-12-23
next: /pricing, /docs/mcp, /compare/crowdin
---

Pick Lokalise when localization is a job of its own in your company, with tasks, translators, design tools and a security review. Pick locodeck when a few people translate an app and want a small bill.

## Pick locodeck for

- A small team: 5 people and 100,000 words cost $45 a month
- A free plan for one person that stays free, with every feature
- In-context editing and screenshots on every plan
- Self-hosting under MIT, which Lokalise does not offer

## Pick Lokalise for

- AI translation that picks between GPT, Claude and Gemini
- Unlimited translators, reviewers and stored words on every paid plan
- Tasks, and branching from Advanced
- Support around the clock, and snapshots that bring back one project
- Figma, GitHub, GitLab, Jira and other integrations
- SOC 2 Type II, ISO 27001 and ISO 27017

| | locodeck | Lokalise |
|---|---|---|
| 5 people, 100,000 words | $45 a month on Plus | $379 a month on Growth, billed yearly |
| 20 people, 100,000 words | $180 a month on Plus | The same, with up to 10 managers or developers |
| Free plan | 20,000 words, 1 person | 14-day trial |
| What counts | Words stored, in every language | Words processed: first imports, translations and updates |
| People | $9 each | Translators free; 5 other seats on Explorer, 10 on Growth |
| AI translation | Claude Sonnet 5.6 on a draft of Gemma 4, with your screenshots, the key, its description, nearby keys, your notes and your glossary | GPT, Claude and Gemini with context; Google and DeepL |
| MCP server | 37 tools, sign in or use a key | Yes, sign in or use a token |
| In-context editing | Every plan | From Growth |
| QA checks | Every plan: 27 kinds, such as placeholders, tags, plural forms, numbers and links; AI reads for spelling and grammar | Placeholders, HTML, links, numbers, spelling and grammar |
| Glossary | Every plan, up to 500 words | From Growth |
| [Translation memory](/docs/translation-memory) | Every plan, over all your projects, with TMX files in and out | From Growth |
| Self-hosting | MIT, on your Cloudflare account | Not supported |
| Support | Email on every plan, within 2 working days; no SLA | 24/7 on every paid plan, priority on Enterprise |
| [Status page](/docs/support#see-whether-it-is-up) | Checked every minute | [Yes](https://status.lokalise.com/) |
| [Backups](/docs/support#what-the-backups-can-bring-back) | Any minute of the last 30 days, for the whole database and not one project | Snapshots of a project, by hand or, from Advanced, every day |
| Compliance | No certificates, no single sign-on | SOC 2 Type II, ISO 27001; SAML on Enterprise |

Why Growth: Explorer costs $149 a month, billed yearly, with 60,000 processed words a year. Importing 100,000 words counts as processing them. Growth holds 225,000 and comes to $4,548 a year. locodeck costs $378 or $1,512 by the year.

## Moving from Lokalise

Download your files from Lokalise as JSON, Android XML, `.strings`, `.xcstrings` or ARB. Downloads use no processed words. locodeck [reads all of these](/docs/file-formats). Import the base language first. The glossary is not in these files, so [add its words again](/docs/glossary). If you can export its memory as a TMX file, [import that too](/docs/translation-memory#bring-a-tmx-file). Tasks stay behind.

## Sources

- [Lokalise pricing](https://lokalise.com/pricing/)
- [Processed words](https://docs.lokalise.com/en/articles/11775990-understanding-processed-words-how-lokalise-measures-usage)
- [Standard AI and Pro AI](https://docs.lokalise.com/en/articles/11776521-what-is-standard-ai-mt-and-pro-ai)
- [MCP server](https://docs.lokalise.com/en/articles/13547066-setting-up-and-using-the-lokalise-mcp-server)
- [QA checks](https://docs.lokalise.com/en/articles/2564656-qa-checks)
- [Security, and no on-premises version](https://lokalise.com/product/security/)
- [File formats](https://docs.lokalise.com/en/collections/2909229-supported-file-formats)
- Read on 24 December 2026: [support in each plan](https://docs.lokalise.com/en/articles/5159153-available-plans-and-payment-methods), [status page](https://status.lokalise.com/), [snapshots](https://docs.lokalise.com/en/articles/1400540-project-snapshots)

## Questions

### Is there a free Lokalise alternative?

locodeck has a free plan for one person: 20,000 words, 1,000 AI credits to start with and 100 a month. It is also free to host yourself. Lokalise has a 14-day trial and is free for open source non-profit projects.

### What are processed words in Lokalise?

Words that are imported for the first time, translated or updated, while words that only sit in a project are not counted. locodeck counts the opposite: what you store, not what you do with it.

### Is locodeck's AI translation as good as Lokalise's?

That was not measured. locodeck uses Claude Sonnet 5.6 on a draft of Gemma 4, while Lokalise's Pro AI picks between GPT, Claude and Gemini. Both read your glossary and key descriptions.
