import type { Actor } from "./auth.ts";
import type { WriteMeter } from "./limits.ts";

// Workers Rate Limiting binding (ratelimits in wrangler.jsonc)
export type RateLimiter = { limit(options: { key: string; delta?: number }): Promise<{ success: boolean }> };

// Cloudflare Email Sending binding (send_email in wrangler.jsonc), as worker/email.ts uses it
export type EmailSender = {
  send(message: {
    to: string;
    from: { email: string; name: string };
    replyTo?: string;
    subject: string;
    text: string;
    html?: string;
    headers?: Record<string, string>;
  }): Promise<{ messageId: string }>;
};

export type Bindings = {
  DB: D1Database;
  ASSETS: Fetcher;
  AI?: Ai;
  SCREENSHOTS?: R2Bucket;
  // Rate limiters (optional: without one, nothing is limited). Limits and windows are set in
  // wrangler.jsonc; worker/limits.ts decides what each request counts against.
  OAUTH_RATE_LIMITER?: RateLimiter;
  AUTH_RATE_LIMITER?: RateLimiter;
  API_RATE_LIMITER?: RateLimiter;
  // for the files of deliveries (worker/delivery/serve.ts), by client address
  DELIVERY_RATE_LIMITER?: RateLimiter;
  // Where those files are served instead of at this instance: the address of the Worker in cdn/
  DELIVERY_URL?: string;
  // The AI Gateway of this Cloudflare account through which dearer models have the last word on translations
  // (worker/frontier.ts). Its credits pay for that. Without one, or without credits, Workers AI does it all.
  AI_GATEWAY?: string;
  // Which models, in the order they are asked, each with its price in USD for a million tokens read and written:
  // "anthropic/claude-sonnet-5.6 2/10, openai/gpt-6.2-sol 2/10"
  AI_MODELS?: string;
  // most characters of source text AI translation may send to the model per UTC day, for the projects
  // of each account and for the instance
  ACCOUNT_MT_DAILY_CHAR_LIMIT?: string | number;
  MT_DAILY_CHAR_LIMIT?: string | number;
  // most D1 rows the REST API and MCP may write per UTC day, for each account and for the instance
  ACCOUNT_DAILY_WRITE_LIMIT?: string | number;
  DAILY_WRITE_LIMIT?: string | number;
  // Password reset, login codes and comments by email (worker/email.ts, worker/password-reset.ts,
  // worker/login-code.ts, worker/notification-emails.ts): on when the binding and the address the emails
  // come from are both set
  EMAIL?: EmailSender;
  EMAIL_FROM?: string;
  // Emails that help new people start (worker/guide-emails.ts): on when the address they come from, which should be
  // on a domain of its own, and the time are both set. Only accounts made since then get them. The name signs the
  // last of them, which does not go out without it. The limit is how many go out per UTC day
  GUIDE_EMAIL_FROM?: string;
  GUIDE_EMAILS_SINCE?: string;
  GUIDE_EMAIL_NAME?: string;
  GUIDE_EMAIL_DAILY_LIMIT?: string | number;
  // The summary of each day (worker/summary.ts): who gets it, which turns it on, in which language, and the ids of
  // accounts that are not counted, separated by commas
  SUMMARY_TO?: string;
  SUMMARY_LANGUAGE?: string;
  SUMMARY_WITHOUT?: string;
  // most reset links and most login codes the instance sends in 24 hours; 0 turns that one off
  RESET_EMAIL_DAILY_LIMIT?: string | number;
  CODE_EMAIL_DAILY_LIMIT?: string | number;
  // most emails about comments the instance sends per UTC day; 0 turns them off
  NOTIFICATION_EMAIL_DAILY_LIMIT?: string | number;
  // Signing in with Google and with GitHub (worker/providers.ts): each is on when its client id and
  // its secret are both set
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  // where both are asked instead of at Google and GitHub (tests point it at a local stand-in)
  PROVIDERS_URL?: string;
  // Who runs this instance (worker/site.ts): with an operator, visitors get the public pages, whose
  // terms and privacy policy stand in the operator's name
  SITE_OPERATOR?: string;
  SITE_CONTACT?: string;
  SITE_COUNTRY?: string;
  // the https address of its status page, which the public pages link to
  SITE_STATUS_URL?: string;
  // The address people open this instance at (https://…), and the hosts it had before, separated by
  // commas: pages asked for there move to it, while programs keep their answers (worker/site.ts)
  SITE_URL?: string;
  SITE_OLD_HOSTS?: string;
  // Turnstile at sign-up (worker/turnstile.ts): on when the site key var and the secret are both set
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  // comma-separated hostnames the widget may be solved on; unset means the host of the request
  TURNSTILE_HOSTNAMES?: string;
  // Account plans and Polar billing (worker/plans.ts): plans apply only when the access token, the
  // webhook secret and both subscription products are set; without them the instance is unlimited.
  // secret: the Polar organization access token
  POLAR_ACCESS_TOKEN?: string;
  // secret: the webhook endpoint's whsec_… secret
  POLAR_WEBHOOK_SECRET?: string;
  // production (default) or sandbox
  POLAR_SERVER?: string;
  // overrides the Polar API base URL (tests point it at a local stand-in)
  POLAR_API_URL?: string;
  // product IDs of the Plus and Pro subscriptions
  POLAR_PRODUCT_PLUS?: string;
  POLAR_PRODUCT_PRO?: string;
  // product IDs of the same plans paid by the year; a plan without one is sold by the month only
  POLAR_PRODUCT_PLUS_YEARLY?: string;
  POLAR_PRODUCT_PRO_YEARLY?: string;
  // credit packs: productId:credits,productId:credits,…
  POLAR_CREDIT_PACKS?: string;
};

export type Variables = {
  actor: Actor | null;
  // the rate limit allowance this request counts against, when it is limited (worker/limits.ts)
  allowance?: string | null;
  // counts the D1 rows this request writes for today's write budgets (worker/limits.ts)
  writeMeter?: WriteMeter;
};
