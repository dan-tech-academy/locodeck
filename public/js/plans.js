// Plans, seats and billing helpers shared by the pricing, billing and team views and by
// every place that shows an API error. They only build strings and markup, so they also run in
// Node for tests.
import { html, fmtNumber, plural } from "./ui/dom.js";
import { icon } from "./ui/icons.js";
import { wave } from "./ui/look.js";

// Where an "Upgrade" action leads. The API's details.upgrade_url names the same page on this
// origin; the hash route keeps the navigation inside the app.
export const BILLING_HREF = "#/billing";

// The plan ids of the API contract, from the smallest plan to the largest.
export const PLAN_IDS = ["free", "plus", "pro"];

export const CREDIT_NOTE = "1 AI credit translates 1 source word into 1 language.";
export const WORDS_NOTE = "Every stored translation counts, in every language, machine output included. Deleting frees words.";

export function planName(id) {
  const s = String(id || "");
  return s ? s[0].toUpperCase() + s.slice(1) : "Unknown";
}

export function planRank(id) {
  return PLAN_IDS.indexOf(id);
}

// ---------- plan limit errors ----------

// A write the account's plan has no room for: HTTP 402 with code plan_limit. Its message says
// what was refused and how to make room; the dashboard adds a way to the billing page.
export function isPlanLimit(err) {
  return Boolean(err) && typeof err === "object" && err.code === "plan_limit";
}

const LIMIT_TITLES = {
  words: "Word limit reached",
  credits: "Not enough AI credits",
  api_keys: "API key limit reached",
  seats: "No seat available",
};

export function planLimitTitle(err) {
  return LIMIT_TITLES[err?.details?.limit] || "Plan limit reached";
}

// The label of the way to the billing page. On Plus and Pro a full team needs another seat, not
// another plan; every other refusal is solved by a larger plan or more credits.
export function planLimitActionLabel(err) {
  const d = err?.details;
  return d?.limit === "seats" && SEAT_PLANS.includes(d?.plan) ? "Add seats" : "Upgrade";
}

// ---------- seats ----------

// The plans that sell seats for the people an owner invites.
export const SEAT_PLANS = ["plus", "pro"];

// The most member seats one account can buy, as POST /v1/billing/seats accepts them.
export const MAX_SEATS = 1000;

// "2 of 3 seats in use", or "Unlimited seats" when the account has no seat limit (billing off). An
// account without seats (Free) has "No seats".
export function seatSummary(seats) {
  const used = Math.max(Number(seats?.used) || 0, 0);
  const allowed = seats?.allowed;
  if (isUnlimited(allowed)) return "Unlimited seats";
  const max = Number(allowed);
  if (!Number.isFinite(max)) return `${plural(used, "seat")} in use`;
  if (max === 0) return used ? `No seats, ${fmtNumber(used)} in use` : "No seats";
  return `${fmtNumber(used)} of ${plural(max, "seat")} in use`;
}

// The seat count typed into the billing page's stepper: a whole number from 0 to MAX_SEATS, and
// not below the seats people and pending invites hold, which the API refuses too.
export function readSeatCount(raw, { used = 0 } = {}) {
  const n = parseWholeNumber(raw);
  if (Number.isNaN(n) || n > MAX_SEATS) return { seats: null, error: `Enter a number from 0 to ${fmtNumber(MAX_SEATS)}.` };
  const held = Math.max(Number(used) || 0, 0);
  if (n < held) {
    return {
      seats: n,
      error: `${plural(held, "seat")} ${held === 1 ? "is" : "are"} taken. Free one on the Team page first.`,
    };
  }
  return { seats: n, error: "" };
}

