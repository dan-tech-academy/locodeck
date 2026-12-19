# Dashboard redesign: UI agent report

Date: 2026-12-19. Scope: `public/**` only (no commits, no deploy).

## Outcome

The dashboard is now a zero-build app shell: a sidebar with a project switcher, a topbar with breadcrumbs, and a dense translation grid as the main screen. It also adds Developers pages (CLI, AI agents over MCP, REST API, access tokens, connected apps), an API reference built from `/v1/openapi.json`, and the OAuth consent screen. Every feature of the old dashboard works in a real browser.

- A 40-step Playwright run passes end to end. It covers signup through project deletion, with a fresh user each run.
- All 19 routes load with zero console errors at 1440x900 and 390x844, in light and dark.
- render-check reports 0 errors on the 12 main views in both schemes.
- All 59 colour-token pairs the UI uses pass WCAG AA in both modes.
- `npm test` reports 84 passing and 0 failing.

The rubric moved from 20/24 to 24/24 after one round of fixes.

## Routes

| Route | View |
|---|---|
| `#/login`, `#/signup` | Focused auth page. `?next=` returns to the page that was asked for. |
| `#/projects` | Project cards with per-language coverage. The empty state creates the first project. |
| `#/p/:slug` | Overview: KPIs, a coverage table (row links into the grid, per-language machine translation), quick actions and a connect panel. |
| `#/p/:slug/translations` | The grid editor. Search, state, missing-only and columns live in the URL (`q`, `state`, `missing`, `langs`). |
| `#/p/:slug/languages` | Add, rename, make base and delete languages. |
| `#/p/:slug/io` | Import (drop or browse, format from the extension, counters) and export (five formats, CLI equivalent). |
| `#/p/:slug/settings` | Name, auto machine translation, API keys, webhooks and the danger zone. |
| `#/developers/:tab` | `cli`, `mcp` (AI agents), `api`, `tokens`, `apps` (connected apps). |
| `#/api`, `#/api/:operationId` | API reference with an endpoint filter, schemas, responses and curl samples. |
| `#/authorize/:id` | OAuth consent. It is a focused page and refuses to render inside a frame. |

Unknown routes show a not-found page. Unknown project slugs show a project-not-found page without making a 404 request.

## Parity checklist

Each item was exercised by clicking and typing in Chromium. The Playwright script is `/tmp/claude-0/s/604457144160/scratchpad/ui-parity.mjs`.

- [x] Sign up (inline validation), log in, wrong-password error, log out from the user menu, and a signed-out deep link that returns after login.
- [x] Projects list and project creation (the slug fills itself, and the base language comes from a picker).
- [x] Languages: add three, rename, make another language base and switch back, delete with confirmation.
- [x] Import: a 130-key JSON file into the base language and a CSV into French. The format comes from the extension and the counters are shown.
- [x] Export: a French CSV downloads as `<slug>-fr.csv` and contains the imported text. The matching CLI command is shown.
- [x] Grid: 100 rows, then Load more reaches 130. Coverage shows in the column headers.
- [x] Language columns: the base column is pinned, at most 10 columns show, and the choice is kept in the URL.
- [x] Search with the `/` shortcut and highlighted matches. The state filter, missing-only, Clear filters and deep links all restore.
- [x] Add key with base text. Empty and duplicate keys show inline errors.
- [x] Inline edit saved with Ctrl+Enter. Placeholder chips insert at the caret, and Esc cancels and returns focus to the cell.
- [x] ICU errors stay inline (`aria-invalid`) and clear as you type.
- [x] Approve and unreview. History lists edits and reviews.
- [x] Key menu: copy the key, edit it (rename, move namespace, description), delete it.
- [x] Screenshots on a key: upload, full-size view, a wrong file type rejected, delete.
- [x] Keyboard: arrows, Home/End, Ctrl+Home/End, Enter to edit, and Enter on a key opens its menu. Focus returns to the cell after the menu closes.
- [x] Machine translation failure path. Without Workers AI, a toast says "Machine translation is unavailable" and nothing changes.
- [x] QA warnings in cells. The seed's `trip.share` in vi shows the missing `{name}` marker.
- [x] Settings: rename (Save is enabled only after a change) and the auto machine translation switch, both persisted.
- [x] API keys: create with scopes, shown once, revoke.
- [x] Webhooks: create (secret shown once), send test, recent deliveries, edit, pause, delete.
- [x] Delete project, only after the slug is typed.
- [x] New in this redesign:
  - Personal access tokens: create and revoke. The token dialog shows `locodeck login --token`.
  - Consent Allow redirects with a code and state, and the app then appears under Connected apps, where it can be disconnected.
  - Consent Deny redirects with `access_denied`, and a request that was already decided shows a clear error.
  - History labels connected-app edits as "Claude (connected app)".
  - A phone user can tap a card cell, edit it and save.

