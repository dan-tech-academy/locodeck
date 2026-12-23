// The Polar API (https://polar.sh/docs/api-reference), as billing (worker/billing.ts) uses it:
// product prices (fixed and per seat), each account's customer, checkouts, a subscription's current
// state, the newest subscriptions and orders, plan switches and seat counts, customer portal sessions,
// ending what a deleted account pays for, and the signature on the webhooks Polar sends. Polar is the
// merchant of record: payments, invoices and taxes happen on its side, and this instance learns of
// them from webhooks.
//
// Every failure to reach Polar, or an answer it refuses with, becomes 502 billing_unavailable with a
// short message, but for two refusals the person can do something about, which are a 409: an email
// address Polar takes no customer with (ensureCustomer), and a card it could not charge
// (updateSubscription). Only a subscription or a customer Polar does not have reads as none, and
// polarRefused tells a refusal, after which nothing changed in Polar, from a failure whose outcome is
// unknown. A change billed at once with such an outcome says so, since the card may have been charged
// (unconfirmed). Neither the access token nor the webhook secret is ever logged or sent back.

import type { Bindings } from "./types.ts";
import { ApiError } from "./util.ts";

// The API version every request asks for, so a change Polar makes later does not reach this code
// unannounced.
export const POLAR_VERSION = "2026-10";
const PRODUCTION_URL = "https://api.polar.sh";
const SANDBOX_URL = "https://sandbox-api.polar.sh";
// A request that takes longer fails rather than hold the dashboard's page.
const TIMEOUT_MS = 10_000;
// A change billed at once is answered when the card has been charged, which can take a bank longer.
const CHARGE_TIMEOUT_MS = 30_000;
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
 * POLAR_CREDIT_PACKS: `productId:credits` entries separated by commas, in the order the Plan page
 * shows them. An entry that does not parse is left out and logged, so a typo hides that one pack
 * rather than the Plan page.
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

// The error a request gets when Polar answers it with an error status, which it keeps (polarRefused).
// Fields are assigned in the constructor, as ApiError's are, so Node can load this module by
// stripping the types.
class PolarStatusError extends ApiError {
  polarStatus: number;

  constructor(polarStatus: number, message: string) {
    super(502, "billing_unavailable", message);
    this.polarStatus = polarStatus;
  }
}

/**
 * Whether Polar refused a request: it answered with an HTTP 4xx, so the request changed nothing
 * there. After any other failure (no answer in time, a network error, a 5xx, an answer that could
 * not be read) whether a change was applied is unknown.
 */
export function polarRefused(e: unknown): boolean {
  return e instanceof PolarStatusError && e.polarStatus >= 400 && e.polarStatus < 500;
}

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
// is null instead of an error, and so is one of 403 with `forbidden: "null"` (the token lacks the
// scope), and a refusal Polar names `already`: what the request asks for is so already. `timeoutMs`
// replaces the usual 10 seconds.
async function polarRequest(
  env: Bindings,
  method: string,
  path: string,
  body?: unknown,
  options: { missing?: "error" | "null"; forbidden?: "error" | "null"; already?: string; timeoutMs?: number } = {},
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
  if ((res.status === 404 && options.missing === "null") || (res.status === 403 && options.forbidden === "null")) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.ok) {
    const name = await polarErrorName(res);
    if (name !== null && name === options.already) return null;
    logFailure("Polar refused a request", { method, path, status: res.status, error: name });
    throw new PolarStatusError(
      res.status,
      `Polar, the payment provider, refused the request (HTTP ${res.status}${name ? `, ${name}` : ""}). Try again later, or ask whoever runs this instance.`,
    );
  }
  // done, with nothing to read
  if (res.status === 204) return undefined;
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

/**
 * The price of one seat of a product sold per seat: the first tier of its first seat-based price
 * that is not archived, the tier the first seats are billed at. Null for a product without one.
 */
