// Plans, seats and billing helpers shared by the pricing, billing, admin and team views and by
// every place that shows an API error. They only build strings and markup, so they also run in
// Node for tests.
import { html, raw, fmtNumber, plural } from "./ui/dom.js";
import { icon } from "./ui/icons.js";

// Where an "Upgrade" action leads. The API's details.upgrade_url names the same page on this
// origin; the hash route keeps the navigation inside the app.
export const BILLING_HREF = "#/billing";

// The plan ids of the API contract, from the smallest plan to the largest.
export const PLAN_IDS = ["free", "plus", "pro", "enterprise"];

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

// The plans that sell seats for the people an owner invites. Enterprise seats are set by an admin.
export const SEAT_PLANS = ["plus", "pro"];

// The most member seats one account can buy, as POST /v1/billing/seats accepts them.
export const MAX_SEATS = 1000;

// "2 of 3 seats in use", or "Unlimited seats" when the account has no seat limit (billing off,
// Enterprise, or an admin's unlimited override). An account without seats (Free) has "No seats".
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
  if (Number.isNaN(n) || n > MAX_SEATS) return { seats: null, error: `Enter a whole number of seats from 0 to ${fmtNumber(MAX_SEATS)}.` };
  const held = Math.max(Number(used) || 0, 0);
  if (n < held) {
    return {
      seats: n,
      error: `${plural(held, "seat")} ${held === 1 ? "is" : "are"} in use. Remove someone or cancel a pending invite on the Team page before lowering seats to ${fmtNumber(n)}.`,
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

// The API sends null for an unlimited figure; a negative number is the stored form of the same.
export function isUnlimited(value) {
  return value === null || (typeof value === "number" && value < 0);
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

// ---------- admin input ----------

// A whole number typed by a person: spaces, commas and underscores between digits are allowed.
export function parseWholeNumber(raw) {
  const s = String(raw ?? "").trim().replace(/[\s,_]/g, "");
  if (!/^\d+$/.test(s)) return NaN;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : NaN;
}

// A custom limit: empty means unlimited (null); anything else must be a whole number.
export function parseLimitInput(raw) {
  if (String(raw ?? "").trim() === "") return null;
  const n = parseWholeNumber(raw);
  if (Number.isNaN(n)) throw new RangeError("Enter a whole number, or leave the field empty for unlimited.");
  return n;
}

// An admin's seat limit for an account, as PATCH /v1/admin/accounts/:id takes it: empty clears it
// (null, the plan's own seats), -1 is unlimited, anything else a whole number.
export function parseSeatsOverride(raw) {
  const s = String(raw ?? "").trim();
  if (s === "") return null;
  if (s === "-1") return -1;
  const n = parseWholeNumber(s);
  if (Number.isNaN(n)) throw new RangeError("Enter a whole number, -1 for unlimited, or leave the field empty for the plan's seats.");
  return n;
}

// The seats override as the admin's field shows it: empty for none, -1 for unlimited.
export function seatsOverrideValue(override) {
  if (override === null || override === undefined) return "";
  const n = Number(override);
  if (!Number.isFinite(n)) return "";
  return n < 0 ? "-1" : String(n);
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

export function contactUrl(url) {
  return safeUrl(url, ["https:", "http:", "mailto:"]);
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

// ---------- plan cards ----------

// One plan with its price and limits. Enterprise limits are set per account by an admin, so they
// read "Custom" rather than the plan defaults. `badge` marks the current plan when no call to
// action already says so. A plan that sells seats says what each invited person costs.
export function planCard(plan, { current = false, badge = current, cta = "", level = 2 } = {}) {
  const enterprise = plan.id === "enterprise";
  const parts = enterprise ? null : priceParts(plan.price);
  const seats = enterprise ? "" : seatPriceLabel(plan.seat_price);
  const limit = (v) => (enterprise ? "Custom" : limitLabel(v));
  const id = `plan-${String(plan.id || "x").replace(/[^a-z0-9-]/gi, "")}-title`;
  const tag = level === 3 ? "h3" : "h2";
  let price;
  if (enterprise) price = html`<span class="plan__amount">Contact us</span>`;
  else if (parts) price = html`<span class="plan__amount">${parts.amount}</span>${parts.period ? html`<span class="plan__period">${parts.period}</span>` : ""}`;
  else price = html`<span class="plan__period">Price not available</span>`;
  return html`<article class="plan${current ? " plan--current" : ""}" aria-labelledby="${id}">
    <div class="plan__head">${raw(`<${tag} class="plan__name" id="${id}">`)}${plan.name || planName(plan.id)}${raw(`</${tag}>`)}${current && badge ? html`<span class="badge badge--accent">Current plan</span>` : ""}</div>
    <p class="plan__price">${price}</p>
    ${seats ? html`<p class="plan__seats">${seats}</p>` : ""}
    <dl class="plan__limits">
      <div><dt>Words stored</dt><dd>${limit(plan.words)}</dd></div>
      <div><dt>AI credits a month</dt><dd>${limit(plan.monthly_credits)}</dd></div>
      <div><dt>API keys per project</dt><dd>${limit(plan.api_keys_per_project)}</dd></div>
    </dl>
    <p class="plan__all">${icon("check")}<span>Every feature included</span></p>
    ${cta ? html`<div class="plan__cta">${cta}</div>` : ""}
  </article>`;
}
