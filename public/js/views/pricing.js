// Plans and pricing: a public page in the focused layout, linked from sign-in and sign-up when the
// instance sells plans. Prices come from the Polar products through GET /v1/billing/plans, so a
// price change needs no deploy. Signed-in visitors see their plan and change it on Billing.
import { api, getToken } from "../api.js";
import { getBilling } from "../session.js";
import { html, fmtNumber } from "../ui/dom.js";
import { icon, logoMark } from "../ui/icons.js";
import { errorState, skeletonLines } from "../ui/widgets.js";
import { BILLING_HREF, CREDIT_NOTE, WORDS_NOTE, planCard, planRank, priceLabel, contactUrl } from "../plans.js";

function frame(inner, { signedIn, foot = true }) {
  return html`<div class="focus-layout">
    <div class="focus-layout__brand"><a class="brand" href="${signedIn ? "#/projects" : "#/login"}">${logoMark()}<span>locodeck</span></a></div>
    ${inner}
    ${foot
      ? html`<p class="focus-foot">${signedIn ? html`<a href="#/projects">Back to your projects</a>` : html`Already have an account? <a href="#/login">Log in</a>`}</p>`
      : ""}
  </div>`;
}

// What each card offers: signed out, an account; signed in, the way to Billing, where the plan
// changes. Enterprise is sold by contact, whoever looks.
function cta(plan, { signedIn, current, contact }) {
  if (plan.id === current) return html`<span class="btn btn--block" aria-disabled="true">Current plan</span>`;
  if (plan.id === "enterprise") {
    return contact ? html`<a class="btn btn--block" href="${contact}">${icon("send")}<span>Contact us</span></a>` : "";
  }
  if (!signedIn) return html`<a class="btn btn--block" href="#/signup">Sign up</a>`;
  if (!current) return html`<a class="btn btn--block" href="${BILLING_HREF}">Open Billing</a>`;
  if (current === "enterprise") return "";
  return planRank(plan.id) > planRank(current)
    ? html`<a class="btn btn--primary btn--block" href="${BILLING_HREF}">Upgrade</a>`
    : html`<a class="btn btn--block" href="${BILLING_HREF}">Change plan</a>`;
}

export async function render(ctx) {
  ctx.setTitle("Pricing");
  const paint = (inner, { foot = true } = {}) => {
    ctx.root.innerHTML = String(frame(inner, { signedIn: Boolean(getToken()), foot }));
  };
  paint(html`<section class="pricing" aria-labelledby="pricing-title" aria-busy="true">
    <h1 class="focus-card__title" id="pricing-title">Plans and pricing</h1>
    ${skeletonLines(4)}
  </section>`);

  let catalog;
  let account = null;
  try {
    [catalog, account] = await Promise.all([
      api("/v1/billing/plans", { signal: ctx.signal }),
      // The current plan only decorates the page; without it every card still links somewhere.
      getToken() ? getBilling().catch(() => null) : null,
    ]);
  } catch (err) {
    if (ctx.signal.aborted || err?.name === "AbortError") return;
    paint(html`<section class="focus-card focus-card--wide" aria-labelledby="pricing-title">
      <h1 class="sr-only" id="pricing-title">Pricing</h1>${errorState(err)}
    </section>`);
    return;
  }
  if (ctx.signal.aborted) return;
  // a token the API turned down was cleared meanwhile, so the page reads as signed out
  const signedIn = Boolean(getToken());

  if (!catalog?.enabled) {
    paint(html`<section class="focus-card focus-card--wide" aria-labelledby="pricing-title">
      <h1 class="focus-card__title" id="pricing-title">No plans on this instance</h1>
      <p class="focus-card__desc">Every account on this instance can use every feature, without plan limits.</p>
      <p class="pricing__back"><a class="btn" href="${signedIn ? "#/projects" : "#/login"}">${icon("arrow-left")}<span>${signedIn ? "Back to your projects" : "Back to log in"}</span></a></p>
    </section>`, { foot: false });
    return;
  }

  const plans = Array.isArray(catalog.plans) ? catalog.plans : [];
  const packs = Array.isArray(catalog.credit_packs) ? catalog.credit_packs : [];
  const current = signedIn && account?.enabled !== false ? account?.plan?.id || "" : "";
  const contact = contactUrl(catalog.contact_url);
  const sellsSeats = plans.some((p) => priceLabel(p.seat_price));
  ctx.root.innerHTML = String(
    frame(
      html`<section class="pricing" aria-labelledby="pricing-title">
        <header class="pricing__head">
          <h1 class="focus-card__title" id="pricing-title">Plans and pricing</h1>
          <p class="focus-card__desc">${sellsSeats
            ? "Every plan has every feature. Plans differ only in how many words you store, how much machine translation you run each month, how many API keys each project can have, and whether you can invite people: Plus and Pro sell a seat for each person you invite into your projects."
            : "Every plan has every feature. Plans differ only in how many words you store, how much machine translation you run each month, and how many API keys each project can have."}</p>
        </header>
        <div class="plans">${plans.map((p) => planCard(p, { current: p.id === current, badge: false, cta: cta(p, { signedIn, current, contact }) }))}</div>
        ${packs.length
          ? html`<section class="packs" aria-labelledby="packs-title">
              <div class="packs__intro">
                <h2 class="packs__title" id="packs-title">AI credit packs</h2>
                <p class="packs__desc">More machine translation on any plan. Purchased credits never expire and are used after the plan's monthly credits. ${CREDIT_NOTE}</p>
              </div>
              <ul class="packs__list">${packs.map(
                (p) => html`<li class="pack"><span class="pack__credits">${fmtNumber(p.credits)} credits</span><span class="pack__price">${priceLabel(p.price) || "Price not available"}</span></li>`,
              )}</ul>
              ${signedIn ? html`<p><a href="${BILLING_HREF}">Buy credits on Billing</a></p>` : ""}
            </section>`
          : ""}
        <p class="pricing__note">Words stored: ${WORDS_NOTE}</p>
      </section>`,
      { signedIn },
    ),
  );
}
