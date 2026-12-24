// Billing for an instance that sells locodeck with Polar (worker/polar.ts): the plans with their
// prices, an account's plan, balances and seats, checkout, plan switches and seat changes, the
// customer portal and Polar's webhook. Plans, balances and seats live in worker/plans.ts. No account
// manages another: an account's plan, credits and seats change only through Polar.
//
// A plan is sold by the month and, where the instance has a product for it, by the year. How an
// account pays is a part of its subscription, as the plan is, and changes the same way.
//
// Payments never change an account directly: Polar reports them with signed webhooks, and the
// subscriptions and orders Polar reports change plans, seats and purchased credits.
// A checkout or a plan switch asks Polar to act and answers at once; the dashboard waits for the
// webhook. A seat change applies the subscription Polar answers with at once, as the webhook would.
// A subscription webhook is only a notice: the subscription's state is read from Polar when it
// arrives, so deliveries may come in any order. When none comes about a renewal or an end, an hourly
// task reads the subscription instead (followOverdueSubscriptions), and when none comes about a
// purchase, others find it among Polar's newest (findUnreportedPlans, findUnreportedPacks).
// Without billing configured (billingEnabled) the plans read as unpriced, and checkout, portal and
// webhook answer 404 billing_disabled.

import { Hono } from "hono";
import type { Context } from "hono";
import { forgetDeleted, wasDeleted } from "./account.ts";
import { requireSessionUser, requireUser } from "./auth.ts";
import { chargeRequest } from "./limits.ts";
import {
  LIVE_SQL,
  LIVE_SUBSCRIPTION_STATUSES,
  PLANS,
  PLAN_IDS,
  SEAT_DECREASE_HOLD_MINUTES,
  accountPlanInserts,
  applySubscription,
  billingEnabled,
  countSeatsUsed,
  getAccountPlan,
  isBillingInterval,
  seatsAllowed,
  seatsBought,
  seatsUsedSql,
} from "./plans.ts";
import type { AccountPlan, BillingInterval, Plan, SubscriptionPlanId, SubscriptionUpdate } from "./plans.ts";
import {
  createCheckout,
  createPortalSession,
  creditPacks,
  endCustomer,
  ensureCustomer,
  getSubscription,
  newestOrders,
  newestSubscriptions,
  planPrice,
  polarRefused,
  productPrice,
  productPrices,
  setSubscriptionSeats,
  subscriptionSeats,
  switchSubscription,
  keepSubscription,
  verifyWebhook,
} from "./polar.ts";
import type { Price } from "./polar.ts";
import type { Bindings, Variables } from "./types.ts";
import { ApiError, err, inBackground, json, jsonObject, nowIso, uuid } from "./util.ts";

type Env = { Bindings: Bindings; Variables: Variables };
type Ctx = Context<Env>;

export const billingRoutes = new Hono<Env>();

// ---------- configuration ----------

type BillingConfig = {
  // the Polar product IDs of each plan's subscription, by how it is paid; a plan sold by the month
  // only has none for the year
  products: Record<SubscriptionPlanId, { month: string; year: string | null }>;
  // credit pack product IDs and the credits each adds, in the configured order
  packs: Map<string, number>;
};

function billingConfig(env: Bindings): BillingConfig | null {
  if (!billingEnabled(env)) return null;
  const id = (value: string | undefined) => (value ?? "").trim();
  return {
    products: {
      plus: { month: id(env.POLAR_PRODUCT_PLUS), year: id(env.POLAR_PRODUCT_PLUS_YEARLY) || null },
      pro: { month: id(env.POLAR_PRODUCT_PRO), year: id(env.POLAR_PRODUCT_PRO_YEARLY) || null },
    },
    packs: creditPacks(env.POLAR_CREDIT_PACKS),
  };
}

const billingDisabled = () => err(404, "billing_disabled", "Billing is off on this instance: it has no plans to buy");

function requireBilling(env: Bindings): BillingConfig {
  const config = billingConfig(env);
  if (!config) throw billingDisabled();
  return config;
}

// What a subscription's product sells: a plan, and how it is paid. Null for a product the instance
// does not sell.
function soldAs(config: BillingConfig, productId: string | null): { plan: SubscriptionPlanId; interval: BillingInterval } | null {
  if (productId === null) return null;
  for (const plan of ["plus", "pro"] as const) {
    if (productId === config.products[plan].month) return { plan, interval: "month" };
    if (productId === config.products[plan].year) return { plan, interval: "year" };
  }
  return null;
}

// The product that sells `plan` paid by `interval`; 400 for a plan not sold by the year.
function productOf(config: BillingConfig, plan: SubscriptionPlanId, interval: BillingInterval): string {
  const productId = config.products[plan][interval];
  if (productId === null) {
    throw err(400, "validation", `${PLANS[plan].name} is not sold by the year on this instance: interval must be month`, {
      field: "interval",
    });
  }
  return productId;
}

// ---------- small readers ----------

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

