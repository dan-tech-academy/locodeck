// A tile that lists what someone made: keys, webhooks, tokens. "New" opens a form inside the tile,
// what the API shows only once stays on top until the page is left, and "Revoke" asks once.
import { api, enc } from "../api.js";
import { listOf, rich, t } from "../i18n.js";
import { follow, patch } from "../store.js";
import { fmtDay, html, setHtml, setNew, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { flip } from "../ui/motion.js";
import { toast, toastError } from "../ui/toast.js";
import { bones, chip, codeBlock, errorBox, setBusy, showErrorBox, showFormError, sure } from "../ui/widgets.js";
import { creatorLabel, nameSaid, pausedReason } from "../team.js";

const scope = (id, icon, name) => ({
  id,
  icon,
  get label() {
    return t(name);
  },
  // in the middle of a line
  get inside() {
    return t(`owned.can.${id}`);
  },
});
export const SCOPES = [scope("read", "eye", "owned.read"), scope("write", "pencil", "owned.write"), scope("translate", "sparkle", "do.translate")];

// Chips to turn on and off, each one a checkbox called `name`. An option is { id, label, icon, tip }.
export function choices(name, label, options, on) {
  return html`<div class="chips" role="group" aria-label="${label}">${options.map(
    (o) => html`<label class="chip chip--tap" ${o.tip ? html`data-tip="${o.tip}"` : ""}><input class="sr-only" type="checkbox" name="${name}" value="${o.id}" ${on.includes(o.id) ? html`checked` : ""} />${o.icon ? icon(o.icon) : ""}<span>${o.label}</span></label>`,
  )}</div>`;
}

// What a key may do, as icons that stand in columns below each other.
export function scopeIcons(scopes) {
  const can = SCOPES.filter((s) => scopes.includes(s.id));
  return html`<span class="can" role="img" aria-label="${t("owned.can", { scopes: listOf(can.map((s) => s.inside), "unit") })}">${SCOPES.map((s) => html`<span class="${can.includes(s) ? "" : "is-off"}" data-tip="${s.label}">${icon(s.icon)}</span>`)}</span>`;
}

// How old a key, a token or a log-in is and whether anything uses it: "Since 21 December, used 2 hours
// ago". `site` is what stands in front of that.
export function ageLine(item, site = "") {
  const day = fmtDay(item.created_at);
  if (!item.last_used_at) return site ? t("owned.unusedAt", { site, day }) : t("owned.unused", { day });
  const time = timeAgo(item.last_used_at);
  return site ? rich("owned.usedAt", { site, day, time }) : rich("owned.used", { day, time });
}

// The middle of a key's or webhook's row: its name, what `added` says about it, who made it when a
// member did, and why it is on hold when that person has no access to the project now (`paused` in
// the API). "On hold", not "Paused": a webhook that is switched off is the one people call paused.
export function createdCell(label, item, what, added = "") {
  const by = creatorLabel(item);
  const line = added && by ? rich("owned.addedBy", { added, name: nameSaid(item.created_by.name) }) : added || by;
  return html`<span class="grow"><b>${label}${item.paused ? html` ${chip(t("owned.onHold"), "warn")}` : ""}</b>${line ? html`<span class="t-label">${line}</span>` : ""}${item.paused ? html`<span class="t-label">${pausedReason(item, what)}</span>` : ""}</span>`;
}

export function ownedTile({ id, title, cls = "" }) {
  return html`<section class="tile list${cls ? ` ${cls}` : ""}" data-owned="${id}" aria-labelledby="${id}-title">
    <div class="list__top"><h2 class="t-head" id="${id}-title">${title}</h2><button type="button" class="btn btn--lg" data-new aria-expanded="false" aria-describedby="${id}-title">${icon("plus")}<span>${t("do.new")}</span></button></div>
    <div data-make hidden></div>
    <div data-fresh hidden></div>
    <div data-list>${bones(2)}</div>
  </section>`;
}

// The form a tile opens. `end` stands before the button, on the same line.
export function makerForm({ fields, end = "", submit, cancel = "" }) {
  return html`<form class="maker in" novalidate>${fields}${errorBox({ box: true })}
    <div class="maker__end">${end}<span class="grow"></span>${cancel ? html`<button type="button" class="btn btn--text btn--lg" data-cancel>${cancel}</button>` : ""}<button type="submit" class="btn btn--primary btn--lg"><span>${submit}</span></button></div>
  </form>`;
}

// A secret that is on screen once, and never again.
export function freshSecret(secret, { label, note, code = secret }) {
  return html`<div class="fresh in">${codeBlock(code, { lang: "", label })}<p class="t-label">${t("owned.once")} ${note}</p></div>`;
}

// Runs a form in place: `send(FormData)` does the work, and an error stays with the form.
export function wireMaker(form, { signal, busy, send, onDone }) {
  const submit = form.querySelector('[type="submit"]');
  const oops = form.querySelector(".oops");
  form.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      if (submit.dataset.busy) return;
      showFormError(form, oops, null);
      setBusy(submit, true, busy);
      try {
        const made = await send(new FormData(form));
        if (!signal.aborted) onDone(made);
      } catch (err) {
        if (signal.aborted) return;
        setBusy(submit, false);
        showFormError(form, oops, err);
      }
    },
    { signal },
  );
}

