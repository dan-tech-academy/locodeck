// Who runs this instance, for the public pages: the landing page, pricing, terms and privacy. They
// exist only on an instance that names its operator (SITE_OPERATOR), because the terms and the
// privacy policy stand in the operator's name. Any other instance opens on its sign-in page, as one
// people host for themselves should. The values are shown to everyone.

import { LANGUAGES, addressIn } from "../public/js/languages.js";
import type { Bindings } from "./types.ts";

export type Site = {
  // the person or company the terms are with
  operator: string;
  // where people write to; null shows the pages with a marked gap instead
  contact: string | null;
  // the country whose law applies; null as for contact
  country: string | null;
  // the page that says whether the service works, somewhere else so that it opens when this instance does
  // not; null when there is none
  status_url: string | null;
};

const value = (raw: unknown): string | null => String(raw ?? "").trim().slice(0, 200) || null;

export function siteOf(env: Bindings): Site | null {
  const operator = value(env.SITE_OPERATOR);
  if (!operator) return null;
  const status = webAddress(env.SITE_STATUS_URL);
  return {
    operator,
    contact: value(env.SITE_CONTACT),
    country: value(env.SITE_COUNTRY),
    status_url: status?.protocol === "https:" ? status.href : null,
  };
}

// Where the person who sent a request opens the dashboard: the address they asked at, over https unless
// that is a machine's own (local development). A domain may answer plain http too, and whoever asks
// picks how. For links in emails and for the address Google and GitHub send people back to.
export function webOrigin(requestUrl: string): string {
  const url = new URL(requestUrl);
  if (!/^(localhost|[\d.]+|\[.+\])$/.test(url.hostname)) url.protocol = "https:";
  return url.origin;
}

// The pages people open. When an instance moves to another address, only these follow. Everything else
// answers where it is asked for, since a program that is redirected can lose its credentials or the
// body of its request, and a connected app is signed in at one address only. Pages that are files in
// public/ are also in assets.run_worker_first (wrangler.jsonc): Cloudflare answers every other file
// without the Worker.
// The pages of site/ and what programs read of them move too, robots.txt alone does not: a search
// engine asks for it at every host, and would take a redirect as the rules of the other one.
const PUBLIC = [
  ...["/", "/pricing", "/terms", "/privacy", "/index.md", "/pricing.md"],
  ...["docs", "formats", "features", "compare", "blog"].flatMap((kind) => [`/${kind}`, `/${kind}.md`, `/${kind}/:name`]),
  ...["/llms.txt", "/llms-full.txt"],
];
export const PAGES = [
  ...["/index.html", "/demo", "/demo.html", "/device", "/edit", "/sitemap.xml"],
  ...Object.keys(LANGUAGES).flatMap((tag) => PUBLIC.map((path) => addressIn(tag, path))),
];

// Where a page is now, when it was asked for at a host this instance had before (SITE_OLD_HOSTS).
// Null when it stays: at every other host, such as the preview address of a version, and when
// SITE_URL names no address to send people to.
export function movedTo(env: Bindings, asked: URL): string | null {
  const now = webAddress(env.SITE_URL);
  // a list that names the new host too must not make it redirect to itself
  if (!now || asked.hostname === now.hostname) return null;
  const before = String(env.SITE_OLD_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase());
  return before.includes(asked.hostname) ? `${now.origin}${asked.pathname}${asked.search}` : null;
}

// An http or https address from the instance's settings; null for anything else.
export function webAddress(raw: unknown): URL | null {
  try {
    const url = new URL(String(raw ?? ""));
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}
