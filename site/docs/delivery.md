---
title: Deliver translations to your app from a CDN
description: Put the strings of a project at a public address and fetch them from your app. A changed text is there within a minute, and older versions stay at hand.
heading: Change a text. Skip the release.
label: Deliver strings to your app
summary: An address with your strings, new within a minute.
updated: 2026-12-24
next: /docs/webhooks, /docs/rest-api, /docs/plans-and-limits
---

A delivery puts the strings of a project at a public address, as files. Your app fetches them there, so people see a changed text within a minute and without a new release.

## Make one

```bash
locodeck delivery add Website
curl https://cdn.locodeck.app/p/6JkVt3Yc0wQnE5sLr8BzXg/vi.json
```

`add` publishes the first version and prints the address, with the command that gets one of its files. The [REST API](/docs/rest-api#deliveries-and-sites) does the same, and an agent uses `create_delivery` of the [MCP server](/docs/mcp#the-tools). It takes the right to [manage the project](/docs/teams#what-members-can-do).

> What you publish is public. Nobody can guess the address, but an app that uses it shows it to everyone. Only keys and texts are in the files: no descriptions, notes, comments or names of people.

Without a flag, a delivery has every text of the project as JSON, also those of languages and namespaces you add later. These flags change that:

| Flag | In the API | What it does |
|---|---|---|
| `--format android-xml` | `format` | [Another format](#formats) |
| `--lang vi,ja` | `languages` | Only these languages |
| `--namespace web` | `namespaces` | Only these namespaces |
| `--tag "release-*,-draft"` | `tag` | Only the keys a [tag filter](/docs/bulk-actions#tags) finds |
| `--state reviewed` | `state` | Only texts that somebody approved. It goes for the base language too, so approve its texts as well, or its file stays nearly empty. XLIFF then leaves out each translation whose [base text](#formats) nobody approved. |
| `--manual` | `automatic: false` | Publishes only when you say so |

`locodeck delivery set Website` takes the same flags later, and `all` takes a limit away, as in `--lang all`. A project can have several deliveries, such as one for the website and one for the Android app.

## The address and its files

| Behind the address | What it is |
|---|---|
| `/vi.json` | The texts in Vietnamese, in the namespace `default` |
| `/checkout/vi.json` | Those in the namespace `checkout` |
| `/index.json` | The version, the time it was published, the languages, and every file with its hash |

- Every language has a file for each namespace, also when nothing in it is translated yet.
- A text that is not translated is not in the file. Show the one of the base language for it.
- Any website may read the files. The address takes no key and no cookie.
- Each file has an `ETag`, so a browser that has it already does not download it again.

## Read it from a web app

This needs no library. It is for a delivery made with `--format flat-json`, where each key is one name:

```js
const address = "https://cdn.locodeck.app/p/6JkVt3Yc0wQnE5sLr8BzXg";

async function load(language) {
  const answer = await fetch(`${address}/${language}.json`);
  if (!answer.ok) throw new Error(`${language}: ${answer.status}`);
  return answer.json();
}

const [english, vietnamese] = await Promise.all([load("en"), load("vi")]);
const text = (key) => vietnamese[key] ?? english[key] ?? key;

document.querySelector("h1").textContent = text("home.title");
```

- Keep a copy of the files in your app, as [`locodeck pull`](/docs/cli#pull) writes them, for a phone or a server that cannot reach the address.
- A text with a `{name}` or a plural is an [ICU message](/docs/file-formats#plurals-and-placeholders). The i18n library of your app fills it in.

## How fast a change arrives

It takes less than a minute, whoever makes it: a person, an import, AI, or an agent.

1. locodeck waits until nothing has changed for 3 seconds, and publishes everything together.
2. Each location of the network looks for a new version every 10 seconds.
3. A browser keeps a file for 15 seconds before it asks again.

An app that is open shows the new text when it fetches the file the next time. To hear of each new version, add a [webhook](/docs/webhooks#events) for `delivery.published`.

When the deliveries of your account have read 50 million rows of the database in a UTC day, changes go out every 15 minutes until the day ends. `locodeck delivery publish` still publishes at once.

## Go back to an older version

There is a new version each time a file changes.

```bash
# what was published, when and by whom
locodeck delivery versions

# show version 11 again
locodeck delivery back 11

# go on with what the project has now
locodeck delivery publish
```

`back` changes what the address shows and nothing in your project. The delivery stays at an older version, whatever changes, until you publish. Going back to the newest version ends that too: from then on changes go out by themselves again.

You can go back to the last 50 versions, each for 90 days after the next one took its place. The one at the address stays in any case.

A change that would leave a delivery without any text is not published by itself, such as when somebody takes the tag off every key, or when `set --tag` names one that no key has. The last version stays, and `locodeck delivery` says why. If you mean it, publish it yourself.

## End an address

```bash
# another address for the same strings
locodeck delivery set Website --new-address

# no address any more
locodeck delivery rm Website
```

Both ask first. The old address is gone within a minute and does not come back, so an app that still uses it gets a 404.

## Formats

| Format | File |
|---|---|
| `json`, `flat-json`, `i18next` | `.json` |
| `yaml`, `flat-yaml` | `.yaml` |
| `rails-yaml` | `.yml` |
| `properties` | `.properties` |
| `resx` | `.resx` |
| `po` | `.po` |
| `xliff` | `.xlf` |
| `apple-xliff` | `.xliff` |
| `android-xml`, `compose-xml` | `.xml` |
| `ios-strings` | `.strings` |
| `ios-stringsdict` | `.stringsdict` |
| `arb` | `.arb` |

These hold one language in a file. Those that hold all of them in one, `csv`, `xlsx` and `xcstrings`, are not for an address.

XLIFF has the text of the base language beside each translation, also when `--lang` leaves the base language out. PO has it for plurals. So with `--state reviewed`, a translation whose base text nobody approved is left out of such a file.

A text that the format cannot hold is left out as well, such as one with two plurals in an Android file. `locodeck delivery` counts all of these texts and names the first 20 with the reason.

## Limits

| What | Most |
|---|---|
| Deliveries in a project | 10 |
| Size of a version | 25 MB and 2,000 files |
| Versions to go back to | 50, each for 90 days after it was replaced |
| Requests to the addresses | 300 in 10 seconds from one network address, and 429 after that |

They are the same on every plan. The files at an address cost no words and no credits.
