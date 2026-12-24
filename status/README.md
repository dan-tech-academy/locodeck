# The status page

https://status.locodeck.app says whether locodeck works. It is a Worker of its own with a database of its own, and it brings its own style and font, so it opens while the app is down. Both stand on Cloudflare: an outage of Cloudflare itself takes both.

## What it does

Every minute it tries four things, side by side:

| Service | Works when |
|---|---|
| Website | `GET /` answers 200 with the page of the app |
| API and MCP | `GET /v1/health` answers 200 and `ok`, and `POST /mcp` without a token answers 401 |
| Database | `GET /v1/health/db` answers 200 and `ok` |
| AI translation | `@cf/google/gemma-4-26b-a4b-it` answers one word, asked every 10 minutes through this Worker's own AI binding |

A 429 counts as working too: the app answers, and tells whoever shares this Worker's address to slow down. Without the AI binding the page says nothing of AI translation.

A try has 10 seconds. One that fails is repeated 3 seconds later, and only when that fails too the service counts as down. The reason is in the Worker's logs (`check failed`), not on the page.

An outage begins at the first failed check and ends at the first good one. Days and outages are kept for 90 days. A minute counts once, however often Cloudflare starts the run, and an ordinary minute writes three rows.

When the last check is older than 5 minutes, the page says that checks are late instead of "All good".

## For programs

`/status.json` has the same facts, for any site to read:

- `status`: `good`, `down`, `late`, `new` (nothing checked yet) or `unknown` (this page's database does not answer, sent with 503)
- `checked_at`: when the last check began
- `services`: `id`, `name`, `up` (how the last check went), `uptime` in percent, and `days` with `checks` and `failed`. A day without checks has zeros and does not count.
- `incidents`: `service`, `started_at` and `ended_at`, which is null while it goes on; what is down now first, then the newest, 200 at most

## Deploy it

Run these in the root of the repository, after `npm install`. The app has to be on 0.6.0 or later, which has `/v1/health/db`.

1. Make the database, and put the `database_id` from the answer into `status/wrangler.jsonc`. Say no if wrangler offers to write it for you, since it would add it to the app's settings:

   ```bash
   npx wrangler d1 create locodeck-status
   ```

2. Make its tables:

   ```bash
   npx wrangler d1 migrations apply locodeck-status --remote -c status/wrangler.jsonc
   ```

3. Deploy. This also makes the DNS record and the certificate of `status.locodeck.app`, and starts the checks:

   ```bash
   npx wrangler deploy -c status/wrangler.jsonc
   ```

Then store where people write to for help, or leave it out and the page has no such line:

```bash
npx wrangler secret put CONTACT -c status/wrangler.jsonc
```

It is no secret, since the page shows it. It is stored as one to keep it out of `status/wrangler.jsonc`, which everyone who hosts a copy starts from. For another app, change `TARGET` and the domain there. If both Workers are on the same domain, the app has to be on a [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#worker-to-worker-communication), not on a route: a Worker cannot fetch a route of its own zone.

A change to `public/css/tokens.css`, `public/css/base.css`, the font, the icon or the logo reaches this page with its next deploy.

## Try it on your machine

```bash
npx wrangler d1 migrations apply locodeck-status --local -c status/wrangler.jsonc
npx wrangler dev --local --test-scheduled -c status/wrangler.jsonc --port 8821 --var TARGET:http://127.0.0.1:8787
curl "http://127.0.0.1:8821/__scheduled?cron=*+*+*+*+*"
```

`npm run dev` serves the app at that `TARGET`. The last line starts one run of checks. Workers AI does not run locally, so AI translation shows as down there.

The tests are in `test/status.test.mjs` and need no server: `node --test test/status.test.mjs`.