export function seatPriceOf(product: unknown): Price | null {
  if (!isObject(product) || !Array.isArray(product.prices)) return null;
  const productInterval = typeof product.recurring_interval === "string" ? product.recurring_interval : null;
  for (const price of product.prices) {
    if (!isObject(price) || price.amount_type !== "seat_based" || price.is_archived === true) continue;
    const interval = productInterval ?? (typeof price.recurring_interval === "string" ? price.recurring_interval : null);
    const currency = price.price_currency;
    if (typeof currency !== "string" || !/^[A-Za-z]{3}$/.test(currency)) continue;
    const tiers = isObject(price.seat_tiers) && Array.isArray(price.seat_tiers.tiers) ? price.seat_tiers.tiers : [];
    let first: { min: number; amount: number } | null = null;
    for (const tier of tiers) {
      if (!isObject(tier)) continue;
      const amount = tier.price_per_seat;
      const min = typeof tier.min_seats === "number" ? tier.min_seats : 1;
      if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) continue;
      if (first === null || min < first.min) first = { min, amount };
    }
    if (first) return { amount: first.amount, currency: currency.toLowerCase(), interval };
  }
  return null;
}

// What a product sells at: its fixed price (priceOf) and the price of one seat (seatPriceOf).
export type ProductPrices = { fixed: Price | null; seat: Price | null };

type CachedPrices = { expires: number; prices: ProductPrices } | { expires: number; failure: ApiError };

const priceCache = new Map<string, CachedPrices>();

/**
 * The product's prices, from this isolate's cache: prices for 10 minutes, a failure to get them for
 * a minute. A failure throws 502 billing_unavailable, the cached one too.
 */
export async function productPrices(env: Bindings, productId: string, now = Date.now()): Promise<ProductPrices> {
  const key = `${polarBaseUrl(env)} ${productId}`;
  const cached = priceCache.get(key);
  if (cached && cached.expires > now) {
    if ("failure" in cached) throw cached.failure;
    return cached.prices;
  }
  // a handful of products per instance; the cache starts over rather than grow without bound
  if (priceCache.size >= 64) priceCache.clear();
  try {
    const product = await polarRequest(env, "GET", `/v1/products/${encodeURIComponent(productId)}`);
    const prices = { fixed: priceOf(product), seat: seatPriceOf(product) };
    priceCache.set(key, { expires: now + PRICE_TTL_MS, prices });
    return prices;
  } catch (e) {
    const failure = e instanceof ApiError ? e : unavailable("Polar, the payment provider, could not be reached. Try again in a minute.");
    // a question asked beside this one may have had its answer meanwhile, which stays
    const other = priceCache.get(key);
    if (!other || "failure" in other || other.expires <= now) priceCache.set(key, { expires: now + PRICE_FAILURE_TTL_MS, failure });
    throw failure;
  }
}

// The product's fixed price (productPrices), such as a credit pack's.
export async function productPrice(env: Bindings, productId: string, now = Date.now()): Promise<Price | null> {
  return (await productPrices(env, productId, now)).fixed;
}

/**
 * What a subscription plan costs with the owner's own seat: its fixed price plus one seat. Plus sold
 * at $9 a seat and Pro at $20 plus $9 a seat cost $9 and $29, as fixed prices of $9 and $29 do. Null
 * when the product has neither price, or two in different currencies or intervals.
 */
export function planPrice(prices: ProductPrices): Price | null {
  const { fixed, seat } = prices;
  if (!fixed || !seat) return fixed ?? seat;
  if (fixed.currency !== seat.currency || (fixed.interval !== null && seat.interval !== null && fixed.interval !== seat.interval)) {
    logFailure("A plan's fixed and seat prices differ in currency or interval; its price is not shown", {});
    return null;
  }
  return { amount: fixed.amount + seat.amount, currency: fixed.currency, interval: fixed.interval ?? seat.interval };
}

// ---------- customers, checkouts, subscriptions and the customer portal ----------

/**
 * The ID of the account's customer in Polar: the one it has, asked for by the account's ID, or one
 * made now with that ID and the account's email. Every account has its own, made before its first
 * checkout, so the payment page opens with the account's email and nobody types it. Polar learns
 * nothing else about the person here, not their name either.
 *
 * When Polar refuses to make one, it is asked once more, since another checkout of the same account
 * may have made it meanwhile. Without one after that, 409 conflict: Polar takes neither an address
 * that receives no mail nor one another customer there has.
 */
