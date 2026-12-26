---
title: Plans, word limits, AI credits and API rate limits
description: What Free, Plus and Pro include, how words and AI credits are counted, how many requests you can send, and what happens when a limit is reached.
heading: What fits, and what happens when it does not.
label: Plans and limits
summary: Words, credits, rate limits and upgrades.
updated: 2026-12-26
next: /pricing, /docs/teams, /docs/ai-translation
---

Free holds 20,000 words, Plus 100,000 for $9 a month and Pro has no word limit for $29 a month, each for one person. At a limit, writes that add words are refused, and nothing you have is ever deleted or locked away.

## Plans

| What you get | Free | Plus | Pro |
|---|---|---|---|
| Price by the month | $0 | $9 | $29 |
| Price by the year | $0 | $75.60 | $243.60 |
| Words stored | 20,000 | 100,000 | No limit |
| AI credits a month | 100 | 1,000 | 10,000 |
| API keys in a project | 1 | 5 | No limit |
| Seat for a person you invite | None | $9 a month or $75.60 a year | $9 a month or $75.60 a year |

A year costs 30% less than twelve months. Apart from these figures, the plans do not differ. Each has a [glossary](/docs/glossary) for every project, the [translation memory](/docs/translation-memory), every [check](/docs/review-and-qa#qa-checks) and the same [support](/docs/support). [Pricing](/pricing) has the prices as they are now, and the Plan page in the dashboard shows what you use.

A plan belongs to the account that owns a project. Whoever writes there, you, a [member of your team](/docs/teams), an API key or a connected app, uses your words and your credits. A [self-hosted](/docs/self-hosting) instance without billing has no plans and none of these limits.

## How words are counted

Your words are those of every text stored in every project you own: the base language, every translation, and what AI wrote.

- Each text is split at the word boundaries of its language, so Japanese, Chinese and Thai count the words a dictionary has. Spaces and punctuation count nothing.
- An ICU message counts as it is written. `Hello {name}` is 2 words, and `{count, plural, one {# item} other {# items}}` is 6.
- The tags of an XLIFF text, such as `<x id="1"/>`, count nothing.
- Descriptions, the glossary, notes and what a project says about its app count nothing. Neither do the entries of [the memory](/docs/translation-memory#bring-a-tmx-file) that came from files.
- Deleting a key, a language or a project frees its words. So does shortening or clearing a text. A key in [the trash](/docs/bulk-actions#the-trash) counts nothing, and counts again once it is back.

## What happens at a plan limit

A request that needs more than your plan has gets HTTP 402 with the code `plan_limit`, and nothing of it is written. The dashboard shows the message with an Upgrade button. The API, the CLI and the MCP tools get the same error:

| In `details` | What it says |
|---|---|
| `limit` | `words`, `credits`, `api_keys` or `seats` |
| `plan` | Your plan |
| `used`, `allowed`, `needed` | The figures. `allowed` is null when there is no limit. |
| `upgrade_url` | The Plan page |

### At the word limit

A write is refused only when it makes its texts longer in words, all of them counted together, and that takes you over the limit. Then all of it is refused: no part of an import or a batch goes in.

You can always read, export and delete, shorten or clear a text, rewrite it with as many words, and approve it. This holds also when you are far over the limit, such as after a plan has ended.

### At the API key limit

Only making a new key is refused. Keys you have keep working, also after you move to a smaller plan. For `locodeck login --project`, the page that approves it tells you. If the last place is taken between the approval and the moment the CLI collects the key, the command prints the error and exits with 1. Revoke a key and run it again: the approval still holds until it expires.

## AI credits

One credit is one word of your base text translated into one language by AI. A text of 5 words into 3 languages costs 15 credits.

- Every account gets 1,000 credits to start with, once. They do not expire.
- The credits of your plan come every month, also when you pay by the year, and do not add up. On Free, a month starts on the first, in UTC. On Plus and Pro, it starts on the day of the month you paid.
- Credit packs work on every plan: 5,000 credits for $5, 25,000 for $20 and 100,000 for $60. They never expire either.
- The credits of the plan are used first, then those that do not expire.
- [Reading for spelling and grammar](/docs/review-and-qa#let-ai-read-for-spelling-and-grammar) costs one credit per word of the text that is read. A text without an answer costs nothing.
- A translation from [the memory](/docs/translation-memory) costs no credits, and neither do the other checks.
- Credits for a text that fails return to you. Its characters stay counted toward the [daily limit](#rate-limits), because AI has read them.
- When a credit pack is refunded, its credits go, down to 0 at most.

A run with too few credits translates what fits and lists the rest. When nothing fits, it stops with 402. [Automatic translation](/docs/ai-translation#translate-every-change-by-itself) stops without a message, and those texts stay missing.

## Change or cancel a plan

Plans and packs are paid on a page of [Polar](https://polar.sh), who is the seller. Your account changes once Polar confirms the payment, usually within seconds.

- From Plus to Pro, or from the month to the year: at once. You pay the difference, get the full credits of the new plan for the month, and keep your seats. A year starts that day.
- From Pro to Plus, or from the year to the month: at the next renewal, so you keep what you paid for. The Plan page shows the change that waits, and Keep calls it off. If you ask for more than one, the last one counts.
- To cancel, or for invoices and your card: Invoices, card, cancel on the Plan page opens Polar's customer portal. The plan runs until the end of the period and then becomes Free. A plan that is set to end cannot be switched. Press Keep first, which opens the portal, and resume it there.
- If the card is declined for a change that applies at once, nothing changes. Choose another card in the portal and try again.
- If Polar does not say whether a change went through, the answer is 502 with `details.unconfirmed`. The account shows the change once Polar reports it, and asking again does not charge you twice.

After a plan ends, everything you have stays. New keys and writes that add words are refused until there is room. [Deleting your account](/docs/teams#delete-your-account) ends the subscription at once, without a refund.

## Rate limits

These hold on every plan and protect the instance.

| What | How much | Counted for |
|---|---|---|
| REST API and MCP requests | 100 units per 10 seconds: a read costs 1, a write 2 | Your account with all its tokens and apps, or one API key |
| Work a request did | 1 more unit per 20 rows an import or a bulk action changed, 20 texts of a delivery it published, 5 keys deleted or restored at once, 2 texts translated or read by AI or 256 KB of a screenshot. A search in the memory costs 4 more. | The same |
| Database rows written | 200,000 a day | Your account. An API key, and collecting one with `login --project`, count for the project's owner. |
| Database rows written | 1,000,000 a day | The whole instance |
| AI translation | 3,000,000 characters of base text a day, about 500,000 words where the smaller model works alone, and about 100,000 on a day when a frontier model used its part. Each language counts them again. What AI reads for spelling and grammar counts here as well. What AI reads beyond the texts counts where it is much more: a short text that it looks at again with pictures, near strings or the memory comes to about two and a half times its characters. A new picture counts as 150. | The account that owns the project |
| AI translation | 6,000,000 characters of base text a day | The whole instance |
| The last word of a [frontier model](/docs/ai-translation#what-you-get) | 80% of the two limits above, where it counts by its price: about 5,000 words a day for an account and 10,000 for the instance, each language counted, in runs of many texts. Texts saved one at a time use it up sooner. After those, the smaller model goes on alone. | The same |
| Sign-in attempts of any kind, setting a new password, deleting an account | 10 a minute | Your network address |
| Sign-ups | 5 a minute | Your network address |
| Login codes asked for | 5 a minute and 20 in 24 hours | Your network address |
| Login codes asked for | 1 every 30 seconds and 10 in 24 hours, or 30 from all networks together | The email address |
| Login codes sent | 200 in 24 hours, at most half of them for sign-ups | The whole instance |
| Password reset links asked for | 5 a minute | Your network address |
| Password reset links sent | 1 every 2 minutes and 5 in 24 hours | The account |
| Password reset links sent | 100 in 24 hours | The whole instance |
| Comments written or changed | 500 a day | Your account. Those of an API key count for the project's owner. |
| Emails about [comments](/docs/comments#emails) | 30 a day | The person who gets them |
| People who get an email about your comments | 150 a day | Your account |
| Emails about comments | 500 a day | The whole instance |
| Files of [deliveries](/docs/delivery) read | 300 per 10 seconds | The network address of whoever reads them |
| Database rows that deliveries read | 50,000,000 a day. After that, changes go out every 15 minutes. | The account that owns the project |
| `locodeck login --project` started | 5 a minute | Your network address |
| Codes of `login --project` looked up, approved or denied | 10 a minute | Your account |
| OAuth clients registered and authorizations started | 30 a minute | Your network address |

Reads with an API key count for each visitor and not for the key, so a key in a web page with the [SDK](/docs/in-context-editing) does not run out for everyone. A request without a valid token counts for its network address. The limits per second and minute are approximate. A day is a UTC day.

A project has at most 10 [deliveries](/docs/delivery#limits), each up to 25 MB, with the last 50 versions for 90 days. It lists at most 20 sites.

## What happens at a rate limit

- 429 `rate_limited`: too many requests. `Retry-After` and `details.retry_after` say how many seconds to wait. The CLI and `locodeck mcp` wait and try up to five times, and the dashboard waits while it fills a language.
- 429 `quota_exceeded`: the day's characters, rows or comments are used up, or the login codes of 24 hours. The day's figures start again at 00:00 UTC. For those, `details.metric` says `mt_characters`, `writes` or `comments`, and `details.scope` says `account` or `instance`.
- 503 `overloaded`: the database of the whole instance has too much to do at the moment. `Retry-After` says how many seconds to wait. The CLI does that for you in a push, a pull and whatever only reads. `locodeck mcp` waits too, and so does the dashboard while it brings in a file or fills a language. Any other write may have been done already, so look before you repeat it.
- Too many password reset links: the page says the same as always, and no email comes.
- Too many emails about comments: people see the comment at the bell alone.

When the rows of a day are used up, reading, deleting, logging in and logging out still work. Undoing an action and restoring keys from the trash work until twice the rows are used. A new key with its text writes about 12 rows, a new translation 8, a changed one 5, a new project 8 and one that did not change none. While the whole instance is out, sign-ups and new `login --project` requests wait too. A request that began to write before the limit runs to its end.
