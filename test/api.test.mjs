import { test } from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";

async function api(path, { method = "GET", token, body, raw = false } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (raw) return { status: res.status, text: await res.text(), headers: res.headers };
  const jsonBody = await res.json().catch(() => null);
  return { status: res.status, body: jsonBody };
}

const state = {};

test("health endpoint", async () => {
  const { status, body } = await api("/v1/health");
  assert.equal(status, 200);
  assert.equal(body.ok, true);
});

test("signup, login, me, token errors", async () => {
  const signup = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: "test@example.com", password: "password123", name: "Tester" },
  });
  assert.equal(signup.status, 201);
  assert.ok(signup.body.token.startsWith("ldk_pat_"));
  state.token = signup.body.token;

  const dup = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: "test@example.com", password: "password123" },
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, "conflict");

  const badLogin = await api("/v1/auth/login", {
    method: "POST",
    body: { email: "test@example.com", password: "wrong-password" },
  });
  assert.equal(badLogin.status, 401);

  const login = await api("/v1/auth/login", {
    method: "POST",
    body: { email: "test@example.com", password: "password123" },
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.name, "Tester");

  const me = await api("/v1/me", { token: state.token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, "test@example.com");

  const noAuth = await api("/v1/me");
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.body.error.code, "unauthorized");

  const badAuth = await api("/v1/me", { token: "ldk_pat_deadbeef" });
  assert.equal(badAuth.status, 401);

  const shortPw = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: "short@example.com", password: "abc" },
  });
  assert.equal(shortPw.status, 400);
});

test("project create, duplicate slug, get, list", async () => {
  const created = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Demo App", slug: "demo-app", base_language: "en" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.slug, "demo-app");
  assert.equal(created.body.base_language, "en");

  const dup = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: "Demo App 2", slug: "demo-app" },
  });
  assert.equal(dup.status, 409);

  const got = await api("/v1/projects/demo-app", { token: state.token });
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.languages, [{ tag: "en", name: "en", is_base: 1 }]);
  assert.equal(got.body.key_count, 0);

  const list = await api("/v1/projects", { token: state.token });
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 1);

  const notFound = await api("/v1/projects/nope", { token: state.token });
  assert.equal(notFound.status, 404);
});

test("languages add, conflicts, base protection", async () => {
  const add = await api("/v1/projects/demo-app/languages", {
    method: "POST",
    token: state.token,
    body: { tag: "vi", name: "Tiếng Việt" },
  });
  assert.equal(add.status, 201);
  assert.equal(add.body.is_base, 0);

  const dup = await api("/v1/projects/demo-app/languages", {
    method: "POST",
    token: state.token,
    body: { tag: "vi" },
  });
  assert.equal(dup.status, 409);

  const list = await api("/v1/projects/demo-app/languages", { token: state.token });
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 2);
  assert.equal(list.body.data[0].tag, "en"); // base first
  assert.equal(list.body.data[0].is_base, 1);

  const badTag = await api("/v1/projects/demo-app/languages", {
    method: "POST",
    token: state.token,
    body: { tag: "not a tag!" },
  });
  assert.equal(badTag.status, 400);

  const delBase = await api("/v1/projects/demo-app/languages/en", {
    method: "DELETE",
    token: state.token,
  });
  assert.equal(delBase.status, 409);
});

test("keys create, duplicate, list, pagination, rename, delete", async () => {
  const k1 = await api("/v1/projects/demo-app/keys", {
    method: "POST",
    token: state.token,
    body: { key: "app.title", description: "Title in header" },
  });
  assert.equal(k1.status, 201);
  assert.equal(k1.body.namespace, "default");

  const dup = await api("/v1/projects/demo-app/keys", {
    method: "POST",
    token: state.token,
    body: { key: "app.title" },
  });
  assert.equal(dup.status, 409);

  const slash = await api("/v1/projects/demo-app/keys", {
    method: "POST",
    token: state.token,
    body: { key: "a/b" },
  });
  assert.equal(slash.status, 400);

  for (const k of ["home.start", "home.stop", "home.pause"]) {
    await api("/v1/projects/demo-app/keys", {
      method: "POST",
      token: state.token,
      body: { key: k },
    });
  }

  const page1 = await api("/v1/projects/demo-app/keys?limit=2", { token: state.token });
  assert.equal(page1.body.data.length, 2);
  assert.ok(page1.body.next_cursor);
  const page2 = await api(
    `/v1/projects/demo-app/keys?limit=2&cursor=${encodeURIComponent(page1.body.next_cursor)}`,
    { token: state.token },
  );
  assert.equal(page2.body.data.length, 2);
  const ids1 = new Set(page1.body.data.map((r) => r.id));
  for (const r of page2.body.data) assert.ok(!ids1.has(r.id));

  const filtered = await api("/v1/projects/demo-app/keys?q=home.", { token: state.token });
  assert.equal(filtered.body.data.length, 3);

  const renamed = await api("/v1/projects/demo-app/keys/home.pause?namespace=default", {
    method: "PATCH",
    token: state.token,
    body: { key: "home.hold" },
  });
  assert.equal(renamed.status, 200);

  const del = await api("/v1/projects/demo-app/keys/home.hold?namespace=default", {
    method: "DELETE",
    token: state.token,
  });
  assert.equal(del.status, 200);

  const after = await api("/v1/projects/demo-app/keys", { token: state.token });
  const names = after.body.data.map((r) => r.key).sort();
  assert.deepEqual(names, ["app.title", "home.start", "home.stop"]);
});

