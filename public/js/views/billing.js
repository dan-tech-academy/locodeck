// Billing: the account's plan, what it uses this period, the seats of its team, plan changes, AI
// credit packs and the Polar customer portal. Payments happen on Polar's pages; the account changes
// here once Polar's webhook reaches the API, so a return from checkout waits a bounded while for
// that to happen. Seat changes answer with the new count at once.
import { api } from "../api.js";
import { getBilling } from "../session.js";
import { setQuery } from "../router.js";
import { html, fmtNumber, fmtDate, nextId, plural } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, emptyState, skeletonLines, setBusy, badge, errorDetail } from "../ui/widgets.js";
import { confirmDialog } from "../ui/dialog.js";
import { toast, toastError } from "../ui/toast.js";
import {
  CREDIT_NOTE,
  WORDS_NOTE,
  MAX_SEATS,
  SEAT_PLANS,
  planCard,
  planName,
  planRank,
  priceLabel,
  priceParts,
  limitLabel,
  isUnlimited,
  usagePercent,
  usageBar,
  safeUrl,
  contactUrl,
  billingChanged,
  seatSummary,
  readSeatCount,
  seatChargeLabel,
} from "../plans.js";

// After a checkout or an immediate plan switch: ask again every 3 seconds for 30 seconds at most.
const POLL_EVERY_MS = 3000;
const POLL_FOR_MS = 30000;

// Subscription states in which Polar switches the plan in place instead of opening a checkout.
const LIVE_SUBSCRIPTION = ["active", "trialing", "past_due"];

function section(id, title, desc, body) {
  return html`<section class="section" aria-labelledby="${id}">
    <div class="section__intro"><h2 class="section__title" id="${id}">${title}</h2>${desc ? html`<p class="section__desc">${desc}</p>` : ""}</div>
    <div class="section__body">${body}</div>
  </section>`;
}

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

function notice(n) {
  if (!n) return "";
  const glyph = { success: "check-circle", accent: "info", warning: "alert-triangle" }[n.tone] || "info";
  return html`<div class="callout callout--${n.tone || "accent"} billing-notice">
    ${n.busy ? html`<span class="spinner spinner--sm" aria-hidden="true"></span>` : icon(glyph)}
    <div class="callout__body"><span class="callout__title">${n.title}</span>${n.text ? html`<span>${n.text}</span>` : ""}</div>
  </div>`;
}

function statusOf(account) {
  const sub = account.subscription;
  const plan = account.plan?.id;
  const end = fmtDate(sub?.current_period_end);
  if (plan === "enterprise") return { text: "Your limits are set by the instance admin, and payment happens outside the dashboard." };
  if (sub?.cancel_at_period_end) {
    return {
      badge: badge(end ? `Ends ${end}` : "Ending", "warning"),
      text: html`The subscription ends${end ? ` on ${end}` : " at the end of this period"}. The account then returns to Free; nothing is deleted.`,
    };
  }
  if (sub?.status === "past_due") {
    return { badge: badge("Payment past due", "danger"), text: "Polar could not take the last payment. Update the payment method under Manage subscription." };
  }
  if (sub && LIVE_SUBSCRIPTION.includes(sub.status)) {
    const next = sub.plan && sub.plan !== plan ? planName(sub.plan) : "";
    return {
      badge: badge("Active", "success"),
      text: next ? `Changes to ${next}${end ? ` on ${end}` : " at the end of this period"}.` : end ? `Renews on ${end}.` : "",
    };
  }
  const renews = fmtDate(account.credits?.period_end);
  return { text: renews ? `AI credits renew on ${renews}.` : "" };
}

// The button that opens Polar's customer portal, for an account the API says has one (`portal`):
// a subscription, or credit packs bought without one, whose invoices the portal keeps.
export function portalButton(account) {
  if (account?.portal !== true) return "";
  const sub = account.subscription;
  const label = sub && LIVE_SUBSCRIPTION.includes(sub.status) ? "Manage subscription" : "Invoices and payments";
  return html`<button type="button" class="btn" data-action="portal">${icon("external-link")}<span>${label}</span></button>`;
}

