// Emails that help somebody start: to people who signed up and have no string yet, or no translation.
//
// They are off until the instance has GUIDE_EMAIL_FROM, GUIDE_EMAILS_SINCE and SITE_URL. Only accounts made since
// then get them, as the privacy policy said something else to those before.
import { mailer, type Mailer } from "./email.ts";
import { siteOf, webAddress } from "./site.ts";
import type { Bindings } from "./types.ts";
import { isoAt } from "./util.ts";

export type GuideMailer = Mailer & {
  // accounts made before it get none
  since: string;
  // where the links lead, since the hourly job has no request to take an address from
  origin: string;
};

/** What the emails that help somebody start need, or null on an instance that sends none. */
export function guideMailer(env: Bindings): GuideMailer | null {
  // An address of their own. Cloudflare stops sending to whoever marks an email as spam by the domain it came
  // from, and a login code still has to reach them.
  const mail = mailer({ ...env, EMAIL_FROM: env.GUIDE_EMAIL_FROM });
  const since = Date.parse(String(env.GUIDE_EMAILS_SINCE ?? "").trim());
  const address = webAddress(env.SITE_URL);
  if (!mail || Number.isNaN(since) || address?.protocol !== "https:") return null;
  return { ...mail, replyTo: siteOf(env)?.contact ?? undefined, since: isoAt(since), origin: address.origin };
}
