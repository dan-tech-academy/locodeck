# The core, better than Tolgee: 0.8.0 to 0.13.0

Status: 0.8.0 to 0.13.0 are live. One point is not reached: the AI measure in point 2 below, 68.7% where 70% was agreed. It is for the owner to decide ([release-0.13.0.md](release-0.13.0.md))

Objective: ten features that a small app team uses daily, each better than Tolgee's at a point that anybody can check against Tolgee's docs, live on https://locodeck.app in five releases. The preview the owner confirmed is [reports/261224-1225-advise-better-than-tolgee-preview.html](../reports/261224-1225-advise-better-than-tolgee-preview.html).

## Done means

1. The ten features run on https://locodeck.app, on every plan, and work from the dashboard, the REST API, the CLI and the MCP server (the React package stands outside those four). Each reaches the last column of the table below.
2. AI context: on at least 60 ambiguous strings and 4 languages, a blind AI judge picks the new version in at least 70% of the pairs that differ. The older set, 40 strings in 8 languages, is still stored in full with no placeholder lost. Not reached: 60.3% on 2026-12-24, and 61.1% on 2026-12-25 with a version that is not released, since it is hardly better than what is live ([release-0.9.0.md](release-0.9.0.md#measuring)). With a frontier model for the last word it is 68.7% on a new closed set, by three judges, still short of the 70% ([release-0.13.0.md](release-0.13.0.md#measured-with-the-real-models-2026-12-25)). The older set is.
3. CDN: an edited string changes at the public link within 60 seconds, and an older version can be brought back, measured on the live site. Measured on 2026-12-25: 20 of 20 changes, the longest 15.3 seconds at the address and 30 in a browser that had the older file; an older version was back after 8.5.
4. Formats: sample files of each format come back without losing strings, plurals or notes.
5. React: the package is on npm, smaller than Tolgee's when measured the same way, runs in a Next.js app, and text can be edited on a real production build with sign-in only.
6. The comparison page, docs, README and pricing match what is there, including where Tolgee is still better.
7. For each release: the whole suite passes, an isolated review is clean, merged, deployed, checked on the live site, in the MCP Registry.

| Feature | Tolgee, by its docs | locodeck when done |
|---|---|---|
| Translation memory | Inside one project on every plan, shared from Optimise | Shared by all of the owner's projects, every plan, nothing to set up, TMX in and out |
| Context for AI | Pictures, descriptions, language notes, memory. Nearby strings need its SDK | All of those and the older translations, without an SDK, and it shows what was read |
| QA | 19 checks, from Optimise. Spelling by dictionary, off by default | All 19 on every plan, spelling and grammar read by AI, CI goes red on errors |
| CDN | One configuration free, more from Optimise, up to 15 minutes | Several on every plan, live in 60 seconds, one press back to an older version |
| Tags and bulk actions | There, with export by tag. The docs name no undo | There, with export by tag, and Undo right after |
| Trash | 7 days. A name that is taken blocks restoring | 30 days. Restores under another name then |
| Comments | With mentions and email. Not in its MCP tools | With mentions and email, from MCP and the CLI too |
| Rights by language | Ready-made roles. Single rights from Manage | Five roles and languages chosen for each person, on every plan with more people |
| Formats | About 18 | Every one of theirs |
| React and Next.js | Good SDK. Editing in production needs its extension or a key | A smaller package. Editing in production needs only sign-in |

Out of scope: branching, tasks, suggestions and community translation, Figma, Slack, SDKs other than React, a browser extension, reading keys out of code, SSO, ordering human translation, prices and seats, models other than Gemma (until 2026-12-25, when the owner allowed a stronger one), and any claim that the AI is better than Tolgee's.

Constraints: the design rules (Material Expressive, no borders, no hairlines, few fonts, short copy, the UI shows the feature), content in English, API, CLI and MCP clients that exist keep working, self-hosting needs no further service, the AI ceiling of about 5 USD a day stays.

## Releases

| Release | Holds |
|---|---|
| 0.8.0, live | Rights by language, tags, bulk actions with undo, trash |
| 0.9.0, live | Translation memory, AI context, all QA checks (closes issues 53 and 58) |
| 0.10.0, live | Comments, notifications, formats |
| 0.11.0, live | CDN, comparison page |
| 0.12.0, live | React package |
| 0.13.0, live | Frontier models of Anthropic, OpenAI and Google for AI translation |

The npm organization came from the owner on 2026-12-25, so the React package goes out by itself and the CDN did not wait.

Details: [release-0.8.0.md](release-0.8.0.md), [release-0.9.0.md](release-0.9.0.md), [release-0.10.0.md](release-0.10.0.md) with [formats.md](formats.md), [release-0.11.0.md](release-0.11.0.md), [release-0.12.0.md](release-0.12.0.md), [release-0.13.0.md](release-0.13.0.md).

Issues: https://github.com/dan-tech-academy/locodeck/issues/66, https://github.com/dan-tech-academy/locodeck/issues/67, https://github.com/dan-tech-academy/locodeck/issues/68, https://github.com/dan-tech-academy/locodeck/issues/72.

## Decisions

- Strings in the trash do not count toward the plan's words.
- People who are on a team already keep every right they have.
- Existing API clients that invite without naming a right give what they gave before.
- The database is backed up before each migration.
- Tolgee's page on tags says that they cannot choose what is exported, its page on exports says how they do (read on 2026-12-24). The second one counts, so export by tag is no point in locodeck's favour.
