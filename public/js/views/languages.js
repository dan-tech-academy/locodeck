// Languages: coverage per language, add, rename, make base, delete.
import { api, projectPath, enc } from "../api.js";
import { getProject, invalidateProject, ensureListed } from "../session.js";
import { html, fmtNumber, fmtPercent, nextId, plural } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { pageHeader, coverageBar, coverageParts, emptyState, skeletonLines } from "../ui/widgets.js";
import { openMenu } from "../ui/menu.js";
import { openDialog, confirmDialog } from "../ui/dialog.js";
import { toast, toastError } from "../ui/toast.js";
import { addLanguageDialog, crumbsFor, notFoundProject, langName, langNameAndTag, sameAsTag } from "./shared.js";

function table(stats) {
  return html`<div class="table-wrap"><table class="table table--stack">
    <thead><tr>
      <th scope="col">Language</th>
      <th scope="col" class="lang-table__bar">Coverage</th>
      <th scope="col" class="num">Translated</th>
      <th scope="col" class="num">Reviewed</th>
      <th scope="col" class="cell-actions"><span class="sr-only">Actions</span></th>
    </tr></thead>
    <tbody>
      ${stats.languages.map((l) => {
        const c = coverageParts(l);
        return html`<tr>
          <td><span class="lang-cell"><span class="lang-cell__tag mono">${l.tag}</span>${sameAsTag(langName(l), l.tag) ? "" : html`<span class="lang-cell__name">${langName(l)}</span>`}${l.is_base ? html`<span class="badge" data-tip="Source language for translators and machine translation">Base</span>` : ""}</span></td>
          <td class="lang-table__bar"><span class="cov-cell">${coverageBar(l)}<span class="num cov-cell__pct">${c.total ? fmtPercent(c.pctTranslated) : "0%"}</span></span></td>
          <td class="num" data-label="Translated">${fmtNumber(c.translated)}<span class="subtle"> / ${fmtNumber(c.total)}</span></td>
          <td class="num" data-label="Reviewed">${fmtNumber(c.reviewed)}</td>
          <td class="cell-actions">
            <button type="button" class="btn btn--ghost btn--icon btn--sm" data-action="menu" data-tag="${l.tag}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${langName(l)}" data-tip="Actions">${icon("more-horizontal")}</button>
          </td>
        </tr>`;
      })}
    </tbody>
  </table></div>`;
}

export async function render(ctx) {
  const { slug } = ctx.params;
  ctx.setTitle("Languages");
  ctx.root.innerHTML = String(html`<div class="page page--narrow"><div class="page-head"><span class="skel skel--title"></span></div>${skeletonLines(4)}</div>`);

  let project;
  let stats;
  const load = async () => {
    [project, stats] = await Promise.all([getProject(slug, { force: true }), ensureListed(slug).then(() => api(projectPath(slug, "/stats"), { signal: ctx.signal }))]);
  };
  try {
    await load();
  } catch (e) {
    if (e?.status === 404) {
      ctx.setCrumbs(crumbsFor(null, "Not found"));
      ctx.root.innerHTML = String(notFoundProject(slug));
      return;
    }
    throw e;
  }
  if (ctx.signal.aborted) return;
  ctx.setTitle("Languages", project.name);
  ctx.setCrumbs(crumbsFor(project, "Languages"));

  const paint = () => {
    ctx.root.innerHTML = String(html`<div class="page page--narrow">
      ${pageHeader({
        title: "Languages",
        description: "The base language is the source. Every other language is a column in the editor.",
        actions: html`<button type="button" class="btn btn--primary" data-action="add">${icon("plus")}<span>Add language</span></button>`,
      })}
      <section class="panel" aria-label="Languages">
        ${stats.languages.length ? table(stats) : emptyState({ icon: "globe", title: "No languages", text: "Add the base language to begin." })}
      </section>
      ${stats.languages.length === 1
        ? html`<div class="callout callout--accent" style="margin-top: var(--space-4)">${icon("info")}<div class="callout__body"><span class="callout__title">Add your first target language</span><span class="muted">Translators fill it in the editor, or machine translation fills it from ${langName(stats.languages[0])}.</span></div></div>`
        : ""}
    </div>`);
  };
  paint();

  const refresh = async () => {
    invalidateProject(slug);
    await load();
    if (!ctx.signal.aborted) paint();
  };

  const rename = (l) => {
    const id = nextId("lname");
    openDialog({
      title: `Rename ${l.tag}`,
      size: "sm",
      submitLabel: "Save name",
      submitBusyLabel: "Saving",
      body: html`<div class="field"><label class="field__label" for="${id}">Display name</label><input class="input" id="${id}" name="name" value="${langName(l)}" maxlength="100" autocomplete="off" /></div>`,
      onSubmit: async (fd) => {
        const name = String(fd.get("name") || "").trim();
        if (!name) throw new Error("Enter a name.");
        await api(projectPath(slug, `/languages/${enc(l.tag)}`), { method: "PATCH", body: { name } });
        toast("Language renamed", { detail: `${l.tag} is now shown as ${name}.` });
        await refresh();
      },
    });
  };

  const makeBase = async (l) => {
    const ok = await confirmDialog({
      title: `Make ${langName(l)} the base language?`,
      message: "Translators and machine translation will use it as the source text. Existing translations stay as they are.",
      confirmLabel: "Make base language",
      busyLabel: "Updating",
      onConfirm: () => api(projectPath(slug, `/languages/${enc(l.tag)}`), { method: "PATCH", body: { is_base: true } }),
    });
    if (ok) {
      toast(`${langName(l)} is now the base language`);
      await refresh();
    }
  };

  const remove = async (l) => {
    const ok = await confirmDialog({
      title: `Delete ${langNameAndTag(l)}?`,
      message: `This removes ${plural(l.translated || 0, "translation")} in this language and their history. It cannot be undone.`,
      confirmLabel: "Delete language",
      busyLabel: "Deleting",
      danger: true,
      onConfirm: () => api(projectPath(slug, `/languages/${enc(l.tag)}`), { method: "DELETE" }),
    });
    if (ok) {
      toast(`${langName(l)} deleted`);
      await refresh();
    }
  };

  ctx.root.addEventListener(
    "click",
    async (e) => {
      const t = e.target.closest("[data-action]");
      if (!t) return;
      try {
        if (t.dataset.action === "add") {
          const res = await addLanguageDialog(slug);
          if (res) await refresh();
        } else if (t.dataset.action === "menu") {
          const l = stats.languages.find((x) => x.tag === t.dataset.tag);
          openMenu(t, {
            align: "end",
            label: `Actions for ${l.tag}`,
            items: [
              { label: "Open in editor", icon: "table", href: `#/p/${enc(slug)}/translations?langs=${enc(stats.languages.find((x) => x.is_base)?.tag || l.tag)},${enc(l.tag)}` },
              { label: "Rename", icon: "pencil", onSelect: () => rename(l) },
              ...(l.is_base
                ? []
                : [
                    { label: "Make base language", icon: "check-circle", onSelect: () => makeBase(l) },
                    { type: "separator" },
                    { label: "Delete language", icon: "trash", danger: true, onSelect: () => remove(l) },
                  ]),
            ],
          });
        }
      } catch (err) {
        if (!ctx.signal.aborted) toastError(err);
      }
    },
    { signal: ctx.signal },
  );
}
