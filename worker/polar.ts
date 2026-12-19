// The Polar API (https://polar.sh/docs/api-reference), as billing (worker/billing.ts) uses it:
// product prices, checkouts, a subscription's current state and plan switches, customer portal
// sessions, and the signature on the webhooks Polar sends. Polar is the merchant of record:
// payments, invoices and taxes happen on its side, and this instance learns of them from webhooks.
//
// Every failure to reach Polar, or an answer it refuses with, becomes 502 billing_unavailable with a
// short message; only a subscription Polar does not have reads as none. Neither the access token
// nor the webhook secret is ever logged or sent back.

import type { Bindings } from "./types.ts";
import { ApiError } from "./util.ts";

// The API version every request asks for, so a change Polar makes later does not reach this code
// unannounced.
export const POLAR_VERSION = "2026-10";
const PRODUCTION_URL = "https://api.polar.sh";
const SANDBOX_URL = "https://sandbox-api.polar.sh";
// A request that takes longer fails rather than hold the dashboard's page.
const TIMEOUT_MS = 10_000;
// Reading a subscription for a webhook delivery gives up sooner: Polar waits 10 seconds for the
// delivery's answer, so a slow API then fails the delivery with a 502 Polar receives and retries,
// rather than Polar timing out first.
const SUBSCRIPTION_TIMEOUT_MS = 5_000;
// Prices change rarely and the pricing page is public, so they are asked at most every 10 minutes
// per product and isolate; a price change shows within that time.
const PRICE_TTL_MS = 10 * 60 * 1000;
// A price Polar did not give is asked again after a minute, so while Polar is down a page view does
// not wait on a timed-out request for every product.
const PRICE_FAILURE_TTL_MS = 60 * 1000;

// The API base URL: POLAR_API_URL when set (tests point it at a local stand-in), else Polar's
// sandbox or production server.
export function polarBaseUrl(env: Bindings): string {
  const override = env.POLAR_API_URL?.trim();
  if (override) return override.replace(/\/+$/, "");
  return env.POLAR_SERVER?.trim().toLowerCase() === "sandbox" ? SANDBOX_URL : PRODUCTION_URL;
}

/**
 * POLAR_CREDIT_PACKS: `productId:credits` entries separated by commas, in the order the billing page
 * shows them. An entry that does not parse is left out and logged, so a typo hides that one pack
 * rather than the billing page.
 */
export function creditPacks(value: string | undefined): Map<string, number> {
  const packs = new Map<string, number>();
  for (const entry of (value ?? "").split(",")) {
    const item = entry.trim();
    if (!item) continue;
    const at = item.lastIndexOf(":");
    const id = at > 0 ? item.slice(0, at).trim() : "";
    const credits = at > 0 && /^\d+$/.test(item.slice(at + 1).trim()) ? Number(item.slice(at + 1).trim()) : NaN;
    if (id && Number.isSafeInteger(credits) && credits > 0) packs.set(id, credits);
    else console.warn(JSON.stringify({ level: "warn", message: "POLAR_CREDIT_PACKS entry ignored: expected productId:credits", entry: item }));
  }
  return packs;
}

const unavailable = (message: string) => new ApiError(502, "billing_unavailable", message);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function logFailure(message: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ level: "error", message, ...fields }));
}

