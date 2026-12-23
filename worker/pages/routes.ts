// The public pages (worker/site.ts says which instances have them), sent whole so that they read without
// JavaScript: the pages of site/ under their kind, the four pages of the app, and what programs read of
// them. An instance without them opens on the dashboard, sends /pricing, /terms and /privacy there too, and
// answers 404 for the rest.
import { Hono, type Context } from "hono";
import { planCatalog } from "../billing.ts";
import { authConfig } from "../routes/auth.ts";
import { siteOf, webAddress, webOrigin } from "../site.ts";
import { sha256hex } from "../util.ts";
import type { Bindings, Variables } from "../types.ts";
import { APP_PAGES, appPageDocument, homeMarkdown, pricingMarkdown } from "./app-pages.ts";
import type { Owner } from "./document.ts";
import { KIND_IDS, type Library } from "./library.ts";
import { llmsFullTxt, llmsTxt, pageMarkdown, robotsTxt, sitemapXml } from "./machine.ts";
import { notFoundDocument, pageDocument } from "./templates.ts";

type Env = { Bindings: Bindings; Variables: Variables };
type Ctx = Context<Env>;

export const pageRoutes = new Hono<Env>();

// Bundled as text, which only the Worker can load.
const libraryOf = async ({ origin }: Owner): Promise<Library> => (await import("./content.ts")).siteLibrary(origin);

// The addresses in the pages are written with SITE_URL, so every other host the instance answers at
// names the one address search engines should keep.
function ownerOf(c: Ctx): Owner | null {
  const site = siteOf(c.env);
  return site && { site, origin: webAddress(c.env.SITE_URL)?.origin ?? webOrigin(c.req.url) };
}

const TYPES = { html: "text/html", md: "text/markdown", txt: "text/plain", xml: "application/xml" };

// The headers public/_headers gives files, for what the Worker answers itself.
const HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  "cache-control": "public, max-age=0, must-revalidate",
};

async function send(c: Ctx, owner: Owner, type: keyof typeof TYPES, body: string, { status = 200, page = "" } = {}): Promise<Response> {
  const headers = new Headers(HEADERS);
  headers.set("content-type", `${TYPES[type]}; charset=utf-8`);
  const etag = `"${(await sha256hex(body)).slice(0, 32)}"`;
  headers.set("etag", etag);
  // `page` is the address of the page this is, in one of its two forms
  if (page) headers.set("vary", "accept");
  if (page && type === "md") headers.set("link", `<${owner.origin}${page}>; rel="canonical"`);
  if (new URL(c.req.url).host !== new URL(owner.origin).host) headers.set("x-robots-tag", "noindex");
  const known = (c.req.header("if-none-match") ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, ""));
  if (status === 200 && known.includes(etag)) return new Response(null, { status: 304, headers });
  return new Response(body, { status, headers });
}

// Whether the reader would rather have Markdown than a web page, as AI agents do: the one it rates
// higher, or names first where it rates both the same.
export function prefersMarkdown(accept: string): boolean {
  const kinds = accept.split(",").map((part) => {
    const [type, ...settings] = part.split(";").map((piece) => piece.trim().toLowerCase());
    const rated = settings.find((setting) => setting.startsWith("q="));
    return { type, q: rated ? Number(rated.slice(2)) || 0 : 1 };
  });
  const best = kinds.filter(({ type, q }) => q > 0 && (type === "text/markdown" || type === "text/html")).sort((a, b) => b.q - a.q)[0];
  return best?.type === "text/markdown";
}
const wantsMarkdown = (c: Ctx): boolean => prefersMarkdown(c.req.header("accept") ?? "");

// ---------- the pages of the app ----------

// Prices come from Polar, and a page does not stand still for them longer than this. Without them the
// browser asks for them itself.
const PATIENCE_MS = 1200;
const catalogFor = (c: Ctx) => planCatalog(c.env, { patience: PATIENCE_MS, keep: (asked) => c.executionCtx.waitUntil(asked) });

for (const path of APP_PAGES) {
  const markdown = async (c: Ctx, owner: Owner) => (path === "/" ? homeMarkdown(owner) : pricingMarkdown(await catalogFor(c), owner));
  const readable = path === "/" || path === "/pricing";
  pageRoutes.get(path, async (c, next) => {
    const owner = ownerOf(c);
    if (!owner) return path === "/" ? next() : c.redirect(`/#${path}`, 302);
    if (readable && wantsMarkdown(c)) return send(c, owner, "md", await markdown(c, owner), { page: path });
    const catalog = path === "/pricing" ? await catalogFor(c) : null;
    return send(c, owner, "html", appPageDocument(path, owner, authConfig(c.env, c.req.url), catalog), { page: readable ? path : "" });
  });
  if (!readable) continue;
  pageRoutes.get(path === "/" ? "/index.md" : `${path}.md`, async (c, next) => {
    const owner = ownerOf(c);
    return owner ? send(c, owner, "md", await markdown(c, owner), { page: path }) : next();
  });
}

// ---------- the pages of site/ ----------

async function sitePage(c: Ctx, next: () => Promise<void>): Promise<Response | void> {
  const owner = ownerOf(c);
  if (!owner) return next();
  const library = await libraryOf(owner);
  const asked = c.req.path;
  const path = asked.replace(/\.md$/, "");
  const page = library.at(path);
  if (!page) return next();
  if (path !== asked || wantsMarkdown(c)) return send(c, owner, "md", pageMarkdown(page, library, owner), { page: path });
  return send(c, owner, "html", pageDocument(page, library, owner), { page: path });
}
for (const kind of KIND_IDS) for (const path of [`/${kind}`, `/${kind}.md`, `/${kind}/:name`]) pageRoutes.get(path, sitePage);

// ---------- what programs read ----------

const FILES: Record<string, [type: keyof typeof TYPES, write: (library: Library, owner: Owner) => string]> = {
  "/robots.txt": ["txt", (_, owner) => robotsTxt(owner)],
  "/sitemap.xml": ["xml", sitemapXml],
  "/llms.txt": ["txt", llmsTxt],
  "/llms-full.txt": ["txt", llmsFullTxt],
};
for (const [path, [type, write]] of Object.entries(FILES)) {
  pageRoutes.get(path, async (c, next) => {
    const owner = ownerOf(c);
    return owner ? send(c, owner, type, write(await libraryOf(owner), owner)) : next();
  });
}

// ---------- no page there ----------

// What a visitor sees for an address nothing answers. Null where that is not theirs to see: on an
// instance without public pages, and for programs. An address of a page with a slash behind it leads
// to the page.
export async function missingPage(c: Ctx): Promise<Response | null> {
  const owner = ownerOf(c);
  if (!owner || (c.req.method !== "GET" && c.req.method !== "HEAD")) return null;
  const url = new URL(c.req.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (path !== url.pathname && (APP_PAGES.includes(path) || (await libraryOf(owner)).at(path))) return c.redirect(`${path}${url.search}`, 301);
  return c.req.header("accept")?.includes("text/html") ? send(c, owner, "html", notFoundDocument(owner), { status: 404 }) : null;
}
