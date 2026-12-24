// What programs read of the public pages: the list for search engines, the lists for AI assistants, and
// each page as Markdown.
import { APP_PAGES, appPage, homeMarkdown } from "./app-pages.ts";
import { KINDS, KIND_IDS, type Library, type Page } from "./library.ts";
import { withLinks } from "./markdown.ts";
import type { Owner } from "./document.ts";

// Every crawler may read everything, those that train AI models included.
export const robotsTxt = ({ origin }: Owner): string => `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`;

export function sitemapXml(library: Library, { origin }: Owner): string {
  const entries = [...APP_PAGES.map((path) => [path, appPage(path).updated]), ...library.pages.map((page) => [page.path, page.updated])];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(([path, updated]) => `  <url><loc>${origin}${path}</loc><lastmod>${updated}</lastmod></url>`).join("\n")}
</urlset>
`;
}

// A page as Markdown, its links written out and leading to Markdown too.
export function pageMarkdown(page: Page, library: Library, { origin }: Owner): string {
  const linkTo = (href: string) => {
    const [path, place] = href.split("#");
    return library.at(path) ? `${origin}${path}.md${place ? `#${place}` : ""}` : `${origin}${href}`;
  };
  const list = page.hub ? `\n${library.of(page.kind).map((to) => line(to, origin)).join("\n")}\n` : "";
  const checked = page.meta.checked ? `Facts checked on ${page.meta.checked}. ` : "";
  return `# ${page.title}\n\n> ${page.description}\n\n${checked}Updated ${page.updated}. Page: ${origin}${page.path}\n\n${withLinks(page.body, linkTo)}\n${list}`;
}

const line = (page: Page, origin: string) => `- [${page.label}](${origin}${page.path}.md): ${page.summary}`;

export function llmsTxt(library: Library, owner: Owner): string {
  const { origin } = owner;
  return `# locodeck

> ${appPage("/").description}

locodeck is open source under the MIT license and runs on Cloudflare Workers. The hosted instance is ${origin}; the same code can be hosted by anyone.

- MCP server for AI agents, streamable HTTP with sign-in in the browser: ${origin}/mcp
- REST API, described with OpenAPI: ${origin}/v1/openapi.json
- CLI for macOS and Linux: \`curl -fsSL ${origin}/install.sh | sh\`
- Source: https://github.com/dan-tech-academy/locodeck
${owner.site.status_url ? `- Status page, for programs at /status.json: ${owner.site.status_url}\n` : ""}- All pages below in one file: ${origin}/llms-full.txt

${KIND_IDS.map((kind) => `## ${KINDS[kind].name}\n\n${library.of(kind).map((page) => line(page, origin)).join("\n")}`).join("\n\n")}

## Optional

- [Home](${origin}/index.md): What locodeck is, in short
- [Pricing](${origin}/pricing.md): Plans, limits and prices
- [Terms](${origin}/terms): The terms of the hosted instance
- [Privacy](${origin}/privacy): Who sees what
`;
}

export const llmsFullTxt = (library: Library, owner: Owner): string => [homeMarkdown(owner), ...library.pages.filter((page) => !page.hub).map((page) => pageMarkdown(page, library, owner))].join("\n---\n\n");
