---
title: In-context translation editing on your web page
description: Add one script, hold Alt and click a text on your running web app to translate it in place. Enter saves it to the project, and the page shows it at once.
heading: Alt, click, type.
label: In-context editing
summary: Fix a text where you see it.
updated: 2026-12-25
next: /docs/in-context-editing, /features/review, /docs/rest-api
art: edit
---

In-context translation editing means fixing a text on the page where it stands. With the locodeck script on your web app, hold Alt, click a text, type and press Enter. The translation is saved to your project.

## Put it on a page

```html
<script src="https://locodeck.app/sdk/locodeck.js"></script>
<script>
  Locodeck.init({
    baseUrl: "https://locodeck.app",
    project: "my-app",
    apiKey: "ldk_prj_...",
    language: "ja",
  });
  Locodeck.load();
</script>

<h1 data-lk="stop.next">Next bus</h1>
```

`load` replaces the text of every element that has `data-lk`. Without a translation, "Next bus" stays.

> Everyone who opens the page can read the key. In public, use a key with the `read` scope and set `edit: false`. Keep a `write` key to staging or pages behind a password.

## What a translator does

1. Holds Alt, and every text from the project lights up.
2. Clicks one. An editor opens with the key, the text your page was written with and the translation.
3. Presses Enter to save. Shift and Enter starts a new line, Escape closes.

The page shows the new text at once. An app that ships its translations as files gets it with the next `locodeck pull`.

## Where it stops

- It works on web pages, with a keyboard. Phone apps have no Alt key.
- Each element holds plain text. A link or icon inside it is replaced by the text.
- Texts with a placeholder belong in code, without `data-lk`: `Locodeck.t("stop.wait", "in {min} min", { min: 4 })`. Edited on the page, the 4 would be saved in place of `{min}`.

## Questions

### Does it work with React and Next.js?

Yes, with the package `@locodeck/react`, also on your public site: whoever holds Alt and presses a text signs in to locodeck in a window and changes it there. The page holds no key. See [React and Next.js](/docs/react).

### And with Vue or Svelte?

The script reads the page, not your components. Call `Locodeck.apply()` after new elements with `data-lk` appear, and expect a framework to put its own text back when it renders again.

### Can I switch the language without a reload?

Yes. `Locodeck.setLanguage("de")` loads German and updates the page.

### Who does the history name?

With the script, the API key, since the page signs in with one. With `@locodeck/react` and in the dashboard, the person.

### Do edits skip review?

They are live in the project at once, but not approved. They show up under Review like any changed text.
