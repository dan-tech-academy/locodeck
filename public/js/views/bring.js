// A project without strings asks for all of them at once: from a file, which goes in right here, or
// from a coding agent.
import { plural, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel, wave } from "../ui/look.js";
import { chip, errorBox, showErrorBox } from "../ui/widgets.js";
import { langName } from "./shared.js";
import { agentSetupDialog } from "./agent-setup.js";
import { fileInput, importFile, leftOutNote, lookInto } from "./io.js";

export const bring = () => html`<section class="bring" aria-label="Bring your words">
    <div class="tile tile--lang l-peri in" style="--n: 0" data-bring="file"></div>
    <button type="button" class="tile tile--lang l-violet in" style="--n: 1" data-bring="agent"><span class="shape shape--strong s-cookie12" aria-hidden="true">${icon("bot")}</span><span class="bring__say"><b class="t-head">Ask your agent</b><span class="bubble bubble--me">Put my app in locodeck.</span></span></button>
  </section>`;

const arch = html`<span class="shape shape--strong s-arch" aria-hidden="true">${icon("upload")}</span>`;

const idle = () =>
  html`<button type="button" class="bring__go" data-choose>${arch}<span class="bring__say"><b class="t-head">Drop a file</b><span class="chips">${["JSON", "CSV", "PO", "XLIFF", "Android", "iOS", "Flutter"].map((f) => chip(f))}</span></span></button>${errorBox({ box: true })}${fileInput}`;
const sending = (file) => html`${wave(72, "xl")}${arch}<div class="bring__say" role="status"><b class="t-head">${file.name}</b><span class="wiggle" aria-hidden="true"></span><span class="sr-only">Importing</span></div>`;
// its name does not say it, and in the wrong language every string would have to go again
const asking = (file, languages) =>
  html`${arch}<div class="bring__say"><h2 class="t-head">${file.name}</h2><p class="t-sub">Which language is it?</p><div class="deck deck--s" role="group" aria-label="Language of the file">${languages.map(
    (l) => html`<button type="button" class="lang ${langClass(l.tag)}" data-into="${l.tag}" aria-label="${tagLabel(l.tag, langName(l))}" data-tip="${langName(l)}">${langShape(l.tag, { own: false })}</button>`,
  )}</div></div><button type="button" class="btn btn--text btn--icon bring__no" data-back aria-label="Another file">${icon("x")}</button>`;
const partly = (sum) =>
  html`${wave(100, "xl")}<span class="shape shape--strong s-cookie12" aria-hidden="true">${icon("check")}</span><div class="bring__say"><h2 class="t-head" tabindex="-1">${plural(sum.total_entries, "string")} in</h2>${leftOutNote(sum.left_out)}<button type="button" class="btn btn--lang btn--lg" data-on>${icon("arrow-right")}<span>Go on</span></button></div>`;

// A file can be dropped anywhere on the page. `onKeys` runs once the strings of a file or of the
// agent are in; of a file it gets how many.
export function wireBring(root, slug, { languages, signal, onKeys }) {
  const tile = root.querySelector('[data-bring="file"]');
  let file = null;
  let busy = false;
  const paint = (markup) => setHtml(tile, markup);
  const back = (err = null) => {
    file = null;
    busy = false;
    paint(idle());
    showErrorBox(tile.querySelector(".oops"), err);
  };

  const put = async (tags) => {
    busy = true;
    paint(sending(file));
    try {
      const sum = await importFile(slug, file, { tags, going: () => !signal.aborted });
      if (!sum) return;
      if (!sum.left_out.length) return onKeys(sum.total_entries);
      // what the project has no place for is said before the page moves on
      paint(partly(sum));
      tile.querySelector("h2").focus({ preventScroll: true });
      tile.querySelector("[data-on]").addEventListener("click", () => onKeys(sum.total_entries));
    } catch (err) {
      if (!signal.aborted) back(err);
    }
  };
  const take = async (given) => {
    if (!given || busy) return;
    file = given;
    const tags = languages.map((l) => l.tag);
    const { catalog, tag } = await lookInto(given, tags);
    if (file !== given || signal.aborted) return;
    if (catalog && !catalog.tags.length) return back(`This project has none of its languages: ${catalog.others.map((t) => langName({ tag: t })).join(", ") || "it names none"}.`);
    if (catalog) return put(catalog.tags);
    if (tag) return put([tag]);
    if (languages.length === 1) return put(tags);
    paint(asking(given, languages));
    tile.querySelector("[data-into]").focus({ preventScroll: true });
  };

  tile.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.dataset.into) put([btn.dataset.into]);
    else if ("back" in btn.dataset) {
      back();
      tile.querySelector("[data-choose]").focus({ preventScroll: true });
    } else if ("choose" in btn.dataset) tile.querySelector("[data-chooser]").click();
  });
  tile.addEventListener("change", (e) => e.target.matches("[data-chooser]") && take(e.target.files[0]));
  const page = tile.closest(".page") || root;
  const over = (on) => (e) => {
    if (!tile.isConnected || !e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    tile.classList.toggle("is-over", on && !busy);
  };
  page.addEventListener("dragenter", over(true), { signal });
  page.addEventListener("dragover", over(true), { signal });
  page.addEventListener("dragleave", over(false), { signal });
  page.addEventListener(
    "drop",
    (e) => {
      over(false)(e);
      if (tile.isConnected) take(e.dataTransfer?.files?.[0]);
    },
    { signal },
  );
  root.querySelector('[data-bring="agent"]').addEventListener("click", () => agentSetupDialog(slug, { onKeys: () => onKeys() }));
  paint(idle());
}
