# locodeck

**Self-hosted translation management system (TMS)** — a lightweight Tolgee-style platform: projects, languages, keys and translations behind a clean REST API, with a zero-build web dashboard, an agent-friendly CLI, and machine translation powered by Workers AI.

Runs entirely on Cloudflare: Workers (API + static dashboard), D1 (storage), Workers AI (machine translation). One command deploys everything.

![translations grid](docs/screenshots/translations-grid.png)

## Contents

- [Features](#features)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [CLI](#cli)
- [REST API](#rest-api)
- [File formats](#file-formats)
- [Machine translation](#machine-translation)
- [Deploy your own](#deploy-your-own)
- [Development & testing](#development--testing)
- [Agent integration](#agent-integration)
- [Roadmap](#roadmap)

## Features

- **Projects & languages** — unlimited projects, any number of languages per project, one base language as translation source
- **Keys & namespaces** — dot-style keys (`home.title`), grouped into namespaces, optional descriptions
- **Translation grid** — inline editing with base-language context, missing-only filter, state pills (translated / reviewed / machine)
- **Import & export** — nested JSON, flat JSON, CSV and PO; idempotent upserts with per-run counters (`inserted`, `updated`, `unchanged`)
- **Machine translation** — fill missing translations with Workers AI (`m2m100-1.2b`, 100+ languages)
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

# one-off upsert
node cli/bin/locodeck.mjs set home.title --lang vi --text "Tìm xe buýt"

# completion matrix
node cli/bin/locodeck.mjs stats

# list keys
node cli/bin/locodeck.mjs keys --q home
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
| GET/PATCH/DELETE | `/v1/projects/:slug` | read / rename / delete (cascade) |
| GET/POST | `/v1/projects/:slug/api-keys` | list / create `{name, scopes}` (key shown once) |
| DELETE | `/v1/projects/:slug/api-keys/:id` | revoke |

### Languages, keys, translations

| Method | Path | Description |
|---|---|---|
| GET/POST | `/v1/projects/:slug/languages` | list / add `{tag, name?}` |
| PATCH/DELETE | `/v1/projects/:slug/languages/:tag` | rename, `is_base`, delete (base protected) |
| GET/POST | `/v1/projects/:slug/keys` | list (`namespace`, `q`, cursor) / create |
| PATCH/DELETE | `/v1/projects/:slug/keys/:key?namespace=` | rename/move/delete |
| GET | `/v1/projects/:slug/translations?language=` | grid rows incl. `base_text`; `missing=1`, `q`, cursor |
| PUT | `/v1/projects/:slug/translations` | upsert `{namespace, key, language, text, state?}` |
| GET | `/v1/projects/:slug/translations/history` | audit trail per key+language |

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

## Machine translation

`POST /translate` walks keys whose target translation is missing and fills them from the base language using `@cf/meta/m2m100-1.2b`. Responses include `translated`, `failed_keys`, `remaining_missing`; safe to call repeatedly (or with `limit` up to 100) until `remaining_missing` is 0. Machine-produced rows are flagged `mt=1` and shown as `machine` in the dashboard.

## Deploy your own

Prereqs: a Cloudflare account, `npm install`.

```bash
# 1. create the database
npx wrangler d1 create locodeck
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
npm test        # 22 integration tests: real workerd + real local D1, plus CLI end-to-end
```

Tests wipe `.wrangler/state`, apply migrations fresh, boot the worker and run `node --test` suites covering auth, projects, languages, keys, translations, all four file formats, stats, scoped API keys, namespaces, pagination, error envelopes, and the CLI (`login`/`init`/`pull`/`push`/`keys`/`stats`/`set`, `--json` modes, exit codes).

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

- [ ] In-context editing overlay (translate directly on a running app UI)
- [ ] Screenshots attached to keys
- [ ] Runtime JS SDK with caching + dev hot-reload
- [ ] Project members & roles
- [ ] Webhooks on translation change
- [ ] XLIFF / Android XML / iOS strings formats

## License

MIT
