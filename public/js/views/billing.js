// Plan: what the account pays for and holds, the seats of its team, and more AI credits. Looking at
// another plan, or at the other way to pay, by the month or by the year, shows its price for the same
// team and what it holds; a button switches to it. Payments happen on Polar's pages; the account changes
// here once Polar's webhook reaches the API, so a return from checkout waits a bounded while for that.
// Seat changes answer with the new count at once.
import { ApiError, api } from "../api.js";
import { t } from "../i18n.js";
import { getAuthConfig, getBilling, keepPaying, takePaying } from "../session.js";
import { setQuery } from "../router.js";
import { read } from "../store.js";
import { fmtDay, fmtNumber, html, nextId, setHtml, setNew } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { wave } from "../ui/look.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, emptyState, errorBox, pageBar, setBusy, showErrorBox, sure, unask } from "../ui/widgets.js";
import {
  INTERVALS,
  MAX_SEATS,
  SEAT_PLANS,
  billingChanged,
  billingMarks,
  creditsLeft,
  intervalSwitch,
  isUnlimited,
  ownSeatPrice,
  packLabel,
  packRow,
  planColor,
  planName,
  planRank,
  priceLabel,
  priceParts,
  readSeatCount,
  safeUrl,
  teamPrice,
  usagePercent,
  yearlyOff,
} from "../plans.js";

// After a checkout or an immediate plan switch: ask again every 3 seconds for 30 seconds at most.
const POLL_EVERY_MS = 3000;
const POLL_FOR_MS = 30000;

// Subscription states in which Polar switches the plan in place instead of opening a checkout.
const LIVE_SUBSCRIPTION = ["active", "trialing", "past_due"];
const isLive = (account) => LIVE_SUBSCRIPTION.includes(account?.subscription?.status);

// chairs drawn at most; the rest is a number
const MAX_CHAIRS = 5;
const PACK_SIZES = [104, 140, 184];
const PACK_COLORS = ["lime", "mint", "amber"];

const boughtSeats = (account) => Math.max(Number(account?.seats?.purchased) || 0, 0);

// How a live subscription is paid now, "month" or "year"; null when nothing is being paid.
const paidBy = (account) => (isLive(account) ? account.plan?.interval || "month" : null);

function wait(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const t = setTimeout(() => resolve(true), ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve(false);
      },
      { once: true },
    );
  });
}

// The API answers { enabled: false } or 404 billing_disabled on an instance without billing.
function isDisabled(account, err) {
  if (err) return err.code === "billing_disabled" || err.status === 404;
  return account?.enabled === false;
}

// ---------- what the account has to hear first ----------

// A card Polar could not charge, or a plan that is set to end: what it says and the button that leads
// to Polar's portal, where both are put right. Null when all is well.
export function standing(account) {
  const sub = account?.subscription;
  const name = account?.plan?.name || planName(account?.plan?.id);
  if (sub?.status === "past_due") return { bad: true, title: t("billing.declined"), act: t("billing.fixCard") };
  if (!sub?.cancel_at_period_end) return null;
  const end = fmtDay(sub.current_period_end);
  return { bad: false, title: end ? t("billing.ends", { plan: name, day: end }) : t("billing.endsSoon", { plan: name }), act: t("billing.keep", { plan: name }) };
}

// The button that opens Polar's customer portal, for an account the API says has one (`portal`):
// a subscription, or credit packs bought without one, whose invoices the portal keeps.
export function portalButton(account) {
  if (account?.portal !== true) return "";
  return html`<button type="button" class="btn btn--block btn--lg" data-action="portal">${icon("external-link")}<span>${t(isLive(account) ? "billing.invoicesAll" : "billing.invoices")}</span></button>`;
}

// ---------- the plan being looked at ----------

// How the page starts: as chosen on Pricing, else as the account pays, else by the year.
export const startInterval = (account, asked) => (INTERVALS.includes(asked) ? asked : account.plan?.interval || "year");

// How the plan being looked at would be paid: as pressed when it is sold both ways, else by the month.
// The account's own plan is paid as it is, also when it is no longer sold so.
export function intervalFor(account, plan, pressed) {
  if (plan.yearly) return pressed;
  return (plan.id === account.plan?.id && paidBy(account)) || "month";
}

// What is paid at once for the seats the account has, or is about to have: { amount: "$226.80",
// line: "a year with 2 seats" }.
export function planPrice(plan, seats, interval = "month") {
  const n = SEAT_PLANS.includes(plan?.id) ? seats : 0;
  const parts = priceParts(teamPrice(plan, { people: n + 1, interval }).price);
  if (!parts) return { amount: "", line: t("plan.noPrice") };
  const { amount, period } = parts;
  if (n) return { amount, line: period ? t("billing.perWithSeats", { period, n }) : t("billing.withSeats", { n }) };
  return { amount, line: period ? t("billing.perForOne", { period }) : t("billing.forOne") };
}

// Where a live subscription goes when the paid period ends: Free when it is set to end, another plan
// or another way to pay when that is scheduled. Null when it goes on as it is.
function nextPlan(account) {
  if (!isLive(account)) return null;
  const { cancel_at_period_end: ends, plan, interval } = account.subscription;
  if (ends) return { id: "free", interval: null };
  const next = { id: plan || account.plan?.id, interval: interval || paidBy(account) };
  return next.id === account.plan?.id && next.interval === paidBy(account) ? null : next;
}