// To the millisecond, as the database keeps them: SQLite would round the microseconds Polar sends up, and
// a state would look later than itself.
const dateOrNull = (value: unknown): string | null => {
  const ms = Date.parse(str(value) ?? "");
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

const originOf = (c: Ctx) => new URL(c.req.url).origin;

type UserRow = { id: string; email: string; name: string };

const noSuchUser = () => err(401, "unauthorized", "Missing or invalid credentials");

async function sessionUser(c: Ctx, actor: { userId: string }): Promise<UserRow> {
  const user = await c.env.DB.prepare("SELECT id, email, name FROM users WHERE id = ?").bind(actor.userId).first<UserRow>();
  if (!user) throw noSuchUser();
  return user;
}

// ---------- views ----------

// What a plan costs, paid one way: `price` with the owner's own seat, and `seat_price`, what each
// person invited adds, on a plan sold per seat.
type Offer = { price: Price | null; seat_price: Price | null };

// An entry of the plans the instance sells, from Free to Pro: what the plan costs by the month, and
// in `yearly` by the year, null for one not sold so.
function planEntry(plan: Plan, monthly: Offer, yearly: Offer | null) {
  return {
    id: plan.id,
    name: plan.name,
    ...monthly,
    yearly,
    words: plan.words,
    monthly_credits: plan.monthly_credits,
    api_keys_per_project: plan.api_keys_per_project,
  };
}

const FREE: Offer = { price: { amount: 0, currency: "usd", interval: "month" }, seat_price: null };
const UNPRICED: Offer = { price: null, seat_price: null };

// Plan credits left this period; null when the plan's monthly credits are unlimited.
const planLeft = (account: AccountPlan) => (account.limits.monthly_credits === null ? null : Math.max(0, account.plan_credits));

const isSubscriptionPlan = (plan: unknown): plan is SubscriptionPlanId => plan === "plus" || plan === "pro";

const liveSubscription = (account: AccountPlan) =>
  account.subscription_id !== null && LIVE_SUBSCRIPTION_STATUSES.has(account.subscription_status ?? "");

// How the account's subscription is paid now, and from its next renewal; null without a live one. A
// subscription Polar has not reported since migration 0015 is paid by the month, as all were then.
const paidInterval = (account: AccountPlan): BillingInterval | null =>
  liveSubscription(account) ? (account.billing_interval ?? "month") : null;
const nextInterval = (account: AccountPlan): BillingInterval | null =>
  liveSubscription(account) ? (account.subscription_interval ?? paidInterval(account)) : null;

/**
 * Why the account cannot buy or remove seats now, or null when it can: seats are sold with a live
 * Plus or Pro subscription that is not set to end.
 */
function seatsNotForSale(account: AccountPlan): string | null {
  if (!isSubscriptionPlan(account.plan) || !liveSubscription(account)) {
    return "Seats are bought with a Plus or Pro subscription, which this account does not have. Upgrade first.";
  }
  if (account.cancel_at_period_end) {
    return "The subscription ends at the end of this period. Keep it on the Plan page first, then change seats.";
  }
  return null;
}

function accountView(account: AccountPlan, seatsUsed: number) {
  const subscribed = isSubscriptionPlan(account.plan) ? account.plan : null;
  return {
    plan: { id: account.plan, name: PLANS[account.plan].name, interval: paidInterval(account) },
    limits: account.limits,
    usage: { words: account.words_used },
    credits: {
      plan_left: planLeft(account),
      plan_allowance: account.limits.monthly_credits,
      purchased: account.purchased_credits,
      period_start: account.period_start,
      period_end: account.period_end,
    },
    subscription:
      account.subscription_id === null
        ? null
        : {
            status: account.subscription_status,
            plan: account.subscription_plan ?? subscribed,
            interval: nextInterval(account),
            cancel_at_period_end: account.cancel_at_period_end,
            // the end of what is paid for. Where that is not stored (migration 0015) it is the credit
            // period's end, which is the subscription's only while the subscription sets the plan
            current_period_end: subscribed ? (account.billing_end ?? account.period_end) : null,
          },
    // the people the account's team may hold (null: unlimited), those holding a seat (team members
    // and pending invites), the member seats bought through Polar, and whether seats can be bought
    seats: {
      allowed: seatsAllowed(account),
      used: seatsUsed,
      purchased: account.seats_purchased,
      for_sale: seatsNotForSale(account) === null,
    },
  };
}

// ---------- plans and the account ----------

// Public: the pricing page shows it to visitors. Prices come from Polar; when Polar cannot be
// reached the paid entries have no price rather than the page failing. A plan sold per seat costs
// its fixed price plus the owner's own seat (planPrice), and seat_price is what each person invited
// adds; `yearly` has the same two for a plan also sold by the year.
//
// With `patience` (in ms) a price that takes longer is left out like one Polar does not give. The
// caller keeps the question alive with `keep`, so that the next one has the answer.
export async function planCatalog(env: Bindings, hurry?: { patience: number; keep: (asked: Promise<unknown>) => void }) {
  const config = billingConfig(env);
  if (!config) return { enabled: false, plans: PLAN_IDS.map((id) => planEntry(PLANS[id], UNPRICED, null)), credit_packs: [] };
  const late = hurry && new Promise<void>((resolve) => setTimeout(resolve, hurry.patience));
  const soon = <T>(asked: Promise<T>, without: T): Promise<T> => {
    if (!hurry || !late) return asked;
    hurry.keep(asked);
    return Promise.race([asked, late.then(() => without)]);
  };
  // productPrices logs what went wrong; the page shows "Price not available" for that entry
  const offer = (productId: string) =>
    soon(productPrices(env, productId).then((prices): Offer => ({ price: planPrice(prices), seat_price: prices.seat }), () => UNPRICED), UNPRICED);
  const price = (productId: string) => soon(productPrice(env, productId).catch(() => null), null);
  const sold = async (id: SubscriptionPlanId) => {
    const { month, year } = config.products[id];
    const [monthly, yearly] = await Promise.all([offer(month), year === null ? null : offer(year)]);
    return planEntry(PLANS[id], monthly, yearly);
  };
  const packIds = [...config.packs.keys()];
  const [plus, pro, ...packPrices] = await Promise.all([sold("plus"), sold("pro"), ...packIds.map(price)]);
  return {
    enabled: true,
    plans: [planEntry(PLANS.free, FREE, null), plus, pro],
    credit_packs: packIds.map((id, i) => ({ id, credits: config.packs.get(id) ?? 0, price: packPrices[i] ?? null })),
  };
}
export type PlanCatalog = Awaited<ReturnType<typeof planCatalog>>;

billingRoutes.get("/plans", async (c) => json(await planCatalog(c.env)));

// Whether Polar's customer portal has something for the account: a subscription, or a credit pack
// it bought. Credits granted outside Polar alone do not count, since Polar knows nothing of them.
// The portal route opens the portal only for such an account, and GET /v1/billing reports the same.
async function portalAvailable(db: D1Database, account: AccountPlan): Promise<boolean> {
  if (account.subscription_id !== null) return true;
  const purchase = await db
    .prepare("SELECT 1 AS found FROM credit_grants WHERE user_id = ? AND kind = 'purchase' LIMIT 1")
    .bind(account.user_id)
    .first<{ found: number }>();
  return purchase !== null;
}

// The signed-in account's plan, usage and balances; `portal` tells whether POST /portal opens the
// portal.
billingRoutes.get("/", async (c) => {
  const actor = requireUser(c.get("actor"));
  if (!billingEnabled(c.env)) return json({ enabled: false });
  const account = await getAccountPlan(c.env.DB, c.env, actor.userId);
  const seatsUsed = await countSeatsUsed(c.env.DB, actor.userId);
  return json({ enabled: true, ...accountView(account, seatsUsed), portal: await portalAvailable(c.env.DB, account) });
});

// ---------- checkout, plan switches and the portal ----------

const RANK: Record<SubscriptionPlanId, number> = { plus: 1, pro: 2 };

// What choosing a plan does: a payment page opens, the subscription changes and is billed now, it
// changes at the next renewal, or it stays as it is and the change that waits for the renewal is
// called off.
const OUTCOMES = ["checkout", "now", "next_period", "keep"] as const;
type Outcome = (typeof OUTCOMES)[number];
type PlanSwitch = { subscriptionId: string; outcome: Exclude<Outcome, "checkout"> };
const isOutcome = (value: unknown): value is Outcome => OUTCOMES.includes(value as Outcome);

/**
 * How the account's subscription switches in place to `plan` paid by `interval`. It switches now when
 * the account loses nothing it has: to a plan of the same or a higher rank, paid the same way or by
 * the year instead of the month. A smaller plan, or the month instead of the year, waits for the next
 * renewal, so the account keeps until then what it paid for; the plan and interval it has, chosen while
 * such a change waits, call that off. Null when the account has no live subscription, so the plan is
 * bought with a checkout. 409 for what it is on or already switching to, and while the subscription is
 * set to end: it is resumed in the portal before its plan changes, so a switch never bills for, or
 * waits on, a subscription that is about to stop.
 */
function planSwitch(account: AccountPlan, plan: SubscriptionPlanId, interval: BillingInterval): PlanSwitch | null {
  const subscriptionId = account.subscription_id;
  if (subscriptionId === null || !liveSubscription(account)) return null;
  const current = isSubscriptionPlan(account.plan) ? account.plan : account.subscription_plan;
  const paid = paidInterval(account);
  const name = PLANS[plan].name;
  const has = plan === current && interval === paid;
  const renewsOn = plan === account.subscription_plan && interval === nextInterval(account);
  if (has && renewsOn) {
    throw err(409, "conflict", `This account is already on ${name}, paid by the ${interval}.`);
  }
  if (renewsOn) {
    throw err(409, "conflict", `The subscription already changes to ${name}, paid by the ${interval}, at the end of this period.`);
  }
  if (account.cancel_at_period_end) {
    throw err(
      409,
      "conflict",
      "The subscription ends at the end of this period. Keep it on the Plan page first, then change the plan.",
    );
  }
  if (has) return { subscriptionId, outcome: "keep" };
  const smaller = current !== null && RANK[plan] < RANK[current];
  const shorter = paid === "year" && interval === "month";
  return { subscriptionId, outcome: smaller || shorter ? "next_period" : "now" };
}

/**
 * The account's customer in Polar, for a checkout about to open. The account may have been deleted
 * since the request began. Its deletion asks Polar to forget the person once more when the account is
 * gone (worker/account.ts), which covers a customer made before that; one made after it goes here,
 * and no checkout opens. So does one that Polar may have made without its answer coming; when Polar
 * has none yet, it may still make it, and only the log can say so.
 */
async function customerFor(env: Bindings, user: UserRow): Promise<string> {
  const customer = ensureCustomer(env, user.id, user.email);
  // a refusal, of the address (409) or of the request, leaves nothing to come
  const unanswered = await customer.then(
    () => false,
    (e) => !polarRefused(e) && !(e instanceof ApiError && e.status === 409),
  );
  if (!(await wasDeleted(env.DB, user.id))) return customer;
  const had = await forgetDeleted(env, user.id, null);
  if (unanswered && had === false) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "Polar may still make the customer of a deleted account: look for it there, and delete it",
        external_customer_id: user.id,
      }),
    );
  }
  throw noSuchUser();
}

