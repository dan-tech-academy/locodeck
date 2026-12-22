// Team: a seat is a place to sit. The owner comes first, then the people they invited in seat order,
// the invites nobody answered yet, and the seats that are free. A person holds one seat however many
// of the owner's projects they join, and so does an invite. No email is sent: the owner copies an
// invite's link and sends it. The link holds the invite's secret, which accepting needs.
import { api, enc } from "../api.js";
import { getBilling, getMe, lastProject, listProjects } from "../session.js";
import { fmtDay, fmtNumber, html, nextId, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { personClass, personShape } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, chip, copyText, errorBox, fieldError, pageBar, setBusy, sure } from "../ui/widgets.js";
import { BILLING_HREF, SEAT_PLANS, isUnlimited, ownSeatPrice, planName, priceLabel } from "../plans.js";
import { inviteLink, ownedProjects, personLabel, twinId } from "../team.js";
import { accountAfterConflict, mayHaveCharged, seatChange } from "./billing.js";
import { wireMaker } from "./owned.js";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// free seats drawn at most; the chip in the bar counts them all
const MAX_FREE = 3;
// with more projects than this, a card shows the ones it has and a menu with all of them
const MAX_JOBS = 6;

const slugsOf = (row) => (row.projects || []).map((p) => p.slug);

// The owner's projects as chips to turn on and off; `has` are the slugs that are on.
function jobChips(owned, has) {
  const few = owned.length <= MAX_JOBS;
  const shown = few ? owned : owned.filter((p) => has.includes(p.slug));
  const twin = (p) => twinId(p, owned);
  return html`<div class="chips chips--lang" role="group" aria-label="Projects" data-jobs>${shown.map(
    (p) => html`<button type="button" class="chip chip--tap" aria-pressed="${String(has.includes(p.slug))}" data-job="${p.slug}">${p.name}${twin(p) ? html` <span class="mono">${twin(p)}</span>` : ""}</button>`,
  )}${few ? "" : html`<button type="button" class="chip chip--tap" data-more-jobs aria-haspopup="menu" aria-expanded="false">${icon("plus")}<span>Project</span></button>`}</div>`;
}

const who = (row) => ({ id: row.user_id || row.id, name: row.name, email: row.email });
const since = (at) => html`<p class="t-label">Since ${fmtDay(at)}</p>`;

const ownerCard = (me) => html`<li class="seat ${personClass(me)}">
  <div class="seat__top">${personShape(me)}</div>
  <div class="seat__who"><h2 class="t-title">${personLabel(me)}</h2><p class="truncate">${me.email}</p></div>
  <div class="chips">${chip("Owner", "wave")}</div>
</li>`;

// `swap` is the person who gives up a seat when a suspended one takes it.
const memberCard = (m, owned, swap) => {
  const name = personLabel(m);
  return html`<li class="seat ${m.suspended ? "l-off" : personClass(who(m))}" data-id="${m.user_id}">
    <div class="seat__top">${personShape(who(m))}<button type="button" class="btn btn--text" data-drop aria-label="Remove ${name}"><span data-word>Remove</span></button></div>
    <div class="seat__who"><h2 class="t-title">${name}${m.suspended ? html` ${chip("No seat", "warn")}` : ""}</h2>${m.email && m.email !== name ? html`<p class="truncate">${m.email}</p>` : ""}${since(m.joined_at)}</div>
    ${jobChips(owned, slugsOf(m))}
    ${m.suspended && swap ? html`<button type="button" class="btn btn--block btn--lg btn--wide" data-keep>${icon("seat")}<span data-word>Swap with ${personLabel(swap)}</span></button>` : ""}
  </li>`;
};

const inviteCard = (i, owned) => html`<li class="seat seat--waiting ${personClass(who(i))}" data-id="${i.id}">
  <div class="seat__top">${personShape(who(i))}<button type="button" class="btn btn--text" data-drop aria-label="Cancel the invite to ${i.email}"><span data-word>Cancel</span></button></div>
  <div class="seat__who"><h2 class="t-title">Waiting</h2><p class="truncate">${i.email}</p>${since(i.created_at)}</div>
  ${jobChips(owned, slugsOf(i))}
  <button type="button" class="btn btn--lang btn--lg btn--wide" data-link aria-label="Copy invite link for ${i.email}">${icon("link")}<span>Copy invite link</span></button>
</li>`;

