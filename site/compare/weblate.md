---
title: Weblate alternative with in-context editing and AI built in
description: locodeck adds in-context editing, an MCP server and built-in AI to open source translation, and runs on Cloudflare without a server that you have to update.
heading: In-context editing and AI, built in.
label: locodeck vs Weblate
summary: Edit in the app, with AI already in.
updated: 2026-12-25
rival: Weblate
checked: 2026-12-23
cost: 5 people, 100,000 words, a month
ours: $45
theirs: €70
next: /docs/self-hosting, /docs/quick-start, /docs/github-actions
---

locodeck is an open source alternative to Weblate for app teams. You change a text where it stands in your app, AI writes the first draft without an account anywhere else, and your own copy runs on Cloudflare, with no server to update.

## Why locodeck

### Change a text where it stands

Hold Alt, press a text in your running app and type. Weblate's docs name no such editing, only screenshots and nearby strings.

### AI is already in

Press Fill, and AI drafts what is missing, with your screenshots, notes and glossary. For Weblate you connect a service yourself, such as OpenAI, DeepL or your own Ollama.

### Your agent can do the work

37 MCP tools let Claude, ChatGPT or Cursor add a language, fill it and run the checks. Weblate's docs name no MCP server.

### No server to patch at night

Your own copy is one Cloudflare Worker with its database. No machine, no Docker, no upgrades of an operating system.

### Less to pay for a small team

5 people with 100,000 words pay $45 a month here, and €70 at Hosted Weblate. By the year it is $378 against €700.

### MIT

Take the code into whatever you build. Weblate is under the GPL, version 3 or later.

## Side by side

| | locodeck | Weblate |
|---|---|---|
| 5 people, 100,000 words | $45 a month on Plus | €70 a month for up to 40,000 strings |
| Free plan | 20,000 words for one person, every feature | 14-day trial; free for public open source projects, on request |
| In-context editing | Every plan | None found in its docs; screenshots and nearby strings show context |
| AI translation | Built in on every plan, with your screenshots, descriptions, nearby keys, notes and glossary. Frontier models from Anthropic, OpenAI and Google work on your strings over MCP. | OpenAI, Anthropic, DeepL and others that you connect, with your glossary |
| MCP server | 37 tools, sign in or use a key | None found in its docs; a community project has one |
| QA checks | Every plan: 27 kinds, such as placeholders, tags, plural forms, numbers and links; AI reads for spelling and grammar | Many, for each format, with some automatic fixes |
| [Translation memory](/docs/translation-memory) | Every plan, over all your projects, with TMX files in and out | Yes |
| Glossary | Every plan | Yes |
| Git | A CLI and a [GitHub Actions workflow](/docs/github-actions) that opens pull requests, so you see every change first | Commits to your repository |
| License | MIT | GPLv3 or later |
| Self-hosting | Free, on your Cloudflare account | Free, on your own server; support is optional |
| [Status page](/docs/support#see-whether-it-is-up) | Checked every minute | [Yes](https://status.weblate.org/) |

The Weblate price takes 5 words for each string: 100,000 words are then 20,000 strings, more than the €47 plan holds. Prices are before VAT. By the year, Weblate costs €700, and locodeck $378 for 5 people.

## When Weblate fits better

- A large or volunteer team: one price covers any number of translators
- Translations have to be committed straight to Git
- Your files are Qt, TOML or Fluent
- You need single sign-on, or a server of your own without Cloudflare

## Moving from Weblate

Weblate commits translations to your repository, so the newest files are already there. [Push them](/docs/cli) with the locodeck CLI if they are in one of [its formats](/docs/file-formats): JSON, YAML, Android XML, `.strings`, ARB, PO, RESX, Java properties or XLIFF 1.2. Then stop Weblate from writing to the same files.

## Sources

- [Weblate pricing](https://weblate.org/en/hosting/) and [support](https://weblate.org/en/support/)
- [Features and formats](https://weblate.org/en/features/)
- [Translation services](https://docs.weblate.org/en/latest/admin/machine.html)
- [MCP server from the community](https://github.com/mmntm/weblate-mcp)
- [Quality checks](https://docs.weblate.org/en/latest/user/checks.html)
- [Glossary](https://docs.weblate.org/en/latest/user/glossary.html) and [translation memory](https://docs.weblate.org/en/latest/admin/memory.html)
- [License](https://docs.weblate.org/en/latest/contributing/license.html)
- Read on 24 December 2026: support on the pricing page, [status page](https://status.weblate.org/), [backups](https://docs.weblate.org/en/latest/admin/backup.html)
- Read again on 25 December 2026: the prices

## Questions

### Which one is easier to host?

locodeck. It runs on Cloudflare's services, so there is no server to keep up to date, and Cloudflare bills what you use. When you host Weblate yourself, it runs on a server of yours, for example with Docker.

### Does locodeck work with Git?

Yes. A GitHub Actions workflow pulls the translations and opens a pull request, so nothing reaches your code unread. With `locodeck qa` in the same run, a lost placeholder stops the build.

### Is locodeck free like Weblate?

Yes, when you host it yourself, and the hosted version has a free plan for any kind of project: 20,000 words for one person, with every feature.
