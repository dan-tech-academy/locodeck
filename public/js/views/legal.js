// Terms and Privacy: one clause, one tile. Who runs the instance, their contact and the law that
// applies come from the instance's settings (SITE_*); what is not set shows as a marked gap. The Worker
// sends both pages whole (legalPage); in the browser only "Who sees what?" moves.
import { getAuthConfig } from "../session.js";
import { githubButton, siteFoot, siteTop } from "../site.js";
import { html, on } from "../ui/dom.js";
import { icon } from "../ui/icons.js";
import { wave } from "../ui/look.js";

const TERMS_OF = "22 December 2026";
const PRIVACY_OF = "26 December 2026";
// the day each was last changed, as the sitemap writes it
export const LEGAL_UPDATED = { "/terms": "2026-12-22", "/privacy": "2026-12-26" };

const fact = (value, gap) => (value ? html`${value}` : html`<mark class="todo">${gap}</mark>`);
const contactOf = (site) => (/^[^@\s]+@[^@\s]+$/.test(site.contact || "") ? html`<a class="link" href="mailto:${site.contact}">${site.contact}</a>` : fact(site.contact, "contact email"));
const runBy = (site) => html`${fact(site.operator, "full name")}<br>${contactOf(site)}<br>Law of ${fact(site.country, "country")}`;
const mark = (shape, glyph) => html`<span class="shape s-${shape}" aria-hidden="true">${icon(glyph)}</span>`;

// span is the tile's width of 12; a palette makes it a promise, none a plain rule
// Google and GitHub, as far as the instance has them, in one line
const names = (providers) => providers.map((p) => p.name).join(" or ");

function clause({ span = 4, palette = "", shape = "", title, big = Boolean(palette) && span > 4, body, cls = "" }) {
  return html`<section class="tile${palette ? ` tile--lang l-${palette}` : ""}${span === 4 ? "" : ` is-${span}`}${cls}">${shape}<h2 class="${big ? "t-display" : "t-head"}">${title}</h2>${body}</section>`;
}

export function terms(site) {
  return html`<section class="legal__head"><h1 class="t-hero">Fair terms.</h1><p class="t-sub muted">${TERMS_OF}</p></section>
    <div class="legal">
      ${clause({ span: 7, palette: "coral", shape: mark("cookie9", "strings"), title: "Your words stay yours.", body: html`<p>You own every string, translation and screenshot you add. locodeck stores and processes them to run the service, and for nothing else.</p>` })}
      ${clause({ span: 5, palette: "mint", shape: mark("gem", "refresh-cw"), title: "Cancel any time.", body: html`<p>Your plan runs to the end of the period you paid for, and credits you bought stay. Deleting your account ends both at once.</p>` })}
      ${clause({ title: "Polar takes the payment.", body: html`<p>Polar is the seller of plans and credits. It charges you, adds tax and sends the invoice. Payments are not refunded unless the law requires it.</p>` })}
      ${clause({ title: "AI slips up.", body: html`<p>Read machine translations before you ship them.</p>` })}
      ${clause({ title: "One person, one account.", body: html`<p>Keep your password and API keys to yourself. You answer for what they do.</p>` })}
      ${clause({ title: "Play fair.", body: html`<p>No attacks, nothing illegal, nothing that isn’t yours to share. Breaking this closes the account.</p>` })}
      ${clause({ title: "No warranty.", body: html`<p>locodeck comes as is. If it fails you, the most it owes you is what you paid in the last 12 months.</p>` })}
      ${clause({ title: "Who runs this?", body: html`<p>${runBy(site)}</p>` })}
      <section class="tile tile--ink is-row"><div><h2 class="t-display">Or run your own.</h2><p>The code is open under MIT. On your own server, these terms don’t apply.</p></div>${githubButton("GitHub", "btn--block btn--lg")}</section>
    </div>`;
}

