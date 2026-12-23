# Public pages that search engines and AI assistants can read

Status: live since 2026-12-23. Open: the website and topics of the GitHub repository, and sending the sitemap in Google Search
Console, which only the owner can do.

## Outcome

Someone who has never heard of locodeck finds it on Google, or hears of it when they ask ChatGPT or Claude. The site
reaches the technical level that Tolgee, Localize, Lokalise, Crowdin, Phrase, Weblate, SimpleLocalize, Locize and Localazy
had when they were measured on 2026-12-23, with 50 real pages. The agreed picture of the result is
[the preview](../reports/261223-1157-advise-seo-geo-preview.html).

## Decisions

- Owner, 2026-12-23: four groups of pages (docs, formats and features, comparisons, blog). The front page and the prices
  stay short and get links and questions. The address stays, read from one setting. Every page has its own share image.
- Owner, 2026-12-23: merge and deploy without another question once the tests and a separate review pass.
- One source per page: a Markdown file in `site/` (see [site/README.md](../../site/README.md)). The page, its `.md`, `llms.txt`,
  `sitemap.xml`, the structured data and the share image all come from it.
- The Worker renders the pages. No framework and no build step are added.
- The pages exist where the public pages exist today: on an instance that names its operator. Any other instance answers
  as before.
- The four pages that were behind `#` get addresses of their own and arrive as finished HTML; the dashboard's scripts then
  take over the markup that is there. Old `#/pricing`, `#/terms` and `#/privacy` links lead to them.

## Parts

| Part | Files |
|---|---|
| Engine: Markdown, templates, machine files, home, prices, terms, privacy | `worker/pages/`, `public/js/`, `public/css/pages.css` |
| Docs, 16 pages | `site/docs/` |
| Formats 9 and features 8 | `site/formats/`, `site/features/` |
| Comparisons, 7 pages, from the rivals' own sites | `site/compare/` |
| Blog, 6 pages | `site/blog/` |
| Share images, IndexNow | `scripts/`, `public/og/` |
| MCP Registry | `server.json`, `.github/workflows/` |

## Done when

1. The 50 addresses answer 200 with their whole text without JavaScript, each with its own title, description, canonical address and one H1.
2. Each has its own 1200 × 630 share image and the tags X reads.
3. `sitemap.xml`, `robots.txt`, `llms.txt`, `llms-full.txt`, the `.md` versions and the structured data pass automatic checks.
4. Lighthouse on a phone: SEO 100 and Performance 95 or more for the front page, a format, a comparison, a docs page and a blog post.
5. The front page and the prices keep what they have. Old `#` links open the right page.
6. The docs on the site are the main ones; the README is shorter and links to them.
7. Bing takes the addresses through IndexNow, Google's verification record is in the DNS, the MCP Registry finds locodeck, and the GitHub repository has its website and topics.
8. The tests and a separate review pass, and the merged version is live and checked at locodeck.dantech.app.

## Out of scope

A promised rank, other languages, another name or domain, prices, plans, the translation model, ads, links bought, Product Hunt.
