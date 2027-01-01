// The public pages (worker/site.ts says which instances have them), sent whole so that they read without
// JavaScript: the pages of site/ under their kind, the four pages of the app, and what programs read of
// them. English has the plain addresses, and every other language the same ones below its tag: /vi/docs/cli.
// Nobody is sent from one to another. An instance without them opens on the dashboard, sends /pricing, /terms
// and /privacy there too, and answers 404 for the rest.
import { Hono, type Context } from "hono";
import { planCatalog } from "../billing.ts";
import { authConfig, type AuthConfig } from "../routes/auth.ts";
import { siteOf, webAddress, webOrigin } from "../site.ts";
import { inLanguage, pageTexts } from "../i18n.ts";
import { sha256hex } from "../util.ts";
import { BASE, LANGUAGES, addressIn, placeOf } from "../../public/js/languages.js";
import type { Bindings, Variables } from "../types.ts";
import { APP_PAGES, appPageDocument, homeMarkdown, pricingMarkdown } from "./app-pages.ts";
import type { Owner } from "./document.ts";
import { KIND_IDS, PATHS, type Kind, type Library } from "./library.ts";
import { llmsFullTxt, llmsTxt, pageMarkdown, robotsTxt, sitemapXml } from "./machine.ts";
import { notFoundDocument, pageDocument } from "./templates.ts";

type Env = { Bindings: Bindings; Variables: Variables };
type Ctx = Context<Env>;

export const pageRoutes = new Hono<Env>();

// The page in every language: `path` is its address in English.
type Handler = (c: Ctx, next: () => Promise<void>) => Promise<Response | void>;
const others = Object.keys(LANGUAGES).filter((tag) => tag !== BASE);
function onPage(path: string, handler: Handler): void {
  pageRoutes.get(path, handler);
  if (others.length) pageRoutes.get(`/:language{${others.join("|")}}${path === "/" ? "" : path}`, handler);
}

// What `write` makes of the pages of site/, in a language. `kinds` are those whose pages it shows, and not
// only names. The pages are bundled as text, which only the Worker can load.
async function written(c: Ctx, owner: Owner, language: string, kinds: Kind[], write: (library: Library) => string): Promise<string> {
  const { siteLibrary } = await import("./content.ts");
  const names = ["pages", ...kinds];
  const texts = await pageTexts(c.env, names, language);
  const words = Object.fromEntries(texts.map((own, i) => [names[i], own]));
  return inLanguage(c.env, "site", language, () => write(siteLibrary(owner, language, { pages: {}, ...words })));
}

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
  headers.set("content-language", placeOf(c.req.path).language);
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
  const markdown = async (c: Ctx, owner: Owner, language: string) => {
    const catalog = path === "/" ? null : await catalogFor(c);
    const body = await inLanguage(c.env, "site", language, () => (catalog ? pricingMarkdown(catalog, owner) : homeMarkdown(owner)));
    return send(c, owner, "md", body, { page: addressIn(language, path) });
  };
  const readable = path === "/" || path === "/pricing";
  onPage(path, async (c, next) => {
    const owner = ownerOf(c);
    const { language } = placeOf(c.req.path);
    if (!owner) return path === "/" && language === BASE ? next() : c.redirect(path === "/" ? "/" : `/#${path}`, 302);
    if (readable && wantsMarkdown(c)) return markdown(c, owner, language);
    const catalog = path === "/pricing" ? await catalogFor(c) : null;
    const body = await inLanguage(c.env, "site", language, () => appPageDocument(path, owner, authConfig(c.env, c.req.url), catalog));
    return send(c, owner, "html", body, { page: readable ? addressIn(language, path) : "" });
  });
  if (!readable) continue;
  onPage(path === "/" ? "/index.md" : `${path}.md`, async (c, next) => {
    const owner = ownerOf(c);
    return owner ? markdown(c, owner, placeOf(c.req.path).language) : next();
  });
}

// ---------- the pages of site/ ----------

const isPage = (path: string): boolean => PATHS.some((page) => page.path === path);

for (const kind of KIND_IDS) {
  const sitePage: Handler = async (c, next) => {
    const owner = ownerOf(c);
    const { language, path: asked } = placeOf(c.req.path);
    const path = asked.replace(/\.md$/, "");
    if (!owner || !isPage(path)) return next();
    const type = path !== asked || wantsMarkdown(c) ? "md" : "html";
    const body = await written(c, owner, language, [kind], (library) => (type === "md" ? pageMarkdown : pageDocument)(library.at(path)!, library, owner));
    return send(c, owner, type, body, { page: addressIn(language, path) });
  };
  for (const path of [`/${kind}`, `/${kind}.md`, `/${kind}/:name`]) onPage(path, sitePage);
}

// ---------- what programs read ----------

const file = (type: keyof typeof TYPES, kinds: Kind[], write: (library: Library, owner: Owner, config: AuthConfig) => string): Handler => async (c, next) => {
  const owner = ownerOf(c);
  return owner ? send(c, owner, type, await written(c, owner, placeOf(c.req.path).language, kinds, (library) => write(library, owner, authConfig(c.env, c.req.url)))) : next();
};
// one of each for the whole site, and one list in every language
pageRoutes.get("/robots.txt", file("txt", [], (_, owner) => robotsTxt(owner)));
pageRoutes.get("/sitemap.xml", file("xml", [], sitemapXml));
onPage("/llms.txt", file("txt", [], llmsTxt));
onPage("/llms-full.txt", file("txt", KIND_IDS, llmsFullTxt));

// ---------- no page there ----------

// What a visitor sees for an address nothing answers. Null where that is not theirs to see: on an
// instance without public pages, and for programs. An address of a page with a slash behind it leads
// to the page.
export async function missingPage(c: Ctx): Promise<Response | null> {
  const owner = ownerOf(c);
  if (!owner || (c.req.method !== "GET" && c.req.method !== "HEAD")) return null;
  const url = new URL(c.req.url);
  const address = url.pathname.replace(/\/+$/, "");
  const { language, path } = placeOf(address);
  if (address && address !== url.pathname && (APP_PAGES.includes(path) || isPage(path))) return c.redirect(`${address}${url.search}`, 301);
  if (!c.req.header("accept")?.includes("text/html")) return null;
  return send(c, owner, "html", await inLanguage(c.env, "site", language, () => notFoundDocument(owner)), { status: 404 });
}
