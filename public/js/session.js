// Session-level caches: the signed-in user, the project list, project details, the account's
// billing state, and the instance settings the dashboard reads once per page load.
import { api, getToken, setToken, projectPath, ApiError } from "./api.js";
import { isUntold, keepLanguage, readerLanguage, t } from "./i18n.js";
import { forget, isSince, isWrong, outdate, patch, read } from "./store.js";
import { forgetTexts, forgetTextsOf } from "./texts.js";
import { allSent } from "./writes.js";

const LAST_PROJECT_KEY = "locodeck_last_project";
const SHOWN_KEY = "locodeck_shown_languages";
const PAYING_KEY = "locodeck_paying";
const COMMENTS_KEY = "locodeck_comments";
const UNSAVED_KEY = "locodeck_unsaved";
// more comments than this nobody has begun and means to send
const MOST_COMMENTS = 50;
const PROJECT_TTL = 30_000;
const LIST = "/v1/projects";
const BILLING = "/v1/billing";

let mePromise = null;
// whose token this browser had when that was asked: another tab can sign in as somebody else
let askedWith = "";
let configPromise = null;
const listeners = new Set();
let takenBackHandler = () => {};

export function onSessionChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn();
}

export function getMe() {
  if (askedWith !== getToken()) mePromise = null;
  if (!mePromise) {
    askedWith = getToken();
    const request = api("/v1/me")
      .then(({ user }) => {
        // somebody can have signed in since this was asked
        if (mePromise === request) forgetOthers(user.id);
        return user;
      })
      .catch((e) => {
        mePromise = null;
        throw e;
      });
    mePromise = request;
  }
  return mePromise;
}

/** Stores the language of the signed-in account, which its emails are written in. */
export async function setMyLanguage(language) {
  const token = getToken();
  const { user } = await api("/v1/me", { method: "PATCH", body: { language } });
  // somebody else can have signed in since
  if (getToken() !== token) return;
  [mePromise, askedWith] = [Promise.resolve(user), token];
  forgetOthers(user.id);
}

/**
 * The same for the one that this browser has now, which counts as told once the account has it. One goes after the
 * other, so the last that is chosen is the last that is stored.
 */
export function tellLanguage(tag) {
  const token = getToken();
  telling = telling.then(async () => {
    // another one can have been chosen by now, or somebody else be signed in
    if (readerLanguage() !== tag || getToken() !== token) return;
    await setMyLanguage(tag);
    if (readerLanguage() === tag) keepLanguage(tag, { told: true });
  }).catch((err) => console.warn(err));
  return telling;
}
let telling = Promise.resolve();

// Instance settings for the dashboard: the Turnstile site key for sign-up (or null), whether billing
// is on, whether a lost password can be reset by email, whether a code by email and which of Google and
// GitHub open an account, whether new people get emails that help them start, whose models read what AI translates, and who runs the instance (site), without
// which there are no public pages. Asked once per page load; a failed request reads as none of them and is asked
// again next time, so a passing network error never hides anything for the whole visit.
const authConfig = (c) => ({
  turnstile_site_key: c?.turnstile_site_key || null,
  billing: c?.billing === true,
  password_reset: c?.password_reset === true,
  email_code: c?.email_code === true,
  guide_emails: c?.guide_emails === true,
  providers: Array.isArray(c?.providers) ? c.providers : [],
  ai_makers: Array.isArray(c?.ai_makers) ? c.ai_makers : [],
  site: c?.site || null,
});

// What the Worker put into a public page beside its markup (worker/pages/app-pages.ts), so that the page
// asks for nothing again: { page, config, catalog }, or null on any other page.
let served;
export function servedData() {
  if (served === undefined) {
    const el = globalThis.document?.getElementById("served");
    served = el ? JSON.parse(el.textContent) : null;
  }
  return served;
}

export function getAuthConfig() {
  configPromise ??= (servedData() ? Promise.resolve(servedData().config) : api("/v1/auth/config"))
    .then(authConfig)
    .catch(() => {
      configPromise = null;
      return authConfig(null);
    });
  return configPromise;
}

// The signed-in account's plan, usage and credits. Kept for the session, so the pricing page can
// mark the current plan without another request; views that show the figures pass force to read
// them fresh.
export const getBilling = ({ force = false, signal } = {}) => read(BILLING, { fresh: force || isWrong(BILLING), signal });

// What the account was when the browser left for Polar's payment page. The payment can reach the API
// before the browser is back; next to this it still shows as one. Reading it takes it away.
export function keepPaying(marks) {
  sessionStorage.setItem(PAYING_KEY, JSON.stringify(marks));
}

export function takePaying() {
  const kept = sessionStorage.getItem(PAYING_KEY);
  sessionStorage.removeItem(PAYING_KEY);
  try {
    return JSON.parse(kept);
  } catch {
    return null;
  }
}

