// What the signed-in person hears about: the emails for being named and for answers, those that help somebody
// start and the news, and the projects the bell and the emails tell of (worker/routes/notifications.ts).
import { api } from "../api.js";
import { t } from "../i18n.js";
import { getAuthConfig, getMe } from "../session.js";
import { patch, read } from "../store.js";
import { live } from "../writes.js";
import { html, setHtml } from "../ui/dom.js";
import { bones, pageBar, switchButton } from "../ui/widgets.js";
import { twinId } from "../team.js";
import { renewBell } from "./bell.js";
import { notStored } from "./shared.js";

const SETTINGS = "/v1/notifications/settings";
const LIST = "/v1/projects";

// about comments
const EMAILS = [
  ["mention", "notices.named"],
  ["reply", "notices.answered"],
];
// from an instance that writes to people who are new
const GUIDES = [
  ["guide", "notices.guide"],
  ["news", "notices.news"],
];

/**
 * Why no email about comments comes, and what helps; nothing while they do come. Either way proves the address. Where
 * other emails have switches beside it, it says which ones it means.
 */
export function emailHint(status, { email = "", email_code: code = false, guide_emails: guides = false } = {}) {
  if (status === "unavailable") return t(guides ? "notices.comments.noEmails" : "notices.noEmails");
  if (status !== "unconfirmed") return "";
  if (!code) return t(guides ? "notices.comments.byPassword" : "notices.byPassword");
  if (!email) return t(guides ? "notices.comments.byCodeToYou" : "notices.byCodeToYou");
  return t(guides ? "notices.comments.byCode" : "notices.byCode", { email });
}

const flip = ({ label, checked, attrs, note = "" }) =>
  html`<div class="set__flip"><b>${label}${note ? html` <span class="t-label">${note}</span>` : ""}</b>${switchButton({ checked, label: note ? `${label}, ${note}` : label, cls: "switch--lang", attrs })}</div>`;

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = () => [SETTINGS, LIST];

export async function render(ctx) {
  const { signal } = ctx;
  ctx.setTitle(t("toast.label"));
  setHtml(ctx.root, html`${pageBar({ title: t("toast.label") })}<div class="set" aria-busy="true"><section class="tile">${bones(2)}</section><section class="tile">${bones(3)}</section></div>`);
  const [me, config] = await Promise.all([getMe(), getAuthConfig()]);
  // the settings name projects by their ID alone, and leave out those that are paused
  const readAll = async () => {
    const [settings, { data }] = await Promise.all([read(SETTINGS, { signal }), read(LIST, { signal })]);
    return { settings, heard: data.filter((p) => p.slug in settings.projects) };
  };
  const { settings, heard } = await readAll();
  if (signal.aborted) return;

  const hint = emailHint(settings.email_status, { email: me.email, ...config });
  const emails = [...(settings.email_status === "unavailable" ? [] : EMAILS), ...(config.guide_emails ? GUIDES : [])];
  setHtml(
    ctx.root,
    html`${pageBar({ title: t("toast.label") })}
    <div class="set">
      <section class="tile tile--lang l-peri told" data-emails><h2 class="t-head">${t("word.email")}</h2>
        ${hint ? html`<p class="told__hint">${hint}</p>` : ""}
        ${emails.length ? html`<div class="set__flips">${emails.map(([kind, label]) => flip({ label: t(label), checked: settings.email[kind], attrs: `data-email="${kind}"` }))}</div>` : ""}
      </section>
      ${heard.length ? html`<section class="tile tile--lang l-mint told" data-projects><h2 class="t-head">${t("word.projects")}</h2><div class="set__flips">${heard.map((p, i) => flip({ label: p.name, note: twinId(p, heard), checked: settings.projects[p.slug] === "all", attrs: `data-project="${i}"` }))}</div></section>` : ""}
    </div>`,
  );

  // what a switch stands for in the settings, and what a press on it stores
  const isOn = (now, { email, project }) => (email ? now.email[email] : now.projects[heard[project].slug] === "all");
  const change = ({ email, project }, on) => (email ? { email: { [email]: on } } : { projects: { [heard[project].slug]: on ? "all" : "none" } });
  const switches = [...ctx.root.querySelectorAll('[role="switch"]')].map((button) => {
    const it = live({
      value: isOn(settings, button.dataset),
      show: (on) => button.setAttribute("aria-checked", String(on)),
      save: (on) => {
        const body = change(button.dataset, on);
        const sent = api(SETTINGS, { method: "PATCH", body });
        patch(SETTINGS, (kept) => void Object.entries(body).forEach(([part, now]) => Object.assign(kept[part], now)), sent);
        return sent;
      },
      // the bell tells of the chosen projects only
      saved: () => button.dataset.project && renewBell(),
      failed: (err) => notStored(err, t("oops.change"), signal),
    });
    button.addEventListener("click", () => it.set(!it.value), { signal });
    return [button, it];
  });

  const shape = (now) => JSON.stringify([now.settings.email_status, now.heard.map((p) => [p.slug, p.name])]);
  ctx.renew = async () => {
    const now = await readAll();
    if (shape(now) !== shape({ settings, heard })) return false;
    for (const [button, it] of switches) it.renew(isOn(now.settings, button.dataset));
  };
}
