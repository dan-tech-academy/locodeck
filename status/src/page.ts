// The page, whole as it is sent: it opens without its script (renew.ts) and asks nothing of the app it
// reports on.
import { html, raw } from "../../public/js/ui/dom.js";
import { icon } from "../../public/js/ui/icons.js";
import { REPO_URL, brand } from "../../public/js/site.js";
import { percent, type Facts, type Incident, type ServiceFacts } from "./facts.ts";
import type { Env } from "./checks.ts";

type Markup = { toString(): string };

// the rest is in status.json
const SHOWN_INCIDENTS = 10;

// ---------- words ----------

const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
const date = (at: number): string => DAY_FORMAT.format(at * 1000);
const dateOf = (day: string): string => date(Date.parse(day) / 1000);
const clock = (at: number): string => new Date(at * 1000).toISOString().slice(11, 16);

const count = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;

// "34 minutes", "2 hours 5 minutes", "3 days 1 hour"
export function lengthOf(minutes: number): string {
  const [days, hours] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60)];
  // the two largest units, without the one that is none
  const parts: [number, string][] = days ? [[days, "day"], [hours, "hour"]] : [[hours, "hour"], [minutes % 60, "minute"]];
  return parts.filter(([n]) => n).map(([n, unit]) => count(n, unit)).join(" ");
}
const ago = (seconds: number): string => (seconds < 60 ? count(Math.max(1, seconds), "second") : lengthOf(Math.floor(seconds / 60)));

// "API and MCP" is two things, and has an "and" of its own that a list must be told apart from.
export function listOf(names: string[]): string {
  if (names.length < 2) return names.join("");
  const comma = names.length > 2 || names.some((name) => name.includes(" and ")) ? "," : "";
  return `${names.slice(0, -1).join(", ")}${comma} and ${names.at(-1)}`;
}
const are = (names: string[], one: string, many: string): string => (names.length === 1 && !names[0].includes(" and ") ? one : many);

export const percentText = (value: number | null): string => (value === null ? "No data" : value === 100 || value === 0 ? `${value}%` : `${value.toFixed(2)}%`);

// ---------- now ----------

type Look = { palette: string; shape: string; sign: string };
type Now = { look: Look; title: string; text: Markup | string };

const time = (at: number, text: string): Markup => html`<time datetime="${new Date(at * 1000).toISOString()}">${text}</time>`;

function nowOf(facts: Facts | null, now: number): Now {
  if (!facts) {
    return { look: { palette: "off", shape: "gem", sign: "info" }, title: "No figures right now", text: "The database of this page does not answer. The app has another one and may well work." };
  }
  if (facts.checkedAt === null) return { look: { palette: "peri", shape: "sunny", sign: "clock" }, title: "No checks yet", text: "The first one comes within a minute." };
  const passed = time(facts.checkedAt, `${ago(now - facts.checkedAt)} ago`);
  if (facts.state === "late") return { look: { palette: "amber", shape: "sunny", sign: "clock" }, title: "Checks are late", text: html`The last one was ${passed}.` };
  const checked = html`Checked ${passed}`;
  if (facts.state === "good") return { look: { palette: "mint", shape: "cookie9", sign: "check" }, title: "All good", text: checked };
  const down = facts.services.filter(({ up }) => up === false).map(({ name }) => name);
  const title = down.length === facts.services.length ? "Everything is down" : `${listOf(down)} ${are(down, "is", "are")} down`;
  return { look: { palette: "coral", shape: "burst", sign: "alert-triangle" }, title, text: checked };
}

function nowTile({ look, title, text }: Now): Markup {
  return html`<section class="tile now l-${look.palette}">
      <span class="shape s-${look.shape}">${icon(look.sign)}</span>
      <div><h1 class="${title.length > 24 ? "t-head" : "t-display"}">${title}</h1><p class="t-title">${text}</p></div>
    </section>`;
}

// ---------- 90 days ----------

// What the bars show, in words.
export function daysText({ days }: Pick<ServiceFacts, "days">): string {
  const checked = days.filter(({ checks }) => checks);
  if (!checked.length) return "No checks yet";
  const failed = checked.filter((day) => day.failed);
  const some = `${count(checked.length, "day")} with checks`;
  if (!failed.length) return `${some}, nothing failed`;
  return `${some}. Checks failed on ${failed.map((day) => `${dateOf(day.day)} (${percentText(percent(day.checks, day.failed))} good)`).join(", ")}`;
}