billingRoutes.post("/checkout", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const config = requireBilling(c.env);
  const body = await jsonObject(c);
  const product = body.product;
  const plan = product === "plus" || product === "pro" ? product : null;
  const pack = plan === null && typeof product === "string" && config.packs.has(product) ? product : null;
  if (!plan && !pack) {
    throw err(400, "validation", "product must be plus, pro or the product ID of a credit pack from GET /v1/billing/plans", {
      field: "product",
    });
  }
  const { interval, expected, seats } = body;
  const ofPlans = pack && ["interval", "expected", "seats"].find((field) => body[field] !== undefined);
  if (ofPlans) {
    throw err(400, "validation", `A credit pack is paid once, so it takes no ${ofPlans}`, { field: ofPlans });
  }
  if (interval !== undefined && !isBillingInterval(interval)) {
    throw err(400, "validation", "interval must be month or year", { field: "interval" });
  }
  if (expected !== undefined && !isOutcome(expected)) {
    throw err(400, "validation", "expected must be checkout, now, next_period or keep: what the plan was confirmed to do", { field: "expected" });
  }
  if (seats !== undefined && !isSeatsBought(seats)) {
    throw err(
      400,
      "validation",
      "seats must be a whole number of 0 or more: the seats for the people you invite that the price was confirmed for",
      { field: "seats" },
    );
  }
  const user = await sessionUser(c, actor);
  const origin = originOf(c);

  let productId = pack ?? "";
  if (plan) {
    // The product to buy and, for an account whose subscription gives its plan, how that one is
    // switched in place instead of buying a second one. A request without an interval keeps the way
    // the account pays now, and an account without a subscription pays by the month.
    const decide = (account: AccountPlan) => {
      const paid = interval ?? paidInterval(account) ?? "month";
      return { productId: productOf(config, plan, paid), change: planSwitch(account, plan, paid) };
    };
    let decision = decide(await getAccountPlan(c.env.DB, c.env, actor.userId));
    // the member seats of the subscription, which a switch keeps and which one now is billed for
    let purchased = 0;
    if (decision.change) {
      // Decided again from the subscription as Polar has it now, which may have been set to end,
      // switched or ended in Polar's portal before its webhook came: read and applied, it gets the
      // checks the stored state got.
      const live = await liveSubscriptionState(c.env, config, decision.change.subscriptionId);
      purchased = seatsBought(subscriptionSeats(live));
      decision = decide(await getAccountPlan(c.env.DB, c.env, actor.userId));
    }
    // The person may have confirmed it on a page older than the account, and one that promises a
    // payment page does not ask before a charge.
    const outcome: Outcome = decision.change?.outcome ?? "checkout";
    if (expected !== undefined && expected !== outcome) {
      throw err(
        409,
        "conflict",
        "The plan has changed since this was confirmed, so nothing was charged. Check it and confirm again.",
        { effective: outcome },
      );
    }
    if (decision.change) {
      const { subscriptionId } = decision.change;
      if (outcome === "now") {
        // only a switch billed now has a price to confirm, and it is one for these seats
        if (seats !== undefined && seats !== purchased) throw otherSeats(purchased);
        // the account changes when Polar's webhook confirms it
        await switchSubscription(c.env, subscriptionId, decision.productId, "invoice");
      } else {
        // What waits for the renewal, or no longer does, shows before that webhook comes: a change can
        // be called off only once the account knows of it.
        const askedAt = nowIso();
        const updated =
          outcome === "keep"
            ? await keepSubscription(c.env, subscriptionId)
            : await switchSubscription(c.env, subscriptionId, decision.productId, "next_period");
        await applySubscriptionState(c.env, config, "subscription.updated", { ...updated, id: subscriptionId }, askedAt);
      }
      return json({ changed: true, effective: outcome });
    }
    productId = decision.productId;
  }

  const customer = customerFor(c.env, user);
  // to its end, also when the person closes the page meanwhile
  inBackground(c, customer.catch(() => {}));
  const url = await createCheckout(c.env, {
    productId,
    customerId: await customer,
    userId: user.id,
    successUrl: `${origin}/#/billing?checkout={CHECKOUT_ID}`,
    returnUrl: `${origin}/#/billing`,
    customerIp: clientIp(c.req.header("cf-connecting-ip")),
  });
  return json({ url });
});

/**
 * The subscription as Polar has it now, applied to the account as a webhook reporting it would be
 * (an older state than the one stored changes nothing). Seat decisions are made from it rather than
 * from the stored seats, which may wait on a late webhook. 502 billing_unavailable when Polar cannot
 * be asked or has no such subscription.
 */
async function liveSubscriptionState(env: Bindings, config: BillingConfig, subscriptionId: string): Promise<Record<string, unknown>> {
  const askedAt = nowIso();
  const live = await getSubscription(env, subscriptionId);
  if (!live) {
    throw err(502, "billing_unavailable", "Polar, the payment provider, did not find this account's subscription. Try again in a minute.");
  }
  await applySubscriptionState(env, config, "subscription.updated", { ...live, id: subscriptionId }, askedAt);
  return live;
}

const MAX_SEATS = 1000;

const isSeatCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_SEATS;

// A count of seats Polar has, which its portal may have set above MAX_SEATS, so it has no cap: an owner
// with more seats than that can still confirm a change down to it.
const isSeatsBought = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const seatsLabel = (seats: number) => (seats === 1 ? "1 seat" : `${seats} seats`);

// A change that was confirmed for another count of seats than the subscription has in Polar.
const otherSeats = (purchased: number) =>
  err(
    409,
    "conflict",
    `The subscription has ${seatsLabel(purchased)} in Polar for the people you invite, not the count this change was confirmed from. Check the count and confirm again.`,
    { purchased },
  );

