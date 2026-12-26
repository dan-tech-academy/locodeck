// Team: a seat is a place to sit. The owner comes first, then the people they invited in seat order,
// the invites nobody answered yet, and the seats that are free. A person holds one seat however many
// of the owner's projects they join, and so does an invite. Below them stands each project they work in,
// with what they may do there. No email is sent: the owner copies an invite's link and sends it. The
// link holds the invite's secret, which accepting needs.
import { api, enc } from "../api.js";
import { rich, t } from "../i18n.js";
import { getAuthConfig, getBilling, getMe, lastProject } from "../session.js";
import { read } from "../store.js";
import { el, fmtDay, html, nextId, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { personClass, personShape } from "../ui/look.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, chip, copyText, errorBox, fieldError, pageBar, setBusy, sure } from "../ui/widgets.js";
import { BILLING_HREF, SEAT_PLANS, isUnlimited, ownSeatPrice, planName, priceLabel } from "../plans.js";
import { rightSays, startingRight } from "../rights.js";
import { inviteLink, ownedProjects, personLabel, twinId } from "../team.js";
import { accountAfterConflict, mayHaveCharged, seatChange } from "./billing.js";
import { wireMaker } from "./owned.js";
import { openRight, rightControl, rightRow, settled, storeRight } from "./right-control.js";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// free seats drawn at most; the chip in the bar counts them all
const MAX_FREE = 3;
// projects of a card at most; a menu has the others
const MAX_JOBS = 4;

const slugsOf = (row) => (row.projects || []).map((p) => p.slug);

// The projects of a person or an invite, and the way to one more. For an invite being written, `at` is
// the one whose right is chosen beside them, and all of them are there.
function jobs(owned, row, { at = null } = {}) {
  const has = row.projects || [];
  const shown = at === null && has.length > MAX_JOBS ? has.slice(0, MAX_JOBS - 1) : has;
  const attrs = (p) => (at === null ? html`aria-haspopup="dialog"` : html`aria-pressed="${String(p.slug === at)}"`);
  const rest = has.length - shown.length;
  const more = owned.some((p) => !slugsOf(row).includes(p.slug));
  return html`<div class="jobs" role="group" aria-label="${t("word.projects")}" data-jobs>${shown.map((p) => rightRow(p, { twin: twinId(p, owned), attrs: attrs(p) }))}${
    rest || more
      ? html`<div class="row row--tight">${rest ? html`<button type="button" class="btn btn--text" data-rest aria-haspopup="menu" aria-expanded="false">${icon("chevron-down")}<span>${t("teamPage.more", { n: rest })}</span></button>` : ""}${more ? html`<button type="button" class="btn btn--text" data-more-jobs aria-haspopup="menu" aria-expanded="false" aria-label="${t("teamPage.addProject")}">${icon("plus")}<span>${t("word.project")}</span></button>` : ""}</div>`
      : ""
  }</div>`;
}

const who = (row) => ({ id: row.user_id || row.id, name: row.name, email: row.email });
const since = (at) => html`<p class="t-label">${t("time.since", { day: fmtDay(at) })}</p>`;

const ownerCard = (me) => html`<li class="seat ${personClass(me)}">
  <div class="seat__top">${personShape(me)}</div>
  <div class="seat__who"><h2 class="t-title">${personLabel(me)}</h2><p class="truncate">${me.email}</p></div>
  <div class="chips">${chip(t("team.owner"), "wave")}</div>
</li>`;

// `swap` is the person who gives up a seat when a suspended one takes it.
const memberCard = (m, owned, swap) => {
  const name = personLabel(m);
  return html`<li class="seat ${m.suspended ? "l-off" : personClass(who(m))}" data-id="${m.user_id}">
    <div class="seat__top">${personShape(who(m))}<button type="button" class="btn btn--text" data-drop aria-label="${t("teamPage.remove", { name })}"><span data-word>${t("do.remove")}</span></button></div>
    <div class="seat__who"><h2 class="t-title">${name}${m.suspended ? html` ${chip(t("teamPage.noSeat"), "warn")}` : ""}</h2>${m.email && m.email !== name ? html`<p class="truncate">${m.email}</p>` : ""}${since(m.joined_at)}</div>
    ${jobs(owned, m)}
    ${m.suspended && swap ? html`<button type="button" class="btn btn--block btn--lg btn--wide" data-keep>${icon("seat")}<span data-word>${t("teamPage.swap", { name: personLabel(swap) })}</span></button>` : ""}
  </li>`;
};

const inviteCard = (i, owned) => html`<li class="seat seat--waiting ${personClass(who(i))}" data-id="${i.id}">
  <div class="seat__top">${personShape(who(i))}<button type="button" class="btn btn--text" data-drop aria-label="${t("teamPage.cancelInvite", { email: i.email })}"><span data-word>${t("do.cancel")}</span></button></div>
  <div class="seat__who"><h2 class="t-title">${t("teamPage.waiting")}</h2><p class="truncate">${i.email}</p>${since(i.created_at)}</div>
  ${jobs(owned, i)}
  <button type="button" class="btn btn--lang btn--lg btn--wide" data-link aria-label="${t("teamPage.copyLinkFor", { email: i.email })}">${icon("link")}<span>${t("teamPage.copyLink")}</span></button>
</li>`;

const freeSeat = () => html`<li class="seat seat--free"><button type="button" class="seat__open" data-open><span class="shape s-cookie12">${icon("seat")}</span><b class="t-title">${t("do.invite")}</b></button></li>`;
// a place that first needs something else: a project to invite into, or a plan with seats
const shutSeat = (href, glyph, title, text) =>
  html`<li class="seat seat--free"><a class="seat__open" href="${href}"><span class="shape s-cookie12">${icon(glyph)}</span><b class="t-title">${title}</b>${text ? html`<span>${text}</span>` : ""}</a></li>`;

const inviteForm = () => {
  const id = nextId("invite");
  return html`<form class="seat__form in" data-invite novalidate>
    <div class="seat__say">
      <div class="list__top"><h2 class="t-title">${t("teamPage.whoSits")}</h2><button type="button" class="btn btn--text btn--icon" data-shut aria-label="${t("do.close")}">${icon("x")}</button></div>
      <div class="field field--block"><label for="${id}">${t("word.email")}</label><input id="${id}" name="email" type="email" inputmode="email" placeholder="name@example.com" maxlength="254" autocomplete="off" spellcheck="false" autocapitalize="off" /></div>
      <div class="l-peri" data-into></div>
    </div>
    <div data-right></div>
    <div class="seat__do">${errorBox({ box: true })}<button type="submit" class="btn btn--primary btn--lg btn--wide"><span>${t("teamPage.makeLink")}</span></button></div>
  </form>`;
};

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = async () => ["/v1/team", "/v1/projects", "/v1/billing", ...((await getAuthConfig()).billing ? ["/v1/billing/plans"] : [])];

export async function render(ctx) {
  const { signal } = ctx;
  ctx.setTitle(t("shell.team"));
  setHtml(ctx.root, html`${pageBar({ title: t("shell.team") })}<ul class="seats" aria-busy="true"><li class="seat bone"></li><li class="seat bone"></li></ul>`);

  let [team, projects, me, account] = await Promise.all([
    read("/v1/team", { signal }),
    read("/v1/projects", { signal }).then((list) => list.data),
    getMe(),
    // prices are extra here: without them the page still shows who sits where
    read("/v1/billing", { signal }).catch(() => null),
  ]);
  const catalog = account?.enabled ? await read("/v1/billing/plans", { signal }).catch(() => null) : null;
  if (signal.aborted) return;
  const owned = ownedProjects(projects);

  // The projects a new invite starts with: the one Settings came from, or the one open last.
  const asked = ctx.query.get("project") || "";
  const start = [asked, lastProject(), owned.length === 1 ? owned[0].slug : ""].find((s) => owned.some((p) => p.slug === s));
  // each with what the invited person will be able to do there
  const into = { projects: [] };
  // the slug of the one whose right is on show
  let at = "";
  const putInto = (slug) => {
    const { name } = owned.find((p) => p.slug === slug);
    into.projects.push({ slug, name, ...startingRight(into.projects) });
    at = slug;
  };
  if (start) putInto(start);

  const bar = () => {
    const { allowed, used, enforced } = team.seats;
    const counted = enforced !== false && !isUnlimited(allowed) && (allowed > 0 || used > 0);
    const price = priceLabel(ownSeatPrice(account, catalog?.plans));
    return pageBar({
      title: t("shell.team"),
      actions: html`${counted ? html`<span class="chip chip--big${used > allowed ? " chip--warn" : ""}">${icon("seat")}<span>${rich("teamPage.taken", { used, n: allowed, b: (words) => html`<b class="num">${words}</b>` })}</span></span>` : ""}${account?.seats?.for_sale ? html`<button type="button" class="btn btn--primary btn--lg" data-add-seat>${icon("plus")}<span>${price ? t("teamPage.addSeatFor", { price }) : t("teamPage.addSeat")}</span></button>` : ""}`,
    });
  };

  // How many people can still be invited, and what stands in the way when nobody can.
  const freeSeats = () => {
    if (!owned.length) return shutSeat("#/projects/new", "deck", t("teamPage.newProject"), t("teamPage.toInviteInto"));
    const { allowed, used } = team.seats;
    if (isUnlimited(allowed)) return freeSeat();
    if (allowed > used) return html`${Array.from({ length: Math.min(allowed - used, MAX_FREE) }, () => freeSeat())}`;
    if (SEAT_PLANS.includes(account?.plan?.id)) {
      // the bar sells them, but only while the subscription is live and goes on
      if (account.seats?.for_sale) return "";
      return shutSeat(BILLING_HREF, "seat", t("teamPage.addASeat"), account.subscription?.cancel_at_period_end ? t("billing.keepFirst", { plan: planName(account.plan.id) }) : t("teamPage.onceActive"));
    }
    const price = priceLabel(catalog?.plans?.find((p) => p.id === "plus")?.seat_price);
    return shutSeat(`${BILLING_HREF}?plan=plus`, "seat", t("teamPage.addASeat"), price ? t("teamPage.withPlan", { price, plan: planName("plus") }) : t("billing.withPlan", { plan: planName("plus") }));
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
    const next = await read("/v1/team", { signal, fresh: true });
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

  const rowOf = (part) => {
    const id = part.closest("li")?.dataset.id;
    const member = team.members.find((m) => m.user_id === id);
    return { row: member || team.invites.find((i) => String(i.id) === id), isInvite: Boolean(id) && !member };
  };
  // Stores what somebody may do in a project, or without `access` that they are out of it.
  const storeJob = async (row, isInvite, project, access) => {
    const others = row.projects.filter((p) => p.slug !== project.slug);
    if (!isInvite) await storeRight(row.user_id, project.slug, access);
    // a slug alone keeps the right that the invite has there
    else await api(`/v1/team/invites/${enc(row.id)}`, { method: "PATCH", body: { projects: [...others.map((p) => p.slug), ...(access ? [{ slug: project.slug, ...access }] : [])] } });
    await loadAfter(() => {
      row.projects = access ? [...others, { slug: project.slug, name: project.name, ...access }] : others;
    });
  };
  // The control, for one project of a card.
  const openJob = (row, isInvite, slug) => {
    const id = String(isInvite ? row.id : row.user_id);
    const name = personLabel(row);
    const project = owned.find((p) => p.slug === slug);
    const has = row.projects.find((p) => p.slug === slug);
    const d = openRight({
      who: name,
      project,
      access: has || startingRight(row.projects),
      saveLabel: t(has ? "do.save" : "do.add"),
      onSave: async (access) => {
        await storeJob(row, isInvite, project, access);
        announce(`${name}: ${project.name}, ${rightSays(access)}`);
      },
      // an invite leads somewhere; the last way out of it is to cancel it
      onOut: has && !(isInvite && row.projects.length === 1) ? () => storeJob(row, isInvite, project, null) : null,
    });
    // the card was drawn again under the dialog
    d.result.then(() => {
      if (signal.aborted || document.activeElement !== document.body) return;
      const card = cardOf(id);
      (card?.querySelector(`[data-job="${CSS.escape(slug)}"]`) || card?.querySelector("[data-more-jobs], [data-rest]"))?.focus({ preventScroll: true });
    });
  };
  const jobsMenu = (btn, projects, onPick, describe = () => "") =>
    openMenu(btn, {
      label: t("word.projects"),
      search: projects.length > 7,
      searchPlaceholder: t("do.findProject"),
      items: projects.map((p) => ({ label: p.name, description: [twinId(p, owned), describe(p)].filter(Boolean).join(", "), keywords: p.slug, icon: "deck", onSelect: () => onPick(p.slug) })),
    });

  // ---------- inviting ----------

  const openForm = () => {
    const seat = ctx.root.querySelector("[data-open]")?.closest("li");
    if (!seat) return;
    setHtml(seat, inviteForm());
    seat.classList.add("seat--open");
    const form = seat.querySelector("form");
    const paintJobs = () => {
      const slot = form.querySelector("[data-into]");
      const focused = slot.contains(document.activeElement) && document.activeElement.dataset.job;
      setHtml(slot, jobs(owned, into, { at }));
      if (focused) slot.querySelector(`[data-job="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    };
    // the control of the project that is chosen beside it, whose row says at once what is chosen
    const paintRight = () => {
      const mine = into.projects.find((p) => p.slug === at);
      const slot = form.querySelector("[data-right]");
      slot.replaceChildren();
      if (!mine) return null;
      const control = rightControl({
        slug: at,
        who: t("teamPage.invitedPerson"),
        access: mine,
        signal,
        onChange: (access) => {
          Object.assign(mine, access);
          paintJobs();
        },
      });
      slot.append(control.el);
      if (into.projects.length > 1) slot.append(el(html`<button type="button" class="btn btn--text" data-out aria-label="${t("teamPage.takeOutOf", { project: mine.name })}">${t("teamPage.takeOut")}</button>`));
      return control;
    };
    const choose = (slug) => {
      at = slug;
      paintJobs();
      return paintRight();
    };
    paintJobs();
    paintRight();
    form.querySelector("[data-into]").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      if (btn.dataset.job) return choose(btn.dataset.job);
      jobsMenu(btn, owned.filter((p) => !slugsOf(into).includes(p.slug)), (slug) => {
        putInto(slug);
        choose(slug).focus();
      });
    });
    form.querySelector("[data-right]").addEventListener("click", (e) => {
      if (!e.target.closest("[data-out]")) return;
      into.projects = into.projects.filter((p) => p.slug !== at);
      choose(into.projects[0].slug);
      form.querySelector("[data-job]").focus({ preventScroll: true });
    });
    const shut = () => {
      seat.outerHTML = String(freeSeat());
      ctx.root.querySelector("[data-open]")?.focus({ preventScroll: true });
    };
    form.querySelector("[data-shut]").addEventListener("click", shut);
    form.addEventListener("keydown", (e) => e.key === "Escape" && shut());
    wireMaker(form, {
      signal,
      busy: t("doing.making"),
      send: async (fd) => {
        const email = String(fd.get("email") || "").trim();
        if (!EMAIL_RE.test(email)) throw fieldError("email", t("teamPage.badEmail"));
        if (!into.projects.length) throw fieldError("projects", t("teamPage.chooseProject"));
        const projects = await Promise.all(
          into.projects.map(async ({ slug, name, permission, languages }) => {
            // the one that lacks something is the one on show
            const access = await settled(slug, { permission, languages }).catch((err) => {
              if (at !== slug) choose(slug);
              throw err;
            });
            return { slug, ...access };
          }),
        );
        return api("/v1/team/invites", { method: "POST", body: { email, projects } });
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
        announce(t("teamPage.inviteReady", { email: invite.email }));
      },
    });
    form.elements.email.focus();
  };

  const copyLink = async (btn, invite) => {
    const link = inviteLink(invite);
    if (!link || !(await copyText(link))) {
      toast(t("copy.not"), { type: "error", detail: link || t("teamPage.reload") });
      return;
    }
    setHtml(btn, html`${icon("check")}<span>${t("teamPage.copied")}</span>`);
    btn.setAttribute("aria-label", t("teamPage.copiedFor", { email: invite.email }));
    announce(t("teamPage.copied"));
  };

  // ---------- seats ----------

  const addSeat = async (btn) => {
    if (!sure(btn, "", t("billing.charge"))) return;
    setBusy(btn, true, t("doing.adding"));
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
      toastError(err, t(mayHaveCharged(err) ? "billing.notYet" : "teamPage.noSeatAdded"));
      return;
    }
    account = await getBilling({ force: true }).catch(() => ({ ...account, seats: { ...account.seats, purchased: body.seats } }));
    await loadAfter(() => {
      team.seats.allowed = body.seats;
    });
    if (!signal.aborted) toast(t("teamPage.seatAdded"));
  };

  // `change` makes the same change to what is on the page, for when the team cannot be read again.
  const act = async (btn, { call, change, done }) => {
    setBusy(btn, true);
    try {
      await call();
    } catch (err) {
      if (signal.aborted) return;
      setBusy(btn, false);
      toastError(err, t("oops.change"));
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
      if (!row) return;
      const name = personLabel(row);
      if (btn.matches("[data-job]")) openJob(row, isInvite, btn.dataset.job);
      else if (btn.matches("[data-rest]")) jobsMenu(btn, row.projects.slice(MAX_JOBS - 1), (slug) => openJob(row, isInvite, slug), rightSays);
      else if (btn.matches("[data-more-jobs]")) jobsMenu(btn, owned.filter((p) => !slugsOf(row).includes(p.slug)), (slug) => openJob(row, isInvite, slug));
      else if (btn.matches("[data-link]")) copyLink(btn, row);
      else if (btn.matches("[data-keep]")) {
        if (!sure(btn)) return;
        act(btn, {
          call: () => api(`/v1/team/members/${enc(row.user_id)}`, { method: "PATCH", body: { keep: true } }),
          change: () => swapSeats(row.user_id),
          done: () => announce(t("teamPage.hasSeat", { name })),
        });
      } else if (btn.matches("[data-drop]")) {
        if (!sure(btn, isInvite ? t("teamPage.cancelInvite", { email: row.email }) : t("teamPage.remove", { name }))) return;
        act(btn, {
          call: () => api(isInvite ? `/v1/team/invites/${enc(row.id)}` : `/v1/team/members/${enc(row.user_id)}`, { method: "DELETE" }),
          change: () => takeOff(String(isInvite ? row.id : row.user_id)),
          done: () => {
            toast(isInvite ? t("teamPage.inviteCancelled") : t("teamPage.offTeam", { name }), { type: "info" });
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
