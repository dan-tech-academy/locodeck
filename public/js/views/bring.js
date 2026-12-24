// A project without strings asks for all of them at once: from a file, which goes in right here, or
// from a coding agent.
import { api, projectPath } from "../api.js";
import { plural, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { langClass, langShape, tagLabel, wave } from "../ui/look.js";
import { chip, errorBox, showErrorBox } from "../ui/widgets.js";
import { langName, languageOffers } from "./shared.js";
import { agentSetupDialog } from "./agent-setup.js";
import { fileInput, importFile, languageInName, leftOutNote, lookInto, staysOut } from "./io.js";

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
const partly = (sum, others, shut) =>
  html`${wave(100, "xl")}<span class="shape shape--strong s-cookie12" aria-hidden="true">${icon("check")}</span><div class="bring__say"><h2 class="t-head" tabindex="-1">${plural(sum.total_entries, "string")} in</h2>${others.length ? html`<p class="t-sub">${staysOut(others, shut)}</p>` : ""}${leftOutNote(sum.left_out)}<button type="button" class="btn btn--lang btn--lg" data-on>${icon("arrow-right")}<span>Go on</span></button></div>`;

const namesOf = (tags) => tags.map((tag) => langName({ tag })).join(", ");

// A file can be dropped anywhere on the page, for one of `languages`. `others` are those of the project
// that whoever drops it may not write, and with `mayAdd` the project gets a language it has not. `onKeys`
// runs once the strings of a file or of the agent are in; of a file it gets how many.
export function wireBring(root, slug, { languages, others: shut = [], mayAdd = true, signal, onKeys }) {
  const tile = root.querySelector('[data-bring="file"]');
  let file = null;
  let fresh = null;
  let busy = false;
  const paint = (markup) => setHtml(tile, markup);
  const back = (err = null) => {
    file = null;
    busy = false;
    paint(idle());
    showErrorBox(tile.querySelector(".oops"), err);
  };

  // `others` are languages of the file that stay out, and `fresh` one that the project gets for it.
  const put = async (tags, { others = [], fresh = null } = {}) => {
    busy = true;
    paint(sending(file));
    try {
      if (fresh) {
        await api(projectPath(slug, "/languages"), { method: "POST", body: { tag: fresh.tag, name: fresh.name } });
        languages = [...languages, fresh];
      }
      const sum = await importFile(slug, file, { tags, going: () => !signal.aborted });
      if (!sum) return;
      // what the project has no place for is said before the page moves on
      if ((!sum.left_out.length && !others.length) || !tile.isConnected) return onKeys(sum.total_entries);
      paint(partly(sum, others, shut));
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
    if (catalog && !catalog.tags.length) return back(`${shut.length ? "You can write none" : "This project has none"} of its languages: ${namesOf(catalog.others) || "it names none"}.`);
    if (catalog) return put(catalog.tags, { others: catalog.others });
    if (tag) return put([tag]);
    // a name can tell a language that the project does not have, also one much like one it has (zh-CN
    // beside zh-Hans, en-GB beside en-US): which of them it is for is not ours to say
    const named = languageInName(given.name, languageOffers("", { exclude: tags }).map((o) => o.tag));
    fresh = mayAdd && named && !tags.includes(named) && languageOffers(named, { first: [named] }).find((o) => o.tag === named);
    if (languages.length === 1 && !fresh && (mayAdd || !named)) return put(tags);
    paint(asking(given, fresh ? [fresh, ...languages] : languages));
    tile.querySelector("[data-into]").focus({ preventScroll: true });
  };

  tile.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    if (btn.dataset.into) put([btn.dataset.into], { fresh: fresh?.tag === btn.dataset.into ? fresh : null });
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
