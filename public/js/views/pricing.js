// What the plans cost, by the month and by the year. Prices come from Polar while the instance sells
// plans; before that the page shows the list prices, and every plan starts with a free account. The
// Worker sends the page as a visitor first sees it (pricingPage), and the browser takes it from there.
import { api, getToken } from "../api.js";
import { getAuthConfig, getBilling, servedData } from "../session.js";
import { faqSection, githubButton, siteFoot, siteTop } from "../site.js";
import { html, on, fmtNumber } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { announce, bones, errorState } from "../ui/widgets.js";
import { BILLING_HREF, intervalSwitch, packLabel, packRow, planCard, planFaces, planFigures, planName, planShut, priceLabel, priceList, yearlyOff } from "../plans.js";

const MAX_PEOPLE = 20;
const PACK_COLORS = ["lime", "mint", "amber"];
const PACK_SIZES = [128, 176, 236];

// Where the button of a plan that is sold leads: the Plan page with the plan and how to pay it chosen,
// for a visitor by way of signing up.
export function planHref(plan, { interval = "", signedIn = false } = {}) {
  const page = `${BILLING_HREF}?${new URLSearchParams({ plan: plan.id, ...(interval && { interval }) })}`;
  return signedIn ? page : `#/signup?next=${encodeURIComponent(page)}`;
}

export const PRICING_FAQ = [
  { question: "Is the free plan really free?", answer: "Yes. 20,000 words and 100 AI credits a month for one person, 1,000 more credits to start with, and every feature, glossary included, for as long as you like. No card is asked for." },
  { question: "What counts as a word?", answer: "Every word of every translation you store, in all projects and languages. The texts of the base language count too." },
  { question: "What is an AI credit?", answer: "One credit translates one word into one language. Each plan gets new credits every month. Those you start with and those you buy do not expire." },
  { question: "What do the people on my team cost?", answer: "On Plus and Pro each person you invite costs one seat, $9 a month. The Free plan is for one person." },
  { question: "Is a year cheaper?", answer: "Yes, by 30%. Plus is $9 a month or $75.60 a year, and Pro is $29 a month or $243.60 a year." },
  { question: "Can I cancel?", answer: "Any time. The plan runs to the end of the period you paid for, and then your account is on Free again." },
];

// Which figures the page shows. `yearly` and `people` are what the visitor pressed; `current` is the
// account's own plan where the instance sells plans.
function pricesFor({ catalog, account = null, signedIn = false }) {
  const { selling, plans, packs } = priceList(catalog);
  const current = selling && signedIn ? account?.plan?.id || "" : "";
  const sellsYears = plans.some((p) => priceLabel(p.yearly?.price));
  const costs = (plan) => [plan.price, plan.yearly?.price].some((p) => Number(p?.amount) > 0);
  const from = ({ yearly }) => plans.map((p) => (costs(p) ? planFigures(p, { yearly }).amount : "")).find(Boolean) || "";
  const cta = (plan, { yearly }) => {
    const paid = costs(plan);
    const loud = "btn btn--lang btn--lg btn--wide";
    if (!selling) return html`<a class="${loud}" href="${signedIn ? "/#/projects" : "/#/signup"}">${signedIn ? "Projects" : "Start free"}</a>`;
    if (!paid && !signedIn) return html`<a class="${loud}" href="/#/signup">Start free</a>`;
    // the way to pay that is pressed goes along, also to the plan the account has: the page leads to
    // paying for that one the other way too
    const interval = paid && sellsYears ? (yearly ? "year" : "month") : "";
    const word = plan.id === current ? "Your plan" : `Choose ${plan.name || planName(plan.id)}`;
    return html`<a class="${loud}" href="/${planHref(plan, { interval, signedIn })}">${word}</a>`;
  };
  return { plans, packs, current, sellsYears, sellsSeats: plans.some((p) => p.seat_price), from, cta };
}

