# locodeck

Open source translation management for apps. Bring the string files you have, let AI write the first draft in every language, correct it by hand, and take the files back, from a dashboard, a terminal, a pipeline or an AI agent.

- Hosted, free to start: https://locodeck.dantech.app
- Docs: https://locodeck.dantech.app/docs
- Your own copy: runs on one Cloudflare Worker, under the MIT license

![The grid of a project, with the base language next to three others](docs/screenshots/translations-grid.png)

## What it does

- Files: reads and writes [JSON, CSV, PO, XLIFF, Android strings.xml, iOS .strings and .xcstrings, and Flutter .arb](https://locodeck.dantech.app/docs/file-formats)
- AI: [fills what is missing](https://locodeck.dantech.app/docs/ai-translation) with Workers AI, once or after every change in the dashboard
- Agents: an [MCP server](https://locodeck.dantech.app/docs/mcp) with sign-in for Claude, ChatGPT, Cursor and VS Code, and [one prompt](https://locodeck.dantech.app/docs/agent-setup) that sets up an existing repository
- In your app: [Alt + click a text](https://locodeck.dantech.app/docs/in-context-editing) to change it where it stands
- Automation: a [CLI](https://locodeck.dantech.app/docs/cli) without dependencies, a [GitHub Actions workflow](https://locodeck.dantech.app/docs/github-actions), a [REST API](https://locodeck.dantech.app/docs/rest-api) and signed [webhooks](https://locodeck.dantech.app/docs/webhooks)
- Quality: ICU plurals checked as you write, [review states, history and QA checks](https://locodeck.dantech.app/docs/review-and-qa) for placeholders, spaces and length
- People: [teams](https://locodeck.dantech.app/docs/teams), scoped API keys, and sign-in with a password, a code by email, Google or GitHub

How it stands next to [Tolgee, Localize, Lokalise, Crowdin, Weblate and SimpleLocalize](https://locodeck.dantech.app/compare), and where it falls short of them.

## Start

1. [Create an account](https://locodeck.dantech.app/#/signup) and a project: the language your app is written in, and the ones it should learn.
2. Drop your base file on Files.
3. Press Fill on a language, then correct it on Strings.

Or from a terminal:

```bash
curl -fsSL https://locodeck.dantech.app/install.sh | sh
locodeck login --email you@example.com    # sends you a code
locodeck login --code 123456
locodeck init --project my-app
locodeck push                             # your strings go up
locodeck translate --lang vi              # AI writes what is missing
locodeck pull                             # every language comes back as a file
```

Or from an AI agent, here Claude Code:

```bash
claude mcp add --transport http locodeck https://locodeck.dantech.app/mcp
```

The [quick start](https://locodeck.dantech.app/docs/quick-start) has every step.

![A text of a running app, open for editing where it stands](docs/screenshots/in-context-editing.png)

## Host it yourself

You need a Cloudflare account, Node.js and git.

```bash
git clone https://github.com/dan-tech-academy/locodeck.git
cd locodeck
npm install
npx wrangler d1 create locodeck                        # put its database_id into wrangler.jsonc
npx wrangler r2 bucket create locodeck-screenshots
npx wrangler d1 migrations apply locodeck --remote
npx wrangler deploy
```

[Self-hosting](https://locodeck.dantech.app/docs/self-hosting) covers its own address, email, Google and GitHub sign-in, bot protection, daily limits, public pages and billing with Polar.

## Develop

```bash
npm install
npm run dev     # http://localhost:8787, with a local database
npm test        # the real Worker with a local database and bucket, and stand-ins for Polar, Google and GitHub
```

| Folder | What is in it |
|---|---|
| `worker/` | The API, the MCP server, sign-in, billing and the public pages, in TypeScript with Hono |
| `public/` | The dashboard and the in-context SDK, as plain HTML, CSS and JavaScript without a build step |
| `site/` | The docs, comparisons and guides, one Markdown file a page. [How to write one](site/README.md) |
| `cli/` | The CLI, one file without dependencies |
| `migrations/` | The database, step by step |
| `test/` | The tests |

The tests that use a browser are skipped without Playwright: `npm install --no-save playwright && npx playwright install chromium`.

## Next

- [ ] More in the in-context SDK: caching, a plural inside another one, reload while you develop
- [ ] Project roles beyond owner and member
- [ ] Branches and versions of translations

## License

MIT