// A plan's monthly cost with n member seats, in the currency's smallest unit. The plan's price
// already holds the owner's own seat. Null when the two prices cannot be added up: one is missing,
// or they differ in currency or interval.
export function seatTotal(planPrice, seatPrice, seats) {
  if (!planPrice || typeof planPrice !== "object" || !seatPrice || typeof seatPrice !== "object") return null;
  const n = Number(seats);
  const base = Number(planPrice.amount);
  const each = Number(seatPrice.amount);
  if (!Number.isInteger(n) || n < 0 || !Number.isFinite(base) || !Number.isFinite(each)) return null;
  if (String(planPrice.currency || "").toLowerCase() !== String(seatPrice.currency || "").toLowerCase()) return null;
  if (String(planPrice.interval || "") !== String(seatPrice.interval || "")) return null;
  return { plan: base, seats: each * n, total: base + each * n, currency: planPrice.currency, interval: planPrice.interval || null };
}

// "Plus $9 + 3 seats $27 = $36 a month", or "" when the prices cannot be added up.
export function seatChargeLabel(planLabel, planPrice, seatPrice, seats) {
  const t = seatTotal(planPrice, seatPrice, seats);
  if (!t) return "";
  const money = (amount) => formatMoney(amount, t.currency);
  const period = priceParts({ amount: t.total, currency: t.currency, interval: t.interval })?.period || "";
  return `${planLabel} ${money(t.plan)} + ${plural(seats, "seat")} ${money(t.seats)} = ${money(t.total)}${period ? ` ${period}` : ""}`;
}

// The line a plan card adds for its seat price: "+ $9 per seat a month for each person you invite".
export function seatPriceLabel(price) {
  const parts = priceParts(price);
  if (!parts) return "";
  return `+ ${parts.amount} per seat${parts.period ? ` ${parts.period}` : ""} for each person you invite`;
}

// ---------- prices ----------

const PERIODS = { day: "a day", week: "a week", month: "a month", year: "a year" };

// Amounts come in the currency's smallest unit (cents for USD, whole yen for JPY), so the
// divisor is the currency's own number of decimals. Whole amounts drop the decimals ($9, not $9.00).
export function formatMoney(amount, currency) {
  const units = Number(amount);
  if (!Number.isFinite(units)) return "";
  let digits = 2;
  let code = "";
  try {
    const probe = new Intl.NumberFormat("en-US", { style: "currency", currency: String(currency || "") });
    digits = probe.resolvedOptions().maximumFractionDigits;
    code = probe.resolvedOptions().currency;
  } catch {
    // an unknown or missing currency: show the number without a symbol rather than a wrong one
  }
  const value = units / 10 ** digits;
  const fraction = Number.isInteger(value) ? 0 : digits;
  if (!code) return value.toLocaleString("en-US", { minimumFractionDigits: fraction, maximumFractionDigits: fraction });
  return new Intl.NumberFormat("en-US", { style: "currency", currency: code, minimumFractionDigits: fraction, maximumFractionDigits: fraction }).format(value);
}

// { amount: "$9", period: "a month" } for a price object, or null when there is no usable price.
// A free price has no period: "$0", not "$0 a month".
export function priceParts(price) {
  if (!price || typeof price !== "object") return null;
  const amount = formatMoney(price.amount, price.currency);
  if (!amount) return null;
  const interval = String(price.interval || "");
  const period = Number(price.amount) === 0 || !interval ? "" : PERIODS[interval] || `every ${interval}`;
  return { amount, period };
}

export function priceLabel(price) {
  const parts = priceParts(price);
  return parts ? [parts.amount, parts.period].filter(Boolean).join(" ") : "";
}

// ---------- limits and usage ----------

