// Files: a file goes in on one side and comes out on the other. What a file is stands there before anything
// is written, and what comes out before it is saved. Whoever writes in no language only takes files out.
import { api, projectPath, enc } from "../api.js";
import { t } from "../i18n.js";
import { baseLanguage, projectNeeds } from "../session.js";
import { isKept, isSince, keep, read } from "../store.js";
import { debounce, downloadText, esc, fmtNumber, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel, wave } from "../ui/look.js";
import { enter, enterAll } from "../ui/motion.js";
import { copyButton, errorBox, highlight, pageBar, setBusy, showErrorBox } from "../ui/widgets.js";
import { may, writable } from "../rights.js";
import { KINDS, fileInput, fileLook, importFile, land, leftOutNote, pour } from "./file-in.js";
import { OUT_STATES, exportData, exportName, formatOf, formatPicker, wireFormatPicker } from "./formats.js";
import { isSameProject, langName, openProject } from "./shared.js";
import { filterChips, openTagFilter, projectTags, sameTag, writeTags } from "./tags.js";

// lines of an export that are shown; the file always holds all of them
const SHOWN_LINES = 400;
// how long the pointer rests on a choice until what it would show is read
const RESTS = 60;

// A table as Excel shows it, read from the same strings as CSV: the names of the columns, then the rows.
function sheet(csv, most) {
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < csv.length && rows.length <= most + 1; i++) {
    const row = rows.at(-1);
    const c = csv[i];
    if (quoted && c === '"' && csv[i + 1] === '"') row[row.length - 1] += csv[++i];
    else if (c === '"') quoted = !quoted;
    else if (quoted || (c !== "," && c !== "\n" && c !== "\r")) row[row.length - 1] += c;
    else if (c === ",") row.push("");
    else if (c === "\n") rows.push([""]);
  }
  const [head, ...body] = rows.slice(0, most + 1).filter((row) => row.length > 1 || row[0]);
  return html`<table class="cells"><thead><tr>${(head || []).map((cell) => html`<th scope="col">${cell}</th>`)}</tr></thead><tbody>${body.map((row) => html`<tr>${row.map((cell) => html`<td dir="auto">${cell}</td>`)}</tr>`)}</tbody></table>`;
}

const deck = (languages, isOn, label) =>
  html`<div class="deck deck--s" role="group" aria-label="${label}">${languages.map(
    (l) =>
      html`<button type="button" class="lang ${langClass(l.tag)}" data-tag="${l.tag}" aria-pressed="${String(isOn(l.tag))}" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { own: false })}</button>`,
  )}</div>`;

function press(group, btn) {
  for (const b of group.querySelectorAll("[aria-pressed]")) b.setAttribute("aria-pressed", String(b === btn));
}

