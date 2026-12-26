// Plans, seats and billing helpers shared by the pricing, billing and team views and by
// every place that shows an API error. They only build strings and markup, so they also run in
// Node for tests.
import { formatter, hasText, numberLocale, t } from "./i18n.js";
import { html, fmtNumber } from "./ui/dom.js";
import { icon } from "./ui/icons.js";
import { wave } from "./ui/look.js";

// Where an "Upgrade" action leads. The API's details.upgrade_url names the same page on this
// origin; the hash route keeps the navigation inside the app.
export const BILLING_HREF = "#/billing";

// The plan ids of the API contract, from the smallest plan to the largest.
export const PLAN_IDS = ["free", "plus", "pro"];

// The AI credits every account gets once, as the Worker gives them (WELCOME_CREDITS in worker/plans.ts).
export const WELCOME_CREDITS = 1_000;

export function planName(id) {
  const s = String(id || "");
  return s ? s[0].toUpperCase() + s.slice(1) : t("word.unknown");
}

export function planRank(id) {
  return PLAN_IDS.indexOf(id);
}

// ---------- plan limit errors ----------

// A write the account's plan has no room for: HTTP 402 with code plan_limit. Its message says
// what was refused and how to make room; the dashboard adds a way to the Plan page.
export function isPlanLimit(err) {
  return Boolean(err) && typeof err === "object" && err.code === "plan_limit";
}

export function planLimitTitle(err) {
  const own = `plan.limit.${err?.details?.limit}`;
  return t(hasText(own) ? own : "plan.limit.any");
}

// The label of the way to the Plan page. On Plus and Pro a full team needs another seat, not
// another plan; every other refusal is solved by a larger plan or more credits.
export function planLimitActionLabel(err) {
  const d = err?.details;
  return d?.limit === "seats" && SEAT_PLANS.includes(d?.plan) ? t("plan.addSeats") : t("do.upgrade");
}

// ---------- seats ----------

// The plans that sell seats for the people an owner invites.
export const SEAT_PLANS = ["plus", "pro"];

// The most member seats one account can buy, as POST /v1/billing/seats accepts them.
export const MAX_SEATS = 1000;

// The seat count typed into the Plan page's stepper: a whole number from 0 to MAX_SEATS, and
// not below the seats people and pending invites hold, which the API refuses too.
export function readSeatCount(raw, { used = 0 } = {}) {
  const n = parseWholeNumber(raw);
  if (Number.isNaN(n) || n > MAX_SEATS) return { seats: null, error: t("plan.seats.range", { most: MAX_SEATS }) };
  const held = Math.max(Number(used) || 0, 0);
  if (n < held) {
    return { seats: n, error: t("plan.seats.held", { n: held }) };
  }
  return { seats: n, error: "" };
}

const sameCurrency = (a, b) => String(a.currency || "").toLowerCase() === String(b.currency || "").toLowerCase();

// What a plan costs with n member seats, in the currency's smallest unit. The plan's price already
// holds the owner's own seat. Null when the two prices cannot be added up: one is missing, or they
// differ in currency or interval.
export function seatTotal(planPrice, seatPrice, seats) {
  if (!planPrice || typeof planPrice !== "object" || !seatPrice || typeof seatPrice !== "object") return null;
  const n = Number(seats);
  const base = Number(planPrice.amount);
  const each = Number(seatPrice.amount);
  if (!Number.isInteger(n) || n < 0 || !Number.isFinite(base) || !Number.isFinite(each)) return null;
  if (!sameCurrency(planPrice, seatPrice)) return null;
  if (String(planPrice.interval || "") !== String(seatPrice.interval || "")) return null;
  return { plan: base, seats: each * n, total: base + each * n, currency: planPrice.currency, interval: planPrice.interval || null };
}

// ---------- prices ----------

// How many decimals a currency has, and its code: none for an unknown or missing one, whose amounts
// then show without a symbol rather than with a wrong one.
function currencyOf(currency) {
  try {
    const { maximumFractionDigits: digits, currency: code } = new Intl.NumberFormat("en-US", { style: "currency", currency: String(currency || "") }).resolvedOptions();
    return { digits, code };
  } catch {
    return { digits: 2, code: "" };
  }
}

// An amount as programs read it: "9.00" for 900 US cents, "900" for 900 yen.
export const decimalAmount = (amount, currency) => {
  const { digits } = currencyOf(currency);
  return (Number(amount) / 10 ** digits).toFixed(digits);
};

