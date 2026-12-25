---
title: In-context translation editing with one script tag
description: Mark texts with data-lk, add one script, and your page shows its translations live. Hold Alt and click any text to change it where your readers see it.
heading: Click the text. Fix the text.
label: In-context editing
summary: Edit translations on your running app.
updated: 2026-12-24
next: /docs/react, /features/in-context-editing, /docs/review-and-qa
---

Add one script to your page and mark each text with `data-lk` and its key. The page then shows the translations from your project, and a translator can hold Alt, click a text and change it on the spot.

With React or Next.js, take [the package](/docs/react) in its place. There your public site can be edited too, by whoever signs in, and holds no key.

## Add it to your page

```html
<script src="https://locodeck.app/sdk/locodeck.js"></script>
<script>
  Locodeck.init({
    baseUrl: "https://locodeck.app",
    project: "my-app",
    apiKey: "ldk_prj_...",
    language: "vi"
  });
  Locodeck.load();
</script>

<span data-lk="home.title">Find your bus</span>
```

There is nothing to install or build. The text inside the element is the fallback: it stays when the key has no translation yet. Connect, In your app, in the dashboard shows this snippet with your project filled in.

## Choose the right key

Make the API key in the project's settings, under API keys.

> Everyone who opens the page can see the key. On a public site, use a key that can only read.

| Page | Scopes | What works |
|---|---|---|
| Public site | `read` | Shows the translations. Saving is refused. |
| Staging, a preview behind a password, your own machine | `read` and `write` | Shows them and saves edits |

A key that can only read shows visitors neither [deleted strings](/docs/bulk-actions#the-trash) nor the list of bulk actions.

Reads with a project key are counted per visitor, so a busy site does not use up one shared [rate limit](/docs/plans-and-limits#rate-limits).

## Edit on the page

1. Hold Alt. Every text of the project lights up.
2. Click one. The editor shows its key, the text the page was written with, and the translation.
3. Press Enter or Save. The translation goes to the project, and the page shows it at once.

Shift + Enter starts a new line, and Escape closes the editor. The key has to exist in the project, so [push](/docs/cli#push) your strings first.

Try it on [the demo page](https://locodeck.app/demo). Its texts are the keys `demo.title`, `demo.tagline`, `demo.departures`, `demo.departure_line`, `demo.cta`, `demo.nav.home`, `demo.nav.routes` and `demo.nav.settings`, so it edits a project of yours that has them.

## Settings

`Locodeck.init` takes these. The first four are required.

| Option | What it is |
|---|---|
| `baseUrl` | The address of the instance |
| `project` | The ID of the project |
| `apiKey` | A project API key |
| `language` | The language to show, such as `vi` |
| `namespace` | The namespace to load. Without it, `default`. |
| `edit` | `false` turns Alt + click off. Without it, editing is on. |

## Use texts from your code

| Call | What it does |
|---|---|
| `Locodeck.load()` | Fetches the texts and puts them on the page. Returns a promise with the number of texts. |
| `Locodeck.t(key, fallback, values)` | Returns one text, with its placeholders and plurals filled in |
| `Locodeck.apply(root)` | Fills `data-lk` elements you added later, in `root` or in the whole page |
| `Locodeck.setLanguage("ja")` | Switches the language and loads it |

```js
await Locodeck.load();

// "Hello {name}"
Locodeck.t("home.hello", "Hello {name}", { name: "Mai" });

// "{count, plural, one {# bus} other {# buses}}"
Locodeck.t("home.buses", "", { count: 3 });
```

Plurals and ordinals (`selectordinal`) follow the rules of the language, through the browser's `Intl.PluralRules`. Placeholders are filled only by `t` with values: an element with `data-lk` gets its text as it is stored. A `select` and a plural inside another plural are not filled in.

`await` works at the top level only in a script with `type="module"`. In a plain script, call `Locodeck.load().then(...)`.

## The window that says your site keeps its windows apart

The [React package](/docs/react#change-a-text-on-the-page) edits in a window of locodeck. A site that sends the header `Cross-Origin-Opener-Policy: same-origin` cuts the line between the two. Send `same-origin-allow-popups` in its place.

## If nothing shows

- The browser's console names the reason, such as a key that was revoked or a language the project does not have.
- The SDK loads one namespace. If your keys are in another one, set `namespace`.
- Saving says that the key was not found when the project does not have it yet.
