// Home, pricing, terms and privacy: pages the dashboard draws itself (public/js/views/), drawn here
// first, so that they read whole without JavaScript.
import "../i18n.ts";
import { homeFaq, landingPage } from "../../public/js/views/landing.js";
import { LEGAL_UPDATED, legalPage } from "../../public/js/views/legal.js";
import { pricingFaq, pricingPage } from "../../public/js/views/pricing.js";
import { WELCOME_CREDITS, decimalAmount, priceLabel, priceList } from "../../public/js/plans.js";
import type { AuthConfig } from "../routes/auth.ts";
import type { PlanCatalog } from "../billing.ts";
import { SITE_NAME, appDocument, breadcrumbs, faqPage, organization, software, website, type Head, type Offer, type Owner } from "./document.ts";

type Entry = Omit<Head, "data"> & { updated: string };

const ENTRIES: Record<string, Entry> = {
  "/": {
    path: "/",
    title: "locodeck: open source translation management for apps",
    description: "Keep your app's texts in one place, fill the gaps with AI and fix them in the running app. REST API, CLI and MCP server. Free up to 20,000 words.",
    updated: "2026-12-24",
    markdown: "/index.md",
  },
  "/pricing": {
    path: "/pricing",
    title: "Pricing: free, then $9 a month",
    description: "20,000 words are free for one person. Plus holds 100,000 words for $9 a month, Pro any number for $29. Or host locodeck yourself for nothing.",
    updated: "2026-12-24",
    markdown: "/pricing.md",
  },
  "/terms": {
    path: "/terms",
    title: "Terms of service",
    description: "The terms of locodeck in plain words: your texts stay yours, plans can be cancelled any time, and the code is open under the MIT license.",
    updated: LEGAL_UPDATED["/terms"],
  },
  "/privacy": {
    path: "/privacy",
    title: "Privacy policy",
    description: "Who sees what in locodeck: which data it keeps, for how long, who else gets it, and how to take it with you. No ads, no cookies, nothing sold.",
    updated: LEGAL_UPDATED["/privacy"],
  },
};
export const APP_PAGES = Object.keys(ENTRIES);
export const appPage = (path: string): Entry => ENTRIES[path];

const VIEWS: Record<string, string> = { "/": "landing", "/pricing": "pricing", "/terms": "legal", "/privacy": "legal" };

type PlanPrice = { amount: number; currency: string; interval: string | null } | null;
type PlanRow = PlanCatalog["plans"][number];

// Every price the catalog knows, as offers; what has no price is no offer. Without a catalog, the
// free plan alone.
function offersOf(catalog: PlanCatalog | null): Offer[] {
  const { plans } = priceList(catalog ?? { enabled: false, plans: [{ id: "free", name: "Free" }] });
  return plans.flatMap((plan: PlanRow) =>
    [plan.price, plan.yearly?.price ?? null].flatMap((price: PlanPrice) =>
      price ? [{ name: plan.name, price: decimalAmount(price.amount, price.currency), priceCurrency: price.currency.toUpperCase(), interval: price.interval }] : [],
    ),
  );
}

// `catalog` is what GET /v1/billing/plans answers, for the pricing page. One that lacks a price is not
// handed to the browser, which then asks for it itself.
export function appPageDocument(path: string, owner: Owner, config: AuthConfig, catalog: PlanCatalog | null = null): string {
  const entry = ENTRIES[path];
  const { title, description } = entry;
  const data: object[] = [organization(owner), website(owner)];
  if (path === "/") {
    data.push(software(owner, description, offersOf(null)), faqPage(owner, path, homeFaq()));
  } else {
    const url = `${owner.origin}${path}`;
    data.push({ "@type": "WebPage", "@id": url, url, name: title, description, inLanguage: "en", dateModified: entry.updated, isPartOf: { "@id": `${owner.origin}/#website` } });
    data.push(breadcrumbs(owner, [[title.split(":")[0], path]]));
  }
  if (path === "/pricing") data.push(software(owner, ENTRIES["/"].description, offersOf(catalog)), faqPage(owner, path, pricingFaq()));

  const whole = catalog && (!catalog.enabled || (catalog.plans.every((plan) => plan.price && (!plan.yearly || plan.yearly.price)) && catalog.credit_packs.every((pack) => pack.price)));
  return appDocument({ ...entry, data }, owner, {
    main: path === "/" ? landingPage(owner.site) : path === "/pricing" ? pricingPage({ catalog, site: owner.site }) : legalPage(path, owner.site, config),
    served: { config, ...(whole ? { catalog } : {}) },
    modules: ["/js/site.js", "/js/plans.js", "/js/router.js", `/js/views/${VIEWS[path]}.js`],
  });
}

// ---------- the same as Markdown ----------

const faqText = (faq: { question: string; answer: string }[]): string => faq.map(({ question, answer }) => `### ${question}\n\n${answer}`).join("\n\n");

export function homeMarkdown({ origin }: Owner): string {
  return `# ${SITE_NAME}

> ${ENTRIES["/"].description}

locodeck is a translation management system for apps, open source under the MIT license. Use the hosted one at ${origin} or run your own on Cloudflare Workers.

- Push and pull files with the CLI: \`curl -fsSL ${origin}/install.sh | sh\`
- Connect an AI agent to the MCP server: ${origin}/mcp
- Call the REST API, described at ${origin}/v1/openapi.json
- Sign up free: ${origin}/#/signup

## Good to know

${faqText(homeFaq())}

Every page of the site is listed at ${origin}/llms.txt
`;
}

export function pricingMarkdown(catalog: PlanCatalog, { origin }: Owner): string {
  const { plans, packs } = priceList(catalog);
  const figure = (value: number | null) => (value === null ? "Unlimited" : value.toLocaleString("en-US"));
  // what one way of paying costs: a dash where it is not sold, words where Polar did not say it now
  const cost = (sold: { price: PlanPrice; seat_price: PlanPrice } | null, part: "price" | "seat_price") =>
    sold && !sold.price ? "not known right now" : priceLabel(sold?.[part]) || "-";
  const rows: [string, (plan: PlanRow) => string][] = [
    ["By the month", (p) => cost(p, "price")],
    ["Each person invited, by the month", (p) => cost(p, "seat_price")],
    ["By the year", (p) => cost(p.yearly, "price")],
    ["Each person invited, by the year", (p) => cost(p.yearly, "seat_price")],
    ["Words", (p) => figure(p.words)],
    ["AI credits a month", (p) => figure(p.monthly_credits)],
    ["API keys per project", (p) => figure(p.api_keys_per_project)],
  ];
  const sold = packs.map((p: { credits: number; price: PlanPrice }) => `${figure(p.credits)} credits for ${priceLabel(p.price) || "a price not known right now"}`).join(", ");
  return `# ${ENTRIES["/pricing"].title}

> ${ENTRIES["/pricing"].description}

Plans differ in size, not in features: every one has the glossary, review, the API and the MCP server. Free is for one person. The price of a plan includes its owner.

| | ${plans.map((p: PlanRow) => p.name).join(" | ")} |
|---|${plans.map(() => "---").join("|")}|
${rows.map(([name, cell]) => `| ${name} | ${plans.map(cell).join(" | ")} |`).join("\n")}

Every account starts with ${figure(WELCOME_CREDITS)} AI credits, which do not expire. One credit translates one word into one language.${sold ? ` Credit packs: ${sold}.` : ""}

## Good to know

${faqText(pricingFaq())}

Sign up: ${origin}/#/signup
`;
}