export const listProjects = async ({ force = false } = {}) => (await read(LIST, { fresh: force || isWrong(LIST) })).data;

// Unknown slugs fail from the project list, so a stale link costs no 404 request.
export async function ensureListed(slug) {
  const isIn = (list) => list.some((p) => p.slug === slug);
  if (isIn((await read(LIST)).data) || isIn(await listProjects({ force: true }))) return;
  throw new ApiError(t("project.notThere", { slug }), { status: 404, code: "not_found" });
}

export async function getProject(slug, { force = false } = {}) {
  await ensureListed(slug);
  const path = projectPath(slug);
  return read(path, { fresh: force || !isSince(path, Date.now() - PROJECT_TTL) });
}

/** What a page of a project reads: the project and the paths below it. For the `needs` of a view (app.js). */
export const projectNeeds = (slug, ...paths) => [LIST, projectPath(slug), ...paths.map((path) => projectPath(slug, path))];

export function baseLanguage(project) {
  return project.languages.find((l) => l.is_base === 1 || l.is_base === true) || project.languages[0] || null;
}

export function invalidateProject(slug) {
  outdate(projectPath(slug));
  emit();
}

export function invalidateProjects() {
  outdate(LIST, { only: true });
  emit();
}

/** Nothing that was known of a project counts any more: what somebody may do in it is another thing now. */
export function dropProject(slug) {
  forget(LIST, { only: true });
  forget(projectPath(slug));
  emit();
}

// An action on a project's strings can be taken back from its message on any page. Whoever does it says so
// here, and app.js brings up to date what is on the page by then.
export function onTakenBack(fn) {
  takenBackHandler = fn;
}

export function takenBack(slug) {
  invalidateProject(slug);
  return takenBackHandler(slug);
}

/** A project has another name from here on, wherever it stands. `sent` is the request that says so, which can still fail. */
export function renameProject(slug, name, sent) {
  const named = (projects) => {
    for (const p of projects || []) if (p.slug === slug) p.name = name;
  };
  patch(projectPath(slug), (project) => void (project.name = name), sent);
  patch(LIST, ({ data }) => named(data), sent);
  patch("/v1/team", ({ members, invites }) => [...members, ...invites].forEach((row) => named(row.projects)), sent);
  emit();
  sent.catch(emit);
}

// After a project is deleted or left: drop it from both caches and notify once, so listeners see it as
// unknown from the project list instead of asking the server for it. What whoever is here typed in it and could not
// store goes too, or it would be in the fields of another project that gets the same address. What somebody else
// typed in this tab stays theirs.
export function forgetProject(slug) {
  forgetTextsOf(writer, slug);
  for (const [place] of keptTexts()) if (place[0] === writer && place[1] === slug) dropText(place);
  forget(projectPath(slug));
  patch(LIST, (list) => void (list.data = list.data.filter((p) => p.slug !== slug)));
  outdate(LIST, { only: true });
  if (lastProject() === slug) setLastProject("");
  emit();
}

export function lastProject() {
  return localStorage.getItem(LAST_PROJECT_KEY) || "";
}

export function setLastProject(slug) {
  if (slug) localStorage.setItem(LAST_PROJECT_KEY, slug);
  else localStorage.removeItem(LAST_PROJECT_KEY);
}

// The languages someone chose to see in a project's strings, so the page opens as they left it.
function shownByProject() {
  try {
    return JSON.parse(localStorage.getItem(SHOWN_KEY)) || {};
  } catch {
    return {};
  }
}

export function shownLanguages(slug) {
  const tags = shownByProject()[slug];
  return Array.isArray(tags) ? tags : null;
}

export function setShownLanguages(slug, tags) {
  localStorage.setItem(SHOWN_KEY, JSON.stringify({ ...shownByProject(), [slug]: tags }));
}

// Comments that were typed and not sent, by an id of the place where each was typed. They stay in the browser
// for the person who typed them, so neither another page, a closed tab nor a session that ends loses one. With
// the next person who signs in here they are gone, since whoever has the browser can read what it stores.
let unkept = null;
function forgetOthers(userId) {
  writer = userId;
  unsavedTexts();
  keepUnsaved();
  if (unkept?.user !== userId) unkept = null;
  try {
    if (JSON.parse(localStorage.getItem(COMMENTS_KEY))?.user === userId) return;
  } catch {
    // nobody can read it any more
  }
  localStorage.removeItem(COMMENTS_KEY);
}
export function begunComments(userId) {
  const all = () => {
    if (unkept) return unkept.user === userId ? unkept.items : {};
    try {
      const kept = JSON.parse(localStorage.getItem(COMMENTS_KEY));
      return kept?.user === userId ? kept.items : {};
    } catch {
      return {};
    }
  };
  const put = (items) => {
    const newest = Object.fromEntries(Object.entries(items).sort(([, a], [, b]) => b.at - a.at).slice(0, MOST_COMMENTS));
    try {
      localStorage.setItem(COMMENTS_KEY, JSON.stringify({ user: userId, items: newest }));
      unkept = null;
    } catch {
      // without room in the browser they last as long as the page
      unkept = { user: userId, items: newest };
    }
  };
  return {
    all,
    get: (id) => all()[id] ?? null,
    keep: (id, comment) => put({ ...all(), [id]: { ...comment, at: Date.now() } }),
    drop(id) {
      const { [id]: gone, ...others } = all();
      if (gone) put(others);
    },
  };
}