// Amounts come in the currency's smallest unit (cents for USD, whole yen for JPY), so the
// divisor is the currency's own number of decimals. Whole amounts drop the decimals ($9, not $9.00).
export function formatMoney(amount, currency) {
  const units = Number(amount);
  if (!Number.isFinite(units)) return "";
  const { digits, code } = currencyOf(currency);
  const value = units / 10 ** digits;
  const fraction = Number.isInteger(value) ? 0 : digits;
  const digitsShown = { minimumFractionDigits: fraction, maximumFractionDigits: fraction };
  // "$9" in English and "9 $" in Vietnamese, never "US$"; the dollars of other countries say whose they are
  const currencyDisplay = code === "USD" ? "narrowSymbol" : "symbol";
  const money = code ? { style: "currency", currency: code, currencyDisplay, ...digitsShown } : digitsShown;
  return formatter(Intl.NumberFormat, numberLocale(), money).format(value);
}

// { amount: "$9", period: "a month" } for a price object, or null when there is no usable price.
// A free price has no period: "$0", not "$0 a month".
export function priceParts(price) {
  if (!price || typeof price !== "object") return null;
  const amount = formatMoney(price.amount, price.currency);
  if (!amount) return null;
  const interval = String(price.interval || "");
  const own = `plan.per.${interval}`;
  const period = Number(price.amount) === 0 || !interval ? "" : hasText(own) ? t(own) : t("plan.per.other", { interval });
  return { amount, period };
}

export function priceLabel(price) {
  const parts = priceParts(price);
  return parts ? [parts.amount, parts.period].filter(Boolean).join(" ") : "";
}

// A plan is paid by the month or by the year, in the API's words.
export const INTERVALS = ["month", "year"];

// A plan's prices when it is paid that way: { price, seat_price }, both null where it is not sold so.
export const pricesOf = (plan, interval) => (interval === "year" ? plan?.yearly : plan) || { price: null, seat_price: null };

// What one more seat costs an account: the price of its own plan, paid as the account pays.
export const ownSeatPrice = (account, plans) =>
  pricesOf((plans || []).find((p) => p.id === account?.plan?.id), account?.plan?.interval).seat_price;

// What a plan costs a team of `people`, its owner counted: the price in the API's shape, null when it
// is not known. `shut` is a plan that sells no seats, for more than one person.
export function teamPrice(plan, { people = 1, interval = "month" } = {}) {
  const { price, seat_price: each } = pricesOf(plan, interval);
  const invited = Math.max(people - 1, 0);
  const sum = invited ? seatTotal(price, each, invited) : null;
  return { price: sum ? { ...price, amount: sum.total } : price || null, shut: invited > 0 && !sum };
}

// What paying by the year takes off twelve months, as "−30%": the least among the plans sold both
// ways, for this many people, and never rounded up. Empty when it takes nothing off.
export function yearlyOff(plans, { people = 1 } = {}) {
  const off = plans.flatMap((plan) => {
    const { price: month } = teamPrice(plan, { people });
    const { price: year } = teamPrice(plan, { people, interval: "year" });
    if (month?.interval !== "month" || year?.interval !== "year" || !sameCurrency(month, year)) return [];
    const twelve = Number(month.amount) * 12;
    return twelve > 0 && Number(year.amount) > 0 ? [Math.floor(((twelve - year.amount) * 100) / twelve)] : [];
  });
  const least = off.length ? Math.min(...off) : 0;
  return least > 0 ? `−${least}%` : "";
}

// Monthly or Yearly, side by side, with what the year takes off (yearlyOff) in the yearly one.
export const intervalSwitch = ({ interval, off = "", size = "" }) => {
  const press = (id, label) => html`<button type="button" class="btn${size ? ` btn--${size}` : ""}" data-interval="${id}" aria-pressed="${String(id === interval)}">${label}</button>`;
  return html`<div class="group" role="group" aria-label="${t("plan.period")}" data-intervals>${press("month", t("plan.monthly"))}${press("year", html`${t("plan.yearly")}<span class="off" data-off>${off}</span>`)}</div>`;
};

// ---------- limits and usage ----------

// What is left to spend, the plan's credits and bought ones together; null when nothing counts them.
// Takes the `credits` of GET /v1/billing and the ones /translate answers with.
export function creditsLeft(credits) {
  const plan = credits?.plan === undefined ? credits?.plan_left : credits.plan;
  return plan === null || plan === undefined ? null : plan + (credits.purchased || 0);
}

