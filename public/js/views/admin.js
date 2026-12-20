// Admin: the instance admins named in ADMIN_EMAILS find accounts by email, set an account's plan
// (with custom limits for Enterprise, whose payment happens outside the dashboard), set its seats
// and grant AI credits. The API answers 403 to everyone else, and the page says so instead of a
// broken list.
import { api, enc } from "../api.js";
import { setQuery } from "../router.js";
import { html, raw, nextId, fmtNumber, plural, debounce } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, emptyState, errorState, skeletonLines, badge } from "../ui/widgets.js";
import { openDialog } from "../ui/dialog.js";
import { openMenu } from "../ui/menu.js";
import { toast } from "../ui/toast.js";
import { PLAN_IDS, planName, limitLabel, isUnlimited, parseLimitInput, parseWholeNumber, parseSeatsOverride, seatsOverrideValue } from "../plans.js";

// The custom limits of an Enterprise account, as the PATCH body names them, with where the
// account list carries the current value.
const LIMIT_FIELDS = [
  { name: "words_limit", label: "Words stored", read: (a) => a.limits?.words },
  { name: "monthly_credits", label: "AI credits a month", read: (a) => a.limits?.monthly_credits },
  { name: "api_keys_per_project", label: "API keys per project", read: (a) => a.limits?.api_keys_per_project },
];

const PLAN_BADGE = { free: "", plus: "translated", pro: "accent", enterprise: "machine" };

// The list is { data: [...] } like the other list endpoints; a bare array or { accounts } also reads.
function accountsOf(res) {
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.accounts)) return res.accounts;
  return [];
}

function fieldError(message, field) {
  const e = new Error(message);
  e.details = { field };
  return e;
}

function wordsCell(a) {
  const used = a.usage?.words;
  if (used === undefined || used === null) return html`<span class="subtle">Unknown</span>`;
  return html`${fmtNumber(used)} <span class="muted">of ${limitLabel(a.limits?.words)}</span>`;
}

// Seats in use of allowed, and where the allowance comes from when it is not the plan's own.
export function seatsCell(a) {
  const s = a?.seats;
  if (!s || typeof s !== "object") return html`<span class="subtle">Unknown</span>`;
  const override = s.override !== null && s.override !== undefined;
  const bought = Number(s.purchased) || 0;
  const source = override ? "Set by an admin" : bought > 0 ? `${fmtNumber(bought)} bought` : "";
  return html`<span class="cell-stack"><span>${fmtNumber(s.used)} <span class="muted">of ${limitLabel(s.allowed)}</span></span>${source ? html`<span class="cell-stack__sub">${source}</span>` : ""}</span>`;
}

function creditsCell(a) {
  const c = a.credits || {};
  if (c.plan_left === undefined && c.purchased === undefined) return html`<span class="subtle">Unknown</span>`;
  return html`<span class="cell-stack"><span>${limitLabel(c.plan_left)} <span class="muted">from the plan</span></span><span class="cell-stack__sub">${fmtNumber(c.purchased)} purchased</span></span>`;
}

