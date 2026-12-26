# Contributing to locodeck

Bug reports, fixes, file formats, translations and docs are all welcome. Before something large, such as a new screen, a new table or another answer of the API, open an issue first, so that nobody writes code that does not fit.

## Report a bug or an idea

[Open an issue](https://github.com/dan-tech-academy/locodeck/issues/new/choose). When a file goes in or comes out wrong, a few lines of that file help the most.

Everyone can read an issue, so do not report a security problem there. Write to the address on the [support page](https://locodeck.app/docs/support) instead.

## Run it

You need git and Node.js 22.18 or later. Only AI translation takes a Cloudflare account, since its models run there. Fork the repository, then:

```bash
git clone https://github.com/<you>/locodeck.git
cd locodeck
npm install
npx wrangler d1 migrations apply locodeck --local    # makes the tables of the local database
npm run dev                                          # http://localhost:8787
```

Sign up there with any email address. Apply the migrations again whenever `migrations/` has a new file.

The [README](README.md#develop) says what is in which folder.

## Test it

```bash
npm test                # every suite
npm test -- cli mcp     # only test/cli.test.mjs and test/mcp.test.mjs
node scripts/measure-dashboard.mjs   # how quick the dashboard of the server at localhost:8787 is
```

- Do not edit `worker/`, `public/` or `site/` while tests run. The server starts anew when a file there changes, and tests fail for that reason alone.
- Tests in a browser are skipped without Playwright: `npm install --no-save playwright && npx playwright install chromium`.
- Tests that render React are skipped without its packages: `npm ci --prefix packages/react`.
- Measure the dashboard while nothing else runs. It makes accounts and projects of its own on that server, and fails when a page or a change is slower than it should be.
- A new suite needs its name in one of the lists of `test/run.mjs`, which say what it runs beside.

## What belongs to a change

| You change | It also needs |
|---|---|
| What locodeck does | A test that fails without your change |
| A text of the dashboard or an email | The same text in every language: [how](docs/translations.md). If you do not speak one of them, say so in the pull request |
| A page in `site/` | `node scripts/site-texts.mjs`, and [the rules for these pages](site/README.md) |
| The database | A new file in `migrations/`. One that is there already stays as it is |
| The API | `worker/openapi.ts`, which `npm test -- openapi` compares with the routes |

The CLI stays one file without dependencies, and the dashboard stays without a build step. Leave the version number as it is: a release changes it everywhere at once.

## Open a pull request

One change in each, against `main`. Say what was wrong or missing and what is different now. GitHub runs every test on it. On your first one, somebody here has to start them.

What you send is under the [MIT license](LICENSE), like the rest of locodeck.
