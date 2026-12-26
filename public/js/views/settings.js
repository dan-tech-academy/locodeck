// A project's settings: its name, its glossary, what AI knows about the app and each language, whether
// it fills new strings, what the memory gives and gets, what the checks are worth, API keys, webhooks,
// who works in it and what each may do, and the way out. Members of the owner's team see what they may
// change, read what they may not, and leave the project instead of deleting it.
import { api, isRefused, projectPath, enc } from "../api.js";
import { language, listOf, rich, t } from "../i18n.js";
import { forgetProject, getMe, invalidateProject, invalidateProjects, listProjects, projectNeeds } from "../session.js";
import { navigate } from "../router.js";
import { el, fmtDay, hostOf, html, nextId, setHtml, timeAgo } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, personShape, wave } from "../ui/look.js";
import { openDialog } from "../ui/dialog.js";
import { openMenu } from "../ui/menu.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, bones, chip, copyButton, errorBox, fieldError, pageBar, setBusy, showErrorBox, switchButton } from "../ui/widgets.js";
import { may, rightMarkup, rightSays, startingRight } from "../rights.js";
import { creatorLabel, isMemberProject, personLabel } from "../team.js";
import { checksTile, hasChecks, wireChecks } from "./check-settings.js";
import { SCOPES, ageLine, choices, createdCell, freshSecret, makerForm, owned, ownedTile, scopeIcons, wireMaker } from "./owned.js";
import { openRight, storeRight } from "./right-control.js";
import { langName, languageName, openProject, sameAsTag } from "./shared.js";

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
  // the last deliveries of each webhook, newest first, by its id
  const logs = new Map();

  const list = owned(tile, {
    signal,
    path,
    form: hookForm,
    body: hookBody,
    busy: t("doing.adding"),
    fresh: (w) => freshSecret(w.secret, { label: t("settings.hook.copySecret"), note: rich("settings.hook.secret", { code }) }),
    row: (w) => hookRow(w, logs.get(w.id)),
    empty: t("settings.hook.none"),
    what: (w) => hostOf(w.url),
    onPaint: (items) => readLogs(items.filter((w) => !logs.has(w.id))),
  });
  const rowOf = (id) => tile.querySelector(`li[data-id="${CSS.escape(id)}"]`);
  const readLog = async (w) => {
    const res = await api(`${path}/${enc(w.id)}/deliveries`, { signal });
    logs.set(w.id, res.data || []);
    const slot = rowOf(w.id)?.querySelector("[data-beats]");
    if (slot) setHtml(slot, beats(logs.get(w.id)));
    return logs.get(w.id);
  };
  async function readLogs(hooks) {
    for (let i = 0; i < hooks.length && !signal.aborted; i += AT_ONCE) {
      // a row whose deliveries cannot be read just shows none
      await Promise.all(hooks.slice(i, i + AT_ONCE).map((w) => readLog(w).catch(() => {})));
    }
  }

  const test = async (w) => {
    const r = await api(`${path}/${enc(w.id)}/test`, { method: "POST" });
    await readLog(w).catch(() => {});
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
      const log = await readLog(w);
      if (!d.signal.aborted) paint(d, log);
    } catch (err) {
      if (d.signal.aborted) return;
      d.body.replaceChildren();
      d.setError(err);
    }
  };

  // The form takes the row's place, so what is being changed is what is on screen.
  const edit = (w) => {
    const row = rowOf(w.id);
    row.classList.add("is-open");
    setHtml(row, hookForm(w));
    const form = row.querySelector("form");
    const back = () => {
      list.paint();
      rowOf(w.id)?.querySelector("[data-more]").focus({ preventScroll: true });
    };
    form.querySelector("input").focus();
    form.querySelector("[data-cancel]").addEventListener("click", back);
    form.addEventListener("keydown", (e) => e.key === "Escape" && back());
    wireMaker(form, {
      signal,
      busy: t("doing.saving"),
      send: async (fd) => {
        const { url, events } = hookBody(fd);
        await api(`${path}/${enc(w.id)}`, { method: "PATCH", body: webhookPatch(w, url, events) });
      },
      onDone: async () => {
        await list.load();
        rowOf(w.id)?.querySelector("[data-more]").focus({ preventScroll: true });
      },
    });
  };

  tile.addEventListener(
    "click",
    async (e) => {
      const btn = e.target.closest("[data-flip], [data-test], [data-more], [data-log]");
      const w = btn && list.items().find((h) => String(h.id) === btn.closest("[data-id]")?.dataset.id);
      if (!w) return;
      if (btn.matches("[data-log]")) openLog(w);
      else if (btn.matches("[data-flip]")) {
        const next = btn.getAttribute("aria-checked") !== "true";
        btn.setAttribute("aria-checked", String(next));
        try {
          await api(`${path}/${enc(w.id)}`, { method: "PATCH", body: { active: next } });
          w.active = next;
        } catch (err) {
          btn.setAttribute("aria-checked", String(!next));
          if (!signal.aborted) toastError(err, t("oops.change"));
        }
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
              onSelect: () => list.remove(String(w.id)).catch((err) => signal.aborted || toastError(err, t("oops.delete"))),
            },
          ],
        });
      }
    },
    { signal },
  );
  return list;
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
    ? html`<button type="button" class="mate${inside ? "" : " is-out"}" data-person="${p.user_id}" aria-haspopup="dialog" aria-label="${name}: ${inside ? rightSays(p) : t("settings.people.notIn")}" data-tip="${p.email || name}">${face}</button>`
    : html`<span class="mate">${face}</span>`;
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
export const needs = ({ params }) => projectNeeds(params.slug);

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle(t("shell.settings"));
  setHtml(ctx.root, html`${pageBar({ title: t("shell.settings") })}<div class="set" aria-busy="true"><div class="tile bone set__name"></div><div class="tile bone set__words"></div><div class="tile bone set__about"></div><div class="tile bone set__auto"></div></div>`);

  const loaded = await openProject(ctx);
  if (!loaded) return;
  const [project] = loaded;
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

  // A field with a Save of its own, which is there only while something changed. Escape takes back what
  // was typed. With `leaves`, what was typed is also saved when the page is left, as an open string is.
  // `of` is what it belongs to, the project or one of its languages, which stands under `path`.
  const savedField = (form, { name, of = project, path = projectPath(slug), needed = false, leaves = false, onSaved = () => {}, failed }) => {
    const input = form.elements[name];
    const save = form.querySelector("button");
    // a text field writes every line break as \n
    const stored = () => (of[name] || "").replace(/\r\n?/g, "\n");
    const check = () => {
      const now = input.value.trim();
      save.hidden = now === stored() || (needed && !now);
    };
    input.addEventListener("input", check, { signal });
    // while a Save is under way: its text, and the request
    let sent = null;
    if (leaves) {
      const keep = async () => {
        const now = input.value.trim();
        if (now === (sent ? sent.text : stored())) return;
        await sent?.answer.catch(() => {});
        api(path, { method: "PATCH", body: { [name]: now } }).then(
          () => invalidateProject(slug),
          // whoever deleted the project or logged out has left more than this
          (err) => ([401, 403, 404].includes(err.status) && !isRefused(err)) || toastError(err, failed),
        );
      };
      signal.addEventListener("abort", keep, { once: true });
    }
    input.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) form.requestSubmit();
        if (e.key !== "Escape") return;
        input.value = stored();
        check();
      },
      { signal },
    );
    form.addEventListener(
      "submit",
      async (e) => {
        e.preventDefault();
        const now = input.value.trim();
        if (save.hidden || save.dataset.busy) return;
        setBusy(save, true, t("doing.saving"));
        try {
          sent = { text: now, answer: api(path, { method: "PATCH", body: { [name]: now } }) };
          await sent.answer;
          of[name] = now;
          input.defaultValue = now;
          invalidateProject(slug);
          onSaved(now);
          if (!signal.aborted) announce(t("word.saved"));
        } catch (err) {
          if (!signal.aborted || leaves) toastError(err, failed);
        } finally {
          sent = null;
          setBusy(save, false);
          check();
          if (save.hidden && document.activeElement === document.body) input.focus({ preventScroll: true });
        }
      },
      { signal },
    );
  };
  if (isOwner) {
    savedField($("[data-name]"), {
      name: "name",
      needed: true,
      failed: t("oops.rename"),
      onSaved: (name) => {
        invalidateProjects();
        if (!signal.aborted) ctx.setTitle(t("shell.settings"), name);
      },
    });
  }
  if (manages) savedField($("[data-about]"), { name: "about", leaves: true, failed: t("oops.save") });

  const notes = $("[data-notes]");
  const wireNote = (form) => {
    const of = project.languages.find((l) => l.tag === form.dataset.note);
    savedField(form, { name: "note", of, path: projectPath(slug, `/languages/${enc(of.tag)}`), leaves: true, failed: t("settings.notes.notSaved", { language: languageName(of.tag) }) });
  };
  for (const form of ctx.root.querySelectorAll("form[data-note]")) wireNote(form);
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
              const form = el(noteField(l));
              notes.querySelector(".notes").append(form);
              wireNote(form);
              btn.hidden = notes.querySelectorAll("[data-note]").length === notable(project).length;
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
    const res = await api(projectPath(slug, "/glossary"), { signal }).catch(() => null);
    if (res && !signal.aborted) setHtml($("[data-words]"), wordCount(res.data.length));
  };

  // ---------- filling new strings ----------

  const auto = $("[data-auto]");
  const paintAuto = (on) => {
    auto.classList.toggle("l-mint", on);
    auto.classList.toggle("l-off", !on);
    auto.querySelector(".wave").style.setProperty("--level", on ? 100 : 0);
    auto.querySelector(".switch").setAttribute("aria-checked", String(on));
    auto.querySelector("[data-word]").textContent = t(on ? "word.on" : "word.off");
  };
  auto?.querySelector(".switch").addEventListener(
    "click",
    async () => {
      const next = !project.auto_mt;
      project.auto_mt = next;
      paintAuto(next);
      try {
        await api(projectPath(slug), { method: "PATCH", body: { auto_mt: next } });
        invalidateProject(slug);
      } catch (err) {
        project.auto_mt = !next;
        if (signal.aborted) return;
        paintAuto(!next);
        toastError(err, t("oops.change"));
      }
    },
    { signal },
  );

  // ---------- the memory, the checks ----------

  $("[data-memory]")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-field]");
    if (!btn) return;
    const { field } = btn.dataset;
    const next = !project[field];
    project[field] = next;
    btn.setAttribute("aria-checked", String(next));
    try {
      await api(projectPath(slug), { method: "PATCH", body: { [field]: next } });
      invalidateProject(slug);
    } catch (err) {
      project[field] = !next;
      if (signal.aborted) return;
      btn.setAttribute("aria-checked", String(!next));
      toastError(err, t("oops.change"));
    }
  }, { signal });
  const checks = $("[data-checks]");
  if (checks) wireChecks(checks, { project, signal });

  // ---------- keys, webhooks ----------

  const keys = edits ? keysTile(ctx, slug) : null;
  const hooks = manages ? hooksTile(ctx, slug) : null;

  // ---------- people ----------

  // Everybody sees who works here and what each may do. The owner sees the whole team, those outside this
  // project too, and changes that with a press on a face, or takes them out: the keys and webhooks they
  // made here stop with them. Someone taken out of their last project stays on the team.
  const crew = $("[data-crew]");
  let people = [];
  const loadPeople = async () => {
    try {
      const [members, team, me] = await Promise.all([
        api(projectPath(slug, "/members"), { signal }),
        isOwner ? api("/v1/team", { signal }) : null,
        getMe().catch(() => null),
      ]);
      if (signal.aborted) return;
      const inside = new Map(members.data.map((m) => [m.user_id, m]));
      people = team ? [...members.data.filter((m) => m.role === "owner"), ...team.members.map((m) => ({ ...m, ...inside.get(m.user_id), role: "member", inside: inside.has(m.user_id) }))] : members.data;
      setHtml(crew, html`${people.map((p) => mate(p, { you: p.user_id === me?.id, opens: isOwner }))}`);
    } catch (err) {
      if (signal.aborted || err?.name === "AbortError") return;
      setHtml(crew, errorBox({ box: true }));
      showErrorBox(crew.querySelector(".oops"), err);
    }
  };
  const openPerson = (p) => {
    const name = personLabel(p);
    const store = async (access) => {
      await storeRight(p.user_id, slug, access);
      await loadPeople();
      // their keys and webhooks stop or start working with them
      keys.load();
      hooks.load();
    };
    const d = openRight({
      who: name,
      project,
      access: p.inside ? p : startingRight(p.projects),
      saveLabel: t(p.inside ? "do.save" : "do.add"),
      onSave: async (access) => {
        await store(access);
        announce(`${name}: ${rightSays(access)}`);
      },
      onOut: p.inside
        ? async () => {
            await store(null);
            toast(t("settings.people.gone", { name }), { type: "info", detail: t("settings.people.goneText") });
          }
        : null,
    });
    // the faces were drawn again under the dialog
    d.result.then(() => {
      if (!signal.aborted && document.activeElement === document.body) crew.querySelector(`[data-person="${CSS.escape(p.user_id)}"]`)?.focus({ preventScroll: true });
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
    const [me, projects, itsKeys] = await Promise.all([getMe(), listProjects(), keys ? keys.items() : api(projectPath(slug, "/api-keys"), { signal }).then((r) => r.data)]);
    const mine = (items) => items.filter((i) => creatorLabel(i) && i.created_by.id === me.id).length;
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

  await Promise.all([countWords(), keys?.load(), hooks?.load(), loadPeople()]);
}
