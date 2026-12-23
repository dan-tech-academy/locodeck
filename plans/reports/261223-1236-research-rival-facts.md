# Facts about six rival translation tools

The seven pages in `site/compare/` are written and rest on the facts below. Every fact was read on 2026-12-23 at the product's own website, docs or public API. No review site was used. Prices are in US dollars unless a line says otherwise, without tax.

## Price examples

locodeck: Plus holds 100,000 words and costs $9 a month or $75.60 a year for each person, the owner included.

| Tool | 5 people, 100,000 words | 20 people, 100,000 words | How it was worked out |
|---|---|---|---|
| locodeck Plus | $45 a month, $378 a year | $180 a month, $1,512 a year | 5 or 20 times $9 and $75.60 |
| Tolgee Translate | $119 a month, $1,188 a year | the same | Its plan for 100,000 hosted words, unlimited seats |
| Localize | from $25,000 a year | from $25,000 a year | Only a starting price is public |
| Lokalise Growth | $379 a month billed yearly, $4,548 a year | the same, up to 10 advanced seats | 100,000 words imported are 100,000 processed words. Explorer has 60,000 a year |
| Crowdin Pro | $89 a month, $900 a year in up to 5 languages; $108 and $1,090 from 6 | the same | Crowdin counts without the base language: 100,000 words are 80,000 at most in up to 5 languages, which Pro includes, and more from 6, which takes the step to 100K. Managers are extra |
| Weblate 40k | €70 a month, €700 a year | the same | 5 words for each string give 20,000 hosted strings |
| SimpleLocalize | Developer, $15 a month, $144 a year | Team, $39 a month, $420 a year | 5 words for each key and 10 languages give 2,000 keys |

Where the cheaper side changes, at 100,000 words:

- Tolgee by the month: 13 people cost $117 on locodeck, 14 cost $126, against $119. By the year: 15 people cost $1,134, 16 cost $1,209.60, against $1,188.
- Crowdin in up to 5 languages by the month: 9 people cost $81, 10 cost $90, against $89. By the year: 11 people cost $831.60, 12 cost $907.20, against $900.
- Crowdin from 6 languages by the month: 11 people cost $99, 12 cost $108, against $108. By the year: 14 people cost $1,058.40, 15 cost $1,134, against $1,090.
- SimpleLocalize with 2 languages: 10,000 keys, which is Team with 4,000 extra keys for $79 a month, against $45 for 5 people on locodeck.

The numbers were worked out by hand and a second time by a script.

## Tolgee

| Fact | Source |
|---|---|
| Free: 30,000 hosted words, 3 seats. Paid cloud plans: unlimited seats | https://tolgee.io/pricing |
| At 100,000 words: Translate $119 a month or $1,188 a year, Optimise $220 or $2,148, Manage $480 or $4,800 | https://tolgee.io/pricing and https://app.tolgee.io/v2/public/billing/plans |
| Glossary from Translate. QA checks, translation memory and branching from Optimise. Single sign-on on Enterprise | the same two pages |
| A hosted word is a word in the base texts or in any translation | https://tolgee.io/pricing |
| Web and mobile SDKs, Figma plugin, MCP | https://tolgee.io/pricing |
| Self-hosted: free Docker image up to 10 seats. A license adds seats, single sign-on, branching, QA checks, webhooks, glossaries, memory and the AI translator | https://tolgee.io/pricing/self-hosted |
| AI translator uses models of Anthropic and OpenAI, with screenshots, descriptions and context | https://docs.tolgee.io/platform/translation_process/ai_translator |
| MCP server, sign-in or API key, cloud and self-hosted | https://docs.tolgee.io/platform/integrations/mcp_server/setup |
| QA checks with spelling and grammar | https://docs.tolgee.io/platform/translation_process/qa_checks |
| In-context editing with the SDK and a browser extension | https://docs.tolgee.io/js-sdk/in-context |
| Export formats, ICU kept in its JSON | https://docs.tolgee.io/platform/supported_formats and https://docs.tolgee.io/platform/projects_and_organizations/export |
| ISO 27001 certified | https://tolgee.io/info-security-policy |

