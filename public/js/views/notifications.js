// What the signed-in person hears about: the emails for being named and for answers, and the projects the
// bell and the emails tell of (worker/routes/notifications.ts).
import { api } from "../api.js";
import { getAuthConfig, getMe, listProjects } from "../session.js";
import { html, setHtml } from "../ui/dom.js";
import { toastError } from "../ui/toast.js";
import { bones, pageBar, switchButton } from "../ui/widgets.js";
import { twinId } from "../team.js";
import { renewBell } from "./bell.js";

const EMAILS = [
  ["mention", "When I’m named"],
  ["reply", "When I’m answered"],
];

/** Why no email comes, and what helps; nothing while they do come. Either way proves the address. */
export function emailHint(status, { email = "", email_code: code = false } = {}) {
  if (status === "unavailable") return "No emails are sent from here. The bell has everything.";
  if (status !== "unconfirmed") return "";
  return code ? `To get them, log in once with a code sent to ${email || "your address"}.` : "To get them, set a new password by email.";
}

const flip = ({ label, checked, attrs, note = "" }) =>
  html`<div class="set__flip"><b>${label}${note ? html` <span class="t-label">${note}</span>` : ""}</b>${switchButton({ checked, label: note ? `${label}, ${note}` : label, cls: "switch--lang", attrs })}</div>`;

export async function render(ctx) {
  const { signal } = ctx;
  ctx.setTitle("Notifications");
  setHtml(ctx.root, html`${pageBar({ title: "Notifications" })}<div class="set" aria-busy="true"><section class="tile">${bones(2)}</section><section class="tile">${bones(3)}</section></div>`);
  const [settings, projects, me, config] = await Promise.all([api("/v1/notifications/settings", { signal }), listProjects(), getMe(), getAuthConfig()]);
  if (signal.aborted) return;

  const hint = emailHint(settings.email_status, { email: me.email, ...config });
  // the settings name projects by their ID alone, and leave out those that are paused
  const heard = projects.filter((p) => p.slug in settings.projects);
  setHtml(
    ctx.root,
    html`${pageBar({ title: "Notifications" })}
    <div class="set">
      <section class="tile tile--lang l-peri told" data-emails><h2 class="t-head">Email</h2>
        ${hint ? html`<p class="told__hint">${hint}</p>` : ""}
        ${settings.email_status === "unavailable" ? "" : html`<div class="set__flips">${EMAILS.map(([kind, label]) => flip({ label, checked: settings.email[kind], attrs: `data-email="${kind}"` }))}</div>`}
      </section>
      ${heard.length ? html`<section class="tile tile--lang l-mint told" data-projects><h2 class="t-head">Projects</h2><div class="set__flips">${heard.map((p, i) => flip({ label: p.name, note: twinId(p, heard), checked: settings.projects[p.slug] === "all", attrs: `data-project="${i}"` }))}</div></section>` : ""}
    </div>`,
  );

  // Presses on one switch are sent one after another, and the last one counts.
  const under = new Map();
  ctx.root.addEventListener(
    "click",
    async (e) => {
      const button = e.target.closest('[role="switch"]');
      if (!button) return;
      const { email, project } = button.dataset;
      const slug = project === undefined ? "" : heard[Number(project)].slug;
      const on = button.getAttribute("aria-checked") !== "true";
      button.setAttribute("aria-checked", String(on));
      const send = () => api("/v1/notifications/settings", { method: "PATCH", body: email ? { email: { [email]: on } } : { projects: { [slug]: on ? "all" : "none" } } });
      const mine = (under.get(button) || Promise.resolve()).then(send);
      under.set(button, mine.catch(() => {}));
      try {
        await mine;
        // the bell tells of the chosen projects only
        if (slug) renewBell();
      } catch (err) {
        if (signal.aborted) return;
        // a press that came after this one has its own say
        if (button.getAttribute("aria-checked") === String(on)) button.setAttribute("aria-checked", String(!on));
        toastError(err, "Didn’t change");
      }
    },
    { signal },
  );
}