test("import nested json, idempotent re-import", async () => {
  const data = {
    app: { title: "Demo App", subtitle: "Translate everything" },
    home: { start: "Start", stop: "Stop" },
  };
  const imp = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "en", format: "json", data },
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.body.total_entries, 4);
  assert.equal(imp.body.created_keys, 1); // only app.subtitle is new
  assert.equal(imp.body.inserted, 4);

  const again = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "en", format: "json", data },
  });
  assert.equal(again.body.inserted, 0);
  assert.equal(again.body.updated, 0);
  assert.equal(again.body.unchanged, 4);
  assert.equal(again.body.created_keys, 0);

  const changed = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "en", format: "flat-json", data: { "home.start": "Start now" } },
  });
  assert.equal(changed.body.updated, 1);
});

test("import vi partial, missing filter, put translation, history", async () => {
  const impVi = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "flat-json", data: { "app.title": "Ứng dụng Demo" } },
  });
  assert.equal(impVi.body.inserted, 1);
  assert.equal(impVi.body.created_keys, 0);

  const missing = await api("/v1/projects/demo-app/translations?language=vi&missing=1", {
    token: state.token,
  });
  assert.equal(missing.status, 200);
  const missingKeys = missing.body.data.map((r) => r.key).sort();
  assert.deepEqual(missingKeys, ["app.subtitle", "home.start", "home.stop"]);
  const startRow = missing.body.data.find((r) => r.key === "home.start");
  assert.equal(startRow.base_text, "Start now"); // base language text included in grid rows

  const put = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { namespace: "default", key: "home.stop", language: "vi", text: "Dừng" },
  });
  assert.equal(put.status, 200);
  assert.equal(put.body.changed, true);

  const putSame = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { namespace: "default", key: "home.stop", language: "vi", text: "Dừng" },
  });
  assert.equal(putSame.body.changed, false);

  const hist = await api(
    "/v1/projects/demo-app/translations/history?language=vi&key=home.stop&namespace=default",
    { token: state.token },
  );
  assert.equal(hist.status, 200);
  assert.ok(hist.body.data.length >= 1);
  assert.equal(hist.body.data[0].new_text, "Dừng");

  const putBadLang = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "home.stop", language: "xx", text: "x" },
  });
  assert.equal(putBadLang.status, 404);
});

test("export formats roundtrip", async () => {
  const expJson = await api("/v1/projects/demo-app/export?language=en&format=json", {
    token: state.token,
    raw: true,
  });
  assert.equal(expJson.status, 200);
  const nested = JSON.parse(expJson.text);
  assert.equal(nested.app.title, "Demo App");
  assert.equal(nested.home.start, "Start now");

  const expFlat = await api("/v1/projects/demo-app/export?language=en&format=flat-json", {
    token: state.token,
    raw: true,
  });
  const flat = JSON.parse(expFlat.text);
  assert.equal(flat["app.title"], "Demo App");

  const expCsv = await api("/v1/projects/demo-app/export?language=en&format=csv", {
    token: state.token,
    raw: true,
  });
  assert.ok(expCsv.text.startsWith("key,text\n"));
  assert.ok(expCsv.text.includes("home.start,"));

  const expPo = await api("/v1/projects/demo-app/export?language=vi&format=po", {
    token: state.token,
    raw: true,
  });
  assert.ok(expPo.text.includes('msgid "app.title"'));
  assert.ok(expPo.text.includes('msgstr "Ứng dụng Demo"'));

  // csv roundtrip with tricky chars
  const csvData = 'key,text\n"comma,key","value, with comma"\n"quote""key","say ""hi"""\n';
  const impCsv = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "en", format: "csv", data: csvData },
  });
  assert.equal(impCsv.status, 200);
  assert.equal(impCsv.body.inserted, 2);
  const reExp = await api("/v1/projects/demo-app/export?language=en&format=flat-json", {
    token: state.token,
    raw: true,
  });
  const obj = JSON.parse(reExp.text);
  assert.equal(obj["comma,key"], "value, with comma");
  assert.equal(obj['quote"key'], 'say "hi"');

  // po roundtrip
  const poData = 'msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n\nmsgid "hello.world"\nmsgstr "Xin chào\\nthế giới"\n';
  const impPo = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "po", data: poData },
  });
  assert.equal(impPo.body.inserted, 1);
  const checkPo = await api("/v1/projects/demo-app/translations?language=vi&q=hello", {
    token: state.token,
  });
  assert.equal(checkPo.body.data[0].text, "Xin chào\nthế giới");
});

