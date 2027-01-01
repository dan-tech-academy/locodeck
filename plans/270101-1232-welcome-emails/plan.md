# Emails that help new people start, and a summary each morning

Status: merged with [#104](https://github.com/dan-tech-academy/locodeck/pull/104) on 2027-01-01, released as 0.17.0. Issue: [#102](https://github.com/dan-tech-academy/locodeck/issues/102).

## Outcome

Somebody who signs up puts strings in and sees a first translation. Today most people who make a project stop before its first string.

## Done means

1. The privacy page and an unticked box for news at sign-up are live, in English and Vietnamese.
2. `mail.locodeck.app` sends email, and a test reached the address of the operator.
3. Three emails go out by themselves to people who signed up after they were turned on and whose address is proven. Each has a link that turns them off.
4. The operator gets a summary at 01:00 UTC.
5. All tests and a review on its own pass, and 0.17.0 is released and deployed.

Not part of it: an email about translations nobody took out, offers, a newsletter, and any email to accounts from before.

## The emails

| Kind | When | To whom |
|---|---|---|
| `start` | a day after sign-up, and a day after the newest project | nobody put a string in: links to the newest project, or to making one |
| `language` | a day after the first string | there are strings, and no translation |
| `stuck` | 7 days after sign-up | still no string: words only, signed by a person, the last one |

Each kind goes out once at most, and none later than 14 days after sign-up. A first translation ends them, also when it is deleted later (`users.translated_at`), and so does the link. One goes out again only after an error that says for certain that Cloudflare did not take it, for a day at most; after any other error that person gets no more. Members of somebody's team get none. The hourly job sends them, at most `GUIDE_EMAIL_DAILY_LIMIT` in a UTC day, so that login codes keep their share of the daily quota.

They come from an address on a domain of their own: Cloudflare stops sending to whoever marks an email as spam, by sending domain, and login codes must still reach them.

## The summary

How many accounts signed up, have a project, have strings, have a translation, came back on a later day, and pay, each with how many more than the day before. Then who may be worth a personal email: a proven address, emails not turned off, and 300 strings or an address of a company. Each person is named once. It has numbers and addresses only, never a string.

## Settings

All are stored with `wrangler secret put`, and without them nothing changes for an instance.

| Setting | What it does |
|---|---|
| `GUIDE_EMAIL_FROM` | The address the emails come from. With the next one it turns them on |
| `GUIDE_EMAILS_SINCE` | Only accounts made at this time or later get them |
| `GUIDE_EMAIL_NAME` | Who signs the last email. Without it that one is not sent |
| `SUMMARY_TO` | Who gets the summary. Turns it on |
| `SUMMARY_LANGUAGE` | Its language, English without it |
| `SUMMARY_WITHOUT` | IDs of accounts that are not counted, with commas between |

`SITE_URL` has to be set, as the job has no request to take the address from. Answers go to `SITE_CONTACT`.

## Order

1. Foundation: migration 0024, the two settings of a person, the flag `guide_emails` in `GET /v1/auth/config`.
2. Side by side: the emails, the summary and the link that turns them off; the box, the switches and the privacy page.
3. Review, pull request, 0.17.0.
4. Migration, then the Worker, then the settings. The migration only adds, so the Worker before it keeps working.

To take it back: delete `GUIDE_EMAIL_FROM` and `SUMMARY_TO`. Nothing is sent from then on.