/**
 * Sets the member seats of the account's subscription: `seats` people besides the owner, whose own
 * seat is the subscription's first. Polar bills seats added now and credits seats removed on the
 * next invoice. The change is decided from the subscription as Polar has it now, and the
 * subscription Polar reports after the change applies at once, as the webhook that follows it would
 * apply it, so the answer shows the new count. `expected`, `plan` and `interval`, when sent, are the
 * member seats, the plan and how it is paid that the caller saw when it confirmed the change. When
 * Polar has another count now (seats changed in Polar's portal since, or a decrease whose answer was
 * lost and that Polar did not apply), or the subscription is on another plan or paid another way, the
 * change is refused with what it has now and nothing is sent to Polar: what is billed or credited is
 * always the difference that was confirmed, at the price it was confirmed at. Seats cannot go below the
 * people holding them (team members and pending invites): lowering them stores the new count first, in a
 * statement that counts those people, so an invite sent meanwhile cannot take a seat that is going
 * away. Until Polar reports the change, a state of the subscription no newer than the one read
 * first (a webhook or a read from before Polar applied it) cannot put the previous count back. When
 * Polar then refuses the change (HTTP 4xx), the count stored before comes back, unless something has
 * changed it since; when its answer leaves the outcome unknown, the lower count stays until Polar
 * reports a newer state or the hold ends (SEAT_DECREASE_HOLD_MINUTES in worker/plans.ts).
 */
billingRoutes.post("/seats", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  const config = requireBilling(c.env);
  const body = await jsonObject(c);
  const seats = body.seats;
  if (!isSeatCount(seats)) {
    throw err(400, "validation", `seats must be a whole number from 0 to ${MAX_SEATS}: the people you invite, not counting you`, {
      field: "seats",
    });
  }
  const expected = body.expected;
  if (expected !== undefined && !isSeatsBought(expected)) {
    throw err(
      400,
      "validation",
      "expected must be a whole number of 0 or more: the seats for the people you invite that the change was confirmed from",
      { field: "expected" },
    );
  }
  const { plan, interval } = body;
  if (plan !== undefined && !isSubscriptionPlan(plan)) {
    throw err(400, "validation", "plan must be plus or pro: the plan the change was confirmed on", { field: "plan" });
  }
  if (interval !== undefined && !isBillingInterval(interval)) {
    throw err(400, "validation", "interval must be month or year: how the plan was paid when the change was confirmed", { field: "interval" });
  }
  const db = c.env.DB;
  const holding = (used: number) =>
    err(
      409,
      "conflict",
      `${used === 1 ? "1 person holds a seat" : `${used} people hold seats`} (team members and pending invites). Remove someone or cancel an invite before lowering seats to ${seats}.`,
      { used },
    );
  // what the stored state already refuses is refused without asking Polar
  const stored = await getAccountPlan(db, c.env, actor.userId);
  const storedNotForSale = seatsNotForSale(stored);
  if (storedNotForSale) throw err(409, "conflict", storedNotForSale);
  const used = await countSeatsUsed(db, actor.userId);
  if (seats < used) throw holding(used);

  const subscriptionId = stored.subscription_id ?? "";
  const live = await liveSubscriptionState(c.env, config, subscriptionId);
  const account = await getAccountPlan(db, c.env, actor.userId);
  const notForSale = seatsNotForSale(account);
  if (notForSale) throw err(409, "conflict", notForSale);
  const purchased = seatsBought(subscriptionSeats(live));
  const paid = paidInterval(account);
  if ((plan !== undefined && plan !== account.plan) || (interval !== undefined && interval !== paid)) {
    throw err(
      409,
      "conflict",
      `The subscription is now ${PLANS[account.plan].name}, paid by the ${paid}, not what this change was confirmed for. Check the price and confirm again.`,
      { plan: account.plan, interval: paid, purchased },
    );
  }
  if (expected !== undefined && expected !== purchased) throw otherSeats(purchased);
  if (seats === purchased) throw err(409, "conflict", `The subscription already has ${seatsLabel(seats)} for the people you invite.`);

  let updated: Record<string, unknown>;
  const since = nowIso();
  if (seats > purchased) {
    updated = await setSubscriptionSeats(c.env, subscriptionId, seats + 1, "invoice");
  } else {
    // The lower count is stored with a hold (seats_pending): until Polar reports a state newer than
    // the one just read, which its answer to the change is, a state no newer cannot put the previous
    // count back (applySubscription). A webhook delivered meanwhile reads Polar before it applies the
    // change, so without the hold it would.
    const lowered = await db
      .prepare(
        `UPDATE account_plans SET seats_purchased = ?2, seats_pending = ?2, seats_pending_at = ?3
         WHERE user_id = ?1 AND ${seatsUsedSql("?1")} <= ?2`,
      )
      .bind(actor.userId, seats, since)
      .run();
    if (!lowered.meta.changes) throw holding(await countSeatsUsed(db, actor.userId));
    try {
      updated = await setSubscriptionSeats(c.env, subscriptionId, seats + 1, "prorate");
    } catch (e) {
      // Polar refused the change, so the subscription keeps its seats: this decrease's hold ends and
      // the count stored before comes back, unless a newer state from Polar has settled them since.
      // Without an answer that says so (a timeout, a network error, a 5xx) Polar may have applied
      // it: the lower count and its hold stay, the stricter count for invites, until Polar reports a
      // newer state or the hold ends (SEAT_DECREASE_HOLD_MINUTES in worker/plans.ts).
      if (polarRefused(e)) {
        await db
          .prepare(
            `UPDATE account_plans SET seats_purchased = CASE WHEN seats_purchased = ?2 THEN ?3 ELSE seats_purchased END,
               seats_pending = NULL, seats_pending_at = NULL
             WHERE user_id = ?1 AND seats_pending = ?2 AND seats_pending_at = ?4`,
          )
          .bind(actor.userId, seats, account.seats_purchased, since)
          .run();
      }
      throw e;
    }
  }
  await applySubscriptionState(c.env, config, "subscription.updated", { ...updated, id: subscriptionId }, since);
  const after = await getAccountPlan(db, c.env, actor.userId);
  return json({ seats: { allowed: seatsAllowed(after), used: await countSeatsUsed(db, actor.userId), purchased: after.seats_purchased } });
});

// An address Cloudflare reports, passed on only when it looks like one.
function clientIp(value: string | undefined): string | null {
  const ip = value?.trim() ?? "";
  return ip.length <= 45 && /^[0-9A-Fa-f:.]+$/.test(ip) && /[.:]/.test(ip) ? ip : null;
}

// The customer portal is for accounts with something in it: a subscription or a purchase.
billingRoutes.post("/portal", async (c) => {
  const actor = requireSessionUser(c.get("actor"));
  requireBilling(c.env);
  const account = await getAccountPlan(c.env.DB, c.env, actor.userId);
  if (!(await portalAvailable(c.env.DB, account))) {
    throw err(409, "conflict", "There is nothing to manage yet: this account has no subscription and has bought no credits.");
  }
  const url = await createPortalSession(c.env, actor.userId, `${originOf(c)}/#/billing`);
  return json({ url });
});

// ---------- Polar's webhook ----------

