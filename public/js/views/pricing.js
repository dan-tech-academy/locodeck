// What the plans cost, by the month and by the year. Prices come from Polar while the instance sells
// plans; before that the page shows the list prices, and every plan starts with a free account. The
// Worker sends the page as a visitor first sees it (pricingPage), and the browser takes it from there.
import { api, getToken } from "../api.js";
import { rich, t } from "../i18n.js";
import { getAuthConfig, getBilling, servedData } from "../session.js";
import { faqSection, githubButton, siteFoot, siteTop } from "../site.js";
import { below, revealBelow } from "../site-motion.js";
import { fragment, html, on, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { arrive, leave, replace, retell, settle } from "../ui/motion.js";
import { announce, bones, errorState } from "../ui/widgets.js";
import { BILLING_HREF, WELCOME_CREDITS, formatMoney, intervalSwitch, packLabel, packRow, planCard, planFaces, planFigures, planName, planShut, priceLabel, priceList, yearlyOff } from "../plans.js";

const MAX_PEOPLE = 20;
const PACK_COLORS = ["lime", "mint", "amber"];
const PACK_SIZES = [128, 176, 236];

// Where the button of a plan that is sold leads: the Plan page with the plan and how to pay it chosen,
// for a visitor by way of signing up.
export function planHref(plan, { interval = "", signedIn = false } = {}) {
  const page = `${BILLING_HREF}?${new URLSearchParams({ plan: plan.id, ...(interval && { interval }) })}`;
  return signedIn ? page : `#/signup?next=${encodeURIComponent(page)}`;
}

// What the questions tell of the plans: what Free holds (worker/plans.ts) and the list prices.
const FREE = { words: 20_000, credits: 100 };
const [PLUS, PRO] = priceList({ plans: [{ id: "plus" }, { id: "pro" }] }).plans;
const money = ({ amount, currency }) => formatMoney(amount, currency);

export const pricingFaq = () => [
  { question: t("pricing.faq.free.q"), answer: t("pricing.faq.free.a", { words: FREE.words, credits: FREE.credits, start: WELCOME_CREDITS }) },
  { question: t("pricing.faq.word.q"), answer: t("pricing.faq.word.a") },
  { question: t("pricing.faq.credit.q"), answer: t("pricing.faq.credit.a") },
  { question: t("pricing.faq.team.q"), answer: t("pricing.faq.team.a", { seat: money(PLUS.seat_price) }) },
  { question: t("pricing.faq.year.q"), answer: t("pricing.faq.year.a", { plusMonth: money(PLUS.price), plusYear: money(PLUS.yearly.price), proMonth: money(PRO.price), proYear: money(PRO.yearly.price) }) },
  { question: t("pricing.faq.cancel.q"), answer: t("pricing.faq.cancel.a") },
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
    if (!selling) return html`<a class="${loud}" href="${signedIn ? "/#/projects" : "/#/signup"}">${signedIn ? t("word.projects") : t("site.start")}</a>`;
    if (!paid && !signedIn) return html`<a class="${loud}" href="/#/signup">${t("site.start")}</a>`;
    // the way to pay that is pressed goes along, also to the plan the account has: the page leads to
    // paying for that one the other way too
    const interval = paid && sellsYears ? (yearly ? "year" : "month") : "";
    const word = plan.id === current ? t("plan.yours") : t("pricing.choose", { plan: plan.name || planName(plan.id) });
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
      <h1 class="t-hero">${from(seen) ? rich("pricing.title", { from: html`<span data-from>${from(seen)}</span>`, price: (words) => html`<span class="num nowrap">${words}</span>` }) : t("pricing.titleFree")}</h1>
      <div class="row">
        ${sellsYears ? intervalSwitch({ interval: "year", off: yearlyOff(plans, seen), size: "lg" }) : ""}
        ${sellsSeats
          ? html`<div class="stepper people" role="group" aria-label="${t("pricing.people.label")}"><button type="button" class="btn btn--text btn--icon" data-people="-1" aria-label="${t("pricing.people.fewer")}" aria-disabled="true">${icon("minus")}</button><output class="num" data-count>1</output><button type="button" class="btn btn--text btn--icon" data-people="1" aria-label="${t("pricing.people.more")}" aria-disabled="false">${icon("plus")}</button><span class="t-sub" data-word>${t("pricing.people.word", { n: 1 })}</span></div>`
          : ""}
      </div>
    </section>
    <section class="plans" aria-label="${t("pricing.plans")}">${plans.map((p) => planCard(p, { ...seen, current: p.id === current, cta: cta(p, seen) }))}</section>
    ${packs.length
      ? html`<section class="tile credits">
          <div class="credits__say">
            <h2 class="t-display">${t("pricing.credits.title")}</h2>
            <p class="equation"><span class="sr-only">${t("pricing.credits.rule")}</span><span class="shape s-cookie12 l-amber" aria-hidden="true"><span>1</span></span><span aria-hidden="true">${icon("arrow-right")}</span><span class="chip chip--lang l-sky" aria-hidden="true">bus</span><span aria-hidden="true">${icon("arrow-right")}</span><span class="chip chip--lang l-coral" lang="vi" aria-hidden="true">xe buýt</span></p>
          </div>
          <ul class="packs fitrow" style="${packSizes.row}">${packs.map((p, i) => {
            const color = PACK_COLORS[Math.min(i, PACK_COLORS.length - 1)];
            return html`<li class="l-${color}" style="${packSizes.each[i]}"><span class="shape s-cookie12" aria-hidden="true"><span class="num">${packLabel(p.credits)}</span></span><span class="sr-only">${t("pricing.credits.pack", { n: p.credits })}</span><b class="t-head num">${priceLabel(p.price) || "?"}</b></li>`;
          })}</ul>
        </section>`
      : ""}
    ${site ? faqSection(t("pricing.faq.title"), pricingFaq(), { big: true }) : ""}
    <section class="tile host"><h2 class="t-head">${t("pricing.host", { price: formatMoney(0, "usd") })}</h2>${githubButton()}</section>`, site);
}

export async function render(ctx) {
  ctx.setTitle(t("site.pricing"));
  const { root, signal } = ctx;
  // the page the Worker sent is the one a visitor sees; an account's own is drawn over it
  let catalog = ctx.served ? servedData()?.catalog : null;
  let account = null;
  if (!catalog || getToken()) {
    const { site } = await getAuthConfig();
    if (!ctx.served) root.innerHTML = String(framed(html`<section class="price__head"><h1 class="t-hero">${t("pricing.titleWaiting")}</h1></section><section class="tile">${bones(4)}</section>`, site));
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
  revealBelow(root, signal);

  // Only what is another figure than before moves.
  const paint = () => {
    // on a phone the title can take another line
    settle(() => below(root.querySelector("h1")), () => retell(root.querySelector("[data-from]"), from({ yearly })));
    retell(root.querySelector("[data-off]"), yearlyOff(plans, { people }));
    for (const plan of plans) {
      const card = root.querySelector(`[data-plan="${plan.id}"]`);
      const { amount, period, shut } = planFigures(plan, { people, yearly });
      for (const [place, text] of [["[data-amount]", amount], ["[data-period]", period]]) {
        const figure = card.querySelector(place);
        if (retell(figure, text)) arrive(figure);
      }
      const what = card.querySelector("[data-do]");
      const offer = () => setHtml(what, shut ? planShut() : cta(plan, { yearly }));
      if (shut === card.classList.contains("is-shut")) offer();
      else replace(what, offer);
      card.classList.toggle("is-shut", shut);
      const faces = card.querySelector("[data-faces]");
      const wanted = plan.seat_price ? Math.min(people, 5) : 1;
      if (!faces) continue;
      settle(() => faces.children, () => {
        while (faces.children.length < wanted) faces.append(fragment(planFaces(1)));
        while (faces.children.length > wanted) leave(faces.lastElementChild, "shrink");
      });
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
    retell(root.querySelector("[data-count]"), String(people));
    root.querySelector("[data-word]").textContent = t("pricing.people.word", { n: people });
    root.querySelector('[data-people="-1"]').setAttribute("aria-disabled", String(people <= 1));
    root.querySelector('[data-people="1"]').setAttribute("aria-disabled", String(people >= MAX_PEOPLE));
    announce(t("pricing.people.count", { n: people }));
    paint();
  }, { signal });
}