const freeSeat = html`<li class="seat seat--free"><button type="button" class="seat__open" data-open><span class="shape s-cookie12">${icon("seat")}</span><b class="t-title">Invite</b></button></li>`;
// a place that first needs something else: a project to invite into, or a plan with seats
const shutSeat = (href, glyph, title, text) =>
  html`<li class="seat seat--free"><a class="seat__open" href="${href}"><span class="shape s-cookie12">${icon(glyph)}</span><b class="t-title">${title}</b>${text ? html`<span>${text}</span>` : ""}</a></li>`;

function inviteForm(owned, has) {
  const id = nextId("invite");
  return html`<form class="seat__form in" data-invite novalidate>
    <div class="list__top"><h2 class="t-title">Who sits here?</h2><button type="button" class="btn btn--text btn--icon" data-shut aria-label="Close">${icon("x")}</button></div>
    <div class="field field--block"><label for="${id}">Email</label><input id="${id}" name="email" type="email" inputmode="email" placeholder="name@example.com" maxlength="254" autocomplete="off" spellcheck="false" autocapitalize="off" /></div>
    ${jobChips(owned, has)}
    ${errorBox({ box: true })}
    <button type="submit" class="btn btn--primary btn--lg btn--wide"><span>Make a link</span></button>
  </form>`;
}