// Polar's payloads are a few kilobytes; a larger body is not Polar's.
const MAX_WEBHOOK_BYTES = 1024 * 1024;

// The raw body, read once, or null when it is larger than `max` or cannot be read.
async function rawBody(req: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > max) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

// The ID of the locodeck user a subscription or an order is about: the user_id checkout put in its
// metadata, else the external ID of its customer, which is the user's ID too (ensureCustomer in
// worker/polar.ts).
function eventUserId(data: Record<string, unknown>): string | null {
  const customer = isObject(data.customer) ? data.customer : {};
  const metadata = isObject(data.metadata) ? data.metadata : {};
  const id = str(metadata.user_id) ?? str(customer.external_id);
  return id === null || id.length > 100 ? null : id;
}

// That user, or null for one this instance does not have.
async function eventUser(db: D1Database, data: Record<string, unknown>): Promise<string | null> {
  const id = eventUserId(data);
  if (id === null) return null;
  const user = await db.prepare("SELECT id FROM users WHERE id = ?").bind(id).first<{ id: string }>();
  return user ? id : null;
}

/**
 * A payment for an account deleted on this instance (worker/account.ts): a checkout it had open was
 * paid afterwards. The customer the payment left in Polar goes, and the subscription, if that is what
 * was bought, ends: nobody keeps paying for an account that is gone. A failure fails the delivery, and
 * Polar's retry tries again. A user this instance never had is left alone: they may belong to another
 * instance that sells through the same Polar organization.
 */
async function endPaymentOfDeleted(env: Bindings, data: Record<string, unknown>, subscriptionId: string | null): Promise<void> {
  const userId = eventUserId(data);
  if (userId === null || !(await wasDeleted(env.DB, userId))) return;
  await endCustomer(env, userId, subscriptionId);
  console.warn(
    JSON.stringify({
      level: "warn",
      message: "an account that had been deleted was paid for; nothing more will be charged. Refund the payment in Polar if the person asks.",
      ...(subscriptionId === null ? { order_id: str(data.id) } : { subscription_id: subscriptionId }),
    }),
  );
}

const productIdOf = (data: Record<string, unknown>) => str(data.product_id) ?? (isObject(data.product) ? str(data.product.id) : null);

// When a subscription last changed. Polar gives no modified_at to one that never changed since it was
// made.
const changedAt = (subscription: Record<string, unknown>): string | null =>
  dateOrNull(subscription.modified_at) ?? dateOrNull(subscription.created_at);

// How long Polar's API may stay behind an event before what it answers is taken as it is. The event
// then stops failing: Polar gives up on one that fails for too long, and on the endpoint after a few.
const CATCH_UP_MS = 10 * 60_000;

/**
 * Whether what Polar's API answered is from before the change an event reports: an older state of the
 * subscription, or none (`read` is null) of one that was only just made.
 */
function isBehind(read: Record<string, unknown> | null, event: Record<string, unknown>): boolean {
  const reported = read ? changedAt(event) : dateOrNull(event.created_at);
  if (reported === null || Date.now() - Date.parse(reported) > CATCH_UP_MS) return false;
  if (!read) return true;
  const answered = changedAt(read);
  return answered !== null && Date.parse(answered) < Date.parse(reported);
}

/**
 * A subscription event says only that the subscription changed: its state comes from Polar now,
 * since Polar delivers events in no particular order and sends failed ones again later, so the
 * payload may be older than what the account already shows. Two deliveries may still read states on
 * either side of a change and apply them in the other order, so the state's modified_at goes along,
 * and the time Polar was asked for it: a state older than the one the account holds changes nothing
 * (applySubscription).
 *
 * The state may also be the older of the two, while Polar's API is behind its own events (isBehind).
 * Nothing else would report that change, so the delivery fails and Polar sends it again.
 *
 * A subscription Polar does not have changes nothing, and is logged. The state names the plan its
 * product sells and how it is paid, what a scheduled switch makes of both, its status and the period
 * paid for. A subscription that gives no access any more (canceled, unpaid, paused, a trial that
 * ended, or past its ended_at) ends the plan, whatever its product: one the instance no longer sells
 * still ends it. So does a revocation (subscription.revoked) of the account's subscription, even when
 * the state read still looks live: revocation is final in Polar, so it does not wait for the read.
 * A live one for a product the instance does not sell changes nothing, and so does one not paid for
 * yet (incomplete), so it cannot end a plan the account has.
 */
async function applySubscriptionEvent(env: Bindings, config: BillingConfig, type: string, data: Record<string, unknown>): Promise<void> {
  const subscriptionId = str(data.id);
  if (!subscriptionId || subscriptionId.length > 100) return;
  const askedAt = nowIso();
  const subscription = await getSubscription(env, subscriptionId);
  if (type !== "subscription.revoked" && isBehind(subscription, data)) {
    throw err(502, "billing_unavailable", "Polar's API does not show the change this event reports yet. Send the event again.");
  }
  if (!subscription) {
    // Most likely POLAR_ACCESS_TOKEN belongs to another organization than the webhook endpoint.
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "Polar has no subscription that a webhook names (HTTP 404); the event changed nothing. Check that POLAR_ACCESS_TOKEN belongs to the organization that sends the webhooks.",
        type: type.slice(0, 100),
        subscription_id: subscriptionId,
      }),
    );
    return;
  }
  await applySubscriptionState(env, config, type, { ...subscription, id: subscriptionId }, askedAt);
}

// What a subscription gives now: its product's plan (null for one the instance does not sell), how it
// is paid, its seats, and whether it ends with the period.
function termsOf(config: BillingConfig, subscription: Record<string, unknown>) {
  const sold = soldAs(config, productIdOf(subscription));
  const recurring = subscription.recurring_interval;
  return {
    plan: sold?.plan ?? null,
    interval: isBillingInterval(recurring) ? recurring : (sold?.interval ?? null),
    seats: subscriptionSeats(subscription),
    cancelAtPeriodEnd: subscription.cancel_at_period_end === true,
  };
}

/**
 * Applies a subscription as Polar reports it now: the state a webhook reads, or the answer to a
 * change the instance asked for (seats), which then shows at once instead of when the webhook that
 * follows arrives. `type` is the event that reported it; only subscription.revoked changes how it
 * applies. The state carries the subscription's seats, whose member seats the account then has.
 * `askedAt` is when the request it answers was sent. `only` says when a state an hourly task read
 * still applies (SubscriptionUpdate in worker/plans.ts). Returns the account as it is afterwards, or
 * null when the state is about no account here or is none to apply.
 */
async function applySubscriptionState(
  env: Bindings,
  config: BillingConfig,
  type: string,
  subscription: Record<string, unknown>,
  askedAt: string,
  only: Pick<SubscriptionUpdate, "holdStartedAt" | "unlessAnotherLive"> = {},
): Promise<AccountPlan | null> {
  const subscriptionId = str(subscription.id);
  if (!subscriptionId || subscriptionId.length > 100) return null;
  const status = str(subscription.status) ?? "";
  if (status === "incomplete") return null;
  const revoked = type === "subscription.revoked";
  const endedAt = dateOrNull(subscription.ended_at);
  const ended = !LIVE_SUBSCRIPTION_STATUSES.has(status) || (endedAt !== null && Date.parse(endedAt) <= Date.now());
  const terms = termsOf(config, subscription);
  if (!terms.plan && !ended && !revoked) return null;
  const userId = await eventUser(env.DB, subscription);
  if (!userId) {
    if (!ended && !revoked) await endPaymentOfDeleted(env, subscription, subscriptionId);
    return null;
  }
  const pending = isObject(subscription.pending_update) ? subscription.pending_update : null;
  const next = pending ? soldAs(config, str(pending.product_id)) : null;
  return applySubscription(env.DB, env, userId, {
    ...terms,
    nextPlan: next?.plan ?? null,
    nextInterval: next?.interval ?? null,
    subscriptionId,
    status,
    periodStart: dateOrNull(subscription.current_period_start),
    periodEnd: dateOrNull(subscription.current_period_end),
    ended,
    modifiedAt: changedAt(subscription),
    askedAt,
    revoked,
    ...only,
  });
}