// What is left to spend, the plan's credits and bought ones together; null when nothing counts them.
// Takes the `credits` of GET /v1/billing and the ones /translate answers with.
export function creditsLeft(credits) {
  const plan = credits?.plan === undefined ? credits?.plan_left : credits.plan;
  return plan === null || plan === undefined ? null : plan + (credits.purchased || 0);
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

export function limitLabel(value, { unknown = "Unknown" } = {}) {
  if (isUnlimited(value)) return "Unlimited";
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

export function usageTone(percent) {
  if (percent === null || percent === undefined) return "";
  if (percent >= 100) return "danger";
  if (percent >= 80) return "warning";
  return "";
}

// A bar of consumption in the coverage bar style; empty for an unlimited figure.
export function usageBar(percent, label) {
  if (percent === null) return "";
  const tone = usageTone(percent);
  return html`<span class="cov" role="img" aria-label="${label}"><span class="cov__seg cov__seg--${tone || "translated"}" style="width:${percent.toFixed(2)}%"></span></span>`;
}

// ---------- number input ----------

// A whole number typed by a person: spaces, commas and underscores between digits are allowed.
export function parseWholeNumber(raw) {
  const s = String(raw ?? "").trim().replace(/[\s,_]/g, "");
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

// Whether the account changed in a way a payment causes: another plan, another subscription state
// or period, or more purchased credits. Spending credits meanwhile is not a confirmation.
export function billingChanged(before, after) {
  if (!before || !after) return false;
  const sub = (b) => b.subscription || {};
  const fields = [
    (b) => b.plan?.id,
    (b) => sub(b).status,
    (b) => sub(b).plan,
    (b) => Boolean(sub(b).cancel_at_period_end),
    (b) => sub(b).current_period_end,
    (b) => b.credits?.plan_allowance,
    (b) => b.credits?.period_end,
  ];
  if (fields.some((f) => (f(before) ?? null) !== (f(after) ?? null))) return true;
  return (Number(after.credits?.purchased) || 0) > (Number(before.credits?.purchased) || 0);
}

// ---------- list prices ----------

// What an instance asks for before it sells anything (billing off). With billing on, every price comes
// from Polar through GET /v1/billing/plans, and only the interval sold there is offered.
export const YEARLY_OFF = 0.3;
const usd = (amount, interval = null) => ({ amount, currency: "usd", interval });
const LIST_PRICES = {
  free: { price: usd(0), seat_price: null },
  plus: { price: usd(900, "month"), seat_price: usd(900, "month") },
  pro: { price: usd(2900, "month"), seat_price: usd(900, "month") },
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

// What a plan costs a team of `people`, its owner counted. `shut` is a plan that sells no seats, for
// more than one person. A yearly price is the monthly one less YEARLY_OFF, paid once a year.
export function planFigures(plan, { people = 1, yearly = false } = {}) {
  const invited = Math.max(people - 1, 0);
  const seats = invited ? seatTotal(plan?.price, plan?.seat_price, invited) : null;
  const shut = invited > 0 && !seats;
  const price = seats && !shut ? { ...plan.price, amount: seats.total } : plan?.price;
  const cut = yearly && Number(price?.amount) > 0 ? { ...price, amount: Math.round(price.amount * (1 - YEARLY_OFF)) } : price;
  const parts = priceParts(cut);
  if (!parts) return { amount: "", period: "Price not available", shut };
  const year = cut !== price ? `, ${formatMoney(cut.amount * 12, cut.currency)} a year` : "";
  return { amount: parts.amount, period: `${parts.period}${year}`, shut };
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
    <div class="plan__top"><h2 class="t-head" id="${id}">${plan.name || planName(plan.id)}</h2>${current ? html`<span class="chip chip--wave">${icon("check")}Your plan</span>` : html`<span class="faces" aria-hidden="true" data-faces>${planFaces(plan.seat_price ? people : 1)}</span>`}</div>
    <p class="plan__price"><span class="plan__amount" data-amount>${amount}</span><span class="plan__period" data-period>${period}</span></p>
    <ul class="plan__facts">
      ${fact(plan.words, "words")}
      ${fact(plan.monthly_credits, "AI credits a month")}
      ${fact(keys, isUnlimited(keys) ? "API keys" : count(keys) === 1 ? "API key per project" : "API keys per project")}
    </ul>
    <div class="plan__do" data-do>${shut ? PLAN_SHUT : cta}</div>
  </article>`;
}
export const PLAN_SHUT = html`<p class="plan__no">One person only</p>`;