## Fixed during this pass

- The overview coverage table clipped its row actions at every width from 1025 to 1440 px and overflowed at 768 px.
  - The language name is now the row link, and the actions are icon buttons with tooltips.
  - Reviewed and Machine drop out by container width.
  - The side column moves below the table under 1280 px.
- A language stored with its tag as its name showed as "en en". The API does this for every base language created with a project. The standard name now stands in ("English en"), and the tag shows alone when no name is known (helpers in `views/shared.js`).
- A menu opened right after a keyboard scroll closed itself and dropped focus to the page. Menus now follow their trigger while it stays in view.
- Closing the key menu left focus on its button, so the arrow keys stopped working. Focus now returns to the key cell.
- Deleting a project made one 404 request for the deleted project. A new `forgetProject()` clears both caches before anything re-renders.
- Contrast fixes:
  - Form control borders were 1.6:1. A new `--border-control` token brings them to 3.1 to 3.3:1.
  - In dark mode, the primary hover (4.0:1) and the danger button (3.2:1) gain solid tokens.
  - In dark mode, the progress fill on its track was 2.7:1 and is now 3.8:1.
- "Not translated" was amber text on top of the amber wash and glyph. It is now subtle grey, and the glyph and wash carry the state.
- Four languages now fit beside the sidebar at 1440 px: the key column is 248 px and the minimum column is 232 px.
- On touch screens, compact buttons keep their look but get 44 px tap areas. Breadcrumb links grow by padding. The last row of a phone card leaves room for its tools.
- History shows "You", "Project API key", "Machine translation" or "<name> (connected app)". An app's self-chosen name never appears alone.
- Skeleton widths no longer use inline px.

Backend issue found and reported to the lead: imports of more than 98 entries returned 500, because D1 binds at most 100 parameters per statement. The lead fixed it in 2668214, and a 130-key import now passes through the UI.

## Quality checks

- render-check:
  - The skill's script fails to launch Chromium as root without `--no-sandbox`, so I used a scratch copy that adds that flag and signs in through a token.
  - The 12 main views (login, projects, overview, translations, languages, import/export, settings, three developer tabs, API index and one operation) were checked at 375, 768 and 1440 px in light and dark.
  - Result: 0 errors. The remaining warnings are `sr-only` text reported as clipped (intended) and small touch targets under desktop-pointer emulation.
- Touch: on an emulated touch phone (`pointer: coarse`), every compact control on the grid, overview and settings measures a 44 px tap area.
- Contrast: 59 of 59 pairs pass in light and dark. Examples:
  - Muted text on the page background is 6.8:1 (light) and 8.3:1 (dark).
  - White on the accent is 4.9:1.
  - Missing-state text on its wash is 6.2:1 and 10.6:1.
  - The focus ring is 4.2:1 and 7.0:1.
- Keyboard: tabbing through projects and the grid found no focus stop without a visible ring.
- `npm test`: 84 pass, 0 fail.

## Rubric (self-critique loop)

