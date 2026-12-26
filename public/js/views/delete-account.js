// Delete the account: what goes, then the password, then once more "Sure?". An account without a
// password asks for a code by email instead, or for Google or GitHub. Nothing comes back.
import { api, enc, projectPath, setToken } from "../api.js";
import { rich, t } from "../i18n.js";
import { doorButton, doors, leaveBy, providerName, takeConfirmation } from "../providers.js";
import { clearSession, forgetPlaces, getAuthConfig, getMe } from "../session.js";
import { read } from "../store.js";
import { navigate } from "../router.js";
import { isMemberProject, ownedProjects } from "../team.js";
import { planName } from "../plans.js";
import { answerStage, askPage, askMe } from "../ui/ask.js";
import { html, initials, renewHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { personLook } from "../ui/look.js";
import { chip, errorBox, setBusy, showErrorBox, sure } from "../ui/widgets.js";
import { toast } from "../ui/toast.js";
import { fieldError, markField, passwordField, wirePassword } from "./auth.js";
import { askForCode, codeField, forgetCode, keptCode, wireCode } from "./email-code.js";

const SHOWN = 5;

// A paid plan that is still running, by name.
const paidPlan = (billing) => (billing?.subscription && billing.plan?.id && billing.plan.id !== "free" ? billing.plan.name || planName(billing.plan.id) : "");

const projectLine = (p) => {
  const look = personLook(p.slug);
  return html`<p class="hi l-${look.palette}"><span class="shape s-${look.shape}"><span>${initials(p.name || p.slug)}</span></span><span>${p.name || p.slug}</span></p>`;
};

// ---------- who asks ----------
// Each way draws into `slot` and returns `read()`, which gives what the API wants to see, or null after
// saying what is missing, and `refused(error)`, which tells whether it said what was wrong itself. The
// Delete button is hidden until there is something to send with it.

function byPassword({ form, slot, signal }) {
  slot.innerHTML = String(html`${passwordField({ label: t("deleteAccount.yourPassword") })}${fieldError("password")}`);
  const password = wirePassword(form, signal);
  password.addEventListener("input", () => markField(form, password, ""), { signal });
  password.focus({ preventScroll: true });
  return {
    read() {
      if (markField(form, password, password.value ? "" : t("auth.needPassword"))) return { password: password.value };
      password.focus();
      return null;
    },
    refused(err) {
      if (err.details?.field !== "password") return false;
      markField(form, password, t("deleteAccount.wrongPassword"));
      password.focus();
      password.select();
      return true;
    },
  };
}

function byCode({ form, slot, submit, formError, email, signal }) {
  const purpose = "delete";
  let asked = null;
  let field = null;
  const offer = (message = null) => {
    submit.hidden = true;
    slot.innerHTML = String(html`<button type="button" class="btn btn--primary btn--xl btn--wide" data-send>${t("auth.sendCode")}</button>`);
    showErrorBox(formError, message);
    const button = slot.firstElementChild;
    button.addEventListener(
      "click",
      async () => {
        showErrorBox(formError, null);
        setBusy(button, true, t("doing.sending"));
        try {
          asked = await askForCode({ email }, purpose);
          if (!signal.aborted) wait();
        } catch (err) {
          if (signal.aborted) return;
          setBusy(button, false);
          showErrorBox(formError, err);
        }
      },
      { signal },
    );
  };
  const wait = () => {
    slot.innerHTML = String(html`<p class="t-sub">${rich("emailCode.onWay", { email, b: (words) => html`<strong>${words}</strong>` })}</p>${codeField()}<button type="button" class="btn btn--text btn--sm" data-back>${t("emailCode.notThere")}</button>`);
    submit.hidden = false;
    // Enter after the last digit must not be the answer to "Sure?"
    field = wireCode(form, signal, { auto: false });
    field.input.focus({ preventScroll: true });
    if (asked.note) showErrorBox(formError, asked.note);
    slot.querySelector("[data-back]").addEventListener("click", () => offer(), { signal });
  };
  asked = keptCode(purpose);
  if (asked?.email === email) wait();
  else offer();
  return {
    read() {
      const code = field.read();
      return code && { request: asked.request, code };
    },
    refused(err) {
      if (err.code === "wrong_code") field.again(err.message);
      else if (err.code === "expired") {
        forgetCode();
        offer(err.message);
      } else return false;
      return true;
    },
  };
}

// `proof` is what one of them answered a moment ago, and works once.
function byProvider({ slot, submit, formError, open, proof, signal }) {
  const offer = () => {
    submit.hidden = true;
    slot.innerHTML = open.map((id) => String(doorButton(id, t("deleteAccount.confirmWith", { name: providerName(id) })))).join("");
  };
  slot.classList.add("doors");
  slot.addEventListener(
    "click",
    (e) => {
      const door = e.target.closest("[data-door]");
      if (door) leaveBy(door, { purpose: "delete" }, signal).catch((err) => showErrorBox(formError, err));
    },
    { signal },
  );
  if (proof) slot.innerHTML = String(html`<p>${chip(t("deleteAccount.confirmedWith", { name: providerName(proof.provider) }), "good", { icon: "check" })}</p>`);
  else offer();
  return {
    read: () => proof,
    refused() {
      offer();
      return false;
    },
  };
}

// Neither a password, nor email codes, nor a provider that is still set up here.
function byNothing({ slot, submit, canReset }) {
  submit.hidden = true;
  slot.innerHTML = String(canReset ? html`<p>${t("deleteAccount.passwordFirst")}</p><a class="btn btn--primary btn--xl btn--wide" href="#/forgot">${t("ways.setPassword")}</a>` : html`<p>${t("deleteAccount.noWay")}</p>`);
  return { read: () => null, refused: () => false };
}

// ---------- the page ----------

const LIST = "/v1/projects";
const METHODS = "/v1/auth/methods";
const TEAM = "/v1/team";
const BILLING = "/v1/billing";

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = async () => {
  const [{ billing }, { data }] = await Promise.all([getAuthConfig(), read(LIST)]);
  return [LIST, METHODS, TEAM, ...(billing ? [BILLING] : []), ...ownedProjects(data).map((p) => projectPath(p.slug))];
};

export async function render(ctx) {
  ctx.setTitle(t("shell.deleteAccount"));
  const { signal } = ctx;
  const proof = takeConfirmation();
  const [me, config, ways, all] = await Promise.all([getMe(), getAuthConfig(), read(METHODS, { signal }), doors()]);
  const open = all.map((p) => p.id).filter((id) => ways.providers.some((p) => p.provider === id));
  // what goes with the account
  const readAll = async () => {
    const [{ data: projects }, team, billing] = await Promise.all([
      read(LIST, { signal }),
      read(TEAM, { signal }).catch(() => null),
      config.billing ? read(BILLING, { signal }).catch(() => null) : null,
    ]);
    const owned = ownedProjects(projects);
    const details = await Promise.all(owned.map((p) => read(projectPath(p.slug), { signal }).catch(() => null)));
    // a number only when every project was read
    const strings = details.every(Boolean) ? details.reduce((n, p) => n + p.key_count, 0) : 0;
    return { owned, strings, people: team?.members?.length || 0, plan: paidPlan(billing), guest: projects.some(isMemberProject) };
  };
  const { owned, strings, people, plan, guest } = await readAll();
  if (signal.aborted) return;
  const goes = ({ owned, strings, people, plan }) => html`
          ${owned.length ? chip(t("deleteAccount.projects", { n: owned.length }), "lang", { icon: "folder" }) : ""}
          ${strings ? chip(t("deleteAccount.strings", { n: strings }), "lang", { icon: "strings" }) : ""}
          ${people ? chip(t("deleteAccount.people", { n: people }), "lang", { icon: "users" }) : ""}
          ${plan ? chip(t("deleteAccount.plan", { plan }), "warn", { icon: "credit-card" }) : ""}`;
  ctx.renew = async () => {
    renewHtml(ctx.root.querySelector("[data-goes]"), goes(await readAll()));
  };

  ctx.root.innerHTML = String(
    askPage({
      palette: "coral",
      title: t("deleteAccount.ask"),
      body: html`<div class="chips" data-goes>${goes({ owned, strings, people, plan })}</div>
        <p>${t("deleteAccount.all")}${guest ? ` ${t("deleteAccount.stays")}` : ""}</p>
        <form class="auth" id="delete-form" novalidate><div class="auth__proof" data-proof></div>${errorBox({ attrs: "data-form-error" })}</form>`,
      actions: html`<button type="submit" form="delete-form" class="btn btn--danger btn--xl"><span>${t("do.delete")}</span></button><a class="btn btn--text btn--xl" href="#/projects">${t("deleteAccount.keep")}</a>${
        owned.length ? html`<a class="btn btn--text btn--lg" href="${owned.length === 1 ? `#/p/${enc(owned[0].slug)}/io` : "#/projects"}">${icon("download")}<span>${t("deleteAccount.export")}</span></a>` : ""
      }`,
      foot: askMe(me, { switchable: false }),
      stage: owned.length
        ? html`${owned.slice(0, SHOWN).map(projectLine)}${owned.length > SHOWN ? html`<p class="hi l-off"><span class="shape s-cookie12"><span>+${owned.length - SHOWN}</span></span><span>${t("deleteAccount.more")}</span></p>` : ""}`
        : html`<span class="shape s-sunny">${icon("trash")}</span>`,
      stageClass: owned.length ? "is-deck" : "is-mark",
    }),
  );

  const form = ctx.root.querySelector("form");
  const submit = ctx.root.querySelector('[type="submit"]');
  const formError = form.querySelector("[data-form-error]");
  const ask = ways.password ? byPassword : ways.email_code ? byCode : open.length ? byProvider : byNothing;
  const owner = ask({ form, submit, formError, slot: form.querySelector("[data-proof]"), signal: ctx.signal, email: ways.email, open, proof, canReset: config.password_reset });

  // while the button asks "Sure?", the picture shows what the answer does
  const watch = new MutationObserver(() => answerStage(ctx.root, submit.classList.contains("is-armed") || submit.dataset.busy ? "no" : ""));
  watch.observe(submit, { attributes: true, attributeFilter: ["class", "data-busy"] });
  ctx.signal.addEventListener("abort", () => watch.disconnect(), { once: true });

  let running = false;
  form.addEventListener(
    "submit",
    async (e) => {
      e.preventDefault();
      if (running || submit.hidden) return;
      const body = owner.read();
      if (!body) return;
      submit.focus({ preventScroll: true });
      if (!sure(submit, t("deleteAccount.everything"))) return;
      running = true;
      showErrorBox(formError, null);
      setBusy(submit, true, t("doing.deleting"));
      try {
        await api("/v1/me", { method: "DELETE", body });
        forgetCode();
        forgetPlaces();
        clearSession();
        setToken("");
        toast(t("deleteAccount.gone"), { type: "info" });
        navigate("#/", { replace: true });
      } catch (err) {
        if (ctx.signal.aborted) return;
        running = false;
        setBusy(submit, false);
        if (!owner.refused(err)) showErrorBox(formError, err);
      }
    },
    { signal: ctx.signal },
  );
}
