// What the plans cost. Prices come from Polar while the instance sells plans; before that the page
// shows the list prices, a yearly one too, and every plan starts with a free account.
import { api, getToken } from "../api.js";
import { getAuthConfig, getBilling } from "../session.js";
import { githubButton, siteFoot, siteTop } from "../site.js";
import { html, on, fmtNumber } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { announce, bones, errorState } from "../ui/widgets.js";
import { BILLING_HREF, PLAN_SHUT, YEARLY_OFF, planCard, planFaces, planFigures, planName, priceLabel, priceList } from "../plans.js";

const MAX_PEOPLE = 20;
const PACK_LOOKS = [["lime", 128], ["mint", 176], ["amber", 236]];
const short = (n) => (n >= 1000 && n % 1000 === 0 ? `${fmtNumber(n / 1000)}k` : fmtNumber(n));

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
    return page(errorState(err));
  }
  if (signal.aborted) return;

  const { selling, plans, packs } = priceList(catalog);
  // a token the API turned down was cleared meanwhile, so the page reads as signed out
  const signedIn = Boolean(getToken());
  const current = selling && signedIn ? account?.plan?.id || "" : "";
  let yearly = !selling;
  let people = 1;

  const from = () => plans.map((p) => (Number(p.price?.amount) > 0 ? planFigures(p, { yearly }) : null)).find(Boolean)?.amount || "";
  const cta = (plan) => {
    const paid = Number(plan.price?.amount) > 0;
    const loud = "btn btn--lang btn--lg btn--wide";
    if (!selling) return html`<a class="${loud}" href="${signedIn ? "#/projects" : "#/signup"}">${signedIn ? "Projects" : "Start free"}</a>`;
    if (plan.id === current) return html`<a class="${loud}" href="${BILLING_HREF}">Your plan</a>`;
    const page = `${BILLING_HREF}?plan=${encodeURIComponent(plan.id)}`;
    const href = signedIn ? page : `#/signup${paid ? `?next=${encodeURIComponent(page)}` : ""}`;
    return html`<a class="${loud}" href="${href}">${paid || signedIn ? `Choose ${plan.name || planName(plan.id)}` : "Start free"}</a>`;
  };
  const sellsSeats = plans.some((p) => p.seat_price);

  page(html`
    <section class="price__head">
      <h1 class="t-hero">Free, then <span class="num nowrap"><span data-from>${from()}</span>.</span></h1>
      <div class="row">
        ${selling
          ? ""
          : html`<div class="group" role="group" aria-label="Billing period"><button type="button" class="btn btn--lg" data-year="" aria-pressed="false">Monthly</button><button type="button" class="btn btn--lg" data-year="yes" aria-pressed="true">Yearly<span class="off">−${Math.round(YEARLY_OFF * 100)}%</span></button></div>`}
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
          <ul class="packs">${packs.map((p, i) => {
            const [color, size] = PACK_LOOKS[Math.min(i, PACK_LOOKS.length - 1)];
            return html`<li class="l-${color}" style="--size:${size}px"><span class="shape s-cookie12" aria-hidden="true"><span class="num">${short(p.credits)}</span></span><span class="sr-only">${fmtNumber(p.credits)} credits</span><b class="t-head num">${priceLabel(p.price) || "?"}</b></li>`;
          })}</ul>
        </section>`
      : ""}
    <section class="tile host"><h2 class="t-head">Host it yourself, $0.</h2>${githubButton()}</section>`);

  const paint = () => {
    const mark = root.querySelector("[data-from]");
    mark.textContent = from();
    for (const plan of plans) {
      const card = root.querySelector(`[data-plan="${plan.id}"]`);
      const { amount, period, shut } = planFigures(plan, { people, yearly });
      card.querySelector("[data-amount]").textContent = amount;
      card.querySelector("[data-period]").textContent = period;
      if (card.classList.toggle("is-shut", shut) !== shut) continue;
      card.querySelector("[data-do]").innerHTML = String(shut ? PLAN_SHUT : cta(plan));
      const faces = card.querySelector("[data-faces]");
      const wanted = plan.seat_price ? Math.min(people, 5) : 1;
      if (faces && faces.children.length !== wanted) faces.innerHTML = String(planFaces(wanted));
    }
  };

  on(root, "click", "[data-year]", (e, b) => {
    yearly = b.dataset.year === "yes";
    for (const x of root.querySelectorAll("[data-year]")) x.setAttribute("aria-pressed", String(x === b));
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