// Says what went wrong in a form that is back on the page after what it sent failed behind it. Whoever types
// somewhere else by now stays there, and `title` says it where the form cannot be seen.
export function sayBack(form, err, title) {
  const at = document.activeElement;
  const oops = form.querySelector(".oops");
  setBusy(form.querySelector('[type="submit"]'), false);
  if (at?.matches("input, textarea") && !form.contains(at)) showErrorBox(oops, err);
  else {
    showFormError(form, oops, err);
    if (!form.contains(document.activeElement)) form.querySelector("input")?.focus({ preventScroll: true });
  }
  const { top, bottom } = form.getBoundingClientRect();
  if (bottom < 0 || top > innerHeight) toastError(err, title);
}

// What could not be stored once its page is left: with a way to send it again, unless the server would only
// say the same once more. `typed` is what somebody who may not store it any more can still take along.
export function sayLost(err, title, { again, typed = "" }) {
  if (err.status === 401) return;
  const isRefused = err.status >= 400 && err.status < 500 && err.status !== 429;
  if (err.told) toast(title, { type: "error", detail: typed });
  else toast(title, { type: "error", detail: err.message, error: err, action: isRefused ? null : { label: t("do.tryAgain"), onClick: again } });
}

// Brings a tile to life. `path` is where its things live in the API: GET lists them, POST with what
// `body(FormData)` returns makes one, DELETE below it takes one away. `form()` is the form, `fresh`
// what is shown once for one just made, `row` an <li data-id>, `empty` the line for none, and `what`
// the name for a screen reader. `only` picks what the tile lists out of what the API sends; `onPaint`
// runs after every drawing of the list, with everything. `since` is that of the page (follow() in store.js).
export function owned(tile, { signal, since, path, form, body, busy = t("doing.making"), fresh, row, empty, what, only = () => true, onPaint = () => {} }) {
  const $ = (sel) => tile.querySelector(sel);
  const [make, once, list, opener] = [$("[data-make]"), $("[data-fresh]"), $("[data-list]"), $("[data-new]")];
  let items = [];
  let isDrawn = false;
  let freshId = "";

  const paint = () => {
    const listed = items.filter(only);
    const draw = () => setNew(list, listed.length ? html`<ul>${listed.map(row)}</ul>` : html`<p class="t-sub list__none">${empty}</p>`);
    // what the tile opens with stands there, and after that one comes or goes
    if (isDrawn) flip(() => list.querySelectorAll("li"), draw, { inside: list });
    else draw();
    isDrawn = true;
    onPaint(items);
  };
  const load = async () => {
    try {
      await follow(
        path,
        (res) => {
          items = res.data || [];
          paint();
        },
        { signal, since },
      );
    } catch (err) {
      if (signal.aborted || err?.name === "AbortError") return;
      setHtml(list, html`${errorBox({ box: true })}<p><button type="button" class="btn" data-again>${icon("refresh-cw")}<span>${t("do.tryAgain")}</span></button></p>`);
      showErrorBox(list.querySelector(".oops"), err);
    }
  };

  const shut = () => {
    make.hidden = true;
    make.replaceChildren();
    opener.setAttribute("aria-expanded", "false");
    setHtml(opener, html`${icon("plus")}<span>${t("do.new")}</span>`);
  };
  const open = () => {
    setHtml(make, form());
    make.hidden = false;
    opener.setAttribute("aria-expanded", "true");
    setHtml(opener, html`${icon("x")}<span>${t("do.close")}</span>`);
    const f = make.querySelector("form");
    wireMaker(f, {
      signal,
      busy,
      send: async (fd) => api(path, { method: "POST", body: body(fd) }),
      onDone: async (made) => {
        shut();
        freshId = String(made.id);
        setHtml(once, fresh(made));
        once.hidden = false;
        once.querySelector("[data-copy]").focus();
        await load();
      },
    });
    f.querySelector("input").focus();
  };
  opener.addEventListener("click", () => (make.hidden ? open() : shut()), { signal });
  make.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape") return;
      shut();
      opener.focus();
    },
    { signal },
  );

  // Takes one away, and with it the secret still on screen that stopped working.
  const remove = async (id) => {
    await api(`${path}/${enc(id)}`, { method: "DELETE" });
    patch(path, (kept) => ({ ...kept, data: kept.data.filter((i) => String(i.id) !== id) }));
    if (id === freshId) {
      once.hidden = true;
      once.replaceChildren();
    }
    items = items.filter((i) => String(i.id) !== id);
    if (!signal.aborted) paint();
  };
  list.addEventListener(
    "click",
    async (e) => {
      if (e.target.closest("[data-again]")) {
        setHtml(list, bones(2));
        load();
        return;
      }
      const btn = e.target.closest("[data-drop]");
      if (!btn) return;
      const id = btn.closest("[data-id]").dataset.id;
      const item = items.find((i) => String(i.id) === id);
      if (!item || !sure(btn)) return;
      setBusy(btn, true);
      try {
        await remove(id);
        opener.focus({ preventScroll: true });
      } catch (err) {
        if (signal.aborted) return;
        setBusy(btn, false);
        toastError(err, t("owned.stillThere", { what: what(item) }));
      }
    },
    { signal },
  );

  return { load, paint, remove, items: () => items };
}