## Localize

| Fact | Source |
|---|---|
| Custom plans from $25,000 a year. The quote depends on content volume, page views, languages, projects, compliance and review | https://localizejs.com/pricing |
| Translated titles and meta descriptions, hreflang tags, SAML sign-on, SOC 2 Type II, HIPAA, customer success manager | https://localizejs.com/pricing |
| Professional translation is billed separately | https://localizejs.com/pricing |
| A script finds the texts of a page and swaps in translations. Cloud-based | https://localizejs.com/products/web and https://developers.localizejs.com/docs/introduction-to-localize |
| Claude, GPT and DeepL engines, a quality score | https://help.localizejs.com/docs/localize-ai-suite |
| On-Page Editor, Translation QA step | https://help.localizejs.com/docs/on-page-editor and https://help.localizejs.com/docs/translation-qa |
| Glossary, translation memory | https://help.localizejs.com/docs/glossary and https://help.localizejs.com/docs/advanced-translation-memory |
| Imports and exports files. Its PO sample uses the source sentence as `msgid`, its XLIFF sample an internal ID | https://developers.localizejs.com/docs/import-export-for-web, https://developers.localizejs.com/docs/po-import-export and https://developers.localizejs.com/docs/xliff-import-export |
| CLI | https://developers.localizejs.com/docs/localize-cli |

The PO and XLIFF samples from its docs were run through `worker/formats.ts`: the PO file gives the source sentence as the key, the XLIFF file gives the internal ID.

## Lokalise

| Fact | Source |
|---|---|
| Explorer $149, Growth $379, Advanced $1,049 a month, billed yearly. By the month, Explorer $169 and Growth $439. 14-day trial | https://lokalise.com/pricing/ |
| Processed words a year: 60K, 225K, 1M. Advanced seats: 5, 10, 15. Standard seats and hosted words unlimited | https://lokalise.com/pricing/ |
| Tasks on every plan. Glossary, memory and in-context editors from Growth. Branching and style guide from Advanced. SAML on Enterprise | https://lokalise.com/pricing/ |
| Free for open source non-profit projects | https://lokalise.com/pricing/ |
| First imports, translations and updates count as processed words. Downloads do not | https://docs.lokalise.com/en/articles/11775990-understanding-processed-words-how-lokalise-measures-usage |
| Standard AI is Google Translate and DeepL. Pro AI is GPT, Claude and Gemini with context | https://docs.lokalise.com/en/articles/11776521-what-is-standard-ai-mt-and-pro-ai |
| MCP server with OAuth or a token | https://docs.lokalise.com/en/articles/13547066-setting-up-and-using-the-lokalise-mcp-server |
| QA checks with spelling, grammar, HTML, links and numbers | https://docs.lokalise.com/en/articles/2564656-qa-checks |
| SOC 2 Type II, ISO 27001, ISO 27017. On-premises and private cloud are not supported | https://lokalise.com/product/security/ |
| File formats | https://docs.lokalise.com/en/collections/2909229-supported-file-formats |

## Crowdin

| Fact | Source |
|---|---|
| Free: 40K hosted words, 1 private project. Pro with 100K: $108 a month or $1,090 a year. Team from $450 a month, annual billing only | https://crowdin.com/pricing |
| Translators unlimited on paid plans. No managers included on Pro, 5 on Team | https://crowdin.com/pricing |
| QA checks, glossary, translation memory and Crowdin AI on every plan. In-context, webhooks and custom checks from Team. SAML on Business | https://crowdin.com/pricing |
| Hosted words are source words times target languages | https://crowdin.com/pricing |
| 700+ apps and integrations, translation agencies | https://store.crowdin.com/ |
| Free for open source projects on request, if they have no related commercial product | https://crowdin.com/page/open-source-project-setup-request |
| AI providers by own key or managed by Crowdin. Prompts with glossary and screenshots | https://support.crowdin.com/ai-providers/ and https://support.crowdin.com/ai-prompts/ |
| MCP server with OAuth or a token | https://support.crowdin.com/developer/crowdin-mcp-server/ |
| Downloads as a ZIP, in the format of the source file by default | https://support.crowdin.com/downloading-translations/ and https://support.crowdin.com/supported-formats/ |
| ISO/IEC 27001 | https://crowdin.com/security |