test("stats correctness", async () => {
  const stats = await api("/v1/projects/demo-app/stats", { token: state.token });
  assert.equal(stats.status, 200);
  const en = stats.body.languages.find((l) => l.tag === "en");
  const vi = stats.body.languages.find((l) => l.tag === "vi");
  assert.equal(en.is_base, true);
  // keys: 4 nested + 2 csv + 1 po = 7; en has all but hello.world
  assert.equal(stats.body.total_keys, 7);
  assert.equal(en.translated, 6);
  assert.equal(vi.translated, 3); // app.title + home.stop + hello.world
  assert.equal(vi.total_keys, 7);
});

test("api keys scopes enforced", async () => {
  const created = await api("/v1/projects/demo-app/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "ro", scopes: "read" },
  });
  assert.equal(created.status, 201);
  assert.ok(created.body.key.startsWith("ldk_prj_"));
  const roKey = created.body.key;

  const canRead = await api("/v1/projects/demo-app/keys", { token: roKey });
  assert.equal(canRead.status, 200);

  const cannotWrite = await api("/v1/projects/demo-app/keys", {
    method: "POST",
    token: roKey,
    body: { key: "nope" },
  });
  assert.equal(cannotWrite.status, 403);
  assert.equal(cannotWrite.body.error.code, "forbidden");

  const cannotUserRoute = await api("/v1/projects", { token: roKey });
  assert.equal(cannotUserRoute.status, 401);

  const rw = await api("/v1/projects/demo-app/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "rw", scopes: "read,write,translate" },
  });
  state.projectKey = rw.body.key;

  const wrongProject = await api("/v1/projects/other/keys", { token: state.projectKey });
  assert.equal(wrongProject.status, 404); // slug does not exist

  const listKeys = await api("/v1/projects/demo-app/api-keys", { token: state.token });
  assert.equal(listKeys.body.data.length, 2);

  const del = await api(`/v1/projects/demo-app/api-keys/${created.body.id}`, {
    method: "DELETE",
    token: state.token,
  });
  assert.equal(del.status, 200);
});

test("machine translation endpoint validation", async () => {
  const missingLang = await api("/v1/projects/demo-app/translate", {
    method: "POST",
    token: state.token,
    body: {},
  });
  assert.equal(missingLang.status, 400);

  const baseTarget = await api("/v1/projects/demo-app/translate", {
    method: "POST",
    token: state.token,
    body: { language: "en" },
  });
  assert.equal(baseTarget.status, 400);

  // real run: Workers AI may be unavailable locally; accept translated counts or mt_unavailable envelope
  const run = await api("/v1/projects/demo-app/translate", {
    method: "POST",
    token: state.token,
    body: { language: "vi" },
  });
  if (run.status === 200) {
    assert.ok(run.body.translated >= 1);
    assert.equal(typeof run.body.remaining_missing, "number");
  } else {
    assert.equal(run.status, 502);
    assert.equal(run.body.error.code, "mt_unavailable");
  }
});

test("namespaces isolated", async () => {
  await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "en", format: "flat-json", namespace: "errors", data: { "e.404": "Not found" } },
  });
  const defNs = await api("/v1/projects/demo-app/keys?namespace=errors", { token: state.token });
  assert.equal(defNs.body.data.length, 1);
  assert.equal(defNs.body.data[0].namespace, "errors");
  const expNs = await api(
    "/v1/projects/demo-app/export?language=en&format=flat-json&namespace=errors",
    { token: state.token, raw: true },
  );
  const obj = JSON.parse(expNs.text);
  assert.deepEqual(obj, { "e.404": "Not found" });
});

test("unknown endpoint 404 envelope", async () => {
  const res = await api("/v1/nonexistent", { token: state.token });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "not_found");
});
