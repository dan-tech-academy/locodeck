const TOKEN_KEY = "locodeck_token";

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function setToken(t) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) {
    const e = new Error(j?.error?.message || `HTTP ${res.status}`);
    e.code = j?.error?.code || "http";
    e.status = res.status;
    throw e;
  }
  return j;
}

export async function apiText(path) {
  const res = await fetch(path, {
    headers: { ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}) },
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(j?.error?.message || `HTTP ${res.status}`);
  }
  return res.text();
}

export async function apiUpload(path, bytes, contentType) {
  const res = await fetch(path, {
    method: "POST",
    headers: {
      "content-type": contentType,
      ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}),
    },
    body: bytes,
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(j?.error?.message || `HTTP ${res.status}`);
  return j;
}

export async function apiBlobUrl(path) {
  const res = await fetch(path, {
    headers: { ...(getToken() ? { authorization: `Bearer ${getToken()}` } : {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return URL.createObjectURL(await res.blob());
}
