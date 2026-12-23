// The ways into the signed-in person's account: password, code by email, Google and GitHub. One is
// always left (worker/identities.ts).
import { api } from "../api.js";
import { doors, leaveBy, providerName } from "../providers.js";
import { navigate } from "../router.js";
import { getAuthConfig } from "../session.js";
import { fmtDay, html, setHtml } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { toast, toastError } from "../ui/toast.js";
import { announce, bones, chip, pageBar, setBusy, sure } from "../ui/widgets.js";

const way = ({ glyph, shape, title, line, end }) =>
  html`<li><span class="shape s-${shape}" aria-hidden="true">${icon(glyph)}</span><span class="grow"><b>${title}</b>${line ? html`<span class="t-label">${line}</span>` : ""}</span>${end}</li>`;

export async function render(ctx) {
  ctx.setTitle("Sign-in");
  setHtml(ctx.root, html`${pageBar({ title: "Sign-in" })}<section class="tile list ways-in" aria-label="Ways into your account" data-ways>${bones(3)}</section>`);
  const tile = ctx.root.querySelector("[data-ways]");
  const [config, open, first] = await Promise.all([getAuthConfig(), doors(), api("/v1/auth/methods", { signal: ctx.signal })]);
  if (ctx.signal.aborted) return;
  let ways = first;

  const providerRow = (id) => {
    const mine = ways.providers.find((p) => p.provider === id);
    const name = providerName(id);
    return way({
      glyph: id,
      shape: `${id === "google" ? "circle" : "square"} shape--door`,
      title: name,
      line: mine ? `${mine.label}, since ${fmtDay(mine.connected_at)}` : "",
      end: mine
        ? html`<button type="button" class="btn btn--text" data-off="${id}" aria-label="Disconnect ${name}"><span>Disconnect</span></button>`
        : html`<button type="button" class="btn btn--primary" data-door="${id}" aria-label="Connect ${name}"><span>Connect</span></button>`,
    });
  };
  const paint = () => {
    const connected = ways.providers.map((p) => p.provider);
    const providers = [...new Set([...open.map((p) => p.id), ...connected])];
    setHtml(
      tile,
      html`<ul>
        ${providers.map(providerRow)}
        ${ways.email_code ? way({ glyph: "mail", shape: "sunny l-amber", title: "Code by email", line: ways.email, end: chip("On", "good") }) : ""}
        ${way({
          glyph: "lock",
          shape: "cookie6 l-mint",
          title: "Password",
          line: config.password_reset && connected.length ? `A new one disconnects ${connected.map(providerName).join(" and ")}` : "",
          end: config.password_reset
            ? html`<button type="button" class="btn" data-password aria-label="${ways.password ? "Change your password" : "Set a password"}"><span>${ways.password ? "Change" : "Set one"}</span></button>`
            : chip(ways.password ? "On" : "Off", ways.password ? "good" : ""),
        })}
      </ul>`,
    );
  };
  paint();

  tile.addEventListener(
    "click",
    async (e) => {
      const button = e.target.closest("button");
      if (!button || button.dataset.busy) return;
      const { door, off } = button.dataset;
      if (off && !sure(button, `Disconnect ${providerName(off)}`)) return;
      try {
        if (door && !ways.can_connect) return navigate(`#/connect/${door}`);
        if (door) return await leaveBy(button, { purpose: "connect", email: ways.email }, ctx.signal);
        setBusy(button, true);
        if (off) {
          ways = await api(`/v1/auth/methods/${off}`, { method: "DELETE", signal: ctx.signal });
          paint();
          tile.querySelector(`[data-door="${off}"]`)?.focus({ preventScroll: true });
          announce(`${providerName(off)} disconnected`);
        } else {
          await api("/v1/auth/password/forgot", { method: "POST", body: { email: ways.email }, signal: ctx.signal });
          setBusy(button, false);
          toast("Check your email", { detail: `A link to set a password is on its way to ${ways.email}.` });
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
