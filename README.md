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
- [Plans and billing](#plans-and-billing)
- [Teams and seats](#teams-and-seats)
- [Accounts](#accounts)
- [Review workflow](#review-workflow)
- [Webhooks](#webhooks)
- [Deploy your own](#deploy-your-own)
- [Development & testing](#development--testing)
- [Agent integration](#agent-integration)
- [Roadmap](#roadmap)

## Features

- **Projects & languages** — unlimited projects, any number of languages per project, one base language as translation source
- **Keys & namespaces** — dot-style keys (`home.title`), grouped into namespaces, optional descriptions
- **Translation grid** — every shown language side by side with the base language, keyboard editing, filters for what is missing, waiting for a review or done, and for one namespace, marks for each text (translated / machine / reviewed / missing) and its history
- **In-context editing** — tiny JS SDK: your app renders translations live, Alt + click any text to edit it in place
- **Import & export** — nested JSON, flat JSON, CSV, PO, XLIFF, Android `strings.xml`, iOS `.strings` and `.xcstrings`, and Flutter `.arb`; idempotent upserts with per-run counters (`inserted`, `updated`, `unchanged`)
- **Machine translation** — fill missing translations with Workers AI (`m2m100-1.2b`, 100+ languages); optional **auto-MT** fills every base-language edit into all project languages in the background
- **Pluralization** — ICU messages (`{count, plural, one{...} other{...}}`) validated at write time, formatted in the SDK with per-locale plural rules (`Intl.PluralRules`)
- **QA checks** — placeholder mismatch, brace structure, trailing-whitespace and length outliers flagged per key via `GET /qa` or `locodeck qa`
- **Screenshots on keys** — attach UI captures (R2 storage) so translators see context
- **Review workflow** — approve/reject transitions, `state` filter, per-language reviewed counts in stats
- **Webhooks** — HMAC-SHA256 signed POSTs on key/translation/import/translate events, with delivery log and test pings
- **Translation history** — every write is recorded with old/new text and actor
- **Scoped API keys** — project-level keys with `read` / `write` / `translate` scopes for CI and agents
- **Teams** — invite people by email into the projects you own; they work in them as members, with a Team page to manage who works where
- **Accounts** — email and password, a [code by email, Google or GitHub](#signing-in-without-a-password) instead of one, a reset link by email when the password is lost, and deletion that takes everything the account owns with it
- **Zero-build dashboard** — static HTML + vanilla ES modules served from the Worker, no bundler, no framework build step. Light and dark themes, a Connect page (AI agents, CLI, in-context editing, API, tokens and signed-in apps) and a built-in API reference that sends the calls you fill in
- **Public pages** — a landing page, prices, terms and privacy for an instance that is open to everyone, [off until it says who runs it](#show-public-pages)
- **Agent-friendly** — consistent error envelopes, cursor pagination, natural-key addressing (`namespace` + `key` + `language`, no internal IDs needed), `--json` output on every CLI command
- MCP server at `/mcp` with built-in OAuth 2.1: connect claude.ai, ChatGPT, Claude Code, Cursor or VS Code by URL, or run `locodeck mcp` for local agents
- **Set up with an AI agent** — a project without strings offers one prompt to paste into Claude Code, Cursor, Codex or another coding agent: it installs the CLI and the MCP server, links the repository to the project and pushes the translations the repository already has, while the dashboard shows the keys arriving. The prompt holds no key: the agent asks for access to the project, and you approve it in your browser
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

- `worker/` — TypeScript API (Hono), bundled by wrangler's esbuild in milliseconds. `worker/team.ts` holds teams and invites, `worker/login-code.ts`, `worker/identities.ts` and `worker/providers.ts` signing in without a password, `worker/password-reset.ts` and `worker/account.ts` password resets and account deletion, `worker/mcp.ts` is the MCP server, `worker/oauth.ts` the OAuth authorization server, `worker/openapi.ts` the API description, `worker/cli-dist.ts` the CLI installers
- `public/` — dashboard and public pages: hand-written HTML/CSS/JS modules, served as Worker static assets. Colors, shapes and motion are tokens in `public/css/tokens.css`; the one typeface, Google Sans Flex, is served from `public/fonts/` with its license (OFL-1.1)
- `cli/` — dependency-free Node.js CLI (`node cli/bin/locodeck.mjs`)
- `migrations/` — D1 SQL migrations (tracked in `d1_migrations`)
- `test/` — integration tests running against a real local workerd + D1

## Quick start

Live instance: **https://locodeck.dantech.app**

Its old `workers.dev` address keeps answering the CLI, the API and MCP, and sends people who open it to this one.

1. Open the URL, create an account, then a project: its name, the language it is written in (`en`) and the ones it should learn (`vi`, `ja`, …).
2. Drop your base file on **Files**, or type strings by hand on **Strings**.
3. Press **Fill** on a language to machine translate what it lacks, then refine it on **Strings**.

![languages](docs/screenshots/languages.png)

## In-context editing SDK

One script tag, no build step on either side. Mark text with `data-lk`, the SDK swaps in the current translation, and translators edit it right on the running app:

```html
<script src="https://locodeck.dantech.app/sdk/locodeck.js"></script>
<script>
  Locodeck.init({
    baseUrl: "https://locodeck.dantech.app",
    project: "my-app",
    apiKey: "ldk_prj_…",   // read scope to load, write scope to edit
    language: "vi",
  });
  await Locodeck.load();
</script>

<span data-lk="demo.tagline">Never miss your bus again.</span>
```

The key is visible to anyone who opens the page. On public sites use a key with only the `read` scope; enable in-context editing (write-scoped key) only on pages limited to translators — staging environments, password-protected previews, or local development.

Hold **Alt** — every translatable element lights up — and click one to open the editor. **Save** or Enter writes straight to the project and re-renders; Shift + Enter starts a new line. Try it on the bundled page at `/demo.html`: its texts are the keys `demo.title`, `demo.tagline`, `demo.departures`, `demo.departure_line`, `demo.cta` and `demo.nav.home`, `.routes`, `.settings`, so it edits a project that has them.

![in-context editing](docs/screenshots/in-context-editing.png)

## CLI

Zero dependencies, Node.js 18+. Every command supports `--json` and never prompts interactively.

Install it from the instance you use. The downloaded copy talks to that instance by default:

```bash
# macOS, Linux, WSL: installs to ~/.local/bin/locodeck (set LOCODECK_INSTALL_DIR to change)
curl -fsSL https://locodeck.dantech.app/install.sh | sh
```

```powershell
# Windows PowerShell: installs to ~\.locodeck\bin and adds it to your PATH
irm https://locodeck.dantech.app/install.ps1 | iex
```

From a checkout of this repository, `node cli/bin/locodeck.mjs` runs the same CLI.

A copy installed from an address that the instance had before keeps working. To move to the new address, install it again, run `locodeck logout`, log in, and run `locodeck init --project <slug> --base-url https://locodeck.dantech.app` in each linked folder. In CI, set `LOCODECK_BASE_URL` to the new address.

```bash
# authenticate (user PAT)
locodeck login --email you@example.com --password '…'
# or without a password, with the 6 digits this sends to your address
locodeck login --email you@example.com
locodeck login --code 123456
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
# one file in another format than the linked one: its extension tells (.po, .csv, .xlf, .arb and so on), or --format
locodeck push --file po/vi.po --lang vi
# write only the texts that the project lacks, and keep every translation it has
locodeck push --missing
# delete the keys that the base language's file no longer has: look first, then do it
locodeck push --prune --dry-run
locodeck push --prune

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

Credentials, most specific first: `--api-key` or `LOCODECK_API_KEY`, then `--token`, then a project key saved with `login --api-key` or `login --project` (used only for its own project on its own instance), then the saved login. `projects` and `settings` act for your account, so they use the saved login even where a project key is saved. `logout` revokes the login and forgets saved project keys. When the instance does not confirm the revoke (an error, a redirect or no answer), the login is still removed from the machine, and `logout` prints a warning (`revoked: false` and `warning` with `--json`) so you can revoke it in the dashboard, under Connect, Tokens.

A credential goes only to the instance it belongs to. A key or token given with `--api-key`, `LOCODECK_API_KEY` or `--token` goes to `--base-url` or `LOCODECK_BASE_URL` when one is set. Otherwise it goes to the instance that this copy of the CLI comes from, the saved login and the linked project all point to; when they point to different instances, the CLI exits with code 2 (`base_url_required`) instead of guessing. With both `LOCODECK_API_KEY` and `LOCODECK_BASE_URL` set, the key belongs to that instance: a `--base-url` naming another one exits with code 2 (`base_url_required`) instead of sending the key there, which also keeps an MCP server that inherits your shell's environment from handing it to another instance. The same slug can name different projects on different instances, so when keys for a project are saved for more than one instance, a command needs `--base-url`, `LOCODECK_BASE_URL` or a linked repository to pick one, and otherwise exits with code 2 (`base_url_required`) too.

The CLI talks to an instance over HTTPS, or over plain HTTP only on the same machine (`localhost`, `127.0.0.1` or `[::1]`, such as a local `wrangler dev`), so passwords, tokens, keys and sign-in codes never cross a network unencrypted. Any other `http://` instance, from `--base-url`, `LOCODECK_BASE_URL`, a link or a saved login, exits with code 2 (`insecure_base_url`) before anything is sent. The CLI follows no redirect either, since one could lead a request and its body, such as a password, to another host or to plain HTTP: a redirect ends the command with code 2 (`redirected`) and names where it pointed, without the query string.

`login --project <slug>` without a credential asks for access to that one project, so no key has to be copied anywhere. It prints a link to `<instance>/device` with a code of 8 letters, such as `BCDF-GHJK`. The project's owner, or one of its members, opens the link, signs in if needed, checks that the page shows the same code, and approves. `login --project <slug> --wait` then saves a new project API key with the `read` and `write` scopes, named after the machine, in `~/.locodeck/config.json`, and never prints it, also not with `--json`. A request lasts 15 minutes: running either command again continues it, and a denied or expired one exits with code 1 (`access_denied` or `expired`). The instance decides whether a request is over, so an approval in its last minutes still reaches a command run after the 15 minutes. When a key for the project that may read and write is already saved, the command asks nobody; one with fewer scopes, such as a read-only key saved for `pull`, is replaced by the approved key. An approved key may not run machine translation, so a saved key that may translate but not both read and write is kept, and the command exits with code 2 (`replace_required`): add `--replace` to replace it anyway, or create a key with the `read`, `write` and `translate` scopes in the dashboard and save it with `login --api-key`. The owner or a member can revoke the key in the project's settings, under API keys, like any other.

`push` overwrites texts that differ from the files. Three switches change that, and all of them need an instance with version 0.3.0 or newer, which the CLI checks before it sends anything:

- `--missing` writes only texts that are missing or empty in the project, in the base language too. A translation someone saves while the push runs is kept as well.
- `--prune` compares one namespace with the file of the base language, which has to be part of the push. Once all files are in, it deletes the keys that file does not have, with their translations, history and screenshots. This cannot be undone. Keys that only another language's file has are not created. When more than half of the keys would go, nothing is written and the command exits with code 1 (`prune_needs_force`) unless you add `--force`; a base file without strings always stops it.
- `--dry-run` prints what the same command would do, with the name of every key it would delete, and changes nothing.

Exit codes: `0` ok, `1` error (error envelope on stderr/stdout), `2` usage.

### Android, iOS and Flutter

`push` and `pull` work on the files an app already has:

```bash
# in the folder of the app, once
locodeck init --project my-app --format android-xml
locodeck push
locodeck pull
```

| `--format` | Files | Folder, unless `--dir` names another |
|---|---|---|
| `android-xml` | `values/strings.xml` is the base language, `values-vi/strings.xml`, `values-pt-rBR/strings.xml` and so on are the others | `app/src/main/res` |
| `ios-strings` | `vi.lproj/Localizable.strings` | the current one |
| `xcstrings` | `Localizable.xcstrings`, one file for every language | the current one |
| `arb` | `app_vi.arb`; a new language follows the names that are there | `lib/l10n` |

- `pull` changes only the translations that differ. Comments, order and spacing stay, and so does every string of the base language, because the code asks for them. A translation is removed from its file when its string is gone from both the base language's file and the project, or when the project has the string without that translation. One the project could not take stays.
- Plurals become one ICU message in locodeck, such as `{count, plural, one {%d file} other {%d files}}`, and plurals of the app again on the way out.
- Placeholders such as `%1$s`, `%@` and `%lld` stay as they are, and the QA checks compare them.
- What one side has no place for is left out, printed with the reason and listed in `left_out` with `--json`: texts that differ by device or product, for example.
- `values` is read as the project's base language. If `values-vi` holds that one too, `push` and `pull` stop: make the language of `values` the base first, with `locodeck languages add en --base`.
- Another file goes by its name: `locodeck push --file ios/vi.lproj/InfoPlist.strings --lang vi --namespace infoplist`, and `pull` with the same options brings it back.

These formats need an instance with version 0.3.0 or newer.

Example `stats` output:

```
tag  translated  total_keys  percent  reviewed  machine
---  ----------  ----------  -------  --------  -------
en   5           5           100      0         0
vi   5           5           100      0         5
```

### Sync a repository with GitHub Actions

This workflow brings the strings of a repository to locodeck when they change on `main`, and brings translations back every weekday as a pull request. It is one file, with no app to install:

```yaml
# .github/workflows/translations.yml
name: Translations

on:
  push:
    branches: [main]
    paths: ["locales/**"]
  schedule:
    - cron: "23 5 * * 1-5"
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write

# one run at a time
concurrency: translations

env:
  LOCODECK_BASE_URL: https://locodeck.dantech.app
  LOCODECK_PROJECT: my-app
  LOCODECK_API_KEY: ${{ secrets.LOCODECK_API_KEY }}

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          # the newest files, also when an old run is started again
          ref: main

      - name: Install the CLI
        run: |
          curl -fsSL "$LOCODECK_BASE_URL/install.sh" | sh
          echo "$HOME/.local/bin" >> "$GITHUB_PATH"

      - name: Sync
        run: |
          locodeck push --file locales/en.json
          locodeck push --missing --prune
          locodeck pull

      - name: Open a pull request
        env:
          GH_TOKEN: ${{ github.token }}
        run: |
          git add locales
          if git diff --cached --quiet; then exit 0; fi
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git commit --message "Update translations"
          git push --force origin HEAD:refs/heads/locodeck-translations
          if [ -z "$(gh pr list --head locodeck-translations --state open --json number --jq '.[].number')" ]; then
            gh pr create --base main --head locodeck-translations --title "Update translations" --body "Translations from locodeck."
          fi
```

To set it up:

1. Create an API key with the `read` and `write` scopes in the project's settings, and add it to the repository as the secret `LOCODECK_API_KEY` (Settings, Secrets and variables, Actions).
2. In the repository's Settings, Actions, General, under Workflow permissions, turn on "Allow GitHub Actions to create and approve pull requests".
3. Save the file with your instance's address, your project, and your branch and folder where they differ. Start it once from the Actions tab.

Each side decides one thing, so nobody's work is lost:

- English texts come from the repository. If you edit English in locodeck instead, leave out the first `push`: texts that are there then stay as they are in locodeck, and new ones still come in.
- Translations come from locodeck. One that locodeck lacks is taken from the repository; one that it has stays, and the pull request brings it to the files.
- Keys come from the English file on `main`. Any other key is deleted from locodeck, also one added in the dashboard or pushed from a branch that is not merged yet. Leave out `--prune` if you work that way.

For [a phone app](#android-ios-and-flutter), write `locodeck push --lang en` instead of the first `push`, add `--format` to `push` and `pull` unless a `.locodeck.json` in the repository names it, and put your files' folder in `paths` and `git add`.

The first pull request also sorts the keys in JSON files by name, as `pull` writes them. GitHub holds back the workflows of a pull request that another workflow opened until someone selects "Approve workflows to run" on it.

## MCP server for AI agents

Every instance is a remote MCP server at `https://<instance>/mcp` (Streamable HTTP, protocol versions 2025-11-25 back to 2024-11-05). Agents read and write translations through 15 tools that run the same code as the REST API, so permissions, validation, history and webhooks behave the same.

Connect with OAuth: give the client the URL and approve the request on the locodeck consent screen. The client registers itself (dynamic client registration or a client ID metadata document), and you choose nothing but the account to sign in with.

- claude.ai or Claude Desktop: add a custom connector with the URL `https://locodeck.dantech.app/mcp`.
- ChatGPT: create a connector in developer mode with the same URL.
- Claude Code: `claude mcp add --transport http locodeck https://locodeck.dantech.app/mcp`, then run `/mcp` to sign in.
- Cursor (`~/.cursor/mcp.json`): `{ "mcpServers": { "locodeck": { "url": "https://locodeck.dantech.app/mcp" } } }`
- VS Code (`.vscode/mcp.json`): `{ "servers": { "locodeck": { "type": "http", "url": "https://locodeck.dantech.app/mcp" } } }`

Or connect with a static token: send `Authorization: Bearer <token>` with a personal access token (`ldk_pat_…`, full access) or a project API key (`ldk_prj_…`, one project, limited to its scopes). With a project key the `project` argument is optional.

```bash
claude mcp add --transport http locodeck https://locodeck.dantech.app/mcp \
  --header "Authorization: Bearer ldk_prj_…"
```

Local agents that start MCP servers as commands can use the CLI as a stdio bridge. It forwards to `/mcp` of the configured instance with `LOCODECK_API_KEY`, the project key saved for `--project`, or your saved login. With a saved key the configuration holds no secret, and `--base-url` keeps it on the instance the key belongs to: `claude mcp add locodeck -- locodeck mcp --project my-app --base-url https://locodeck.dantech.app`.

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
| `import_translations`, `export_translations` | write, read | files in every [format](#file-formats); an export can go into the file a phone app has |
| `run_qa`, `get_translation_history` | read | QA issues per language, change history per translation |
| `machine_translate` | translate | fill a language from the base language with Workers AI |
| `create_project`, `update_project` | write | user tokens and OAuth only |

OAuth scopes are the API key scopes: `read`, `write` and `translate`. A client sees only the tools its scopes allow, and turning on automatic machine translation (`update_project` with `auto_mt`) needs `translate`. Access tokens last one hour and work only on `/mcp`. Refresh tokens rotate; presenting a spent one again signs out that sign-in only, so the same app on your other devices stays connected. A malformed authorization request is reported on locodeck's own page and never sent back to the app before you decide. Translation history records an app's edits under the app's name, apart from your own. The dashboard's Connect page lists them under Signed in, and disconnecting one revokes its tokens on every device at once.

## REST API

Base URL `/v1`. Auth: `Authorization: Bearer <token>` where token is a user PAT (`ldk_pat_…`, from signup/login) or project API key (`ldk_prj_…`).

Errors are always `{ "error": { "code", "message", "details?" } }` with proper HTTP status. List endpoints use cursor pagination: `limit` + `cursor` → `next_cursor`.

The full reference is the OpenAPI 3.1 document at `GET /v1/openapi.json` (no auth; import it into Postman, Insomnia or a client generator). The dashboard renders it as a page where each address is a form to fill in and send (Connect, then API, or `#/api`). A test fails when a route and the document disagree.

### Auth

| Method | Path | Description |
|---|---|---|
| GET | `/v1/auth/config` | instance settings: `{turnstile_site_key, billing, password_reset, email_code, providers, site}`; the site key is null unless [bot protection](#turn-on-bot-protection-at-sign-up) is on, `billing` is true when [plans and billing](#plans-and-billing) are on, `password_reset` when the instance [can email a reset link](#turn-on-password-reset-by-email), `email_code` when it can email a login code, `providers` lists where to start [with Google and GitHub](#turn-on-google-and-github), `[{id, name, authorize_url}]`, and `site` says who runs the instance, `{operator, contact, country}`, null unless it [shows public pages](#show-public-pages) |
| POST | `/v1/auth/signup` | `{email, password, name?, turnstile_token?}` → `{user, token}` |
| POST | `/v1/auth/login` | `{email, password}` → `{user, token}` |
| POST | `/v1/auth/code` | `{email, signup?, name?, turnstile_token?}` → emails a [6-digit code](#signing-in-without-a-password) and answers `{request, expires_in}`, the same whether an account has the address or not |
| POST | `/v1/auth/code/verify` | `{request, code, other_access?}` → `{user, token, created}`; 403 `wrong_code` with the tries left, 410 `expired`, and 409 `confirm_access` when the person has to say whether the other ways into the account are theirs (`keep` or `end`) |
| GET | `/v1/auth/providers/:provider/callback` | where Google (`google`) and GitHub (`github`) send the browser; passes their answer on to the dashboard |
| POST | `/v1/auth/providers/:provider` | `{code, code_verifier}` → `{user, token, created}`; 409 `account_exists` when the address has an account the provider is not connected to |
| GET | `/v1/auth/methods` | the ways into the signed-in account: `{email, password, email_code, providers}` |
| POST/DELETE | `/v1/auth/methods/:provider` | connect Google or GitHub with `{code, code_verifier}`, which takes a sign-in from the last 15 minutes (403 `sign_in_again`), or disconnect it; 409 `last_method` for the only way in |
| POST | `/v1/auth/logout` | revoke current token |
| POST | `/v1/auth/password/forgot` | `{email}` → emails a link to [choose a new password](#resetting-a-password); the answer is `{ok: true}` whether an account has the address or not |
| POST | `/v1/auth/password/reset` | `{token, password}` with the token of that link → `{user, token}`; ends every other sign-in of the account; 410 `expired` for an old or used link |
| GET | `/v1/me` | current user |
| DELETE | `/v1/me` | `{password}`, `{request, code}` of a login code, or, in an account without a password, `{provider, code, code_verifier}` → [deletes the account](#deleting-an-account) and everything it owns, at once; 403 for a wrong one, 502 when Polar cannot end the subscription (nothing is deleted) |
| GET/POST/DELETE | `/v1/auth/tokens[/:id]` | manage extra PATs |
| POST | `/v1/auth/device` | `{project, client_name?}` → start a sign-in that the project's owner or a member approves in the browser (no auth): `{device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval}` |
| POST | `/v1/auth/device/token` | `{device_code}` → 202 while pending, 200 with a new project API key once approved (handed out once), 403 `access_denied` when denied or when the member who approved it has no access now (no key is made), 410 `expired` |
| GET | `/v1/auth/device/:code` | a sign-in request, for the approval page (signed-in users) |
| POST | `/v1/auth/device/:code/approve`, `/deny` | decide it; the owner of the project it names and the project's active members can |
| GET | `/v1/oauth/requests/:id` | pending OAuth consent request (used by the consent screen) |
| POST | `/v1/oauth/requests/:id/approve`, `/deny` | decide it, `{ redirect_to }` |
| GET/DELETE | `/v1/oauth/grants[/:id]` | list / disconnect connected apps |

OAuth protocol endpoints live outside `/v1`: `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/authorize`, `/oauth/token` and `/oauth/revoke`. So does `GET /device`, the short link the CLI prints, which opens the dashboard's approval page.

### Projects

| Method | Path | Description |
|---|---|---|
| GET | `/v1/projects` | list owned projects and the projects the user works in as a member: each with `role` (`owner` or `member`), `owner: {id, name}` and `suspended` |
| POST | `/v1/projects` | `{name, slug?, base_language?}` |
| GET/PATCH/DELETE | `/v1/projects/:slug` | read (with `access.scopes`: what the credential that asks may do in the project, the caller's `role` and `owner: {name}`) / rename (owner only), `auto_mt` toggle / delete (owner only, cascade) |
| GET/POST | `/v1/projects/:slug/api-keys` | list / create `{name, scopes}` (key shown once); the owner and members manage the same keys; each lists `created_by` and `paused` |
| DELETE | `/v1/projects/:slug/api-keys/:id` | revoke |

### Teams

These routes serve [teams and seats](#teams-and-seats). Changing a team or answering an invite needs a signed-in session (a personal token, not a project API key or a connected app).

| Method | Path | Description |
|---|---|---|
| GET | `/v1/team` | the caller's team: `{seats: {allowed, used, enforced}, members, invites}`, members in seat order with `suspended` and their projects |
| POST | `/v1/team/invites` | `{email, projects: [slug]}` → 201 invite with its `url`, the link to send, whose secret accepting needs; 402 `plan_limit` (`limit: "seats"`) without a free seat, 409 for your own address, someone already on the team or a pending invite to the address |
| PATCH/DELETE | `/v1/team/invites/:id` | replace the invite's `projects` / cancel it |
| PATCH/DELETE | `/v1/team/members/:userId` | `{projects?, keep?: true}`: replace their projects (an empty list keeps their seat), keep them active ahead of others / remove them from the team and all your projects |
| GET | `/v1/invites` | the pending invites to the caller's email address, without their links |
| POST | `/v1/invites/:id/accept`, `/decline` | answer an invite: accept with `{token}`, the `t` parameter of the invite link (403 without it) → `{projects}` / decline → `{ok: true}` |
| GET | `/v1/projects/:slug/members` | the project's people, owner first, with `role` and `suspended`; emails only for the owner |
| PUT/DELETE | `/v1/projects/:slug/members/:userId` | add someone on your team to the project (owner only, no new seat) / remove a member, or leave when it is yourself |

### Languages, keys, translations

| Method | Path | Description |
|---|---|---|
| GET/POST | `/v1/projects/:slug/languages` | list / add `{tag, name?}` |
| PATCH/DELETE | `/v1/projects/:slug/languages/:tag` | rename, `is_base`, delete (base protected) |
| GET/POST | `/v1/projects/:slug/keys` | list (`namespace`, `q`, cursor) / create |
| PATCH/DELETE | `/v1/projects/:slug/keys/:key?namespace=` | rename/move/delete |
| DELETE | `/v1/projects/:slug/keys` | `{keys, namespace?}` → deletes up to 500 named keys in one transaction; names that are no keys are passed over |
| GET | `/v1/projects/:slug/translations?language=` | grid rows incl. `base_text`; `missing=1`, `state=`, `q`, cursor |
| GET | `/v1/projects/:slug/translations/matrix?languages=en,vi,ja` | multi-language rows: one entry per key with per-language `{text, state, mt}` objects (max 10 tags); filters apply across all selected languages, and `search=` finds a text in the key name, the base text or any of them |
| PUT | `/v1/projects/:slug/translations` | upsert `{namespace, key, language, text, state?}` |
| PUT | `/v1/projects/:slug/translations/batch` | upsert `{items: [{key, language, text, namespace?}]}`: up to 500 items in up to 10 languages and namespaces, all or nothing; missing keys are created → `{results, auto_mt}` |
| POST | `/v1/projects/:slug/translations/review` | `{key, language, action: approve\|reject}` → state transition |
| GET | `/v1/projects/:slug/translations/history` | audit trail per key+language: texts, time, and the person, app, key or machine behind each change |
| GET | `/v1/projects/:slug/qa?language=` | QA issues per key: placeholder/brace/trailing-space/length vs base; `missing=0` leaves out untranslated keys, paginated with `next_cursor` |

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
| GET/POST | `/v1/projects/:slug/webhooks` | list / create `{url, events[]}` (the url is stored normalized, as `new URL(url).href`; secret shown once); each lists `paused`, and `created_by` for personal credentials (a project API key gets no names). A project API key needs `read` and `write`, for listing too: a webhook's url can be a credential in itself |
| PATCH/DELETE | `/v1/projects/:slug/webhooks/:id` | update url/events/active, each optional (a url other than the stored one once normalized makes the caller its `created_by`) / remove |
| POST | `/v1/projects/:slug/webhooks/:id/test` | send a test ping (409 while the webhook is paused) |
| GET | `/v1/projects/:slug/webhooks/:id/deliveries` | recent delivery outcomes (a project API key needs `read` and `write`) |

### Import / export / stats / machine translation

| Method | Path | Description |
|---|---|---|
| POST | `/v1/projects/:slug/import` | `{language, format, data, namespace?, only_missing?, create_keys?, dry_run?}` → counters. `only_missing` keeps every text that is there, `create_keys: false` passes over unknown keys, `dry_run` writes nothing and names the keys only one side has. The formats of phone apps add `left_out: [{key, language, reason}]` |
| GET | `/v1/projects/:slug/export` | `language`, `format`, `namespace`, `download=1` |
| POST | `/v1/projects/:slug/export` | `{format, language?, namespace?, data?}` → `{data, total_entries, left_out}`, for the formats of phone apps: `data` is the file the app has, and only the translations that differ change in it. `xcstrings` without a `language` takes every language. Needs `read` alone |
| GET | `/v1/projects/:slug/stats` | per-language completion matrix; `namespace` for one namespace |
| POST | `/v1/projects/:slug/translate` | `{language, namespace?, keys?, limit?}` machine-fill missing |

Import is capped at 2000 entries per request — split bigger files and import in chunks.

### Billing

These routes serve [plans and billing](#plans-and-billing). On an instance without billing, they answer `{ "enabled": false }` or 404 `billing_disabled`. Checkout and the portal need a signed-in session (a personal token, not a project API key or a connected app).

| Method | Path | Description |
|---|---|---|
| GET | `/v1/billing/plans` | plans with their prices, seat prices (`seat_price`, Plus and Pro) and limits, and the credit packs (no auth): `{enabled, plans, credit_packs}`, amounts in cents; `yearly: {price, seat_price}` is what a plan costs by the year, null when it is sold by the month only |
| GET | `/v1/billing` | the signed-in account's plan and how it is paid (`plan.interval`: `month` or `year`), limits, words used, AI credits, subscription (`plan` and `interval` from its next renewal, `current_period_end`) and `seats: {allowed, used, purchased, for_sale}`, and whether the customer portal opens for it (`portal`: it has a subscription or bought a credit pack) |
| POST | `/v1/billing/seats` | `{seats, expected?, plan?, interval?}`: the member seats of a Plus or Pro subscription, 0 to 1,000, at least the seats in use, starting from the subscription as Polar has it now → `{seats: {allowed, used, purchased}}`; `expected` is the member seats the change was confirmed from, `plan` and `interval` what it was priced on, and when Polar has something else now the answer is 409 with that in `details` and nothing is billed |
| POST | `/v1/billing/checkout` | `{product: "plus" \| "pro" \| <credit pack product ID>, interval?: "month" \| "year", expected?: "checkout" \| "now" \| "next_period" \| "keep", seats?}` → `{url}` of a Polar checkout; with an active subscription, Plus and Pro switch it instead → `{changed: true, effective: "now" \| "next_period" \| "keep"}`, where `keep` means that the plan the account has was chosen and the switch that waited is called off; without `interval` a plan is paid the way the account pays now, or by the month; `expected` is what the user was told it does and `seats` the member seats a switch billed now was priced for, and when it would do something else by now the answer is 409 and nothing is changed or billed; a credit pack takes `product` alone |
| POST | `/v1/billing/portal` | → `{url}` of the Polar customer portal |
| POST | `/v1/billing/webhook` | Polar's webhook deliveries, signed with `POLAR_WEBHOOK_SECRET`; a bad or stale signature gets 401, and a delivery received again changes nothing |

## File formats

| Format | Import | Export | Notes |
|---|---|---|---|
| `json` | yes | yes | nested objects flattened to dot keys |
| `flat-json` | yes | yes | `{"home.title": "…"}` |
| `csv` | yes | yes | `key,text` header, RFC-4180 quoting |
| `po` | yes | yes | minimal `msgid`/`msgstr` catalog; `msgctxt` is ignored, and plural entries (`msgid_plural`) are refused: write them as ICU plural messages and import those as JSON |
| `xliff` | yes | yes | XLIFF 1.2 `trans-unit` with base-language `<source>` |
| `android-xml` | yes | yes | `strings.xml` with `string`, `plurals` and `string-array` (items are the keys `name[0]`, `name[1]`); `translatable="false"` is passed over |
| `ios-strings` | yes | yes | `.strings`, without `.stringsdict` |
| `xcstrings` | yes | yes | Xcode String Catalog: an import reads one `language` of it, an export writes one or all |
| `arb` | yes | yes | Flutter's `gen-l10n` files; `@key` metadata stays in your file |

How the last four treat plurals and what they leave out: [Android, iOS and Flutter](#android-ios-and-flutter).

## Machine translation

`POST /translate` walks keys whose target translation is missing and fills them from the base language using `@cf/meta/m2m100-1.2b`. Responses include `translated`, `failed_keys`, `deferred_keys`, `remaining_missing` and `mt_quota`; safe to call repeatedly (or with `limit` up to 100) until `remaining_missing` is 0. Machine-produced rows are flagged `mt=1` and shown as `machine` in the dashboard. The instance caps the characters sent to the model each day: see [Rate limits and costs](#rate-limits-and-costs).

## Rate limits and costs

Cloudflare bills the requests a Worker answers, the D1 rows it writes and the Workers AI inference it runs, so locodeck limits what one client can make an instance spend. The limits apply to requests that come through Cloudflare, which carry the client's address; `wrangler dev` sees no such address and limits nothing. [Plans](#plans-and-billing) are separate from these guards: an instance that sells plans keeps every limit on this page as well.

| What | Allowance | Counted per |
|---|---|---|
| Sign-in attempts of every kind, failed ones included, together with setting a new password and deleting an account | 10 a minute | client address |
| Sign-ups | 5 a minute | client address |
| Login codes asked for | 5 a minute, and 20 in 24 hours | client address |
| Login codes asked for | 1 every 30 seconds and 10 in 24 hours; 30 in 24 hours from all client addresses together | email address, with an account or without |
| Login codes sent | 200 in 24 hours, half of them at most for sign-ups; past that, asking answers 429 `quota_exceeded` and the Worker logs it | the whole instance |
| Password reset links asked for | 5 a minute | client address |
| Password reset links sent | 1 every 2 minutes and 5 in 24 hours; more requests get the usual answer and send nothing | account |
| Password reset links sent | 100 in 24 hours; past that too, requests get the usual answer and send nothing, and the Worker logs it | the whole instance |
| Sign-in requests approved in the browser (`login --project`) | 5 a minute | client address |
| Sign-in codes looked up, approved or denied | 10 a minute | signed-in account |
| REST API and MCP requests | 100 units per 10 seconds: a read costs 1, a write 2 | signed-in account (all its tokens and connected apps together, also in projects of an owner whose team it is on); project API key for writes, key and client address for reads; client address without valid credentials |
| Work counted once it is done | 1 more unit per 20 rows an import changed, per 5 keys deleted in one request, per 2 strings machine translated, per 256 KB of screenshot | the same allowance as the request |
| OAuth client registrations and authorization requests | 30 a minute | client address |
| Machine translation | 300,000 characters of source text per UTC day | the whole instance |
| D1 rows written by REST API and MCP requests | 200,000 per UTC day for each account, 1,000,000 for the instance | the account a request acts for (each person's own, a member's in the owner's projects too; a project API key, and collecting a key approved in the browser, act for the project's owner), and the whole instance |

A limited request gets HTTP 429 with code `rate_limited` and a `Retry-After` header (also in `details.retry_after`). The CLI and the `locodeck mcp` bridge wait and retry up to five times, and the dashboard's machine translation waits as well. Reads with a project API key count per visitor, so a key shipped in a web page with the SDK does not run out for everyone at once.

When the day's machine translation characters are used up, `POST /translate` answers 429 `quota_exceeded` until 00:00 UTC. A call that only partly fits translates what fits and lists the other keys in `deferred_keys`, and every result reports `mt_quota` (`limit`, `used`, `resets_at`). Change the cap with `MT_DAILY_CHAR_LIMIT` under `vars` in `wrangler.jsonc`, or set it to `0` to turn machine translation off. The default keeps short UI strings close to the 10,000 neurons Workers AI gives away each day.

D1 bills the rows a write touches, index entries included, so locodeck counts the rows each REST API and MCP request writes (D1's `rows_written`), the background work it starts included, and adds them to the day's total of the account it acts for and to the instance's. A sign-up writes about 7 rows, a new project 8, a new key with its text 12, a new translation 8, a changed one 4 and an unchanged one none. Once a total reaches its budget, requests that create or change something get 429 `quota_exceeded`, with `details.scope` set to `account` or `instance`, until 00:00 UTC. Reading, deleting, signing in and signing out still work, and sign-ups and new browser sign-in requests pause while the instance's budget is used up. A request that starts with budget left runs to the end, so one import of 2,000 new keys can go about 24,000 rows over.

Change the budgets with `ACCOUNT_DAILY_WRITE_LIMIT` and `DAILY_WRITE_LIMIT` under `vars` in `wrangler.jsonc`; `0` makes the instance read-only (503 `read_only`). The defaults keep a month of full days (30 million rows) inside the 50 million rows a month the Workers Paid plan includes. On the Workers Free plan, D1 stops every database of your Cloudflare account for the rest of the day after 100,000 rows written, so set both lower there, for example 10,000 per account and 50,000 for the instance, which leaves room for overruns and for the writes the budget does not count: the OAuth endpoints, the hourly cleanup and last-used times. With [plans](#plans-and-billing) on, the hourly cron also writes the word counts of translations stored without one and corrects account totals; with plans off it writes nothing for them.

The per-minute limits use Workers Rate Limiting bindings, which cost nothing, count separately in each Cloudflare location and are approximate. The time a token or API key was last used is written at most every five minutes, which saves a D1 write on most requests.

What the limits cannot do, and what to set up in the Cloudflare dashboard:

- A request answered with 429 still runs the Worker, and Cloudflare bills it. On the Workers Paid plan, set a spend limit under Billing > Spend limits and add budget alerts.
- D1, R2 and Workers AI have no spend limit of their own. The daily write budget and machine translation cap bound D1 writes and model calls for the whole instance; D1 reads and R2 storage only have the per-request limits, which slow one account or address down but do not stop many of them at once.
- Many new accounts can each use their own write budget until the instance's runs out. [Bot protection at sign-up](#turn-on-bot-protection-at-sign-up) makes creating them in bulk much harder.
- On a custom domain, WAF rate limiting rules stop abusive traffic before it reaches the Worker. A `workers.dev` hostname cannot have them.
- On the Workers Free plan, Workers, D1 and Workers AI stop at their free daily allowances instead of billing more. R2 bills storage past its free tier.

## Plans and billing

An instance that sells locodeck as a service can limit each account by a plan, with payments through [Polar](https://polar.sh) as the merchant of record. Plans are off unless the instance configures Polar, as [Turn on plans and billing with Polar](#turn-on-plans-and-billing-with-polar) describes. A self-hosted instance without that configuration has no plan limits and no Plan page.

| | Free | Plus | Pro |
|---|---|---|---|
| Price | $0 | $9 a month or $75.60 a year | $29 a month or $243.60 a year |
| Words stored | 20,000 | 100,000 | Unlimited |
| AI credits a month | 100 | 1,000 | 10,000 |
| API keys per project | 1 | 5 | Unlimited |
| Seats for people you invite | None | $9 a person a month or $75.60 a year | $9 a person a month or $75.60 a year |

Every plan has every feature; plans differ only in the figures above. Paying by the year costs 30% less than twelve months of the same plan, whose AI credits still come every month. Credit packs add AI credits on any plan: 5,000 credits for $5, 25,000 for $20 and 100,000 for $60. The prices the dashboard shows come from the Polar products, read again at most every 10 minutes, so a price change needs only Polar; the limits are `PLANS` in `worker/plans.ts`. The dashboard's Plan page has the account's plan, what it uses, plan changes, seats and the credit packs, and visitors see the prices on a public page, `#/pricing`.

A plan belongs to the account that owns a project: whoever writes to the project, the owner, a member of the owner's team, a project API key or a connected app, uses the owner's words and credits. A request that needs more than the plan allows gets HTTP 402 with code `plan_limit` and changes nothing; machine translation instead does what the credits allow, as [AI credits](#ai-credits) describes. The error's `details` hold `limit` (`words`, `credits`, `api_keys` or `seats`), `plan`, `used`, `allowed` (null is unlimited), `needed` and `upgrade_url`, the dashboard's Plan page. The dashboard shows the message with an Upgrade button, and the REST API, the MCP tools and the CLI get the same error.

### How words are counted

The words of an account are those of every stored translation in every project it owns: the base language and every target language, machine output included. Each text is counted with its language's word boundaries (`Intl.Segmenter`), so Japanese, Chinese and Thai count dictionary words, and punctuation and spaces count nothing. ICU messages count as written: `Hello {name}` is 2 words, and `{count, plural, one {# item} other {# items}}` is 6. Deleting a key, a language or a project frees its words, and so does shortening or clearing a text.

Words are counted only while billing is on; an instance without plans counts nothing. Translations stored without a count, before migration `0009_account_plans.sql` or while billing was off, are counted by the hourly cron once billing is on, as [Turn on plans and billing with Polar](#turn-on-plans-and-billing-with-polar) describes. Until then they are not part of the account's words: changing one adds all the words of its new text, and deleting it frees none. At the limit, changing one is still refused only when its new text has more words than the old one.

### At the words limit

A write is refused only when it makes the texts it changes longer in words, counted together, and would take the account over its words. It is then refused whole with 402 `plan_limit`: nothing of a batch, an import or a machine translation run is stored. Shortening, clearing or rewriting a text with as many words, and changing only a translation's state, always pass, whatever the account's total; so do reading, exporting and deleting, and data is never deleted. The limit holds exactly, also for requests sent at the same time: the account's total moves in the same transaction as the write, and a write that lengthens its texts and would take the total past the limit is aborted there and stores nothing.

### AI credits

One AI credit is one source word machine translated into one language: a base text of 5 words costs 5 credits for each language it is translated into. The plan's credits renew every month and do not roll over. Free's months are UTC calendar months. Those of Plus and Pro are counted from the day the period paid for in Polar started: a plan paid by the month has that period as its month, and one paid by the year gets the next month's credits with the first request after a month ends, for as long as the year runs. Purchased credits, from credit packs, never expire and are spent after the plan's. A refunded credit pack takes its credits back, down to 0 at most.

`POST /translate` translates the strings that fit both the owner's credits and the instance's [daily character cap](#rate-limits-and-costs), which still applies, and lists the others in `deferred_keys`. When strings fit today's characters but none fits the credits, it answers 402 `plan_limit`. The credits of strings that fail, come back empty or cannot be stored go back. Every result reports the owner's balance after the call in `credits`: `plan` (what is left of the plan's credits this month, null when they are unlimited), `purchased` and `period_end`, when the plan's credits renew. On an instance without plans, `credits` is null.

Automatic machine translation (auto-MT) takes the credits for each language before it calls the model, and stops quietly when the credits or the words run out: the remaining languages stay missing like any untranslated string.

### API keys per project

The limit is checked when a key is created: in the dashboard, with `POST /api-keys`, and when the owner or a member approves `locodeck login --project` in the browser, where the approval page shows the refusal. The key is created only if the project still has room when the CLI collects it, so requests that race cannot pass the limit. When keys were added between the approval and the collection, `locodeck login --project --wait` prints the `plan_limit` message and exits with code 1. The request stays approved, so once a key is revoked, running the command again collects the new key, until the request expires. Keys that exist keep working after a downgrade; only creating keys is refused.

### Upgrades, downgrades and cancellation

Plans and credit packs are bought on the Plan page through Polar's checkout, and the account changes once Polar's webhook reaches the instance. With an active subscription, a switch that takes nothing away applies at once, and Polar bills the difference: from Plus to Pro, from the month to the year, or both together. The account then has its plan's full monthly credits. Going from the month to the year starts the year that day. The seats bought stay. Every other switch, from Pro to Plus or from the year to the month, takes effect at the next renewal, so the account keeps what it paid for, and the Plan page shows the change waiting; the last one asked for is the one that applies, and Keep on the Plan page calls it off, so that the subscription renews as it is. A subscription set to cancel at the end of its period is not switched (409): resume it first, with Keep on the Plan page, which opens Polar's customer portal. Every switch checks this, the plan and how it is paid on the subscription as Polar has it at that moment, so a cancellation made in the portal counts before its webhook arrives. When Polar cannot charge the card for a switch that applies at once or for seats added, nothing changes and the answer is 409: choose another card in the portal, then try again. When Polar does not say whether it made such a change, the answer is 502 with `details.unconfirmed`, since the card may have been charged: the account shows the change once Polar reports it, and asking again charges nothing twice. To cancel, choose Invoices, card, cancel on the Plan page, which opens the same portal. Deleting the account ends the subscription at once instead, without a refund, as [Deleting an account](#deleting-an-account) describes. The plan returns to Free when the subscription ends, also when its product is no longer one the instance sells. Nothing is deleted: an account over Free's limits keeps its translations and keys, and writes that add words and new keys are refused until there is room.

Polar delivers webhooks in no particular order and sends a failed one again for about half an hour, so a subscription event only tells the instance that the subscription changed: the instance then reads the subscription's current state from Polar and applies it, unless the account already holds a later state of the same subscription by Polar's `modified_at`. A late or repeated event therefore never puts an account back on a plan its subscription no longer gives, nor gives a period's credits twice. When Polar's API does not show yet what an event reports, the delivery gets 502 and Polar sends it again. When no event comes, the hourly cron makes up for it. For renewals and ends it reads from Polar the subscriptions whose paid period ended more than an hour ago, and every other live one once a week. For purchases and switches it looks through Polar's newest subscriptions and orders, so a plan or a credit pack arrives within about an hour: see [After Polar's events were lost](#after-polars-events-were-lost). A subscription that was canceled, expired before its first payment or left unpaid stays ended, and `subscription.revoked` ends the account's subscription even when Polar's API still reports it live, since a revocation is final.

### No account manages another

An account's plan, credits and seats change only through Polar: its checkout and customer portal, and the signed webhook or the API that reports what they did. No route or page lets one account change another's. The instance's operator can still change the database directly, and the instance trusts what it holds. Migration `0013_drop_admin_and_enterprise.sql` removed the former Enterprise plan and instance admins, and dropped the per-account limit columns. An Enterprise account without a live Polar subscription moved to Free. One with a live subscription moved to Pro, the largest plan that subscription can be on, since the account stores the plan the subscription renews on, which may be a switch to Plus scheduled for the next period; Polar's next event about the subscription, at the latest its renewal, then sets the plan it is on. Either way its plan credits were capped at the new plan's allowance. Credits granted by an admin before then stay, as purchased credits. Deploy the Worker before applying this migration: the Worker before it fails on every request that reads the columns it drops, while the Worker after it reads none of them and reads an account still on Enterprise as Free until the migration runs.

## Teams and seats

A project's owner invites people into the projects they own from the Team page, or from People in a project's settings: an email address and the projects to share. No email is sent: the owner copies the invite's link and sends it to the person themselves. The link is what lets them accept: it carries a secret, and accepting needs it as well as an account signed in with the invited address, since sign-up does not verify addresses. The invited person also sees the invite on their dashboard once signed in with that address and can decline it there, but accepting needs the link. Accepting puts them on the owner's team and into the invite's projects; they can decline instead, and the owner can change an invite's projects or cancel it while it waits. Later, the owner adds someone already on the team to more projects, changes their projects or removes them from the team, which takes their access to every project of the owner at once. A member leaves a project with Leave, in its settings or its menu on the Projects page, and leaving the last of an owner's projects leaves that owner's team.

There is one member role. Members do everything in the owner's projects that the owner does, keys, languages, translations, import and export, machine translation, screenshots, webhooks, project API keys and approving `locodeck login --project` in the browser, except renaming or deleting the project, managing its members and its billing, which get 403 `forbidden`. What members write counts against the owner's plan: the owner's words, AI credits and API keys per project. The daily write budget under [Rate limits and costs](#rate-limits-and-costs) is each person's own: a member's requests use theirs, in the owner's projects too, and project API keys use the owner's. A project API key or a webhook records who created it, and one a member created works only while that member has access to the project: once they are removed or leave, requests with their keys get 401 `unauthorized` and nothing is delivered to their webhooks, and while their seat is suspended the keys get 403 `seat_suspended`. A webhook counts as created by whoever last pointed it at a new URL, so a member who points the owner's webhook at their own server gets nothing more once removed, and the owner pointing it elsewhere makes it the owner's again. A `locodeck login --project` request a member approved gives no key once they have lost access. Nothing is deleted: the keys and webhooks work again once the member has access again, and the project's settings show who created each one and which are on hold. The keys and webhooks of a member who deletes their account stay on hold, shown as created by "Deleted account", until the owner deletes them. Keys and webhooks the owner created always work. Members see the owner's projects they work in on their project list with the owner's name; the CLI and the MCP server work on them with the member's token as on their own.

On an instance that sells plans, each person on an owner's team holds one seat, however many of the owner's projects they work in, and so does each pending invite. Plus and Pro sell seats at $9 a person a month, or $75.60 a person a year on a plan paid by the year, with none included; Free cannot invite (402 `plan_limit` with `limit: "seats"`). The owner buys seats ahead on the Plan page: seats added are billed at once, prorated, and seats removed are credited on the next invoice, which on a plan paid by the year may be its renewal. Seats cannot go below the people holding them: remove someone or cancel an invite first. Lowering seats takes effect for invites before Polar is asked, and a state of the subscription that Polar reports with no change newer than the one the decrease started from cannot put the previous count back. When Polar's answer is lost (a timeout or a server error), the lower count stays until Polar reports a newer state of the subscription. After 2 minutes without one, the next state Polar reports settles it, and the hourly task reads the subscription from Polar to settle it if none comes. Only a change Polar refuses puts the previous count back at once. An invite without a free seat is refused with 402 `plan_limit`.

When an owner has fewer seats than people, because seats were lowered in Polar, a payment failed or the subscription ended, the people who joined last are suspended: their requests to the owner's projects get 403 `seat_suspended`, and their project list shows the project as paused. Nothing is deleted. On the Team page the owner can swap a suspended person with the last one who has a seat, which suspends that one instead, and everyone comes back on their own once there are seats for them again. Suspension is worked out at each request from the seats and the join order, so it follows Polar's webhooks in whatever order they arrive.

With billing off, as on an instance without Polar, teams are unlimited and nobody is suspended. Turning billing on later suspends the members of the teams made until then, since Free has no seats and Plus and Pro start with none bought: they stay suspended until their owner buys seats on a Plus or Pro subscription. Nothing is deleted, and each member comes back once there is a seat for them.

## Accounts

### Signing in without a password

The sign-up and log-in pages offer what the instance has turned on, next to the password:

- **A code by email**, on an instance that [can send email](#turn-on-password-reset-by-email). Someone gives their address and types in the 6 digits they get. A code works once, for 10 minutes and 5 tries, and only in the browser or terminal that asked for it. Asking answers the same whether an account has the address or not.
- **Google and GitHub**, once the instance has [an app at each](#turn-on-google-and-github). locodeck reads the account's id, name and email addresses there, and keeps the id and what to show for it: the address at Google, the login at GitHub. It keeps no token of theirs.

An account made in one of these ways has no password. **Sign-in** in the account menu shows the ways into an account, connects and disconnects Google and GitHub, and emails a link to set or change the password. One way in always stays. Connecting takes a sign-in from the last 15 minutes and asks for one otherwise, so that whoever gets hold of an older session or a personal token cannot connect an account of their own.

Signing up with a password does not prove that the address is one's own, so two things happen only to the person who can read its mail:

- When the address of a new Google or GitHub sign-in already has an account, locodeck does not join the two. The person logs in to the account once, and the provider is connected then.
- The first code that opens an account made in another way asks **Did you make this account?** The answer **No, lock them out** removes its password, sign-ins, personal tokens, connected apps, Google and GitHub, and leaves the projects. Project API keys keep working, so look through them after that.

### Resetting a password

On an instance that [can send email](#turn-on-password-reset-by-email), the log-in page offers **Forgot password?**. It takes an address and emails its account a link that sets a new password. The page answers the same whether an account has the address or not. A link works once, for an hour. Setting the password signs the account out everywhere, since whoever knew the old one may have made those sign-ins: its sessions, personal tokens and other reset links stop working, and connected apps, Google and GitHub have to be connected again. Project API keys keep working.

On an instance that sends no email, whoever runs it can make a link by hand and pass it on. From a checkout with `wrangler` logged in to the Cloudflare account:

```bash
email='person@example.com'
token=$(openssl rand -hex 32)
hash=$(printf %s "$token" | openssl dgst -sha256 | sed 's/.* //')
npx wrangler d1 execute locodeck --remote --command "INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) SELECT '$hash', id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 hour') FROM users WHERE email = '$email'"
echo "https://<instance>/#/reset?token=$token"
```

### Deleting an account

**Delete account** in the account menu asks for the password, or, in an account without one, for a code by email. Only where the instance sends no email does Google or GitHub confirm it instead. It deletes at once, with no way back:

- every project the account owns, with its keys, translations, history, screenshots, API keys and webhooks. The people who work in those projects lose them too, so export first what anyone still needs;
- its team and invites, its place in other people's projects, and all its sign-ins, tokens, connected apps, and connections to Google and GitHub;
- its plan and AI credits. The subscription ends at once, nothing more is charged and nothing is refunded. Polar keeps the records of past payments, which it has to as the seller, without the person's email and billing address, and without their name unless they gave a tax ID. When Polar cannot end the subscription at that moment, the account and its plan stay as they were, and the person can try again.

What stays is part of other people's projects: the translations the person wrote there, and the API keys and webhooks they made there, on hold. They carry the account's random id, which leads to no name any more. An invite someone else sent to the address stays until they cancel it. A list of deleted ids is kept for 30 days, so that a checkout paid after the account is gone ends at once too. Login codes asked for the address keep it for the rest of their 24 hours, so that deleting an account does not reset their limits. The address is free to sign up again, and that account starts with nothing.

## Review workflow

States follow the Tolgee model: `untranslated` → `translated` → `reviewed`. `POST /translations/review` with `action: approve` marks a translation reviewed; `reject` drops it back to `translated`. The Strings page filters by it (Missing, Review, Done), and `stats` reports reviewed counts per language. Machine output starts as `translated` with `mt=1` — review is how you sign it off.

## Webhooks

Subscribe a project URL to `key.created`, `key.updated`, `key.deleted`, `translation.updated`, `import.completed`, `translate.completed`. Payloads are POSTed as `{event, project, data, at}` with an `x-locodeck-signature: sha256=<hmac>` header — verify with the per-webhook secret shown once at creation. Deliveries are async (never block the API) and logged for inspection; `/test` sends a ping. A redirect is logged with its status and not followed, so use the address that answers. Keys deleted together are announced once, in one `key.deleted` with `{namespace, keys}`.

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

When you upgrade an existing instance, run step 3 again before `npx wrangler deploy`, so new tables and columns (such as the OAuth tables behind the MCP endpoint) exist before the new code needs them. Migration `0013_drop_admin_and_enterprise.sql` goes the other way: it drops columns that the code before it reads, so deploy first and apply it after, as [No account manages another](#no-account-manages-another) describes.

`wrangler.jsonc` also declares an hourly Cron Trigger, which removes expired OAuth requests, codes and tokens, apps nobody uses, password reset links and login codes older than a day, images of deleted screenshots that R2 did not delete at once, and daily usage totals and ids of deleted accounts older than 30 days, and three Rate Limiting bindings (`OAUTH_RATE_LIMITER`, `AUTH_RATE_LIMITER`, `API_RATE_LIMITER`) with the allowances in [Rate limits and costs](#rate-limits-and-costs). `wrangler deploy` sets them up. Each binding's `namespace_id` must be unique within your Cloudflare account, so change the numbers if another Worker of yours already uses them. Its `vars` hold the daily limits (`MT_DAILY_CHAR_LIMIT`, `ACCOUNT_DAILY_WRITE_LIMIT`, `DAILY_WRITE_LIMIT`, `RESET_EMAIL_DAILY_LIMIT`, `CODE_EMAIL_DAILY_LIMIT`); on the Workers Free plan, lower the write budgets as [Rate limits and costs](#rate-limits-and-costs) describes.

### Give it its own address

A new instance answers at a `workers.dev` address. To use a domain of yours, such as `locodeck.example.com`, attach it in the Cloudflare dashboard: open the Worker under Workers & Pages, then Settings > Domains & Routes > Add > Custom Domain. The domain has to be active in the same Cloudflare account. Cloudflare makes its DNS record and certificate.

Do not put the domain in `wrangler.jsonc`. Once that file has a route, `npx wrangler deploy` turns the `workers.dev` address off, and every program that still uses it stops working.

The instance then answers at both addresses. To move people to the new one, store two settings. Each command asks for its value:

```bash
npx wrangler secret put SITE_URL         # the address people open: https://locodeck.example.com
npx wrangler secret put SITE_OLD_HOSTS   # the hosts it had before, separated by commas: locodeck.example.workers.dev
```

Pages move: the dashboard, `/demo`, `/device`, `/pricing`, `/terms` and `/privacy`. Whoever opens one at an old host gets the same page at the new address, and links into the dashboard keep working. Everything programs use keeps answering where they ask: the REST API, MCP and the sign-in of connected apps, the installers, the CLI and the SDK. People log in again at the new address, because a browser keeps a login for one address only.

If sign-up asks for the [Turnstile check](#turn-on-bot-protection-at-sign-up), add the new hostname to the widget first, and to `TURNSTILE_HOSTNAMES` if you set it. The check does not run on a hostname that the widget does not know, and then nobody can sign up.

Like `SITE_OPERATOR` below, the two are secrets only to keep them out of `wrangler.jsonc`. To go back, run `npx wrangler secret delete SITE_OLD_HOSTS`. Browsers remember a move for up to an hour.

### Turn on bot protection at sign-up

Sign-up can require a [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) check, which makes creating accounts in bulk much harder. It is off until both parts below are set; with only one of them, sign-up stays open without a check.

1. In the Cloudflare dashboard, open Turnstile and add a widget in managed mode for the hostname the dashboard is served on (such as `locodeck.example.workers.dev`). Do not add `localhost` to the widget of a production instance.
2. Put the widget's site key in `wrangler.jsonc` under `vars` as `"TURNSTILE_SITE_KEY"`.
3. Store the secret key with `npx wrangler secret put TURNSTILE_SECRET`, which asks for it, so it never lands in a file or your shell history.
4. Deploy.

The sign-up form (also on the OAuth consent screen) then shows the check, and `POST /v1/auth/signup` needs the widget's token as `turnstile_token`. The server verifies it with Cloudflare and accepts only a token solved for the `signup` action on the instance's own hostname. When the sign-up form is served on other hostnames than the API, list every hostname it is served on in the var `TURNSTILE_HOSTNAMES`, separated by commas; the list replaces the API's own hostname. A missing token gets 400 `validation`, one that fails or expired 403 `captcha_failed`, and when Cloudflare cannot be reached the sign-up fails with 503 `captcha_unavailable` instead of going ahead unchecked. `GET /v1/auth/config` tells a client whether the check is on. Turnstile's test keys answer for the hostname `example.com` without an action, which the server refuses, so try the whole flow with the real keys.

The Worker serves both the API and the dashboard on the same hostname. No build step for the frontend, no servers to babysit, free tier covers small teams.

### Show public pages

Someone who is not signed in lands on log in, which suits an instance that is only for you or your team. One that is open to everyone can greet them with a landing page instead, and with pages for prices, terms and privacy (`/pricing`, `/terms` and `/privacy` lead to them). They appear once the instance says who runs it. Each of these commands asks for its value:

```bash
npx wrangler secret put SITE_OPERATOR   # the person or company that runs it, as the terms name them
npx wrangler secret put SITE_CONTACT    # the email address people can write to
npx wrangler secret put SITE_COUNTRY    # the country whose law applies, on both pages
```

They are secrets only to keep them out of `wrangler.jsonc`, which everyone who hosts a copy starts from: the pages show them, and so does `GET /v1/auth/config`. `SITE_OPERATOR` turns the pages on, and the pages mark the place of the other two until they are set. Remove it with `npx wrangler secret delete SITE_OPERATOR` to go back.

The texts say what the instance at the top of this page does: what it stores and for how long, that Polar sells the plans and that nothing is refunded. Read `public/js/views/legal.js`, and change what is not true of yours before you turn the pages on. They are not legal advice.

![landing page](docs/screenshots/landing.png)

### Turn on password reset by email

[Resetting a password](#resetting-a-password) and [logging in with a code](#signing-in-without-a-password) need an address to send from. Until `EMAIL_FROM` holds one, the log-in page offers neither, and `POST /v1/auth/password/forgot` and `POST /v1/auth/code` answer 503 `email_unavailable`.

1. Turn on [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/) for a domain in your Cloudflare account, or a subdomain of one: `npx wrangler email sending enable mail.example.com`. This adds the DNS records that sending needs (MX, SPF, DKIM and DMARC).
2. Store an address on that domain, such as `no-reply@mail.example.com`, with `npx wrangler secret put EMAIL_FROM`, which asks for it. `wrangler.jsonc` already declares the `EMAIL` binding.
3. Deploy.

On the Workers Free plan, Cloudflare delivers only to addresses verified in your own account; sending to anyone needs the Workers Paid plan. All the email of a Cloudflare account counts against one daily quota, so an instance sends at most 100 reset links and 200 login codes in 24 hours: change that with `RESET_EMAIL_DAILY_LIMIT` and `CODE_EMAIL_DAILY_LIMIT` under `vars` in `wrangler.jsonc`, or set one to `0` to turn password reset or login codes off. When an email cannot be sent, the Worker logs Cloudflare's error code, never the address. `wrangler dev` sends nothing: it prints the path of a file with each email, link or code included.

### Turn on Google and GitHub

Each one turns on when both of its settings are stored, and the sign-up and log-in pages then show its button.

1. Make the app there, with the address of your instance:
   - Google: in the [Google Cloud console](https://console.cloud.google.com/auth/clients), create an OAuth client of the type **Web application** with the authorized redirect URI `https://<instance>/v1/auth/providers/google/callback`. Under **Audience**, publish the app: while it is in testing, only the test users you list can come in. It asks for `openid`, `email` and `profile`, which need no review by Google.
   - GitHub: under [Settings > Developer settings > OAuth Apps](https://github.com/settings/developers), register an app with the authorization callback URL `https://<instance>/v1/auth/providers/github/callback`.
2. Store what they gave you. Each command asks for its value:

   ```bash
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   ```

An instance that [moves to another address](#give-it-its-own-address) needs the new callback address in both apps. Deleting a secret turns its button off. People who came in only that way can still get in with a login code or a reset link, if the instance sends email.

### Turn on plans and billing with Polar

[Plans and billing](#plans-and-billing) turn on only when `POLAR_ACCESS_TOKEN`, `POLAR_WEBHOOK_SECRET`, `POLAR_PRODUCT_PLUS` and `POLAR_PRODUCT_PRO` are all set. With any of them missing, the instance has no plan limits and no Plan page. `POLAR_PRODUCT_PLUS_YEARLY` and `POLAR_PRODUCT_PRO_YEARLY` are optional: a plan without one is sold by the month only. Once somebody pays by the year, keep them (step 3).

Try it in Polar's sandbox first: do the steps below at [sandbox.polar.sh](https://sandbox.polar.sh) with a sandbox token, and set `POLAR_SERVER` to `"sandbox"`. The sandbox and production have separate organizations, products, tokens and webhook secrets, so repeat the steps in production when you switch, and remove `POLAR_SERVER` or set it to `"production"`.

1. Create an organization on [Polar](https://polar.sh). Under Settings > Subscriptions, keep Allow multiple subscriptions off, as it is by default, so a customer has at most one active subscription: an account follows one subscription, and with two active ones it would follow whichever changed last while both bill. Under Settings > Customer Portal, turn off Enable subscription seat management. While it is on, the portal has a seat count and an Invite member button of its own, and a person invited there gets nothing in locodeck: people are invited, and seats bought, in the dashboard.
2. Under Catalog, create the products. Plus and Pro are recurring products priced per seat, where the first seat is the owner's and each further seat is a person on the owner's team. Each is one product billed every month and, to sell it by the year too, another billed every year, all with a minimum of 1 seat:

   | Product | Billed | Fixed price | Price of a seat |
   |---|---|---|---|
   | Plus | every month | none | $9 |
   | Pro | every month | $20 | $9 |
   | Plus by the year | every year | none | $75.60 |
   | Pro by the year | every year | $168 | $75.60 |

   A subscription's member seats are its seats less one, so the plans cost $9 and $29 a month, or $75.60 and $243.60 a year, for the owner alone, as in the plans table. The credit packs are three one-time products with fixed prices ($5, $20 and $60). Make every product private in Polar: a plan then changes only on the Plan page, where the rules above hold.
3. Put the product IDs in `wrangler.jsonc` under `vars`. Keep a product configured while it has subscribers: a subscription to a product that is not configured still ends its plan when it ends, but its renewals give no credits, and seats bought for it do not arrive. To stop selling a product, archive it in Polar instead: Polar then refuses new checkouts of it and switches to it, while the subscriptions it has go on. Keep a credit pack's credits as they are once it has sold; to sell a different pack, create a new product. Refunds and late payments of an order are worked out with the pack's credits at the time they arrive.

   ```jsonc
   "vars": {
     // the daily limits stay as they are
     "POLAR_PRODUCT_PLUS": "<Plus product ID>",
     "POLAR_PRODUCT_PRO": "<Pro product ID>",
     // the plans by the year; leave one out to sell that plan by the month only
     "POLAR_PRODUCT_PLUS_YEARLY": "<Plus by the year product ID>",
     "POLAR_PRODUCT_PRO_YEARLY": "<Pro by the year product ID>",
     // productId:credits for each credit pack, separated by commas: a pack adds the credits given here
     "POLAR_CREDIT_PACKS": "<5,000 pack ID>:5000,<25,000 pack ID>:25000,<100,000 pack ID>:100000",
     // only while you try it in Polar's sandbox
     "POLAR_SERVER": "sandbox"
   }
   ```

4. Under Settings > Access Tokens, create an organization access token with the scopes `products:read`, `checkouts:write`, `customer_sessions:write`, `customers:write` (which makes each account's customer, and ends the subscription of a deleted account), `subscriptions:read`, `subscriptions:write` (which also covers changing a subscription's seats) and `orders:read` (which finds the credit packs whose purchase [Polar's lost events](#after-polars-events-were-lost) did not report). Store it with `npx wrangler secret put POLAR_ACCESS_TOKEN`, which asks for it.
5. Under Settings > Webhooks, add an endpoint with the URL `https://<instance>/v1/billing/webhook` and the format Raw, and select the events `subscription.created`, `subscription.active`, `subscription.updated`, `subscription.canceled`, `subscription.uncanceled`, `subscription.revoked`, `subscription.past_due`, `subscription.cycled`, `order.paid` and `order.refunded`. Copy the endpoint's secret (`whsec_…`) and store it with `npx wrangler secret put POLAR_WEBHOOK_SECRET`. For each subscription event the instance reads the subscription from Polar's API with the token; while that fails, or the answer is older than the event, the delivery gets 502 and Polar retries it.
6. Apply the migrations with `npx wrangler d1 migrations apply locodeck --remote`, then deploy with `npx wrangler deploy`.

`GET /v1/auth/config` then reports `billing: true`, the Plan page appears in the sidebar, and `#/pricing` shows the prices to visitors: log in and sign up link to it, or the landing page where the instance [shows public pages](#show-public-pages). Every account that existed before migration `0009_account_plans.sql` starts on Free and moves to Plus or Pro by subscribing.

Every account has its own customer in Polar, made before its first checkout, so the payment page opens with the account's email and nobody types it. Polar takes only email addresses that receive mail, in the sandbox too: when it does not take an account's address, checkout answers 409 and nothing is bought.

Teams made while billing was off keep their people, but Free has no seats and Plus and Pro start with none bought, so turning billing on suspends every member of those teams (see [Teams and seats](#teams-and-seats)). Their owners buy seats on the Plan page once they subscribe to Plus or Pro; nothing is deleted meanwhile. Check the teams on the instance before going live, and tell their owners.

Without billing, no words are counted and no account total moves, so writes cost the CPU time and D1 rows they cost before plans existed, and the hourly cron writes nothing for them. Translations written then store no count. Once billing is on, every write counts the words it stores, and the hourly cron counts the translations without a count in one pass over the table and sets every account's total from the stored counts each run. A run goes over 20,000 translations, a fiftieth of `DAILY_WRITE_LIMIT`, so 100,000 take about 5 hours. It never goes over fewer than 1,000, and that is what the 50,000 rows a day suggested for the Workers Free plan give: a run has 10 ms of CPU time there, and 100,000 translations take about 4 days. Counts are stored 1,000 at a time, so a run that is cut short keeps what it counted. Until the pass is through, an account's words read lower than they are, and its writes are checked against that lower figure. When the hourly cron runs while billing is off, it forgets where the pass got to, so the next time billing is on a new pass starts and counts the translations written in between too. If billing was off for less than an hour, so that no cron run saw it off, a pass that had completed does not start again, and the translations written meanwhile stay out of the accounts' words until they are next edited. To count them, delete the pass's place; the next cron runs then go over the table again:

```bash
npx wrangler d1 execute locodeck --remote --command "DELETE FROM billing_state WHERE name = 'words_cursor'"
```

### After Polar's events were lost

Polar tries an event ten times within about half an hour. Once ten events in a row have failed it turns the endpoint off, tells the organization's members by email, and makes no events until the endpoint is on again.

The hourly cron makes up for the events that were lost. It asks Polar for the 100 live subscriptions to Plus and Pro that started last, and for the 100 newest paid orders of the credit packs. An account without a live subscription gets the plan it bought, with its seats and credits. An account that has one gets what changed in it: a switch billed at once, seats, a cancellation at the end of its period, or a card that was declined or put right. A credit pack that is not recorded yet adds its credits, less what was refunded. A plan paid for after its account was deleted ends in Polar. Whatever is found this way is logged as a warning, since it means that events may not be arriving: under Settings > Webhooks in Polar, see that the endpoint is enabled.

What the cron does not find, or not at once:

- Credit packs, while the access token has no scope `orders:read`. The cron logs this on every run. Add the scope to the token under Settings > Access Tokens in Polar, and the next run finds them.
- A purchase that 100 newer ones have pushed off the list, and a paused subscription that resumed when 100 had started after it. Get it to its account as follows.
- A switch that waits for the next renewal, and any change to a subscription that is off the list. The account has it at most a week later, as the cron reads every live subscription once a week.
- A subscription that Polar ended before its period was over. The account keeps it until the cron reads it again, at most a week later, also when the person has bought another one since.
- A refund of a credit pack that is recorded. Redeliver its `order.refunded` event under Settings > Webhooks. If the endpoint was off, Polar made none, and the credits stay.
- A second live subscription of one customer, which Polar sells only while it allows multiple subscriptions. The cron leaves the account on the one it has and logs nothing about the other, while both bill, so cancel and refund one of them. If that is the account's own, the account gets the other one within about an hour, and its credits for the month, even when it had them before.

To get a plan to its account, change the subscription's metadata. Polar then reports the subscription again, nobody is charged, and the account has the plan, the credits and the seats within seconds. Make an access token with the scope `subscriptions:write` under Settings > Access Tokens, and delete it afterwards. The account's ID is the external ID of the subscription's customer, or the `user_id` that the metadata has already. Polar reports the subscription only when the text is a new one:

```bash
curl -X PATCH "https://api.polar.sh/v1/subscriptions/<subscription ID>" -H "authorization: Bearer <access token>" -H "content-type: application/json" -d '{"metadata": {"user_id": "<account ID>", "reported_again": "<date and time>"}}'
```

To see that it arrived:

```bash
npx wrangler d1 execute locodeck --remote --command "SELECT user_id, plan FROM account_plans WHERE subscription_id = '<subscription ID>'"
```

A credit pack cannot be reported again. For an order that was paid and not refunded, record it and add the credits `POLAR_CREDIT_PACKS` gives the product. Copy both IDs from the order in Polar, where the account's ID is the external ID of the customer:

```bash
npx wrangler d1 execute locodeck --remote --command "INSERT INTO credit_grants (id, user_id, kind, credits, external_id, note) VALUES ('<order ID>', '<account ID>', 'purchase', <credits>, '<order ID>', 'Entered by hand'); UPDATE account_plans SET purchased_credits = purchased_credits + <credits> WHERE user_id = '<account ID>'"
```

`UNIQUE constraint failed` means that the order is recorded already, and `FOREIGN KEY constraint failed` that no account has this ID: copy it again, and if it is right, the account was deleted. Nothing changes in either case. Refund the rest of an order that was refunded in part, so that the person can buy the pack again. Orders of subscriptions need no entry.

## Development & testing

```bash
npm install
npm run dev     # wrangler dev --local on :8787
npm test        # real workerd + real local D1 + local R2, plus CLI and MCP end-to-end, then a second server with billing on
```

Tests use their own local state in `.wrangler/test-state` (so the dev database survives), apply migrations fresh, boot the worker on port 8788 and run `node --test` suites covering auth, projects, languages, keys, translations, all five file formats, review transitions, screenshot roundtrips through R2, real webhook delivery with HMAC verification against a local receiver, stats, scoped API keys, namespaces, pagination, error envelopes, and the CLI (`login`/`init`/`pull`/`push`/`keys`/`stats`/`set`/`review`/`shot`/`webhooks`, `--json` modes, exit codes, the served installer). Newer suites drive the MCP endpoint with the official MCP SDK client (Streamable HTTP and the `locodeck mcp` stdio bridge), walk the whole OAuth flow (discovery, registration, PKCE, refresh rotation and reuse detection per sign-in, revocation, rate limits, the scheduled cleanup, client ID metadata documents), check the browser sign-in for the CLI (only the project's owner or an active member decides, once, before it expires, and the key is handed out once), cover teams with billing off (invites, what members may and may not do, removal and Leave), reset passwords with the links in the emails `wrangler dev` writes to files, sign in with the codes in them and with a stand-in for Google and GitHub (`test/providers-stand-in.mjs`, on port 8791), delete an account and look for anything left of it, and compare every route with the OpenAPI document. The limits suite sends client addresses to exercise the sign-in, API and MCP limits, and sets the daily counters to check the machine translation cap, the write budgets and the CLI's retries; it runs after the others because it fills the instance-wide counters. All of these run with billing off, as an instance without Polar does. A second server then starts with billing on, on port 8789 with its own state in `.wrangler/test-state-billing` and its Polar API (`POLAR_API_URL`) pointed at a stand-in for Polar on port 8790 with fake products. Against it, the plans suite checks each plan limit on each write path, the 402 `plan_limit` envelope and the hourly cron's word counts, the billing suite checks checkout, each account's customer in Polar, plans paid by the month and by the year, switches between them, webhooks and purchases Polar never reported, the seats suite checks buying seats, the seats Polar reports, suspension and what members write, and the account-billing suite checks that a deleted account pays nothing more; these three serve the Polar stand-in in `test/polar-stand-in.mjs`, which sells Plus and Pro per seat, by the month and by the year. The plan-page suite opens the Plan page in Chromium and checks what its buttons ask and what it waits for, and the sign-in-page suite signs in there in every way. Both are skipped without Playwright, which is no dependency of this repository; to run them, first do `npm install --no-save playwright && npx playwright install chromium`. Two suites need no server: the dashboard's language detection and setup snippets, and the Turnstile check against a stand-in for Cloudflare.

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

To start from an existing repository, open a project that has no strings yet, or **Connect**, and copy the setup prompt. The prompt holds no key. It walks a coding agent through `install.sh`, `locodeck login --project` (the agent shows you a link and a code, you approve in the browser, and `--wait` saves a `read,write` key for that project on the agent's machine), `locodeck mcp --project`, `locodeck init`, `locodeck languages add` and `locodeck push`. The login, MCP and `init` commands name the instance with `--base-url`, and the commands after `init` follow the link, so a project with the same slug on another instance is never touched. The project's page watches for the first strings and shows them when they arrive.

## Roadmap

- [ ] Runtime JS SDK extras: caching, pluralization, dev hot-reload
- [ ] Project roles beyond owner and member
- [ ] Branching / versioning of translation sets

## License

MIT
