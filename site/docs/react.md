---
title: React and Next.js translations that change without a deploy
description: Add one small package, and your React or Next.js app shows the strings of your project. Hold Alt on the live site, press a text, sign in and change it.
heading: Your live site is the editor.
label: React and Next.js
summary: Texts in your app, new without a release.
updated: 2026-12-25
next: /docs/delivery, /docs/in-context-editing, /docs/github-actions
---

`@locodeck/react` shows the strings of a project in a React or Next.js app. A changed text is at your project's address within a minute, and on your site without a new build. Whoever may change it in locodeck can do so on the page itself, also in production.

## Add it to your app

```bash
npm install @locodeck/react

# an address for the strings of your project
locodeck delivery add Website

# the strings that your app ships with
locodeck pull
```

```jsx
import { Locodeck, useT } from "@locodeck/react";
import en from "./locales/en.json";
import vi from "./locales/vi.json";

function Next() {
  const t = useT();
  return <p>{t("stop.wait", { min: 4 })}</p>;
}

export default function App() {
  return (
    <Locodeck from="https://cdn.locodeck.app/p/6JkVt3Yc0wQnE5sLr8BzXg" language="vi" fallback="en" strings={{ en, vi }}>
      <Next />
    </Locodeck>
  );
}
```

`from` is the address of your [delivery](/docs/delivery). The strings in `strings` show first and stay when the network fails. It needs React 18 or 19 and no other package.

## Write texts

| In your code | What it shows |
|---|---|
| `t("nav.map")` | A text |
| `t("stop.wait", { min: 4 })` | A text with a value, a plural, a date or a price in it |
| `useT("checkout")` | The texts of the namespace `checkout` |
| `<T id="terms" components={{ a: <a href="/terms" /> }} />` | A text with your link or icon inside it: `Read the <a>terms</a>` |
| `useLanguage()` | The language, and `setLanguage` to change it |

Texts are [ICU messages](/docs/file-formats#plurals-and-placeholders), with plurals, `select`, dates and currencies inside each other as deep as you like. When a text is missing in a language, the one of the next language shows.

## Next.js

Server components and `generateMetadata` take their texts from `@locodeck/react/server`, which sends no code to the browser:

```jsx
import { getT } from "@locodeck/react/server";
import en from "../../locales/en.json";
import vi from "../../locales/vi.json";

const from = "https://cdn.locodeck.app/p/6JkVt3Yc0wQnE5sLr8BzXg";

export default async function Page({ params }) {
  const { lang } = await params;
  const t = await getT({ from, language: lang, fallback: "en", strings: { en, vi } });
  return <h1>{t("home.title")}</h1>;
}
```

Pass `strings` here too: they show when the address does not answer. Without them, a build fails when that happens, and a static page stays the last good one.

Next.js keeps a static page. A minute after the last look, the next visit makes it render the page again, and the visit after that has the new text. Client components ask the address themselves when the page opens.

Client components need `<Locodeck>` in the layout, and `getStrings` gets the newest strings for it. The [README of the package](https://github.com/dan-tech-academy/locodeck/tree/main/packages/react#nextjs) has the whole layout, and how TypeScript checks your keys.

## Change a text on the page

| With | What to do |
|---|---|
| A mouse | Hold Alt, move over a text and press it |
| A touch screen | Hold two fingers on the page, then tap a text |
| The keyboard | Alt + Shift + E outside a field, then the arrows and Enter. Escape ends it. |

A window of locodeck opens with the text. Sign in, change it, save. The page shows the new text at once. Everybody else gets it when they open the page a minute later. A [page that Next.js keeps](#next-js) takes one visit more.

- Your site holds no key and no token. What someone may change is what [their right in the project](/docs/teams#what-members-can-do) allows.
- Visitors who press Alt see which texts can be edited, and get no further than the sign-in.
- The code for it loads when somebody presses Alt, and not before. `editing={false}` turns it off.
- On your own instance, add its address: `<Locodeck editing="https://locodeck.example.com" …>`. Without it, a press opens locodeck.app, which does not know your project.

### Name your sites

The window always says which site asks. For one that the project does not know, it asks first whether you are really on it. Name your sites, and it stops asking:

```bash
locodeck sites add https://example.com
```

### If the window says that the site keeps its windows apart

Your site then sends the header `Cross-Origin-Opener-Policy: same-origin`, so the window cannot hear which text you pressed. Send this one in its place:

```http
Cross-Origin-Opener-Policy: same-origin-allow-popups
```

## Size

The same small app in both, with a link in a text, a plural and two languages, without React and compressed with gzip, on 25 December 2026:

| Package | What a visitor loads |
|---|---|
| `@locodeck/react` | 6.6 kB |
| `@tolgee/react` with `@tolgee/format-icu` 7.4.1 | 25.7 kB |

Whoever presses Alt loads another 6.5 kB. The [script that measures it](https://github.com/dan-tech-academy/locodeck/blob/main/packages/react/size/measure.mjs) is in the repository.

## Without React

The [script tag](/docs/in-context-editing) works on any page, and any other library can [read the files](/docs/delivery#read-it-from-a-web-app) of a delivery.
