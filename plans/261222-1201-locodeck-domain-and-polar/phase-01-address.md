# Phase 1: the public address

## Goal

An instance can move to another address. Pages people open at an old address go to the new one; everything programs use keeps answering where they ask. The hosted instance's address in README, CLI and SDK becomes `https://locodeck.dantech.app`.

## Settings

- `SITE_URL`: the address people open the instance at. Only its origin counts. Without a usable one (missing, not a URL, not http or https) nothing moves.
- `SITE_OLD_HOSTS`: the hosts the instance had before, separated by commas, compared whole and without case against the request's hostname. A preview address of a version, or any other host not in the list, never moves. A list that names the new address's own host does not make it redirect to itself.

Both are optional and already in `worker/types.ts`.

## Behavior

- `GET` and `HEAD` of a page path on an old host answer 301 to the same path and query on `SITE_URL`, with `cache-control: public, max-age=3600`. Browsers carry the `#…` part over by themselves, so links into the dashboard keep working.
- Page paths: `/`, `/index.html`, `/demo`, `/demo.html`, `/device`, `/pricing`, `/terms`, `/privacy`. Everything else answers as before on every host: `/v1/*`, `/mcp`, `/oauth/*`, `/.well-known/*`, the installers, `/cli/*`, `/sdk/*`, styles, scripts, fonts.
- Static files are normally answered without the Worker, so `wrangler.jsonc` lists the four paths that are files in `assets.run_worker_first`: `["/", "/index.html", "/demo", "/demo.html"]`. The Worker then answers them with `env.ASSETS.fetch(c.req.raw)` unchanged, which keeps the status, `ETag`, 304 and the headers of `public/_headers`.
- `worker/site.ts` holds the list of pages and the decision; `worker/index.ts` calls it before its page routes.

## Sign-in for agents started at an old address

After the consent page the app gets `iss` back, which has to equal the issuer it read in the metadata of the address it started at (RFC 9207). With the consent page on the new address, `iss` would name the new one and a client that checks it would refuse the sign-in. `POST /v1/oauth/requests/{id}/approve` and `/deny` take it from the request's stored resource instead: `new URL(req.resource).origin`.

## README, CLI, SDK

- Replace `https://locodeck.dan-tran.workers.dev` everywhere outside `plans/`: `README.md`, `DEFAULT_BASE_URL` in `cli/bin/locodeck.mjs` (the line must keep matching `DEFAULT_LINE` in `worker/cli-dist.ts`) and the comments of `public/sdk/locodeck.js`.
- README, in the part about deploying your own: a short section on giving the instance its own address and moving from an old one. It says to attach the domain to the Worker in the Cloudflare dashboard, why it does not go into `wrangler.jsonc` (a deployment would then turn the `workers.dev` address off), the two settings, what moves and what keeps answering, and that people log in again at the new address.
- README also says somewhere near the first use of the address that the old one keeps answering the CLI, the API and MCP, in one sentence.

## Tests

- New suite `test/site.test.mjs` against the plain test server, listed in the first group of `runs` in `test/run.mjs`. That server already has `SITE_URL` `https://locodeck.example.com` and `SITE_OLD_HOSTS` `old.locodeck.example.com`; `node:http` can send that `Host`.
- Every page path moves with its query, for `GET` and `HEAD`; another method does not move; the API, MCP, metadata, installers, SDK and a style sheet on the old host answer as on any host.
- Another host, a host that only ends in an old one, and the new address itself do not move. The unit cases of the decision (bad `SITE_URL`, spaces and case in the list, the new host in the list) call `worker/site.ts` directly.
- Every `public/*.html` is in both the page list and `run_worker_first`, so a page added later cannot be forgotten.
- `/` still carries the security headers of `public/_headers` and answers 304 to its own `ETag`.
- `iss` is the address the sign-in began at, for approve and deny (`test/oauth.test.mjs`).
