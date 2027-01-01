// What programs read of the public pages: the list for search engines, the lists for AI assistants, and
// each page as Markdown.
import { language, t } from "../../public/js/i18n.js";
import { BASE, LANGUAGES } from "../../public/js/languages.js";
import { hrefIn } from "../../public/js/site.js";
import type { AuthConfig } from "../routes/auth.ts";
import { APP_PAGES, appPage, homeMarkdown } from "./app-pages.ts";
import { KIND_IDS, nameOf, type Library, type Page } from "./library.ts";
import { withLinks } from "./markdown.ts";
import { addressOf, type Owner } from "./document.ts";

// Every crawler may read everything, those that train AI models included.
export const robotsTxt = ({ origin }: Owner): string => `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`;

// Every page in every language, each with the others beside it. English is the one for whoever reads none.
export function sitemapXml(library: Library, owner: Owner, config: AuthConfig): string {
  const entries = [...APP_PAGES.map((path) => [path, appPage(path, config).updated]), ...library.pages.map((page) => [page.path, page.updated])];
  const tags = Object.keys(LANGUAGES);
  const alternates = (path: string) => [...tags.map((tag) => [tag, tag]), ["x-default", BASE]].map(([name, tag]) => `<xhtml:link rel="alternate" hreflang="${name}" href="${addressOf(path, owner, tag)}"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${entries.flatMap(([path, updated]) => tags.map((tag) => `  <url><loc>${addressOf(path, owner, tag)}</loc><lastmod>${updated}</lastmod>${alternates(path)}</url>`)).join("\n")}
</urlset>
`;
}

// A page as Markdown, its links written out and leading to Markdown too.
export function pageMarkdown(page: Page, library: Library, owner: Owner): string {
  const linkTo = (href: string) => {
    const [path, place] = href.split("#");
    if (path && !library.at(path)) return `${owner.origin}${hrefIn(language(), href)}`;
    // the places of a page have English names, which only its HTML has beside a translated heading
    if (place && language() !== BASE) return `${addressOf(path || page.path, owner)}#${place}`;
    return path ? `${addressOf(path, owner)}.md${place ? `#${place}` : ""}` : href;
  };
  const list = page.hub ? `\n${library.of(page.kind).map((to) => line(to, owner)).join("\n")}\n` : "";
  const checked = page.meta.checked ? `${t("read.md.checked", { day: page.meta.checked })} ` : "";
  return `# ${page.title}\n\n> ${page.description}\n\n${checked}${t("read.md.updated", { day: page.updated, url: addressOf(page.path, owner) })}\n\n${withLinks(page.body, linkTo)}\n${list}`;
}

const line = (page: Page, owner: Owner) => `- [${page.label}](${addressOf(page.path, owner)}.md): ${page.summary}`;

export function llmsTxt(library: Library, owner: Owner): string {
  const { origin } = owner;
  return `# locodeck

> ${appPage("/").description}

${t("llms.about", { origin })}

- ${t("llms.mcp")}: ${origin}/mcp
- ${t("llms.api")}: ${origin}/v1/openapi.json
- ${t("llms.cli")}: \`curl -fsSL ${origin}/install.sh | sh\`
- ${t("llms.source")}: https://github.com/dan-tech-academy/locodeck
${owner.site.status_url ? `- ${t("llms.status")}: ${owner.site.status_url}\n` : ""}- ${t("llms.full")}: ${addressOf("/llms-full.txt", owner)}
${Object.entries(LANGUAGES).filter(([tag]) => tag !== language()).map(([tag, name]) => `- ${name}: ${addressOf("/llms.txt", owner, tag)}`).join("\n")}

${KIND_IDS.map((kind) => `## ${nameOf(kind)}\n\n${library.of(kind).map((page) => line(page, owner)).join("\n")}`).join("\n\n")}

## ${t("llms.optional")}

- [${t("read.home")}](${addressOf("/index.md", owner)}): ${t("llms.home")}
- [${t("site.pricing")}](${addressOf("/pricing.md", owner)}): ${t("llms.pricing")}
- [${t("site.terms")}](${addressOf("/terms", owner)}): ${t("llms.terms")}
- [${t("site.privacy")}](${addressOf("/privacy", owner)}): ${t("llms.privacy")}
`;
}

export const llmsFullTxt = (library: Library, owner: Owner): string => [homeMarkdown(owner), ...library.pages.filter((page) => !page.hub).map((page) => pageMarkdown(page, library, owner))].join("\n---\n\n");