export async function ensureCustomer(env: Bindings, userId: string, email: string): Promise<string> {
  const path = `/v1/customers/external/${encodeURIComponent(userId)}`;
  const find = () => polarRequest(env, "GET", path, undefined, { missing: "null" });
  let customer = await find();
  if (customer === null) {
    try {
      customer = await polarRequest(env, "POST", "/v1/customers/", { external_id: userId, email });
    } catch (e) {
      // 422 is Polar's word about what was sent; any other refusal is not about this account
      if (!(e instanceof PolarStatusError) || e.polarStatus !== 422) throw e;
      customer = await find();
      if (customer === null) {
        throw new ApiError(
          409,
          "conflict",
          "Polar, the payment provider, does not take this account's email address: either it receives no mail, or another customer there has it. Try again in a minute, or ask whoever runs this instance.",
        );
      }
    }
  }
  const id = isObject(customer) ? customer.id : null;
  if (typeof id === "string" && id !== "") return id;
  logFailure("Polar's answer is not a customer", { path });
  throw unavailable("Polar, the payment provider, sent an answer that could not be read. Try again in a minute.");
}

export type CheckoutRequest = {
  productId: string;
  // the account's customer in Polar (ensureCustomer), whose email the payment page shows
  customerId: string;
  // the locodeck user, whom every subscription and order webhook names
  userId: string;
  successUrl: string;
  returnUrl: string;
  // the buyer's address as Cloudflare saw it, which Polar uses to work out the sales tax
  customerIp: string | null;
};

// Opens a checkout session and returns the address of its payment page.
export async function createCheckout(env: Bindings, request: CheckoutRequest): Promise<string> {
  const answer = await polarRequest(env, "POST", "/v1/checkouts/", {
    products: [request.productId],
    customer_id: request.customerId,
    success_url: request.successUrl,
    return_url: request.returnUrl,
    ...(request.customerIp ? { customer_ip_address: request.customerIp } : {}),
    // copied to the subscription or order, so a webhook names the user itself (eventUserId in
    // worker/billing.ts)
    metadata: { user_id: request.userId },
  });
  return addressIn(env, answer, "url", "/v1/checkouts/");
}

/**
 * A subscription as Polar has it now (GET /v1/subscriptions/{id}), or null when Polar has no such
 * subscription. Billing applies this state rather than a webhook's payload, which may be older than
 * what Polar sent since: Polar does not deliver webhooks in order, and sends failed ones again later.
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

// The most Polar gives of a list in one answer.
const LIST_LIMIT = 100;

// The request for the newest of a list: those of these products in one of these states, as `sorting`
// orders them.
function newestPath(list: string, sorting: string, productIds: string[], statuses: string[]): string {
  const query = new URLSearchParams({ sorting, limit: String(LIST_LIMIT) });
  for (const id of productIds) query.append("product_id", id);
  for (const status of statuses) query.append("status", status);
  return `${list}?${query}`;
}

function itemsOf(answer: unknown, path: string): Record<string, unknown>[] {
  if (isObject(answer) && Array.isArray(answer.items)) return answer.items.filter(isObject);
  logFailure("Polar's answer is not a list", { path });
  throw unavailable("Polar, the payment provider, sent an answer that could not be read. Try again in a minute.");
}

/**
 * The subscriptions to these products that are in one of these states, the one started last first,
 * at most 100: as Polar has them now, each as getSubscription reads it.
 */
export async function newestSubscriptions(env: Bindings, productIds: string[], statuses: string[]): Promise<Record<string, unknown>[]> {
  const path = newestPath("/v1/subscriptions/", "-started_at", productIds, statuses);
  return itemsOf(await polarRequest(env, "GET", path), path);
}

/**
 * The orders of these products that are in one of these states, the last one first, at most 100. Null
 * when the token may not read orders: it needs the scope orders:read, which nothing else here does.
 */
export async function newestOrders(env: Bindings, productIds: string[], statuses: string[]): Promise<Record<string, unknown>[] | null> {
  const path = newestPath("/v1/orders/", "-created_at", productIds, statuses);
  const answer = await polarRequest(env, "GET", path, undefined, { forbidden: "null" });
  return answer === null ? null : itemsOf(answer, path);
}

// invoice: the change applies now and Polar bills the prorated difference at once (a larger plan, a
// plan paid by the year instead of the month, or seats added). next_period: Polar schedules the switch
// for the start of the next period, with no proration (a smaller plan, or the month instead of the
// year, so the customer keeps what they paid for until then). prorate: the change applies now and its
// prorated difference goes on the next invoice, as a credit for seats removed.
export type Proration = "invoice" | "next_period" | "prorate";

// What a PATCH of a subscription asks for: another product, another count of seats, or that the change
// Polar has scheduled for the next period is called off, which bills nothing.
type SubscriptionChange =
  | { product_id: string; proration_behavior: Proration }
  | { seats: number; proration_behavior: Proration }
  | { pending_update: null };