// Whether a change of a live subscription applies at once, with the difference charged, or waits for
// the renewal, as the API decides it: at once for a plan as large or larger that is not paid for a
// shorter time than now.
export const appliesNow = (account, plan, interval) =>
  planRank(plan) >= planRank(account.plan?.id) && !(paidBy(account) === "year" && interval === "month");

// Whether a press on the account's own plan, paid as it is, calls off the change that waits for the
// renewal. A subscription that is set to end is kept in Polar's portal instead.
const callsOff = (account, product, interval) => {
  const next = nextPlan(account);
  return Boolean(next) && next.id !== "free" && product === account.plan?.id && interval === paidBy(account);
};

// What a press on a plan's button does, as this page knows the account: the question the button asks
// first, none when Polar's payment page opens or a change is called off, and the request. The request names that outcome
// (`expected`) and, when the card is charged, the seats the price was for, so when the account has
// changed since and the press would do something else, the server refuses it.
export function planOrder(account, product, interval) {
  const order = (ask, expected, priced) => ({ ask, body: { product, interval, expected, ...priced } });
  if (!isLive(account)) return order("", "checkout");
  if (callsOff(account, product, interval)) return order("", "keep");
  if (appliesNow(account, product, interval)) return order(t("billing.charge"), "now", { seats: boughtSeats(account) });
  const end = fmtDay(account.subscription?.current_period_end);
  return order(end ? t("billing.fromDay", { day: end }) : t("billing.fromRenewal"), "next_period");
}

// "22 Dec 2027": a day of another year is written short, so that it stays in one line with what it says
const shortDay = (at) => fmtDay(at).replace(/^(\d+ \p{L}{3})\p{L}* (\d{4})$/u, "$1 $2");

// What stands where the plan's button goes: the account's own plan and how long it runs, with the way
// to keep it when a change waits, a change already on its way, or the way to this plan, paid by the
// month or by the year.
export function planDo(account, plan, interval = "month") {
  const current = account.plan?.id;
  const paid = paidBy(account);
  const next = nextPlan(account);
  const end = shortDay(account.subscription?.current_period_end);
  const said = (text) => html`<p class="bill__mine">${icon("check")}<span>${text}</span></p>`;
  const go = (label, attrs, glyph = "") => html`<button type="button" class="btn btn--lang btn--lg btn--wide" ${attrs}><span data-word>${label}</span>${glyph ? icon(glyph) : ""}</button>`;

  if (plan.id === current && (!paid || interval === paid)) {
    if (!next) return said(paid && end ? t("billing.renews", { day: end }) : t("plan.yours"));
    const until = said(end ? t("billing.until", { day: end }) : t("plan.yours"));
    if (!callsOff(account, plan.id, interval)) return until;
    const keep = next.id === current ? t("billing.keepPay", { interval }) : t("billing.keep", { plan: planName(current) });
    return html`${until}${go(keep, html`data-pays="${interval}" data-action="plan" data-product="${plan.id}"`)}`;
  }
  if (plan.id === next?.id && (plan.id === "free" || interval === next.interval)) return said(end ? t("billing.yoursFrom", { day: end }) : t("billing.yoursNext"));
  // Back to Free is a cancellation, which Polar's portal handles.
  if (plan.id === "free") return account.portal ? go(t("billing.cancel", { plan: planName(current) }), html`data-action="portal"`, "external-link") : "";
  // a subscription that is set to end is kept first, there too; until then the API refuses a switch
  if (next?.id === "free" && account.portal) return go(t("billing.keepFirst", { plan: planName(current) }), html`data-action="portal"`, "external-link");
  const to = plan.id === current ? t("billing.switchPay", { interval }) : t("billing.switchTo", { plan: plan.name || planName(plan.id) });
  return go(to, html`data-pays="${interval}" data-action="plan" data-product="${plan.id}"`);
}

// ---------- gauges ----------

// The words the account holds, against what the plan being looked at allows.
export function wordsGauge(account, plan) {
  const words = Math.max(Number(account.usage?.words) || 0, 0);
  const n = fmtNumber(words);
  if (isUnlimited(plan.words)) return { level: 4, n, line: t("billing.wordsFree"), full: false };
  const limit = Number(plan.words) || 0;
  const line = words < limit ? t("billing.wordsOf", { limit }) : words > limit ? t("billing.wordsOver", { limit }) : t("billing.wordsFull");
  return { level: usagePercent(words, limit), n, line, full: words >= limit };
}

