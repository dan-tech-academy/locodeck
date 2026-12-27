// Hash router: "#/p/:slug/translations?q=home". Query strings hold view state
// (filters, tabs) so reload, back/forward and shared links keep it. A public page has an address of its
// own (/pricing); without a hash the route is that page.
const routes = [];
let listener = null;
let home = "/";
let held = false;

// While the next page is on its way the one before is still there, and the address is not its own any more.
export function holdAddress(on) {
  held = on;
}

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
  // a hash without a slash is a place on the page, not a route
  const path = h.startsWith("/") ? (q === -1 ? h : h.slice(0, q)) : home;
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
  if (held) return;
  const { path, query } = parseHash();
  for (const [k, v] of Object.entries(values)) {
    if (v === null || v === undefined || v === "" || v === false) query.delete(k);
    else query.set(k, String(v));
  }
  const qs = query.toString();
  history.replaceState(history.state, "", `#${path}${qs ? `?${qs}` : ""}`);
}

// Rewrite the path of the current address without re-rendering, for a view that switches a part of
// itself in place. The query stays unless another one is given. With `push` the address before stays
// in the history, and going back to it renders it.
export function setPath(path, { query = parseHash().query, push = false } = {}) {
  if (held) return;
  const qs = new URLSearchParams(query).toString();
  const hash = `#${path}${qs ? `?${qs}` : ""}`;
  if (push) history.pushState(null, "", hash);
  else history.replaceState(history.state, "", hash);
}

export function currentHash() {
  return location.hash || "#/";
}

export function startRouter(fn, { page = "/" } = {}) {
  listener = fn;
  home = page;
  window.addEventListener("hashchange", () => fn());
  fn();
}

// Only same-app hash routes are valid post-login destinations.
export function safeNext(next) {
  if (!next || !next.startsWith("#/")) return "";
  if (/^#\/(login|signup|forgot|reset|continue)\b/.test(next)) return "";
  return next;
}
