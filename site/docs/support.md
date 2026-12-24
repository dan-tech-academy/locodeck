---
title: Support, service status and backups of locodeck
description: How to get help with the hosted locodeck and how soon, where to see whether it is up, what its backups can bring back, and how to keep a copy of your own.
heading: Something wrong? Start here.
label: Support and backups
summary: Get help, see what is up, keep a copy.
updated: 2026-12-24
next: /docs/plans-and-limits, /docs/teams, /docs/self-hosting
---

The hosted locodeck has support by email on every plan, with an answer within 2 working days. Its status page shows whether it is up, and its database can be put back to any minute of the last 30 days. There is no SLA.

## Get help

{{#SITE_CONTACT}}Write to {{SITE_CONTACT}}.{{/SITE_CONTACT}}{{^SITE_CONTACT}}This instance names no address for support. Ask whoever runs it.{{/SITE_CONTACT}}

- Name the project, what you did and what you saw instead.
- For an error of the API, the CLI or an agent, add its code, such as `quota_exceeded`, and the time.
- Leave out passwords, API keys and tokens. Nobody needs them to help you.

For a bug in the code or an idea, [open an issue on GitHub](https://github.com/dan-tech-academy/locodeck/issues). Everyone can read it there.

## See whether it is up

{{#SITE_STATUS_URL}}Look at {{SITE_STATUS_URL}}. It keeps 90 days, and programs read the same facts at `/status.json`.{{/SITE_STATUS_URL}}{{^SITE_STATUS_URL}}This instance names no status page. The one of the hosted locodeck keeps 90 days, and programs read the same facts at `/status.json`.{{/SITE_STATUS_URL}}

| What it tries | How often |
|---|---|
| Website | Every minute |
| API and MCP | Every minute |
| Database | Every minute |
| AI translation | Every 10 minutes |

A try that fails is repeated 3 seconds later, and counts only when that one fails too.

The status page is a program of its own with a database of its own, so it opens while locodeck is down. Both run on Cloudflare, so an outage of Cloudflare itself takes both.

## There is no SLA

No plan promises a share of time that locodeck is up, and the [terms](/terms) say that it comes as is.

An app that ships its texts as [files](/docs/cli) does not ask locodeck for anything while people use it. One that loads them live with the [SDK](/docs/in-context-editing) does, and shows the text that stands in the page when it gets no answer.

## What the backups can bring back

Cloudflare keeps the history of the database for 30 days, with [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/). It is there for a failure of the service.

- It puts back the whole database, for everyone at once. A single project or language that was deleted cannot be brought back alone.
- A deleted string needs no backup. It stays in [the trash](/docs/bulk-actions#the-trash) for 30 days.
- Screenshots are not in the database, so it does not cover them.
- A text that was changed needs no backup. Its [history](/docs/review-and-qa#history) shows the last 50 changes.

## Keep a copy of your own

You can export everything you translate at any time, on every plan:

- By hand: choose a language and a format on Files.
- From a terminal: `locodeck pull` writes the files of every language.
- By itself: [GitHub Actions](/docs/github-actions) puts them into your repository every weekday, as a pull request.

[Quick start](/docs/quick-start#take-the-translations-out) has every way, and [file formats](/docs/file-formats#what-happens-on-export) says what is in a file. Do this before you delete a project or [your account](/docs/teams#delete-your-account), which cannot be undone.

On an instance of your own, you [put the database back](/docs/self-hosting#put-the-database-back) yourself.
