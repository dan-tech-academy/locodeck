// Projects with strings on the test server, for the suites about tags, actions on many strings and the trash.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

export const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
export const RUN = randomBytes(4).toString("hex");

export async function call(token, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = res.headers.get("content-type")?.startsWith("application/json");
  return { status: res.status, body: json ? JSON.parse(text) : text };
}

export async function signUp(name) {
  const email = `${name}-${RUN}@example.com`;
  const { status, body } = await call(null, "POST", "/v1/auth/signup", { email, password: "password123", name });
  assert.equal(status, 201, JSON.stringify(body));
  return { id: body.user.id, email, token: body.token };
}

/**
 * A project in English of `user` with these other languages. `api` calls a path of it and returns the status
 * and the body, `ok` returns the body and fails on an error. `as` in both is another credential.
 */
export async function newProject(user, name, languages = ["vi"]) {
  const slug = `${name}-${RUN}`;
  const created = await call(user.token, "POST", "/v1/projects", { name: slug, slug, base_language: "en" });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const api = (method, path, body, as = user.token) => call(as, method, `/v1/projects/${slug}${path}`, body);
  const ok = async (method, path, body, as) => {
    const res = await api(method, path, body, as);
    assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  for (const tag of languages) await ok("POST", "/languages", { tag });
  return {
    slug,
    api,
    ok,
    // texts by namespace and key: { "default/title": { en: "Title", vi: "Tiêu đề" } }
    write: (texts) =>
      ok("PUT", "/translations/batch", {
        items: Object.entries(texts).flatMap(([name, byLanguage]) => {
          const [namespace, ...key] = name.split("/");
          return Object.entries(byLanguage).map(([language, text]) => ({ namespace, key: key.join("/"), language, text }));
        }),
      }),
    key: async (scopes) => (await ok("POST", "/api-keys", { name: scopes, scopes })).key,
  };
}

export const names = (rows) => rows.map((k) => (k.namespace === "default" ? k.key : `${k.namespace}/${k.key}`)).sort();