// Polar names an error in `error`, such as ResourceNotFound or AlreadyCanceledSubscription. Only a
// name like that is kept: `detail` can repeat what the request sent, customer details included.
async function polarErrorName(res: Response): Promise<string | null> {
  try {
    const body: unknown = await res.json();
    const name = isObject(body) ? body.error : null;
    return typeof name === "string" && /^[A-Za-z]{1,64}$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

// One request to Polar's API. Its logs hold the method, the path and Polar's status and error name,
// never the token or a body. With `missing: "null"`, an answer of 404 (Polar has no such resource)
// is null instead of an error. `timeoutMs` replaces the usual 10 seconds.
async function polarRequest(
  env: Bindings,
  method: string,
  path: string,
  body?: unknown,
  options: { missing?: "error" | "null"; timeoutMs?: number } = {},
): Promise<unknown> {
  const token = env.POLAR_ACCESS_TOKEN?.trim();
  if (!token) throw unavailable("Billing is not configured on this instance");
  let res: Response;
  try {
    res = await fetch(`${polarBaseUrl(env)}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "polar-version": POLAR_VERSION,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
    });
  } catch (e) {
    logFailure("Polar request failed", { method, path, error: e instanceof Error ? e.name : "unknown" });
    throw unavailable("Polar, the payment provider, could not be reached. Try again in a minute.");
  }
  if (res.status === 404 && options.missing === "null") {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.ok) {
    const name = await polarErrorName(res);
    logFailure("Polar refused a request", { method, path, status: res.status, error: name });
    throw unavailable(
      `Polar, the payment provider, refused the request (HTTP ${res.status}${name ? `, ${name}` : ""}). Try again later, or ask the instance admin.`,
    );
  }
  try {
    return await res.json();
  } catch {
    logFailure("Polar sent an answer that is not JSON", { method, path, status: res.status });
    throw unavailable("Polar, the payment provider, sent an answer that could not be read. Try again in a minute.");
  }
}

// An address from Polar's answer that the dashboard sends the browser to: only https, or http too
// while POLAR_API_URL points the instance at a stand-in for Polar (the tests).
function addressIn(env: Bindings, answer: unknown, field: string, path: string): string {
  const value = isObject(answer) ? answer[field] : null;
  const standIn = Boolean(env.POLAR_API_URL?.trim());
  if (typeof value === "string") {
    try {
      const url = new URL(value);
      if (url.protocol === "https:" || (standIn && url.protocol === "http:")) return url.href;
    } catch {
      // falls through to the error below
    }
  }
  logFailure("Polar's answer has no usable address", { path, field });
  throw unavailable("Polar, the payment provider, sent no page to continue on. Try again in a minute.");
}

// ---------- products ----------

// A price as the billing API shows it: the amount in the currency's smallest unit (cents for USD),
// the lowercase ISO currency, and the billing interval of a subscription (null for a one-time
// product such as a credit pack).
export type Price = { amount: number; currency: string; interval: string | null };

/**
 * The price a product sells at: its first fixed price that is not archived. Polar's custom
 * (pay what you want), free and metered prices have no single amount to show, so a product with
 * only those has none (null).
 */
export function priceOf(product: unknown): Price | null {
  if (!isObject(product) || !Array.isArray(product.prices)) return null;
  const productInterval = typeof product.recurring_interval === "string" ? product.recurring_interval : null;
  for (const price of product.prices) {
    if (!isObject(price) || price.amount_type !== "fixed" || price.is_archived === true) continue;
    const amount = price.price_amount;
    const currency = price.price_currency;
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) continue;
    if (typeof currency !== "string" || !/^[A-Za-z]{3}$/.test(currency)) continue;
    // older products carry the interval on each price instead of the product
    const interval = productInterval ?? (typeof price.recurring_interval === "string" ? price.recurring_interval : null);
    return { amount, currency: currency.toLowerCase(), interval };
  }
  return null;
}

type CachedPrice = { expires: number; price: Price | null } | { expires: number; failure: ApiError };

const priceCache = new Map<string, CachedPrice>();

/**
 * The product's price, from this isolate's cache: a price for 10 minutes, a failure to get one for
 * a minute. A failure throws 502 billing_unavailable, the cached one too.
 */
export async function productPrice(env: Bindings, productId: string, now = Date.now()): Promise<Price | null> {
  const key = `${polarBaseUrl(env)} ${productId}`;
  const cached = priceCache.get(key);
  if (cached && cached.expires > now) {
    if ("failure" in cached) throw cached.failure;
    return cached.price;
  }
  // a handful of products per instance; the cache starts over rather than grow without bound
  if (priceCache.size >= 64) priceCache.clear();
  try {
    const price = priceOf(await polarRequest(env, "GET", `/v1/products/${encodeURIComponent(productId)}`));
    priceCache.set(key, { expires: now + PRICE_TTL_MS, price });
    return price;
  } catch (e) {
    const failure = e instanceof ApiError ? e : unavailable("Polar, the payment provider, could not be reached. Try again in a minute.");
    priceCache.set(key, { expires: now + PRICE_FAILURE_TTL_MS, failure });
    throw failure;
  }
}

// ---------- checkouts, subscriptions and the customer portal ----------

export type CheckoutRequest = {
  productId: string;
  // the locodeck user: Polar's customer is created or found by this external ID, and every
  // subscription and order webhook names it
  userId: string;
  email: string;
  successUrl: string;
  returnUrl: string;
  // the buyer's address as Cloudflare saw it, which Polar uses to work out the sales tax
  customerIp: string | null;
};

// Opens a checkout session and returns the address of its payment page.
export async function createCheckout(env: Bindings, request: CheckoutRequest): Promise<string> {
  const answer = await polarRequest(env, "POST", "/v1/checkouts/", {
    products: [request.productId],
    external_customer_id: request.userId,
    customer_email: request.email,
    success_url: request.successUrl,
    return_url: request.returnUrl,
    ...(request.customerIp ? { customer_ip_address: request.customerIp } : {}),
    // copied to the subscription or order, so a webhook still names the user if the customer has
    // no external ID
    metadata: { user_id: request.userId },
  });
  return addressIn(env, answer, "url", "/v1/checkouts/");
}

/**
 * A subscription as Polar has it now (GET /v1/subscriptions/{id}), or null when Polar has no such
 * subscription. Billing applies this state rather than a webhook's payload, which may be older than
 * what Polar sent since: Polar does not deliver webhooks in order, and retries failed ones for hours.
 * Any other failure, an answer that takes over 5 seconds included, throws 502 billing_unavailable,
 * so the delivery fails and Polar retries it.
 */
export async function getSubscription(env: Bindings, subscriptionId: string): Promise<Record<string, unknown> | null> {
  const path = `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`;
  const answer = await polarRequest(env, "GET", path, undefined, { missing: "null", timeoutMs: SUBSCRIPTION_TIMEOUT_MS });
  if (answer === null) return null;
  if (!isObject(answer)) {
    logFailure("Polar's answer is not a subscription", { path });
    throw unavailable("Polar, the payment provider, sent an answer that could not be read. Try again in a minute.");
  }
  return answer;
}

// invoice: the switch applies now and Polar bills the prorated difference at once (an upgrade).
// next_period: Polar schedules the switch for the start of the next period, with no proration (a
// downgrade, so the customer keeps what they paid for until then).
export type Proration = "invoice" | "next_period";

// Moves a subscription to another product. The account changes when Polar's webhook confirms it.
export async function switchSubscription(env: Bindings, subscriptionId: string, productId: string, proration: Proration): Promise<void> {
  await polarRequest(env, "PATCH", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    product_id: productId,
    proration_behavior: proration,
  });
}

// A customer portal session for the user's Polar customer: the address of the portal, where they
// manage the subscription, payment methods and invoices.
export async function createPortalSession(env: Bindings, userId: string, returnUrl: string): Promise<string> {
  const answer = await polarRequest(env, "POST", "/v1/customer-sessions/", {
    external_customer_id: userId,
    return_url: returnUrl,
  });
  return addressIn(env, answer, "customer_portal_url", "/v1/customer-sessions/");
}

// ---------- webhook signatures ----------

// How far a webhook's timestamp may be from now; older deliveries could be replays.
export const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

const te = new TextEncoder();

function base64Bytes(value: string): Uint8Array | null {
  try {
    const bin = atob(value);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

// The keys a webhook may be signed with. Polar shows the secret in the Standard Webhooks form,
// whsec_ and the key in base64; its own SDKs sign with the UTF-8 bytes of the whole secret instead.
// Both are accepted, so the secret can be pasted as Polar shows it whichever scheme signs.
async function webhookKeys(secret: string): Promise<CryptoKey[]> {
  const raws: Uint8Array[] = [];
  if (secret.startsWith("whsec_")) {
    const key = base64Bytes(secret.slice("whsec_".length));
    if (key && key.length > 0) raws.push(key);
  }
  raws.push(te.encode(secret));
  return Promise.all(
    raws.map((raw) => crypto.subtle.importKey("raw", raw as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["verify"])),
  );
}

export type WebhookVerdict = "ok" | "invalid" | "stale";

/**
 * Checks a webhook delivery as Standard Webhooks signs it: webhook-signature holds one or more
 * space-separated `v1,<base64 HMAC-SHA256>` of `<webhook-id>.<webhook-timestamp>.<raw body>`, and
 * any of them may match. crypto.subtle.verify compares in constant time, so a guess learns nothing
 * from how long the answer takes. A timestamp more than 5 minutes from now is stale.
 */
export async function verifyWebhook(secret: string, headers: Headers, body: Uint8Array, now = Date.now()): Promise<WebhookVerdict> {
  const id = headers.get("webhook-id")?.trim();
  const timestamp = headers.get("webhook-timestamp")?.trim();
  const signatures = headers.get("webhook-signature");
  if (!id || !timestamp || !signatures || !secret) return "invalid";
  if (!/^\d{1,15}$/.test(timestamp)) return "invalid";
  if (Math.abs(now / 1000 - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return "stale";
  const candidates = signatures
    .split(/\s+/)
    .filter((s) => s.startsWith("v1,"))
    .map((s) => base64Bytes(s.slice(3)))
    .filter((s): s is Uint8Array => s !== null && s.length === 32)
    // a header with many entries only makes the check slower, never more likely to pass
    .slice(0, 8);
  if (candidates.length === 0) return "invalid";
  const prefix = te.encode(`${id}.${timestamp}.`);
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);
  for (const key of await webhookKeys(secret)) {
    for (const signature of candidates) {
      if (await crypto.subtle.verify("HMAC", key, signature as BufferSource, signed as BufferSource)) return "ok";
    }
  }
  return "invalid";
}