/**
 * A subscription as Polar has it now, for an hourly task: null when Polar has none, undefined when
 * Polar cannot be asked, which leaves it to the next run. `why` says in the log what needed it.
 */
async function askHourly(env: Bindings, subscriptionId: string, why: string): Promise<Record<string, unknown> | null | undefined> {
  try {
    return await getSubscription(env, subscriptionId);
  } catch (e) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: `${why}, but Polar could not be asked about its subscription; trying again next hour`,
        subscription_id: subscriptionId,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
    return undefined;
  }
}

// The holds the hourly task settles in one run; more wait for the next.
const SEAT_HOLDS_PER_RUN = 5;

/**
 * Settles the seat decreases whose hold has ended without a newer state from Polar: Polar's answer
 * to the change was lost and nothing Polar reported since says whether it applied it, so the
 * account may hold fewer seats than it pays for. Run hourly (worker/index.ts). Each such
 * subscription is read from Polar and applied, which ends the hold: the lower count stays when Polar
 * applied the decrease, and the count Polar has comes back when it did not. When Polar answers but
 * its state does not apply (a subscription that ended for good, or one Polar no longer has), the
 * hold ends with the count as stored. One Polar cannot be asked about now waits for the next run.
 * The state read applies only while the same hold is still stored: a newer state that came while
 * Polar was read has settled it, and the read may come from before that state. Does nothing while
 * billing is off.
 */
export async function settleSeatHolds(env: Bindings, now = new Date()): Promise<void> {
  const config = billingConfig(env);
  if (!config) return;
  const rows = await env.DB.prepare(
    `SELECT user_id, subscription_id, seats_pending_at FROM account_plans
     WHERE seats_pending IS NOT NULL AND subscription_id IS NOT NULL
       AND julianday(?1) >= julianday(seats_pending_at) + ${SEAT_DECREASE_HOLD_MINUTES} / 1440.0
     ORDER BY seats_pending_at LIMIT ${SEAT_HOLDS_PER_RUN}`,
  )
    .bind(now.toISOString())
    .all<{ user_id: string; subscription_id: string; seats_pending_at: string }>();
  for (const row of rows.results ?? []) {
    const askedAt = nowIso();
    const live = await askHourly(env, row.subscription_id, "a seat decrease's hold has ended");
    if (live === undefined) continue;
    if (live) {
      await applySubscriptionState(env, config, "subscription.updated", { ...live, id: row.subscription_id }, askedAt, {
        holdStartedAt: row.seats_pending_at,
      });
    }
    // the same hold, when the state did not end it
    await env.DB.prepare(
      "UPDATE account_plans SET seats_pending = NULL, seats_pending_at = NULL WHERE user_id = ?1 AND seats_pending_at = ?2",
    )
      .bind(row.user_id, row.seats_pending_at)
      .run();
  }
}

// The overdue subscriptions the hourly task reads in one run; more wait for the next.
const OVERDUE_PER_RUN = 10;

// How long a live subscription goes without being read from Polar, and how many of those that went
// longer one run reads. They have a limit of their own, so that they never take the turn of a missed
// renewal.
const ASK_AGAIN_DAYS = 7;
const ASK_AGAIN_PER_RUN = 10;

/**
 * Follows the subscriptions whose paid period ended over an hour ago without a word from Polar: the
 * event about their renewal or their end was lost, as when Polar stopped sending to an endpoint that
 * kept failing. Any other live one is read once a week, since one paid by the year may end long before
 * its period does. Run hourly (worker/index.ts). Each is read from Polar and applied as that event
 * would be, so a renewal gives its credits and an end puts the account on Free. One that Polar cannot
 * be asked about now, does not have or has not renewed yet, or whose product the instance does not
 * sell, stays as it is and overdue; the order is random, so such ones never keep the others waiting.
 * Does nothing while billing is off.
 */
export async function followOverdueSubscriptions(env: Bindings, now = new Date()): Promise<void> {
  const config = billingConfig(env);
  if (!config) return;
  const rows = await env.DB.prepare(
    `WITH live AS (
       SELECT subscription_id, subscription_asked_at,
         julianday(?1) > julianday(COALESCE(billing_end, period_end)) + 1 / 24.0 AS overdue
       FROM account_plans
       WHERE subscription_id IS NOT NULL AND subscription_status IN ${LIVE_SQL}
     )
     SELECT * FROM (SELECT subscription_id FROM live WHERE overdue ORDER BY random() LIMIT ${OVERDUE_PER_RUN})
     UNION ALL
     SELECT * FROM (
       SELECT subscription_id FROM live
       WHERE NOT overdue AND (subscription_asked_at IS NULL OR julianday(?1) > julianday(subscription_asked_at) + ${ASK_AGAIN_DAYS})
       ORDER BY random() LIMIT ${ASK_AGAIN_PER_RUN}
     )`,
  )
    .bind(now.toISOString())
    .all<{ subscription_id: string }>();
  for (const { subscription_id: id } of rows.results ?? []) {
    const askedAt = nowIso();
    const live = await askHourly(env, id, "a subscription is due to be read again");
    if (live === undefined) continue;
    if (live) {
      await applySubscriptionState(env, config, "subscription.updated", { ...live, id }, askedAt);
      if (soldAs(config, productIdOf(live)) || !LIVE_SUBSCRIPTION_STATUSES.has(str(live.status) ?? "")) continue;
    }
    console.warn(
      JSON.stringify({
        level: "warn",
        message: live
          ? "the product of an account's subscription is not one this instance sells, so its renewals give no credits. Set the product again for as long as anybody pays for it."
          : "Polar has no such subscription (HTTP 404); the account keeps its plan. Check that POLAR_ACCESS_TOKEN belongs to the organization that sold it.",
        subscription_id: id,
      }),
    );
  }
}

// Each refund of a credit pack order is a grant whose external ID starts with the order's prefix.
const refundPrefix = (orderId: string) => `refund:${orderId}:`;

// SQL for the credits the refunds of one order recorded so far add up to, as one row with one column
// `credits`: 0 or less, since refund grants are negative. `user` and `prefix` name the parameters
// that hold the user and the order's refundPrefix.
const orderRefundsSql = (user: string, prefix: string) =>
  `SELECT COALESCE(SUM(credits), 0) AS credits FROM credit_grants
   WHERE user_id = ${user} AND kind = 'refund' AND substr(external_id, 1, length(${prefix})) = ${prefix}`;

