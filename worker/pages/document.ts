// The document around a public page: its title, the tags search engines, chat apps and AI readers look
// for, and its structured data. A page of the dashboard's own (home, pricing, terms, privacy) stands in
// public/index.html, so the app starts the same way everywhere; a page of site/ gets a small one.
// All of it is in the language that is spoken while it is written, with the addresses of that language.
import { language } from "../../public/js/i18n.js";
import { BASE, LANGUAGES, addressIn, directionOf } from "../../public/js/languages.js";
import { FOOT, hrefIn } from "../../public/js/site.js";
import { html, raw } from "../../public/js/ui/dom.js";
import shell from "../../public/index.html";
import type { Site } from "../site.ts";

export type Markup = { toString(): string };

export type Head = {
  // the address below the origin, without its language: "/docs/cli"
  path: string;
  title: string;
  description: string;
  // the kind of thing og:type calls it
  type?: "website" | "article";
  published?: string;
  updated?: string;
  // the address of the page's Markdown, when it has one
  markdown?: string;
  // the objects of its structured data
  data: object[];
};

// Who the pages belong to: the origin their addresses are written with, and the operator.
export type Owner = { origin: string; site: Site };

export const SITE_NAME = "locodeck";
export const ogImage = (path: string, tag: string = language()): string => `/og${addressIn(tag, path === "/" ? "/home" : path)}.png`;
/** The address of a page in the language that is spoken. */
export const addressOf = (path: string, { origin }: Owner, tag: string = language()): string => `${origin}${addressIn(tag, path)}`;

// "vi_VN" for vi, as og:locale wants it
const localeOf = (tag: string): string => {
  const { language: spoken, region } = new Intl.Locale(tag).maximize();
  return `${spoken}_${region}`;
};
const others = (): string[] => Object.keys(LANGUAGES).filter((tag) => tag !== language());

// The same page in every language, for search engines. Whoever reads none of them gets the English one.
const alternates = (path: string, owner: Owner): Markup =>
  html`${Object.keys(LANGUAGES).map((tag) => html`<link rel="alternate" hreflang="${tag}" href="${addressOf(path, owner, tag)}" />
    `)}<link rel="alternate" hreflang="x-default" href="${addressOf(path, owner, BASE)}" />`;