// AI credits: what is left of the account's own, or what another plan gives a month.
export function creditsGauge(account, plan) {
  if (plan.id !== account.plan?.id) {
    const none = isUnlimited(plan.monthly_credits);
    return { level: 100, n: none ? t("billing.noLimit") : fmtNumber(plan.monthly_credits), line: none ? "" : t("plan.per.month"), empty: false };
  }
  const c = account.credits || {};
  const allowance = c.plan_allowance !== undefined ? c.plan_allowance : account.limits?.monthly_credits;
  if (isUnlimited(allowance)) return { level: 100, n: t("billing.noLimit"), line: "", empty: false };
  const ofPlan = Math.max(Number(c.plan_left) || 0, 0);
  const bought = Math.max(Number(c.purchased) || 0, 0);
  const all = creditsLeft({ plan_left: ofPlan, purchased: bought });
  const end = fmtDay(c.period_end);
  let line = end ? t("billing.leftUntil", { day: end }) : t("billing.left");
  if (bought) line = end ? t("billing.leftBoth", { n: ofPlan, day: end, bought }) : t("billing.leftBought", { bought });
  if (!all) line = Number(allowance) && end ? t("billing.moreOn", { n: Number(allowance), day: end }) : t("billing.noneLeft");
  return { level: all ? usagePercent(all, (Number(allowance) || 0) + bought) : 0, n: fmtNumber(all), line, empty: !all };
}

const gauge = (id, title, palette) => html`<section class="tile tile--lang l-${palette} gauge" data-gauge="${id}">${wave(0, "xl")}<h2 class="t-title">${title}</h2><p class="gauge__n num" data-n></p><p class="t-sub" data-line></p><div data-act></div></section>`;

// ---------- seats ----------

// What the seat stepper's value means: the member seats it asks for, why it cannot be sent, whether
// it is the count the account already has, and what the button says: "Add 2, $18 a month", or
// "Add 2, $151.20 a year" for an account that pays by the year.
export function seatFormState(account, plans, raw) {
  const bought = boughtSeats(account);
  const read = readSeatCount(raw, { used: account?.seats?.used });
  const diff = (read.seats ?? bought) - bought;
  const each = ownSeatPrice(account, plans);
  const price = each && diff > 0 ? priceLabel({ ...each, amount: each.amount * diff }) : "";
  const more = price ? t("billing.addFor", { n: diff, price }) : t("billing.add", { n: diff });
  const label = diff > 0 ? more : diff < 0 ? t("billing.remove", { n: -diff }) : "";
  return { seats: read.seats, error: read.error, unchanged: diff === 0, label };
}

// A change to `seats` member seats as the owner confirms it: whether it adds seats, how many it adds
// or removes, and the request that makes it. The request names the member seats the confirmation
// counted from (`expected`) and the plan it priced them by, so the server refuses it, rather than bill
// another difference or another price, when Polar has something else by now.
export function seatChange(account, seats) {
  const purchased = boughtSeats(account);
  const priced = isLive(account) ? { plan: account.plan?.id, interval: paidBy(account) } : {};
  return { more: seats > purchased, diff: Math.abs(seats - purchased), body: { seats, expected: purchased, ...priced } };
}

// After a seat change the server refused because Polar has other seats, or another plan, than it was
// confirmed for (409 with details.purchased): the account with Polar's count, for the owner to confirm
// again from. Null for any other error.
export function seatsAfterConflict(account, err) {
  const purchased = err?.status === 409 ? err.details?.purchased : undefined;
  if (!Number.isSafeInteger(purchased) || purchased < 0) return null;
  const seats = account?.seats || {};
  // the seats allowed follow the seats bought where they did: on Plus and Pro, the plans that sell them
  const allowed = seats.allowed === seats.purchased ? purchased : seats.allowed;
  return { ...account, seats: { ...seats, purchased, allowed } };
}

// The account as it is now, after the server refused a change (409), which it does when the account is
// not what the change was confirmed for. Null for any other error.
export async function accountAfterConflict(account, err) {
  if (err?.status !== 409) return null;
  const now = await getBilling({ force: true }).catch(() => account);
  return seatsAfterConflict(now, err) || now;
}

// Whether a change may have gone through, and been charged, although it failed: Polar's answer never
// reached the server (502 with details.unconfirmed), the server failed on the way, which may have been
// after the charge, or its own answer never reached the page, also when a proxy's error page did.
export const mayHaveCharged = (err) =>
  err?.details?.unconfirmed === true || ["network", "internal", "overloaded"].includes(err?.code) || (err?.code === "http" && err.status >= 500);

// Whether the account is on the plan a switch was to, paid the way it was to be: what a wait for that
// switch ends with, and not with a seat added meanwhile.
export const isSwitched = (account, { product, interval }) => account.plan?.id === product && paidBy(account) === interval;

// One chair for each seat: taken, free, or about to be bought. With none, what one costs.
function chairs({ used, bought, count, each = "" }) {
  if (!count) return each ? html`<p class="t-sub">${t("billing.each", { price: each })}</p>` : "";
  const drawn = Math.min(count, MAX_CHAIRS);
  const kind = (i) => (i >= bought ? " is-new" : i >= used ? " is-free" : "");
  return html`<div class="faces faces--big" role="img" aria-label="${t("billing.taken", { used, n: bought })}">${Array.from({ length: drawn }, (_, i) => html`<span class="shape s-cookie9${kind(i)}">${icon(i >= bought ? "plus" : "seat")}</span>`)}${count > drawn ? html`<b class="t-title num">+${fmtNumber(count - drawn)}</b>` : ""}</div>`;
}

