---
title: Localize alternative for app strings, from $0
description: locodeck translates the string files of your app for $0, $9 or $29 a month. The only price that Localize publishes is $25,000 a year. Compare the two.
heading: Prices you can read, from $0.
label: locodeck vs Localize
summary: Your own string files, for $9 a month.
updated: 2026-12-25
rival: Localize
checked: 2026-12-23
cost: A year for 5 people on Plus, and a custom plan
ours: $378
theirs: from $25,000
next: /pricing, /docs/quick-start, /docs/react
---

locodeck is the open source alternative to Localize (localizejs.com) for the texts of an app. You start today for $0, and five people with 100,000 words pay $378 a year. The only price that Localize publishes is for custom plans, from $25,000 a year.

## Why locodeck

### You see the price before you sign up

$0, $9 or $29 a month, and $9 for each person you invite. Localize's pricing page names one figure: custom plans start at $25,000 a year.

### Visitors cost nothing extra

locodeck counts words and people. A quote of Localize depends on page views too, and on languages and projects.

### Your files stay yours

`locodeck pull` changes your own files in place, in 19 formats, so key names, comments and order stay. Localize knows a text by its source sentence and an ID of its own.

### Your agent signs in and starts

37 MCP tools let Claude, ChatGPT or Cursor add a language, fill it and run the checks. Localize's docs name no MCP server.

### Fix a text on the live site

With [React](/docs/react#change-a-text-on-the-page), hold Alt, press the text and sign in. The change is live within a minute.

### Yours, if you want it

The whole code is open under MIT and runs on your own Cloudflare account. Localize runs in its own cloud.

## Side by side

| | locodeck | Localize |
|---|---|---|
| 5 people, 100,000 words | $45 a month or $378 a year on Plus | Custom plans from $25,000 a year, by quote |
| 20 people, 100,000 words | $180 a month or $1,512 a year on Plus | Custom plans from $25,000 a year, by quote |
| What counts | Words stored, and people | Content volume, page views, languages, projects and more |
| How texts get in | [19 file formats](/docs/file-formats), CLI, API, an agent or typing | A script on your pages, files, CLI or API |
| MCP server | 37 tools, sign in or use a key | None found in its docs |
| In-context editing | On your live site with [the React package](/docs/react), or on texts you mark with `data-lk` | On-Page Editor on your live site |
| QA checks | Every plan: 27 kinds, such as placeholders, tags, plural forms, numbers and links; AI reads for spelling and grammar | A Translation QA step before publishing |
| [Translation memory](/docs/translation-memory) | Every plan, over all your projects, with TMX files in and out | Yes |
| Glossary | Every plan | Yes |
| AI translation | Built in on every plan, with your screenshots, descriptions, nearby keys, notes and glossary. Frontier models from Anthropic, OpenAI and Google work on your strings over MCP. | Claude, GPT and DeepL, with a quality score |
| Self-hosting | MIT, on your Cloudflare account | Cloud-based |
| [Status page](/docs/support#see-whether-it-is-up) | Checked every minute | [Yes](https://localizestatus.com/) |

## When Localize fits better

- A website without string files: its script finds the texts by itself
- You need translated page titles and hreflang tags for search engines
- You want to order human translators in the same place
- You need SOC 2, HIPAA or SAML sign-on

## Moving from Localize

Localize knows a text by its source sentence and an internal ID, so its files hold no key names of yours. Its PO files import into locodeck with the source sentence as the key, the gettext way. For readable keys, move the texts into your app's own string files first, then [push those](/docs/cli).

## Sources

- [Localize pricing](https://localizejs.com/pricing)
- [Localize for Web](https://localizejs.com/products/web) and [introduction for developers](https://developers.localizejs.com/docs/introduction-to-localize)
- [AI Suite](https://help.localizejs.com/docs/localize-ai-suite)
- [On-Page Editor](https://help.localizejs.com/docs/on-page-editor)
- [Translation QA](https://help.localizejs.com/docs/translation-qa)
- [Security and compliance](https://localizejs.com/features/security-compliance)
- [Import and export](https://developers.localizejs.com/docs/import-export-for-web), [PO files](https://developers.localizejs.com/docs/po-import-export) and [CLI](https://developers.localizejs.com/docs/localize-cli)
- Read on 24 December 2026: support on the pricing page, [status page](https://localizestatus.com/), [translation history](https://help.localizejs.com/docs/translation-history)
- Read again on 25 December 2026: the prices

## Questions

### What does Localize cost?

Its pricing page says custom plans start at $25,000 a year. The quote depends on content volume, page views, languages, projects and how much review you need. locodeck is $0, $9 or $29 a month, with $9 for each person you invite.

### Can locodeck translate my website?

Yes, when its texts have keys: in string files, with the React package, or marked with `data-lk` in the page. Localize finds the texts of a page by itself.

### Does Localize have an MCP server?

Its docs named none on 23 December 2026. locodeck has one with 37 tools.
