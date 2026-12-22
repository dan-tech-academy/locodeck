// Hash router: "#/p/:slug/translations?q=home". Query strings hold view state
// (filters, tabs) so reload, back/forward and shared links keep it.
const routes = [];
let listener = null;

export function defineRoute(pattern, view, opts = {}) {
  const keys = [];
  const source = pattern.replace(/:([a-zA-Z]+)/g, (_, k) => {
    keys.push(k);
    return "([^/]+)";
  });
  routes.push({ pattern, re: new RegExp(`^${source}/?$`), keys, view, ...opts });
}

export function parseHash(hash = location.hash) {
  const h = hash.replace(/^#/, "");
  const q = h.indexOf("?");
  const path = (q === -1 ? h : h.slice(0, q)) || "/";
  const query = new URLSearchParams(q === -1 ? "" : h.slice(q + 1));
  return { path, query };
}

export function matchRoute(path) {
  for (const r of routes) {
    const m = r.re.exec(path);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => {
      try {
        params[k] = decodeURIComponent(m[i + 1]);
      } catch {
        params[k] = m[i + 1];
      }
    });
    return { route: r, params };
  }
  return null;
}

export function navigate(to, { replace = false } = {}) {
  const hash = to.startsWith("#") ? to : `#${to}`;
  if (replace) {
    history.replaceState(history.state, "", hash);
    listener?.();
  } else if (location.hash === hash) {
    listener?.();
  } else {
    location.hash = hash;
  }
}

// Rewrite the query string of the current route without re-rendering.
export function setQuery(values) {
  const { path, query } = parseHash();
  for (const [k, v] of Object.entries(values)) {
    if (v === null || v === undefined || v === "" || v === false) query.delete(k);
    else query.set(k, String(v));
  }
  const qs = query.toString();
  history.replaceState(history.state, "", `#${path}${qs ? `?${qs}` : ""}`);
}

// Rewrite the path of the current address, its query kept, without re-rendering: for a view that
// switches a part of itself in place.
export function setPath(path) {
  const { query } = parseHash();
  const qs = query.toString();
  history.replaceState(history.state, "", `#${path}${qs ? `?${qs}` : ""}`);
}

export function currentHash() {
  return location.hash || "#/";
}

export function startRouter(fn) {
  listener = fn;
  window.addEventListener("hashchange", () => fn());
  fn();
}

// Only same-app hash routes are valid post-login destinations.
export function safeNext(next) {
  if (!next || !next.startsWith("#/")) return "";
  if (/^#\/(login|signup|forgot|reset)\b/.test(next)) return "";
  return next;
}