// The Seats tile. Each person the account invites holds a seat, and so does a pending invite. Plus
// and Pro buy seats here while the subscription is live and not set to end (`for_sale`); Free has
// none. `value` is the stepper's value to keep across a repaint, `error` an API refusal to show.
export function seatsPanel(account, plans = [], { inputId = "seat-count", value = null, error = null } = {}) {
  const seats = account?.seats;
  if (!seats || typeof seats !== "object") return "";
  const list = Array.isArray(plans) ? plans : [];
  const used = Math.max(Number(seats.used) || 0, 0);
  const bought = boughtSeats(account);
  const top = html`<div class="list__top"><h2 class="t-title">${t("billing.seats")}</h2>${used ? html`<a class="chip chip--wave chip--go" href="#/team">${icon("users")}${t("billing.people", { n: used })}</a>` : ""}</div>`;

  if (!SEAT_PLANS.includes(account.plan?.id)) {
    const first = list.find((p) => SEAT_PLANS.includes(p.id));
    const price = priceLabel(first?.seat_price);
    const name = first?.name || planName(SEAT_PLANS[0]);
    return html`${top}<p class="t-sub">${used ? t("billing.noSeats", { n: used }) : price ? t("billing.eachWith", { price, plan: name }) : t("billing.withPlan", { plan: name })}</p>
      <div><button type="button" class="btn btn--lang btn--lg" data-look="${first?.id || SEAT_PLANS[0]}">${t("billing.see", { plan: name })}</button></div>`;
  }
  if (seats.for_sale !== true) {
    const why = account.subscription?.cancel_at_period_end ? t("billing.keepToChange", { plan: planName(account.plan.id) }) : t("billing.onceActive");
    return html`${top}${chairs({ used, bought, count: bought })}<p class="t-sub">${why}</p>`;
  }
  const current = value ?? String(bought);
  const state = seatFormState(account, list, current);
  const count = state.seats ?? bought;
  return html`${top}<div data-chairs>${chairs({ used, bought, count: Math.max(count, used), each: priceLabel(ownSeatPrice(account, list)) })}</div>
    <form class="bill__seat" data-seats-form novalidate>
      <div class="stepper">
        <button type="button" class="btn btn--icon btn--veil" data-step="-1" aria-label="${t("billing.oneFewer")}" aria-controls="${inputId}" aria-disabled="${String(count <= used)}">${icon("minus")}</button>
        <input id="${inputId}" name="seats" value="${current}" inputmode="numeric" autocomplete="off" aria-label="${t("billing.seats")}" />
        <button type="button" class="btn btn--icon btn--veil" data-step="1" aria-label="${t("billing.oneMore")}" aria-controls="${inputId}">${icon("plus")}</button>
      </div>
      <button type="submit" class="btn btn--lang btn--lg" data-update-seats ${state.error || state.unchanged ? html`hidden` : ""}><span data-word>${state.label}</span></button>
      ${errorBox({ box: true, attrs: "data-seats-error", err: error })}
    </form>`;
}

// ---------- the page ----------

const packButton = (p, i, size) => {
  const n = packLabel(p.credits);
  const price = priceLabel(p.price) || t("billing.noPrice");
  return html`<button type="button" class="buy l-${PACK_COLORS[i % PACK_COLORS.length]}" style="${size}" data-action="pack" data-product="${p.id}" aria-label="${t("billing.pack", { size: n, price, n: p.credits })}"><span class="shape s-cookie12"><span class="num">${n}</span></span> <b class="t-title num">${price}</b></button>`;
};

const [ACCOUNT, CATALOG] = ["/v1/billing", "/v1/billing/plans"];
/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = async () => ((await getAuthConfig()).billing ? [ACCOUNT, CATALOG] : []);