// What a page of public/index.html says about its language, and every link of a page that leads to another
// one, to the same language. Links that name a language themselves are left alone.
const spoken = (document: string): string => put(document, /<html lang="en">/, () => `<html lang="${language()}"${directionOf(language()) === "rtl" ? ' dir="rtl"' : ""}>`);
const linked = (markup: Markup): Markup =>
  raw(String(markup).replace(/<a [^>]*>/g, (tag) => (tag.includes(" hreflang=") ? tag : tag.replace(/ href="(\/[^"]*)"/, (_, href) => ` href="${hrefIn(language(), href)}"`))));

// Home already has the name in its title.
export const fullTitle = ({ path, title }: Pick<Head, "path" | "title">): string => (path === "/" ? title : `${title} | ${SITE_NAME}`);

// Inside a script element only "<" could end it or start a comment.
const script = (value: unknown): Markup => raw(JSON.stringify(value).replace(/</g, "\\u003c"));

// The browser reads the next page while the pointer rests on its link. It does not open it ahead: Cloudflare Web
// Analytics, which an instance may have, counts a page as seen from the moment its scripts run. A link into the app
// asks for the front page too. public/js/ahead.js does it where a browser has no rules like these.
const ahead = (): Markup => {
  const pages = ["/", ...FOOT.flatMap((name) => [`/${name}`, `/${name}/*`])].map((path) => addressIn(language(), path));
  const where = { and: [{ href_matches: [...new Set(["/", ...pages])] }, { not: { href_matches: "/*.md" } }, { not: { selector_matches: ":root[data-sparing] a" } }] };
  return html`<script type="speculationrules">${script({ prefetch: [{ where, eagerness: "moderate" }] })}</script>`;
};

function headTags(head: Head, owner: Owner): Markup {
  const { origin } = owner;
  const url = addressOf(head.path, owner);
  const image = `${origin}${ogImage(head.path)}`;
  const { type = "website" } = head;
  return html`<title>${fullTitle(head)}</title>
    <meta name="description" content="${head.description}" />
    <link rel="canonical" href="${url}" />
    ${alternates(head.path, owner)}
    ${head.markdown ? html`<link rel="alternate" type="text/markdown" href="${addressOf(head.markdown, owner)}" />` : ""}
    <meta property="og:type" content="${type}" />
    <meta property="og:site_name" content="${SITE_NAME}" />
    <meta property="og:locale" content="${localeOf(language())}" />
    ${others().map((tag) => html`<meta property="og:locale:alternate" content="${localeOf(tag)}" />`)}
    <meta property="og:url" content="${url}" />
    <meta property="og:title" content="${head.title}" />
    <meta property="og:description" content="${head.description}" />
    <meta property="og:image" content="${image}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${head.title}" />
    ${type === "article" ? html`${head.published ? html`<meta property="article:published_time" content="${head.published}" />` : ""}<meta property="article:modified_time" content="${head.updated}" />` : ""}
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${head.title}" />
    <meta name="twitter:description" content="${head.description}" />
    <meta name="twitter:image" content="${image}" />
    <script type="application/ld+json">${script({ "@context": "https://schema.org", "@graph": head.data })}</script>`;
}

// ---------- a page the app takes over ----------

// The parts of public/index.html that change: everything from the title to the icon, and what stands in
// #app until the app has started.
const GENERIC_HEAD = /<title>[\s\S]*?(?=<link rel="icon")/;
const BEFORE_STYLES = /(?=<link rel="preload")/;
const PLACEHOLDER = /<div id="app">[\s\S]*?<\/noscript>\s*<\/div>/;

function put(document: string, where: RegExp, replacement: () => string): string {
  if (!where.test(document)) throw new Error(`public/index.html has no place for ${where}`);
  return document.replace(where, replacement);
}

// The dashboard lives behind the # of the home page, so its addresses must never show the page that
// was sent with it. The old addresses of the pages (#/pricing) lead to the ones they have now, and a
// visitor who is signed in goes to their projects.
const start = (page: string, home: string): Markup => raw(`<script>
      {
        const to = (/^#(\\/[^?]*)/.exec(location.hash)?.[1] ?? "").replace(/(.)\\/$/, "$1");
        const root = document.documentElement;
        ${page === "/"
          ? `if (["/pricing", "/terms", "/privacy"].includes(to)) location.replace("${addressIn(language(), "")}" + to);
        else if ((to && to !== "/") || "signedIn" in root.dataset) root.dataset.app = "";`
          : `if (to && to !== "${page}") location.replace("${home}" + location.hash);`}
      }
    </script>
    `);

// `served` is what the app would ask the API for before it could draw the page (public/js/session.js).
export function appDocument(head: Head, owner: Owner, { main, served, modules }: { main: Markup; served: object; modules: string[] }): string {
  let document = put(shell, GENERIC_HEAD, () => `${headTags(head, owner)}\n    `);
  document = put(document, BEFORE_STYLES, () => String(start(head.path, hrefIn(language(), "/#/").slice(0, -2))));
  document = put(document, /(?=<\/head>)/, () => `${modules.map((path) => `  <link rel="modulepreload" href="${path}" />\n  `).join("")}  ${ahead()}\n  `);
  return put(
    spoken(document),
    PLACEHOLDER,
    () => String(html`<div id="app"><main class="view view--bare" id="served-page">${linked(main)}</main></div>
    <script type="application/json" id="served">${script({ page: head.path, ...served })}</script>`),
  );
}

// ---------- a page that is only read ----------

const STYLES = ["tokens", "base", "components", "site", "pages"];

// The lines of public/index.html that every document needs: the window, the colors, the theme.
const opening = (): string => {
  const at = shell.indexOf("<title>");
  const icon = /<link rel="icon"[\s\S]*?(?=<link rel="stylesheet")/.exec(shell);
  if (at === -1 || !icon) throw new Error("public/index.html has no title or icon");
  return `${shell.slice(0, at)}|HEAD|\n    ${icon[0]}`;
};

export function readingDocument(head: Head | null, owner: Owner, body: Markup, title = ""): string {
  const tags = head ? String(headTags(head, owner)) : String(html`<title>${title} | ${SITE_NAME}</title>\n    <meta name="robots" content="noindex" />`);
  return `${spoken(opening()).replace("|HEAD|", () => tags)}${STYLES.map((name) => `<link rel="stylesheet" href="/css/${name}.css" />`).join("\n    ")}
    <script type="module" src="/js/page.js"></script>
    ${ahead()}
  </head>
  <body>
    <div class="view view--bare">${linked(body)}</div>
  </body>
</html>
`;
}

// ---------- structured data ----------

const REPO = "https://github.com/dan-tech-academy/locodeck";
const homeOf = (owner: Owner): string => addressOf("/", owner);

export const organization = ({ origin }: Owner): object => ({
  "@type": "Organization",
  "@id": `${origin}/#organization`,
  name: SITE_NAME,
  url: `${origin}/`,
  logo: { "@type": "ImageObject", url: `${origin}/icon-512.png`, width: 512, height: 512 },
  sameAs: [REPO],
});

export const website = ({ origin }: Owner): object => ({
  "@type": "WebSite",
  "@id": `${origin}/#website`,
  name: SITE_NAME,
  url: `${origin}/`,
  inLanguage: Object.keys(LANGUAGES),
  publisher: { "@id": `${origin}/#organization` },
});

export type Offer = { name: string; price: string; priceCurrency: string; interval: string | null };

export const software = (owner: Owner, description: string, offers: Offer[]): object => ({
  "@type": "SoftwareApplication",
  "@id": `${owner.origin}/#software`,
  name: SITE_NAME,
  description,
  url: homeOf(owner),
  image: `${owner.origin}${ogImage("/")}`,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "Web, macOS, Linux, Windows",
  license: `${REPO}/blob/main/LICENSE`,
  sameAs: [REPO],
  publisher: { "@id": `${owner.origin}/#organization` },
  offers: offers.map(({ name, price, priceCurrency, interval }) => ({
    "@type": "Offer",
    name,
    price,
    priceCurrency,
    url: addressOf("/pricing", owner),
    ...(interval ? { priceSpecification: { "@type": "UnitPriceSpecification", price, priceCurrency, billingDuration: 1, unitCode: interval === "year" ? "ANN" : "MON" } } : {}),
  })),
});

export const faqPage = (owner: Owner, path: string, questions: { question: string; answer: string }[]): object => ({
  "@type": "FAQPage",
  "@id": `${addressOf(path, owner)}#questions`,
  mainEntity: questions.map(({ question, answer }) => ({ "@type": "Question", name: question, acceptedAnswer: { "@type": "Answer", text: answer } })),
});

export const breadcrumbs = (owner: Owner, trail: [name: string, path: string][]): object => ({
  "@type": "BreadcrumbList",
  itemListElement: [[SITE_NAME, "/"], ...trail].map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: addressOf(path, owner) })),
});
