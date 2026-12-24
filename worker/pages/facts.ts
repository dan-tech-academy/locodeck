// What a page of site/ can say about the instance that serves it, by the names of its settings
// (worker/site.ts). In a page, {{SITE_CONTACT}} is the value. What stands between {{#SITE_CONTACT}} and
// {{/SITE_CONTACT}} is there only where the setting is, and between {{^SITE_CONTACT}} and
// {{/SITE_CONTACT}} only where it is not.
import type { Site } from "../site.ts";

export type Facts = { SITE_CONTACT: string; SITE_STATUS_URL: string };

// The settings are typed by hand, and a page refuses markup it does not know (markdown.ts): what could be
// read as some stands as code.
const words = (text: string): string => (/^[\p{L}\p{N} @.,:/+-]*$/u.test(text) ? text : `\`${text.replace(/[`\s]+/g, " ")}\``);
const link = (text: string, href: string): string => `[${words(text)}](${href})`;

// Both are links that show where they lead.
export function factsOf(site: Pick<Site, "contact" | "status_url">): Facts {
  const contact = site.contact ?? "";
  const status = site.status_url ? new URL(site.status_url) : null;
  return {
    SITE_CONTACT: /^[^@\s()`]+@[^@\s()`]+$/.test(contact) ? link(contact, `mailto:${contact}`) : contact && words(contact),
    SITE_STATUS_URL: status ? link(status.host + status.pathname.replace(/\/$/, ""), status.href.replace(/\(/g, "%28").replace(/\)/g, "%29")) : "",
  };
}

const PART = /\{\{([#^])(SITE_CONTACT|SITE_STATUS_URL)\}\}([\s\S]*?)\{\{\/\2\}\}/g;
const VALUE = /\{\{(SITE_CONTACT|SITE_STATUS_URL)\}\}/g;

export const withFacts = (text: string, facts: Facts): string =>
  text
    .replace(PART, (_, sign, name: keyof Facts, part) => (Boolean(facts[name]) === (sign === "#") ? part : ""))
    .replace(VALUE, (_, name: keyof Facts) => facts[name]);