function serviceRow(service: ServiceFacts, labels: Map<string, string>): Markup {
  const bars = service.days.map(({ day, checks, failed }) => {
    const title = `${labels.get(day)}: ${checks ? percentText(percent(checks, failed)) : "no checks"}`;
    return html`<i${checks ? raw(failed ? ' class="bad"' : ' class="good"') : ""} title="${title}"></i>`;
  });
  return html`<li><h3>${service.name}</h3><div class="days" role="img" aria-label="${daysText(service)}">${bars}</div><span class="share${service.uptime === null ? " muted" : ""}">${percentText(service.uptime)}</span></li>`;
}

function daysTile({ services }: Facts): Markup {
  const labels = new Map(services[0].days.map(({ day }) => [day, dateOf(day)]));
  return html`<section class="tile">
      <h2 class="t-head">Last 90 days</h2>
      <ul class="services">${services.map((service) => serviceRow(service, labels))}</ul>
    </section>`;
}

// ---------- what happened ----------

const minutesBetween = (from: number, to: number): number => Math.max(1, Math.floor(to / 60) - Math.floor(from / 60));

// `checkedAt` is how far an outage that goes on is known.
export function incidentText({ name, startedAt, endedAt }: Incident, checkedAt: number): { title: string; when: string } {
  const start = `${date(startedAt)}, ${clock(startedAt)}`;
  const length = lengthOf(minutesBetween(startedAt, endedAt ?? checkedAt));
  if (endedAt === null) return { title: `${name} ${are([name], "has", "have")} been down for ${length}`, when: `Since ${start} UTC` };
  const end = date(startedAt) === date(endedAt) ? clock(endedAt) : `${date(endedAt)}, ${clock(endedAt)}`;
  return { title: `${name} ${are([name], "was", "were")} down for ${length}`, when: `${start} to ${end} UTC` };
}

function incidentsTile({ incidents, checkedAt }: Facts): Markup | string {
  if (checkedAt === null) return "";
  const rows = incidents.slice(0, SHOWN_INCIDENTS).map((incident) => {
    const { title, when } = incidentText(incident, checkedAt);
    return html`<li${incident.endedAt === null ? raw(' class="l-coral"') : ""}><b>${title}</b><span class="t-label">${when}</span></li>`;
  });
  return html`<section class="tile">
      <h2 class="t-head">What happened</h2>
      ${rows.length ? html`<ul class="past">${rows}</ul>` : html`<p class="t-title">Nothing was down.</p>`}
      ${incidents.length > rows.length ? html`<p>Older ones are in <a class="link" href="/status.json">status.json</a>.</p>` : ""}
    </section>`;
}

// ---------- the page ----------

function header(home: string): Markup {
  const link = (href: string, label: string, cls = "btn--text is-wide") => html`<a class="btn ${cls}" href="${href}">${label}</a>`;
  return html`<header class="top">
      ${brand({ href: `${home}/` })}
      <nav aria-label="Site">
        ${link(`${home}/docs`, "Docs")}
        ${link(`${home}/pricing`, "Pricing")}
        ${link(REPO_URL, "GitHub")}
        ${link(`${home}/#/login`, "Log in", "btn--text")}
        ${link(`${home}/#/signup`, "Start free", "btn--primary is-wide")}
      </nav>
    </header>`;
}

// `facts` is null when the database of this page does not answer; `now` is in unix seconds.
export function statusPage(facts: Facts | null, env: Pick<Env, "TARGET" | "CONTACT">, now: number): string {
  const contact = (env.CONTACT ?? "").trim();
  return `<!doctype html>
${html`<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f1f0f9" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#13151f" />
    <title>locodeck status</title>
    <meta name="description" content="Whether locodeck works right now, how it did in the last 90 days, and what was down when." />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="preload" href="/fonts/google-sans-flex-latin.woff2" as="font" type="font/woff2" crossorigin />
    <link rel="stylesheet" href="/style.css" />
    <script type="module" src="/renew.js"></script>
  </head>
  <body>
    ${header(new URL(env.TARGET).origin)}
    <main>
    ${nowTile(nowOf(facts, now))}
    ${facts ? [daysTile(facts), incidentsTile(facts)] : ""}
    </main>
    ${contact ? html`<footer><p>Need help? Write to <a class="link" href="mailto:${contact}">${contact}</a>. You get an answer within 2 working days.</p></footer>` : ""}
  </body>
</html>`}
`;
}
