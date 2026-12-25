---
title: Weblate alternative for app teams: locodeck vs Weblate
description: Both are free to host yourself. Weblate works inside your Git repository and has unlimited translators. locodeck has an MCP server and in-context editing.
heading: locodeck or Weblate?
label: locodeck vs Weblate
summary: Two open source tools, two ways of working.
updated: 2026-12-24
rival: Weblate
checked: 2026-12-23
next: /docs/self-hosting, /docs/github-actions, /compare/tolgee
---

Pick Weblate when translations should live in Git and many people, volunteers perhaps, translate them. Pick locodeck when a small team wants to edit texts inside the running app, connect AI agents, and host it without a server to look after.

## Pick locodeck for

- In-context editing: Alt and click a text in your app to change it
- An MCP server, so an AI agent can read and write translations
- AI translation that works without an account at another service
- Self-hosting on Cloudflare, with no server to update

## Pick Weblate for

- Commits straight to your Git repository
- Any number of translators at one price
- A long list of quality checks, made for each file format
- Backups of a single project that you can put back
- Many more file formats, such as YAML, RESX, Java properties and Qt
- Free hosting for public open source projects, on request

| | locodeck | Weblate |
|---|---|---|
| 5 people, 100,000 words | $45 a month on Plus | €70 a month for up to 40,000 strings |
| 20 people, 100,000 words | $180 a month on Plus | €70 a month, the same plan |
| What counts | Words in every language, and people | Strings in every language, source included |
| License | MIT | GPLv3 or later |
| Self-hosting | Free, on your Cloudflare account | Free, on your own server; support is optional |
| AI translation | Built in: Gemma 4, an open model that looks at your screenshots and reads the key, its description, nearby keys, your notes and your glossary | OpenAI, Anthropic, DeepL and others that you connect, with your glossary |
| MCP server | 29 tools | None found in its docs; a community project has one |
| In-context editing | Yes | None found in its docs; screenshots and nearby strings show context |
| QA checks | Every plan: 27 kinds, such as placeholders, tags, plural forms, numbers and links; AI reads for spelling and grammar | Many more, for each format, with some automatic fixes |
| Glossary | Every plan, up to 500 words | Yes |
| [Translation memory](/docs/translation-memory) | Every plan, over all your projects, with TMX files in and out | Yes |
| Git | A CLI and a GitHub Actions workflow that opens pull requests | Built in |
| Support | Email on every plan, within 2 working days; no SLA | Priority email on Hosted Weblate; paid plans for your own server |
| [Status page](/docs/support#see-whether-it-is-up) | Checked every minute | [Yes](https://status.weblate.org/) |
| [Backups](/docs/support#what-the-backups-can-bring-back) | Any minute of the last 30 days, for the whole database and not one project | Automatic on Hosted Weblate; one project can be saved and put back |
| Single sign-on | No | On dedicated or self-hosted instances |

The Weblate price takes 5 words for each string: 100,000 words are then 20,000 strings, more than the €47 plan holds. Its yearly price is €700, before VAT. locodeck costs $378 or $1,512 by the year.

## Moving from Weblate

Weblate commits translations to your repository, so the newest files are already there. [Push them](/docs/cli) with the locodeck CLI if they are in one of [its formats](/docs/file-formats): JSON, Android XML, `.strings`, ARB, PO without plurals, or XLIFF 1.2. Then stop Weblate from writing to the same files.

## Sources

- [Weblate pricing](https://weblate.org/en/hosting/) and [support](https://weblate.org/en/support/)
- [Features and formats](https://weblate.org/en/features/)
- [Translation services](https://docs.weblate.org/en/latest/admin/machine.html)
- [MCP server from the community](https://github.com/mmntm/weblate-mcp)
- [Quality checks](https://docs.weblate.org/en/latest/user/checks.html)
- [Glossary](https://docs.weblate.org/en/latest/user/glossary.html) and [translation memory](https://docs.weblate.org/en/latest/admin/memory.html)
- [License](https://docs.weblate.org/en/latest/contributing/license.html)
- Read on 24 December 2026: support on the pricing page, [status page](https://status.weblate.org/), [backups](https://docs.weblate.org/en/latest/admin/backup.html)

## Questions

### Which one is easier to host?

locodeck runs on Cloudflare's services, so there is no server to keep up to date, and Cloudflare bills what you use. Weblate runs on your own server, for example with Docker, and depends on no single cloud.

### Is Weblate free?

Yes, when you host it yourself, and public open source projects can apply for free hosting. Other hosted plans start at €47 a month or €470 a year, before VAT.

### Does locodeck commit to Git?

Not by itself: a GitHub Actions workflow pulls the translations and opens a pull request. Weblate has Git built in.