| # | Item | Round 1 | Round 2 | Evidence |
|---|---|---|---|---|
| 1 | Brief fidelity | 2 | 2 | The grid with coverage in its headers and state glyphs is the signature. Indigo appears only on primary actions, selection, progress and focus. It reads as precise, calm and dense. |
| 2 | Hierarchy | 2 | 2 | Each view has one primary action: Add key, Open editor, New project or Allow access. |
| 3 | Spacing rhythm | 2 | 2 | All gaps come from the 4 px scale. Section gaps are clearly larger than gaps inside a group. |
| 4 | Alignment | 2 | 2 | Numbers are right-aligned with tabular figures. Grid columns share edges. |
| 5 | Typography | 2 | 2 | The system stack plus monospace for keys, tags and commands. Five sizes on the grid screen. Prose is capped at 72ch. |
| 6 | Color discipline | 1 | 2 | Round 1: amber text in every missing cell, plus the control-border and dark-button contrast failures. Round 2: subtle missing text, and all pairs pass. |
| 7 | Depth and shape | 2 | 2 | Borders give structure, and shadows appear only on overlays. One radius scale. |
| 8 | States and feedback | 2 | 2 | Hover, focus ring, saving flash, inline ICU error, skeletons, and empty and error states (grid, consent, project not found). |
| 9 | Responsiveness | 1 | 2 | Round 1: the overview table overflowed and clipped. Round 2: no overflow from 375 to 1680 px, the layout re-composes (cards, drawer, stacked tables), and tap areas are 44 px. |
| 10 | Slop tells | 2 | 2 | No gradients, glass or emoji. One icon family (Lucide). |
| 11 | Content and copy | 1 | 2 | Round 1: "en en" and "Signed-in user". Round 2: standard language names and clear history actors. |
| 12 | Craft details | 1 | 2 | Round 1: the self-closing menu, the lost focus and the 404 on delete. Round 2: all three fixed. Lucide icons, SVG favicon, per-page titles. |
| | Total | 20 | 24 | A third round was not needed. |

These points still keep items short of perfect, though none is a defect:

- At 1440 px, the overview's side column is taller than the coverage table, which leaves space under the table.
- Long base strings clamp at six lines in the grid. The editor shows the full text.

## Screenshots

`/tmp/claude-0/s/604457144160/scratchpad/ui-after/` holds 88 PNGs named `{scheme}-{width}-{route}[-2x].png`:

- All 19 routes at 1440x900 and 390x844, in light and dark, at device scale 1. The 390 shots are full page.
- 2x versions (2880 px wide) of login, projects, overview, translations, developers-cli and api-reference, in light and dark.

The 19 routes are:

- login, signup, projects, overview, translations, languages, import-export, settings
- developers-cli, developers-mcp, developers-api, developers-tokens, developers-apps
- api-reference, api-operation
- authorize, authorize-signed-out
- not-found, project-not-found

Before shots are in `ui-before/`. The test scripts sit in the same scratchpad, which is temporary: `ui-parity.mjs`, `ui-smoke.mjs`, `ui-contrast.mjs`, `ui-history-attrib.mjs`, `ui-touch-check.mjs`, `ui-tab-focus.mjs` and `rc/render-check-auth.mjs`.

## Not verified

- The machine translation success path. There is no Workers AI locally, so only the failure path was seen.
- Real phones, tablets, Safari and Firefox. Only headless Chromium was used, with touch emulation.
- A screen reader run. Roles, names and live regions were checked in code and through the accessibility names that Playwright uses, but NVDA and VoiceOver were not run.
- Real MCP clients connecting through the consent screen. The ChatGPT and Codex steps on the AI agents tab follow their docs and were not tried.
- A real webhook receiver (example.com answered 405), and performance with thousands of keys (131 keys were tested).
- The production deploy with `public/_headers`.

## Unresolved questions

1. Should the dashboard ever show a client's `logo_uri`? Today it shows initials only, as agreed, because remote logos are unverified.
2. Machine translation runs one namespace at a time, and the dialog asks for it. Should the dashboard loop over every namespace instead?
3. The token list includes the dashboard's own sessions ("login" and "signup"), and the current session cannot be told apart, so revoking it signs you out. Should the API mark the current token?
4. State and missing filters apply to the target languages on screen. While one is on, the base column shows its text without a review state. Is that acceptable?
5. `docs/screenshots/` and the README still show the old UI. Should the `ui-after` shots replace them? Those files are outside my ownership.
6. There is no `docs/design-guidelines.md`, and `public/css/tokens.css` is the design-system source of truth. Do you want a written guide?
7. The `ak-frontend-design` render-check script needs `--no-sandbox` when it runs as root. Should someone fix the skill?
