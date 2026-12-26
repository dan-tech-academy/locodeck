---
title: Translation webhooks: events, payloads, signatures
description: Get an HTTP request when a string or translation changes. The eleven events and their data, how to check the signature in Node.js, and where to see deliveries.
heading: Know the moment a text changes.
label: Webhooks
summary: Eleven events, sent to your address, signed.
updated: 2026-12-24
next: /docs/rest-api, /docs/github-actions, /docs/teams
---

Give a project an address, and locodeck sends it a signed POST request when something changes: a key, a translation, a comment, a bulk action, an import, an AI run or a delivery. Use it to start a build, post to a chat or keep a copy up to date.

## Add a webhook

1. Open the project's settings and find Webhooks.
2. Type the address under Send to, choose when to send, and press Add.
3. Copy the secret with Copy secret. It is shown only now.
4. Press Test. Your address gets a `test` event.

The same in a terminal:

```bash
locodeck webhooks add --url https://example.com/hook --events translation.updated,import.completed
```

The address starts with `http://` or `https://`, has 1,000 characters at most and leads to a public host. Private and local addresses are refused.

## Events

| Event | When | `data` |
|---|---|---|
| `key.created` | A key was added | `{key, namespace, description}` |
| `key.updated` | A key was renamed, moved or described | `{key, namespace, previous_key, previous_namespace}` |
| `key.deleted` | A key went to the trash | `{key, namespace}`, or `{namespace, keys}` when several went at once |
| `key.restored` | Keys came back from the trash | `{keys}`, a list of `{namespace, key}` with the names they have now |
| `translation.updated` | One text was saved, approved or rejected, or filled in by automatic translation or the memory | `{key, namespace, language, text, state}`, and `review` with `approve` or `reject` |
| `bulk.completed` | A [bulk action](/docs/bulk-actions) changed something, or was taken back, or a batch filled translations from [the memory](/docs/translation-memory) | `{action, operation, languages, matched, changed}`, where `action` is `undo` when it was taken back, and `memory` for what the memory filled, with `operation` null |
| `import.completed` | A file or a batch of texts went in | `language`, `namespace` and the counters, such as `created_keys`, `inserted`, `updated` and `unchanged` |
| `translate.completed` | An AI run wrote at least one text | The answer of the [AI translation](/docs/ai-translation#call-the-api) call |
| `comment.created` | Somebody asked about a string or answered in a [thread](/docs/comments) | `{id, thread, namespace, key, language, text}`, with `language` null for the string as a whole. People named in the text are `@someone`. |
| `comment.resolved` | A thread was closed | `{thread, namespace, key, language}` |
| `delivery.published` | The address of a [delivery](/docs/delivery) shows another version: a new one, or an older one that was brought back | `{id, name, version}` |

An import sends one event and not one for each string, and a large file that goes in part by part sends one for each part. A bulk action sends one for each request of up to 500 strings, and a bulk deletion sends `key.deleted` for each namespace too. A batch sends one `import.completed` for each language and namespace in it. Changing or deleting a comment and opening a thread again send nothing.

## What arrives

```json
{
  "event": "translation.updated",
  "project": "my-app",
  "data": { "key": "home.title", "namespace": "default", "language": "vi", "text": "Tìm xe buýt", "state": "translated" },
  "at": "2026-12-23T09:30:00.000Z"
}
```

Two headers come with it: `x-locodeck-event` has the name of the event, and `x-locodeck-signature` has `sha256=` and the HMAC-SHA256 of the body in hex, made with the webhook's secret.

## Check the signature

Work with the body as it arrived, before anything parses it:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function isFromLocodeck(rawBody, header, secret) {
  const want = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
  const got = Buffer.from(header ?? "");
  return got.length === want.length && timingSafeEqual(got, want);
}
```

The secret starts with `whsec_`. To use one of your own, pass `--secret` to the command or `secret` to the [REST API](/docs/rest-api#api-keys-and-webhooks).

## Deliveries

Press the address in the project's settings to see the last 50 deliveries, each with its event, the time and the status your server gave.

- An event is sent once. A delivery that failed is not sent again, so read what you may have missed from the API.
- Sending happens in the background and never slows down the change itself.
- A redirect is logged with its status and not followed. Use the address that answers.

Seeing and changing webhooks takes the right to [manage the project](/docs/teams#what-members-can-do). A webhook can be paused with its switch. One that a team member made is on hold while that member has no access to the project, as [Teams and accounts](/docs/teams#keys-and-webhooks-of-someone-who-left) explains. A webhook belongs to whoever last changed its address.

## With the API

| Method | Path | What it does |
|---|---|---|
| GET, POST | `/v1/projects/:slug/webhooks` | List webhooks, or make one: `{url, events, secret?}` |
| PATCH, DELETE | `/v1/projects/:slug/webhooks/:id` | Change `url`, `events` or `active`, or delete it |
| GET | `/v1/projects/:slug/webhooks/:id/deliveries` | The last 50 deliveries |
| POST | `/v1/projects/:slug/webhooks/:id/test` | Send a test. 409 while the webhook is on hold. |

An API key needs `read` and `write` to list and make webhooks and to see deliveries, and `write` for the rest. A webhook tells your server about texts, so a key that only writes cannot make one.
