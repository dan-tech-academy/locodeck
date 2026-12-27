// A project's settings: its name, its glossary, what AI knows about the app and each language, whether
// it fills new strings, what the memory gives and gets, what the checks are worth, API keys, webhooks,
// who works in it and what each may do, and the way out. Members of the owner's team see what they may
// change, read what they may not, and leave the project instead of deleting it.
import { api, projectPath, enc } from "../api.js";
import { language, listOf, rich, t } from "../i18n.js";
import { dropText, forgetProject, getMe, keepText, keptText, projectNeeds, renameProject, takenBack } from "../session.js";
import { follow, isKept, patch, read } from "../store.js";
import { live, send } from "../writes.js";
import { navigate } from "../router.js";
import { el, fmtDay, hostOf, html, nextId, renewHtml, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { enter, flip } from "../ui/motion.js";
import { langClass, langShape, personShape, wave } from "../ui/look.js";
import { openDialog } from "../ui/dialog.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, bones, chip, copyButton, errorBox, fieldError, pageBar, setBusy, showErrorBox, switchButton } from "../ui/widgets.js";
import { may, rightMarkup, rightSays, startingRight } from "../rights.js";
import { creatorLabel, isMemberProject, personLabel } from "../team.js";
import { checksTile, hasChecks, wireChecks } from "./check-settings.js";
import { SCOPES, ageLine, choices, createdCell, freshSecret, makerForm, owned, ownedTile, sayLost, scopeIcons, wireMaker } from "./owned.js";
import { giveRight, openRight } from "./right-control.js";
import { langName, languageName, notStored, openProject, sameAsTag } from "./shared.js";

const EVENTS = [
  "translation.updated",
  "key.created",
  "key.updated",
  "key.deleted",
  "key.restored",
  "bulk.completed",
  "import.completed",
  "translate.completed",
  "comment.created",
  "comment.resolved",
  "delivery.published",
].map((id) => ({
  id,
  tip: id,
  get label() {
    return t(`settings.event.${id}`);
  },
  // in the middle of a line
  get inside() {
    return t(`settings.heard.${id}`);
  },
}));

// What a webhook hears about, in the words of its form: "Text changes, key added", or "Every change".
export function heard(events) {
  const those = EVENTS.filter((e) => events.includes(e.id));
  if (those.length === EVENTS.length) return t("settings.everyChange");
  return listOf(those.map((e, i) => (i ? e.inside : e.label)), "unit");
}

// deliveries drawn in a webhook's row, and webhooks whose deliveries are read side by side
const BEATS = 12;
const AT_ONCE = 6;

// The body the form of an existing webhook sends: the URL only when the field differs from the one it
// loaded. A PATCH with another URL makes whoever sends it the webhook's creator, so saving only the
// events must not send a URL back, which may differ from the stored one when the list shown is older.
export function webhookPatch(hook, url, events) {
  return url === hook.url.trim() ? { events } : { url, events };
}

// ---------- API keys ----------

const code = (words) => html`<code class="inline">${words}</code>`;

const keyForm = () => {
  const id = nextId("key");
  return makerForm({
    fields: html`<div class="field field--block"><label for="${id}">${t("word.name")}</label><input id="${id}" name="name" placeholder="${t("settings.key.example")}" maxlength="100" autocomplete="off" /></div>`,
    end: choices("scope", t("settings.key.can"), SCOPES, ["read"]),
    submit: t("do.make"),
  });
};

const keyRow = (k) => html`<li data-id="${k.id}">
  <span class="shape s-cookie6 l-amber" aria-hidden="true">${icon("key")}</span>
  ${createdCell(k.name, k, "key", ageLine(k))}
  ${scopeIcons(k.scopes || [])}
  <button type="button" class="btn btn--text" data-drop aria-label="${t("settings.key.revoke", { name: k.name })}"><span data-word>${t("do.revoke")}</span></button>
</li>`;

function keysTile(ctx, slug) {
  return owned(ctx.root.querySelector('[data-owned="keys"]'), {
    signal: ctx.signal,
    path: projectPath(slug, "/api-keys"),
    form: keyForm,
    body: (fd) => {
      const scopes = fd.getAll("scope").map(String);
      if (!scopes.length) throw fieldError("scope", t("settings.key.needsScope"));
      return { name: String(fd.get("name") || "").trim() || "key", scopes: scopes.join(",") };
    },
    fresh: (k) => freshSecret(k.key, { label: t("settings.key.copy"), note: rich("settings.key.where", { code }) }),
    row: keyRow,
    empty: t("settings.key.none"),
    what: (k) => k.name,
  });
}

// ---------- webhooks ----------

// The address without what every address has: "example.com/hooks/app".
function shortUrl(url) {
  try {
    const u = new URL(url);
    return u.host + (u.pathname === "/" ? "" : u.pathname) + u.search;
  } catch {
    return String(url || "");
  }
}

// The API calls a test `ok` once the server answers at all; here only a 2xx answer counts.
const arrived = (d) => d.status >= 200 && d.status < 300 && !d.error;

function hookForm(hook = null) {
  const id = nextId("hook");
  return makerForm({
    fields: html`<div class="field field--block"><label for="${id}">${t("settings.hook.to")}</label><input id="${id}" name="url" type="url" inputmode="url" placeholder="https://example.com/hook" value="${hook?.url || ""}" maxlength="1000" autocomplete="off" spellcheck="false" autocapitalize="off" /></div>`,
    end: choices("event", t("settings.hook.when"), EVENTS, hook ? hook.events || [] : ["translation.updated"]),
    submit: t(hook ? "do.save" : "do.add"),
    cancel: hook ? t("do.cancel") : "",
  });
}

function hookBody(fd) {
  const url = String(fd.get("url") || "").trim();
  const events = fd.getAll("event").map(String);
  if (!/^https?:\/\//i.test(url)) throw fieldError("url", t("settings.hook.https"));
  if (!events.length) throw fieldError("event", t("settings.hook.needsEvent"));
  return { url, events };
}

// The last deliveries, oldest first: tall and green for one that arrived, small and orange for one
// that did not. All of them are one press away.
function beats(log) {
  if (!log) return html`<span class="beats"></span>`;
  if (!log.length) return html`<span class="t-label">${t("settings.hook.nothing")}</span>`;
  const last = log.slice(0, BEATS).reverse();
  return html`<span class="beats" role="img" aria-label="${t("settings.hook.lately", { n: last.filter(arrived).length, all: last.length })}">${last.map((d) => html`<i class="${arrived(d) ? "is-good" : "is-bad"}"></i>`)}</span>`;
}

const hookRow = (w, log) => {
  const host = hostOf(w.url);
  return html`<li class="hook" data-id="${w.id}">
    ${switchButton({ checked: w.active, label: t("settings.hook.sendTo", { host }), attrs: "data-flip" })}
    <span class="hook__main">${createdCell(html`<button type="button" class="hook__open" data-log data-tip="${w.url}" aria-label="${t("settings.hook.logOf", { url: shortUrl(w.url) })}">${shortUrl(w.url)}</button>`, w, "webhook", t("settings.hook.since", { events: heard(w.events || []), day: fmtDay(w.created_at) }))}<span data-beats>${beats(log)}</span></span>
    <button type="button" class="btn" data-test>${icon("send")}<span>${t("settings.hook.test")}</span></button>
    <button type="button" class="btn btn--text btn--icon" data-more aria-haspopup="menu" aria-expanded="false" aria-label="${t("do.moreFor", { name: shortUrl(w.url) })}">${icon("more-horizontal")}</button>
  </li>`;
};

function hooksTile(ctx, slug) {
  const { signal } = ctx;
  const path = projectPath(slug, "/webhooks");
  const tile = ctx.root.querySelector('[data-owned="hooks"]');
  const logPath = (id) => `${path}/${enc(id)}/deliveries`;
  // the last deliveries of each webhook, newest first, by its id
  const logs = new Map();
  // the switch of each, by its id, once it was pressed
  const flips = new Map();
  const isOn = (w) => flips.get(w.id)?.value ?? w.active;

  const list = owned(tile, {
    signal,
    path,
    form: hookForm,
    body: hookBody,
    busy: t("doing.adding"),
    fresh: (w) => freshSecret(w.secret, { label: t("settings.hook.copySecret"), note: rich("settings.hook.secret", { code }) }),
    row: (w) => hookRow({ ...w, active: isOn(w) }, logs.get(w.id)),
    empty: t("settings.hook.none"),
    what: (w) => hostOf(w.url),
    onPaint: (items) => {
      for (const w of items) flips.get(w.id)?.renew(w.active);
      readLogs(items.filter((w) => !logs.has(w.id)));
    },
  });
  const rowOf = (id) => tile.querySelector(`li[data-id="${CSS.escape(id)}"]`);
  const takeLog = (w, { data }) => {
    logs.set(w.id, data || []);
    const slot = rowOf(w.id)?.querySelector("[data-beats]");
    if (slot) setHtml(slot, beats(logs.get(w.id)));
  };
  const readLog = async (w, { fresh = false } = {}) => takeLog(w, await read(logPath(w.id), { signal, fresh }));
  async function readLogs(hooks) {
    for (let i = 0; i < hooks.length && !signal.aborted; i += AT_ONCE) {
      // a row whose deliveries cannot be read just shows none
      await Promise.all(hooks.slice(i, i + AT_ONCE).map((w) => readLog(w).catch(() => {})));
    }
  }

  const test = async (w) => {
    const r = await api(`${path}/${enc(w.id)}/test`, { method: "POST" });
    await readLog(w, { fresh: true }).catch(() => {});
    return r;
  };

  const logRow = (d) => html`<li>${chip(d.status ? String(d.status) : t("settings.hook.failed"), arrived(d) ? "good" : "bad", { icon: arrived(d) ? "check" : "alert-triangle" })}<span class="grow"><b class="mono">${d.event}</b><span class="t-label">${timeAgo(d.created_at)}${d.error ? `, ${d.error}` : ""}</span></span></li>`;
  const openLog = async (w) => {
    const paint = (d, log) => setHtml(d.body, log.length ? html`<ul class="log">${log.map(logRow)}</ul>` : html`<p class="t-sub">${t("settings.hook.nothingYet")}</p>`);
    const d = openDialog({
      title: t("settings.hook.log"),
      description: w.url,
      size: "lg",
      submitLabel: t("settings.hook.sendTest"),
      submitBusyLabel: t("doing.sending"),
      cancelLabel: t("do.close"),
      body: bones(3),
      onSubmit: async () => {
        await test(w);
        if (!d.signal.aborted) paint(d, logs.get(w.id) || []);
        return false;
      },
    });
    try {
      await follow(logPath(w.id), (log) => {
        takeLog(w, log);
        paint(d, logs.get(w.id));
      }, { signal: d.signal });
    } catch (err) {
      if (d.signal.aborted) return;
      d.body.replaceChildren();
      d.setError(err);
    }
  };

  // The form takes the row's place, so what is being changed is what is on screen. `typed` is what was sent
  // before and could not be stored, which says why.
  const edit = (w, typed = null, wrong = null) => {
    const row = rowOf(w.id);
    if (!row || "held" in row.dataset) return;
    row.dataset.held = "";
    row.classList.add("is-open");
    setHtml(row, hookForm(typed ?? w));
    const form = row.querySelector("form");
    const back = () => {
      delete row.dataset.held;
      list.paint();
      rowOf(w.id)?.querySelector("[data-more]").focus({ preventScroll: true });
    };
    if (wrong) showErrorBox(form.querySelector(".oops"), wrong);
    else form.querySelector("input").focus();
    form.querySelector("[data-cancel]").addEventListener("click", back);
    form.addEventListener("keydown", (e) => e.key === "Escape" && back());
    wireMaker(form, {
      signal,
      send: async (fd) => hookBody(fd),
      onDone: (now) => {
        back();
        store(w, now);
      },
    });
  };
  const store = async (w, { url, events }) => {
    const sent = send(["hook", w.id], () => api(`${path}/${enc(w.id)}`, { method: "PATCH", body: webhookPatch(w, url, events) }));
    patch(path, ({ data }) => void Object.assign(data.find((x) => x.id === w.id) ?? {}, { url, events }), sent);
    list.load();
    try {
      await sent;
      // whoever changes the address makes it theirs
      if (!signal.aborted) await list.load({ fresh: true });
    } catch (err) {
      if (ctx.isLeft) return sayLost(err, t("oops.change"), { again: () => store(w, { url, events }).then(() => takenBack(slug)), typed: url });
      await list.load();
      edit(w, { ...w, url, events }, err);
    }
  };
  const flipOf = (w) => {
    if (!flips.has(w.id)) {
      flips.set(w.id, live({
        value: w.active,
        show: (on) => rowOf(w.id)?.querySelector("[data-flip]")?.setAttribute("aria-checked", String(on)),
        save: (active) => {
          const sent = api(`${path}/${enc(w.id)}`, { method: "PATCH", body: { active } });
          patch(path, ({ data }) => void Object.assign(data.find((x) => x.id === w.id) ?? {}, { active }), sent);
          return sent;
        },
        failed: (err) => notStored(err, t("oops.change"), signal),
      }));
    }
    return flips.get(w.id);
  };

  tile.addEventListener(
    "click",
    async (e) => {
      const btn = e.target.closest("[data-flip], [data-test], [data-more], [data-log]");
      const w = btn && list.items().find((h) => String(h.id) === btn.closest("[data-id]")?.dataset.id);
      if (!w) return;
      if (btn.matches("[data-log]")) openLog(w);
      else if (btn.matches("[data-flip]")) {
        const it = flipOf(w);
        it.set(!it.value);
      } else if (btn.matches("[data-test]")) {
        setBusy(btn, true);
        try {
          const r = await test(w);
          if (signal.aborted) return;
          const answered = t("settings.hook.answered", { host: hostOf(w.url), status: String(r.status) });
          if (arrived(r)) toast(t("settings.hook.arrived"), { detail: answered });
          else toast(t("settings.hook.notArrived"), { type: "error", detail: r.error || answered });
        } catch (err) {
          if (!signal.aborted) toastError(err, t("settings.hook.notArrived"));
        } finally {
          setBusy(btn, false);
        }
      } else {
        openMenu(btn, {
          align: "end",
          label: t("do.moreFor", { name: hostOf(w.url) }),
          items: [
            { label: t("settings.hook.log"), icon: "history", onSelect: () => openLog(w) },
            { label: t("do.edit"), icon: "pencil", onSelect: () => edit(w) },
            {
              label: t("do.delete"),
              icon: "trash",
              danger: true,
              ask: t("sure.ask"),
              onSelect: () => list.remove(String(w.id)).catch((err) => notStored(err, t("oops.delete"), signal)),
            },
          ],
        });
      }
    },
    { signal },
  );
  return {
    ...list,
    /** The webhooks and their deliveries as they are kept now. */
    renew: async () => {
      await Promise.all([...logs.keys()].filter((id) => isKept(logPath(id))).map(async (id) => logs.set(id, (await read(logPath(id))).data || [])));
      await list.load();
    },
  };
}

// ---------- people ----------

// A face with what this person may do here. For the owner it opens the control; someone of the team who is
// not in the project is pale there, and can be let in.
function mate(p, { you, opens }) {
  const name = personLabel(p);
  const inside = p.inside !== false;
  const can = p.role === "owner" ? html`<small>${t("team.owner")}</small>` : p.suspended ? html`<small>${t("settings.people.noSeat")}</small>` : inside ? rightMarkup(p) : html`<small>${t("settings.people.out")}</small>`;
  const face = html`${personShape({ id: p.user_id, name: p.name, email: p.email })}<span class="truncate">${you ? t("word.you") : name}</span>${can}`;
  return opens && p.role !== "owner"
    ? html`<button type="button" class="mate${inside ? "" : " is-out"}" data-id="${p.user_id}" data-person="${p.user_id}" aria-haspopup="dialog" aria-label="${name}: ${inside ? rightSays(p) : t("settings.people.notIn")}" data-tip="${p.email || name}">${face}</button>`
    : html`<span class="mate" data-id="${p.user_id}">${face}</span>`;
}

// ---------- the page ----------

const nameTile = (project, id, isOwner) =>
  isOwner
    ? html`<form class="tile set__name" data-name novalidate><label class="t-title" for="${id}">${t("word.name")}</label><input class="t-display" id="${id}" name="name" value="${project.name}" maxlength="200" autocomplete="off" /><button type="submit" class="btn btn--primary" hidden><span>${t("do.save")}</span></button></form>`
    : html`<section class="tile set__name"><h2 class="t-title">${t("word.name")}</h2><p class="t-display">${project.name}</p></section>`;

const glossaryTile = (slug) =>
  html`<a class="tile tile--lang l-violet set__words" href="#/p/${enc(slug)}/glossary"><h2 class="t-head">${t("word.glossary")}</h2><p class="t-display num" data-words></p></a>`;

export const wordCount = (n) => rich("settings.words", { n, small: (words) => html`<small>${words}</small>` });

const aboutTile = (project, id) =>
  html`<form class="tile set__about" data-about novalidate><label class="t-head" for="${id}">${t("settings.about.title")}</label><textarea id="${id}" name="about" rows="3" maxlength="500" placeholder="${t("settings.about.example")}" aria-describedby="${id}-why">${project.about}</textarea><div class="set__save"><p class="t-label" id="${id}-why">${t("settings.about.why")}</p><button type="submit" class="btn btn--primary" hidden><span>${t("do.save")}</span></button></div></form>`;

// for whoever may not change it, and only when there is something to read
const aboutRead = (project) => (project.about ? html`<section class="tile set__about"><h2 class="t-head">${t("settings.about.title")}</h2><p class="set__said">${project.about}</p></section>` : "");

const autoTile = (on) =>
  html`<section class="tile tile--lang set__auto ${on ? "l-mint" : "l-off"}" data-auto>${wave(on ? 100 : 0, "xl")}<h2 class="t-head">${t("settings.auto")}</h2><div class="row">${switchButton({ checked: on, label: t("settings.auto"), size: "xl", cls: "switch--lang" })}<b class="t-title" data-word>${t(on ? "word.on" : "word.off")}</b></div></section>`;

// ---------- a note for each language ----------

// languages that have a field each; of more only those with a note, and the others are in a menu
const NOTES = 6;

// The languages that can have one. A server from before the notes says nothing of them.
const notable = (project) => project.languages.filter((l) => !l.is_base && typeof l.note === "string");

const noteField = (l) => {
  const id = nextId("note");
  return html`<form class="note ${langClass(l.tag)}" data-note="${l.tag}" novalidate>${langShape(l.tag)}<label for="${id}">${langName(l)}</label><textarea id="${id}" name="note" rows="1" maxlength="500" placeholder="${t("settings.notes.example")}" lang="${language()}" dir="auto">${l.note}</textarea><button type="submit" class="btn btn--lang btn--sm" hidden><span>${t("do.save")}</span></button></form>`;
};

const notesTile = (project) => {
  const all = notable(project);
  const shown = all.length > NOTES ? all.filter((l) => l.note) : all;
  return html`<section class="tile set__notes" data-notes><div class="set__head"><h2 class="t-head">${t("settings.notes.title")}</h2>${all.length > shown.length ? html`<button type="button" class="btn btn--lg" data-more-notes aria-haspopup="menu" aria-expanded="false">${icon("plus")}<span>${t("do.add")}</span></button>` : ""}</div><div class="notes">${shown.map(noteField)}</div><p class="t-label">${t("settings.notes.why")}</p></section>`;
};

const notesRead = (project) => {
  const noted = notable(project).filter((l) => l.note);
  return noted.length ? html`<section class="tile set__notes"><h2 class="t-head">${t("settings.notes.title")}</h2><dl class="notes">${noted.map((l) => html`<div class="note ${langClass(l.tag)}">${langShape(l.tag)}<dt>${langName(l)}</dt><dd dir="auto">${l.note}</dd></div>`)}</dl></section>` : "";
};

// ---------- the memory ----------

const memoryTile = (project, isOwner) =>
  html`<section class="tile tile--lang l-amber set__memory" data-memory><div class="set__head"><h2 class="t-head">${t("shell.memory")}</h2>${isOwner ? html`<a class="btn btn--lang btn--icon btn--lg" href="#/memory" aria-label="${t("settings.memory.open")}" data-tip="${t("do.open")}">${icon("library")}</a>` : ""}</div>
    <div class="set__flips">${[
      ["memory_fill", t("settings.memory.fills")],
      ["shares_memory", t("settings.memory.gives")],
    ].map(([field, label]) => html`<div class="set__flip"><b>${label}</b>${switchButton({ checked: project[field], label, cls: "switch--lang", attrs: `data-field="${field}"` })}</div>`)}</div></section>`;

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = async ({ params: { slug } }) => {
  // what somebody may see here stands in the list of their projects, so all of it is asked for at once
  const mine = (await read("/v1/projects")).data.find((p) => p.slug === slug);
  if (!mine) return projectNeeds(slug);
  const [edits, manages] = [may(mine, "edit"), may(mine, "manage")];
  const hooks = projectPath(slug, "/webhooks");
  const logs = manages && isKept(hooks) ? (await read(hooks)).data.map((w) => `${hooks}/${enc(w.id)}/deliveries`).filter(isKept) : [];
  return [
    ...projectNeeds(slug, "/glossary", ...(edits ? ["/api-keys"] : []), ...(manages ? ["/webhooks"] : []), "/members"),
    ...(isMemberProject(mine) ? [] : ["/v1/team"]),
    ...logs,
  ];
};

// What the page has to be drawn anew for: another right, other languages, or a text that is only there to read.
const shapeOf = (project) =>
  JSON.stringify([
    project.role,
    project.access.permission,
    project.languages.map((l) => [l.tag, l.name, l.is_base]),
    isMemberProject(project) && project.name,
    may(project.access, "manage") || [project.about, project.languages.map((l) => l.note)],
  ]);

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle(t("shell.settings"));
  setHtml(ctx.root, html`${pageBar({ title: t("shell.settings") })}<div class="set" aria-busy="true"><div class="tile bone set__name"></div><div class="tile bone set__words"></div><div class="tile bone set__about"></div><div class="tile bone set__auto"></div></div>`);

  const [loaded, me] = await Promise.all([openProject(ctx), getMe().catch(() => null)]);
  if (!loaded || ctx.signal.aborted) return;
  let [project] = loaded;
  // only the owner renames and deletes it and says who works in it; the API gives members no email
  const isOwner = !isMemberProject(project);
  const manages = may(project.access, "manage");
  const edits = may(project.access, "edit");
  const ownerName = personLabel(project.owner);
  const { signal } = ctx;
  const nameId = nextId("name");
  ctx.setTitle(t("shell.settings"), project.name);

  setHtml(
    ctx.root,
    html`${pageBar({ title: t("shell.settings"), before: isOwner ? "" : chip(t("settings.ownedBy", { owner: ownerName }), "big"), actions: html`<span class="chip chip--big mono">${project.slug}${copyButton(project.slug, { label: t("settings.copyId"), size: "sm" })}</span>` })}
    <div class="set">
      ${nameTile(project, nameId, isOwner)}
      ${glossaryTile(slug)}
      ${manages ? html`${aboutTile(project, nextId("about"))}${autoTile(project.auto_mt)}` : aboutRead(project)}
      ${!manages ? notesRead(project) : notable(project).length ? notesTile(project) : ""}
      ${manages && project.memory_fill !== undefined ? memoryTile(project, isOwner) : ""}
      ${manages && hasChecks(project) ? checksTile(project) : ""}
      ${edits ? ownedTile({ id: "keys", title: t("plan.apiKeysAll") }) : ""}
      ${manages ? ownedTile({ id: "hooks", title: t("settings.hooks") }) : ""}
      <section class="tile tile--lang l-coral set__people"><h2 class="t-head">${t("settings.people.title")}</h2><div class="crew" data-crew>${bones(1)}</div>${isOwner ? html`<a class="btn btn--lang btn--lg" href="#/team?project=${enc(slug)}">${icon("user-plus")}<span>${t("do.invite")}</span></a>` : ""}</section>
      <section class="set__end" data-end></section>
    </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);

  // ---------- name, and what the app is ----------

  // A field with a Save of its own, which is there only while something changed. Escape takes back what was typed.
  // What is saved goes to the server behind the page; what could not be stored stays in the field, and Save comes
  // back. With `leaves`, what was typed is also saved when the page is left, as an open string is. `of()` is what
  // it belongs to, the project or one of its languages, which stands under `path`, and `show` puts a text that is
  // on its way wherever else it stands.
  const fields = [];
  const savedField = (form, { name, of = () => project, path = projectPath(slug), needed = false, leaves = false, show, failed }) => {
    const input = form.elements[name];
    const save = form.querySelector("button");
    const place = [me?.id, slug, path, name];
    // a text field writes every line break as \n
    const stored = () => (of()?.[name] || "").replace(/\r\n?/g, "\n");
    // the text that is under way, and the one the field had from the server
    let sent = null;
    let taken = stored();
    // the one that was refused last: only a press sends it once more, since nobody sees here what was stored meanwhile
    let lost = null;
    // What was refused is there again on each visit, also after the tab was loaded anew, until it or a later one is
    // stored or somebody takes it back. `at` is when it was typed or sent.
    let isRefused = false;
    const keepRefused = () => {
      const now = input.value.trim();
      if (now === stored() || (needed && !now)) dropText(place);
      else keepText(place, { text: now, over: stored(), at: Date.now() });
    };
    const isLaterKept = ({ text, at }) => {
      const kept = keptText(place);
      return kept?.at > at && kept.text !== text;
    };
    const check = () => {
      const now = input.value.trim();
      const isFocused = document.activeElement === save;
      save.hidden = now === (sent ? sent.text : stored()) || (needed && !now);
      if (save.hidden && isFocused) input.focus({ preventScroll: true });
    };
    const put = async (text) => {
      const mine = { text, at: Date.now() };
      sent = mine;
      check();
      const answer = send([path, name], () => api(path, { method: "PATCH", body: { [name]: text } }));
      show(text, answer);
      try {
        await answer;
        Object.assign(of() ?? {}, { [name]: text });
        if (sent === mine) sent = null;
        isRefused = isLaterKept(mine);
        if (!isRefused) dropText(place);
        if (signal.aborted) return;
        input.defaultValue = taken = text;
        lost = null;
        check();
        announce(t("word.saved"));
      } catch (err) {
        if (sent === mine) sent = null;
        isRefused = true;
        lost = text;
        if (!signal.aborted) {
          keepRefused();
          check();
        } else if (!isLaterKept(mine)) keepText(place, { text, over: stored(), at: mine.at });
        notStored(err, failed, signal);
      }
    };
    const keep = () => {
      const now = input.value.trim();
      if (leaves && now !== lost && now !== (sent ? sent.text : stored())) put(now);
    };
    signal.addEventListener("abort", keep, { once: true });
    input.addEventListener(
      "input",
      () => {
        if (isRefused) keepRefused();
        check();
      },
      { signal },
    );
    input.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) form.requestSubmit();
        if (e.key !== "Escape") return;
        input.value = stored();
        dropText(place);
        // the same words are a new text when they are typed again
        lost = null;
        isRefused = false;
        check();
      },
      { signal },
    );
    form.addEventListener(
      "submit",
      (e) => {
        e.preventDefault();
        if (!save.hidden) put(input.value.trim());
      },
      { signal },
    );
    // what was typed on a visit before and could not be stored
    const left = keptText(place);
    if (left?.text === stored()) dropText(place);
    else if (left) {
      input.value = lost = left.text;
      // so that the page knows it as a text that somebody typed
      input.dispatchEvent(new Event("input", { bubbles: true }));
      isRefused = true;
    }
    fields.push(() => {
      if (sent) return;
      if (input.value.trim() === taken) input.value = stored();
      input.defaultValue = taken = stored();
      check();
    });
  };
  const inProject = (change) => (text, sent) => patch(projectPath(slug), (kept) => void change(kept, text), sent);
  if (isOwner) {
    savedField($("[data-name]"), {
      name: "name",
      needed: true,
      failed: t("oops.rename"),
      show: (name, sent) => {
        renameProject(slug, name, sent);
        const titled = (now) => signal.aborted || ctx.setTitle(t("shell.settings"), now);
        titled(name);
        sent.catch(() => titled(project.name));
      },
    });
  }
  if (manages) savedField($("[data-about]"), { name: "about", leaves: true, show: inProject((kept, about) => (kept.about = about)), failed: t("oops.save") });

  const notes = $("[data-notes]");
  const notePath = (tag) => projectPath(slug, `/languages/${enc(tag)}`);
  const addNote = (l) => {
    const form = el(noteField(l));
    notes.querySelector(".notes").append(form);
    wireNote(form);
    const more = notes.querySelector("[data-more-notes]");
    if (more) more.hidden = notes.querySelectorAll("[data-note]").length === notable(project).length;
    return form;
  };
  const wireNote = (form) => {
    const tag = form.dataset.note;
    const find = (languages) => languages.find((l) => l.tag === tag);
    savedField(form, {
      name: "note",
      of: () => find(project.languages),
      path: notePath(tag),
      leaves: true,
      show: inProject((kept, note) => Object.assign(find(kept.languages) ?? {}, { note })),
      failed: t("settings.notes.notSaved", { language: languageName(tag) }),
    });
  };
  for (const form of ctx.root.querySelectorAll("form[data-note]")) wireNote(form);
  // one that was refused has a field too when its language has no other note
  if (notes) for (const l of notable(project)) if (keptText([me?.id, slug, notePath(l.tag), "note"]) && !notes.querySelector(`[data-note="${CSS.escape(l.tag)}"]`)) addNote(l);
  notes?.querySelector("[data-more-notes]")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    const there = new Set([...notes.querySelectorAll("[data-note]")].map((form) => form.dataset.note));
    openMenu(btn, {
      align: "end",
      label: t("word.languages"),
      search: true,
      searchPlaceholder: t("languages.find"),
      items: notable(project)
        .filter((l) => !there.has(l.tag))
        .map((l) => {
          const here = languageName(l.tag);
          return {
            label: langName(l),
            description: sameAsTag(here, langName(l)) ? "" : here,
            keywords: `${languageName(l.tag, "en")} ${l.tag}`,
            lead: langShape(l.tag),
            onSelect: () => {
              const form = addNote(l);
              enter(form);
              // the menu gives the focus back to its button first
              setTimeout(() => form.elements.note.focus());
            },
          };
        }),
    });
  });

  // ---------- glossary ----------

  // the tile leads there even when they could not be counted
  const countWords = async () => {
    const res = await read(projectPath(slug, "/glossary"), { signal }).catch(() => null);
    if (res && !signal.aborted) setHtml($("[data-words]"), wordCount(res.data.length));
  };

  // ---------- what is on or off ----------

  // Something of the project that is on or off, which is stored as soon as it is pressed.
  const flips = new Map();
  const flag = (name, show) => {
    const it = live({
      value: project[name],
      show,
      save: (on) => {
        const sent = api(projectPath(slug), { method: "PATCH", body: { [name]: on } });
        patch(projectPath(slug), (kept) => void (kept[name] = on), sent);
        return sent;
      },
      failed: (err) => notStored(err, t("oops.change"), signal),
    });
    flips.set(name, it);
    return () => it.set(!it.value);
  };

  const auto = $("[data-auto]");
  const paintAuto = (on) => {
    auto.classList.toggle("l-mint", on);
    auto.classList.toggle("l-off", !on);
    auto.querySelector(".wave").style.setProperty("--level", on ? 100 : 0);
    auto.querySelector(".switch").setAttribute("aria-checked", String(on));
    auto.querySelector("[data-word]").textContent = t(on ? "word.on" : "word.off");
  };
  if (auto) auto.querySelector(".switch").addEventListener("click", flag("auto_mt", paintAuto), { signal });
  for (const btn of ctx.root.querySelectorAll("[data-memory] [data-field]")) {
    btn.addEventListener("click", flag(btn.dataset.field, (on) => btn.setAttribute("aria-checked", String(on))), { signal });
  }

  const checks = $("[data-checks]");
  const levels = checks ? wireChecks(checks, { project, signal }) : null;

  // ---------- keys, webhooks ----------

  const keys = edits ? keysTile(ctx, slug) : null;
  const hooks = manages ? hooksTile(ctx, slug) : null;

  // ---------- people ----------

  // Everybody sees who works here and what each may do. The owner sees the whole team, those outside this
  // project too, and changes that with a press on a face, or takes them out: the keys and webhooks they
  // made here stop with them. Someone taken out of their last project stays on the team.
  const crew = $("[data-crew]");
  let people = [];
  const loadPeople = async ({ fresh = false } = {}) => {
    try {
      const [members, team] = await Promise.all([
        read(projectPath(slug, "/members"), { signal, fresh }),
        isOwner ? read("/v1/team", { signal, fresh }) : null,
      ]);
      if (signal.aborted) return;
      const isHere = people.length > 0;
      const inside = new Map(members.data.map((m) => [m.user_id, m]));
      people = team ? [...members.data.filter((m) => m.role === "owner"), ...team.members.map((m) => ({ ...m, ...inside.get(m.user_id), role: "member", inside: inside.has(m.user_id) }))] : members.data;
      const faces = html`${people.map((p) => mate(p, { you: p.user_id === me?.id, opens: isOwner }))}`;
      if (isHere) flip(() => crew.children, () => renewHtml(crew, faces), { fresh: "pop", gone: "shrink" });
      else setHtml(crew, faces);
    } catch (err) {
      if (signal.aborted || err?.name === "AbortError") return;
      people = [];
      setHtml(crew, errorBox({ box: true }));
      showErrorBox(crew.querySelector(".oops"), err);
    }
  };
  const openPerson = (p) => {
    const name = personLabel(p);
    const store = async (access, done) => {
      const sent = giveRight(p, project, access);
      loadPeople();
      try {
        await sent;
      } catch (err) {
        if (!signal.aborted) loadPeople();
        return notStored(err, t("oops.change"), signal);
      }
      done();
      if (signal.aborted) return;
      loadPeople({ fresh: true });
      // their keys and webhooks stop or start working with them
      keys.load({ fresh: true });
      hooks.load({ fresh: true });
    };
    openRight({
      who: name,
      project,
      access: p.inside ? p : startingRight(p.projects),
      saveLabel: t(p.inside ? "do.save" : "do.add"),
      onSave: (access) => store(access, () => announce(`${name}: ${rightSays(access)}`)),
      onOut: p.inside ? () => store(null, () => toast(t("settings.people.gone", { name }), { type: "info", detail: t("settings.people.goneText") })) : null,
    });
  };
  crew.addEventListener("click", (e) => {
    const p = people.find((x) => x.user_id === e.target.closest("[data-person]")?.dataset.person);
    if (p) openPerson(p);
  }, { signal });

  // ---------- the way out ----------

  const end = $("[data-end]");
  const [endWord, endIcon] = isOwner ? [t("settings.delete"), "trash"] : [t("settings.leave"), "log-out"];
  const shutEnd = (focus = true) => {
    setHtml(end, html`<button type="button" class="btn btn--bad btn--lg" data-open>${icon(endIcon)}<span>${endWord}</span></button>`);
    if (focus) end.querySelector("button").focus({ preventScroll: true });
  };
  const deleteForm = () => {
    const id = nextId("gone");
    return html`<form class="set__out in" novalidate>
      <div class="field field--block"><label for="${id}">${t("settings.deleteAsk", { slug, n: project.key_count, languages: project.languages.length })}</label><input class="mono" id="${id}" name="typed" autocomplete="off" spellcheck="false" autocapitalize="off" /></div>
      <button type="submit" class="btn btn--danger btn--lg" disabled><span>${t("do.delete")}</span></button><button type="button" class="btn btn--text btn--lg" data-keep>${t("do.keep")}</button>
      ${errorBox({ box: true })}
    </form>`;
  };
  // What stops with someone who leaves: the keys and webhooks they made, and their seat when this is
  // the last project they have from its owner.
  const leaveForm = async () => {
    // someone whose right was lowered can still have a key, which this page does not show them
    const [{ data: projects }, itsKeys] = await Promise.all([read("/v1/projects", { signal }), keys ? keys.items() : read(projectPath(slug, "/api-keys"), { signal }).then((r) => r.data)]);
    const mine = (items) => items.filter((i) => creatorLabel(i) && i.created_by.id === me?.id).length;
    const [myKeys, myHooks] = [mine(itsKeys), hooks ? mine(hooks.items()) : 0];
    const ownerId = projects.find((p) => p.slug === slug)?.owner?.id;
    const last = projects.filter((p) => p.owner?.id === ownerId).length === 1;
    return html`<form class="set__out in" novalidate>
      <div class="chips">${myKeys ? chip(t("settings.keysStop", { n: myKeys }), "warn", { icon: "key" }) : ""}${myHooks ? chip(t("settings.hooksStop", { n: myHooks }), "warn", { icon: "webhook" }) : ""}${last ? chip(t("settings.leaveTeam", { owner: ownerName }), "warn", { icon: "users" }) : ""}${chip(t("settings.wordsStay"), "", { icon: "check" })}</div>
      <button type="submit" class="btn btn--danger btn--lg"><span>${t("do.leave")}</span></button><button type="button" class="btn btn--text btn--lg" data-keep>${t("settings.stay")}</button>
      ${errorBox({ box: true })}
    </form>`;
  };
  const openEnd = async () => {
    setHtml(end, isOwner ? deleteForm() : await leaveForm());
    const form = end.querySelector("form");
    const submit = form.querySelector('[type="submit"]');
    const typed = form.elements.typed;
    typed?.addEventListener("input", () => {
      submit.disabled = typed.value.trim() !== slug;
    });
    (typed || form.querySelector("[data-keep]")).focus();
    form.querySelector("[data-keep]").addEventListener("click", () => shutEnd());
    form.addEventListener("keydown", (e) => e.key === "Escape" && !submit.dataset.busy && shutEnd());
    wireMaker(form, {
      signal,
      busy: t(isOwner ? "doing.deleting" : "doing.leaving"),
      send: async () => {
        if (isOwner) await api(projectPath(slug), { method: "DELETE" });
        else await api(projectPath(slug, `/members/${enc((await getMe()).id)}`), { method: "DELETE" });
      },
      onDone: () => {
        forgetProject(slug);
        toast(t(isOwner ? "settings.deleted" : "projects.left", { name: project.name }), { type: "info" });
        navigate("#/projects");
      },
    });
  };
  end.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-open]");
    if (!btn) return;
    setBusy(btn, true);
    openEnd().catch((err) => {
      if (signal.aborted) return;
      shutEnd();
      toastError(err);
    });
  }, { signal });
  shutEnd(false);

  // a link from the page of the checks leads to theirs, and what loads above them must not push them away
  if (ctx.query.get("at") === "checks" && checks) {
    checks.scrollIntoView();
    checks.focus({ preventScroll: true });
  }

  // What the server says now goes into what is there; a text that is being typed stays.
  ctx.renew = async () => {
    const now = await openProject(ctx);
    if (!now) return;
    if (shapeOf(now[0]) !== shapeOf(project)) return false;
    [project] = now;
    ctx.setTitle(t("shell.settings"), project.name);
    for (const renewField of fields) renewField();
    for (const [name, it] of flips) it.renew(project[name]);
    levels?.renew(project);
    await Promise.all([countWords(), keys?.load(), hooks?.renew(), loadPeople()]);
  };

  await Promise.all([countWords(), keys?.load(), hooks?.load(), loadPeople()]);
}