// Texts that were typed and could not be stored before their page was left. `place` is who typed one, the
// project, the string and the language, so nobody else who signs in here comes upon it. Each is kept as
// { text, over }, with the stored text it was typed over: by the next visit that can be another one.
// They stay in the tab, also when it is loaded anew. Once somebody else signs in, only this page has them still,
// and offers them when `writer` is back.
let unsaved = null;
let isUnsavedKept = true;
let writer = null;
function unsavedTexts() {
  if (unsaved) return unsaved;
  try {
    unsaved = new Map(JSON.parse(sessionStorage.getItem(UNSAVED_KEY)));
  } catch {
    unsaved = new Map();
  }
  return unsaved;
}
function keepUnsaved() {
  const ownerOf = ([key]) => JSON.parse(key)[0];
  const owned = [...unsaved].filter((entry) => writer && ownerOf(entry) === writer);
  try {
    if (owned.length) sessionStorage.setItem(UNSAVED_KEY, JSON.stringify(owned));
    else sessionStorage.removeItem(UNSAVED_KEY);
    // one that was typed before the server said who is here has nobody to be stored for
    isUnsavedKept = [...unsaved].every((entry) => writer && ownerOf(entry));
  } catch {
    // without room in the browser they last as long as the page
    isUnsavedKept = false;
  }
}

export function keepText(place, kept) {
  unsavedTexts().set(JSON.stringify(place), kept);
  keepUnsaved();
}
export const keptText = (place) => unsavedTexts().get(JSON.stringify(place)) ?? null;
export function dropText(place) {
  if (unsavedTexts().delete(JSON.stringify(place))) keepUnsaved();
}

/** All of them, each as [place, kept]. */
export const keptTexts = () => [...unsavedTexts()].map(([place, kept]) => [JSON.parse(place), kept]);

/** Whether something that was typed is nowhere but in this page, and gone when it is loaded anew. */
export const holdsWork = () => Boolean(unkept) || !isUnsavedKept;

// What this browser knows of someone's projects, which the next person to sign in here has no use for.
export function forgetPlaces() {
  unkept = null;
  unsaved = new Map();
  keepUnsaved();
  forgetTexts();
  localStorage.removeItem(LAST_PROJECT_KEY);
  localStorage.removeItem(SHOWN_KEY);
  localStorage.removeItem(COMMENTS_KEY);
}

/**
 * Whether a tick for news is for the account of `address`. `news` is true from the sign-up form, whose person it is,
 * and the one address it counts for once that form is gone.
 */
export const newsFor = (news, address) => news === true || (Boolean(news) && news.toLowerCase() === address.toLowerCase());

// Signs in here with a new token. The one this browser had ends, since nobody holds it any more. `news` is whether
// somebody ticked the box for it on the way in. Without that the account keeps what it has.
export function startSession(token, { news = false } = {}) {
  const before = getToken();
  clearSession();
  setToken(token);
  // what was chosen before signing in, also on a page that leads to no other one of the app
  if (isUntold()) tellLanguage(readerLanguage());
  // Nobody waits for it, and signing in goes on without it: the notification settings have the same switch. It is
  // tried twice, but never for somebody who signed in here meanwhile.
  const ask = () => api("/v1/notifications/settings", { method: "PATCH", body: { email: { news: true } }, keepalive: true });
  if (news) ask().catch((err) => (getToken() === token ? ask() : Promise.reject(err))).catch((err) => console.warn(err));
  if (before) fetch("/v1/auth/logout", { method: "POST", keepalive: true, headers: { authorization: `Bearer ${before}` } }).catch(() => {});
}

export function clearSession() {
  mePromise = null;
  forget();
  sessionStorage.removeItem(PAYING_KEY);
  emit();
}

export async function logout() {
  // what was changed a moment ago is stored before the token ends
  await allSent();
  try {
    await api("/v1/auth/logout", { method: "POST" });
  } catch {
    // the token may already be invalid; signing out locally is enough
  }
  setToken("");
  forgetPlaces();
  clearSession();
}
