# locodeck

**Self-hosted translation management system (TMS)** — a lightweight Tolgee-style platform: projects, languages, keys and translations behind a clean REST API, in-context editing on your running app, a zero-build web dashboard, an agent-friendly CLI, and machine translation powered by Workers AI.

Runs entirely on Cloudflare: Workers (API + static dashboard), D1 (storage), R2 (screenshots), Workers AI (machine translation). One command deploys everything.

![translations grid](docs/screenshots/translations-grid.png)

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [In-context editing SDK](#in-context-editing-sdk)
- [CLI](#cli)
- [REST API](#rest-api)
- [File formats](#file-formats)
- [Machine translation](#machine-translation)
- [Review workflow](#review-workflow)
- [Webhooks](#webhooks)
- [Deploy your own](#deploy-your-own)
- [Development & testing](#development--testing)
- [Agent integration](#agent-integration)
- [Roadmap](#roadmap)

## Features

- **Projects & languages** — unlimited projects, any number of languages per project, one base language as translation source
- **Keys & namespaces** — dot-style keys (`home.title`), grouped into namespaces, optional descriptions
- **Translation grid** — inline editing with base-language context, missing-only and state filters, state pills (translated / reviewed / machine)
- **In-context editing** — tiny JS SDK: your app renders translations live, alt+click any text to edit it in place
- **Import & export** — nested JSON, flat JSON, CSV, PO and XLIFF; idempotent upserts with per-run counters (`inserted`, `updated`, `unchanged`)
- **Machine translation** — fill missing translations with Workers AI (`m2m100-1.2b`, 100+ languages); optional **auto-MT** fills every base-language edit into all project languages in the background
- **Pluralization** — ICU messages (`{count, plural, one{...} other{...}}`) validated at write time, formatted in the SDK with per-locale plural rules (`Intl.PluralRules`)
- **QA checks** — placeholder mismatch, brace structure, trailing-whitespace and length outliers flagged per key via `GET /qa` or `locodeck qa`
- **Screenshots on keys** — attach UI captures (R2 storage) so translators see context
- **Review workflow** — approve/reject transitions, `state` filter, per-language reviewed counts in stats
- **Webhooks** — HMAC-SHA256 signed POSTs on key/translation/import/translate events, with delivery log and test pings
- **Translation history** — every write is recorded with old/new text and actor
- **Scoped API keys** — project-level keys with `read` / `write` / `translate` scopes for CI and agents
- **Zero-build dashboard** — static HTML + vanilla ES modules served from the Worker, no bundler, no framework build step
- **Agent-friendly** — consistent error envelopes, cursor pagination, natural-key addressing (`namespace` + `key` + `language`, no internal IDs needed), `--json` output on every CLI command

## Architecture

```
┌────────────┐   ┌─────────────┐   ┌──────────────────────────────┐
│ Web dash   │   │ CLI         │   │ Agents / CI                  │
│ (static,   │   │ (zero-dep   │   │ (LOCODECK_API_KEY, REST)     │
│ zero-build)│   │  Node.js)   │   │                              │
└─────┬──────┘   └──────┬──────┘   └──────────────┬───────────────┘
      └─────────────────┴─────────────────────────┘
                        │ HTTPS /v1/*
            ┌───────────▼────────────┐
            │ Cloudflare Worker      │
            │ Hono router, PBKDF2    │
            │ auth, bearer tokens    │
            └───┬─────────┬───────┬──┘
                │         │       │
          ┌─────▼───┐ ┌───▼───┐ ┌─▼────────┐
          │ D1      │ │ R2/   │ │ Workers  │
          │ (data)  │ │Assets │ │ AI (MT)  │
          └─────────┘ └───────┘ └──────────┘
```

- `worker/` — TypeScript API (Hono), bundled by wrangler's esbuild in milliseconds
- `public/` — dashboard: hand-written HTML/CSS/JS modules, served as Worker static assets
- `cli/` — dependency-free Node.js CLI (`node cli/bin/locodeck.mjs`)
- `migrations/` — D1 SQL migrations (tracked in `d1_migrations`)
- `test/` — integration tests running against a real local workerd + D1

## Quick start

Live instance: **https://locodeck.dan-tran.workers.dev**

1. Open the URL, create an account, create a project (base language e.g. `en`).
2. Add a target language (`vi`, `ja`, …).
3. Import your base strings, or add keys by hand.
4. Hit **Machine translate** to fill the target language, then refine inline.

![languages](docs/screenshots/languages.png)

## In-context editing SDK

One script tag, no build step on either side. Mark text with `data-lk`, the SDK swaps in the current translation, and translators edit it right on the running app:

```html
<script src="https://locodeck.dan-tran.workers.dev/sdk/locodeck.js"></script>
<script>
  Locodeck.init({
    baseUrl: "https://locodeck.dan-tran.workers.dev",
    project: "my-app",
    apiKey: "ldk_prj_…",   // read scope to load, write scope to edit
    language: "vi",
  });
  await Locodeck.load();
</script>

<span data-lk="demo.tagline">Never miss your bus again.</span>
```

The key is visible to anyone who opens the page. On public sites use a key with only the `read` scope; enable in-context editing (write-scoped key) only on pages limited to translators — staging environments, password-protected previews, or local development.

Hold **Alt** — every translatable element highlights — and click one to open the in-place editor. Saving writes straight to the project and re-renders. Try it on the bundled demo page at `/demo.html`.

![in-context editing](docs/screenshots/in-context-editing.png)

## CLI

Zero dependencies, Node.js 18+. Every command supports `--json` and never prompts interactively.

```bash
# authenticate (user PAT)
node cli/bin/locodeck.mjs login --email you@example.com --password '…'
# or with a project API key — no login state needed
export LOCODECK_API_KEY=ldk_prj_…

# link a directory to a project
node cli/bin/locodeck.mjs init --project my-app

# pull all languages into locales/<lang>.json
node cli/bin/locodeck.mjs pull

# push local files (idempotent: re-push reports all "unchanged")
node cli/bin/locodeck.mjs push

# machine-translate missing keys, loops until done
node cli/bin/locodeck.mjs translate --lang vi
node cli/bin/locodeck.mjs qa --lang vi
node cli/bin/locodeck.mjs settings --auto-mt on

# one-off upsert
node cli/bin/locodeck.mjs set home.title --lang vi --text "Tìm xe buýt"

# completion matrix
node cli/bin/locodeck.mjs stats

# list keys
node cli/bin/locodeck.mjs keys --q home

# review workflow
node cli/bin/locodeck.mjs review home.title approve --lang vi

# attach a screenshot to a key
node cli/bin/locodeck.mjs shot home.title --file home.png

# webhooks
node cli/bin/locodeck.mjs webhooks add --url https://example.com/hook --events translation.updated
node cli/bin/locodeck.mjs webhooks list
```

Environment variables: `LOCODECK_BASE_URL`, `LOCODECK_API_KEY`, `LOCODECK_PROJECT`.

Exit codes: `0` ok, `1` error (error envelope on stderr/stdout), `2` usage.

Example `stats` output:

```
tag  translated  total_keys  percent  reviewed  machine
---  ----------  ----------  -------  --------  -------
en   5           5           100      0         0
vi   5           5           100      0         5
```

## REST API

Base URL `/v1`. Auth: `Authorization: Bearer <token>` where token is a user PAT (`ldk_pat_…`, from signup/login) or project API key (`ldk_prj_…`).

Errors are always `{ "error": { "code", "message", "details?" } }` with proper HTTP status. List endpoints use cursor pagination: `limit` + `cursor` → `next_cursor`.

### Auth

| Method | Path | Description |
|---|---|---|
| POST | `/v1/auth/signup` | `{email, password, name?}` → `{user, token}` |
| POST | `/v1/auth/login` | `{email, password}` → `{user, token}` |
| POST | `/v1/auth/logout` | revoke current token |
| GET | `/v1/me` | current user |
| GET/POST/DELETE | `/v1/auth/tokens[/:id]` | manage extra PATs |

### Projects

| Method | Path | Description |
|---|---|---|
| GET | `/v1/projects` | list owned projects |
| POST | `/v1/projects` | `{name, slug?, base_language?}` |
| GET/PATCH/DELETE | `/v1/projects/:slug` | read / rename, `auto_mt` toggle / delete (cascade) |
| GET/POST | `/v1/projects/:slug/api-keys` | list / create `{name, scopes}` (key shown once) |
| DELETE | `/v1/projects/:slug/api-keys/:id` | revoke |

### Languages, keys, translations

| Method | Path | Description |
|---|---|---|
| GET/POST | `/v1/projects/:slug/languages` | list / add `{tag, name?}` |
| PATCH/DELETE | `/v1/projects/:slug/languages/:tag` | rename, `is_base`, delete (base protected) |
| GET/POST | `/v1/projects/:slug/keys` | list (`namespace`, `q`, cursor) / create |
| PATCH/DELETE | `/v1/projects/:slug/keys/:key?namespace=` | rename/move/delete |
| GET | `/v1/projects/:slug/translations?language=` | grid rows incl. `base_text`; `missing=1`, `state=`, `q`, cursor |
| GET | `/v1/projects/:slug/translations/matrix?languages=en,vi,ja` | multi-language rows: one entry per key with per-language `{text, state, mt}` objects (max 10 tags); filters apply across all selected languages |
| PUT | `/v1/projects/:slug/translations` | upsert `{namespace, key, language, text, state?}` |
| POST | `/v1/projects/:slug/translations/review` | `{key, language, action: approve\|reject}` → state transition |
| GET | `/v1/projects/:slug/translations/history` | audit trail per key+language |
| GET | `/v1/projects/:slug/qa?language=` | QA issues per key: placeholder/brace/trailing-space/length vs base |

### Screenshots

| Method | Path | Description |
|---|---|---|
| POST | `/v1/projects/:slug/keys/:key/screenshots` | upload image bytes (`image/png\|jpeg\|webp\|gif`, max 5 MB) |
| GET | `/v1/projects/:slug/keys/:key/screenshots` | list metadata |
| GET | `/v1/projects/:slug/screenshots/:id` | binary download |
| DELETE | `/v1/projects/:slug/screenshots/:id` | remove |

### Webhooks

| Method | Path | Description |
|---|---|---|
| GET/POST | `/v1/projects/:slug/webhooks` | list / create `{url, events[]}` (secret shown once) |
| PATCH/DELETE | `/v1/projects/:slug/webhooks/:id` | update url/events/active / remove |
| POST | `/v1/projects/:slug/webhooks/:id/test` | send a test ping |
| GET | `/v1/projects/:slug/webhooks/:id/deliveries` | recent delivery outcomes |

### Import / export / stats / machine translation

| Method | Path | Description |
|---|---|---|
| POST | `/v1/projects/:slug/import` | `{language, format, data, namespace?}` → counters |
| GET | `/v1/projects/:slug/export` | `language`, `format`, `namespace`, `download=1` |
| GET | `/v1/projects/:slug/stats` | per-language completion matrix |
| POST | `/v1/projects/:slug/translate` | `{language, namespace?, keys?, limit?}` machine-fill missing |

Import is capped at 2000 entries per request — split bigger files and import in chunks.

## File formats

| Format | Import | Export | Notes |
|---|---|---|---|
| `json` | yes | yes | nested objects flattened to dot keys |
| `flat-json` | yes | yes | `{"home.title": "…"}` |
| `csv` | yes | yes | `key,text` header, RFC-4180 quoting |
| `po` | yes | yes | minimal `msgid`/`msgstr` catalog |
| `xliff` | yes | yes | XLIFF 1.2 `trans-unit` with base-language `<source>` |

## Machine translation

`POST /translate` walks keys whose target translation is missing and fills them from the base language using `@cf/meta/m2m100-1.2b`. Responses include `translated`, `failed_keys`, `remaining_missing`; safe to call repeatedly (or with `limit` up to 100) until `remaining_missing` is 0. Machine-produced rows are flagged `mt=1` and shown as `machine` in the dashboard.

## Review workflow

States follow the Tolgee model: `untranslated` → `translated` → `reviewed`. `POST /translations/review` with `action: approve` marks a translation reviewed; `reject` drops it back to `translated`. The grid filters by state, and `stats` reports reviewed counts per language. Machine output starts as `translated` with `mt=1` — review is how you sign it off.

## Webhooks

Subscribe a project URL to `key.created`, `key.updated`, `key.deleted`, `translation.updated`, `import.completed`, `translate.completed`. Payloads are POSTed as `{event, project, data, at}` with an `x-locodeck-signature: sha256=<hmac>` header — verify with the per-webhook secret shown once at creation. Deliveries are async (never block the API) and logged for inspection; `/test` sends a ping.

![webhooks](docs/screenshots/webhooks.png)

![screenshots on keys](docs/screenshots/screenshots-dialog.png)

## Deploy your own

Prereqs: a Cloudflare account, `npm install`.

```bash
# 1. create the database + screenshots bucket
npx wrangler d1 create locodeck
npx wrangler r2 bucket create locodeck-screenshots
# 2. paste the database_id into wrangler.jsonc
# 3. apply migrations
npx wrangler d1 migrations apply locodeck
# 4. ship it
npx wrangler deploy
```

The Worker serves both the API and the dashboard on the same hostname. No build step for the frontend, no servers to babysit, free tier covers small teams.

## Development & testing

```bash
npm install
npm run dev     # wrangler dev --local on :8787
npm test        # 41 integration tests: real workerd + real local D1 + local R2, plus CLI end-to-end
```

Tests wipe `.wrangler/state`, apply migrations fresh, boot the worker and run `node --test` suites covering auth, projects, languages, keys, translations, all five file formats, review transitions, screenshot roundtrips through R2, real webhook delivery with HMAC verification against a local receiver, stats, scoped API keys, namespaces, pagination, error envelopes, and the CLI (`login`/`init`/`pull`/`push`/`keys`/`stats`/`set`/`review`/`shot`/`webhooks`, `--json` modes, exit codes).

## Agent integration

Designed for AI agents and CI:

- Natural-key operations — no internal IDs needed for day-to-day writes
- `--json` everywhere; errors are structured `{code, message}` on stdout
- Project API keys scoped per permission (`read`, `write`, `translate`)
- Idempotent `push`/`import` — safe to re-run, counters tell you exactly what changed
- `LOCODECK_*` env vars for fully headless operation

Minimal agent flow:

```bash
export LOCODECK_API_KEY=ldk_prj_… LOCODECK_PROJECT=my-app
locodeck pull                       # sync down
locodeck translate --lang vi        # fill missing with AI
locodeck push                       # sync up local edits
```

## Roadmap

- [ ] Runtime JS SDK extras: caching, pluralization, dev hot-reload
- [ ] Project members & roles
- [ ] Android XML / iOS strings formats
- [ ] Branching / versioning of translation sets

## License

MIT