export async function render(ctx) {
  const { signal } = ctx;
  ctx.setTitle(t("shell.plan"));
  setHtml(ctx.root, html`${pageBar({ title: t("shell.plan") })}<div class="bill" aria-busy="true"><div class="tile bone bill__now"></div><div class="tile bone gauge"></div><div class="tile bone gauge"></div></div>`);

  // A return from Polar's checkout carries ?checkout=<id>. It is read once and dropped from the
  // address, so a reload shows the page as it is instead of waiting again.
  const returnedFromCheckout = ctx.query.has("checkout");
  const left = takePaying();
  if (returnedFromCheckout) setQuery({ checkout: null });

  let account;
  let catalog;
  try {
    // what was paid a moment ago is not in what was kept before
    [account, catalog] = await Promise.all([read(ACCOUNT, { fresh: returnedFromCheckout || Boolean(left), signal }), read(CATALOG, { signal })]);
  } catch (err) {
    if (!isDisabled(null, err)) throw err;
    account = { enabled: false };
  }
  if (signal.aborted) return;

  if (isDisabled(account) || catalog?.enabled === false) {
    setHtml(
      ctx.root,
      html`${pageBar({ title: t("shell.plan") })}${emptyState({ icon: "check", shape: "sunny", palette: "mint", title: t("billing.nothing.title"), text: t("billing.nothing.text"), actions: html`<a class="btn btn--lang btn--lg" href="#/projects">${t("word.projects")}</a>` })}`,
    );
    return;
  }

  const plans = (Array.isArray(catalog?.plans) ? catalog.plans : []).slice().sort((a, b) => planRank(a.id) - planRank(b.id));
  const packs = Array.isArray(catalog?.credit_packs) ? catalog.credit_packs : [];
  const packSizes = packRow(packs, PACK_SIZES);
  // the account's own plan, if the catalog could not be read whole
  const planOf = (id) => plans.find((p) => p.id === id) || { id, name: planName(id), words: account.limits?.words, monthly_credits: account.limits?.monthly_credits, api_keys_per_project: account.limits?.api_keys_per_project };
  const nameOf = (id) => planOf(id).name || planName(id);
  // the plan being looked at: the one Pricing sent here, or the account's own
  let look = plans.some((p) => p.id === ctx.query.get("plan")) ? ctx.query.get("plan") : account.plan?.id;
  // the way to pay that is pressed; a plan that is not sold so is shown as it is sold
  let interval = startInterval(account, ctx.query.get("interval"));
  // the seat stepper's value survives a repaint
  const seatInputId = nextId("seats");
  let seatValue = null;
  let note = null;
  // Whether a change of the subscription is under way. The next one waits for its answer, since two at
  // the same moment would each be decided, and charged, without the other.
  let changing = false;
  const at = (sel) => ctx.root.querySelector(sel);

  // ---------- drawing ----------

  const noteLine = () =>
    !note ? "" : note.busy ? html`<p class="wait l-peri in"><span class="wiggle" aria-hidden="true"></span>${note.text}</p>` : html`<p class="wait in">${icon("info")}<span>${note.text}</span><button type="button" class="btn" data-action="check">${t("billing.checkAgain")}</button></p>`;
  const setNote = (next) => {
    note = next;
    const slot = at("[data-note]");
    if (slot) setNew(slot, noteLine());
  };

  const setChanging = (on = changing) => {
    changing = on;
    for (const b of ctx.root.querySelectorAll('[data-action="plan"], [data-update-seats]')) b.setAttribute("aria-disabled", String(on));
  };

  // Everything that depends on the plan being looked at, on how it is paid and on the stepper, changed in
  // place, so the water moves to its new level instead of being drawn anew.
  function paintLook() {
    const plan = planOf(look);
    const pays = intervalFor(account, plan, interval);
    const now = at("[data-now]");
    now.className = `tile tile--lang bill__now l-${planColor(look)}`;
    for (const b of now.querySelectorAll("[data-look]")) b.setAttribute("aria-pressed", String(b.dataset.look === look));
    // the seats typed are for the account's own plan as it is paid; a switch keeps the ones it has
    const mine = look === account.plan?.id;
    const typed = seatFormState(account, plans, seatValue ?? String(boughtSeats(account)));
    const seats = mine && pays === paidBy(account) && !typed.error ? typed.seats : boughtSeats(account);
    const { amount, line } = planPrice(plan, seats, pays);
    const pick = now.querySelector("[data-intervals]");
    if (pick) {
      pick.classList.toggle("is-off", !plan.yearly);
      for (const b of pick.querySelectorAll("[data-interval]")) b.setAttribute("aria-pressed", String(b.dataset.interval === pays));
      pick.querySelector("[data-off]").textContent = yearlyOff([plan], { people: seats + 1 });
    }
    at("[data-amount]").textContent = amount;
    at("[data-amount]").style.setProperty("--chars", amount.length);
    at("[data-now] [data-line]").textContent = line;
    const keys = plan.api_keys_per_project;
    at("[data-keys]").textContent = isUnlimited(keys) ? t("billing.keysFree") : t("billing.keys", { n: Number(keys) || 0 });
    setHtml(at("[data-do]"), planDo(account, plan, pays));
    setChanging();

    const fill = (id, g, act) => {
      const el = at(`[data-gauge="${id}"]`);
      el.querySelector(".wave").style.setProperty("--level", Math.round(g.level ?? 0));
      const n = el.querySelector("[data-n]");
      n.textContent = g.n;
      n.style.setProperty("--chars", g.n.length);
      el.querySelector("[data-line]").textContent = g.line;
      setHtml(el.querySelector("[data-act]"), act);
    };
    const words = wordsGauge(account, mine ? { ...plan, words: account.limits?.words ?? null } : plan);
    const up = plans.find((p) => planRank(p.id) > planRank(account.plan?.id));
    fill("words", words, words.full && mine && up ? html`<button type="button" class="btn btn--lang btn--lg btn--wide" data-look="${up.id}">${t("billing.see", { plan: up.name })}</button>` : "");
    const credits = creditsGauge(account, plan);
    const pack = packs[0];
    const packPrice = priceLabel(pack?.price);
    fill("credits", credits, credits.empty && pack ? html`<button type="button" class="btn btn--lang btn--lg btn--wide" data-action="pack" data-product="${pack.id}">${packPrice ? t("billing.getFor", { size: packLabel(pack.credits), price: packPrice }) : t("billing.get", { size: packLabel(pack.credits) })}</button>` : "");
  }

  // What the account is, in the frame that stands on the page: the water moves to where it is now.
  function paint() {
    if (!at("[data-now]")) drawFrame();
    setNote(note);
    const first = standing(account);
    const [alarm, portal] = [at("[data-alarm]"), at("[data-portal]")];
    alarm.hidden = !first;
    setHtml(
      alarm,
      first ? html`<section class="tile alarm ${first.bad ? "tile--bad" : "tile--lang l-peri"}"><span class="shape ${first.bad ? "s-sunny" : "s-cookie9"}">${icon("credit-card")}</span><h2 class="t-head">${first.title}</h2>${account.portal ? html`<button type="button" class="btn btn--lg ${first.bad ? "btn--danger" : "btn--lang"}" data-action="portal">${first.act}</button>` : ""}</section>` : "",
    );
    portal.hidden = !account.portal;
    setHtml(portal, account.portal ? portalButton(account) : "");
    paintSeats();
  }

  const drawFrame = () =>
    setHtml(
      ctx.root,
      html`${pageBar({ title: t("shell.plan") })}
      <div class="bill__note" data-note role="status"></div>
      <div data-alarm hidden></div>
      <div class="bill">
        <section class="tile tile--lang bill__now" data-now aria-label="${t("plan.yours")}">
          <div class="group group--lang" role="group" aria-label="${t("shell.plan")}">${plans.map((p) => html`<button type="button" class="btn btn--lg" aria-pressed="false" data-look="${p.id}">${p.name || planName(p.id)}</button>`)}</div>
          ${plans.some((p) => p.yearly) ? intervalSwitch({ interval }) : ""}
          <p class="bill__price"><span class="num" data-amount></span><small data-line></small></p>
          <div class="chips"><span class="chip chip--wave">${icon("key")}<span data-keys></span></span></div>
          <div data-do></div>
        </section>
        ${gauge("words", t("billing.words"), "mint")}
        ${gauge("credits", t("billing.credits"), "amber")}
        <section class="tile tile--lang l-pink bill__seats" data-seats></section>
        ${packs.length ? html`<section class="tile bill__packs"><div class="list__top"><h2 class="t-title">${t("billing.moreCredits")}</h2><span class="chip">${t("billing.oneCredit")}</span></div><div class="buys fitrow" style="${packSizes.row}">${packs.map((p, i) => packButton(p, i, packSizes.each[i]))}</div></section>` : ""}
      </div>
      <div class="row" data-portal hidden></div>`,
    );

  const showPlan = (id) => {
    look = id;
    paintLook();
    const b = at(`[data-now] [data-look="${CSS.escape(id)}"]`);
    if (b && document.activeElement !== b) b.focus({ preventScroll: true });
    at("[data-now]").scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  // ---------- Polar ----------

  // Polar confirms payments with a webhook, usually within seconds. The page asks a bounded number of
  // times whether the account has `arrived` at what it waits for; it never loops for good. A second wait
  // takes the place of the one before it, so that a change is told once.
  let waits = 0;
  const endWait = () => {
    waits++;
    setNote(null);
  };
  async function awaitConfirmation(text, done, arrived, { payment = false } = {}) {
    const mine = ++waits;
    const over = () => signal.aborted || mine !== waits;
    setNote({ busy: true, text, payment });
    const until = Date.now() + POLL_FOR_MS;
    while (Date.now() < until) {
      await wait(POLL_EVERY_MS, signal);
      if (over()) return;
      let next;
      try {
        next = await getBilling({ force: true, signal });
      } catch {
        if (over()) return;
        continue;
      }
      if (over()) return;
      const differs = JSON.stringify(next) !== JSON.stringify(account);
      account = next;
      if (arrived(account)) {
        note = null;
        look = account.plan?.id;
        interval = account.plan?.interval || interval;
        paint();
        toast(done());
        return;
      }
      if (differs) paint();
    }
    setNote({ text: t("billing.waiting"), payment, again: () => awaitConfirmation(text, done, arrived, { payment }) });
  }

  // What was paid for on Polar's page shows as a change from the account as it was `before`.
  const awaitPayment = (before) =>
    awaitConfirmation(t("billing.confirming"), () => t("billing.confirmed"), (now) => billingChanged(before, now), { payment: true });

  // Whether a switch keeps the plan and changes only how it is paid.
  const samePlan = (product) => product === account.plan?.id;

  // A switch that applies now shows once Polar's webhook has come.
  const awaitSwitch = (order) => {
    const { product, interval: pays } = order;
    const onlyPay = samePlan(product);
    awaitConfirmation(
      onlyPay ? t("billing.switchingPay", { interval: pays }) : t("billing.switchingTo", { plan: nameOf(product) }),
      () => {
        const plan = nameOf(account.plan?.id);
        return onlyPay ? t("billing.youPay", { plan, interval: pays }) : t("billing.youAreOn", { plan });
      },
      (now) => isSwitched(now, order),
    );
  };

  // A checkout answers { url } for Polar's payment page, or { changed, effective } when a live
  // subscription switched in place. True when the browser is leaving for Polar.
  async function afterCheckout(res, order) {
    // it answered, and what it said broke off on the way
    if (!res) throw new ApiError(t("billing.brokenAnswer"), { code: "network" });
    if (res?.url) {
      const url = safeUrl(res.url);
      if (!url) throw new Error(t("billing.badCheckout"));
      keepPaying(billingMarks(account));
      location.assign(url);
      return true;
    }
    if (!res?.changed) throw new Error(t("billing.noAnswer"));
    if (["next_period", "keep"].includes(res.effective)) {
      const { product, interval: pays } = order;
      const kept = res.effective === "keep";
      // what changes at the renewal, or no longer does: the plan, or only how it is paid
      const onlyPay = samePlan(kept ? account.subscription?.plan : product);
      account = { ...account, subscription: { ...account.subscription, plan: product, interval: pays } };
      paint();
      const end = fmtDay(account.subscription?.current_period_end);
      const plan = nameOf(product);
      if (kept) toast(onlyPay ? t("billing.payStays", { interval: pays }) : t("billing.stays", { plan }));
      else if (end) toast(onlyPay ? t("billing.payFrom", { interval: pays, day: end }) : t("billing.from", { plan, day: end }));
      else toast(onlyPay ? t("billing.payNext", { interval: pays }) : t("billing.next", { plan }));
      // nothing was paid here: a payment still on its way is waited for from this account on
      if (note?.payment) awaitPayment(account);
    } else awaitSwitch(order);
    return false;
  }

  // After a refusal the page may be older than the account: another tab, or a payment Polar had not
  // reported yet. It then shows the plan the account has, and the person decides again. True when it did.
  async function catchUp(err) {
    const now = await accountAfterConflict(account, err);
    if (!now || signal.aborted) return false;
    const moved = billingChanged(account, now);
    account = now;
    if (!moved) return false;
    // what the page may have been waiting for is here
    endWait();
    [seatValue, look] = [null, account.plan?.id];
    interval = account.plan?.interval || interval;
    paint();
    return true;
  }

  // `order` is what the API takes: a plan, how it is paid and what that is to do, or a credit pack.
  const checkout = async (btn, order, busy, failure) => {
    setBusy(btn, true, busy);
    try {
      const res = await api("/v1/billing/checkout", { method: "POST", body: order });
      if (signal.aborted) return;
      // the button stays busy while the browser leaves for Polar's page
      if (await afterCheckout(res, order)) return;
    } catch (err) {
      if (signal.aborted) return;
      if (order.expected === "now" && mayHaveCharged(err)) {
        toastError(err, t("billing.notYet"));
        awaitSwitch(order);
      } else {
        const moved = await catchUp(err);
        if (signal.aborted) return;
        toastError(err, failure(err));
        if (moved) showPlan(look);
      }
    }
    if (btn.isConnected) setBusy(btn, false);
  };

  // A live subscription changes with this press alone, so the button asks first, with what happens.
  const choosePlan = async (btn, product, pays) => {
    const { ask, body } = planOrder(account, product, pays);
    if (ask && !sure(btn, "", ask)) return;
    setChanging(true);
    const keep = body.expected === "keep";
    await checkout(btn, body, t(keep ? "billing.keeping" : ask ? "billing.switching" : "billing.opening"), (err) => (!keep ? t("billing.stillOn", { plan: nameOf(account.plan?.id) }) : t(mayHaveCharged(err) ? "billing.notYet" : "billing.unchanged")));
    setChanging(false);
  };

  const openPortal = async (btn) => {
    setBusy(btn, true, t("doing.opening"));
    try {
      const res = await api("/v1/billing/portal", { method: "POST" });
      if (signal.aborted) return;
      const url = safeUrl(res?.url);
      if (!url) throw new Error(t("billing.badPortal"));
      location.assign(url);
      return;
    } catch (err) {
      if (signal.aborted) return;
      toastError(err, t("oops.open"));
    }
    if (btn.isConnected) setBusy(btn, false);
  };

  // ---------- seats ----------

  // Brings the chairs, the button, the error and the price up to date with what is typed.
  function syncSeats() {
    const form = at("[data-seats-form]");
    if (!form) return;
    seatValue = form.elements.seats.value;
    const state = seatFormState(account, plans, seatValue);
    const used = Math.max(Number(account.seats?.used) || 0, 0);
    const bought = boughtSeats(account);
    const count = state.seats ?? bought;
    setHtml(at("[data-chairs]"), chairs({ used, bought, count: Math.max(count, used), each: priceLabel(ownSeatPrice(account, plans)) }));
    form.querySelector('[data-step="-1"]').setAttribute("aria-disabled", String(count <= used));
    showErrorBox(form.querySelector("[data-seats-error]"), state.error ? new Error(state.error) : null);
    form.elements.seats.toggleAttribute("aria-invalid", false);
    if (state.error) form.elements.seats.setAttribute("aria-invalid", "true");
    const submit = form.querySelector("[data-update-seats]");
    if (!submit.dataset.busy) {
      // a yes to one count is none to another
      unask(submit);
      submit.hidden = Boolean(state.error) || state.unchanged;
      setHtml(submit, html`<span data-word>${state.label}</span>`);
    }
    paintLook();
  }

  function stepSeats(by) {
    const input = at(`#${seatInputId}`);
    const now = readSeatCount(input.value).seats ?? boughtSeats(account);
    const used = Math.max(Number(account.seats?.used) || 0, 0);
    input.value = String(Math.min(Math.max(now + by, used), MAX_SEATS));
    syncSeats();
    announce(t("billing.countSeats", { n: Number(input.value) }));
  }

  function paintSeats(error = null) {
    const field = document.activeElement?.id === seatInputId ? document.activeElement : null;
    const caret = field && [field.selectionStart, field.selectionEnd];
    setHtml(at("[data-seats]"), seatsPanel(account, plans, { inputId: seatInputId, value: seatValue, error }));
    paintLook();
    const now = field && at(`#${seatInputId}`);
    if (!now) return;
    now.focus({ preventScroll: true });
    now.setSelectionRange(...caret);
  }

  // Adding seats charges the saved payment method now for the rest of the period, so the button asks
  // first; a refusal (409) stays in the tile. When the seats, the plan or how it is paid changed since
  // the page loaded, the server refuses the change, and the page shows what the account has now, so the
  // owner confirms again from it.
  async function updateSeats(submit) {
    // Enter in the field asks for it too, also while the button is off
    if (changing) return;
    const state = seatFormState(account, plans, at(`#${seatInputId}`).value);
    if (state.error || state.unchanged || state.seats === null) {
      syncSeats();
      at(`#${seatInputId}`).focus();
      return;
    }
    const { more, diff, body } = seatChange(account, state.seats);
    // from the field too, so that Enter held down there is no answer either
    submit.focus({ preventScroll: true });
    if (!sure(submit, "", t(more ? "billing.charge" : "sure.ask"))) return;
    setBusy(submit, true, t(more ? "doing.adding" : "doing.removing"));
    setChanging(true);
    const changed = t(more ? "billing.added" : "billing.removed", { n: diff });
    try {
      const res = await api("/v1/billing/seats", { method: "POST", body });
      if (signal.aborted) return;
      account = { ...account, seats: { ...account.seats, ...(res?.seats && typeof res.seats === "object" ? res.seats : { purchased: state.seats }) } };
      seatValue = null;
      // a wait for an earlier change of the subscription is over, since this one was made on the count and
      // the plan Polar has; one for a payment goes on, and does not take these seats for it
      if (note?.payment) awaitPayment(account);
      else endWait();
      paintSeats();
      toast(changed);
    } catch (err) {
      if (signal.aborted || err?.name === "AbortError") return;
      if (more && mayHaveCharged(err)) {
        seatValue = null;
        paintSeats();
        toastError(err, t("billing.notYet"));
        awaitConfirmation(t("billing.adding", { n: diff }), () => changed, (now) => boughtSeats(now) === state.seats);
        return;
      }
      await catchUp(err);
      if (signal.aborted) return;
      setBusy(submit, false);
      paintSeats(err);
      const field = at(`#${seatInputId}`);
      if (field) field.focus();
      else toastError(err, t("billing.seatsSame"));
      return;
    } finally {
      setChanging(false);
    }
    // other pages read the cached account, so it is fetched again in the background
    getBilling({ force: true }).catch(() => {});
  }

  // ---------- presses ----------

  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest("button");
      if (!btn || btn.disabled || btn.getAttribute("aria-disabled") === "true") return;
      const { action, look: plan, interval: pressed, step, product, pays } = btn.dataset;
      if (plan) showPlan(plan);
      else if (pressed) {
        interval = pressed;
        paintLook();
      } else if (step) stepSeats(Number(step));
      else if (action === "plan") choosePlan(btn, product, pays);
      else if (action === "pack") checkout(btn, { product }, "", () => t("billing.notOpened"));
      else if (action === "portal") openPortal(btn);
      else if (action === "check") note?.again?.();
    },
    { signal },
  );
  ctx.root.addEventListener("input", (e) => e.target.id === seatInputId && syncSeats(), { signal });
  ctx.root.addEventListener(
    "submit",
    (e) => {
      const form = e.target.closest("[data-seats-form]");
      if (!form) return;
      e.preventDefault();
      updateSeats(form.querySelector("[data-update-seats]"));
    },
    { signal },
  );
  // Back from Polar's page, the browser may restore this page as it was left, busy buttons included;
  // showing it afresh also brings the account up to date.
  window.addEventListener("pageshow", (e) => e.persisted && ctx.rerender(), { signal });
  ctx.renew = async () => {
    // a change or a payment that is under way ends with the account as it is then
    if (changing || note) return true;
    const [now, sold] = await Promise.all([read(ACCOUNT, { signal }), read(CATALOG, { signal })]);
    if (isDisabled(now) || JSON.stringify(sold) !== JSON.stringify(catalog)) return false;
    // the plan somebody looks at stays, unless it was the account's own
    if (look === account.plan?.id) look = now.plan?.id;
    if (interval === startInterval(account)) interval = startInterval(now);
    account = now;
    paint();
    return true;
  };

  paint();
  if (!returnedFromCheckout) return;
  // the account as it was when the browser left for Polar, or else as it is on the way back
  const before = left || account;
  if (billingChanged(before, account)) toast(t("billing.confirmed"));
  else awaitPayment(before);
}
