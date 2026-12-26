# 0.13.0: a stronger model for AI translation

Status: being released on 2026-12-26. The owner loaded the credits and asked for the three makers to be turned on. The 70% of [plan.md](plan.md), point 2, was not reached with them (68.7%), and whether to go on tuning is for the owner to decide. The owner chose Claude Sonnet 5.6, because Opus costs too much, and later that day models of all three makers, Anthropic, OpenAI and Google.

On 2026-12-25 the owner allowed a high-end model in place of Gemma. Models of Anthropic, OpenAI and Google run through the same Workers AI binding, with no key of theirs, but only from prepaid credits of AI Gateway. The account had none until the evening of that day, so the first table is that of stand-ins.

## What was measured

The second look of the live version, with the same questions, on the second set (80 strings, 4 languages, open by now), against 0.7.0. The share is that of the pairs that differ. "Net" is how many of the 320 texts got better less those that got worse.

| Model | New version picked | Net, two Claude judges | Net, GLM 5.3 | Net, gpt-oss-120b |
|---|---|---|---|---|
| Gemma 4 26B, live | 61.5% | +50 | +46 | +55 |
| Qwen 3.8 27B | 39.9% | +1 | | |
| GLM 5.3 | 54.8% | +72 | | |
| DeepSeek V4.1 Flash | 58.6% | +89 | +71 | |
| Claude Haiku 5.5, stand-in | 57.2% | +76 | +58 | |
| Claude Sonnet 5.6, stand-in | 73.4% | +158 | +118 | +95 |
| Claude Opus 5.6, stand-in | 79.7% | +172 | +112 | +88 |

- Stand-in: an agent of that model answered the questions of the second look, on the drafts of DeepSeek. It read more than one question at a time, so the real calls can come out lower.
- The judges of the first two columns are Claude, which may favour Claude. The other two judges picked Sonnet in 66.6% and 66.4% of the pairs, and Opus in 66.2% and 65.5%. By them the 70% is not reached, but the gain over 0.7.0 is about twice that of Gemma.
- All of them see little between Sonnet and Opus. Opus costs twice as much.
- On the first set, DeepSeek was picked in 60.8% and GLM in 64.8%.
- Eight pairs of Gemma have no verdict. The set is open, so none of this is the final measure.

## What was decided

1. Gemma keeps the drafts, the pictures and the reading for spelling. Sonnet 5.6 has the second look, at every text that has words.
2. DeepSeek V4.1 Flash is out, for the drafts and as the model of an instance without credits: Workers AI allows it 20 requests a minute for a whole account, and Gemma 300.
3. The setting `AI_GATEWAY` turns Claude on. Without it everything works as in 0.12.0, but for the limit of an account in point 5, so an instance that somebody hosts needs nothing new.
4. Whatever goes wrong with Claude, an answer that nobody can read included, the draft is there. Gemma then looks at the texts that it looked at before. An error of the gateway, such as credits that ran out, ends the calls to Claude for that language of the request and is written to the logs.
5. The daily limits count Claude by its price, so 6,000,000 characters still stand for about 5 USD. From 80% of a limit on, Gemma works alone. The limit of an account goes from 600,000 to 3,000,000, since Claude would use up the old one after 1,500 to 3,000 short words. A call to Claude takes the most that it can cost before it begins and gives back the rest at its end, so calls that run together cannot pass the limits together.
6. Each call names the one company that may run the model, and turns the logs off. Without the name a gateway made since 9 December 2026 may also send the texts to Google or Amazon, which serve Claude too.
7. The privacy page names the makers whose models are set, and the history of a text names the model that had the last word. Where an answer of Claude was thrown away, that is Gemma.
8. No text goes without its translation because Claude is slow. Claude begins once all drafts are there, after a save those of all languages, and holds at most five of the six connections of a Worker. The price: in simulation, with 8 seconds for a look, Claude gets to 60 of 100 texts in one call and to all of 50, and to none when a save fills eight languages with forty texts each. How long it really takes decides whether that is enough.

Later on 2026-12-25 the owner chose to connect all three makers, and that models can be swapped at any time:

