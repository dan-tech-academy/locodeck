// Home, pricing, terms and privacy: pages the dashboard draws itself (public/js/views/), drawn here
// first, so that they read whole without JavaScript.
import "../i18n.ts";
import { language, numberLocale, t } from "../../public/js/i18n.js";
import { hrefIn } from "../../public/js/site.js";
import { homeFaq, landingPage } from "../../public/js/views/landing.js";
import { legalPage, legalUpdated } from "../../public/js/views/legal.js";
import { pricingFaq, pricingPage } from "../../public/js/views/pricing.js";
import { WELCOME_CREDITS, decimalAmount, priceLabel, priceList } from "../../public/js/plans.js";
import type { AuthConfig } from "../routes/auth.ts";
import type { PlanCatalog } from "../billing.ts";
import { SITE_NAME, addressOf, appDocument, breadcrumbs, faqPage, organization, software, website, type Head, type Offer, type Owner } from "./document.ts";

type Entry = Omit<Head, "data" | "title" | "description"> & { updated: string };

const ENTRIES: Record<string, Entry> = {
  "/": {
    path: "/",
    updated: "2026-12-24",
    markdown: "/index.md",
  },
  "/pricing": {
    path: "/pricing",
    updated: "2026-12-24",
    markdown: "/pricing.md",
  },
  "/terms": {
    path: "/terms",
    updated: legalUpdated("/terms"),
  },
  "/privacy": {
    path: "/privacy",
    updated: legalUpdated("/privacy"),
  },
};
export const APP_PAGES = Object.keys(ENTRIES);
// With what search results and link previews show of the page.
export function appPage(path: string, config?: AuthConfig): Entry & Pick<Head, "title" | "description"> {
  const name = `head.${path === "/" ? "home" : path.slice(1)}`;
  const updated = path === "/privacy" ? legalUpdated(path, config) : ENTRIES[path].updated;
  return { ...ENTRIES[path], updated, title: t(`${name}.title`), description: t(`${name}.description`) };
}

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
  const entry = appPage(path, config);
  const { title, description } = entry;
  const data: object[] = [organization(owner), website(owner)];
  if (path === "/") {
    data.push(software(owner, description, offersOf(null)), faqPage(owner, path, homeFaq()));
  } else {
    const url = addressOf(path, owner);
    data.push({ "@type": "WebPage", "@id": url, url, name: title, description, inLanguage: language(), dateModified: entry.updated, isPartOf: { "@id": `${owner.origin}/#website` } });
    data.push(breadcrumbs(owner, [[title.split(":")[0], path]]));
  }
  if (path === "/pricing") data.push(software(owner, appPage("/").description, offersOf(catalog)), faqPage(owner, path, pricingFaq()));

  const whole = catalog && (!catalog.enabled || (catalog.plans.every((plan) => plan.price && (!plan.yearly || plan.yearly.price)) && catalog.credit_packs.every((pack) => pack.price)));
  return appDocument({ ...entry, data }, owner, {
    main: path === "/" ? landingPage(owner.site) : path === "/pricing" ? pricingPage({ catalog, site: owner.site }) : legalPage(path, owner.site, config),
    served: { config, ...(whole ? { catalog } : {}) },
    modules: ["/js/site.js", "/js/plans.js", "/js/router.js", `/js/views/${VIEWS[path]}.js`],
  });
}

// ---------- the same as Markdown ----------

const faqText = (faq: { question: string; answer: string }[]): string => faq.map(({ question, answer }) => `### ${question}\n\n${answer}`).join("\n\n");

export function homeMarkdown(owner: Owner): string {
  const { origin } = owner;
  return `# ${SITE_NAME}

> ${appPage("/").description}

${t("md.about", { origin })}

- ${t("md.cli")}: \`curl -fsSL ${origin}/install.sh | sh\`
- ${t("md.mcp")}: ${origin}/mcp
- ${t("md.api", { url: `${origin}/v1/openapi.json` })}
- ${t("md.signUp")}: ${origin}${hrefIn(language(), "/#/signup")}

## ${t("md.good")}

${faqText(homeFaq())}

${t("md.all", { url: addressOf("/llms.txt", owner) })}
`;
}

export function pricingMarkdown(catalog: PlanCatalog, { origin }: Owner): string {
  const { title, description } = appPage("/pricing");
  const { plans, packs } = priceList(catalog);
  const figure = (value: number | null) => (value === null ? t("plan.unlimited") : value.toLocaleString(numberLocale()));
  // what one way of paying costs: a dash where it is not sold, words where Polar did not say it now
  const cost = (sold: { price: PlanPrice; seat_price: PlanPrice } | null, part: "price" | "seat_price") =>
    sold && !sold.price ? t("md.price.unknown") : priceLabel(sold?.[part]) || "-";
  const rows: [string, (plan: PlanRow) => string][] = [
    [t("md.price.month"), (p) => cost(p, "price")],
    [t("md.price.seatMonth"), (p) => cost(p, "seat_price")],
    [t("md.price.year"), (p) => cost(p.yearly, "price")],
    [t("md.price.seatYear"), (p) => cost(p.yearly, "seat_price")],
    [t("md.price.words"), (p) => figure(p.words)],
    [t("plan.credits"), (p) => figure(p.monthly_credits)],
    [t("md.price.apiKeys"), (p) => figure(p.api_keys_per_project)],
  ];
  const sold = packs.map((p: { credits: number; price: PlanPrice }) => t("md.pack", { n: p.credits, price: priceLabel(p.price) || t("md.price.unknown") })).join(", ");
  return `# ${title}

> ${description}

${t("md.plans")}

| | ${plans.map((p: PlanRow) => p.name).join(" | ")} |
|---|${plans.map(() => "---").join("|")}|
${rows.map(([name, cell]) => `| ${name} | ${plans.map(cell).join(" | ")} |`).join("\n")}

${t("md.credits", { n: WELCOME_CREDITS })}${sold ? ` ${t("md.packs", { packs: sold })}` : ""}

## ${t("md.good")}

${faqText(pricingFaq())}

${t("md.signUpNow")}: ${origin}${hrefIn(language(), "/#/signup")}
`;
}
