# locodeck

Open source translation management for apps. Bring the string files you have, let AI write the first draft in every language, correct it by hand, and take the files back, from a dashboard, a terminal, a pipeline or an AI agent.

- Hosted, free to start: https://locodeck.app
- Docs: https://locodeck.app/docs
- Help, service status and backups: https://locodeck.app/docs/support
- Your own copy: runs on one Cloudflare Worker, under the MIT license

![The grid of a project, with the base language next to three others](docs/screenshots/translations-grid.png)

## What it does

- Files: reads and writes [19 formats](https://locodeck.app/docs/file-formats): JSON, i18next, YAML, Rails, Java .properties, .NET .resx, CSV, Excel, PO, XLIFF, and the files of Android, iOS, Flutter and Compose apps
- AI: [fills what is missing](https://locodeck.app/docs/ai-translation) once or after every change in the dashboard. It looks at your screenshots and reads the key, your notes and what you say about your app. On locodeck.app, frontier models from Anthropic, OpenAI and Google have the last word, and [on your own instance they can too](https://locodeck.app/docs/self-hosting#give-a-frontier-model-the-last-word)
- Memory: [a text you approved once fills the same text in every project](https://locodeck.app/docs/translation-memory), without AI, and TMX files go in and out
- Glossary: [names that stay as they are, and terms with one translation](https://locodeck.app/docs/glossary)
- Agents: an [MCP server](https://locodeck.app/docs/mcp) with sign-in for Claude, ChatGPT, Cursor and VS Code, and [one prompt](https://locodeck.app/docs/agent-setup) that sets up an existing repository
- Delivery: [strings at a public address](https://locodeck.app/docs/delivery) that your app reads, where a changed text arrives within a minute, with versions to go back to
- In your app: [a package for React and Next.js](https://locodeck.app/docs/react) that takes its strings from there, and [Alt + click a text](https://locodeck.app/docs/in-context-editing) to change it where it stands, with React on your public site too
- Automation: a [CLI](https://locodeck.app/docs/cli) without dependencies, a [GitHub Actions workflow](https://locodeck.app/docs/github-actions), a [REST API](https://locodeck.app/docs/rest-api) and signed [webhooks](https://locodeck.app/docs/webhooks)
- Quality: ICU plurals checked as you write, [review states, history and QA checks](https://locodeck.app/docs/review-and-qa) for placeholders, tags, plural forms, numbers, spelling and more, which can stop a build
- Many strings at once: [tags, bulk actions with undo, and a trash](https://locodeck.app/docs/bulk-actions) that keeps what was deleted for 30 days
- Questions: [comments on a string](https://locodeck.app/docs/comments) that name whoever knows the answer, who hears of it at the bell and by email
- Languages: the dashboard and its emails speak English and Vietnamese
- People: [teams](https://locodeck.app/docs/teams) where you say what each person can do and in which languages, scoped API keys, and sign-in with a password, a code by email, Google or GitHub

Every feature is on every plan, the free one too. [locodeck next to Tolgee, Lokalise, Crowdin, Weblate, SimpleLocalize and Localize](https://locodeck.app/compare) shows what 5 people pay, and what the others keep for a bigger plan.

## Start

1. [Create an account](https://locodeck.app/#/signup) and a project: the language your app is written in, and the ones it should learn.
2. Type a line and see it in every language, then drop your base file on the same page.
3. Press Fill on a language, then correct it on Strings.

Or from a terminal:

```bash
curl -fsSL https://locodeck.app/install.sh | sh
locodeck login --email you@example.com    # sends you a code
locodeck login --code 123456
locodeck init --project my-app
locodeck push                             # your strings go up
locodeck translate --lang vi              # AI writes what is missing
locodeck pull                             # every language comes back as a file
```

Or from an AI agent, here Claude Code:

```bash
claude mcp add --transport http locodeck https://locodeck.app/mcp
```

The [quick start](https://locodeck.app/docs/quick-start) has every step.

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

[Self-hosting](https://locodeck.app/docs/self-hosting) covers its own address, email, Google and GitHub sign-in, bot protection, daily limits, public pages, a status page and billing with Polar.

## Develop

```bash
npm install
npx wrangler d1 migrations apply locodeck --local    # makes the tables of the local database
npm run dev     # http://localhost:8787, with a local database
npm test        # the real Worker with a local database and bucket, and stand-ins for Polar, Google and GitHub
```

[Contributing](CONTRIBUTING.md) says how to report a bug, what a change needs and how to send it.

| Folder | What is in it |
|---|---|
| `worker/` | The API, the MCP server, sign-in, billing and the public pages, in TypeScript with Hono |
| `public/` | The dashboard and the in-context SDK, as plain HTML, CSS and JavaScript without a build step |
| `public/locales/` | Every text of the dashboard and its emails, in English and Vietnamese. [How to change one, or add a language](docs/translations.md) |
| `site/` | The docs, comparisons and guides, one Markdown file a page. [How to write one](site/README.md) |
| `cli/` | The CLI, one file without dependencies |
| `cdn/` | The address of deliveries as a Worker of its own, which an instance can do without |
| `status/` | The status page, a Worker of its own. [How it works](status/README.md) |
| `migrations/` | The database, step by step |
| `test/` | The tests |

The tests that use a browser are skipped without Playwright: `npm install --no-save playwright && npx playwright install chromium`.

## Next

- [ ] More in the in-context SDK: caching, a plural inside another one, reload while you develop
- [ ] Branches and versions of translations

## License

MIT