const bar = (slug) => pageBar({ title: t("shell.files"), actions: html`<a class="btn btn--block btn--lg" href="#/p/${enc(slug)}/delivery">${icon("send")}<span>${t("delivery.title")}</span></a>` });

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = ({ params }) => projectNeeds(params.slug);

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle(t("shell.files"));
  setHtml(ctx.root, html`${bar(slug)}<div class="io"><div class="tile bone"></div><div class="tile bone"></div></div>`);
  const loaded = await openProject(ctx);
  if (!loaded) return;
  const [project] = loaded;
  ctx.setTitle(t("shell.files"), project.name);
  const base = baseLanguage(project);
  const languages = [base, ...project.languages.filter((l) => l !== base)].filter(Boolean);
  // where a file can go in
  const mine = writable(project.access, languages);
  const shut = languages.filter((l) => !mine.includes(l));
  const createKeys = may(project.access, "edit");
  const nameOf = (tag) => langName(languages.find((l) => l.tag === tag) || { tag });

  setHtml(
    ctx.root,
    html`${bar(slug)}
      <div class="io${mine.length ? "" : " io--out"}">
        ${mine.length ? html`<form class="tile tile--lang l-peri drop" data-in novalidate></form>` : ""}
        <section class="tile out" aria-label="${t("files.out")}">
          <div class="out__top"><h2 class="t-display">${t("files.out")}</h2><div data-out-langs></div></div>
          <div class="codebox" role="region" tabindex="0" aria-label="${t("files.body")}" data-body></div>
          ${formatPicker("json")}
          <div class="out__only"><div class="group" role="group" aria-label="${t("files.texts")}">${OUT_STATES.map((s) => html`<button type="button" class="btn" data-state="${s.id}" aria-pressed="${String(!s.id)}">${icon(s.icon)}<span>${s.name}</span></button>`)}</div>
            <label class="mini-field">${t("word.namespace")}<input name="namespace" placeholder="${t("files.allNamespaces")}" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" data-out-ns /></label>
            <button type="button" class="btn btn--sm" data-out-tags aria-haspopup="dialog" aria-expanded="false">${icon("tag")}<span>${t("word.tags")}</span></button><span class="out__held" data-out-held></span></div>
          ${errorBox({ box: true, attrs: "data-out-oops" })}
          <div class="row"><button type="button" class="btn btn--primary btn--lg" data-save disabled>${icon("download")}<span data-file></span></button><span data-command></span><span class="out__left" data-out-left></span></div>
        </section>
      </div>`,
  );
  const $ = (sel) => ctx.root.querySelector(sel);

  // ---------- drop in ----------

  const into = $("[data-in]") || document.createElement("form");
  let namespace = "default";
  // a file on its way goes once, as what it was sent as: nothing about it can change until it is in
  let sending = false;
  const hold = (on) => {
    sending = on;
    for (const x of into.querySelectorAll("button, input")) if (x.type !== "submit") x.disabled = on;
  };
  const look = fileLook({ slug, mine: () => mine, shut: () => shut, namespace: () => namespace, createKeys, signal: ctx.signal, paint: () => paintLook() });

  const pad = (inside, shape) =>
    html`<button type="button" class="drop__pad" data-choose aria-label="${t("files.chooseOne")}"><span class="shape s-${shape}">${inside}</span></button>`;

  const paintIdle = () =>
    setHtml(
      into,
      html`${wave(26, "xl")}<h2 class="t-display">${t("files.in")}</h2>${pad(icon("upload"), "arch")}
        <div class="row"><button type="button" class="btn btn--lang btn--lg" data-choose>${t("files.choose")}</button><span class="t-label drop__kinds">${KINDS.join(", ")}</span></div>${fileInput}`,
    );
  const paintReady = () =>
    pour(
      into,
      html`${wave(26, "xl")}<h2 class="t-head drop__name" tabindex="-1">${look.file.name}</h2>${pad(html`<b data-short></b>`, "cookie4")}
        <div class="stack"><div data-look></div>
          <label class="mini-field">${t("word.namespace")}<input name="namespace" value="${namespace}" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false" /></label>
          ${errorBox({ box: true })}
          <div class="row"><button type="submit" class="btn btn--lang btn--lg"><span data-as></span></button><button type="button" class="btn btn--text btn--lg" data-reset>${t("files.another")}</button></div></div>${fileInput}`,
    );
  // what is known of the file, each time that something about it changes
  function paintLook() {
    if (!into.querySelector("[data-look]")) paintReady();
    look.show(into.querySelector("[data-look]"));
    setHtml(into.querySelector("[data-short]"), look.short() ? html`${look.short()}` : icon("files"));
    into.querySelector("[data-as]").textContent = look.label();
    into.querySelector('button[type="submit"]').disabled = !look.ready && !look.stuck;
    showErrorBox(into.querySelector(".oops"), look.error);
  }
  const paintDone = (res) => {
    const figure = (n, name) => html`<div><dt>${name}</dt><dd class="num">${fmtNumber(n)}</dd></div>`;
    pour(
      into,
      html`${wave(100, "xl")}<h2 class="t-display" tabindex="-1">${t("bring.done", { n: res.total_entries })}</h2>${pad(icon("check"), "cookie12")}
        <div class="stack"><dl class="tally">${figure(res.inserted, t("files.tally.new"))}${figure(res.updated, t("files.tally.changed"))}${figure(res.unchanged, t("files.tally.same"))}${res.skipped ? figure(res.skipped, t("files.tally.notThere")) : ""}${res.created_keys && res.created_keys !== res.inserted ? figure(res.created_keys, t("files.tally.keys", { n: res.created_keys })) : ""}${res.languages > 1 ? figure(res.languages, t("files.tally.languages")) : ""}</dl>${leftOutNote(res.left_out)}
          <div class="row"><a class="btn btn--lang btn--lg" href="#/p/${enc(slug)}/translations">${t("files.see")}</a><button type="button" class="btn btn--text btn--lg" data-reset>${t("files.another")}</button></div></div>${fileInput}`,
    );
    into.querySelector("h2").focus({ preventScroll: true });
    enter(into.querySelector(".drop__pad .shape"), "pop");
    enterAll(into.querySelectorAll(".tally > div"));
  };

  const take = async (f, drop = null) => {
    if (!f || sending) return;
    look.drop();
    into.querySelector("[data-look]")?.remove();
    const looked = look.take(f);
    land(into.querySelector(".drop__pad .shape"), drop);
    into.querySelector("h2").focus({ preventScroll: true });
    await looked;
    if (look.file !== f || ctx.signal.aborted || !into.contains(document.activeElement)) return;
    const next = look.ready ? 'button[type="submit"]' : look.format ? "[data-look] [data-tag]" : "[data-format-of]";
    if (document.activeElement.matches("h2")) into.querySelector(next)?.focus({ preventScroll: true });
    into.querySelector('button[type="submit"]').scrollIntoView({ block: "nearest" });
  };

  into.addEventListener("change", (e) => {
    if (e.target.matches("[data-chooser]")) take(e.target.files[0]);
    else {
      namespace = e.target.value.trim() || "default";
      look.again();
    }
  });
  into.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || btn.type === "submit" || look.press(btn)) return;
    if ("reset" in btn.dataset) {
      look.drop();
      paintIdle();
      into.querySelector(".btn[data-choose]").focus({ preventScroll: true });
    } else if ("choose" in btn.dataset) into.querySelector("[data-chooser]").click();
  });
  const over = (on) => (e) => {
    e.preventDefault();
    into.classList.toggle("is-over", on);
  };
  into.addEventListener("dragenter", over(true));
  into.addEventListener("dragover", over(true));
  into.addEventListener("dragleave", over(false));
  into.addEventListener("drop", (e) => {
    over(false)(e);
    take(e.dataTransfer?.files?.[0], e);
  });
  into.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (sending) return;
    if (look.stuck) return look.again();
    if (!look.ready) return;
    look.settle();
    const { file, format, total } = look;
    const btn = into.querySelector('button[type="submit"]');
    const oops = into.querySelector(".oops");
    const water = into.querySelector(".wave").style;
    const tags = look.tags();
    showErrorBox(oops, null);
    setBusy(btn, true, t("doing.importing"));
    hold(true);
    water.setProperty("--level", 40);
    try {
      const sum = await importFile(slug, file, { format, tags, namespace, createKeys, total, going: () => !ctx.signal.aborted, onStep: (part) => water.setProperty("--level", 40 + Math.round(part * 60)) });
      if (!sum) return;
      sending = false;
      look.drop();
      paintDone(sum);
      // what went in is what comes out: the other side turns to the same language
      startOver();
      out.tag = tags.at(-1);
      if (!formatOf(out.format).many) paintDeck();
      show();
    } catch (err) {
      if (ctx.signal.aborted) return;
      hold(false);
      setBusy(btn, false);
      water.setProperty("--level", 26);
      showErrorBox(oops, err);
    }
  });

  // ---------- take out ----------

  // `many` are the languages of a file that has a place for several
  const out = { many: new Set(languages.map((l) => l.tag)), tag: [...mine, ...languages].find((l) => !l.is_base)?.tag || base?.tag, format: "json", namespace: "", state: "", tagged: [] };
  const tags = projectTags(slug, ctx.signal);
  const kept = new Map();
  let coming = new Map();
  // what the page opened with is there when it opens again, and is read again behind it
  const opening = projectPath(slug, "#preview");
  let first = "";
  if (isKept(opening)) {
    const { query, file } = await read(opening);
    kept.set(query, file);
  }
  const saveBtn = $("[data-save]");
  const body = $("[data-body]");
  const outOops = $("[data-out-oops]");
  const paintDeck = () => {
    const { many } = formatOf(out.format);
    setHtml($("[data-out-langs]"), many ? deck(languages, (tag) => out.many.has(tag), t("files.outLanguages")) : deck(languages, (tag) => tag === out.tag, t("files.outLanguage")));
  };
  paintDeck();
  // The languages asked for: one tag, a list of some, or null for all that there are.
  const asked = ({ format, tag: one, many } = out) => {
    if (!formatOf(format).many) return one;
    const some = languages.map((l) => l.tag).filter((tag) => many.has(tag));
    return some.length === languages.length && some.length > 1 ? null : some.length === 1 ? some[0] : some;
  };

  const fileName = () => exportName({ ...out, tag: typeof asked() === "string" ? asked() : "", base: base?.tag });
  // a tag can hold what a shell reads as its own
  const quoted = (text) => (/^[\w./:@%+-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`);
  const command = () =>
    [
      `locodeck pull --project ${slug}`,
      asked() === null ? "" : `--lang ${[asked()].flat().join()}`,
      out.format === "json" ? "" : `--format ${out.format}`,
      out.namespace ? `--namespace ${quoted(out.namespace)}` : "",
      // with the equals sign, as a filter can start with a hyphen
      out.tagged.length ? `--tag=${quoted(writeTags(out.tagged))}` : "",
      out.state ? `--state ${out.state}` : "",
    ]
      .filter(Boolean)
      .join(" ");

  // `query` is the body of the request, which is also what an answer is kept under
  const fetchFile = (query) => api(projectPath(slug, "/export"), { method: "POST", body: JSON.parse(query), signal: ctx.signal });
  // what a workbook holds is read as CSV, which has the same rows
  const readFile = async (query) => {
    const body = JSON.parse(query);
    const mine = coming;
    const file = await fetchFile(formatOf(body.format).bytes ? JSON.stringify({ ...body, format: "csv" }) : query);
    // an answer that breaks off when the page is left is none
    ctx.signal.throwIfAborted();
    // it was asked for before the strings changed
    if (mine !== coming) return;
    kept.set(query, file);
    if (query === first) keep(opening, { query, file });
  };
  // Whoever asks for what is on its way already waits for that.
  const load = (query) => {
    const mine = coming;
    if (!mine.has(query)) mine.set(query, readFile(query).finally(() => mine.delete(query)));
    return mine.get(query);
  };
  const startOver = () => {
    kept.clear();
    coming = new Map();
  };
  const draw = () => {
    const { data, left_out: leftOut = [] } = kept.get(body.dataset.query);
    const lines = data.split("\n");
    setHtml($("[data-out-left]"), leftOutNote(leftOut));
    const more = lines.length > SHOWN_LINES ? `\n<i>${esc(t("files.moreLines", { n: lines.length - SHOWN_LINES }))}</i>` : "";
    const { bytes, ext } = formatOf(out.format);
    body.innerHTML = (bytes ? String(sheet(data, SHOWN_LINES)) : highlight(lines.slice(0, SHOWN_LINES).join("\n"), /json|xcstrings|arb/.test(ext) ? "json" : "")) + more;
  };
  const paintSave = () => {
    if (saveBtn.dataset.busy) return;
    $("[data-file]").textContent = fileName();
    saveBtn.disabled = !kept.has(body.dataset.query);
  };

  const queryOf = (choice) => {
    const language = asked(choice);
    return JSON.stringify({
      ...(language === null ? {} : { language }),
      format: choice.format,
      ...(choice.namespace ? { namespace: choice.namespace } : {}),
      ...(choice.tagged.length ? { tag: writeTags(choice.tagged) } : {}),
      ...(choice.state ? { state: choice.state } : {}),
    });
  };
  // The newest question wins: an answer that comes late for an older one is kept, not shown. Until its own is
  // there the file of before stays.
  async function show() {
    clearTimeout(resting);
    out.namespace = $("[data-out-ns]").value.trim();
    const query = queryOf(out);
    body.dataset.query = query;
    first ||= query;
    // what was chosen here would be gone when the page is drawn again
    $(".out").toggleAttribute("data-mine", query !== first);
    setHtml($("[data-out-held]"), html`${filterChips(out.tagged)}`);
    setHtml($("[data-command]"), copyButton(command(), { label: t("files.copyCommand"), withLabel: true, variant: "text", size: "lg" }));
    showErrorBox(outOops, null);
    paintSave();
    if (!kept.has(query)) {
      body.setAttribute("aria-busy", "true");
      try {
        await load(query);
      } catch (err) {
        if (ctx.signal.aborted || err?.name === "AbortError" || body.dataset.query !== query) return;
        body.removeAttribute("aria-busy");
        body.textContent = "";
        setHtml($("[data-out-left]"), "");
        showErrorBox(outOops, err);
        return;
      }
    }
    if (body.dataset.query !== query || !kept.has(query)) return;
    draw();
    body.removeAttribute("aria-busy");
    body.scrollTop = 0;
    paintSave();
  }

  ctx.refresh = () => {
    startOver();
    return show();
  };

  // What the choice under the pointer would show is read before it is pressed: the same one request, a little
  // earlier, and never a second one beside it.
  let resting = 0;
  const readAhead = (btn) => {
    const next = { ...out };
    const { tag, state } = btn.dataset;
    if (tag && formatOf(out.format).many) {
      next.many = new Set(out.many);
      if (!next.many.delete(tag)) next.many.add(tag);
      if (!next.many.size) return;
    } else if (tag) next.tag = tag;
    else if (state !== undefined) next.state = state;
    else next.format = formatBehind(btn);
    const query = queryOf(next);
    if (!kept.has(query) && !coming.size && !navigator.connection?.saveData) load(query).catch(() => {});
  };
  $(".out").addEventListener("pointerover", (e) => {
    clearTimeout(resting);
    const btn = e.pointerType === "mouse" && e.target.closest("[data-tag], [data-state], [data-kind], [data-format]");
    if (btn) resting = setTimeout(() => !ctx.signal.aborted && btn.isConnected && readAhead(btn), RESTS);
  });

  // The file holds the strings as they are now, which can be newer than what the page shows.
  const save = async () => {
    const { query } = body.dataset;
    const name = fileName();
    showErrorBox(outOops, null);
    setBusy(saveBtn, true, name);
    try {
      const file = await fetchFile(query);
      downloadText(exportData(file), name);
      if (formatOf(file.format).bytes) await load(query);
      else kept.set(query, file);
      if (body.dataset.query === query) draw();
    } catch (err) {
      if (ctx.signal.aborted) return;
      showErrorBox(outOops, err);
    } finally {
      setBusy(saveBtn, false);
      paintSave();
    }
  };

  $(".out").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (btn?.dataset.tag && formatOf(out.format).many) {
      const { tag } = btn.dataset;
      // a file has one language at least
      if (out.many.has(tag) && out.many.size === 1) return;
      if (!out.many.delete(tag)) out.many.add(tag);
      btn.setAttribute("aria-pressed", String(out.many.has(tag)));
      show();
      return;
    }
    if (btn?.dataset.tag) out.tag = btn.dataset.tag;
    else if (btn?.dataset.state !== undefined) out.state = btn.dataset.state;
    else if (btn?.dataset.action === "tag-off") {
      out.tagged = out.tagged.filter((f) => !sameTag(f.tag, btn.dataset.name));
      $("[data-out-tags]").focus({ preventScroll: true });
      show();
      return;
    } else if (btn && "outTags" in btn.dataset) {
      openTagFilter(btn, {
        slug,
        tags,
        filter: () => out.tagged,
        onFilter: (next) => {
          out.tagged = next;
          show();
        },
        signal: ctx.signal,
      });
      return;
    } else {
      if (btn === saveBtn) save();
      return;
    }
    press(btn.closest(".out__top, .out__only"), btn);
    show();
  });
  const formatBehind = wireFormatPicker($("[data-formats]"), (format) => {
    out.format = format;
    paintDeck();
    show();
  });
  $("[data-out-ns]").addEventListener(
    "input",
    debounce(() => {
      if (!ctx.signal.aborted) show();
    }, 300),
  );

  ctx.renew = async () => {
    const now = await openProject(ctx);
    // a file that is here, or what became of one, stays
    const holds = mine.length > 0 && !into.querySelector(".btn[data-choose]");
    return !now || holds || isSameProject(project, now[0]);
  };
  const readBehind = async () => {
    if (!kept.has(first) || isSince(opening, ctx.since)) return;
    const was = JSON.stringify(kept.get(first));
    // without an answer the page stays as it is
    await load(first).catch(() => {});
    if (!ctx.signal.aborted && body.dataset.query === first && JSON.stringify(kept.get(first)) !== was) draw();
  };

  if (mine.length) paintIdle();
  show();
  readBehind();
}
