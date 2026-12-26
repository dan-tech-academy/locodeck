---
title: AI translation: fill missing strings in every language
description: Fill what a language lacks with one press, one command or one API call. What a run costs, what stops it, and how to translate every change by itself.
heading: Mind the gaps. Then fill them.
label: AI translation
summary: Fill the gaps once, or on every change.
updated: 2026-12-26
next: /docs/translation-memory, /docs/glossary, /docs/review-and-qa
---

Press Fill on a language, run `locodeck translate --lang vi` or call the API, and every missing translation is written: from [the memory](/docs/translation-memory) where you approved one for the same text before, and by AI for the rest. It works from your base language, leaves texts that are there alone, and marks what AI wrote so a person can check it.

## Fill a language

- In the dashboard: open the project and press Fill on a language. In a project without strings, type a line and press Enter, and it is translated into every language. On Strings, Fill in an open text translates that one, also when it has a translation already.
- In a terminal: `locodeck translate --lang vi`. For [chosen strings](/docs/bulk-actions#change-many-strings) in several languages, `locodeck bulk fill --lang vi,ja --tag release-2`.
- With an agent: the `machine_translate` tool of the [MCP server](/docs/mcp).
- With the REST API: `POST /v1/projects/:slug/translate`.

The command, the tool and the API fill one namespace at a time, and the dashboard goes through all of them. An API key needs the `translate` scope. A key approved in the browser by `locodeck login --project` does not have it. The command then uses your login if you have one; otherwise make a key in the project's settings.

## What you get

A text from AI has the state `translated` and the mark `machine`, or `mt: 1` in the API, so it waits under Review until someone [approves it](/docs/review-and-qa). Read it before you ship it. To take a whole run back within 24 hours, use [undo](/docs/bulk-actions#take-it-back).

A small model writes a draft first. On locodeck.app, a frontier model from Anthropic, OpenAI or Google then has the last word on it, for [up to about 5,000 words a day](/docs/plans-and-limits#rate-limits) in each account, each language counted. After those, or when it cannot be reached, the small one looks at its drafts itself. On an instance of your own, [you choose the models](/docs/self-hosting#give-a-frontier-model-the-last-word). They can change over time, so the [history](/docs/review-and-qa#history) of a text names the one that had the last word. None of them sees your code. An agent that you connect to the [MCP server](/docs/mcp) can.

- A plural gets a sentence for every form the language has, so an English text with `one` and `other` comes back in Polish with `few` and `many` too.
- An answer that lost a placeholder, a tag or a plural form is asked for once more. If it is still wrong, nothing is stored and the text stays missing.
- With `%d` and `%s` in one text, the values print in the order of the text, and some languages need another one. Number them, as in `%1$d` and `%2$s`, and each language can move them.
- Each language speaks to people in one way, such as "vous" in French.
- Brazilian Portuguese (`pt-BR`) and European Portuguese (`pt-PT`) are asked for as what they are, and so is every other region.

## What AI reads

With each text, the model gets what your project knows about it. There is nothing to turn on. It all goes to Cloudflare, and on locodeck.app also to Anthropic, OpenAI or Google, which get a description of the pictures in place of them. When one of them gives no answer, the next gets it too. None of these companies trains AI on it: see [Privacy](/privacy).

| It reads | What that is |
|---|---|
| Pictures | The two newest [screenshots](/docs/review-and-qa#screenshots) of the string that show the text. AI looks at a picture once and keeps a sentence or two on it, which every language uses. |
| Strings near it | The three whose keys stand closest to it in the namespace. One that has a word in common with it brings its translation. |
| What it was before | The earlier text and its translation, when the base text has changed since |
| The memory | The two closest approved translations of the same text or of similar ones. Not for one short word, which can mean something else in another place. |
| Your words | The key, its description, the glossary, the note of the language and what the project says about its app |

The draft comes from the text and your words. The model that has the last word gets all of this. The [history](/docs/review-and-qa#history) of a text says what was read for it. A picture costs no credits. One call does not get to everything:

- The second look has to be done within the time of the call. When the model is slow, some drafts stay as they are.
- Looking at a new picture takes about two seconds, so a call looks at about 18 of them. It translates the other strings without theirs.
- An approved translation of the same text is always found. Similar ones are looked up for up to 20 strings a call, and for fewer in accounts with tens of thousands of strings.

## Tell it about your app

The more you wrote, the more it knows:

1. Say what your app is, for whom, and how it speaks. In Settings, that is About this app, up to 500 characters. In a terminal, it is `locodeck settings --about "Bus tickets for commuters. Friendly, short sentences."`
2. Describe a key that can be read in two ways, in the menu of its row on Strings. "Button that opens the ticket" settles what `Open` means. The model reads the first 500 characters.
3. Put names and your own terms into [the glossary](/docs/glossary).
4. Say what a translator into one language has to know, such as how to speak to people. In Settings, that is under Notes on languages, up to 500 characters. In a terminal, it is `locodeck languages note vi "Say bạn, never quý khách."`

To be formal in German or say "tu" in French, name that form in the note of the language. All of this holds from the next translation on. For a text that is there, open it and press Fill.

## Translate every change by itself

Turn on Auto-fill new strings in the project's settings, or run:

```bash
locodeck settings --auto-mt on
```

From then on, when someone saves a text in the base language, AI fills the languages that are still empty for that key, in the background. What the memory has goes in first, and [that needs no switch](/docs/translation-memory#what-fills-by-itself). A translation that is there is never replaced, also when the base text changed.

- It starts when a text is saved in the dashboard, by `locodeck set`, by the API or by an agent, with a login or a key that has the `translate` scope.
- It does not start for files: `locodeck push`, an import and a file you drop in the dashboard. Fill the languages after those.
- One batch of changes starts up to 40 translations, which have about half a minute. The rest stay missing until the next run.
- It stops without a message when credits, words or a daily limit run out. The texts stay missing, like any other.

In a pipeline, add one line for each language after the push, with a key that has the `translate` scope:

```bash
locodeck push
locodeck translate --lang vi
locodeck translate --lang ja
```

## What it costs

One AI credit is one word of your base text translated into one language. "Find your bus" has 3 words, so it costs 3 credits for each language. Every account has 1,000 credits to start with, which do not expire. Free gives you 100 more a month, Plus 1,000 and Pro 10,000, and [credit packs](/docs/plans-and-limits#ai-credits) add to them.

A translation from [the memory](/docs/translation-memory) costs nothing. Credits for a text that is not stored return to you. A project spends the credits of its owner, whoever starts the run.

## Call the API

```bash
curl -X POST https://locodeck.app/v1/projects/my-app/translate \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"language": "vi", "limit": 100}'
```

| Field | What it does |
|---|---|
| `language` | The language to fill |
| `namespace` | The namespace to fill. Without it, `default`. |
| `limit` | The most keys of this call, up to 100. Without it, 50. |
| `keys` | Translate these keys, also those that have a translation |
| `only_missing` | With `keys`: leave the translations that are there |
| `operation` | The `operation` of an earlier answer. This call is then undone together with that one. |
| `skip_keys` | Pass over these keys, up to 1,000. Send the ones that failed, or they take the first places of the next call. |

| In the answer | What it says |
|---|---|
| `translated` | How many texts were written, with those from the memory |
| `from_memory` | How many of them came from the memory, without credits |
| `remaining_missing` | How many are still missing. Call again until only keys that failed are left. |
| `operation` | What an undo takes back, or null when nothing was written |
| `failed_keys` | Keys without an answer an app could show. Nothing is stored for them, so try again or write them yourself. |
| `deferred_keys` | Keys that did not fit today's limit or the credits |
| `mt_quota` | The daily limit with less left, yours or the instance's: `limit`, `used` and `resets_at` |
| `credits` | What the owner has left: `plan`, `purchased` and `period_end`. Null on an instance without plans. |

## When it stops

| Answer | Why | What to do |
|---|---|---|
| 402 `plan_limit` | No text fits the credits, or the result would not fit the words of the plan | Buy a pack, upgrade, or wait for the next month |
| 429 `quota_exceeded` | The [characters of the day](/docs/plans-and-limits#rate-limits) are used up, for the account or for the instance | Go on after 00:00 UTC |
| 429 `rate_limited` | Too many calls in a short time | Wait as long as `Retry-After` says. The CLI does it for you. |
| 502 or 503 `mt_unavailable` | The model does not answer, or AI translation is turned off | Try again later, or ask who runs the instance |

A run that fits only in part translates what fits and lists the rest in `deferred_keys`. When only the memory filled something and AI cannot work, the answer is 200, and the next call says why AI stopped.
