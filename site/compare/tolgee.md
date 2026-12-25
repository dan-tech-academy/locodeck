---
title: Tolgee alternative for small teams: locodeck vs Tolgee
description: Both are open source and both have an MCP server. locodeck costs less for up to 13 people. Tolgee adds unlimited paid seats, branching, mobile SDKs and an SLA.
heading: locodeck or Tolgee?
label: locodeck vs Tolgee
summary: Two open source tools, priced by different things.
updated: 2026-12-25
rival: Tolgee
checked: 2026-12-25
next: /pricing, /docs/self-hosting, /features/mcp-server
---

Pick locodeck when a few people translate an app and want every feature at a small price. Pick Tolgee when many people work on the texts, or when you want Claude or GPT models, branching and SDKs for more than React.

## Pick locodeck for

- A team of up to 13: at 100,000 words, paid by the month, it costs less than Tolgee
- QA checks, a translation memory over all your projects and webhooks on every plan, the free one too
- Texts that reach your app within a minute on every plan, and one press back to an older version
- Changing a text on your public React or Next.js site, with nothing but your sign-in
- Undo for bulk actions, and 30 days to bring a deleted string back
- Self-hosting under MIT with no limit on people

## Pick Tolgee for

- AI translation by Claude or GPT models
- Unlimited seats on every paid cloud plan
- Branching, and several shared memories, each with its own projects and entries added by hand
- Support with an SLA, on Enterprise
- SDKs for Angular, Vue, Svelte, iOS and Android, and a Figma plugin

| | locodeck | Tolgee |
|---|---|---|
| Free plan | 20,000 words, 1 person | 30,000 words, 3 seats |
| 5 people, 100,000 words | $45 a month on Plus | $119 a month on Translate |
| 20 people, 100,000 words | $180 a month on Plus | $119 a month on Translate |
| What counts | Words in every language, base included | The same |
| AI translation | Claude Sonnet 5.6 on a draft of Gemma 4, with your screenshots, the key, its description, nearby keys, your notes and your glossary | Claude and GPT models, with descriptions, screenshots and nearby keys |
| MCP server | 37 tools, sign in or use a key | 26 tools, sign in or use a key |
| [Strings from a CDN](/docs/delivery) | Every plan, up to 10 addresses a project. A change arrives within a minute, and any of the last 50 versions can come back. | One on Free, several from Optimise, also into your own storage on paid plans. A change can take up to 15 minutes. Its docs name no way back to an older version. |
| [React and Next.js](/docs/react#size) | 6.6 kB, with plurals, dates and rich text | 25.7 kB for the same |
| Other SDKs | Plain JavaScript | Angular, Vue, Svelte, i18next and plain JavaScript, and iOS and Android with texts from its CDN |
| [Editing on the page](/docs/in-context-editing) | [With React](/docs/react#change-a-text-on-the-page), also on your public site: hold Alt, press the text and sign in. With the script, where the page has a key that can write | On your public site with its browser extension, or with its tools for those you let in |
| [Comments](/docs/comments) | On every string, with names and emails; also from the CLI and MCP | On every translation, with names and emails; its MCP tools have none |
| [Tags](/docs/bulk-actions#tags) | Filter lists and exports, also with `release-*` | The same |
| [Bulk actions](/docs/bulk-actions#change-many-strings) | Approve, fill, copy, clear, tag, move, delete and export, with undo for 24 hours | The same ones, and more for its memory and tasks. Its docs name no undo. |
| [Trash](/docs/bulk-actions#the-trash) | 30 days. A string whose name is taken comes back under another one. | 7 days. Restoring fails while the name is taken. |
| [Rights](/docs/teams#what-members-can-do) | Five, three of them for chosen languages | The same five, two of them for chosen languages; single permissions from Manage |
| [QA checks](/docs/review-and-qa#qa-checks) | Every plan: 27 kinds, such as placeholders, tags, plural forms, numbers and links; AI reads for spelling and grammar | From Optimise, $220 a month at 100,000 words, with spelling and grammar by an engine of rules for about 30 languages |
| Glossary | Every plan, up to 500 words | From Translate |
| [File formats](/docs/file-formats) | 19. `locodeck pull` changes a file in place, so its comments and order stay. | The same ones |
| [Translation memory](/docs/translation-memory) | Every plan, over all your projects, with TMX files in and out | One for each project on every plan, shared ones from Optimise, with TMX files in and out |
| Branching | No | From Optimise |
| Self-hosting | MIT, on your Cloudflare account | Docker, free up to 10 seats; more seats, QA checks and branching need a license |
| Support | Email on every plan, within 2 working days; no SLA | Premium on Enterprise: Slack, critical issues within 12 hours, 99.9% uptime SLA |
| [Status page](/docs/support#see-whether-it-is-up) | Checked every minute | [Yes](https://status.tolgee.io/) |
| [Backups](/docs/support#what-the-backups-can-bring-back) | Any minute of the last 30 days, for the whole database and not one project | Continuous, kept at least 7 days |
| Compliance | No certificates, no single sign-on | ISO 27001; single sign-on on Enterprise |

By the year, locodeck costs $378 for 5 people and $1,512 for 20. Tolgee's Translate costs $1,188 for any number.

## Moving from Tolgee

Open Export in Tolgee and pick the format of your app: locodeck [reads all of them](/docs/file-formats). For JSON, keep the ICU message format. Import the base language first, then the others. The glossary is not in these files, so [add its words again](/docs/glossary). A memory comes along as a TMX file: export it in Tolgee and [import it here](/docs/translation-memory#bring-a-tmx-file). Branches have no place in locodeck.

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

For 100,000 words paid by the month, yes up to 13 people: $9 each against $119 for the whole team on Tolgee's Translate plan. From 14 people Tolgee costs less.

### Is the AI translation as good as Tolgee's?

That was not measured. locodeck uses Claude Sonnet 5.6 on a draft of Gemma 4, and Tolgee uses Claude and GPT models. Both look at screenshots, descriptions and nearby keys.

### Can I host both myself for free?

Yes, locodeck on your own Cloudflare account without a limit on people, and Tolgee with Docker for up to 10 seats. In Tolgee, more seats and some features need a license.
