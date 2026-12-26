// Pictures of where a string appears, so whoever translates it sees it in its place.
import { api, apiBlobUrl, apiUpload, enc, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { nameOf, sendAbout } from "../strings.js";
import { fmtBytes, html, raw, setHtml, timeAgo } from "../ui/dom.js";
import { openDialog } from "../ui/dialog.js";
import { icon } from "../ui/icons.js";
import { bones, emptyState, setBusy, sure } from "../ui/widgets.js";

const TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_BYTES = 5 * 1024 * 1024;

const listPath = (slug, { namespace, key }, rest = "") => projectPath(slug, `/keys/${enc(key)}/screenshots?namespace=${enc(namespace)}${rest}`);
const picturePath = (slug, id) => projectPath(slug, `/screenshots/${enc(id)}`);

// The address of a string's first picture for an <img>, or "" when it has none. The caller lets it go
// again with URL.revokeObjectURL().
export async function firstPicture(slug, row, signal) {
  const { data } = await api(listPath(slug, nameOf(row)), { signal });
  return data.length ? apiBlobUrl(picturePath(slug, data[0].id), { signal }) : "";
}

// What AI saw in it of this text, once it looked: nothing is said of a picture that nobody read yet.
const seenIn = (p) => (typeof p.seen === "string" ? html`<p class="shot__seen">${icon("sparkle")}<span dir="auto">${p.seen || t("pictures.notSeen")}</span></p>` : "");

const picture = (p, edits) => html`<li class="shot" data-id="${p.id}">
  <div class="shot__frame"><button type="button" class="shot__view" data-view aria-pressed="false" aria-label="${t("pictures.larger", { name: p.filename })}"><span class="bone"></span></button>
    ${edits ? html`<button type="button" class="btn btn--sm shot__drop" data-drop aria-label="${t("pictures.delete", { name: p.filename })}">${icon("trash")}<span></span></button>` : ""}</div>
  <p class="shot__about"><b class="truncate">${p.filename}</b><span class="t-label">${fmtBytes(p.size)}, ${timeAgo(p.created_at)}</span></p>
  ${seenIn(p)}
</li>`;

// Shows a string's pictures, and to whoever `edits` strings takes new ones and lets go of old ones there.
// `onChange` runs once it closes, when there are other pictures than before.
export function picturesDialog({ slug, row, edits = true, onChange = () => {} }) {
  const urls = new Set();
  let changed = false;
  const d = openDialog({
    title: t("pictures.title"),
    description: row.key,
    size: "lg",
    hideCancel: true,
    initialFocus: edits ? "input" : "[data-dlg-close]",
    body: html`<ul class="shots" aria-label="${t("pictures.of", { key: row.key })}">
      ${edits ? "" : html`<li class="shots__none" data-none>${bones(2)}</li>`}
      <li class="shot shot--add" ${edits ? "" : raw("hidden")}><label><input type="file" class="sr-only" accept="${TYPES.join(",")}" /><span class="shape s-cookie12" aria-hidden="true">${icon("image")}</span><b class="t-title">${t("do.add")}</b></label></li>
    </ul>`,
  });
  const list = d.body.querySelector(".shots");
  const adder = list.querySelector(".shot--add");
  const input = adder.querySelector("input");
  const label = adder.querySelector("b");

  const load = async () => {
    const { data } = await api(listPath(slug, nameOf(row)), { signal: d.signal });
    for (const old of list.querySelectorAll("[data-id]")) if (!data.some((p) => p.id === old.dataset.id)) old.remove();
    const added = data.filter((p) => !list.querySelector(`[data-id="${CSS.escape(p.id)}"]`));
    const none = list.querySelector("[data-none]");
    if (none && data.length) none.remove();
    else if (none) setHtml(none, emptyState({ icon: "image", shape: "cookie12", title: t("pictures.empty"), compact: true }));
    adder.insertAdjacentHTML("beforebegin", String(html`${added.map((p) => picture(p, edits))}`));
    await Promise.all(
      added.map(async (p) => {
        const slot = list.querySelector(`[data-id="${CSS.escape(p.id)}"] [data-view]`);
        try {
          const url = await apiBlobUrl(picturePath(slug, p.id), { signal: d.signal });
          urls.add(url);
          setHtml(slot, html`<img src="${url}" alt="${p.filename}" />`);
        } catch (err) {
          if (err?.name !== "AbortError") setHtml(slot, icon("image"));
        }
      }),
    );
  };
  const guard = async (fn) => {
    d.setError(null);
    try {
      await fn();
    } catch (err) {
      if (err?.name !== "AbortError") d.setError(err);
    }
  };
  const add = (file) =>
    edits &&
    guard(async () => {
      if (!TYPES.includes(file.type)) throw new Error(t("pictures.wrongType"));
      if (file.size > MAX_BYTES) throw new Error(t("pictures.tooLarge", { size: fmtBytes(file.size) }));
      input.disabled = true;
      adder.setAttribute("aria-busy", "true");
      label.textContent = t("doing.adding");
      try {
        const bytes = await file.arrayBuffer();
        await sendAbout(slug, row, (name) => apiUpload(listPath(slug, name, `&filename=${enc(file.name)}`), bytes, file.type, { signal: d.signal }));
        changed = true;
        await load();
      } finally {
        input.disabled = false;
        input.value = "";
        adder.removeAttribute("aria-busy");
        label.textContent = t("do.add");
      }
    });

  input.addEventListener("change", () => input.files[0] && add(input.files[0]));
  const over = (on) => (e) => {
    e.preventDefault();
    adder.classList.toggle("is-over", on);
  };
  for (const type of ["dragenter", "dragover"]) d.el.addEventListener(type, over(true));
  d.el.addEventListener("dragleave", over(false));
  d.el.addEventListener("drop", (e) => {
    over(false)(e);
    const [file] = e.dataTransfer?.files || [];
    if (file && !input.disabled) add(file);
  });
  list.addEventListener("click", (e) => {
    const view = e.target.closest("[data-view]");
    const drop = e.target.closest("[data-drop]");
    if (view) {
      const large = view.getAttribute("aria-pressed") !== "true";
      view.setAttribute("aria-pressed", String(large));
      view.closest(".shot").classList.toggle("is-large", large);
    } else if (drop && sure(drop)) {
      const item = drop.closest(".shot");
      guard(async () => {
        setBusy(drop, true);
        try {
          await api(picturePath(slug, item.dataset.id), { method: "DELETE" });
        } finally {
          setBusy(drop, false);
        }
        changed = true;
        item.remove();
        input.focus();
      });
    }
  });
  d.signal.addEventListener("abort", () => {
    for (const url of urls) URL.revokeObjectURL(url);
    if (changed) onChange();
  });
  guard(load);
}