- The setting `AI_MODELS` is an ordered list of models with their prices. Without it there are three: `anthropic/claude-sonnet-5.6`, `openai/gpt-6.2-sol`, `google/gemini-4-hydrogen`. A model without a price is not asked, since the daily limits would not bound the bill.
- One model looks at a text, not three: the first of the list, the next where it fails, refuses, is cut off or leaves the text out, and Gemma after the last. A model that failed is not asked again for that language of the request. Without credits, or over a limit of the gateway, none of them is. The next model gets a plural whole, so that its forms use the same words.
- A failed call counts for a daily limit only where the connection broke, since then the work may have been done and paid. Whatever the gateway refuses is free, also where the refusal has no number.
- The order is a guess until it is measured. Only Claude has numbers, from a stand-in.
- Gemini Helium and Google AI Studio are out: Cloudflare's page of the one has no Zero Data Retention, that of the other no price.
- OpenAI keeps what its cache holds for up to 24 hours, also with Zero Data Retention. Its cache takes nothing where a request sets `prompt_cache_options.mode` to `explicit` and marks no place, so each request does. Each request also sets `store` to false. Models before GPT-5.6 do not know that mode.
- Google keeps what its cache holds for up to 24 hours, from 4,096 tokens on, and turns it off only for a whole project of Google Cloud, which here is Cloudflare's. Cloudflare says that Zero Data Retention uses endpoints that keep nothing, not whether that covers this cache. So the privacy page says that a cache may hold a text for up to 24 hours.
- Cost: by the prices OpenAI's model costs what Sonnet does and Google's three quarters of it, if they think as much.

Cost of the second look for 1,000 words, reckoned from the tokens of the live version: Sonnet about 0.16 USD without thinking and 0.31 with twice as many tokens for it, Opus 0.33 and 0.62. A pack of credits sells 1,000 words for 0.60 to 1.00 USD. The 1,000 credits of a new account would cost up to 0.31 USD with Sonnet. At 5 USD a day that is 15,000 to 30,000 words a day for the whole service.

## State

The code, the tests and the docs are written. Two isolated reviews found defects, which are fixed: the worst lost translations when Claude was slow, let calls at the same time pass the daily limit, and took an answer that nobody could read for a yes to every draft. In the simulations of the second review as many texts are lost with a slow Claude as without Claude. No call to Claude has gone through yet: the account has no credits, and each one ends with 402. So nothing here says how good, how fast or how dear the real thing is.

The comparison pages were rewritten on 2026-12-25 to win readers for locodeck, and on that occasion every page below `site/` went back to what locodeck.app does: Gemma translates, and Claude is an option of an instance with a gateway. main `61f4cf3` was live on locodeck.app from 2026-12-25 12:58 UTC on, as Worker version `3251890b-55b3-4e1b-b391-c83d31ddc767`; the ways back are `736e5113-6f1b-49ad-a1d4-97f60de5c382` (`a2f381d`) and `90a13826-d627-4a5f-a0e4-4224e2310536` (0.12.0). The versions stay at 0.12.0 and `AI_GATEWAY` is not set. A third isolated review ran the code of `55a3440` and `368065a` side by side without the setting: the same daily counts over 4,000 reservations, and the same texts in 596 of 600 runs. The four others were runs of 100 texts with a model that nearly always fails, and lost fewer texts than before.

The three makers went to main as `8af6cc3` and have been live on locodeck.app since 2026-12-25 as Worker version `6cb4d7df-d436-4f0f-9f9e-e98272dbfdbd`, still without `AI_GATEWAY`. The way back is `3251890b-55b3-4e1b-b391-c83d31ddc767` (`61f4cf3`). A fourth isolated review compared 1,200 runs of the translation code and 160 of its routes without the setting: the same requests, texts and daily counts. With it, 1,500 runs with models that fail lost no text and named no model wrongly. A test account on locodeck.app got its translations from Gemma, and the history says so.

## Measured with the real models, 2026-12-25

The owner loaded 10 USD. Gemma's drafts were the same for all. The two open sets have 80 strings in 4 languages each, so 320 texts. The share is that of the pairs that differ from 0.7.0, and "net" the texts that got better less those that got worse.

| Model, effort | Set 2, GLM 5.3 | Set 2, gpt-oss-120b | Set 3, GLM 5.3 | Set 3, gpt-oss-120b | USD for 1,000 words | Median call | Slowest call |
|---|---|---|---|---|---|---|---|
| Gemma alone, live | 60.7%, +45 | 65.0%, +47 | 59.9%, +31 | 62.1%, +28 | | | |
| Claude Sonnet 5.6, low | 71.6%, +116 | 70.3%, +98 | 75.6%, +97 | 71.7%, +79 | 0.32 to 0.39 | 4.2 to 5.6 s | 8.1 s |
| GPT-6.2 Sol, medium | 73.3%, +119 | 69.9%, +95 | 72.9%, +96 | 68.7%, +72 | 0.21 | 5.1 s | 7.7 s |
| GPT-6.2 Sol, low | 71.0%, +104 | 67.4%, +81 | 71.5%, +89 | not judged | 0.16 | 3.0 s | 4.0 s |
| Gemini 4 Hydrogen, low | 73.8%, +90 | 70.7%, +76 | not run | not run | 0.43 | 7.5 s | 16.0 s |

