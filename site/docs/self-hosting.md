---
title: Self-host a translation management system on Cloudflare
description: Deploy locodeck to your own Cloudflare account: database, address, email, Google and GitHub sign-in, bot protection, cost limits and billing with Polar.
heading: Your own locodeck, on your Cloudflare account.
label: Self-hosting
summary: Deploy it, set it up, keep costs in check.
updated: 2026-12-26
next: /docs/cli, /docs/teams, /docs/plans-and-limits
---

locodeck is open source under the MIT license and runs in your own Cloudflare account. Create a database and a bucket, apply the migrations and deploy one Worker, and you have the dashboard, the API, the MCP server and the CLI at your own address.

Your instance uses its own address in every command, link and setting. Where these docs write `https://locodeck.app`, put yours. Below, `<instance>` stands for its host.

## What runs where

One Cloudflare Worker serves the dashboard, the REST API, the MCP server, the CLI and the SDK. The dashboard is static files without a build step. Passwords are stored as PBKDF2 hashes.

| Part | What it holds | Binding |
|---|---|---|
| D1 | Accounts, projects, texts and history | `DB` |
| R2 | Screenshots, and the files of [deliveries](/docs/delivery) | `SCREENSHOTS` |
| Workers AI | Nothing. It translates, looks at screenshots and reads for spelling with `@cf/google/gemma-4-26b-a4b-it`. [Frontier models](#give-a-frontier-model-the-last-word) are asked through it too, if you turn that on. | `AI` |
| Email Sending | Nothing. It sends login codes, reset links and emails about comments. | `EMAIL` |
| Static assets | The dashboard and the SDK | `ASSETS` |

## Deploy it

You need a Cloudflare account, Node.js and git.

### 1. Get the code

```bash
git clone https://github.com/dan-tech-academy/locodeck.git
cd locodeck
npm install
```

### 2. Make the database and the bucket

```bash
npx wrangler d1 create locodeck
npx wrangler r2 bucket create locodeck-screenshots
```

Copy the `database_id` from the first answer into `wrangler.jsonc`.

### 3. Apply the migrations

```bash
npx wrangler d1 migrations apply locodeck --remote
```

Without `--remote`, wrangler applies them to a local database.

### 4. Deploy

```bash
npx wrangler deploy
```

This also sets up two tasks, one each hour and one each minute, and four rate limiters: `OAUTH_RATE_LIMITER`, `AUTH_RATE_LIMITER`, `API_RATE_LIMITER` and `DELIVERY_RATE_LIMITER`. The `namespace_id` of each has to be unique in your Cloudflare account, so change the numbers in `wrangler.jsonc` if another Worker of yours has them.

Someone who opens the instance now gets the log-in page and can sign up. On the Workers Free plan, [lower the write budgets](#set-the-daily-limits) first.

## Upgrade it

Get the new code, run `npm install`, apply the migrations as in step 3, and then deploy, so that new tables exist before the code needs them.

Version 0.6.0 brings the glossary with `0017_about_and_glossary.sql`, another model for AI translation, and higher [daily limits](#set-the-daily-limits) for it in `wrangler.jsonc`. Look at those before you deploy.

Version 0.7.0 gives every account 1,000 AI credits to start with, on an instance that [sells plans](#turn-on-billing-with-polar). `0018_welcome_credits.sql` gives them to the accounts you have. The version before it makes accounts without them, so this migration comes after the deploy. If you applied it first, or together with those of older versions, run it again once you have deployed. Nobody gets the credits twice:

```bash
npx wrangler d1 execute locodeck --remote --file migrations/0018_welcome_credits.sql
```

An API client that makes projects without a `slug` finds one thing changed in 0.7.0. Where a project with that name got it a 409, it now makes another one, with a number in its ID.

Version 0.8.0 brings rights for each member, tags, bulk actions with undo and the trash. `0019_rights_tags_trash.sql` only adds columns and tables, so apply it before you deploy, as usual. Everyone who is on a team, and every invite that waits, gets the right to manage, which is what members could do until then.

Version 0.9.0 brings the [translation memory](/docs/translation-memory), more [checks](/docs/review-and-qa#qa-checks) and AI translation that reads pictures. `0020_memory_checks_context.sql` adds columns and tables and replaces one index, so apply it before you deploy. The version before it keeps working on it. In projects that you have, the memory fills by itself only where automatic translation was on. Members with the right to manage can change that.

For scripts and for your bill, three things change in 0.9.0:

- `locodeck qa` ends with exit code 1 when it finds an error. Before, it ended with 0 whatever it found. Add `--fail-on never` where a job has to go on as it did. It also stops at a flag it does not know, with exit code 2.
- `GET /v1/projects/:slug/qa` and `run_qa` also report the new checks, most of them as warnings. Each issue has a `severity`, and a script that stops when the list is not empty should look at that.
- The first translation of a string with pictures sends them to Workers AI once.

Version 0.10.0 brings [comments and notifications](/docs/comments). `0021_comments_notifications.sql` only adds tables, so apply it before you deploy. If your instance sends email, it now also sends some about comments: look at [their limit](#turn-on-email) first.

It also reads and writes [nineteen file formats](/docs/file-formats) in place of nine. `pull` now changes JSON, CSV, PO and XLIFF files in place, where it wrote them anew before, and an import with more than 10 MB of `data` answers 413.

Version 0.11.0 brings [deliveries](/docs/delivery). `0022_deliveries.sql` only adds tables, so apply it before you deploy. The files go into the bucket you have. If you keep a `wrangler.jsonc` of your own, take two things over from the new one: the rate limiter `DELIVERY_RATE_LIMITER`, and `* * * * *` under `crons`, which publishes what a request left behind.

Version 0.12.0 brings the [React package](/docs/react). There is no migration and no new setting.

Version 0.13.0 can [give a frontier model the last word](#give-a-frontier-model-the-last-word) on translations. There is no migration, and nothing changes until you turn that on, but for one default: `ACCOUNT_MT_DAILY_CHAR_LIMIT` goes from 600,000 to 3,000,000.

Version 0.14.0 speaks Vietnamese beside English, in the dashboard and in emails. `0023_account_language.sql` only adds a column, the language of an account, so apply it before you deploy. There is no new setting.

Version 0.15.0 has the public pages in Vietnamese too, at addresses that begin with `/vi`. There is no migration and no new setting.

> Another migration goes after the deploy too. `0013_drop_admin_and_enterprise.sql` removes columns that the code before it reads, so if your instance does not have it yet, deploy first and apply the migrations after.

That migration ended the former Enterprise plan and instance admins. An Enterprise account without a live Polar subscription moved to Free. One with a live subscription moved to Pro, until Polar's next event about it says which plan it is on. Its credits were capped at the new plan's allowance, and credits an admin had granted stayed as purchased credits.

## Give it its own address

A new instance answers at a `workers.dev` address. To use a domain of yours, such as `locodeck.example.com`, open the Worker under Workers & Pages in the Cloudflare dashboard, then Settings, Domains & Routes, Add, Custom Domain. The domain has to be active in the same account. Cloudflare makes the DNS record and the certificate.

> Do not put the domain in `wrangler.jsonc`. Once that file has a route, `npx wrangler deploy` turns the `workers.dev` address off, and every program that still uses it stops working.

The instance answers at both addresses then. To send people to the new one, store two settings. Each command asks for its value:

```bash
npx wrangler secret put SITE_URL         # the address people open: https://locodeck.example.com
npx wrangler secret put SITE_OLD_HOSTS   # the hosts it had before, separated by commas: locodeck.example.workers.dev
```

- The pages people open move: the dashboard, `/demo`, `/device` and the public pages, such as `/pricing`. Links into the dashboard keep working.
- What programs use stays where they ask: the REST API, MCP, the sign-in of connected apps, the installers, the CLI, the SDK and the addresses of deliveries. [The CLI](/docs/cli#after-an-instance-moved) shows how to move a folder that is linked to the old address.
- People log in again, because a browser keeps a login for one address only.
- If you use [bot protection](#turn-on-bot-protection), add the new host to the widget first, and to `TURNSTILE_HOSTNAMES` if you set it. Otherwise nobody can sign up there.
- If you use [Google or GitHub](#turn-on-google-and-github), add the new callback address there.

To go back, run `npx wrangler secret delete SITE_OLD_HOSTS`. Browsers remember a move for up to an hour.

## Show public pages

A visitor who is not signed in gets the log-in page. That suits an instance for you and your team. One that is open to everyone can show a landing page instead, with pages for prices, terms and privacy, and with these docs and the other pages in `site/`. They appear once the instance says who runs it:

```bash
npx wrangler secret put SITE_OPERATOR   # the person or company that runs it, as the terms name them
npx wrangler secret put SITE_CONTACT    # the email address people can write to
npx wrangler secret put SITE_COUNTRY    # the country whose law applies, on both pages
```

`SITE_OPERATOR` turns the pages on. Until the other two are set, the pages mark the gap. If the instance has [a status page](#add-a-status-page), `SITE_STATUS_URL` puts a link to it at the end of every page. Its address has to start with `https://`.

All four are shown to everyone, on the pages and in `GET /v1/auth/config`. They and the two settings above are secrets only to keep them out of `wrangler.jsonc`, which everyone who hosts a copy starts from. To hide the pages again, run `npx wrangler secret delete SITE_OPERATOR`.

Their texts name the prices of the hosted locodeck. If you sell plans at others, change them in `public/js/views/`, `worker/pages/app-pages.ts` and `site/`. What `site/docs/support.md` says about answers and backups is true of the hosted one, so change that too.

> The terms and the privacy policy describe the hosted instance: what it stores and for how long, that Cloudflare Web Analytics counts page views, that Polar sells the plans, and that nothing is refunded. Read `public/js/views/legal.js` and change what is not true of yours before you turn the pages on. They are not legal advice.

## Turn on email

An instance sends login codes, password reset links, and emails to people who are named or answered in a [comment](/docs/comments#emails). If you like, it also [helps new people start](#help-new-people-start). Email needs an address to send from. Without one, the log-in page offers neither codes nor resets, both calls answer 503 `email_unavailable`, and comments show at the bell alone.

1. Turn on [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/) for a domain in your account or a subdomain of it: `npx wrangler email sending enable mail.example.com`. This adds the DNS records it needs: MX, SPF, DKIM and DMARC.
2. Run `npx wrangler secret put EMAIL_FROM` and type an address on that domain, such as `no-reply@mail.example.com`. The `EMAIL` binding is in `wrangler.jsonc` already.
3. Deploy.

On the Workers Free plan, Cloudflare delivers only to addresses you have verified in your account. Sending to anyone needs the Workers Paid plan.

All email of a Cloudflare account shares one daily quota, so an instance sends at most 100 reset links and 200 login codes in 24 hours, and 500 emails about comments and 500 that help new people start a UTC day. Change that with `RESET_EMAIL_DAILY_LIMIT`, `CODE_EMAIL_DAILY_LIMIT`, `NOTIFICATION_EMAIL_DAILY_LIMIT` and `GUIDE_EMAIL_DAILY_LIMIT` under `vars` in `wrangler.jsonc`, or set one to `0` to turn that kind off. The quota can be small for a new account. If it is below the sum of them, lower the last two, or they can use up what login codes need. The Worker logs when a limit is reached, and Cloudflare's error code when an email cannot be sent, never the address.

## Help new people start

An instance can send a few emails to people who signed up and did not get far. Each goes to a person once at most, and a first translation ends them:

| When | To whom | What it says |
|---|---|---|
| A day after sign-up | No string is in yet | How to type a first line, with a link to the project, or to making one |
| A day after the first string | There are strings, and no translation | To pick a language, with what it costs where you sell plans |
| A week after sign-up | Still no string is in | A question from you, in words alone: what made you stop? |

They go only to addresses that are [proven](/docs/comments#emails) or come from Google or GitHub, never to members of somebody's team, and not later than two weeks after sign-up. Each has a link that turns them off without a sign-in. The notification settings do that too.

1. Turn on email sending for a subdomain of its own, such as `start.example.com`, as [above](#turn-on-email). Cloudflare stops sending to whoever marks an email as spam, and it does so for each sending domain. So login codes still reach them.
2. Store the settings with `npx wrangler secret put`:

| Setting | What it is |
|---|---|
| `GUIDE_EMAIL_FROM` | The address these emails come from, such as `hello@start.example.com` |
| `GUIDE_EMAILS_SINCE` | A time, written like `2027-01-04T00:00:00Z`. Only accounts made then or later get them |
| `GUIDE_EMAIL_NAME` | Your first name. The last email says "I'm … I make locodeck", and is not sent without it |
| `SITE_URL` | The address of your instance, where the links lead |

With the first two and `SITE_URL` they are on. Answers go to `SITE_CONTACT` when that is an email address. Sign-up then also asks, with a box nobody ticked, who wants news and offers. locodeck keeps the answer and sends neither: `news_at` in the table `notification_settings` says since when somebody wants them. Write to proven addresses only, since a sign-up with a password takes any address.

The privacy page says that you send these emails, see who signed up and how many strings they have, and may write to them yourself.

### A summary each morning

With `SUMMARY_TO`, an address of yours, you get an email at 01:00 UTC: how many people signed up, have a project, strings and a translation, came back 12 hours after sign-up or later, and pay, and how many more than the day before. It names those who may be worth a personal email, by address and number of strings: people with 300 strings or more, or with the address of a company. They have to have a proven address, get the emails above and not have turned them off. Nobody is named twice, unless the first email may not have arrived. No string is ever in it.

`SUMMARY_LANGUAGE`, such as `vi`, is its language, and `SUMMARY_WITHOUT` has the IDs of accounts that do not count, such as your own, with commas between.

## Make a reset link by hand

On an instance that sends no email, you can make a link for someone who lost their password. Run this in the checkout, with `wrangler` logged in to the Cloudflare account, and pass the link on yourself. It works once, for an hour.

```bash
email='person@example.com'
token=$(openssl rand -hex 32)
hash=$(printf %s "$token" | openssl dgst -sha256 | sed 's/.* //')
npx wrangler d1 execute locodeck --remote --command "INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) SELECT '$hash', id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 hour') FROM users WHERE email = '$email'"
echo "https://<instance>/#/reset?token=$token"
```

## Turn on Google and GitHub

Each one turns on when both of its settings are stored. Its button then shows on the sign-up and log-in pages.

1. For Google, make an OAuth client of the type Web application in the [Google Cloud console](https://console.cloud.google.com/auth/clients). Its authorized redirect URI is `https://<instance>/v1/auth/providers/google/callback`. Under Audience, publish the app: while it is in testing, only the test users you list can come in. It asks for `openid`, `email` and `profile`, which need no review by Google.
2. For GitHub, register an app under [Settings, Developer settings, OAuth Apps](https://github.com/settings/developers). Its authorization callback URL is `https://<instance>/v1/auth/providers/github/callback`.
3. Store what they gave you. Each command asks for its value.

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
```

Deleting a secret turns its button off. People who came in only that way can still get in with a login code or a reset link, if the instance sends email.

## Turn on bot protection

Sign-up can ask for a [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) check, which makes it much harder to create accounts in bulk. It is off until both the site key and the secret are set. With only one of them, sign-up stays open without a check.

1. In the Cloudflare dashboard, open Turnstile and add a widget in managed mode for the host of your instance. Do not add `localhost` to the widget of an instance that people use.
2. Put the site key in `wrangler.jsonc` under `vars` as `"TURNSTILE_SITE_KEY"`.
3. Store the secret key with `npx wrangler secret put TURNSTILE_SECRET`.
4. Deploy.

The sign-up form then shows the check, also on the page where a connected app asks for access. `POST /v1/auth/signup` needs the widget's token as `turnstile_token`, and accepts only one solved for the action `signup` on the instance's own host. If the form is served on other hosts than the API, list all of them in the var `TURNSTILE_HOSTNAMES`, separated by commas. That list replaces the API's own host.

| Answer | Why |
|---|---|
| 400 `validation` | There is no token |
| 403 `captcha_failed` | The check failed or its token expired |
| 503 `captcha_unavailable` | Cloudflare cannot be reached. Nobody signs up unchecked. |

`GET /v1/auth/config` says whether the check is on. Turnstile's test keys do not work here: they answer for the host `example.com` and without an action. Try it with the real keys.

## Give a frontier model the last word

AI translation works without this: Gemma on Workers AI writes a draft and looks at it again. With an AI Gateway, a frontier model from Anthropic, OpenAI or Google does the second look instead. You need no account with any of them, since Cloudflare bills them from credits that you load first.

1. In the Cloudflare dashboard, open AI, AI Gateway and create a gateway, for example `default`.
2. In its settings, turn on Zero Data Retention, turn off the logs and leave caching off. The privacy page of your instance says that a cache may hold a text for up to 24 hours and that nothing else is kept, which is true only with these settings.
3. Under Credits Available, choose Manage and load credits. This takes a credit or debit card that is not prepaid. PayPal, Apple Pay and Google Pay do not work here.
4. Name the gateway under `vars` in `wrangler.jsonc`, and deploy:

```jsonc
"AI_GATEWAY": "default"
```

The first model has the last word. Where it fails, refuses or leaves a text out, the next one looks at what is left, and Gemma after the last. So you pay one of them for a text, seldom more. Without another setting they are these three, at the prices of December 2026:

| Model | For a million input tokens | For a million output tokens |
|---|---|---|
| [`anthropic/claude-sonnet-5.6`](https://developers.cloudflare.com/ai/models/anthropic/claude-sonnet-5.6/) | $2 | $10 |
| [`openai/gpt-6.2-sol`](https://developers.cloudflare.com/ai/models/openai/gpt-6.2-sol/) | $2 | $10 |
| [`google/gemini-4-hydrogen`](https://developers.cloudflare.com/ai/models/google/gemini-4-hydrogen/) | $1.50 | $7.50 |

To choose others, or another order, name them with these two prices from Cloudflare's [list of models](https://developers.cloudflare.com/ai/models/):

```jsonc
"AI_MODELS": "openai/gpt-6.2-sol 2/10, anthropic/claude-sonnet-5.6 2/10"
```

- Take only models whose page there says that they support Zero Data Retention, and from OpenAI only GPT-5.6 or later, since locodeck cannot turn off the cache of older ones. A model without a price, or of another maker, is left out, and the Worker's logs say so.
- The privacy page names the makers of your models, and the [history](/docs/review-and-qa#history) of a text names the model that had the last word.
- When the credits run out, or a cap of the gateway is reached, even one for a single model, translation goes on with Gemma alone, and the logs say which model `did not look at` how many translations. AI Gateway can also load credits by itself when few are left.
- In a trial with short texts on 25 December 2026, 1,000 words cost $0.32 to $0.39 with the first of these models, $0.21 with the second and $0.43 with the third. A text that is saved on its own costs about $0.003 for each language, because the instructions go along with every call.
- To cap what they spend in the gateway too, set a spend limit or a policy there. Translation goes on with Gemma once it is reached.
- Cloudflare adds 5% when you load credits. The [daily limits](#set-the-daily-limits) count each model by its price. From 80% of a limit on, Gemma works alone. A call to one of these three holds the most it can cost until it has its answer: about 50,000 characters for one word, and up to 300,000 for many long texts. So under a limit of 100,000 they seldom get to work.
- To turn them off, remove `AI_GATEWAY` and deploy.

## Set the daily limits

Cloudflare bills the requests a Worker answers, the rows D1 writes and the AI it runs. These settings, under `vars` in `wrangler.jsonc`, cap what an instance spends in a day:

| Setting | Default | What it caps |
|---|---|---|
| `ACCOUNT_MT_DAILY_CHAR_LIMIT` | 3000000 | Characters that AI translates or reads for spelling and grammar in a UTC day for the projects of one account |
| `MT_DAILY_CHAR_LIMIT` | 6000000 | The same for the whole instance. All of it costs about $5 at the prices of December 2026, with frontier models or without. `0` in this or the one above turns both off, with 503 `mt_unavailable`. |
| `ACCOUNT_DAILY_WRITE_LIMIT` | 200000 | Rows that requests for one account write in a UTC day |
| `DAILY_WRITE_LIMIT` | 1000000 | Rows that all requests write in a UTC day. `0` in this or the one above makes the instance read-only, with 503 `read_only`. |
| `RESET_EMAIL_DAILY_LIMIT` | 100 | Reset links sent in 24 hours |
| `CODE_EMAIL_DAILY_LIMIT` | 200 | Login codes sent in 24 hours |
| `NOTIFICATION_EMAIL_DAILY_LIMIT` | 500 | Emails about comments sent in a UTC day. What does not go out shows at the bell. |
| `GUIDE_EMAIL_DAILY_LIMIT` | 500 | Emails that help new people start, sent in a UTC day. What does not go out goes the day after. |

- You pay Workers AI yourself: [$0.10 for a million input tokens and $0.30 for a million output tokens](https://developers.cloudflare.com/workers-ai/platform/pricing/). In a trial with texts of about four words, that was $0.003 for 1,000 words, and $0.01 where AI looked at them again with pictures, near strings and the memory. What costs more counts for more characters, so a day at the limit of the instance stays at about $5.
- Workers AI gives away 10,000 neurons a day, enough for about 10,000 words in such short texts with all of that, or 30,000 without. Past them, AI translation costs money on the Workers Paid plan and fails on the Free plan.
- D1 bills every row a write touches, index entries included, and that is what locodeck counts, with the background work a request starts. The defaults keep a month of full days, 30 million rows, inside the 50 million a month of the Workers Paid plan.
- Undoing an action and restoring keys from the trash go on until twice the budget of an account or of the instance is used, because the action itself may be what used it up.
- On the Workers Free plan, D1 stops every database of your account for the rest of the day after 100,000 rows. Set both lower there, for example 10,000 for an account and 50,000 for the instance. That leaves room for requests that go over and for writes the budget does not count: the OAuth endpoints, the two tasks, last-used times and what a delivery that publishes by itself notes.
- A request that starts with budget left runs to its end. One import of 2,000 new keys can go about 24,000 rows over, and one bulk copy of 5,000 texts 45,000.
- Undoing a large deletion writes the most. In a trial, one request that brought back 454 strings in 11 languages, each text written once, wrote 52,212 rows. That is half of what D1 allows in a day on the Workers Free plan. A longer history adds to it.

What people see when a limit is reached, and every other rate limit, is in [plans and limits](/docs/plans-and-limits#rate-limits).

## Keep the bill in check

The limits by the minute use Workers Rate Limiting, which costs nothing, counts in each Cloudflare location on its own and is approximate. They apply to requests that come through Cloudflare. `wrangler dev` limits nothing.

They cannot do everything, so set these up in the Cloudflare dashboard:

- A request that gets 429 still runs the Worker, and Cloudflare bills it. On the Workers Paid plan, set a spend limit under Billing, Spend limits, and add budget alerts.
- D1, R2 and Workers AI have no spend limit of their own. The daily limits above cap rows written and AI. Rows read and screenshots stored have only the limits for each request, which slow one account or address down and do not stop many at once.
- A delivery reads its strings from D1 each time it is published. When those of one account have read 50 million rows in a UTC day, its changes go out every 15 minutes. The Workers Free plan has [5 million rows a day](https://developers.cloudflare.com/d1/platform/pricing/) for all your databases, so make large deliveries with `--manual` there.
- Many new accounts can each use a budget of their own until the instance's runs out. [Bot protection](#turn-on-bot-protection) makes them hard to create.
- On a domain of your own, WAF rate limiting rules stop abuse before it reaches the Worker. A `workers.dev` address cannot have them.
- On the Workers Free plan, Workers, D1 and Workers AI stop at their free allowance instead of billing more. R2 bills storage past its free tier.

## What the hourly task does

It removes what is no longer needed:

- expired OAuth requests, codes and tokens, and connected apps nobody uses
- expired requests of `login --project`
- reset links and login codes older than a day
- keys that have been in the trash for 30 days, with their pictures
- what was kept to undo actions older than a day
- pictures of deleted screenshots that R2 did not delete at once
- notifications older than 90 days
- versions of deliveries that nobody can go back to any more, with their files
- daily totals, billing events and IDs of deleted accounts older than 30 days

It sends the emails that [help new people start](#help-new-people-start), and those about comments that could not go out right away. With billing on, it also counts words and reads from Polar what no event reported.

The task of each minute publishes the changes of deliveries that a request left behind, and removes the files of deleted ones. At 01:00 UTC it sends [the summary](#a-summary-each-morning).

## Put the database back

D1 keeps the history of the database by itself: 30 days on the Workers Paid plan, 7 days on the Free plan. This is [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/), and it needs no setting.

```bash
npx wrangler d1 time-travel info locodeck
npx wrangler d1 time-travel restore locodeck --timestamp="2026-12-24T09:30:00Z"
```

> `restore` overwrites the whole database for everyone, and what was written after that minute is gone. Note the bookmark that `info` shows first: with `--bookmark` it takes you back.

Screenshots are in R2, which Time Travel does not cover. If you want copies of the database for longer, [`wrangler d1 export`](https://developers.cloudflare.com/d1/best-practices/import-export-data/) writes it to a file.

## Give deliveries an address of their own

An instance serves the files of [deliveries](/docs/delivery) itself, under `https://<instance>/p/`, and needs no setting for it. The folder `cdn/` has a small Worker that serves the same files at another address. It reads only the bucket, so apps get their strings also while the instance is down or being updated.

1. In `cdn/wrangler.jsonc`, put a domain of yours into `routes`, such as `cdn.example.com`, and the page that somebody sees who opens the bare address into `HOME`. If your bucket has another name, change that too.
2. Deploy it:

```bash
npx wrangler deploy -c cdn/wrangler.jsonc
```

3. In the `wrangler.jsonc` of the instance, add `"DELIVERY_URL": "https://cdn.example.com"` under `vars`, and deploy the instance.

New and old deliveries show that address from then on. The one at the instance goes on working.

With the [React package](/docs/react), tell your app where texts are edited: `<Locodeck editing="https://<instance>" …>`. The code on the Delivery page has it. Without it, a press on a text opens locodeck.app.

## Add a status page

The folder `status/` has the status page of the hosted instance: a Worker of its own that tries the website, the API and MCP, the database and AI translation, keeps 90 days and answers programs at `/status.json`. An instance works without it.

1. Make its database with `npx wrangler d1 create locodeck-status`, and copy the `database_id` into `status/wrangler.jsonc`.
2. In that file, put your instance into `TARGET` and the domain of the status page into `routes`. If both are on the same domain, the instance has to be there as a [custom domain](#give-it-its-own-address), not as a route.
3. Apply its migrations and deploy it:

```bash
npx wrangler d1 migrations apply locodeck-status --remote -c status/wrangler.jsonc
npx wrangler deploy -c status/wrangler.jsonc
```

Then store its address with `npx wrangler secret put SITE_STATUS_URL`, and your [public pages](#show-public-pages) link to it. `npx wrangler secret put CONTACT -c status/wrangler.jsonc` stores the address for help that the status page shows. The checks of AI translation ask the model for one word every 10 minutes, on your account.

Both run on Cloudflare, so an outage of Cloudflare itself takes both. `status/README.md` says what each check asks and how to try the page on your machine.

## Turn on billing with Polar

An instance can sell the [plans](/docs/plans-and-limits#plans) through [Polar](https://polar.sh), which is the merchant of record. Billing is on when `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_PRODUCT_PLUS` and `POLAR_PRODUCT_PRO` are all set. Without one of them, there are no plans, no limits on words, credits, keys or people, and no Plan page.

Try it first at [sandbox.polar.sh](https://sandbox.polar.sh), with a token from there and `POLAR_SERVER` set to `"sandbox"`. The sandbox has its own organizations, products, tokens and webhook secrets, so go through the steps again for production, and remove `POLAR_SERVER` or set it to `"production"`.

### 1. Make an organization

- Under Settings, Subscriptions, keep Allow multiple subscriptions off, as it is by default. An account follows one subscription. With two, it would follow whichever changed last while both bill.
- Under Settings, Customer Portal, turn off Enable subscription seat management. While it is on, the portal has its own Invite member button, and a person invited there gets nothing in locodeck.

### 2. Make the products

Plus and Pro are recurring products priced per seat, with a minimum of 1 seat. The first seat is the owner's, and each further one is a person on their team. A plan is one product billed every month, and another billed every year if you sell it that way too.

| Product | Billed | Fixed price | Price of a seat |
|---|---|---|---|
| Plus | Every month | None | $9 |
| Pro | Every month | $20 | $9 |
| Plus by the year | Every year | None | $75.60 |
| Pro by the year | Every year | $168 | $75.60 |

So the owner alone pays $9 or $29 a month, or $75.60 or $243.60 a year. The credit packs are three one-time products with fixed prices of $5, $20 and $60. Make every product private in Polar, so that a plan changes only on the Plan page.

### 3. Name the products

Put their IDs in `wrangler.jsonc`:

```jsonc
"vars": {
  // the daily limits stay as they are
  "POLAR_PRODUCT_PLUS": "<Plus product ID>",
  "POLAR_PRODUCT_PRO": "<Pro product ID>",
  // the plans by the year; leave one out to sell that plan by the month only
  "POLAR_PRODUCT_PLUS_YEARLY": "<Plus by the year product ID>",
  "POLAR_PRODUCT_PRO_YEARLY": "<Pro by the year product ID>",
  // productId:credits for each credit pack, separated by commas: a pack adds the credits given here
  "POLAR_CREDIT_PACKS": "<5,000 pack ID>:5000,<25,000 pack ID>:25000,<100,000 pack ID>:100000",
  // only while you try it in Polar's sandbox
  "POLAR_SERVER": "sandbox"
}
```

- Keep a product here while it has subscribers, also the ones by the year. Without it, renewals give no credits and new seats do not arrive.
- To stop selling a product, archive it in Polar. New checkouts and switches to it are refused then, and the subscriptions it has go on.
- Do not change the credits of a pack that has sold, because refunds and late payments use the number that stands here. Make a new product instead.
- Prices come from Polar and are read again every 10 minutes at most, so a new price needs a change only there. What a plan allows is `PLANS` in `worker/plans.ts`.

### 4. Store an access token

Under Settings, Access Tokens, make an organization access token with these scopes, and store it with `npx wrangler secret put POLAR_ACCESS_TOKEN`.

| Scope | What it is for |
|---|---|
| `products:read` | Prices |
| `checkouts:write` | The payment page |
| `customer_sessions:write` | The customer portal |
| `customers:write` | Making each account's customer, and ending the subscription of a deleted account |
| `subscriptions:read`, `subscriptions:write` | Reading and switching plans, and changing seats |
| `orders:read` | Finding credit packs whose event was lost |

### 5. Add the webhook

Under Settings, Webhooks, add an endpoint with the URL `https://<instance>/v1/billing/webhook` and the format Raw. Choose these events:

- `subscription.created`, `subscription.active`, `subscription.updated`, `subscription.canceled`, `subscription.uncanceled`, `subscription.revoked`, `subscription.past_due` and `subscription.cycled`
- `order.paid` and `order.refunded`

Copy its secret, which starts with `whsec_`, and store it with `npx wrangler secret put POLAR_WEBHOOK_SECRET`.

### 6. Go live

```bash
npx wrangler d1 migrations apply locodeck --remote
npx wrangler deploy
```

`GET /v1/auth/config` now says `billing: true`, the Plan page is in the dashboard, and visitors see the prices.

> Teams made while billing was off are suspended now, because no account has bought seats. Tell the owners first. Their people come back once the owner has Plus or Pro and buys seats for them.

Every account starts on Free, with 1,000 AI credits that do not expire. An account made while billing was off gets them within an hour. Before its first checkout, it gets its own customer in Polar, so nobody types an email address there. Polar takes only addresses that receive mail, in the sandbox too. For any other, the checkout answers 409 and nothing is bought.

## How billing follows Polar

An event only says that a subscription changed. The instance then reads the subscription from Polar and applies it, unless the account has a later state already, so events that come late, twice or out of order do no harm. If Polar does not show the change yet, the delivery gets 502 and Polar sends it again. `subscription.revoked` ends a plan in any case.

When no event comes, the hourly task reads the subscriptions whose paid period ended more than an hour ago, and every other live one once a week. When the answer to a lowered seat count is lost, the lower count stays until Polar reports a newer state. After 2 minutes, the next state Polar reports settles it, or else the hourly task does.

No page or API call lets one account change another's plan, credits or seats. They change through Polar, or by you in the database.

## How words are counted when billing starts

Without billing, no words are counted. Once it is on, every write counts its own, and the hourly task goes over the texts without a count, 20,000 in a run, which is a fiftieth of `DAILY_WRITE_LIMIT`, and never fewer than 1,000. 100,000 texts take about 5 hours, or about 4 days with the 50,000 rows suggested for the Workers Free plan. Until it is through, accounts show fewer words than they have: changing a text without a count adds all its words, and deleting it frees none.

If billing was off for less than an hour, texts written in that time can stay uncounted. This makes the task go over them again:

```bash
npx wrangler d1 execute locodeck --remote --command "DELETE FROM billing_state WHERE name = 'words_cursor'"
```

## After Polar's events were lost

Polar tries an event ten times, with up to 20 minutes in between. After ten events in a row have failed, it turns the endpoint off, emails the organization's members and makes no events until the endpoint is on again.

The hourly task makes up for most of it. It reads the 100 live subscriptions to Plus and Pro that started last and the 100 newest paid orders of credit packs. Plans, seats, switches billed at once, cancellations and packs arrive within about an hour. A plan paid for after its account was deleted is ended. Each find is logged as a warning, because it means that events may not arrive: check under Settings, Webhooks in Polar that the endpoint is enabled.

It does not find these, or not at once:

| What | What to do |
|---|---|
| Credit packs, while the token has no scope `orders:read`. Every run logs it. | Add the scope to the token |
| A purchase with 100 newer ones after it, or a paused subscription that resumed when 100 had started after it | [Report it again](#report-a-subscription-again) or [enter the pack](#enter-a-credit-pack-by-hand) |
| A switch that waits for the renewal, or a change to an older subscription | Wait. It arrives within a week. |
| A subscription Polar ended before its period was over | Wait. The account keeps it for a week at most, also when the person has bought another since. |
| A refund of a pack that is recorded | Send its `order.refunded` again under Settings, Webhooks. If the endpoint was off, there is no such event, and the credits stay. |
| A second live subscription of one customer | Cancel and refund one. Nothing logs it, and both bill. If you end the one the account follows, the other takes over within about an hour, with a new month of credits. |

### Report a subscription again

Change the metadata of the subscription, and Polar reports it again. Nobody is charged, and the account has its plan, credits and seats within seconds. Use an access token with the scope `subscriptions:write` and delete it afterwards. The account ID is the external ID of the customer in Polar, or the `user_id` the metadata has already. The text in `reported_again` has to be a new one each time.

```bash
curl -X PATCH "https://api.polar.sh/v1/subscriptions/<subscription ID>" -H "authorization: Bearer <access token>" -H "content-type: application/json" -d '{"metadata": {"user_id": "<account ID>", "reported_again": "<date and time>"}}'
```

See that it arrived:

```bash
npx wrangler d1 execute locodeck --remote --command "SELECT user_id, plan FROM account_plans WHERE subscription_id = '<subscription ID>'"
```

### Enter a credit pack by hand

Polar cannot report a pack again. For an order that was paid and not refunded, record it and add the credits that `POLAR_CREDIT_PACKS` gives the product. Copy both IDs from the order in Polar. The account ID is the external ID of the customer.

```bash
npx wrangler d1 execute locodeck --remote --command "INSERT INTO credit_grants (id, user_id, kind, credits, external_id, note) VALUES ('<order ID>', '<account ID>', 'purchase', <credits>, '<order ID>', 'Entered by hand'); UPDATE account_plans SET purchased_credits = purchased_credits + <credits> WHERE user_id = '<account ID>'"
```

- `UNIQUE constraint failed`: the order is recorded already. Nothing changed.
- `FOREIGN KEY constraint failed`: no account has this ID, and nothing changed. Copy it again. If it is right, the account was deleted.
- An order that was refunded in part: refund the rest, so that the person can buy the pack again.
- Orders of subscriptions need no entry.

## Develop and test

```bash
npm install
npm run dev     # wrangler dev --local on port 8787
npm test        # the real Worker with a local database and bucket
```

`wrangler dev` sends no email. It prints the path of a file with each one, link or code included.

| Folder | What is in it |
|---|---|
| `worker/` | The API, the MCP server, sign-in and billing, in TypeScript with Hono. `openapi.ts` describes the API. |
| `public/` | The dashboard and the SDK, as plain HTML, CSS and JavaScript. The typeface is Google Sans Flex, under OFL-1.1. |
| `site/` | These docs and the other public pages, as Markdown |
| `cli/` | The CLI, one file without dependencies: `node cli/bin/locodeck.mjs` |
| `status/` | The [status page](#add-a-status-page), a Worker of its own |
| `migrations/` | The database, step by step. D1 keeps track of them in the table `d1_migrations`. |
| `test/` | The tests, and the stand-ins for Polar, Google and GitHub |

`npm test` keeps your development database as it is. It starts one server without billing on port 8788, with its state in `.wrangler/test-state`, and then one with billing on port 8789, in `.wrangler/test-state-billing`. Stand-ins play Polar on port 8790, where `POLAR_API_URL` points, and Google and GitHub on port 8791.

- The first server is asked everything an instance without billing does: the API and the OpenAPI document, the CLI, MCP with the official client, the OAuth flow, webhooks, files, teams, every way to sign in, account deletion and the rate limits.
- The second one is asked about plan limits, checkout, seats, suspension, purchases Polar never reported, and the public pages.
- The suites `plan-page` and `sign-in-page` and a part of `public-pages` use a browser and are skipped without Playwright. To run them, first do `npm install --no-save playwright && npx playwright install chromium`.
- The suites `dashboard`, `formats`, `icu`, `mobile-formats`, `pages`, `status`, `translate` and `turnstile` need no server.
