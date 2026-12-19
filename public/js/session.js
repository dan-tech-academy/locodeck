// Session-level caches: the signed-in user, the project list and project details.
import { api, setToken, projectPath, ApiError } from "./api.js";

const LAST_PROJECT_KEY = "locodeck_last_project";
const PROJECT_TTL = 30_000;

let mePromise = null;
let projectsPromise = null;
const projectCache = new Map();
const listeners = new Set();

export function onSessionChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn();
}

export function getMe() {
  if (!mePromise) {
    mePromise = api("/v1/me")
      .then((r) => r.user)
      .catch((e) => {
        mePromise = null;
        throw e;
      });
  }
  return mePromise;
}

export function listProjects({ force = false } = {}) {
  if (!projectsPromise || force) {
    projectsPromise = api("/v1/projects")
      .then((r) => r.data)
      .catch((e) => {
        projectsPromise = null;
        throw e;
      });
  }
  return projectsPromise;
}

// Unknown slugs fail from the project list, so a stale link costs no 404 request.
export async function ensureListed(slug) {
  let list = await listProjects();
  if (!list.some((p) => p.slug === slug)) list = await listProjects({ force: true });
  if (!list.some((p) => p.slug === slug)) throw new ApiError(`Project '${slug}' not found`, { status: 404, code: "not_found" });
}

export function getProject(slug, { force = false } = {}) {
  const hit = projectCache.get(slug);
  if (hit && !force && Date.now() - hit.at < PROJECT_TTL) return hit.promise;
  const promise = ensureListed(slug)
    .then(() => api(projectPath(slug)))
    .catch((e) => {
      projectCache.delete(slug);
      throw e;
    });
  projectCache.set(slug, { promise, at: Date.now() });
  return promise;
}

export function baseLanguage(project) {
  return project.languages.find((l) => l.is_base === 1 || l.is_base === true) || project.languages[0] || null;
}

export function invalidateProject(slug) {
  projectCache.delete(slug);
  emit();
}

export function invalidateProjects() {
  projectsPromise = null;
  emit();
}

// After a project is deleted: drop it from both caches and notify once, so listeners see it as
// unknown from the project list instead of asking the server for it.
export function forgetProject(slug) {
  projectCache.delete(slug);
  projectsPromise = null;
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

export function clearSession() {
  mePromise = null;
  projectsPromise = null;
  projectCache.clear();
  emit();
}

export async function logout() {
  try {
    await api("/v1/auth/logout", { method: "POST" });
  } catch {
    // the token may already be invalid; signing out locally is enough
  }
  setToken("");
  setLastProject("");
  clearSession();
}
