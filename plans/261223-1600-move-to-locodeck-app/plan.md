# Move the hosted locodeck to locodeck.app

Status: in progress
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