export async function render(ctx) {
  const { signal } = ctx;
  ctx.setTitle("Team");
  setHtml(ctx.root, html`${pageBar({ title: "Team" })}<ul class="seats" aria-busy="true"><li class="seat bone"></li><li class="seat bone"></li></ul>`);

  let [team, projects, me, account] = await Promise.all([
    api("/v1/team", { signal }),
    listProjects({ force: true }),
    getMe(),
    // prices are extra here: without them the page still shows who sits where
    getBilling({ force: true }).catch(() => null),
  ]);
  const catalog = account?.enabled ? await api("/v1/billing/plans", { signal }).catch(() => null) : null;
  if (signal.aborted) return;
  const owned = ownedProjects(projects);

  // The projects a new invite starts with: the one Settings came from, or the one open last.
  const asked = ctx.query.get("project") || "";
  const start = [asked, lastProject(), owned.length === 1 ? owned[0].slug : ""].find((s) => owned.some((p) => p.slug === s));
  let into = start ? [start] : [];

  const bar = () => {
    const { allowed, used, enforced } = team.seats;
    const counted = enforced !== false && !isUnlimited(allowed) && (allowed > 0 || used > 0);
    const price = priceLabel(ownSeatPrice(account, catalog?.plans));
    return pageBar({
      title: "Team",
      actions: html`${counted ? html`<span class="chip chip--big${used > allowed ? " chip--warn" : ""}">${icon("seat")}<span><b class="num">${fmtNumber(used)} of ${fmtNumber(allowed)}</b> seats taken</span></span>` : ""}${account?.seats?.for_sale ? html`<button type="button" class="btn btn--primary btn--lg" data-add-seat>${icon("plus")}<span>Add seat${price ? `, ${price}` : ""}</span></button>` : ""}`,
    });
  };

  // How many people can still be invited, and what stands in the way when nobody can.
  const freeSeats = () => {
    if (!owned.length) return shutSeat("#/projects/new", "deck", "New project", "to invite people into");
    const { allowed, used } = team.seats;
    if (isUnlimited(allowed)) return freeSeat;
    if (allowed > used) return html`${Array.from({ length: Math.min(allowed - used, MAX_FREE) }, () => freeSeat)}`;
    if (SEAT_PLANS.includes(account?.plan?.id)) {
      // the bar sells them, but only while the subscription is live and goes on
      if (account.seats?.for_sale) return "";
      return shutSeat(BILLING_HREF, "seat", "Add a seat", account.subscription?.cancel_at_period_end ? `Keep ${planName(account.plan.id)} first` : "once the plan is active");
    }
    const price = priceLabel(catalog?.plans?.find((p) => p.id === "plus")?.seat_price);
    return shutSeat(`${BILLING_HREF}?plan=plus`, "seat", "Add a seat", price ? `${price}, with Plus` : "with Plus");
  };

  const paint = () => {
    // a half-written invite stays as it is while the seats around it change
    const open = ctx.root.querySelector("[data-invite]")?.closest("li");
    const swap = team.members.filter((m) => !m.suspended).at(-1);
    setHtml(ctx.root, html`${bar()}<ul class="seats">${ownerCard(me)}${team.members.map((m) => memberCard(m, owned, swap))}${team.invites.map((i) => inviteCard(i, owned))}${freeSeats()}</ul>`);
    const free = ctx.root.querySelector("[data-open]")?.closest("li");
    if (open && free) free.replaceWith(open);
  };
  const cardOf = (id) => ctx.root.querySelector(`li[data-id="${CSS.escape(String(id))}"]`);
  const load = async () => {
    const next = await api("/v1/team", { signal });
    if (signal.aborted) return;
    team = next;
    paint();
  };
  // The team after a change that the API has made. A list that does not load now takes nothing back:
  // the page then shows what `change` knows of it.
  const loadAfter = async (change) => {
    try {
      await load();
    } catch {
      if (signal.aborted) return;
      change();
      paint();
    }
  };

  // ---------- who works on what ----------

  // Presses follow each other faster than the API answers: one request at a time, the last state wins.
  const saving = new Map();
  const saveJobs = async (row, isInvite) => {
    const key = String(row.user_id || row.id);
    if (saving.has(key)) {
      saving.set(key, true);
      return;
    }
    const path = isInvite ? `/v1/team/invites/${enc(row.id)}` : `/v1/team/members/${enc(row.user_id)}`;
    let kept = row.saved;
    try {
      do {
        saving.set(key, false);
        const projects = slugsOf(row);
        await api(path, { method: "PATCH", body: { projects } });
        kept = owned.filter((p) => projects.includes(p.slug));
      } while (saving.get(key));
    } catch (err) {
      row.projects = kept;
      if (signal.aborted) return;
      cardOf(key)?.querySelector("[data-jobs]")?.replaceWith(...fragmentOf(jobChips(owned, slugsOf(row))));
      toastError(err, "Didn’t change");
    } finally {
      saving.delete(key);
      row.saved = null;
    }
  };
  const fragmentOf = (markup) => {
    const t = document.createElement("template");
    t.innerHTML = String(markup);
    return t.content.children;
  };
  // Turns one project on or off for a card or for the invite being written.
  const flipJob = (row, isInvite, slug) => {
    const has = row ? slugsOf(row) : into;
    const next = has.includes(slug) ? has.filter((s) => s !== slug) : [...has, slug];
    if (isInvite && !next.length) {
      toast("An invite needs a project", { type: "info" });
      return false;
    }
    if (!row) {
      into = next;
      return true;
    }
    row.saved ||= row.projects;
    row.projects = owned.filter((p) => next.includes(p.slug));
    saveJobs(row, isInvite);
    return true;
  };

  const rowOf = (el) => {
    const id = el.closest("li")?.dataset.id;
    const member = team.members.find((m) => m.user_id === id);
    return { row: member || team.invites.find((i) => String(i.id) === id), isInvite: Boolean(id) && !member };
  };

  // ---------- inviting ----------

  const openForm = () => {
    const seat = ctx.root.querySelector("[data-open]")?.closest("li");
    if (!seat) return;
    setHtml(seat, inviteForm(owned, into));
    const form = seat.querySelector("form");
    const shut = () => {
      seat.outerHTML = String(freeSeat);
      ctx.root.querySelector("[data-open]")?.focus({ preventScroll: true });
    };
    form.querySelector("[data-shut]").addEventListener("click", shut);
    form.addEventListener("keydown", (e) => e.key === "Escape" && shut());
    wireMaker(form, {
      signal,
      busy: "Making",
      send: (fd) => {
        const email = String(fd.get("email") || "").trim();
        if (!EMAIL_RE.test(email)) throw fieldError("email", "Enter an email like name@example.com");
        if (!into.length) throw fieldError("projects", "Choose a project");
        return api("/v1/team/invites", { method: "POST", body: { email, projects: into } });
      },
      onDone: async (invite) => {
        seat.remove();
        // the card shows at once; what else changed comes with the reload
        team.invites.push(invite);
        team.seats.used += 1;
        paint();
        const card = cardOf(invite.id);
        card?.classList.add("in");
        card?.querySelector("[data-link]").focus();
        announce(`Invite for ${invite.email} is ready. Copy its link and send it.`);
      },
    });
    form.elements.email.focus();
  };

  const copyLink = async (btn, invite) => {
    const link = inviteLink(invite);
    if (!link || !(await copyText(link))) {
      toast("Not copied", { type: "error", detail: link || "Reload the page and try again." });
      return;
    }
    setHtml(btn, html`${icon("check")}<span>Copied, send it</span>`);
    btn.setAttribute("aria-label", `Copied, send it to ${invite.email}`);
    announce("Copied, send it");
  };

  // ---------- seats ----------

  const addSeat = async (btn) => {
    if (!sure(btn, "", "Charge the card now?")) return;
    setBusy(btn, true, "Adding");
    const { body } = seatChange(account, (Number(account.seats.purchased) || 0) + 1);
    try {
      await api("/v1/billing/seats", { method: "POST", body });
    } catch (err) {
      if (signal.aborted) return;
      // The account is not what the button counted from and named a price for: it shows what one more
      // seat costs now, for another press.
      const now = await accountAfterConflict(account, err);
      if (signal.aborted) return;
      setBusy(btn, false);
      if (now) {
        account = now;
        team.seats.allowed = account.seats?.allowed ?? team.seats.allowed;
        paint();
        ctx.root.querySelector("[data-add-seat]")?.focus({ preventScroll: true });
      }
      toastError(err, mayHaveCharged(err) ? "Not confirmed yet" : "No seat added");
      return;
    }
    account = await getBilling({ force: true }).catch(() => ({ ...account, seats: { ...account.seats, purchased: body.seats } }));
    await loadAfter(() => {
      team.seats.allowed = body.seats;
    });
    if (!signal.aborted) toast("Seat added");
  };

  // `change` makes the same change to what is on the page, for when the team cannot be read again.
  const act = async (btn, { call, change, done }) => {
    setBusy(btn, true);
    try {
      await call();
    } catch (err) {
      if (signal.aborted) return;
      setBusy(btn, false);
      toastError(err, "Didn’t change");
      return;
    }
    await loadAfter(change);
    if (!signal.aborted) done();
  };
  const swapSeats = (id) => {
    const gives = team.members.filter((m) => !m.suspended).at(-1);
    for (const m of team.members) if (m === gives || m.user_id === id) m.suspended = m === gives;
  };
  const takeOff = (id) => {
    const others = (list, key) => list.filter((x) => String(x[key]) !== id);
    team = { ...team, members: others(team.members, "user_id"), invites: others(team.invites, "id"), seats: { ...team.seats, used: team.seats.used - 1 } };
  };

  ctx.root.addEventListener(
    "click",
    (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      if (btn.matches("[data-open]")) return openForm();
      if (btn.matches("[data-add-seat]")) return addSeat(btn);
      const { row, isInvite } = rowOf(btn);
      if (btn.matches("[data-job]")) {
        if (flipJob(row, isInvite, btn.dataset.job)) btn.setAttribute("aria-pressed", String(btn.getAttribute("aria-pressed") !== "true"));
        return;
      }
      if (btn.matches("[data-more-jobs]")) {
        openMenu(btn, {
          label: "Projects",
          search: true,
          searchPlaceholder: "Find a project",
          items: owned.map((p) => ({ type: "checkbox", label: p.name, description: twinId(p, owned), keywords: p.slug, checked: (row ? slugsOf(row) : into).includes(p.slug), onSelect: () => flipJob(row, isInvite, p.slug) })),
          onClose: () => {
            const jobs = btn.closest("[data-jobs]");
            const held = document.activeElement === btn;
            const [next] = fragmentOf(jobChips(owned, row ? slugsOf(row) : into));
            jobs?.replaceWith(next);
            if (held) next.querySelector("[data-more-jobs]").focus({ preventScroll: true });
          },
        });
        return;
      }
      if (!row) return;
      const name = personLabel(row);
      if (btn.matches("[data-link]")) copyLink(btn, row);
      else if (btn.matches("[data-keep]")) {
        if (!sure(btn)) return;
        act(btn, {
          call: () => api(`/v1/team/members/${enc(row.user_id)}`, { method: "PATCH", body: { keep: true } }),
          change: () => swapSeats(row.user_id),
          done: () => announce(`${name} has a seat`),
        });
      } else if (btn.matches("[data-drop]")) {
        if (!sure(btn, isInvite ? `Cancel the invite to ${row.email}` : `Remove ${name}`)) return;
        act(btn, {
          call: () => api(isInvite ? `/v1/team/invites/${enc(row.id)}` : `/v1/team/members/${enc(row.user_id)}`, { method: "DELETE" }),
          change: () => takeOff(String(isInvite ? row.id : row.user_id)),
          done: () => {
            toast(isInvite ? "Invite cancelled" : `${name} is off the team`, { type: "info" });
            ctx.root.querySelector("[data-open]")?.focus({ preventScroll: true });
          },
        });
      }
    },
    { signal },
  );

  paint();
  // from a project's settings, the seat is already pulled out
  if (asked && start === asked) openForm();
}
