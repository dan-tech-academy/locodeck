// What the plans cost, by the month and by the year. Prices come from Polar while the instance sells
// plans; before that the page shows the list prices, and every plan starts with a free account.
import { api, getToken } from "../api.js";
import { getAuthConfig, getBilling } from "../session.js";
import { githubButton, siteFoot, siteTop } from "../site.js";
import { html, on, fmtNumber } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { announce, bones, errorState } from "../ui/widgets.js";
import { BILLING_HREF, PLAN_SHUT, intervalSwitch, packLabel, packRow, planCard, planFaces, planFigures, planName, priceLabel, priceList, yearlyOff } from "../plans.js";

const MAX_PEOPLE = 20;
const PACK_COLORS = ["lime", "mint", "amber"];
const PACK_SIZES = [128, 176, 236];

// Where the button of a plan that is sold leads: the Plan page with the plan and how to pay it chosen,
// for a visitor by way of signing up.
export function planHref(plan, { interval = "", signedIn = false } = {}) {
  const page = `${BILLING_HREF}?${new URLSearchParams({ plan: plan.id, ...(interval && { interval }) })}`;
  return signedIn ? page : `#/signup?next=${encodeURIComponent(page)}`;
}

export async function render(ctx) {
  ctx.setTitle("Pricing");
  const { root, signal } = ctx;
  const { site } = await getAuthConfig();
  const page = (inner) => {
    root.innerHTML = String(html`<div class="site">${siteTop({ page: "#/pricing" })}${inner}${site ? siteFoot() : ""}</div>`);
  };
  page(html`<section class="price__head"><h1 class="t-hero">Free, then</h1></section><section class="tile">${bones(4)}</section>`);

  let catalog;
  let account = null;
  try {
    [catalog, account] = await Promise.all([
      api("/v1/billing/plans", { signal }),
      // the current plan only marks its card; without it every card still leads somewhere
      getToken() ? getBilling().catch(() => null) : null,
    ]);
  } catch (err) {
    if (signal.aborted || err?.name === "AbortError") return;
    return page(errorState(err, { page: true }));
  }
  if (signal.aborted) return;

  const { selling, plans, packs } = priceList(catalog);
  const packSizes = packRow(packs, PACK_SIZES);
  // a token the API turned down was cleared meanwhile, so the page reads as signed out
  const signedIn = Boolean(getToken());
  const current = selling && signedIn ? account?.plan?.id || "" : "";
  const sellsYears = plans.some((p) => priceLabel(p.yearly?.price));
  let yearly = sellsYears;
  let people = 1;

  const costs = (plan) => [plan.price, plan.yearly?.price].some((p) => Number(p?.amount) > 0);
  const from = () => plans.map((p) => (costs(p) ? planFigures(p, { yearly }).amount : "")).find(Boolean) || "";
  const cta = (plan) => {
    const paid = costs(plan);
    const loud = "btn btn--lang btn--lg btn--wide";
    if (!selling) return html`<a class="${loud}" href="${signedIn ? "#/projects" : "#/signup"}">${signedIn ? "Projects" : "Start free"}</a>`;
    if (!paid && !signedIn) return html`<a class="${loud}" href="#/signup">Start free</a>`;
    // the way to pay that is pressed goes along, also to the plan the account has: the page leads to
    // paying for that one the other way too
    const interval = paid && sellsYears ? (yearly ? "year" : "month") : "";
    const word = plan.id === current ? "Your plan" : `Choose ${plan.name || planName(plan.id)}`;
    return html`<a class="${loud}" href="${planHref(plan, { interval, signedIn })}">${word}</a>`;
  };
  const sellsSeats = plans.some((p) => p.seat_price);

  page(html`
    <section class="price__head">
      <h1 class="t-hero">${from() ? html`Free, then <span class="num nowrap"><span data-from>${from()}</span>.</span>` : "Free to start."}</h1>
      <div class="row">
        ${sellsYears ? intervalSwitch({ interval: "year", off: yearlyOff(plans, { people }), size: "lg" }) : ""}
        ${sellsSeats
          ? html`<div class="stepper people" role="group" aria-label="People on your team"><button type="button" class="btn btn--text btn--icon" data-people="-1" aria-label="One person fewer" aria-disabled="true">${icon("minus")}</button><output class="num" data-count>1</output><button type="button" class="btn btn--text btn--icon" data-people="1" aria-label="One person more" aria-disabled="false">${icon("plus")}</button><span class="t-sub" data-word>person</span></div>`
          : ""}
      </div>
    </section>
    <section class="plans" aria-label="Plans">${plans.map((p) => planCard(p, { people, yearly, current: p.id === current, cta: cta(p) }))}</section>
    ${packs.length
      ? html`<section class="tile credits">
          <div class="credits__say">
            <h2 class="t-display">Out of credits?</h2>
            <p class="equation"><span class="sr-only">1 credit translates 1 word into 1 language.</span><span class="shape s-cookie12 l-amber" aria-hidden="true"><span>1</span></span><span aria-hidden="true">${icon("arrow-right")}</span><span class="chip chip--lang l-sky" aria-hidden="true">bus</span><span aria-hidden="true">${icon("arrow-right")}</span><span class="chip chip--lang l-coral" lang="vi" aria-hidden="true">xe buýt</span></p>
          </div>
          <ul class="packs fitrow" style="${packSizes.row}">${packs.map((p, i) => {
            const color = PACK_COLORS[Math.min(i, PACK_COLORS.length - 1)];
            return html`<li class="l-${color}" style="${packSizes.each[i]}"><span class="shape s-cookie12" aria-hidden="true"><span class="num">${packLabel(p.credits)}</span></span><span class="sr-only">${fmtNumber(p.credits)} credits</span><b class="t-head num">${priceLabel(p.price) || "?"}</b></li>`;
          })}</ul>
        </section>`
      : ""}
    <section class="tile host"><h2 class="t-head">Host it yourself, $0.</h2>${githubButton()}</section>`);

  const paint = () => {
    const mark = root.querySelector("[data-from]");
    if (mark) mark.textContent = from();
    const off = root.querySelector("[data-off]");
    if (off) off.textContent = yearlyOff(plans, { people });
    for (const plan of plans) {
      const card = root.querySelector(`[data-plan="${plan.id}"]`);
      const { amount, period, shut } = planFigures(plan, { people, yearly });
      card.querySelector("[data-amount]").textContent = amount;
      card.querySelector("[data-period]").textContent = period;
      card.classList.toggle("is-shut", shut);
      card.querySelector("[data-do]").innerHTML = String(shut ? PLAN_SHUT : cta(plan));
      const faces = card.querySelector("[data-faces]");
      const wanted = plan.seat_price ? Math.min(people, 5) : 1;
      if (faces && faces.children.length !== wanted) faces.innerHTML = String(planFaces(wanted));
    }
  };

  on(root, "click", "[data-interval]", (e, b) => {
    yearly = b.dataset.interval === "year";
    for (const x of root.querySelectorAll("[data-interval]")) x.setAttribute("aria-pressed", String(x === b));
    paint();
  }, { signal });
  on(root, "click", "[data-people]", (e, b) => {
    const next = Math.min(Math.max(people + Number(b.dataset.people), 1), MAX_PEOPLE);
    if (next === people) return;
    people = next;
    root.querySelector("[data-count]").textContent = people;
    root.querySelector("[data-word]").textContent = people === 1 ? "person" : "people";
    root.querySelector('[data-people="-1"]').setAttribute("aria-disabled", String(people <= 1));
    root.querySelector('[data-people="1"]').setAttribute("aria-disabled", String(people >= MAX_PEOPLE));
    announce(`${people} ${people === 1 ? "person" : "people"}`);
    paint();
  }, { signal });
}
