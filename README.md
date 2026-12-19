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
- [MCP server for AI agents](#mcp-server-for-ai-agents)
- [REST API](#rest-api)
- [File formats](#file-formats)
- [Machine translation](#machine-translation)
- [Rate limits and costs](#rate-limits-and-costs)
- [Review workflow](#review-workflow)
- [Webhooks](#webhooks)
- [Deploy your own](#deploy-your-own)
- [Development & testing](#development--testing)
- [Agent integration](#agent-integration)
- [Roadmap](#roadmap)

## Features

- **Projects & languages** — unlimited projects, any number of languages per project, one base language as translation source
- **Keys & namespaces** — dot-style keys (`home.title`), grouped into namespaces, optional descriptions
- **Translation grid** — every shown language side by side with the base language, keyboard editing, missing-only and state filters, state markers (translated / machine / reviewed / missing) and per-cell history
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
- **Zero-build dashboard** — static HTML + vanilla ES modules served from the Worker, no bundler, no framework build step. Light and dark themes, a Developers area (CLI, MCP, tokens, connected apps) and a built-in API reference
- **Agent-friendly** — consistent error envelopes, cursor pagination, natural-key addressing (`namespace` + `key` + `language`, no internal IDs needed), `--json` output on every CLI command
- MCP server at `/mcp` with built-in OAuth 2.1: connect claude.ai, ChatGPT, Claude Code, Cursor or VS Code by URL, or run `locodeck mcp` for local agents
- **Set up with an AI agent** — a project without keys offers one prompt to paste into Claude Code, Cursor, Codex or another coding agent: it installs the CLI and the MCP server, links the repository to the project and pushes the translations the repository already has, while the dashboard shows the keys arriving. The prompt holds no key: the agent asks for access to the project, and you approve it in your browser
- One-line CLI install from any instance (`curl <instance>/install.sh | sh`), and an OpenAPI 3.1 document at `/v1/openapi.json`
- **Cost guards** — rate limits per account, key and address, a daily machine translation cap, daily budgets for the database rows each account and the whole instance write, and optional Turnstile bot protection at sign-up

## Architecture

```
┌────────────┐   ┌─────────────┐   ┌──────────────────────────────┐
│ Web dash   │   │ CLI         │   │ Agents / CI                  │
│ (static,   │   │ (zero-dep   │   │ (MCP over /mcp with OAuth or │
│ zero-build)│   │  Node.js)   │   │  tokens, or REST /v1)        │
└─────┬──────┘   └──────┬──────┘   └──────────────┬───────────────┘
      └─────────────────┴─────────────────────────┘
                        │ HTTPS /v1/*, /mcp, /oauth/*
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

- `worker/` — TypeScript API (Hono), bundled by wrangler's esbuild in milliseconds. `worker/mcp.ts` is the MCP server, `worker/oauth.ts` the OAuth authorization server, `worker/openapi.ts` the API description, `worker/cli-dist.ts` the CLI installers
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

Install it from the instance you use. The downloaded copy talks to that instance by default:

```bash
# macOS, Linux, WSL: installs to ~/.local/bin/locodeck (set LOCODECK_INSTALL_DIR to change)
curl -fsSL https://locodeck.dan-tran.workers.dev/install.sh | sh
```

```powershell
# Windows PowerShell: installs to ~\.locodeck\bin and adds it to your PATH
irm https://locodeck.dan-tran.workers.dev/install.ps1 | iex
```

From a checkout of this repository, `node cli/bin/locodeck.mjs` runs the same CLI.

```bash
# authenticate (user PAT)
locodeck login --email you@example.com --password '…'
# or save a project API key for that project only (kept in ~/.locodeck/config.json)
locodeck login --api-key ldk_prj_… --project my-app
# or get a key for one project by approving it in a browser where you are signed in:
# the first command prints a link and a code, --wait saves the key once you approve
locodeck login --project my-app
locodeck login --project my-app --wait
# or pass a project API key per run, nothing saved
export LOCODECK_API_KEY=ldk_prj_…

# link a directory to a project
locodeck init --project my-app

# list or add languages (adding one the project has is a no-op; --base makes it the source)
locodeck languages
locodeck languages add vi ja

# pull all languages into locales/<lang>.json
locodeck pull

# push local files (idempotent: re-push reports all "unchanged"); a file whose language the
# project lacks stops the push before anything is written
locodeck push
locodeck push --file public/locales/en/common.json --lang en --namespace common
# one file in another format than the linked one: its extension tells (.po, .csv, .xlf), or --format
locodeck push --file po/vi.po --lang vi

# machine-translate missing keys, loops until done
locodeck translate --lang vi
locodeck qa --lang vi
locodeck settings --auto-mt on

# one-off upsert
locodeck set home.title --lang vi --text "Tìm xe buýt"

# completion matrix
locodeck stats

# list keys
locodeck keys --q home

# review workflow
locodeck review home.title approve --lang vi

# attach a screenshot to a key
locodeck shot home.title --file home.png

# webhooks
locodeck webhooks add --url https://example.com/hook --events translation.updated
locodeck webhooks list
```

Environment variables: `LOCODECK_BASE_URL`, `LOCODECK_API_KEY`, `LOCODECK_PROJECT`.

Credentials, most specific first: `--api-key` or `LOCODECK_API_KEY`, then `--token`, then a project key saved with `login --api-key` or `login --project` (used only for its own project on its own instance), then the saved login. `projects` and `settings` act for your account, so they use the saved login even where a project key is saved. `logout` revokes the login and forgets saved project keys. When the instance does not confirm the revoke (an error, a redirect or no answer), the login is still removed from the machine, and `logout` prints a warning (`revoked: false` and `warning` with `--json`) so you can revoke it in the dashboard, under Developers, Personal access tokens.

A credential goes only to the instance it belongs to. A key or token given with `--api-key`, `LOCODECK_API_KEY` or `--token` goes to `--base-url` or `LOCODECK_BASE_URL` when one is set. Otherwise it goes to the instance that this copy of the CLI comes from, the saved login and the linked project all point to; when they point to different instances, the CLI exits with code 2 (`base_url_required`) instead of guessing. With both `LOCODECK_API_KEY` and `LOCODECK_BASE_URL` set, the key belongs to that instance: a `--base-url` naming another one exits with code 2 (`base_url_required`) instead of sending the key there, which also keeps an MCP server that inherits your shell's environment from handing it to another instance. The same slug can name different projects on different instances, so when keys for a project are saved for more than one instance, a command needs `--base-url`, `LOCODECK_BASE_URL` or a linked repository to pick one, and otherwise exits with code 2 (`base_url_required`) too.

The CLI talks to an instance over HTTPS, or over plain HTTP only on the same machine (`localhost`, `127.0.0.1` or `[::1]`, such as a local `wrangler dev`), so passwords, tokens, keys and sign-in codes never cross a network unencrypted. Any other `http://` instance, from `--base-url`, `LOCODECK_BASE_URL`, a link or a saved login, exits with code 2 (`insecure_base_url`) before anything is sent. The CLI follows no redirect either, since one could lead a request and its body, such as a password, to another host or to plain HTTP: a redirect ends the command with code 2 (`redirected`) and names where it pointed, without the query string.

`login --project <slug>` without a credential asks for access to that one project, so no key has to be copied anywhere. It prints a link to `<instance>/device` with a code of 8 letters, such as `BCDF-GHJK`. The project's owner opens the link, signs in if needed, checks that the page shows the same code, and approves. `login --project <slug> --wait` then saves a new project API key with the `read` and `write` scopes, named after the machine, in `~/.locodeck/config.json`, and never prints it, also not with `--json`. A request lasts 15 minutes: running either command again continues it, and a denied or expired one exits with code 1 (`access_denied` or `expired`). The instance decides whether a request is over, so an approval in its last minutes still reaches a command run after the 15 minutes. When a key for the project that may read and write is already saved, the command asks nobody; one with fewer scopes, such as a read-only key saved for `pull`, is replaced by the approved key. An approved key may not run machine translation, so a saved key that may translate but not both read and write is kept, and the command exits with code 2 (`replace_required`): add `--replace` to replace it anyway, or create a key with the `read`, `write` and `translate` scopes in the dashboard and save it with `login --api-key`. The owner can revoke the key in the project's settings, under API keys, like any other.

Exit codes: `0` ok, `1` error (error envelope on stderr/stdout), `2` usage.

Example `stats` output:

```
tag  translated  total_keys  percent  reviewed  machine
---  ----------  ----------  -------  --------  -------
en   5           5           100      0         0
vi   5           5           100      0         5
```

## MCP server for AI agents

Every instance is a remote MCP server at `https://<instance>/mcp` (Streamable HTTP, protocol versions 2025-11-25 back to 2024-11-05). Agents read and write translations through 15 tools that run the same code as the REST API, so permissions, validation, history and webhooks behave the same.

Connect with OAuth: give the client the URL and approve the request on the locodeck consent screen. The client registers itself (dynamic client registration or a client ID metadata document), and you choose nothing but the account to sign in with.

- claude.ai or Claude Desktop: add a custom connector with the URL `https://locodeck.dan-tran.workers.dev/mcp`.
- ChatGPT: create a connector in developer mode with the same URL.
- Claude Code: `claude mcp add --transport http locodeck https://locodeck.dan-tran.workers.dev/mcp`, then run `/mcp` to sign in.
- Cursor (`~/.cursor/mcp.json`): `{ "mcpServers": { "locodeck": { "url": "https://locodeck.dan-tran.workers.dev/mcp" } } }`
- VS Code (`.vscode/mcp.json`): `{ "servers": { "locodeck": { "type": "http", "url": "https://locodeck.dan-tran.workers.dev/mcp" } } }`

Or connect with a static token: send `Authorization: Bearer <token>` with a personal access token (`ldk_pat_…`, full access) or a project API key (`ldk_prj_…`, one project, limited to its scopes). With a project key the `project` argument is optional.

```bash
claude mcp add --transport http locodeck https://locodeck.dan-tran.workers.dev/mcp \
  --header "Authorization: Bearer ldk_prj_…"
```

Local agents that start MCP servers as commands can use the CLI as a stdio bridge. It forwards to `/mcp` of the configured instance with `LOCODECK_API_KEY`, the project key saved for `--project`, or your saved login. With a saved key the configuration holds no secret, and `--base-url` keeps it on the instance the key belongs to: `claude mcp add locodeck -- locodeck mcp --project my-app --base-url https://locodeck.dan-tran.workers.dev`.

```json
{
  "mcpServers": {
    "locodeck": {
      "command": "locodeck",
      "args": ["mcp"],
      "env": { "LOCODECK_API_KEY": "ldk_prj_…" }
    }
  }
}
```

If the agent does not see your shell's `PATH`, use the full path of the installed CLI, such as `~/.local/bin/locodeck`, as the command.

| Tool | Scope | What it does |
|---|---|---|
| `list_projects`, `get_project` | read | projects, languages, progress per language |
| `list_translations` | read | keys with base text and translations side by side; `missing`, `state`, `q`, `namespace` filters, cursor paging |
| `set_translations` | write | create or update up to 500 translations in up to 10 languages and namespaces with one request; missing keys are created |
| `review_translation` | write | approve or reject a translation |
| `update_key`, `delete_key` | write | rename, move, describe, delete (delete needs `confirm: true`) |
| `add_language` | write | add a target language |
| `import_translations`, `export_translations` | write, read | files in json, flat-json, csv, po, xliff |
| `run_qa`, `get_translation_history` | read | QA issues per language, change history per translation |
| `machine_translate` | translate | fill a language from the base language with Workers AI |
| `create_project`, `update_project` | write | user tokens and OAuth only |

OAuth scopes are the API key scopes: `read`, `write` and `translate`. A client sees only the tools its scopes allow, and turning on automatic machine translation (`update_project` with `auto_mt`) needs `translate`. Access tokens last one hour and work only on `/mcp`. Refresh tokens rotate; presenting a spent one again signs out that sign-in only, so the same app on your other devices stays connected. A malformed authorization request is reported on locodeck's own page and never sent back to the app before you decide. Translation history records an app's edits under the app's name, apart from your own. The Developers page of the dashboard lists connected apps, and disconnecting one revokes its tokens on every device at once.

## REST API

Base URL `/v1`. Auth: `Authorization: Bearer <token>` where token is a user PAT (`ldk_pat_…`, from signup/login) or project API key (`ldk_prj_…`).

Errors are always `{ "error": { "code", "message", "details?" } }` with proper HTTP status. List endpoints use cursor pagination: `limit` + `cursor` → `next_cursor`.

The full reference is the OpenAPI 3.1 document at `GET /v1/openapi.json` (no auth; import it into Postman, Insomnia or a client generator). The dashboard renders it as a browsable API reference (API reference in the sidebar, `#/api`). A test fails when a route and the document disagree.

### Auth

| Method | Path | Description |
|---|---|---|
| GET | `/v1/auth/config` | sign-up settings: `{turnstile_site_key}`, null unless [bot protection](#turn-on-bot-protection-at-sign-up) is on |
| POST | `/v1/auth/signup` | `{email, password, name?, turnstile_token?}` → `{user, token}` |
| POST | `/v1/auth/login` | `{email, password}` → `{user, token}` |
| POST | `/v1/auth/logout` | revoke current token |
| GET | `/v1/me` | current user |
| GET/POST/DELETE | `/v1/auth/tokens[/:id]` | manage extra PATs |
| POST | `/v1/auth/device` | `{project, client_name?}` → start a sign-in that the project's owner approves in the browser (no auth): `{device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval}` |
| POST | `/v1/auth/device/token` | `{device_code}` → 202 while pending, 200 with a new project API key once approved (handed out once), 403 `access_denied`, 410 `expired` |
| GET | `/v1/auth/device/:code` | a sign-in request, for the approval page (signed-in users) |
| POST | `/v1/auth/device/:code/approve`, `/deny` | decide it; only the owner of the project it names can |
| GET | `/v1/oauth/requests/:id` | pending OAuth consent request (used by the consent screen) |
| POST | `/v1/oauth/requests/:id/approve`, `/deny` | decide it, `{ redirect_to }` |
| GET/DELETE | `/v1/oauth/grants[/:id]` | list / disconnect connected apps |

OAuth protocol endpoints live outside `/v1`: `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/authorize`, `/oauth/token` and `/oauth/revoke`. So does `GET /device`, the short link the CLI prints, which opens the dashboard's approval page.

### Projects

| Method | Path | Description |
|---|---|---|
| GET | `/v1/projects` | list owned projects |
| POST | `/v1/projects` | `{name, slug?, base_language?}` |
| GET/PATCH/DELETE | `/v1/projects/:slug` | read (with `access.scopes`: what the credential that asks may do in the project) / rename, `auto_mt` toggle / delete (cascade) |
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
| PUT | `/v1/projects/:slug/translations/batch` | upsert `{items: [{key, language, text, namespace?}]}`: up to 500 items in up to 10 languages and namespaces, all or nothing; missing keys are created → `{results, auto_mt}` |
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
| `po` | yes | yes | minimal `msgid`/`msgstr` catalog; `msgctxt` is ignored, and plural entries (`msgid_plural`) are refused: write them as ICU plural messages and import those as JSON |
| `xliff` | yes | yes | XLIFF 1.2 `trans-unit` with base-language `<source>` |

## Machine translation

`POST /translate` walks keys whose target translation is missing and fills them from the base language using `@cf/meta/m2m100-1.2b`. Responses include `translated`, `failed_keys`, `deferred_keys`, `remaining_missing` and `mt_quota`; safe to call repeatedly (or with `limit` up to 100) until `remaining_missing` is 0. Machine-produced rows are flagged `mt=1` and shown as `machine` in the dashboard. The instance caps the characters sent to the model each day: see [Rate limits and costs](#rate-limits-and-costs).

## Rate limits and costs

Cloudflare bills the requests a Worker answers, the D1 rows it writes and the Workers AI inference it runs, so locodeck limits what one client can make an instance spend. The limits apply to requests that come through Cloudflare, which carry the client's address; `wrangler dev` sees no such address and limits nothing.

| What | Allowance | Counted per |
|---|---|---|
| Sign-in attempts, failed ones included | 10 a minute | client address |
| Sign-ups | 5 a minute | client address |
| Sign-in requests approved in the browser (`login --project`) | 5 a minute | client address |
| Sign-in codes looked up, approved or denied | 10 a minute | signed-in account |
| REST API and MCP requests | 100 units per 10 seconds: a read costs 1, a write 2 | signed-in account (all its tokens and connected apps together); project API key for writes, key and client address for reads; client address without valid credentials |
| Work counted once it is done | 1 more unit per 20 rows an import changed, per 2 strings machine translated, per 256 KB of screenshot | the same allowance as the request |
| OAuth client registrations and authorization requests | 30 a minute | client address |
| Machine translation | 300,000 characters of source text per UTC day | the whole instance |
| D1 rows written by REST API and MCP requests | 200,000 per UTC day for each account, 1,000,000 for the instance | the account a request acts for (a project API key, and collecting a key approved in the browser, act for the project's owner), and the whole instance |

A limited request gets HTTP 429 with code `rate_limited` and a `Retry-After` header (also in `details.retry_after`). The CLI and the `locodeck mcp` bridge wait and retry up to five times, and the dashboard's machine translation waits as well. Reads with a project API key count per visitor, so a key shipped in a web page with the SDK does not run out for everyone at once.

When the day's machine translation characters are used up, `POST /translate` answers 429 `quota_exceeded` until 00:00 UTC. A call that only partly fits translates what fits and lists the other keys in `deferred_keys`, and every result reports `mt_quota` (`limit`, `used`, `resets_at`). Change the cap with `MT_DAILY_CHAR_LIMIT` under `vars` in `wrangler.jsonc`, or set it to `0` to turn machine translation off. The default keeps short UI strings close to the 10,000 neurons Workers AI gives away each day.

D1 bills the rows a write touches, index entries included, so locodeck counts the rows each REST API and MCP request writes (D1's `rows_written`), the background work it starts included, and adds them to the day's total of the account it acts for and to the instance's. A sign-up writes about 7 rows, a new project 8, a new key with its text 12, a new translation 8, a changed one 4 and an unchanged one none. Once a total reaches its budget, requests that create or change something get 429 `quota_exceeded`, with `details.scope` set to `account` or `instance`, until 00:00 UTC. Reading, deleting, signing in and signing out still work, and sign-ups and new browser sign-in requests pause while the instance's budget is used up. A request that starts with budget left runs to the end, so one import of 2,000 new keys can go about 24,000 rows over.

Change the budgets with `ACCOUNT_DAILY_WRITE_LIMIT` and `DAILY_WRITE_LIMIT` under `vars` in `wrangler.jsonc`; `0` makes the instance read-only (503 `read_only`). The defaults keep a month of full days (30 million rows) inside the 50 million rows a month the Workers Paid plan includes. On the Workers Free plan, D1 stops every database of your Cloudflare account for the rest of the day after 100,000 rows written, so set both lower there, for example 10,000 per account and 50,000 for the instance, which leaves room for overruns and for the writes the budget does not count: the OAuth endpoints, the hourly cleanup and last-used times.

The per-minute limits use Workers Rate Limiting bindings, which cost nothing, count separately in each Cloudflare location and are approximate. The time a token or API key was last used is written at most every five minutes, which saves a D1 write on most requests.

What the limits cannot do, and what to set up in the Cloudflare dashboard:

- A request answered with 429 still runs the Worker, and Cloudflare bills it. On the Workers Paid plan, set a spend limit under Billing > Spend limits and add budget alerts.
- D1, R2 and Workers AI have no spend limit of their own. The daily write budget and machine translation cap bound D1 writes and model calls for the whole instance; D1 reads and R2 storage only have the per-request limits, which slow one account or address down but do not stop many of them at once.
- Many new accounts can each use their own write budget until the instance's runs out. [Bot protection at sign-up](#turn-on-bot-protection-at-sign-up) makes creating them in bulk much harder.
- On a custom domain, WAF rate limiting rules stop abusive traffic before it reaches the Worker. A `workers.dev` hostname cannot have them.
- On the Workers Free plan, Workers, D1 and Workers AI stop at their free daily allowances instead of billing more. R2 bills storage past its free tier.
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
# 3. apply migrations to the remote database (without --remote, wrangler applies them locally)
npx wrangler d1 migrations apply locodeck --remote
# 4. ship it
npx wrangler deploy
```

When you upgrade an existing instance, run step 3 again before `npx wrangler deploy`, so new tables and columns (such as the OAuth tables behind the MCP endpoint) exist before the new code needs them.

`wrangler.jsonc` also declares an hourly Cron Trigger, which removes expired OAuth requests, codes and tokens, apps nobody uses and daily usage totals older than 30 days, and three Rate Limiting bindings (`OAUTH_RATE_LIMITER`, `AUTH_RATE_LIMITER`, `API_RATE_LIMITER`) with the allowances in [Rate limits and costs](#rate-limits-and-costs). `wrangler deploy` sets them up. Each binding's `namespace_id` must be unique within your Cloudflare account, so change the numbers if another Worker of yours already uses them. Its `vars` hold the daily limits (`MT_DAILY_CHAR_LIMIT`, `ACCOUNT_DAILY_WRITE_LIMIT`, `DAILY_WRITE_LIMIT`); on the Workers Free plan, lower the write budgets as [Rate limits and costs](#rate-limits-and-costs) describes.

### Turn on bot protection at sign-up

Sign-up can require a [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) check, which makes creating accounts in bulk much harder. It is off until both parts below are set; with only one of them, sign-up stays open without a check.

1. In the Cloudflare dashboard, open Turnstile and add a widget in managed mode for the hostname the dashboard is served on (such as `locodeck.example.workers.dev`). Do not add `localhost` to the widget of a production instance.
2. Put the widget's site key in `wrangler.jsonc` under `vars` as `"TURNSTILE_SITE_KEY"`.
3. Store the secret key with `npx wrangler secret put TURNSTILE_SECRET`, which asks for it, so it never lands in a file or your shell history.
4. Deploy.

The sign-up form (also on the OAuth consent screen) then shows the check, and `POST /v1/auth/signup` needs the widget's token as `turnstile_token`. The server verifies it with Cloudflare and accepts only a token solved for the `signup` action on the instance's own hostname. When the sign-up form is served on other hostnames than the API, list every hostname it is served on in the var `TURNSTILE_HOSTNAMES`, separated by commas; the list replaces the API's own hostname. A missing token gets 400 `validation`, one that fails or expired 403 `captcha_failed`, and when Cloudflare cannot be reached the sign-up fails with 503 `captcha_unavailable` instead of going ahead unchecked. `GET /v1/auth/config` tells a client whether the check is on. Turnstile's test keys answer for the hostname `example.com` without an action, which the server refuses, so try the whole flow with the real keys.

The Worker serves both the API and the dashboard on the same hostname. No build step for the frontend, no servers to babysit, free tier covers small teams.

## Development & testing

```bash
npm install
npm run dev     # wrangler dev --local on :8787
npm test        # 154 tests: real workerd + real local D1 + local R2, plus CLI and MCP end-to-end
```

Tests use their own local state in `.wrangler/test-state` (so the dev database survives), apply migrations fresh, boot the worker on port 8788 and run `node --test` suites covering auth, projects, languages, keys, translations, all five file formats, review transitions, screenshot roundtrips through R2, real webhook delivery with HMAC verification against a local receiver, stats, scoped API keys, namespaces, pagination, error envelopes, and the CLI (`login`/`init`/`pull`/`push`/`keys`/`stats`/`set`/`review`/`shot`/`webhooks`, `--json` modes, exit codes, the served installer). Newer suites drive the MCP endpoint with the official MCP SDK client (Streamable HTTP and the `locodeck mcp` stdio bridge), walk the whole OAuth flow (discovery, registration, PKCE, refresh rotation and reuse detection per sign-in, revocation, rate limits, the scheduled cleanup, client ID metadata documents), check the browser sign-in for the CLI (only the project's owner decides, once, before it expires, and the key is handed out once), and compare every route with the OpenAPI document. The limits suite sends client addresses to exercise the sign-in, API and MCP limits, and sets the daily counters to check the machine translation cap, the write budgets and the CLI's retries; it runs after the others because it fills the instance-wide counters. Two suites need no server: the dashboard's language detection and setup snippets, and the Turnstile check against a stand-in for Cloudflare.

## Agent integration

Designed for AI agents and CI:

- MCP at `/mcp` for chat agents and coding agents (see [MCP server for AI agents](#mcp-server-for-ai-agents)), OpenAPI at `/v1/openapi.json` for code generators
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

To start from an existing repository, open a project that has no keys yet and choose **Show setup prompt** (on the overview, or **Set up with an AI agent** in the empty editor). The prompt holds no key. It walks a coding agent through `install.sh`, `locodeck login --project` (the agent shows you a link and a code, you approve in the browser, and `--wait` saves a `read,write` key for that project on the agent's machine), `locodeck mcp --project`, `locodeck init`, `locodeck languages add` and `locodeck push`. The login, MCP and `init` commands name the instance with `--base-url`, and the commands after `init` follow the link, so a project with the same slug on another instance is never touched. The dashboard watches for the first keys and links to the editor when they arrive.

## Roadmap

- [ ] Runtime JS SDK extras: caching, pluralization, dev hot-reload
- [ ] Project members & roles
- [ ] Android XML / iOS strings formats
- [ ] Branching / versioning of translation sets

## License

MIT
