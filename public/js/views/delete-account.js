// Delete the account: what goes, then the password, then once more "Sure?". Nothing comes back.
import { api, enc } from "../api.js";
import { clearSession, forgetPlaces, getAuthConfig, getBilling, getMe, getProject, listProjects } from "../session.js";
import { setToken } from "../api.js";
import { navigate } from "../router.js";
import { isMemberProject, ownedProjects } from "../team.js";
import { planName } from "../plans.js";
import { answerStage, askPage, askMe } from "../ui/ask.js";
import { html, initials, plural } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { personLook } from "../ui/look.js";
import { chip, errorBox, setBusy, showErrorBox, sure } from "../ui/widgets.js";
import { toast } from "../ui/toast.js";
import { fieldError, markField, passwordField, wirePassword } from "./auth.js";

const SHOWN = 5;

// A paid plan that is still running, by name.
const paidPlan = (billing) => (billing?.subscription && billing.plan?.id && billing.plan.id !== "free" ? billing.plan.name || planName(billing.plan.id) : "");

const projectLine = (p) => {
  const look = personLook(p.slug);
  return html`<p class="hi l-${look.palette}"><span class="shape s-${look.shape}"><span>${initials(p.name || p.slug)}</span></span><span>${p.name || p.slug}</span></p>`;
};

export async function render(ctx) {
  ctx.setTitle("Delete account");
  const [me, projects, config, team] = await Promise.all([getMe(), listProjects({ force: true }), getAuthConfig(), api("/v1/team", { signal: ctx.signal }).catch(() => null)]);
  const owned = ownedProjects(projects);
  const [billing, ...details] = await Promise.all([config.billing ? getBilling().catch(() => null) : null, ...owned.map((p) => getProject(p.slug).catch(() => null))]);
  if (ctx.signal.aborted) return;
  // a number only when every project was read
  const strings = details.every(Boolean) ? details.reduce((n, p) => n + p.key_count, 0) : 0;
  const people = team?.members?.length || 0;
  const plan = paidPlan(billing);
  const guest = projects.some(isMemberProject);

  ctx.root.innerHTML = String(
    askPage({
      palette: "coral",
      title: "Delete your account?",
      body: html`<div class="chips">
          ${owned.length ? chip(plural(owned.length, "project"), "lang", { icon: "folder" }) : ""}
          ${strings ? chip(plural(strings, "string"), "lang", { icon: "strings" }) : ""}
          ${people ? chip(`${plural(people, "person", "people")} ${people === 1 ? "loses" : "lose"} access`, "lang", { icon: "users" }) : ""}
          ${plan ? chip(`${plan} ends now, no refund`, "warn", { icon: "credit-card" }) : ""}
        </div>
        <p>All of it goes at once, and nothing brings it back.${guest ? " What you wrote in other people’s projects stays, without your name." : ""}</p>
        <form class="auth" id="delete-form" novalidate>${passwordField({ label: "Your password" })}${fieldError("password")}${errorBox({ attrs: "data-form-error" })}</form>`,
      actions: html`<button type="submit" form="delete-form" class="btn btn--danger btn--xl"><span>Delete</span></button><a class="btn btn--text btn--xl" href="#/projects">Keep it</a>${
        owned.length ? html`<a class="btn btn--text btn--lg" href="${owned.length === 1 ? `#/p/${enc(owned[0].slug)}/io` : "#/projects"}">${icon("download")}<span>Export first</span></a>` : ""
      }`,
      foot: askMe(me, { switchable: false }),
      stage: owned.length
        ? html`${owned.slice(0, SHOWN).map(projectLine)}${owned.length > SHOWN ? html`<p class="hi l-off"><span class="shape s-cookie12"><span>+${owned.length - SHOWN}</span></span><span>more</span></p>` : ""}`
        : html`<span class="shape s-sunny">${icon("trash")}</span>`,
      stageClass: owned.length ? "is-deck" : "is-mark",
    }),
  );

  const form = ctx.root.querySelector("form");
  const submit = ctx.root.querySelector('[type="submit"]');
  const formError = form.querySelector("[data-form-error]");
  const password = wirePassword(form, ctx.signal);
  password.addEventListener("input", () => markField(form, password, ""), { signal: ctx.signal });
  password.focus({ preventScroll: true });

  // while the button asks "Sure?", the picture shows what the answer does
  const watch = new MutationObserver(() => answerStage(ctx.root, submit.classList.contains("is-armed") || submit.dataset.busy ? "no" : ""));
  watch.observe(submit, { attributes: true, attributeFilter: ["class", "data-busy"] });
  ctx.signal.addEventListener("abort", () => watch.disconnect(), { once: true });

  let running = false;
  form.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      if (running) return;
      if (!markField(form, password, password.value ? "" : "Enter your password")) return password.focus();
      submit.focus({ preventScroll: true });
      if (!sure(submit, "Delete your account and everything in it")) return;
      running = true;
      showErrorBox(formError, null);
      setBusy(submit, true, "Deleting");
      try {
        await api("/v1/me", { method: "DELETE", body: { password: password.value } });
        forgetPlaces();
        clearSession();
        setToken("");
        toast("Your account is gone", { type: "info" });
        navigate("#/", { replace: true });
      } catch (err) {
        if (ctx.signal.aborted) return;
        running = false;
        setBusy(submit, false);
        if (err.details?.field === "password") {
          markField(form, password, "Wrong password");
          password.focus();
          password.select();
        } else showErrorBox(formError, err);
      }
    },
    { signal: ctx.signal },
  );
}