// The widths a row of credit packs is drawn at, as the custom properties .fitrow (components.css)
// reads: `sizes` in px by a pack's place, the last one for every pack after it.
export function packRow(packs, sizes) {
  const px = packs.map((_, i) => sizes[Math.min(i, sizes.length - 1)]);
  return { row: `--n:${px.length};--all:${px.reduce((sum, w) => sum + w, 0)}`, each: px.map((w) => `--px:${w}`) };
}

// "5k" for 5,000 credits, on the shape of a credit pack.
export const packLabel = (n) => (n >= 1000 && n % 1000 === 0 ? `${fmtNumber(n / 1000)}k` : fmtNumber(n));

// The API sends null for an unlimited figure.
export function isUnlimited(value) {
  return value === null;
}

function count(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return NaN;
}

export function limitLabel(value, { unknown = t("word.unknown") } = {}) {
  if (isUnlimited(value)) return t("plan.unlimited");
  const n = count(value);
  return Number.isFinite(n) ? fmtNumber(n) : unknown;
}

// Share of a limit in use, 0 to 100, or null when there is no limit to measure against.
export function usagePercent(used, limit) {
  if (isUnlimited(limit)) return null;
  const max = count(limit);
  if (!Number.isFinite(max)) return null;
  const n = Math.max(count(used) || 0, 0);
  if (max <= 0) return 100;
  return Math.min((n / max) * 100, 100);
}

// ---------- number input ----------

// A whole number typed by a person: spaces, commas and underscores between digits are allowed, and so is
// what the language of the page puts between thousands.
export function parseWholeNumber(raw) {
  const { value: between } = formatter(Intl.NumberFormat, numberLocale()).formatToParts(1000000).find(({ type }) => type === "group") ?? { value: "" };
  const typed = String(raw ?? "").trim();
  const s = (/^\d{1,3}(\D\d{3})+$/.test(typed) ? typed.replaceAll(between, "") : typed).replace(/[\s,_]/g, "");
  if (!/^\d+$/.test(s)) return NaN;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : NaN;
}

// ---------- links from the API ----------

// Addresses the dashboard follows or links to come from the API; only these schemes are used, so
// a javascript: or data: address can never run in the page.
export function safeUrl(url, protocols = ["https:", "http:"]) {
  try {
    const u = new URL(String(url ?? ""));
    return protocols.includes(u.protocol) ? u.href : "";
  } catch {
    return "";
  }
}

// ---------- confirming a payment ----------

// Whether the account changed in a way a payment causes: another plan or another way to pay it,
// another subscription state or period, another number of seats bought, or more purchased credits.
// Credits spent meanwhile are no confirmation, nor is a new month of the plan's own, which starts by
// itself, nor somebody taking a seat.
export function billingChanged(before, after) {
  if (!before || !after) return false;
  const sub = (b) => b.subscription || {};
  const fields = [
    (b) => b.plan?.id,
    (b) => b.plan?.interval,
    (b) => sub(b).status,
    (b) => sub(b).plan,
    (b) => sub(b).interval,
    (b) => Boolean(sub(b).cancel_at_period_end),
    (b) => sub(b).current_period_end,
    (b) => Number(b.seats?.purchased) || 0,
  ];
  if (fields.some((f) => (f(before) ?? null) !== (f(after) ?? null))) return true;
  return (Number(after.credits?.purchased) || 0) > (Number(before.credits?.purchased) || 0);
}

// The part of an account that billingChanged() looks at, to keep while the browser is on Polar's page.
export function billingMarks({ plan, subscription, seats, credits }) {
  const pick = (from, names) => from && Object.fromEntries(names.map((name) => [name, from[name]]));
  return {
    plan: pick(plan, ["id", "interval"]),
    subscription: pick(subscription, ["status", "plan", "interval", "cancel_at_period_end", "current_period_end"]),
    seats: pick(seats, ["purchased"]),
    credits: pick(credits, ["purchased"]),
  };
}

// Polar returns the buyer with customer_session_token in the query, in front of the #… part: a key to
// their customer portal, which has no place in the address bar, the history or a copied link. The
// address without it, or "" when it holds none.
export function withoutPolarToken(href) {
  const url = new URL(href);
  if (!url.searchParams.has("customer_session_token")) return "";
  url.searchParams.delete("customer_session_token");
  return url.href;
}

// ---------- list prices ----------