const framed = (inner, site) => html`<div class="site">${siteTop({ page: "/pricing", site })}${inner}${site ? siteFoot(site, "/pricing") : ""}</div>`;

// The page as it looks before anyone touches it, for one person paying by the year. `site` is who runs
// the instance, or null where it has no public pages.
export function pricingPage({ catalog, site = null, account = null, signedIn = false }) {
  const { plans, packs, current, sellsYears, sellsSeats, from, cta } = pricesFor({ catalog, account, signedIn });
  const seen = { people: 1, yearly: sellsYears };
  const packSizes = packRow(packs, PACK_SIZES);
  return framed(html`
    <section class="price__head">
      <h1 class="t-hero">${from(seen) ? html`Free, then <span class="num nowrap"><span data-from>${from(seen)}</span>.</span>` : "Free to start."}</h1>
      <div class="row">
        ${sellsYears ? intervalSwitch({ interval: "year", off: yearlyOff(plans, seen), size: "lg" }) : ""}
        ${sellsSeats
          ? html`<div class="stepper people" role="group" aria-label="People on your team"><button type="button" class="btn btn--text btn--icon" data-people="-1" aria-label="One person fewer" aria-disabled="true">${icon("minus")}</button><output class="num" data-count>1</output><button type="button" class="btn btn--text btn--icon" data-people="1" aria-label="One person more" aria-disabled="false">${icon("plus")}</button><span class="t-sub" data-word>person</span></div>`
          : ""}
      </div>
    </section>
    <section class="plans" aria-label="Plans">${plans.map((p) => planCard(p, { ...seen, current: p.id === current, cta: cta(p, seen) }))}</section>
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
    ${site ? faqSection("Good to know.", PRICING_FAQ, { big: true }) : ""}
    <section class="tile host"><h2 class="t-head">Host it yourself, $0.</h2>${githubButton()}</section>`, site);
}

export async function render(ctx) {
  ctx.setTitle("Pricing");
  const { root, signal } = ctx;
  // the page the Worker sent is the one a visitor sees; an account's own is drawn over it
  let catalog = ctx.served ? servedData()?.catalog : null;
  let account = null;
  if (!catalog || getToken()) {
    const { site } = await getAuthConfig();
    if (!ctx.served) root.innerHTML = String(framed(html`<section class="price__head"><h1 class="t-hero">Free, then</h1></section><section class="tile">${bones(4)}</section>`, site));
    try {
      [catalog, account] = await Promise.all([
        catalog ?? api("/v1/billing/plans", { signal }),
        // the current plan only marks its card; without it every card still leads somewhere
        getToken() ? getBilling().catch(() => null) : null,
      ]);
    } catch (err) {
      if (signal.aborted || err?.name === "AbortError") return;
      root.innerHTML = String(framed(errorState(err, { page: true }), site));
      return;
    }
    if (signal.aborted) return;
    // a token the API turned down was cleared meanwhile, so the page reads as signed out
    root.innerHTML = String(pricingPage({ catalog, site, account, signedIn: Boolean(getToken()) }));
  }

  const { plans, sellsYears, from, cta } = pricesFor({ catalog, account, signedIn: Boolean(getToken()) });
  let yearly = sellsYears;
  let people = 1;

  const paint = () => {
    const mark = root.querySelector("[data-from]");
    if (mark) mark.textContent = from({ yearly });
    const off = root.querySelector("[data-off]");
    if (off) off.textContent = yearlyOff(plans, { people });
    for (const plan of plans) {
      const card = root.querySelector(`[data-plan="${plan.id}"]`);
      const { amount, period, shut } = planFigures(plan, { people, yearly });
      card.querySelector("[data-amount]").textContent = amount;
      card.querySelector("[data-period]").textContent = period;
      card.classList.toggle("is-shut", shut);
      card.querySelector("[data-do]").innerHTML = String(shut ? planShut() : cta(plan, { yearly }));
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