function usageRow({ label, value, bar = "", note = "" }) {
  return html`<div class="usage__row">
    <div class="usage__head"><span class="usage__label">${label}</span><span class="usage__value">${value}</span></div>
    ${bar}
    ${note ? html`<p class="usage__note">${note}</p>` : ""}
  </div>`;
}

function usagePanel(account) {
  const limits = account.limits || {};
  const credits = account.credits || {};
  const words = Number(account.usage?.words) || 0;
  const wordsPct = usagePercent(words, limits.words);
  const allowance = credits.plan_allowance !== undefined ? credits.plan_allowance : limits.monthly_credits;
  const left = Math.max(Number(credits.plan_left) || 0, 0);
  const creditsPct = isUnlimited(allowance) ? null : usagePercent(Math.max((Number(allowance) || 0) - left, 0), allowance);
  const renews = fmtDate(credits.period_end);
  return html`<div class="panel usage">
    ${usageRow({
      label: "Words stored",
      value: html`${fmtNumber(words)} <span class="muted">${isUnlimited(limits.words) ? "used, Unlimited" : `of ${limitLabel(limits.words)}`}</span>`,
      bar: usageBar(wordsPct, `${Math.round(wordsPct ?? 0)}% of the words limit used`),
      note: WORDS_NOTE,
    })}
    ${usageRow({
      label: "AI credits this period",
      value: isUnlimited(allowance) ? "Unlimited" : html`${fmtNumber(left)} left <span class="muted">of ${limitLabel(allowance)}</span>`,
      bar: usageBar(creditsPct, `${Math.round(creditsPct ?? 0)}% of this period's AI credits used`),
      note: `${renews ? `Plan credits renew on ${renews} and do not roll over. ` : ""}${CREDIT_NOTE}`,
    })}
    ${usageRow({
      label: "Purchased AI credits",
      value: fmtNumber(credits.purchased),
      note: "Never expire. Used after the plan's credits for the period run out.",
    })}
    ${usageRow({
      label: "API keys per project",
      value: limitLabel(limits.api_keys_per_project),
      note: "Keys that exist keep working after a plan change; the limit applies when a key is created.",
    })}
  </div>`;
}

// What the seat stepper's value means: the member seats it asks for, why it cannot be sent, the
// monthly price it leads to, and whether it is the count the account already has.
export function seatFormState(account, plans, raw) {
  const seats = account?.seats || {};
  const purchased = Math.max(Number(seats.purchased) || 0, 0);
  const plan = (Array.isArray(plans) ? plans : []).find((p) => p.id === account?.plan?.id);
  const read = readSeatCount(raw, { used: seats.used });
  const price = seatChargeLabel(plan?.name || planName(account?.plan?.id), plan?.price, plan?.seat_price, read.seats ?? purchased);
  return { seats: read.seats, error: read.error, price, charge: price ? `Next charge: ${price}.` : "", unchanged: read.seats === purchased };
}

// A change to `seats` member seats as the owner confirms it: whether it adds seats, how many it adds
// or removes, and the request that makes it. The request names the member seats the confirmation
// counted from (`expected`), so the server refuses it, rather than bill another difference, when
// Polar's count has changed since.
export function seatChange(account, seats) {
  const purchased = Math.max(Number(account?.seats?.purchased) || 0, 0);
  return { more: seats > purchased, diff: Math.abs(seats - purchased), body: { seats, expected: purchased } };
}

// After a seat change the server refused because Polar's count changed since it was confirmed (409
// with details.purchased): the account with that count, for the owner to confirm again from. Null
// for any other error.
export function seatsAfterConflict(account, err) {
  const purchased = err?.status === 409 ? err.details?.purchased : undefined;
  if (!Number.isSafeInteger(purchased) || purchased < 0) return null;
  const seats = account?.seats || {};
  // the seats allowed follow the seats bought where they did: on Plus and Pro, the plans that sell them
  const allowed = seats.allowed === seats.purchased ? purchased : seats.allowed;
  return { ...account, seats: { ...seats, purchased, allowed } };
}

// The Seats panel. Each person the account invites holds a seat, and so does a pending invite.
// Plus and Pro buy seats here while the subscription is live and not set to end (`for_sale`); Free
// cannot invite; an admin sets Enterprise seats. `value` is the stepper's value to keep across a
// repaint, `error` an API refusal to show under it.
export function seatsPanel(account, plans = [], { inputId = "seat-count", value = null, error = null } = {}) {
  const seats = account?.seats;
  if (!seats || typeof seats !== "object") return "";
  const planId = account.plan?.id;
  const list = Array.isArray(plans) ? plans : [];
  const used = Math.max(Number(seats.used) || 0, 0);
  const summary = seatSummary(seats);
  const allowed = Number(seats.allowed);
  const bar = isUnlimited(seats.allowed) || !(allowed > 0) ? "" : usageBar(usagePercent(used, allowed), summary);
  const head = html`<div class="usage__head"><span class="usage__label">Seats</span><span class="usage__value">${summary}</span></div>`;
  const row = (inner) => html`<div class="panel usage"><div class="usage__row">${inner}</div></div>`;

  if (planId === "enterprise") return row(html`${head}${bar}<p class="usage__note">The instance admin sets the seats for the people you invite.</p>`);

  if (!SEAT_PLANS.includes(planId)) {
    const offered = list.find((p) => SEAT_PLANS.includes(p.id) && priceLabel(p.seat_price))?.seat_price;
    return row(html`${head}
      <p class="usage__note">Inviting people into your projects needs the Plus or Pro plan. Each person you invite then holds a seat${offered ? `, at ${priceLabel(offered)}` : ""}.${used ? " The people on your team stay suspended until then; nothing is deleted." : ""}</p>
      <div class="seats__actions"><button type="button" class="btn btn--primary btn--sm" data-action="show-plans">Compare plans</button></div>`);
  }

  const plan = list.find((p) => p.id === planId);
  const price = priceParts(plan?.seat_price);
  const each = price ? `${price.amount} per seat${price.period ? ` ${price.period}` : ""}. ` : "";
  const note = html`<p class="usage__note">${each}Each person you invite holds a seat, and so does a pending invite. <a href="#/team">Manage your team</a>.</p>`;
  if (seats.for_sale !== true) {
    const why = account.subscription?.cancel_at_period_end
      ? "Seats cannot change while the subscription is set to end."
      : "Seats can change while the subscription is active.";
    return row(html`${head}${bar}${note}<p class="usage__note">${why}</p>`);
  }
  const purchased = Math.max(Number(seats.purchased) || 0, 0);
  const current = value ?? String(purchased);
  const state = seatFormState(account, list, current);
  return row(html`${head}${bar}${note}
    <form class="seats-form" data-seats-form novalidate>
      <div class="field">
        <label class="field__label" for="${inputId}">Seats for people you invite</label>
        <div class="seats-form__row">
          <div class="stepper">
            <button type="button" class="btn btn--icon" data-action="seat-step" data-step="-1" aria-label="One seat fewer" aria-controls="${inputId}">${icon("minus")}</button>
            <input class="input stepper__input" id="${inputId}" name="seats" value="${current}" inputmode="numeric" autocomplete="off" aria-describedby="${inputId}-charge ${inputId}-err" />
            <button type="button" class="btn btn--icon" data-action="seat-step" data-step="1" aria-label="One seat more" aria-controls="${inputId}">${icon("plus")}</button>
          </div>
          <button type="submit" class="btn btn--primary" data-update-seats ${state.error || state.unchanged ? "disabled" : ""}>Update seats</button>
        </div>
        <p class="field__help" id="${inputId}-charge" data-seat-charge>${state.charge}</p>
        <p class="field__error" id="${inputId}-err" data-seat-error ${state.error ? "" : "hidden"}>${state.error}</p>
      </div>
      <div class="callout callout--danger" role="alert" data-seats-error ${error ? "" : "hidden"}>${icon("alert-circle")}<div class="callout__body">${error ? errorDetail(error) : ""}</div></div>
    </form>`);
}

export async function render(ctx) {
  ctx.setTitle("Billing");
  ctx.setCrumbs([{ label: "Billing" }]);
  ctx.root.innerHTML = String(html`<div class="page page--narrow"><div class="page-head"><span class="skel skel--title"></span></div>${skeletonLines(6)}</div>`);

  // A return from Polar's checkout carries ?checkout=<id>. It is read once and dropped from the
  // address, so a reload shows the page as it is instead of waiting again.
  const returnedFromCheckout = ctx.query.has("checkout");
  if (returnedFromCheckout) setQuery({ checkout: null });

  let account;
  let catalog;
  try {
    [account, catalog] = await Promise.all([getBilling({ force: true, signal: ctx.signal }), api("/v1/billing/plans", { signal: ctx.signal })]);
  } catch (err) {
    if (!isDisabled(null, err)) throw err;
    account = { enabled: false };
  }
  if (ctx.signal.aborted) return;

  if (isDisabled(account) || catalog?.enabled === false) {
    ctx.root.innerHTML = String(html`<div class="page page--narrow">
      ${pageHeader({ title: "Billing" })}
      <div class="panel">${emptyState({
        icon: "credit-card",
        title: "Billing is off on this instance",
        text: "This instance has no plans: every account can use every feature without plan limits.",
        actions: html`<a class="btn" href="#/projects">Go to projects</a>`,
      })}</div>
    </div>`);
    return;
  }

  const plans = Array.isArray(catalog?.plans) ? catalog.plans : [];
  const packs = Array.isArray(catalog?.credit_packs) ? catalog.credit_packs : [];
  const contact = contactUrl(catalog?.contact_url);
  let note = null;
  // the seat stepper's value and the last refusal of a seat change survive a repaint
  const seatInputId = nextId("seats");
  let seatValue = null;
  let seatError = null;

  const nameOf = (id) => plans.find((p) => p.id === id)?.name || planName(id);
  const liveSubscription = () => Boolean(account.subscription && LIVE_SUBSCRIPTION.includes(account.subscription.status));

  function planCta(plan) {
    const current = account.plan?.id;
    if (plan.id === current || current === "enterprise") return "";
    if (plan.id === "enterprise") return contact ? html`<a class="btn btn--block" href="${contact}">${icon("send")}<span>Contact us</span></a>` : "";
    // Back to Free is a cancellation, which Polar's portal handles under Manage subscription.
    if (plan.id === "free") return "";
    const up = planRank(plan.id) > planRank(current);
    const label = `${up ? "Upgrade" : "Switch"} to ${nameOf(plan.id)}`;
    return html`<button type="button" class="btn${up ? " btn--primary" : ""} btn--block" data-action="plan" data-product="${plan.id}">${label}</button>`;
  }

  function paint() {
    const status = statusOf(account);
    const enterprise = account.plan?.id === "enterprise";
    ctx.root.innerHTML = String(html`<div class="page page--narrow">
      ${pageHeader({ title: "Billing", description: "Your plan, what it uses this period, and your AI credits." })}
      <div data-notice role="status" aria-live="polite">${notice(note)}</div>
      ${section(
        "plan-title",
        "Current plan",
        "",
        html`<div class="panel billing-plan">
          <div class="billing-plan__main">
            <div class="billing-plan__name"><span>${account.plan?.name || nameOf(account.plan?.id)}</span>${status.badge || ""}</div>
            ${status.text ? html`<p class="muted">${status.text}</p>` : ""}
          </div>
          <div class="billing-plan__actions">
            ${portalButton(account)}
            ${enterprise && contact ? html`<a class="btn" href="${contact}">${icon("send")}<span>Contact us</span></a>` : ""}
          </div>
        </div>`,
      )}
      ${section("usage-title", "Usage", "What the account holds and spends against its plan.", usagePanel(account))}
      ${account.seats
        ? section(
            "seats-title",
            "Seats",
            "People you invite into your projects each hold one seat, however many of your projects they join.",
            seatsPanel(account, plans, { inputId: seatInputId, value: seatValue, error: seatError }),
          )
        : ""}
      ${enterprise || !plans.length
        ? ""
        : section(
            "plans-title",
            "Change plan",
            "Every plan has every feature. An upgrade starts at once with the new plan's full monthly AI credits; a switch to a smaller plan starts at the next renewal.",
            html`<div class="plans plans--compact">${plans.map((p) => planCard(p, { current: p.id === account.plan?.id, cta: planCta(p), level: 3 }))}</div>`,
          )}
      ${packs.length
        ? section(
            "packs-title",
            "AI credit packs",
            `For more machine translation on any plan. Purchased credits never expire and are used after the plan's monthly credits. ${CREDIT_NOTE}`,
            html`<ul class="packs__list">${packs.map(
              (p) => html`<li class="pack pack--buy">
                <span class="pack__credits">${fmtNumber(p.credits)} credits</span>
                <span class="pack__price">${priceLabel(p.price) || "Price not available"}</span>
                <button type="button" class="btn btn--sm" data-action="pack" data-product="${p.id}" aria-label="Buy ${fmtNumber(p.credits)} credits">Buy</button>
              </li>`,
            )}</ul>`,
          )
        : ""}
    </div>`);
  }

  function setNotice(next) {
    note = next;
    const slot = ctx.root.querySelector("[data-notice]");
    if (slot) slot.innerHTML = String(notice(note));
  }

  // Polar confirms payments with a webhook, usually within seconds. The page asks a bounded
  // number of times and stops at the first change a payment causes; it never loops for good.
  async function awaitConfirmation({ title, text, done }) {
    const before = account;
    setNotice({ tone: "accent", busy: true, title, text });
    const until = Date.now() + POLL_FOR_MS;
    while (Date.now() < until) {
      if (!(await wait(POLL_EVERY_MS, ctx.signal))) return;
      let next;
      try {
        next = await getBilling({ force: true, signal: ctx.signal });
      } catch {
        if (ctx.signal.aborted) return;
        continue;
      }
      if (ctx.signal.aborted) return;
      const changed = billingChanged(before, next);
      const differs = JSON.stringify(next) !== JSON.stringify(account);
      account = next;
      if (changed) {
        note = { tone: "success", title: done, text: "" };
        paint();
        return;
      }
      if (differs) paint();
    }
    setNotice({
      tone: "warning",
      title: "Polar has not confirmed it yet",
      text: "Confirmation usually takes less than a minute. Reload this page in a moment to see your plan and credits.",
    });
  }

  // A checkout answers { url } for Polar's payment page, or { changed, effective } when a live
  // subscription switched plans in place.
  async function afterCheckout(res, product) {
    if (res?.url) {
      const url = safeUrl(res.url);
      if (!url) throw new Error("The server sent a payment page address that is not valid.");
      location.assign(url);
      return true;
    }
    if (res?.changed) {
      const name = nameOf(product);
      if (res.effective === "next_period") {
        const date = fmtDate(account.subscription?.current_period_end);
        setNotice({ tone: "success", title: `${name} starts ${date ? `on ${date}` : "at the next renewal"}`, text: `You keep ${nameOf(account.plan?.id)} until then.` });
        account = await getBilling({ force: true, signal: ctx.signal }).catch(() => account);
        if (!ctx.signal.aborted) paint();
      } else {
        awaitConfirmation({ title: `Switching to ${name}`, text: "Polar is confirming the change. This page updates when it does.", done: `Your plan is now ${name}` });
      }
      return false;
    }
    throw new Error("The server did not say how to continue. Reload the page and try again.");
  }

  async function choosePlan(btn, product) {
    const name = nameOf(product);
    if (liveSubscription()) {
      const up = planRank(product) > planRank(account.plan?.id);
      const date = fmtDate(account.subscription?.current_period_end);
      let res = null;
      const ok = await confirmDialog({
        title: up ? `Upgrade to ${name}?` : `Switch to ${name}?`,
        message: up
          ? `${name} starts now, with its full monthly AI credits. Polar bills the prorated difference for the rest of this period to your saved payment method.`
          : `${name} starts at the next renewal${date ? `, on ${date}` : ""}. You keep ${nameOf(account.plan?.id)} until then.`,
        confirmLabel: up ? `Upgrade to ${name}` : `Switch to ${name}`,
        busyLabel: up ? "Upgrading" : "Switching",
        onConfirm: async () => {
          res = await api("/v1/billing/checkout", { method: "POST", body: { product } });
        },
      });
      if (!ok || ctx.signal.aborted) return;
      try {
        await afterCheckout(res, product);
      } catch (err) {
        toastError(err, `Could not switch to ${name}`);
      }
      return;
    }
    await openCheckout(btn, product, `Could not open the checkout for ${name}`);
  }

  async function openCheckout(btn, product, failure) {
    setBusy(btn, true, "Opening checkout");
    try {
      const res = await api("/v1/billing/checkout", { method: "POST", body: { product } });
      if (ctx.signal.aborted) return;
      // the button stays busy while the browser leaves for Polar's page
      if (await afterCheckout(res, product)) return;
    } catch (err) {
      if (ctx.signal.aborted) return;
      toastError(err, failure);
    }
    if (btn.isConnected) setBusy(btn, false);
  }

  async function openPortal(btn) {
    setBusy(btn, true, "Opening");
    try {
      const res = await api("/v1/billing/portal", { method: "POST" });
      if (ctx.signal.aborted) return;
      const url = safeUrl(res?.url);
      if (!url) throw new Error("The server sent a portal address that is not valid.");
      location.assign(url);
      return;
    } catch (err) {
      if (ctx.signal.aborted) return;
      toastError(err, "Could not open the customer portal");
    }
    if (btn.isConnected) setBusy(btn, false);
  }

  // ---------- seats ----------

  // Brings the stepper's help, error and button up to date with what is typed.
  function syncSeatForm() {
    const form = ctx.root.querySelector("[data-seats-form]");
    if (!form) return;
    const input = form.querySelector(`#${seatInputId}`);
    const state = seatFormState(account, plans, input.value);
    seatValue = input.value;
    form.querySelector("[data-seat-charge]").textContent = state.charge;
    const err = form.querySelector("[data-seat-error]");
    err.textContent = state.error;
    err.hidden = !state.error;
    if (state.error) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    const submit = form.querySelector("[data-update-seats]");
    if (submit.dataset.busy !== "1") submit.disabled = Boolean(state.error) || state.unchanged;
  }

  function stepSeats(by) {
    const input = ctx.root.querySelector(`#${seatInputId}`);
    if (!input) return;
    const now = readSeatCount(input.value).seats;
    const base = now ?? Math.max(Number(account.seats?.purchased) || 0, 0);
    input.value = String(Math.min(Math.max(base + by, 0), MAX_SEATS));
    syncSeatForm();
  }

  function showSeatError(err) {
    seatError = err;
    const box = ctx.root.querySelector("[data-seats-error]");
    if (!box) return;
    box.querySelector(".callout__body").innerHTML = err ? String(errorDetail(err)) : "";
    box.hidden = !err;
  }

  // Adding seats charges the saved payment method now for the rest of the period, so it is
  // confirmed first; a refusal (409) stays in the card under the stepper. When the seats changed in
  // Polar since the page loaded, the server refuses the change with Polar's count, which the card
  // then shows, so the owner confirms again from it.
  async function updateSeats(form) {
    const submit = form.querySelector("[data-update-seats]");
    const input = form.querySelector(`#${seatInputId}`);
    const state = seatFormState(account, plans, input.value);
    if (state.error || state.unchanged || state.seats === null) {
      syncSeatForm();
      input.focus();
      return;
    }
    const { more, diff, body } = seatChange(account, state.seats);
    const after = state.price ? ` From the next renewal: ${state.price}.` : "";
    const ok = await confirmDialog({
      title: more ? `Add ${plural(diff, "seat")}?` : `Remove ${plural(diff, "seat")}?`,
      message: more
        ? `Polar charges the added seats for the rest of this period now, to your saved payment method.${after}`
        : `Polar credits the removed seats for the rest of this period.${after}`,
      confirmLabel: more ? `Add ${plural(diff, "seat")}` : `Remove ${plural(diff, "seat")}`,
    });
    if (!ok || ctx.signal.aborted) return;
    showSeatError(null);
    setBusy(submit, true, "Updating");
    try {
      const res = await api("/v1/billing/seats", { method: "POST", body });
      if (ctx.signal.aborted) return;
      account = { ...account, seats: { ...account.seats, ...(res?.seats && typeof res.seats === "object" ? res.seats : { purchased: state.seats }) } };
      seatValue = null;
      paint();
      toast("Seats updated", { detail: `You have ${plural(Math.max(Number(account.seats.purchased) || 0, 0), "seat")} for people you invite.` });
      // the sidebar and other pages read the cached account; it is fetched again in the background
      getBilling({ force: true }).catch(() => {});
    } catch (err) {
      if (ctx.signal.aborted || err?.name === "AbortError") return;
      const moved = seatsAfterConflict(account, err);
      if (moved) {
        account = moved;
        seatValue = null;
        seatError = err;
        paint();
        ctx.root.querySelector(`#${seatInputId}`)?.focus();
        // the server stored Polar's count too, unless a seat decrease whose answer was lost holds it
        // lower for a moment; the cached account other pages read catches up
        getBilling({ force: true }).catch(() => {});
        return;
      }
      showSeatError(err);
      if (submit.isConnected) setBusy(submit, false);
      syncSeatForm();
    }
  }

  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.("[data-action]");
      if (!btn || !ctx.root.contains(btn) || btn.disabled) return;
      const action = btn.dataset.action;
      if (action === "plan") choosePlan(btn, btn.dataset.product);
      else if (action === "pack") openCheckout(btn, btn.dataset.product, "Could not open the checkout for the credit pack");
      else if (action === "portal") openPortal(btn);
      else if (action === "seat-step") stepSeats(Number(btn.dataset.step) || 0);
      else if (action === "show-plans") {
        const target = ctx.root.querySelector('[data-action="plan"]') || ctx.root.querySelector("#plans-title");
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
        if (target?.matches?.("button")) target.focus({ preventScroll: true });
      }
    },
    { signal: ctx.signal },
  );
  ctx.root.addEventListener(
    "input",
    (e) => {
      if (e.target.id === seatInputId) syncSeatForm();
    },
    { signal: ctx.signal },
  );
  ctx.root.addEventListener(
    "submit",
    (e) => {
      const form = e.target.closest?.("[data-seats-form]");
      if (!form) return;
      e.preventDefault();
      updateSeats(form);
    },
    { signal: ctx.signal },
  );
  // Back from Polar's page, the browser may restore this page as it was left, busy buttons
  // included; showing it afresh also brings the account up to date.
  window.addEventListener(
    "pageshow",
    (e) => {
      if (e.persisted) ctx.rerender();
    },
    { signal: ctx.signal },
  );

  paint();
  if (returnedFromCheckout) {
    awaitConfirmation({
      title: "Confirming your payment",
      text: "Your plan or credits update here once Polar confirms the payment, usually within a few seconds.",
      done: "Payment confirmed",
    });
  }
}
