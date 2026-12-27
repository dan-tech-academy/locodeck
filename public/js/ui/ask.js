// A page that asks one question: what it is at the left, and at the right a picture of it that
// answers when the person does. Used by the consent pages, invites and account deletion.
import { t } from "../i18n.js";
import { brand } from "../site.js";
import { el, html } from "./dom.js";
import { langShape, langClass, personShape } from "./look.js";
import { arrive, partWith } from "./motion.js";

// title, body and actions are markup. `home: false` keeps the logo from leading away, on a page
// another program waits for. `stageClass` names the picture (is-meet, is-term, is-deck, is-mark).
export function askPage({ palette, title, body = "", actions = "", foot = "", stage = "", stageClass = "is-mark", home = true }) {
  return html`<div class="ask l-${palette}" data-frame="ask">
    <section class="tile ask__say" aria-labelledby="ask-title">
      ${brand({ href: home ? "#/" : "" })}
      <div class="ask__q" data-part><h1 class="t-hero" id="ask-title" tabindex="-1">${title}</h1>${body}</div>
      ${actions ? html`<div class="row ask__do" data-part>${actions}</div>` : ""}
      ${foot}
    </section>
    <section class="ask__stage ${stageClass}" aria-hidden="true" data-part="${stageClass}">${stage}</section>
  </div>`;
}

// Puts such a page into `root`, where another question may stand: its frame stays then, and a picture of the same
// kind too, so that it can move from one answer to the next.
export function ask(root, parts) {
  const next = el(askPage(parts));
  const old = root.querySelector(".ask");
  if (!old) return root.replaceChildren(next);
  const [say, stage] = old.children;
  const [nextSay, nextStage] = next.children;
  partWith(say, "fade");
  old.className = next.className;
  say.replaceWith(nextSay);
  for (const part of nextSay.querySelectorAll("[data-part]")) arrive(part);
  answerStage(root, "");
  if (stage.className !== nextStage.className) stage.replaceWith(nextStage);
  else if (stage.innerHTML !== nextStage.innerHTML) stage.innerHTML = nextStage.innerHTML;
}

// Which account answers, and the way to another one.
export function askMe(me, { switchable = true } = {}) {
  return html`<div class="row row--tight ask__me">${personShape(me)}<span class="truncate">${me?.email || t("me.account")}</span>${
    switchable ? html`<button type="button" class="btn btn--text btn--sm" data-action="switch">${t("do.switch")}</button>` : ""
  }</div>`;
}

// The picture answers: is-yes or is-no, or neither again.
export function answerStage(root, answer) {
  const stage = root.querySelector(".ask__stage");
  stage?.classList.toggle("is-yes", answer === "yes");
  stage?.classList.toggle("is-no", answer === "no");
}

// One line in one language: its shape, then the text.
export function langLine(tag, text) {
  return html`<p class="hi ${langClass(tag)}">${langShape(tag, { own: false })}<span lang="${tag}">${text}</span></p>`;
}
