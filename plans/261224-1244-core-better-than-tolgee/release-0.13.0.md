# 0.13.0: a stronger model for AI translation

Status: in progress with Claude Sonnet 5.6, which the owner chose on 2026-12-25 because Opus costs too much. Part of [plan.md](plan.md), point 2.

On 2026-12-25 the owner allowed a high-end model in place of Gemma. Models of Anthropic, OpenAI and Google run through the same Workers AI binding, with no key of theirs, but only from prepaid credits of AI Gateway. The account has none, so none of them could be called yet.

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

## Proposal

1. Sonnet 5.6 for the second look, DeepSeek V4.1 Flash for the drafts.
2. An instance without credits, such as a self-hosted one, uses DeepSeek for both.
3. Measured once on a new set that nobody who worked on the prompts has seen, with judges of more than one family.

Cost of the second look for 1,000 words, reckoned from the tokens of the live version: Sonnet about 0.16 USD without thinking and 0.31 with twice as many tokens for it, Opus 0.33 and 0.62. A pack of credits sells 1,000 words for 0.60 to 1.00 USD. The 1,000 credits of a new account would cost up to 0.31 USD with Sonnet.

## Open, for the owner

- Loading credits: a purchase.
- Whether free accounts get the strong model too. The daily limit of 6,000,000 characters is reckoned for Gemma at about 5 USD, and has to come down for a dearer model.