const VIEWERS = [
  ["loco", "locodeck", "peri", "To run the service and see which pages are read, and for nothing else."],
  ["team", "Your team", "lime", "Only in the projects you share."],
  ["cf", "Cloudflare", "amber", "Hosts locodeck, sends its emails, counts page views and runs the AI translation. Your words don’t train it."],
  ["polar", "Polar", "violet", "Sells the plans and credits."],
  ["rest", "Anyone else", "mint", "No ads, nothing sold."],
];
// Whose models may have the last word on AI translations, where the instance asks any. They all get the same.
const MAKERS = [
  ["anthropic", "Anthropic", "sky"],
  ["openai", "OpenAI", "coral"],
  ["google", "Google", "pink"],
];
const makersOf = ({ ai_makers = [] }) => MAKERS.filter(([id]) => ai_makers.includes(id));
const viewersOf = (ways) => {
  const at = VIEWERS.findIndex(([id]) => id === "cf") + 1;
  const makers = makersOf(ways).map(([id, name, palette]) => [id, name, palette, "Its AI may read your words to translate them, and doesn’t train on them.", "ai"]);
  return [...VIEWERS.slice(0, at), ...makers, ...VIEWERS.slice(at)];
};
const dataOf = ({ providers }) => [
  ["Name", "users", "loco team cf"],
  ["Email", "mail", "loco team cf polar"],
  ...(providers.length ? [[`${names(providers)} account`, "user", "loco cf"]] : []),
  ["Strings, translations and glossary", "strings", "loco team cf ai"],
  ["Edit history", "history", "loco team cf ai"],
  ["Comments", "pencil", "loco team cf"],
  ["Notifications", "mail", "loco cf"],
  ["Screenshots", "image", "loco team cf"],
  ["Plan and credits", "sparkle", "loco cf polar"],
  ["IP address", "globe", "loco cf polar"],
  ["Page views", "file-text", "loco cf"],
  ["Card", "credit-card", "polar"],
  ["Password", "lock", ""],
  ["API keys", "key", ""],
];

// What one viewer sees of it: a yes or no for each piece of data, and how much of all that is.
function sightOf(viewer, data, ways) {
  const [id, , palette, note, as = id] = viewersOf(ways).find(([v]) => v === viewer);
  const sees = data.map(([, , who]) => who.split(" ").includes(as));
  return { id, palette, note, sees, level: Math.round((sees.filter(Boolean).length / data.length) * 100) };
}
const eye = (seen) => icon(seen ? "eye" : "eye-off");
const says = (seen) => (seen ? ": seen" : ": not seen");