- Sonnet against GPT at medium, pair by pair: even for GLM (net 7 and 12 for GPT, the second with 29 of 150 pairs left out) and gpt-oss (net 1 for GPT on set 2), while Gemini, the one judge of their class that made neither, picked Sonnet (net 19 and 26). Gemini's own translations lose against Sonnet's for both open judges.
- So the order stays Anthropic, OpenAI, Google. OpenAI's model gets the effort medium. Google's thinks the most, and is the slowest and the dearest.
- No text went without its translation. Of 2,240 texts that a model looked at, 6 kept Gemma's draft because its answer could not be used, all with GPT on set 3. So an answer without its placeholder and a plural split over two calls are rare, and both stay as they are.
- The credits went down by 1.65 USD where the token counts say 1.66.
- OpenAI and Anthropic reported no cached tokens for the same question of 6,500 words asked three times. Google cached 4,650 of 6,707 tokens, as its documentation says.
- A call that names an unknown provider ends with "7003: Invalid cf-aig-allowed-providers header", so the header reaches the gateway.
- At a spend limit the binding throws "2045: Spend limit exceeded: rule ...", which ends the calls for that request, and Gemma did the looks. Limits of the gateway can be set over the API, policies cannot. A gateway that is not there gives 2001.

The closed set decides, by a rule written down before it was opened: 80 strings, 4 languages, translated once with the default models by the code of this release; three judges, none of them made by the maker of the translations (GLM 5.3, gpt-oss-120b, Gemini 4 Hydrogen), each pair asked twice with the places changed. The new version passes if the mean of the three shares is 70% or more.

The result, run once on 2026-12-25: **68.7%, so the 70% is not reached.** The three judges picked the new version in 65.1% (GLM), 69.4% (gpt-oss) and 71.5% (Gemini) of the 186 pairs that differ, and the old one in 22.3%, 28.0% and 12.0%. The rest was "same". Two pairs have no verdict of Gemini, because the budget of the trial ended. Net, 80, 77 and 110 of the 320 texts got better, and every language gained with every judge. All 320 had their last word from Sonnet, none is empty, the median call took 4.3 seconds, the slowest 7.2, and 1,000 words cost 0.37 USD. Gemma alone had 60.3% on its closed set, with other judges. The set is open from now on.

A text on its own costs more: about 0.003 USD for each language, since the instructions go along with every call. So 1,000 strings of one word, saved one by one, would cost about 3 USD. The daily limits count that too.

## Before the release

1. Credits, which only the owner can load: the API for it refuses everything but a dashboard session, and PayPal does not work for it. The least is 10 USD.
2. The gateway `default`: Zero Data Retention on, logs off, and at most 5 USD a day as a second bound, by a policy ("Allow until capped" for Everyone), which has taken the place of the spend limits. A request over it is documented as "Spending limit exceeded" without a number, which worker/frontier.ts knows by its words: see what the binding throws, with a cap that is soon reached. See that a call which names an unknown provider fails, or the header does not reach the gateway.
3. One call to each of the three, since each format is written from the docs alone: that the answer comes in the form that worker/frontier.ts reads, that the count of tokens is that of the bill, and that OpenAI and Google report no cached tokens when they are asked the same twice, with more than 4,096 tokens. From 12 January 2027 Google takes 1.25 times the price for what it writes to its cache, which the daily limits do not count.
4. Measure each of the three on the open sets, which decides the order: effort `low` against `medium`, how long a call of 12 texts takes (a call has 25 seconds, 13 in the background), and what 1,000 words cost. Count two kinds of wasted looks as well, both of which end in the draft: an answer that an app cannot show, such as one without its placeholder, does not go to the next model, and a plural that is split over two calls is not improved when two models answered it. If they are many, change that.
5. Then once on a new set that nobody who worked on the prompts has seen, with judges of more than one family.
6. Put what was measured into the docs: the trial on /features/ai-translation is that of Gemma, and the limits do not say how many words Claude gets to.
7. README.md: say that frontier models have the last word on locodeck.app too.
8. The pages below `site/`: the owner wants no model named, only "frontier models from Anthropic, OpenAI and Google". Today the pages say that of the agents that people connect over MCP. Once Claude is on, they can say of the built-in AI what is then true of it, by maker and not by model.
9. The versions, the whole suite, an isolated review from `55a3440` on, and the rest of a release.

## Open, for the owner

- Whether free accounts get the frontier models too. As written, everybody does.
- Whether 5 USD a day is still the right bound.