## Weblate

| Fact | Source |
|---|---|
| 10k strings €47 a month or €470 a year, 40k strings €70 or €700. Same features on every plan, unlimited translators | https://weblate.org/en/hosting/ |
| Hosted strings are source strings times translation languages plus one | https://weblate.org/en/hosting/ |
| Free Libre plan for public projects. Single sign-on on dedicated instances | https://weblate.org/en/hosting/ |
| Self-hosting needs no paid license, support is optional | https://weblate.org/en/hosting/ and https://weblate.org/en/support/ |
| Git integration, screenshots, nearby strings, glossary, memory, list of formats without `.xcstrings` | https://weblate.org/en/features/ |
| OpenAI, Anthropic, DeepL and others, which you connect | https://docs.weblate.org/en/latest/admin/machine.html |
| Quality checks and automatic fixups | https://docs.weblate.org/en/latest/user/checks.html |
| Glossary, translation memory | https://docs.weblate.org/en/latest/user/glossary.html and https://docs.weblate.org/en/latest/admin/memory.html |
| Single sign-on when self-hosted | https://docs.weblate.org/en/latest/admin/auth.html |
| GPLv3 or later | https://docs.weblate.org/en/latest/contributing/license.html |

## SimpleLocalize

| Fact | Source |
|---|---|
| Free: 500 keys, 1 member. Developer $15 a month or $144 a year, 2,000 keys, 5 members. Team $39 or $420, 6,000 keys, 25 members. Business $129 or $1,188, 15,000 keys, 100 members | https://simplelocalize.io/pricing/ |
| Team with 4,000 extra keys is $79 a month | https://simplelocalize.io/pricing/ with the option chosen |
| QA checks and glossary from Developer, memory from Team, SAML on Business. MCP on every plan. Open source CLI, hosting on a CDN, mobile SDKs, integrations | https://simplelocalize.io/pricing/ |
| Its own example: 500 keys of about 5 words in 10 languages are about 25,000 words | https://simplelocalize.io/pricing/ |
| AI translation with context, glossary and screenshots. Its own AI runs the QA checks before saving | https://simplelocalize.io/docs/general/auto-translation/ |
| MCP with OAuth or a key | https://simplelocalize.io/docs/integrations/model-context-protocol/ |
| The in-context script gave way to a Chrome extension | https://simplelocalize.io/docs/integrations/in-context-editor/ |
| Over 30 kinds of QA checks, AI fixes | https://simplelocalize.io/docs/translation-editor/qa-checks/ |
| Formats and export | https://simplelocalize.io/docs/general/file-formats/ and https://simplelocalize.io/docs/general/export-translations/ |

## Not verified

Left out of the pages:

- Tolgee: "more than 45 MCP tools". Its usage page lists 26, so the page gives no number.
- Crowdin: SOC 2 was not seen.
- Weblate and SimpleLocalize: no certification was seen, and the pages say nothing about it.
- Weblate: that commits credit each translator was not found on the pages read.
- Lokalise: the price of extra processed words is not shown.
- CSV, PO and XLIFF exports of Tolgee, Lokalise and SimpleLocalize were not tried with locodeck, which wants a `key,text` header in CSV. The pages name only JSON and app files for moving.
- No export of a real account was tried for any rival. The formats come from their docs.

On the pages, worded as not found:

- Weblate and Localize: an MCP server.
- Weblate: in-context editing in a running app.
- Crowdin and SimpleLocalize: a self-hosted version.

Worth knowing:

- Tolgee's blog has a post about a security incident in December 2026. It was not read and the page does not mention it.
- SimpleLocalize showed dollars in the browser, while the structured data of the page has the same numbers in euros. Tolgee shows euros first and has a switch for dollars.
- The ratio of 5 words for each string or key is SimpleLocalize's own example. The Weblate page uses it too and says so.

## Unresolved questions

None that block the pages. Prices change, so the day in `checked` should move only after someone reads the sources again.
