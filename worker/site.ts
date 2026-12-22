// Who runs this instance, for the public pages: the landing page, pricing, terms and privacy. They
// exist only on an instance that names its operator (SITE_OPERATOR), because the terms and the
// privacy policy stand in the operator's name. Any other instance opens on its sign-in page, as one
// people host for themselves should. The values are shown to everyone.

import type { Bindings } from "./types.ts";

export type Site = {
  // the person or company the terms are with
  operator: string;
  // where people write to; null shows the pages with a marked gap instead
  contact: string | null;
  // the country whose law applies; null as for contact
  country: string | null;
};

const value = (raw: unknown): string | null => String(raw ?? "").trim().slice(0, 200) || null;

export function siteOf(env: Bindings): Site | null {
  const operator = value(env.SITE_OPERATOR);
  if (!operator) return null;
  return { operator, contact: value(env.SITE_CONTACT), country: value(env.SITE_COUNTRY) };
}