// What an instance asks for before it sells anything (billing off). With billing on, every price comes
// from Polar through GET /v1/billing/plans.
const usd = (amount, interval = null) => ({ amount, currency: "usd", interval });
const LIST_PRICES = {
  free: { price: usd(0), seat_price: null, yearly: null },
  plus: { price: usd(900, "month"), seat_price: usd(900, "month"), yearly: { price: usd(7560, "year"), seat_price: usd(7560, "year") } },
  pro: { price: usd(2900, "month"), seat_price: usd(900, "month"), yearly: { price: usd(24360, "year"), seat_price: usd(7560, "year") } },
};
const LIST_PACKS = [
  { id: "5k", credits: 5_000, price: usd(500) },
  { id: "25k", credits: 25_000, price: usd(2000) },
  { id: "100k", credits: 100_000, price: usd(6000) },
];

// The catalog to show: the API's own when it sells, else its plans and limits with the list prices.
export function priceList(catalog) {
  const plans = Array.isArray(catalog?.plans) ? catalog.plans : [];
  const packs = Array.isArray(catalog?.credit_packs) ? catalog.credit_packs : [];
  if (catalog?.enabled) return { selling: true, plans, packs };
  return { selling: false, plans: plans.map((p) => ({ ...p, ...LIST_PRICES[p.id] })), packs: LIST_PACKS };
}

// ---------- plan cards ----------

// The color of a plan, the same on the pricing page and on the account's plan page.
const PLAN_COLORS = { free: "mint", plus: "peri", pro: "violet" };
export const planColor = (id) => PLAN_COLORS[id] || "sky";

// What a plan's card says it costs a team of `people`, its owner counted. A price paid by the year reads
// by the month, to be set beside the monthly one, with the whole year after it: "$6.30", "a month,
// $75.60 a year". A plan that is not sold by the year has its monthly price then too.
export function planFigures(plan, { people = 1, yearly = false } = {}) {
  const { price, shut } = teamPrice(plan, { people, interval: yearly && plan?.yearly ? "year" : "month" });
  const year = yearly && price?.interval === "year" && Number(price.amount) > 0;
  const parts = priceParts(year ? { ...price, amount: Math.round(price.amount / 12), interval: "month" } : price);
  if (!parts) return { amount: "", period: t("plan.noPrice"), shut };
  return { amount: parts.amount, period: year ? t("plan.yearSum", { month: parts.period, year: priceLabel(price) }) : parts.period, shut };
}

// The people a price is for, one seat each, up to five.
export const planFaces = (people) => html`${Array.from({ length: Math.min(Math.max(people, 1), 5) }, () => html`<span class="shape s-cookie9">${icon("seat")}</span>`)}`;

// How full a plan's card stands: the more words it holds, the higher the water.
const planLevel = (plan) => (isUnlimited(plan.words) ? 100 : Math.min(12 + Math.round(Math.max(count(plan.words) || 0, 0) / 2900), 80));

// One plan with its price for this many people and what it holds. `cta` is what the card offers.
export function planCard(plan, { people = 1, yearly = false, current = false, cta = "" } = {}) {
  const { amount, period, shut } = planFigures(plan, { people, yearly });
  const id = `plan-${String(plan.id || "x").replace(/[^a-z0-9-]/gi, "")}-title`;
  const fact = (value, label) => html`<li><b>${limitLabel(value)}</b><span>${label}</span></li>`;
  const keys = plan.api_keys_per_project;
  return html`<article class="plan l-${planColor(plan.id)}${shut ? " is-shut" : ""}" aria-labelledby="${id}" data-plan="${plan.id}">
    ${wave(planLevel(plan), "xl")}
    <div class="plan__top"><h2 class="t-head" id="${id}">${plan.name || planName(plan.id)}</h2>${current ? html`<span class="chip chip--wave">${icon("check")}${t("plan.yours")}</span>` : html`<span class="faces" aria-hidden="true" data-faces>${planFaces(plan.seat_price ? people : 1)}</span>`}</div>
    <p class="plan__price"><span class="plan__amount" data-amount>${amount}</span><span class="plan__period" data-period>${period}</span></p>
    <ul class="plan__facts">
      ${fact(plan.words, t("plan.words"))}
      ${fact(plan.monthly_credits, plan.id === "free" ? t("plan.creditsToStart", { n: WELCOME_CREDITS }) : t("plan.credits"))}
      ${fact(keys, isUnlimited(keys) ? t("plan.apiKeysAll") : t("plan.apiKeys", { n: count(keys) || 0 }))}
    </ul>
    <div class="plan__do" data-do>${shut ? planShut() : cta}</div>
  </article>`;
}
export const planShut = () => html`<p class="plan__no">${t("plan.onePerson")}</p>`;
