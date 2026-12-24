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

- AI translation that picks between GPT, Claude and Gemini and uses your glossary
- Unlimited translators, reviewers and stored words on every paid plan
- Tasks, a glossary and translation memory, and branching from Advanced
- Figma, GitHub, GitLab, Jira and other integrations
- SOC 2 Type II, ISO 27001 and ISO 27017

| | locodeck | Lokalise |
|---|---|---|
| 5 people, 100,000 words | $45 a month on Plus | $379 a month on Growth, billed yearly |
| 20 people, 100,000 words | $180 a month on Plus | The same, with up to 10 managers or developers |
| Free plan | 20,000 words, 1 person | 14-day trial |
| What counts | Words stored, in every language | Words processed: first imports, translations and updates |
| People | $9 each | Translators free; 5 other seats on Explorer, 10 on Growth |
| AI translation | m2m100, a small open model that sees the text alone | GPT, Claude and Gemini with context; Google and DeepL |
| MCP server | 15 tools, sign in or use a key | Yes, sign in or use a token |
| In-context editing | Every plan | From Growth |
| QA checks | Placeholders, plural forms, braces, spaces, length | Also HTML, links, numbers, spelling and grammar |
| Glossary and memory | No | From Growth |
| Self-hosting | MIT, on your Cloudflare account | Not supported |
| Compliance | No certificates, no single sign-on | SOC 2 Type II, ISO 27001; SAML on Enterprise |

Why Growth: Explorer costs $149 a month, billed yearly, with 60,000 processed words a year. Importing 100,000 words counts as processing them. Growth holds 225,000 and comes to $4,548 a year. locodeck costs $378 or $1,512 by the year.

## Moving from Lokalise

Download your files from Lokalise as JSON, Android XML, `.strings`, `.xcstrings` or ARB. Downloads use no processed words. locodeck [reads all of these](/docs/file-formats). Import the base language first. Glossary, memory and tasks stay behind.

## Sources

- [Lokalise pricing](https://lokalise.com/pricing/)
- [Processed words](https://docs.lokalise.com/en/articles/11775990-understanding-processed-words-how-lokalise-measures-usage)
- [Standard AI and Pro AI](https://docs.lokalise.com/en/articles/11776521-what-is-standard-ai-mt-and-pro-ai)
- [MCP server](https://docs.lokalise.com/en/articles/13547066-setting-up-and-using-the-lokalise-mcp-server)
- [QA checks](https://docs.lokalise.com/en/articles/2564656-qa-checks)
- [Security, and no on-premises version](https://lokalise.com/product/security/)
- [File formats](https://docs.lokalise.com/en/collections/2909229-supported-file-formats)

## Questions

### Is there a free Lokalise alternative?

locodeck has a free plan with 20,000 words for one person, and it is free to host yourself. Lokalise has a 14-day trial and is free for open source non-profit projects.

### What are processed words in Lokalise?

Words that are imported for the first time, translated or updated, while words that only sit in a project are not counted. locodeck counts the opposite: what you store, not what you do with it.

### Is locodeck's AI translation as good as Lokalise's?

No. locodeck uses a small open model without context, while Lokalise's Pro AI uses large models with your glossary and key descriptions.