// A change billed at once that Polar did not answer in a way that tells whether it went through. It
// may have, so nobody is told that nothing changed: the account shows it when Polar's webhook comes,
// and a caller that asks again gets the subscription read first, as it is then.
const unconfirmed = () =>
  new ApiError(
    502,
    "billing_unavailable",
    "Polar, the payment provider, did not say whether the change went through, so the card may have been charged. Look at the plan again before you repeat it.",
    { unconfirmed: true },
  );

// PATCH /v1/subscriptions/{id}: the subscription as Polar has it after the change. A change billed at
// once that Polar cannot charge the card for (402: the payment failed, or the bank wants the buyer to
// confirm it) has changed nothing there. That is for the person to put right with another card, so it
// is a 409 that says so.
async function updateSubscription(
  env: Bindings,
  subscriptionId: string,
  change: SubscriptionChange,
): Promise<Record<string, unknown>> {
  const path = `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`;
  const billed = "proration_behavior" in change && change.proration_behavior === "invoice";
  let answer: unknown;
  try {
    answer = await polarRequest(env, "PATCH", path, change, { timeoutMs: billed ? CHARGE_TIMEOUT_MS : TIMEOUT_MS });
  } catch (e) {
    if (billed && e instanceof PolarStatusError && e.polarStatus === 402) {
      throw new ApiError(409, "conflict", "The card could not be charged, so nothing changed. Choose another card, then try again.");
    }
    throw billed && !polarRefused(e) ? unconfirmed() : e;
  }
  if (!isObject(answer)) {
    logFailure("Polar's answer is not a subscription", { path });
    throw billed ? unconfirmed() : unavailable("Polar, the payment provider, sent an answer that could not be read. Try again in a minute.");
  }
  return answer;
}

// Moves a subscription to another product, which sells the plan and how it is paid; its seats stay.
// Returns the subscription Polar reports after the change.
export async function switchSubscription(
  env: Bindings,
  subscriptionId: string,
  productId: string,
  proration: "invoice" | "next_period",
): Promise<Record<string, unknown>> {
  return updateSubscription(env, subscriptionId, { product_id: productId, proration_behavior: proration });
}

// Calls off the change scheduled for the subscription's next period, so that it renews as it is.
// Returns the subscription Polar reports after that.
export async function keepSubscription(env: Bindings, subscriptionId: string): Promise<Record<string, unknown>> {
  return updateSubscription(env, subscriptionId, { pending_update: null });
}

// Sets a subscription's seats, the owner's own included, and returns the subscription Polar reports
// after the change.
export async function setSubscriptionSeats(
  env: Bindings,
  subscriptionId: string,
  seats: number,
  proration: "invoice" | "prorate",
): Promise<Record<string, unknown>> {
  return updateSubscription(env, subscriptionId, { seats, proration_behavior: proration });
}

// The seats of a subscription as Polar reports it, the owner's own included; null for a product
// without a seat-based price.
export function subscriptionSeats(subscription: Record<string, unknown>): number | null {
  const seats = subscription.seats;
  return typeof seats === "number" && Number.isSafeInteger(seats) && seats >= 0 ? seats : null;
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

// ---------- a deleted account ----------

// Deletes the user's Polar customer, if there is one: Polar cancels every subscription of theirs at
// once, with no refund, and replaces their email with a hash of it, their name too unless they gave a
// tax ID, and clears their billing address. The records of what was paid stay with Polar, which has
// to keep them as the seller.
//
// The subscription needs a call of its own only when another customer holds it, as one bought before
// accounts had customers of their own may be, so Polar is asked first whose it is. In either case what
// ends the subscription is the last call, so one that fails leaves the plan as it was, and all of it
// can be done again. Returns whether Polar had the customer.
export async function endCustomer(env: Bindings, userId: string, subscriptionId: string | null): Promise<boolean> {
  const subscription = subscriptionId === null ? null : await getSubscription(env, subscriptionId);
  const gone = await polarRequest(env, "DELETE", `/v1/customers/external/${encodeURIComponent(userId)}?anonymize=true`, undefined, { missing: "null" });
  const had = gone !== null;
  if (subscriptionId === null || subscription === null) return had;
  if (isObject(subscription.customer) && subscription.customer.external_id === userId) return had;
  await polarRequest(env, "DELETE", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, undefined, {
    missing: "null",
    already: "AlreadyCanceledSubscription",
  });
  return had;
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
