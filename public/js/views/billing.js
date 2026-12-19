// Billing: the account's plan, what it uses this period, plan changes, AI credit packs and the
// Polar customer portal. Payments happen on Polar's pages; the account changes here once Polar's
// webhook reaches the API, so a return from checkout waits a bounded while for that to happen.
import { api } from "../api.js";
import { getBilling } from "../session.js";
import { setQuery } from "../router.js";
import { html, fmtNumber, fmtDate } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, emptyState, skeletonLines, setBusy, badge } from "../ui/widgets.js";
import { confirmDialog } from "../ui/dialog.js";
import { toastError } from "../ui/toast.js";
import {
  CREDIT_NOTE,
  WORDS_NOTE,
  planCard,
  planName,
  planRank,
  priceLabel,
  limitLabel,
  isUnlimited,
  usagePercent,
  usageBar,
  safeUrl,
  contactUrl,
  billingChanged,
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

  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest?.("[data-action]");
      if (!btn || !ctx.root.contains(btn) || btn.disabled) return;
      const action = btn.dataset.action;
      if (action === "plan") choosePlan(btn, btn.dataset.product);
      else if (action === "pack") openCheckout(btn, btn.dataset.product, "Could not open the checkout for the credit pack");
      else if (action === "portal") openPortal(btn);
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
