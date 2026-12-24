# 0.11.0: strings delivered to the app, the React package, the comparison

Status: planned; the React package is written, on the branch `wt/react` until its turn comes. Part of [plan.md](plan.md). Publishing the package waits for the npm organization `locodeck` and the repository secret `NPM_TOKEN` from the owner; everything else does not.

## Done means

1. A project publishes its strings to a public address, by itself after each change or by a press, in as many configurations as it wants, on every plan. An edit is at the address within 60 seconds, measured on the live site at least 20 times. An older version comes back with one press.
2. `@locodeck/react` is on npm, smaller than Tolgee's React package when both are bundled the same way, and runs in React and in Next.js, in server components too. A text can be changed on a production build by whoever may change it in locodeck, with sign-in and nothing else.
3. The comparison page, the docs, the README and the pricing page say what is there now, and where Tolgee is better.
4. Suite, isolated review, merge, deploy, checks on the live site, MCP Registry.

## Delivery

- A configuration: `{ id, name, address, format, languages, namespaces, state, tag, auto, version, published_at }`. `state` is `translated,reviewed` unless set otherwise, so unfinished texts never reach an app. `format` is any text format of the export.
- Address: `https://cdn.locodeck.app/p/<24 random characters>/<language>.<extension>`, and `<namespace>/<language>.<extension>` for each namespace other than `default`, which keeps its place when a second one is added; `index.json` beside them: version, time, languages, and `files`, an object from path to hash. The address is no secret and says so; a new one can be made, which ends the old one.
- Served by storage and not by the Worker, so apps get their strings also while locodeck is down: an R2 bucket of its own with the domain, `access-control-allow-origin: *` also on 404 and 304, an ETag and `cache-control: public, max-age=15, stale-while-revalidate=60`. An instance without that domain serves the same files at `/p/…` from the bucket it has.
- After a change: the configurations it touches are marked; after a pause of a few seconds without further changes, and at most 20 seconds after the first, the last request that marked them publishes, after its own answer. A job each minute picks up what was missed. Only files whose content differs are written.
- Each publication is a version with its files, kept for the last 50. Bringing one back publishes its files as a new version and stops publishing by itself until somebody presses Publish or turns it on again, since the next edit would undo it otherwise.
- `edit` sees and publishes, `manage` makes and changes configurations. Deleting a project or a configuration ends its address at once.
- Routes under `/v1/projects/{slug}/deliveries`: list, create, change, delete, `POST …/{id}/publish`, `GET …/{id}/versions`, `POST …/{id}/versions/{n}/restore`, `POST …/{id}/address`. CLI: `cdn`, `cdn publish [name]`, `cdn versions [name]`, `cdn restore <version>`. MCP: `list_deliveries`, `publish_delivery`, `restore_delivery`. Webhook event `delivery.published`.

## React package

```tsx
import { Locodeck, T, useT } from "@locodeck/react";
<Locodeck from="https://cdn.locodeck.app/p/…" language="vi" strings={bundled}>…</Locodeck>
const t = useT("checkout");
t("pay_button", { amount: 12 })
<T id="terms" values={{ name }} components={{ a: <a href="/terms" /> }} />
```

- `strings` that come with the app show at once and when the network fails; `from` brings newer ones. Falls back to the next language and then to the key. Types for keys from `locodeck pull`.
- ICU: plural, selectordinal, select, number, date and time with `Intl`, nested, with `#` and quotes. No other dependency than React.
- `@locodeck/react/server`: `getT({ from, language })` for server components and `generateMetadata`, no context, no client code.
- Editing on the live site: hold Alt and press a text. The code for it is loaded then and not before. A small window of locodeck.app opens, where the person signs in, sees which site asks, and edits; the page tells it only which string was pressed and gets back only the new text. The page never holds a token, and the window saves nothing that was not pressed there.
- The page finds the string of a text by what it rendered, without invisible characters in the text. Where one text belongs to several strings, the window lists them.
- Measured with esbuild, minified and compressed with gzip, React left out: the same small app with `@locodeck/react`, and with `@tolgee/react` and `@tolgee/format-icu`. The script stays in the repository.

### The window that edits

`/edit` in the dashboard, by `packages/react/EDITING.md` of the package. It refuses to stand in a frame, sends no Cross-Origin-Opener-Policy, shows which site asks, saves only what was typed in it, and tells the site only new texts that the delivery shows to everybody. Signing in with Google or GitHub inside of it has to be tried: it can cut the window off from the page.

## Pages

`site/compare/tolgee.md` gets the ten features, each with a link to Tolgee's page and the day it was read, and a part on what Tolgee does better: Claude and GPT, unlimited people on paid plans and three on the free one, ISO 27001 and an SLA, branching, tasks, suggestions, SDKs for other frameworks, Figma, Slack. No claim about whose AI translates better.