// `ways` are what an instance may have that needs a word here: codes by email, Google and GitHub to sign in
// with, and whose models AI translation asks
export function privacy(site, ways = { email_code: false, providers: [] }) {
  const makers = makersOf(ways).map(([, name]) => name).join(" or ").replace(/ or (?=.* or )/g, ", ");
  const doors = ways.providers.length > 0;
  const data = dataOf(ways);
  const kept = (palette, shape, unit, what) => html`<div class="l-${palette}"><dt>${shape}${unit}</dt><dd>${what}</dd></div>`;
  const first = sightOf("loco", data, ways);
  return html`<section class="hero who l-${first.palette}" data-who>
      ${wave(first.level, "xl")}
      <h1 class="t-hero">Who sees what?</h1>
      <div class="group group--lang group--wrap" role="group" aria-label="Who">${viewersOf(ways).map(([id, name]) => html`<button type="button" class="btn btn--lg" data-viewer="${id}" aria-pressed="${String(id === first.id)}">${name}</button>`)}</div>
      <ul class="data" aria-label="What locodeck keeps">${data.map(([name, glyph], i) => html`<li class="datum${first.sees[i] ? " is-seen" : ""}">${icon(glyph)}${name}<span data-eye>${eye(first.sees[i])}</span><span class="sr-only" data-says>${says(first.sees[i])}</span></li>`)}</ul>
      <p class="t-title" aria-live="polite" data-note>${first.note}</p>
    </section>
    <div class="legal">
      ${clause({
        span: 7,
        title: "Then it’s gone.",
        big: true,
        cls: " keep",
        body: html`<dl>${ways.email_code ? kept("amber", html`<span class="shape s-gem"><span>1</span></span>`, "day", "Login codes, with your address and a hash of your network") : ""}${kept("mint", html`<span class="shape s-cookie7"><span>7</span></span>`, "days", "Server logs")}${kept("sky", html`<span class="shape s-cookie12"><span>30</span></span>`, "days", "Usage totals, payment events, the random id of a deleted account, and backups, which still hold what was deleted")}${kept("violet", html`<span class="shape s-gem"><span>90</span></span>`, "days", "What you were told of comments, and whether you read it")}${kept("coral", html`<span class="shape s-sunny">${icon("trash")}</span>`, "your call", "Projects and everything in them")}</dl>`,
      })}
      ${clause({ span: 5, palette: "lime", shape: mark("clover", "download"), title: "Take it with you.", body: html`<p>Export every language, any time. Delete your account from its menu. What you wrote in other people’s projects stays, without your name. For anything else, write to ${contactOf(site)}.</p>` })}
      ${doors ? clause({ span: 7, palette: "sky", shape: mark("cookie9", "user"), title: `${names(ways.providers)}, if you like.`, big: false, body: html`<p>When you log in that way, locodeck reads only your account id, name, user name and email addresses there. They learn that you came here.</p>` }) : ""}
      ${clause({ span: 5, big: false, palette: "peri", shape: mark("square", "lock"), title: "Passwords and keys are scrambled.", body: html`<p>Only a hash is stored. Nobody can read them back.</p>` })}
      ${clause({ span: doors ? 5 : 7, big: false, palette: "amber", shape: mark("cookie6", "globe"), title: "No cookies.", body: html`<p>Your browser keeps your sign-in, your language, your theme, the last project and languages you opened, and, while you log in or pay, what that step needs.</p>` })}
      ${clause({ span: doors ? 7 : 6, big: false, palette: "mint", shape: mark("sunny", "sparkle"), title: "What AI reads.", body: html`<p>The text and what belongs to it: its key, description and screenshots, strings near it, earlier translations, its glossary words, and your notes on the app and the language. ${makers ? `A model at Cloudflare looks at the pictures and writes a draft. A model of ${makers} reads all of this but the pictures, of which it gets a short description, and has the last word. None of these companies trains AI on it. A cache may hold it for up to 24 hours. Nothing else stays once the answer is out, unless the law asks for it.` : "The model runs at Cloudflare, which trains no AI on them. Unless the law asks for it, Cloudflare keeps nothing once the answer is out."}</p>` })}
      ${clause({ span: doors ? 4 : 6, big: false, palette: "coral", shape: mark("gem", "search"), title: "Page views are counted.", body: html`<p>Cloudflare Web Analytics notes the page, the one you came from, your country, browser and device, and how fast it all was. Not your account, nor which project you open. locodeck can look back six months.</p>` })}
      ${clause({ span: doors ? 4 : 6, big: false, palette: "violet", shape: mark("clover", "mail"), title: "Comments reach people.", body: html`<p>A comment stays with its string until somebody deletes it, and everyone in the project can read it. Whoever it names or answers hears of it${ways.email_code ? ", by email too. Every such email has a link that stops them, without signing in" : ""}.</p>` })}
      ${clause({ span: doors ? 4 : 6, title: "Who runs this?", body: html`<p>${runBy(site)}<br>${PRIVACY_OF}</p>` })}
    </div>`;
}

export const legalPage = (path, site, ways) => html`<div class="site">${siteTop()}${path === "/terms" ? terms(site) : privacy(site, ways)}${siteFoot(site)}</div>`;

export async function render(ctx) {
  const path = ctx.route.pattern;
  ctx.setTitle(path === "/terms" ? "Terms" : "Privacy");
  const config = await getAuthConfig();
  const { root, signal } = ctx;
  if (signal.aborted || !config.site) return;
  if (!ctx.served) root.innerHTML = String(legalPage(path, config.site, config));
  if (path === "/terms") return;

  const data = dataOf(config);
  on(root, "click", "[data-viewer]", (e, pressed) => {
    const { palette, note, sees, level } = sightOf(pressed.dataset.viewer, data, config);
    const hero = root.querySelector("[data-who]");
    hero.className = `hero who l-${palette}`;
    hero.querySelector(".wave").style.setProperty("--level", level);
    root.querySelector("[data-note]").textContent = note;
    for (const b of root.querySelectorAll("[data-viewer]")) b.setAttribute("aria-pressed", String(b === pressed));
    root.querySelectorAll(".datum").forEach((li, i) => {
      li.classList.toggle("is-seen", sees[i]);
      li.querySelector("[data-eye]").innerHTML = String(eye(sees[i]));
      li.querySelector("[data-says]").textContent = says(sees[i]);
    });
  }, { signal });
}
