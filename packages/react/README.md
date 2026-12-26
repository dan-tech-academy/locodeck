# @locodeck/react

The strings of a [locodeck](https://locodeck.app) project in React and Next.js. A changed text is on your site without a new build, and whoever may change it in locodeck can do so on the page itself.

```bash
npm install @locodeck/react
```

```tsx
import { Locodeck, useT } from "@locodeck/react";
import en from "./locales/en.json"; // written by `locodeck pull`
import vi from "./locales/vi.json";

function Pay() {
  const t = useT();
  return <button>{t("pay_button", { amount: 12 })}</button>;
}

export const App = () => (
  <Locodeck from="https://cdn.locodeck.app/p/…" language="vi" fallback="en" strings={{ en, vi }}>
    <Pay />
  </Locodeck>
);
```

What you see then:

1. The button says `Trả 12,00 €`, from `Trả {amount, number, ::currency/EUR}`.
2. Hold Alt and move over it. The text is marked, with its key below it.
3. Press it. A window of locodeck opens, where you sign in and change the text. The page shows the new one at once, and everybody else gets it with the next look at the project's address.

It needs React 18 or 19 and nothing else.

## Texts

| | |
|---|---|
| `const t = useT()` | `t("nav.home")`, `t("pay_button", { amount: 12 })` |
| `useT("checkout")` | The same for the namespace `checkout` |
| `<T id="terms" />` | A text as a component. Also takes `ns`, `values` and `components`. |
| `useLanguage()` | `{ language, setLanguage, loading }` |

Elements in a text are tags with a name that you choose:

```tsx
// "By paying you accept the <a>terms</a> of {shop}."
<T id="terms" values={{ shop: <b>Bus & Co</b> }} components={{ a: <a href="/terms" /> }} />
```

Only the names in `components` are tags. Any other one shows as it is written, and so does what a value says. `t.rich("terms", values, components)` gives the same without a component.

A text that is missing comes from the next language: `vi-VN`, then `vi`, then what `fallback` names. When nobody has it, its key shows.

## Messages

Texts are ICU messages, one inside another as deep as you like.

| In the text | What it shows |
|---|---|
| `{name}` | The value |
| `{n, plural, =0 {None} one {# file} other {# files}}` | The form that the language wants. `offset:1` works too. |
| `{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}` | 1st, 2nd, 3rd |
| `{who, select, she {her} other {their}}` | The case with that name |
| `{n, number}`, `integer`, `percent` | 1,234.5 as the language writes it |
| `{when, date, short}`, `{when, time, short}` | `short`, `medium`, `long` and `full` |

After `::` stand skeletons, with spaces between them:

| For numbers | |
|---|---|
| `currency/EUR`, `percent`, `unit/kilometer`, `measure-unit/length-meter` | What the number is |
| `.00`, `.0#`, `.##`, `.00+`, `.`, `@@@`, `@@#`, `000` | How many digits |
| `compact-short` or `K`, `compact-long` or `KK` | 12K, 12 thousand |
| `group-off` or `,_`, `scale/0.01` | No groups of thousands, cents to euros |
| `sign-always` or `+!`, `sign-except-zero` or `+?`, `sign-never` or `+_`, `sign-accounting` or `()` | The sign |
| `unit-width-narrow`, `unit-width-short`, `unit-width-full-name`, `unit-width-iso-code` | €, EUR or euros |

Dates and times take the letters `G y M L d E j h H a m s S z`: `{when, date, ::yMMMd}`, `{when, time, ::jmm}`.

Any other part is left out. With nothing in it that is known, a number shows as it is and a date in its medium style. A message that is broken shows its text and says so in the console.

An apostrophe is an apostrophe: `l'{name}` shows `l'Ana`, as in locodeck. It quotes only where the braces do not work out otherwise, as in `Use '{' to start`. `''` is one apostrophe. A `#` in a `select` inside a plural is the number.

## Where the strings come from

- `strings` come with your app. They show first, on the server and in the browser, and stay when the network fails.
- `from` is the address of the project. The browser asks it for newer ones when the page opens, and again when somebody comes back to the page, once a minute at most.
- What was newer is kept in the browser, so the next visit starts with it. A new build of your app with other strings puts that copy aside. `keep={false}` keeps none.

Leave `strings` out, and texts are empty until the first ones arrive. `useLanguage().loading` tells you.

`setLanguage("en")` changes the language when its strings are here, for every namespace on the page, so nobody sees half of it. So does another `language` on `<Locodeck>`. When they do not come within 10 seconds, the page stays in the language it had. It tries again when somebody chooses that language again or comes back to the page.

A namespace is a folder: `checkout/vi.json` at the address, `strings={{ vi, "checkout/vi": checkout }}` in your app. The address gets asked for it when the first component uses it.

You can serve the files yourself. Put what `locodeck pull` writes into a public folder and give its address, such as `from="/strings"`. On another host it needs the header `access-control-allow-origin: *`. Editing needs the address of a delivery, so set `editing={false}` here.

## Next.js

One file says where the strings are, and has those that come with your app:

```ts
// strings.ts
import en from "./locales/en.json";
import vi from "./locales/vi.json";

export const from = "https://cdn.locodeck.app/p/…";
export const strings = { en, vi };
```

Server components and `generateMetadata` use `@locodeck/react/server`, which sends no code to the browser:

```tsx
// app/[lang]/page.tsx
import Link from "next/link";
import { getT } from "@locodeck/react/server";
import { from, strings } from "../../strings";

export async function generateMetadata({ params }) {
  const t = await getT({ from, strings, language: (await params).lang, fallback: "en" });
  return { title: t("home.title") };
}

export default async function Page({ params }) {
  const t = await getT({ from, strings, language: (await params).lang, fallback: "en" });
  return <p>{t.rich("terms", { shop: "Bus & Co" }, { a: <Link href="/terms" /> })}</p>;
}
```

Client components need `<Locodeck>` in the layout. `getStrings` gets the newest strings for it, so the page comes with them:

```tsx
// app/[lang]/layout.tsx
import { Locodeck } from "@locodeck/react";
import { getStrings } from "@locodeck/react/server";
import { from, strings } from "../../strings";

export const generateStaticParams = () => [{ lang: "en" }, { lang: "vi" }];
export const dynamicParams = false; // any other language is a 404

export default async function Layout({ children, params }) {
  const { lang } = await params;
  const newest = await getStrings({ from, strings, language: lang, fallback: "en" });
  return (
    <html lang={lang}>
      <body>
        <Locodeck from={from} language={lang} fallback="en" strings={newest} timeZone="Europe/Berlin">
          {children}
        </Locodeck>
      </body>
    </html>
  );
}
```

- Pass `strings`, as above. They show when the address does not answer. Without them, `getT` and `getStrings` throw when there is no text at all: a build fails, a static page stays the last good one, and a dynamic page shows your error page.
- `params.lang` comes from the address of the page, where anybody can write anything. Check it against your own list, as `dynamicParams = false` does. On a dynamic page, call `notFound()` for any other.
- Next.js keeps a static page. A minute after the last look, the next visit makes it render the page again, and the visit after that has the new text. Client components ask the address themselves when the page opens. `revalidate` takes another number of seconds.
- `getStrings` takes `namespaces: ["default", "checkout"]`, and `getT` takes `namespace: "checkout"`.
- With `cacheComponents` turned on, put `"use cache"` into the component, as for any other request.
- With dates in your texts, set `timeZone` in both places. Without one, the server and the browser can show two different times.
- In `getServerSideProps`, `getT` remembers the strings for a minute in an app that has the pages router alone. Beside an App Router it asks for them on each view, so prefer `getStaticProps` with `revalidate` there.

## Keys that TypeScript checks

One file, and no code to generate:

```ts
// locodeck.d.ts
import type en from "./locales/en.json";
import type checkout from "./locales/checkout/en.json";

declare module "@locodeck/react" {
  interface Keys {
    default: typeof en;
    checkout: typeof checkout;
  }
}
```

`t("nav.hme")` is an error from then on. It needs `resolveJsonModule`, which Vite and Next.js turn on.

## Editing on the page

| | |
|---|---|
| Mouse | Hold Alt, move over a text and press it |
| Touch | Hold two fingers on the page, then tap a text |
| Keyboard | Alt + Shift + E outside a field, then arrows, Enter, and Esc to end |

It works on a production build, for texts that a server rendered, and for those in `placeholder`, `alt`, `title` and `aria-label`. Where several strings have the same text, the window lists them.

Your page holds no key and no token. It tells the window which string was pressed, and takes back the new text. [EDITING.md](https://github.com/dan-tech-academy/locodeck/blob/main/packages/react/EDITING.md) says what each side checks. The code for it is loaded when somebody presses Alt, and not before.

- `editing={false}` turns it off.
- `editing="https://locodeck.example.com"` is for those who host locodeck themselves. Without it, a press opens locodeck.app, which does not know your project.
- A site that sends `Cross-Origin-Opener-Policy: same-origin` has to send `same-origin-allow-popups` instead.

## `<Locodeck>`

| | |
|---|---|
| `language` | Such as `vi` or `vi-VN` |
| `from` | The address of the project's strings, read once |
| `strings` | Those that come with the app, by language, or by namespace and language |
| `fallback` | A language, or a list of them |
| `timeZone` | For dates and times, such as `Asia/Ho_Chi_Minh` |
| `editing` | `false`, or the address of your own instance |
| `keep` | `false` keeps no copy in the browser |
| `onError` | Gets what the console would |

## Size

The same small app with a hook, a link in a text, a plural and two languages, without React, minified and compressed with gzip, on 2026-12-25:

| | |
|---|---|
| `@locodeck/react` 0.15.2 | 6.6 kB |
| `@tolgee/react` and `@tolgee/format-icu` 7.4.1 | 25.7 kB |

The code for editing is another 6.5 kB, for those who press Alt. `npm run build && npm run size` in this folder measures it again.

## License

MIT