/**
 * A paid credit pack adds its credits once, keyed by the order. Orders of subscriptions need
 * nothing: each period's renewal arrives as a subscription event.
 *
 * Polar does not deliver events in order, so a refund of the order may have been recorded already
 * (applyOrderRefunded records it without touching the balance while the purchase is missing). The
 * purchase therefore adds its credits less what the order's recorded refunds take back, 0 at least,
 * so it never takes the account's other credits, even if the pack's size changed in between. One
 * batch records the purchase and moves the balance, and moves it only when that batch recorded the
 * purchase, so a repeated report adds nothing. D1 runs batches one at a time, so a refund recorded
 * at the same moment is counted either here or by the refund's own batch, never both.
 */
async function applyOrderPaid(env: Bindings, config: BillingConfig, data: Record<string, unknown>): Promise<void> {
  const productId = productIdOf(data);
  const credits = productId === null ? undefined : config.packs.get(productId);
  const orderId = str(data.id);
  if (!credits || !orderId) return;
  const userId = await eventUser(env.DB, data);
  if (!userId) return endPaymentOfDeleted(env, data, null);
  const db = env.DB;
  const id = uuid();
  const now = new Date();
  await db.batch([
    ...accountPlanInserts(db, userId, now),
    db
      .prepare(
        `INSERT INTO credit_grants (id, user_id, kind, credits, external_id, note, created_at)
         VALUES (?1, ?2, 'purchase', ?3, ?4, ?5, ?6) ON CONFLICT (external_id) DO NOTHING`,
      )
      .bind(id, userId, credits, orderId, `Credit pack ${productId}`, now.toISOString()),
    db
      .prepare(
        `UPDATE account_plans SET purchased_credits = max(0, purchased_credits + max(0, ?1 + (${orderRefundsSql("?3", "?5")}))),
           updated_at = ?2
         WHERE user_id = ?3 AND EXISTS (SELECT 1 FROM credit_grants WHERE id = ?4)`,
      )
      .bind(credits, now.toISOString(), userId, id, refundPrefix(orderId)),
  ]);
}

/**
 * A refunded credit pack takes its credits back, never below 0 purchased credits: those already
 * spent stay spent. A partial refund takes back the same share of the pack's credits as of its
 * price (refunded_amount of net_amount, both before tax); refunds of one order add up to its
 * credits at most. The pack's credits are those of the purchase as recorded or, while no purchase
 * is recorded, those config.packs gives the order's product. A refund of an order that is no credit
 * pack (a subscription's, a product the instance does not sell) records nothing, nor does one that
 * names another account than the order's recorded purchase.
 *
 * Each refund is one grant per refunded total, so a repeated report of the same refund takes nothing
 * more. What a refund takes is worked out in the statement that records it, from the refunds of the
 * order recorded by then, so refunds processed at the same time take the pack's credits once.
 *
 * Polar does not deliver events in order, so a refund may arrive before the purchase it refunds. It
 * is recorded all the same, but the balance moves only when the order's purchase is recorded as the
 * batch runs; otherwise applyOrderPaid takes the recorded refunds off the credits it adds. So the
 * balance ends the same in either order and on replays, and a refund that arrives first never takes
 * the account's other credits.
 */
async function applyOrderRefunded(env: Bindings, config: BillingConfig, data: Record<string, unknown>): Promise<void> {
  const orderId = str(data.id);
  if (!orderId) return;
  const userId = await eventUser(env.DB, data);
  if (!userId) return;
  const db = env.DB;
  const purchase = await db
    .prepare("SELECT user_id, credits FROM credit_grants WHERE external_id = ? AND kind = 'purchase'")
    .bind(orderId)
    .first<{ user_id: string; credits: number }>();
  if (purchase && purchase.user_id !== userId) {
    // the event names another account than the purchase did: recording it under this one would
    // keep a later, correct report of the same refund out (external IDs are unique)
    console.warn(JSON.stringify({ level: "warn", message: "refund names another account than its purchase", order_id: orderId }));
    return;
  }
  const productId = productIdOf(data);
  const bought = purchase ? purchase.credits : productId === null ? 0 : (config.packs.get(productId) ?? 0);
  if (!(bought > 0)) return;
  const refunded = data.refunded_amount;
  const paid = data.net_amount;
  // without both amounts (or for an order that cost nothing) the whole pack goes back
  const amounts =
    typeof refunded === "number" && Number.isFinite(refunded) && typeof paid === "number" && Number.isFinite(paid) && paid > 0;
  const share = amounts ? Math.min(1, Math.max(0, refunded / paid)) : 1;
  // what the order's refunds take back in all once this one applies
  const target = Math.round(bought * share);
  if (target <= 0) return;
  const prefix = refundPrefix(orderId);
  const id = uuid();
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        `INSERT INTO credit_grants (id, user_id, kind, credits, external_id, note, created_at)
         SELECT ?1, ?2, 'refund', -(?3 + recorded.credits), ?4, ?5, ?6
         FROM (${orderRefundsSql("?2", "?7")}) AS recorded
         WHERE ?3 + recorded.credits > 0
         ON CONFLICT (external_id) DO NOTHING`,
      )
      .bind(id, userId, target, `${prefix}${amounts ? refunded : "full"}`, `Refund of order ${orderId}`, now, prefix),
    db
      .prepare(
        `UPDATE account_plans SET purchased_credits = max(0, purchased_credits + (SELECT credits FROM credit_grants WHERE id = ?1)),
           updated_at = ?2
         WHERE user_id = ?3 AND EXISTS (SELECT 1 FROM credit_grants WHERE id = ?1)
           AND EXISTS (SELECT 1 FROM credit_grants WHERE external_id = ?4 AND user_id = ?3 AND kind = 'purchase')`,
      )
      .bind(id, now, userId, orderId),
  ]);
}

/**
 * Applies a purchase that an hourly task found in Polar and no event had reported, and logs it, as
 * Polar's events may not be arriving at all. `apply` says whether the account took it. One that fails is
 * left to the next run and keeps none of the others waiting.
 */
async function applyUnreported(purchase: Record<string, string | null>, apply: () => Promise<boolean>): Promise<void> {
  const warn = (message: string, more = {}) => console.warn(JSON.stringify({ level: "warn", message, ...purchase, ...more }));
  try {
    if (!(await apply())) {
      return warn("a subscription that Polar had not reported was found, but its account did not take it: it has another live one, or holds this one as ended for good. Check in Polar that nobody pays for a plan they do not get.");
    }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return warn("a purchase that Polar had not reported was found but could not be applied; trying again next hour", { error });
  }
  warn("a purchase or a change of a subscription that Polar had not reported was found and handled as its event would have been. Check under Settings > Webhooks in Polar that the endpoint is enabled.");
}

/**
 * Finds the plans that were bought while Polar's events were lost, as when Polar turned off an endpoint
 * that kept failing: the buyer has paid and is still on the plan they had. Run hourly (worker/index.ts),
 * after the overdue subscriptions, so that an account whose last one ended unnoticed is free to take the
 * next. Polar is asked once for its newest live subscriptions to the plans sold here:
 * - An account without a live one gets its own, the last one started if there are more, as its event
 *   would have given it.
 * - An account that has one keeps it, also when a webhook brings it while this runs (unlessAnotherLive),
 *   and gets what changed in it since: its status, plan, interval, seats or cancellation. Polar moves
 *   modified_at for changes that no event reports too, such as another card, so nothing else counts.
 *   While a seat decrease is in flight (SEAT_DECREASE_HOLD_MINUTES in worker/plans.ts) the account is
 *   left to it; a list asked for after that is Polar's word on it.
 * - One of an account deleted here is ended in Polar, and one of a user this instance never had is left
 *   alone (endPaymentOfDeleted).
 * Does nothing while billing is off.
 */
