// The document around a public page: its title, the tags search engines, chat apps and AI readers look
// for, and its structured data. A page of the dashboard's own (home, pricing, terms, privacy) stands in
// public/index.html, so the app starts the same way everywhere; a page of site/ gets a small one.
import { html, raw } from "../../public/js/ui/dom.js";
import shell from "../../public/index.html";
import type { Site } from "../site.ts";

export type Markup = { toString(): string };

export type Head = {
  // the address below the origin: "/docs/cli"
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
export const ogImage = (path: string): string => `/og${path === "/" ? "/home" : path}.png`;

// Home already has the name in its title.
export const fullTitle = ({ path, title }: Pick<Head, "path" | "title">): string => (path === "/" ? title : `${title} | ${SITE_NAME}`);

// Inside a script element only "<" could end it or start a comment.
const script = (value: unknown): Markup => raw(JSON.stringify(value).replace(/</g, "\\u003c"));

function headTags(head: Head, { origin }: Owner): Markup {
  const url = `${origin}${head.path === "/" ? "/" : head.path}`;
  const image = `${origin}${ogImage(head.path)}`;
  const { type = "website" } = head;
  return html`<title>${fullTitle(head)}</title>
    <meta name="description" content="${head.description}" />
    <link rel="canonical" href="${url}" />
    ${head.markdown ? html`<link rel="alternate" type="text/markdown" href="${origin}${head.markdown}" />` : ""}
    <meta property="og:type" content="${type}" />
    <meta property="og:site_name" content="${SITE_NAME}" />
    <meta property="og:locale" content="en_US" />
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
const start = (page: string): Markup => raw(`<script>
      {
        const to = (/^#(\\/[^?]*)/.exec(location.hash)?.[1] ?? "").replace(/(.)\\/$/, "$1");
        const root = document.documentElement;
        ${page === "/"
          ? `if (["/pricing", "/terms", "/privacy"].includes(to)) location.replace(to);
        else if ((to && to !== "/") || "signedIn" in root.dataset) root.dataset.app = "";`
          : `if (to && to !== "${page}") location.replace("/" + location.hash);`}
      }
    </script>
    `);

// `served` is what the app would ask the API for before it could draw the page (public/js/session.js).
export function appDocument(head: Head, owner: Owner, { main, served, modules }: { main: Markup; served: object; modules: string[] }): string {
  let document = put(shell, GENERIC_HEAD, () => `${headTags(head, owner)}\n    `);
  document = put(document, BEFORE_STYLES, () => String(start(head.path)));
  document = put(document, /(?=<\/head>)/, () => modules.map((path) => `  <link rel="modulepreload" href="${path}" />\n  `).join(""));
  return put(
    document,
    PLACEHOLDER,
    () => String(html`<div id="app"><main class="view view--bare" id="served-page">${main}</main></div>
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

export function readingDocument(head: Head | null, owner: Owner, main: Markup, title = ""): string {
  const tags = head ? String(headTags(head, owner)) : String(html`<title>${title} | ${SITE_NAME}</title>\n    <meta name="robots" content="noindex" />`);
  return `${opening().replace("|HEAD|", () => tags)}${STYLES.map((name) => `<link rel="stylesheet" href="/css/${name}.css" />`).join("\n    ")}
    <script type="module" src="/js/page.js"></script>
  </head>
  <body>
    <main class="view view--bare">${main}</main>
  </body>
</html>
`;
}

// ---------- structured data ----------

const REPO = "https://github.com/dan-tech-academy/locodeck";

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
  inLanguage: "en",
  publisher: { "@id": `${origin}/#organization` },
});

export type Offer = { name: string; price: string; priceCurrency: string; interval: string | null };

export const software = ({ origin }: Owner, description: string, offers: Offer[]): object => ({
  "@type": "SoftwareApplication",
  "@id": `${origin}/#software`,
  name: SITE_NAME,
  description,
  url: `${origin}/`,
  image: `${origin}${ogImage("/")}`,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "Web, macOS, Linux, Windows",
  license: `${REPO}/blob/main/LICENSE`,
  sameAs: [REPO],
  publisher: { "@id": `${origin}/#organization` },
  offers: offers.map(({ name, price, priceCurrency, interval }) => ({
    "@type": "Offer",
    name,
    price,
    priceCurrency,
    url: `${origin}/pricing`,
    ...(interval ? { priceSpecification: { "@type": "UnitPriceSpecification", price, priceCurrency, billingDuration: 1, unitCode: interval === "year" ? "ANN" : "MON" } } : {}),
  })),
});

export const faqPage = ({ origin }: Owner, path: string, questions: { question: string; answer: string }[]): object => ({
  "@type": "FAQPage",
  "@id": `${origin}${path}#questions`,
  mainEntity: questions.map(({ question, answer }) => ({ "@type": "Question", name: question, acceptedAnswer: { "@type": "Answer", text: answer } })),
});

export const breadcrumbs = ({ origin }: Owner, trail: [name: string, path: string][]): object => ({
  "@type": "BreadcrumbList",
  itemListElement: [[SITE_NAME, "/"], ...trail].map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: `${origin}${path}` })),
});
