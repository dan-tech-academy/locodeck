---
title: AI translation: fill missing strings in every language
description: Fill what a language lacks with one press, one command or one API call. What a run costs, what stops it, and how to translate every change by itself.
heading: Mind the gaps. Then fill them.
label: AI translation
summary: Fill the gaps once, or on every change.
updated: 2026-12-24
next: /features/ai-translation, /docs/review-and-qa, /docs/plans-and-limits
---

Press Fill on a language, run `locodeck translate --lang vi` or call the API, and AI writes every translation that is missing. It works from your base language, leaves texts that are there alone, and marks what it wrote so a person can check it.

## Fill a language

- In the dashboard: open the project and press Fill on a language. On Strings, Fill in an open text translates that one, also when it has a translation already.
- In a terminal: `locodeck translate --lang vi`.
- With an agent: the `machine_translate` tool of the [MCP server](/docs/mcp).
- With the REST API: `POST /v1/projects/:slug/translate`.

The command, the tool and the API fill one namespace at a time, and the dashboard goes through all of them. An API key needs the `translate` scope. A key approved in the browser by `locodeck login --project` does not have it. The command then uses your login if you have one; otherwise make a key in the project's settings.

## What you get

A text from AI has the state `translated` and the mark `machine`, or `mt: 1` in the API, so it waits under Review until someone [approves it](/docs/review-and-qa). Placeholders can come back changed, and the [QA checks](/docs/review-and-qa#qa-checks) find those. A plural that comes back broken is not stored: the text stays missing.

The model is `@cf/meta/m2m100-1.2b` on Cloudflare Workers AI. It gets the text and the two languages, and nothing about your app. It knows only the main part of a language tag: Brazilian Portuguese (`pt-BR`) is asked for as Portuguese. Read the result before you ship it.

## Translate every change by itself

Turn on Auto-fill new strings in the project's settings, or run:

```bash
locodeck settings --auto-mt on
```

From then on, when someone saves a text in the base language, AI fills the languages that are still empty for that key, in the background. A translation that is there is never replaced, also when the base text changed.

- It starts when a text is saved in the dashboard, by `locodeck set`, by the API or by an agent, with a login or a key that has the `translate` scope.
- It does not start for files: `locodeck push`, an import and a file dropped on Files. Fill the languages after those.
- One batch of changes starts up to 40 translations. The rest stay missing until the next run.
- It stops without a message when credits, words or the daily limit run out. The texts stay missing, like any other.

In a pipeline, add one line for each language after the push, with a key that has the `translate` scope:

```bash
locodeck push
locodeck translate --lang vi
locodeck translate --lang ja
```

## What it costs

One AI credit is one word of your base text translated into one language. "Find your bus" has 3 words, so it costs 3 credits for each language. Free gives you 100 credits a month, Plus 1,000 and Pro 10,000, and [credit packs](/docs/plans-and-limits#ai-credits) add more.

Credits for a text that failed, came back empty or came back broken return to you. A project spends the credits of its owner, whoever starts the run.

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
| `skip_keys` | Pass over these keys, up to 1,000. Send the ones that failed, or they take the first places of the next call. |

| In the answer | What it says |
|---|---|
| `translated` | How many texts were written |
| `remaining_missing` | How many are still missing. Call again until only keys that failed are left. |
| `failed_keys` | Keys the model gave no answer for, or a broken one. Nothing is stored for them, so write them yourself. |
| `deferred_keys` | Keys that did not fit today's limit or the credits |
| `mt_quota` | The instance's daily limit: `limit`, `used` and `resets_at` |
| `credits` | What the owner has left: `plan`, `purchased` and `period_end`. Null on an instance without plans. |

## When it stops

| Answer | Why | What to do |
|---|---|---|
| 402 `plan_limit` | No text fits the credits, or the result would not fit the words of the plan | Buy a pack, upgrade, or wait for the next month |
| 429 `quota_exceeded` | The instance has sent its 300,000 characters for today | Go on after 00:00 UTC |
| 429 `rate_limited` | Too many calls in a short time | Wait as long as `Retry-After` says. The CLI does it for you. |
| 502 or 503 `mt_unavailable` | The model does not answer, or AI translation is turned off | Try again later, or ask who runs the instance |

A run that fits only in part translates what fits and lists the rest in `deferred_keys`.
