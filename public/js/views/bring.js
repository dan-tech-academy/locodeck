// A project without strings asks for all of them at once: from a file, which goes in right here once it has
// shown what it is, or from a coding agent.
import { api, projectPath } from "../api.js";
import { t } from "../i18n.js";
import { html } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { wave } from "../ui/look.js";
import { enter } from "../ui/motion.js";
import { chip, errorBox, showErrorBox } from "../ui/widgets.js";
import { languageOffers } from "./shared.js";
import { agentSetupDialog } from "./agent-setup.js";
import { KINDS, fileInput, fileLook, importFile, land, languageInName, leftOutNote, pour, staysOut } from "./file-in.js";

export const bring = () => html`<section class="bring" aria-label="${t("bring.label")}">
    <div class="tile tile--lang l-peri in" style="--n: 0" data-bring="file"></div>
    <button type="button" class="tile tile--lang l-violet in" style="--n: 1" data-bring="agent"><span class="shape shape--strong s-cookie12" aria-hidden="true">${icon("bot")}</span><span class="bring__say"><b class="t-head">${t("bring.agent")}</b><span class="bubble bubble--me">${t("bring.agentSays")}</span></span></button>
  </section>`;

const arch = html`<span class="shape shape--strong s-arch" aria-hidden="true">${icon("upload")}</span>`;

const idle = () =>
  html`<button type="button" class="bring__go" data-choose>${arch}<span class="bring__say"><b class="t-head">${t("bring.file")}</b><span class="chips">${KINDS.map((f) => chip(f))}</span></span></button>${fileInput}`;
const sending = (file) => html`${wave(20, "xl")}${arch}<div class="bring__say" role="status"><b class="t-head">${file.name}</b><span class="wiggle" aria-hidden="true"></span><span class="sr-only">${t("doing.importing")}</span></div>`;
const ready = (file) =>
  html`<div class="bring__say"><h2 class="t-head" tabindex="-1">${file.name}</h2><div data-look></div>${errorBox({ box: true })}<button type="button" class="btn btn--lang btn--lg" data-go></button></div><button type="button" class="btn btn--text btn--icon bring__no" data-back aria-label="${t("files.another")}">${icon("x")}</button>`;
const partly = (sum, others, shut) =>
  html`${wave(100, "xl")}<span class="shape shape--strong s-cookie12" aria-hidden="true">${icon("check")}</span><div class="bring__say"><h2 class="t-head" tabindex="-1">${t("bring.done", { n: sum.total_entries })}</h2>${others.length ? html`<p class="t-sub">${staysOut(others, shut)}</p>` : ""}${leftOutNote(sum.left_out)}<button type="button" class="btn btn--lang btn--lg" data-on>${icon("arrow-right")}<span>${t("bring.goOn")}</span></button></div>`;

// A file can be dropped anywhere on the page, for one of `languages`. `others` are those of the project
// that whoever drops it may not write, and with `mayAdd` the project gets a language it has not. `onKeys`
// runs once the strings of a file or of the agent are in; of a file it gets how many.
export function wireBring(root, slug, { languages, others: shut = [], mayAdd = true, signal, onKeys }) {
  const tile = root.querySelector('[data-bring="file"]');
  let busy = false;
  const paint = (markup) => pour(tile, markup);
  // a name can tell a language that the project does not have, also one much like one it has (zh-CN beside
  // zh-Hans, en-GB beside en-US): which of them it is for is not ours to say
  const offer = (name) => {
    const tags = languages.map((l) => l.tag);
    const named = mayAdd && languageInName(name, languageOffers("", { exclude: tags }).map((o) => o.tag));
    return (named && !tags.includes(named) && languageOffers(named, { first: [named] }).find((o) => o.tag === named)) || null;
  };
  const look = fileLook({ slug, mine: () => languages, shut: () => shut, offer, signal, paint: () => paintLook() });
  function paintLook() {
    if (!tile.isConnected) return;
    if (!tile.querySelector("[data-look]")) paint(ready(look.file));
    look.show(tile.querySelector("[data-look]"));
    const go = tile.querySelector("[data-go]");
    go.textContent = look.label();
    go.disabled = !look.ready && !look.stuck;
    showErrorBox(tile.querySelector(".oops"), look.error);
  }
  const back = () => {
    look.drop();
    busy = false;
    paint(idle());
  };

  const put = async () => {
    const { file, format, total, others, fresh } = look;
    const tags = look.tags();
    look.settle();
    busy = true;
    paint(sending(file));
    const water = tile.querySelector(".wave").style;
    try {
      if (fresh) {
        await api(projectPath(slug, "/languages"), { method: "POST", body: { tag: fresh.tag, name: fresh.name } });
        languages = [...languages, fresh];
      }
      const sum = await importFile(slug, file, { format, tags, total, going: () => !signal.aborted, onStep: (part) => water.setProperty("--level", 20 + Math.round(part * 80)) });
      if (!sum) return;
      // what the project has no place for is said before the page moves on
      if ((!sum.left_out.length && !others.length) || !tile.isConnected) return onKeys(sum.total_entries);
      paint(partly(sum, others, shut));
      enter(tile.querySelector(".shape"), "pop");
      tile.querySelector("h2").focus({ preventScroll: true });
      tile.querySelector("[data-on]").addEventListener("click", () => onKeys(sum.total_entries));
    } catch (err) {
      if (signal.aborted) return;
      // the file is still here, to go again as it is or as something else
      busy = false;
      paintLook();
      showErrorBox(tile.querySelector(".oops"), err);
    }
  };
  const take = async (given, drop = null) => {
    if (!given || busy) return;
    look.drop();
    tile.querySelector("[data-look]")?.remove();
    const looked = look.take(given);
    land(tile.querySelector("h2"), drop);
    tile.querySelector("h2").focus({ preventScroll: true });
    await looked;
    if (look.file !== given || signal.aborted || !document.activeElement.matches("[data-bring] h2")) return;
    tile.querySelector(look.ready ? "[data-go]" : look.format ? "[data-look] [data-tag]" : "[data-format-of]")?.focus({ preventScroll: true });
    tile.querySelector("[data-go]").scrollIntoView({ block: "nearest" });
  };

  tile.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || look.press(btn)) return;
    if ("go" in btn.dataset) look.stuck ? look.again() : put();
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
      if (tile.isConnected) take(e.dataTransfer?.files?.[0], e);
    },
    { signal },
  );
  root.querySelector('[data-bring="agent"]').addEventListener("click", () => agentSetupDialog(slug, { onKeys: () => onKeys() }));
  paint(idle());
}
