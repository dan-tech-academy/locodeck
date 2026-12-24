# Move the hosted locodeck to locodeck.app

Status: live since 2026-12-24 as Worker version 23f850de-a85f-49dd-b042-7e3b070ba43d. Open: the sitemap in Search Console and the website of the GitHub repository, which only the owner can set.
Issue: https://github.com/dan-tech-academy/locodeck/issues/49

## Outcome

Everything of the hosted locodeck runs at `https://locodeck.app` and names that address. The two earlier addresses, `locodeck.dantech.app` and the `workers.dev` one, stay attached: pages there answer 301, programs go on.

## Decisions

- `www.locodeck.app` leads to the bare domain with a redirect rule of the zone, for every path.
- `locodeck.app` answers over https only, and lets search engines and AI crawlers in, as the earlier address does.
- Email comes from `no-reply@locodeck.app`. The earlier sender stays set up. `hello@locodeck.app` is the public contact, forwarded by Cloudflare Email Routing.
- Cloudflare Web Analytics is on for the new zone, as the privacy page says.
- The domain is not in `wrangler.jsonc`, since a route there turns the `workers.dev` address off.
- Version 0.4.1, because the MCP Registry takes no change to a version it has.

## Phases

1. Cloudflare: domains, https, redirect rule, email sending, email routing, Web Analytics.
2. Repository: README, `site/`, CLI default, SDK sample, `server.json`, tests.
3. Tests, a separate review, pull request, merge.
4. Deploy with the new `SITE_URL`, `SITE_OLD_HOSTS`, `EMAIL_FROM` and `SITE_CONTACT`, checked at 0% before it gets traffic.
5. Polar's webhook, MCP Registry, IndexNow, Search Console, live checks.

## Going back

Give traffic to the version before (`wrangler versions deploy f227c906-ba65-4be0-bacf-21acf25ed4d1@100%`): it holds the settings of the earlier address. Point Polar's webhook back to `https://locodeck.dantech.app/v1/billing/webhook`, which answers all along.

## Checked live

- 50 pages at `https://locodeck.app`: status, canonical address, share image and structured data name it; 124 links, none broken. Every page at both earlier addresses answers 301 to the same page with its query.
- API, CLI, SDK, MCP, installers and OAuth metadata answer at all three addresses, each naming itself.
- Google and GitHub take the new callback address. A test account signed up, logged in with a password, got a code and a reset link by email, pushed a file with the installed CLI, listed the MCP tools, and was deleted.
- Email from `no-reply@locodeck.app` and forwarding from `hello@locodeck.app`: delivered, with SPF, DKIM and DMARC passing.
- Polar delivered an earlier event again to the new webhook address: 200.
- Lighthouse on a phone: performance 99 and 100, everything else 100, on the home page and `/docs/mcp`.
- MCP Registry lists 0.4.1 with the new address as the latest. IndexNow took 50 addresses.