export async function findUnreportedPlans(env: Bindings): Promise<void> {
  const config = billingConfig(env);
  if (!config) return;
  const productIds = Object.values(config.products).flatMap(({ month, year }) => (year === null ? [month] : [month, year]));
  const askedAt = nowIso();
  const subscriptions = await newestSubscriptions(env, productIds, [...LIVE_SUBSCRIPTION_STATUSES]);
  const listed = subscriptions.map((subscription) => {
    const { plan, interval, seats, cancelAtPeriodEnd } = termsOf(config, subscription);
    const shown = [str(subscription.status), plan, interval, seatsBought(seats), cancelAtPeriodEnd ? 1 : 0];
    return [eventUserId(subscription), str(subscription.id), changedAt(subscription), shown];
  });
  const rows = await env.DB.prepare(
    `SELECT min(l.key) AS place FROM json_each(?1) AS l
     LEFT JOIN users u ON u.id = json_extract(l.value, '$[0]')
     LEFT JOIN account_plans a ON a.user_id = u.id
     WHERE CASE
       WHEN u.id IS NULL THEN json_extract(l.value, '$[0]') IN (SELECT id FROM deleted_accounts)
       WHEN COALESCE(a.subscription_status, '') NOT IN ${LIVE_SQL} THEN 1
       ELSE a.subscription_id = json_extract(l.value, '$[1]')
         AND (a.seats_pending IS NULL OR julianday(?2) >= julianday(a.seats_pending_at) + ${SEAT_DECREASE_HOLD_MINUTES} / 1440.0)
         AND julianday(json_extract(l.value, '$[2]')) > julianday(a.subscription_modified_at)
         AND json_extract(l.value, '$[3]')
           <> json_array(a.subscription_status, a.plan, a.billing_interval, a.seats_purchased, a.cancel_at_period_end) END
     GROUP BY COALESCE(u.id, l.key)
     ORDER BY place`,
  )
    .bind(JSON.stringify(listed), askedAt)
    .all<{ place: number }>();
  for (const { place } of rows.results ?? []) {
    const subscription = subscriptions[place];
    const id = str(subscription.id);
    await applyUnreported({ subscription_id: id }, async () => {
      const account = await applySubscriptionState(env, config, "subscription.updated", subscription, askedAt, { unlessAnotherLive: true });
      // null for one of a deleted account, which has ended in Polar now
      return account === null || (account.subscription_id === id && LIVE_SUBSCRIPTION_STATUSES.has(account.subscription_status ?? ""));
    });
  }
}

/**
 * Finds the credit packs that were bought while Polar's events were lost, as findUnreportedPlans finds
 * the plans: the newest paid orders of the packs sold here, asked for once, less those whose purchase
 * is recorded. An order that was refunded in part adds the credits that are left: its refund is
 * recorded first, which moves nothing before the purchase is, so a run that stops in between leaves
 * the order to be found again. One of an account deleted here charges nothing more and is left alone.
 * Without the scope orders:read the token may not list orders, and the packs wait. Does nothing while
 * billing is off.
 */
export async function findUnreportedPacks(env: Bindings): Promise<void> {
  const config = billingConfig(env);
  if (!config || config.packs.size === 0) return;
  const orders = await newestOrders(env, [...config.packs.keys()], ["paid", "partially_refunded"]);
  if (orders === null) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "POLAR_ACCESS_TOKEN may not read orders (HTTP 403), so credit packs whose purchase Polar never reported are not found. Give it the scope orders:read under Settings > Access Tokens in Polar.",
      }),
    );
    return;
  }
  const rows = await env.DB.prepare(
    `SELECT l.key AS place FROM json_each(?1) AS l
     JOIN users u ON u.id = json_extract(l.value, '$[1]')
     WHERE NOT EXISTS (SELECT 1 FROM credit_grants g WHERE g.external_id = json_extract(l.value, '$[0]') AND g.kind = 'purchase')
     ORDER BY l.key`,
  )
    .bind(JSON.stringify(orders.map((order) => [str(order.id), eventUserId(order)])))
    .all<{ place: number }>();
  for (const { place } of rows.results ?? []) {
    const order = orders[place];
    await applyUnreported({ order_id: str(order.id) }, async () => {
      if (order.status === "partially_refunded") await applyOrderRefunded(env, config, order);
      await applyOrderPaid(env, config, order);
      return true;
    });
  }
}

async function applyEvent(env: Bindings, config: BillingConfig, type: string, data: Record<string, unknown>): Promise<void> {
  if (type.startsWith("subscription.")) await applySubscriptionEvent(env, config, type, data);
  else if (type === "order.paid") await applyOrderPaid(env, config, data);
  else if (type === "order.refunded") await applyOrderRefunded(env, config, data);
  // other events (checkouts, customers, benefits) change nothing here
}

/**
 * Polar's deliveries. Billing must be on, and the body small and signed, before anything is read from
 * the database; a request refused before its signature passes is charged against its client address
 * (the /v1 middleware does not charge this path while billing is on, see worker/index.ts). A delivery
 * counts once: its webhook-id is recorded in billing_events once the event has applied, and a
 * delivery whose id is recorded answers 200 at once. A delivery that fails is not recorded, so
 * Polar's retry applies it; every event applies idempotently, so a delivery applied twice (a retry
 * while the first attempt still runs) changes nothing more.
 */
billingRoutes.post("/webhook", async (c) => {
  const config = requireBilling(c.env);
  const body = await rawBody(c.req.raw, MAX_WEBHOOK_BYTES);
  if (body === null) {
    await chargeRequest(c, null);
    throw err(400, "validation", "The request body could not be read or is larger than 1 MiB");
  }
  const verdict = await verifyWebhook((c.env.POLAR_WEBHOOK_SECRET ?? "").trim(), c.req.raw.headers, body);
  if (verdict !== "ok") {
    await chargeRequest(c, null);
    throw err(
      401,
      "unauthorized",
      verdict === "stale"
        ? "The webhook timestamp is more than 5 minutes from now"
        : "The webhook-id, webhook-timestamp and webhook-signature headers do not match the body",
    );
  }
  let event: unknown;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body));
  } catch {
    throw err(400, "validation", "The webhook body is not JSON");
  }
  const type = isObject(event) ? event.type : null;
  const data = isObject(event) ? event.data : null;
  if (typeof type !== "string" || !isObject(data)) throw err(400, "validation", "The webhook body has no type or data");
  const db = c.env.DB;
  const deliveryId = (c.req.header("webhook-id") ?? "").trim();
  const seen = await db.prepare("SELECT 1 AS seen FROM billing_events WHERE id = ?").bind(deliveryId).first<{ seen: number }>();
  if (seen) return json({ ok: true });
  await applyEvent(c.env, config, type, data);
  await db
    .prepare("INSERT INTO billing_events (id, type, received_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING")
    .bind(deliveryId, type.slice(0, 100), new Date().toISOString())
    .run();
  return json({ ok: true });
});
