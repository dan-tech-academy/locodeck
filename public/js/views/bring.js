// A project without strings asks for the first ones: from a file, from a coding agent, or typed.
import { enc } from "../api.js";
import { navigate } from "../router.js";
import { html } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { chip } from "../ui/widgets.js";
import { stringsHref } from "./shared.js";
import { agentSetupDialog } from "./agent-setup.js";
import { handOver } from "./io.js";

// `typing` offers to type the first string, for a page that has no form for it itself.
export function bring(slug, { typing = true } = {}) {
  return html`<section class="bring${typing ? "" : " bring--two"}" aria-label="Bring your words">
    <a class="tile tile--lang l-peri in" style="--n: 0" href="#/p/${enc(slug)}/io" data-bring="file"><span class="shape shape--strong s-arch" aria-hidden="true">${icon("upload")}</span><h2 class="t-head">Drop a file</h2><p class="chips">${["JSON", "CSV", "PO", "XLIFF", "Android", "iOS", "Flutter"].map((f) => chip(f))}</p></a>
    <button type="button" class="tile tile--lang l-violet in" style="--n: 1" data-bring="agent"><span class="shape shape--strong s-cookie12" aria-hidden="true">${icon("bot")}</span><h2 class="t-head">Ask your agent</h2><p class="bubble bubble--me">Put my app in locodeck.</p></button>
    ${typing ? html`<a class="tile tile--lang l-lime in" style="--n: 2" href="${stringsHref(slug, { new: true })}"><span class="shape shape--strong s-clover" aria-hidden="true">${icon("pencil")}</span><h2 class="t-head">Type one</h2><p class="bring__type">Good morning<i></i></p></a>` : ""}
  </section>`;
}

// A file dropped on its tile goes straight to the files page. `onKeys` runs once the agent's strings
// are in.
export function wireBring(root, slug, { onKeys }) {
  const tile = root.querySelector('[data-bring="file"]');
  const over = (on) => (e) => {
    e.preventDefault();
    tile.classList.toggle("is-over", on);
  };
  tile.addEventListener("dragenter", over(true));
  tile.addEventListener("dragover", over(true));
  tile.addEventListener("dragleave", over(false));
  tile.addEventListener("drop", (e) => {
    over(false)(e);
    const [file] = e.dataTransfer?.files || [];
    if (!file) return;
    handOver(file);
    navigate(tile.getAttribute("href"));
  });
  root.querySelector('[data-bring="agent"]').addEventListener("click", () => agentSetupDialog(slug, { onKeys }));
}