export async function render(ctx) {
  ctx.setTitle("Admin");
  ctx.setCrumbs([{ label: "Admin" }]);
  const searchId = nextId("q");
  let query = ctx.query.get("q") || "";
  let accounts = [];
  let plans = [];
  let searchCtl = null;

  ctx.root.innerHTML = String(html`<div class="page">
    ${pageHeader({ title: "Admin", description: "Find an account by email, set its plan, limits and seats, or grant AI credits." })}
    <form class="admin-search" role="search" novalidate>
      <label class="field__label" for="${searchId}">Find an account</label>
      <div class="inline-form">
        <input class="input" id="${searchId}" name="q" type="search" value="${query}" placeholder="name@example.com" autocomplete="off" spellcheck="false" autocapitalize="off" />
        <button type="submit" class="btn">${icon("search")}<span>Search</span></button>
      </div>
    </form>
    <p class="sr-only" role="status" data-count></p>
    <div class="panel" data-results>${skeletonLines(3)}</div>
  </div>`);
  const results = ctx.root.querySelector("[data-results]");
  const count = ctx.root.querySelector("[data-count]");
  const input = ctx.root.querySelector(`#${searchId}`);

  const paintResults = () => {
    count.textContent = accounts.length === 1 ? "1 account found" : `${fmtNumber(accounts.length)} accounts found`;
    if (!accounts.length) {
      results.innerHTML = String(
        emptyState({
          icon: "search",
          title: query ? "No accounts match" : "No accounts to show",
          text: query ? "Check the email, or search for a part of it." : "Search by email to find an account.",
          compact: true,
        }),
      );
      return;
    }
    results.innerHTML = String(html`<div class="table-wrap"><table class="table table--stack">
      <caption class="sr-only">${query ? `Accounts matching ${query}` : "Accounts"}</caption>
      <thead><tr><th scope="col">Account</th><th scope="col">Plan</th><th scope="col" class="num">Words</th><th scope="col">AI credits</th><th scope="col">Seats</th><th scope="col" class="cell-actions"><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${accounts.map(
        (a) => html`<tr>
          <td><span class="cell-stack"><span class="strong truncate">${a.email || a.id}</span>${a.name ? html`<span class="cell-stack__sub truncate">${a.name}</span>` : ""}</span></td>
          <td data-label="Plan">${badge(planName(a.plan), PLAN_BADGE[a.plan] || "")}</td>
          <td data-label="Words" class="num">${wordsCell(a)}</td>
          <td data-label="AI credits">${creditsCell(a)}</td>
          <td data-label="Seats">${seatsCell(a)}</td>
          <td class="cell-actions"><button type="button" class="btn btn--ghost btn--icon btn--sm" data-action="account-menu" data-id="${a.id}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${a.email || a.id}" data-tip="Actions">${icon("more-horizontal")}</button></td>
        </tr>`,
      )}</tbody></table></div>`);
  };

  const showForbidden = () => {
    ctx.root.innerHTML = String(html`<div class="page">
      ${pageHeader({ title: "Admin" })}
      <div class="panel">${emptyState({
        icon: "lock",
        title: "Only instance admins can open this page",
        text: "Your account is not an admin of this instance.",
        actions: html`<a class="btn" href="#/projects">Go to projects</a>`,
      })}</div>
    </div>`);
  };

  // Each search cancels the one before it, so a slow answer never replaces a newer one.
  async function search(q) {
    query = q.trim();
    setQuery({ q: query });
    searchCtl?.abort();
    const ctl = new AbortController();
    searchCtl = ctl;
    // leaving the page cancels the search too; the listener goes with the search's own controller
    ctx.signal.addEventListener("abort", () => ctl.abort(), { once: true, signal: ctl.signal });
    const { signal } = ctl;
    results.setAttribute("aria-busy", "true");
    try {
      const res = await api(`/v1/admin/accounts?q=${enc(query)}`, { signal });
      if (signal.aborted) return;
      accounts = accountsOf(res);
      paintResults();
    } catch (err) {
      if (signal.aborted || err?.name === "AbortError") return;
      if (err?.status === 403) return showForbidden();
      // an instance that asks for a search term before listing answers the empty search with 400
      if (!query && (err?.status === 400 || err?.status === 422)) {
        accounts = [];
        paintResults();
        return;
      }
      results.innerHTML = String(errorState(err));
    } finally {
      if (searchCtl === ctl) results.removeAttribute("aria-busy");
    }
  }

  function planDialog(account) {
    const current = PLAN_IDS.includes(account.plan) ? account.plan : "free";
    const ids = Object.fromEntries(LIMIT_FIELDS.map((f) => [f.name, nextId(f.name)]));
    const amount = (v, one) => (isUnlimited(v) ? `unlimited ${one}s` : plural(v, one));
    const describe = (id) => {
      if (id === "enterprise") return "Custom limits, set below";
      const p = plans.find((x) => x.id === id);
      if (!p) return "";
      return `${amount(p.words, "word")}, ${amount(p.monthly_credits, "credit")} a month, ${amount(p.api_keys_per_project, "key")} per project`;
    };
    const value = (f) => {
      if (current !== "enterprise") return "";
      const v = f.read(account);
      return v === undefined || isUnlimited(v) || !Number.isFinite(Number(v)) ? "" : fmtNumber(v);
    };
    const seatsId = nextId("seats");
    const seatsOverride = account.seats?.override ?? null;
    const d = openDialog({
      title: "Set plan",
      description: account.email || account.id,
      submitLabel: "Save plan",
      submitBusyLabel: "Saving",
      initialFocus: 'input[name="plan"]:checked',
      body: html`<fieldset class="fieldset">
          <legend class="field__label">Plan</legend>
          <div class="radio-cards">${PLAN_IDS.map(
            (id) => html`<label class="radio-card"><input type="radio" class="radio" name="plan" value="${id}" ${id === current ? raw("checked") : ""} /><span class="radio-card__text"><span class="radio-card__title">${plans.find((p) => p.id === id)?.name || planName(id)}</span>${describe(id) ? html`<span class="radio-card__desc">${describe(id)}</span>` : ""}</span></label>`,
          )}</div>
        </fieldset>
        <fieldset class="fieldset" data-custom ${current === "enterprise" ? "" : raw("hidden")}>
          <legend class="field__label">Enterprise limits</legend>
          <p class="field__help">Leave a field empty for unlimited.</p>
          <div class="admin-limits">${LIMIT_FIELDS.map(
            (f) => html`<div class="field">
              <label class="field__label" for="${ids[f.name]}">${f.label}</label>
              <input class="input" id="${ids[f.name]}" name="${f.name}" value="${value(f)}" inputmode="numeric" placeholder="Unlimited" autocomplete="off" />
            </div>`,
          )}</div>
        </fieldset>
        <div class="field">
          <label class="field__label" for="${seatsId}">Seats for invited people</label>
          <input class="input" id="${seatsId}" name="seats" value="${seatsOverrideValue(seatsOverride)}" placeholder="The plan's seats" autocomplete="off" aria-describedby="${seatsId}-help" />
          <p class="field__help" id="${seatsId}-help">Leave empty for the plan's own seats: none on Free, those bought on Plus and Pro, unlimited on Enterprise. Enter -1 for unlimited.${account.seats ? ` In use now: ${fmtNumber(account.seats.used)}.` : ""}</p>
        </div>`,
      onSubmit: async (fd) => {
        const plan = String(fd.get("plan") || "");
        if (!PLAN_IDS.includes(plan)) throw new Error("Choose a plan.");
        const body = { plan };
        // custom limits mean something only for Enterprise; other plans use their own
        if (plan === "enterprise") {
          for (const f of LIMIT_FIELDS) {
            try {
              body[f.name] = parseLimitInput(fd.get(f.name));
            } catch (e) {
              throw fieldError(`${f.label}: ${e.message}`, f.name);
            }
          }
        }
        let seats;
        try {
          seats = parseSeatsOverride(fd.get("seats"));
        } catch (e) {
          throw fieldError(`Seats: ${e.message}`, "seats");
        }
        // sent when it says something: a limit, clearing one that is set, or Enterprise's seats
        if (seats !== null || seatsOverride !== null || plan === "enterprise") body.seats = seats;
        await api(`/v1/admin/accounts/${enc(account.id)}`, { method: "PATCH", body });
        return plan;
      },
    });
    const custom = d.el.querySelector("[data-custom]");
    d.el.addEventListener(
      "change",
      (e) => {
        if (e.target.name === "plan") custom.hidden = e.target.value !== "enterprise";
      },
      { signal: d.signal },
    );
    d.result.then((plan) => {
      if (typeof plan !== "string" || ctx.signal.aborted) return;
      toast(`Plan set to ${planName(plan)}`, { detail: account.email || "" });
      search(query);
    });
  }

  function creditsDialog(account) {
    const creditsId = nextId("credits");
    const noteId = nextId("note");
    const d = openDialog({
      title: "Grant AI credits",
      description: account.email || account.id,
      submitLabel: "Grant credits",
      submitBusyLabel: "Granting",
      body: html`<div class="field">
          <label class="field__label" for="${creditsId}">Credits</label>
          <input class="input" id="${creditsId}" name="credits" inputmode="numeric" autocomplete="off" required aria-describedby="${creditsId}-help" />
          <p class="field__help" id="${creditsId}-help">Added to the purchased credits: they never expire and are used after the plan's credits.</p>
        </div>
        <div class="field">
          <label class="field__label" for="${noteId}">Note <span class="field__optional">Optional</span></label>
          <input class="input" id="${noteId}" name="note" maxlength="200" placeholder="Why, for the record" autocomplete="off" />
        </div>`,
      onSubmit: async (fd) => {
        const credits = parseWholeNumber(fd.get("credits"));
        if (!(credits > 0)) throw fieldError("Enter a whole number of credits above 0.", "credits");
        const note = String(fd.get("note") || "").trim();
        await api(`/v1/admin/accounts/${enc(account.id)}/credits`, { method: "POST", body: { credits, ...(note ? { note } : {}) } });
        return credits;
      },
    });
    d.result.then((credits) => {
      if (typeof credits !== "number" || ctx.signal.aborted) return;
      toast(`Granted ${fmtNumber(credits)} AI credits`, { detail: account.email || "" });
      search(query);
    });
  }

  ctx.root.addEventListener(
    "submit",
    (e) => {
      if (!e.target.matches(".admin-search")) return;
      e.preventDefault();
      runSearch.cancel();
      search(input.value);
    },
    { signal: ctx.signal },
  );
  const runSearch = debounce(() => search(input.value), 350);
  input.addEventListener(
    "input",
    () => {
      if (input.value.trim() !== query) runSearch();
    },
    { signal: ctx.signal },
  );
  ctx.signal.addEventListener("abort", () => runSearch.cancel(), { once: true });
  ctx.root.addEventListener(
    "click",
    (e) => {
      const t = e.target.closest?.('[data-action="account-menu"]');
      if (!t) return;
      const account = accounts.find((a) => String(a.id) === t.dataset.id);
      if (!account) return;
      openMenu(t, {
        align: "end",
        label: `Actions for ${account.email || account.id}`,
        items: [
          { label: "Set plan, limits and seats", icon: "pencil", onSelect: () => planDialog(account) },
          { label: "Grant AI credits", icon: "plus", onSelect: () => creditsDialog(account) },
        ],
      });
    },
    { signal: ctx.signal },
  );

  // The plan list names the plans and their limits in the plan dialog; without it the dialog
  // still works with the plan ids.
  api("/v1/billing/plans", { signal: ctx.signal })
    .then((res) => {
      plans = Array.isArray(res?.plans) ? res.plans : [];
    })
    .catch(() => {});
  await search(query);
}
