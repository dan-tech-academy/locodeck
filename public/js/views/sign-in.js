// The ways into the signed-in person's account: password, code by email, Google and GitHub. One is
// always left (worker/identities.ts).
import { api } from "../api.js";
import { listOf, t } from "../i18n.js";
import { doors, leaveBy, providerName } from "../providers.js";
import { navigate } from "../router.js";
import { getAuthConfig } from "../session.js";
import { patch, read } from "../store.js";
import { fmtDay, html, renewHtml, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, bones, chip, pageBar, setBusy, sure } from "../ui/widgets.js";

const METHODS = "/v1/auth/methods";

/** What the page is drawn from, which app.js reads before it shows the page and again behind it. */
export const needs = () => [METHODS];

const way = ({ glyph, shape, title, line, end }) =>
  html`<li><span class="shape s-${shape}" aria-hidden="true">${icon(glyph)}</span><span class="grow"><b>${title}</b>${line ? html`<span class="t-label">${line}</span>` : ""}</span>${end}</li>`;

export async function render(ctx) {
  ctx.setTitle(t("shell.signIn"));
  setHtml(ctx.root, html`${pageBar({ title: t("shell.signIn") })}<section class="tile list ways-in" aria-label="${t("ways.label")}" data-ways>${bones(3)}</section>`);
  const tile = ctx.root.querySelector("[data-ways]");
  const [config, open, first] = await Promise.all([getAuthConfig(), doors(), read(METHODS, { signal: ctx.signal })]);
  if (ctx.signal.aborted) return;
  let ways = first;

  const providerRow = (id) => {
    const mine = ways.providers.find((p) => p.provider === id);
    const name = providerName(id);
    return way({
      glyph: id,
      shape: `${id === "google" ? "circle" : "square"} shape--door`,
      title: name,
      line: mine ? t("ways.since", { name: mine.label, day: fmtDay(mine.connected_at) }) : "",
      end: mine
        ? html`<button type="button" class="btn btn--text" data-off="${id}" aria-label="${t("ways.disconnectFrom", { name })}"><span>${t("do.disconnect")}</span></button>`
        : html`<button type="button" class="btn btn--primary" data-door="${id}" aria-label="${t("ways.connectTo", { name })}"><span>${t("do.connect")}</span></button>`,
    });
  };
  const paint = () => {
    const connected = ways.providers.map((p) => p.provider);
    const providers = [...new Set([...open.map((p) => p.id), ...connected])];
    renewHtml(
      tile,
      html`<ul>
        ${providers.map(providerRow)}
        ${ways.email_code ? way({ glyph: "mail", shape: "sunny l-amber", title: t("ways.code"), line: ways.email, end: chip(t("ways.on"), "good") }) : ""}
        ${way({
          glyph: "lock",
          shape: "cookie6 l-mint",
          title: t("word.password"),
          line: config.password_reset && connected.length ? t("ways.resets", { names: listOf(connected.map(providerName)) }) : "",
          end: config.password_reset
            ? html`<button type="button" class="btn" data-password aria-label="${t(ways.password ? "ways.changePassword" : "ways.setPassword")}"><span>${t(ways.password ? "do.change" : "ways.setOne")}</span></button>`
            : chip(t(ways.password ? "ways.on" : "ways.off"), ways.password ? "good" : ""),
        })}
      </ul>`,
    );
  };
  paint();
  ctx.renew = async () => {
    ways = await read(METHODS, { signal: ctx.signal });
    paint();
  };

  tile.addEventListener(
    "click",
    async (e) => {
      const button = e.target.closest("button");
      if (!button || button.dataset.busy) return;
      const { door, off } = button.dataset;
      if (off && !sure(button, t("ways.disconnectFrom", { name: providerName(off) }))) return;
      try {
        if (door && !ways.can_connect) return navigate(`#/connect/${door}`);
        if (door) return await leaveBy(button, { purpose: "connect", email: ways.email }, ctx.signal);
        setBusy(button, true);
        if (off) {
          ways = await api(`/v1/auth/methods/${off}`, { method: "DELETE", signal: ctx.signal });
          patch(METHODS, () => ways);
          setBusy(button, false);
          paint();
          tile.querySelector(`[data-door="${off}"]`)?.focus({ preventScroll: true });
          announce(t("ways.disconnected", { name: providerName(off) }));
        } else {
          await api("/v1/auth/password/forgot", { method: "POST", body: { email: ways.email }, signal: ctx.signal });
          setBusy(button, false);
          toast(t("ways.sent.title"), { detail: t("ways.sent.text", { email: ways.email }) });
        }
      } catch (err) {
        if (ctx.signal.aborted) return;
        setBusy(button, false);
        toastError(err);
      }
    },
    { signal: ctx.signal },
  );
}
