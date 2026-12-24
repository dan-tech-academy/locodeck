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
  // the database too, for whoever watches the instance
  assert.deepEqual(await api("/v1/health/db"), { status: 200, body: { ok: true } });
});

// This server runs without Polar, as a self-hosted instance does: no plans are sold.
test("billing is off without Polar: no prices, and payments are refused", async () => {
  const config = await api("/v1/auth/config");
  assert.equal(config.status, 200);
  assert.equal(config.body.billing, false);
  const plans = await api("/v1/billing/plans");
  assert.equal(plans.status, 200);
  assert.equal(plans.body.enabled, false);
  assert.deepEqual(plans.body.credit_packs, []);
  assert.deepEqual(
    plans.body.plans.map((p) => [p.id, p.price]),
    [["free", null], ["plus", null], ["pro", null]],
  );
  const webhook = await api("/v1/billing/webhook", { method: "POST", body: { type: "order.paid", data: {} } });
  assert.equal(webhook.status, 404);
  assert.equal(webhook.body.error.code, "billing_disabled");
});

test("billing is off: Polar's webhook path is rate limited per client address like any other", async () => {
  // A client address gets 100 units per 10 seconds and a POST costs 2. 120 requests cost 240 units,
  // so whichever way a window boundary splits them, one window goes over.
  const statuses = await Promise.all(
    Array.from({ length: 120 }, async () => {
      const res = await fetch(`${BASE}/v1/billing/webhook`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.61" },
        body: JSON.stringify({ type: "order.paid", data: {} }),
      });
      await res.body?.cancel();
      return res.status;
    }),
  );
  const seen = new Set(statuses);
  assert.ok(seen.has(404) && seen.has(429), [...seen].join(", "));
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
  assert.deepEqual(got.body.languages, [{ tag: "en", name: "en", is_base: true, checks: {}, note: "" }]);
  assert.equal(got.body.key_count, 0);
  // a signed-in owner may do everything in their project
  assert.deepEqual(got.body.access, { scopes: ["read", "write", "translate"], permission: "manage", languages: null });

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
  assert.equal(add.body.is_base, false);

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
  assert.equal(list.body.data[0].is_base, true);
  assert.equal(list.body.data[1].is_base, false);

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
    body: { key: "status N/A" },
  });
  assert.equal(slash.status, 201);
  const slashPath = `/v1/projects/demo-app/keys/${encodeURIComponent("status N/A")}`;
  const described = await api(slashPath, { method: "PATCH", token: state.token, body: { description: "nothing to show" } });
  assert.equal(described.status, 200, "a key with a slash is reached by its encoded name");
  assert.equal((await api(`${slashPath}/screenshots`, { token: state.token })).status, 200);
  assert.equal((await api(slashPath, { method: "DELETE", token: state.token })).status, 200);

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
  // the project tells a key what it may do there, so a client can check before it starts a job
  assert.deepEqual((await api("/v1/projects/demo-app", { token: roKey })).body.access, { scopes: ["read"], permission: "manage", languages: null });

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
  assert.deepEqual((await api("/v1/projects/demo-app", { token: state.projectKey })).body.access, {
    scopes: ["read", "write", "translate"],
    permission: "manage",
    languages: null,
  });

  const wrongProject = await api("/v1/projects/other/keys", { token: state.projectKey });
  assert.equal(wrongProject.status, 404); // slug does not exist

  const listKeys = await api("/v1/projects/demo-app/api-keys", { token: state.token });
  assert.equal(listKeys.body.data.length, 2);
  // scopes are an array in the list, as in the create response
  const scopesByName = Object.fromEntries(listKeys.body.data.map((k) => [k.name, k.scopes]));
  assert.deepEqual(scopesByName, { ro: ["read"], rw: ["read", "write", "translate"] });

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

  // keys must be an array of strings: anything else is a validation error, never a 500
  for (const keys of [[123], ["home.start", { key: "x" }], "home.start", { key: "home.start" }]) {
    const badKeys = await api("/v1/projects/demo-app/translate", {
      method: "POST",
      token: state.token,
      body: { language: "vi", keys },
    });
    assert.equal(badKeys.status, 400, `keys=${JSON.stringify(keys)}`);
    assert.equal(badKeys.body.error.code, "validation");
    assert.equal(badKeys.body.error.details.field, "keys");
  }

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

  // the figures are those of the whole project, or of one namespace
  const figures = async (query = "") => {
    const { body } = await api(`/v1/projects/demo-app/stats${query}`, { token: state.token });
    return Object.fromEntries([["keys", body.total_keys], ...body.languages.map((l) => [l.tag, [l.total_keys, l.translated, l.percent]])]);
  };
  const [all, usual] = [await figures(), await figures("?namespace=default")];
  assert.deepEqual(await figures("?namespace=errors"), { keys: 1, en: [1, 1, 100], vi: [1, 0, 0] });
  assert.equal(usual.keys, all.keys - 1);
  assert.equal(usual.en[1], all.en[1] - 1);
  assert.equal(usual.vi[1], all.vi[1]);
  assert.deepEqual(await figures("?namespace=nothing"), { keys: 0, en: [0, 0, 100], vi: [0, 0, 100] });
});

test("unknown endpoint 404 envelope", async () => {
  const res = await api("/v1/nonexistent", { token: state.token });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "not_found");
});

test("xliff export and import roundtrip", async () => {
  const exp = await api("/v1/projects/demo-app/export?language=vi&format=xliff", {
    token: state.token,
    raw: true,
  });
  assert.equal(exp.status, 200);
  assert.ok(exp.headers.get("content-type").includes("xliff"));
  assert.ok(exp.text.includes('<xliff version="1.2"'));
  assert.ok(exp.text.includes('target-language="vi"'));
  assert.ok(exp.text.includes('source-language="en"'));
  assert.ok(exp.text.includes('<trans-unit id="app.title">'));
  // source comes from the base language text, target from vi
  assert.ok(exp.text.includes("<source>Demo App</source>"));
  assert.ok(exp.text.includes("<target>Ứng dụng Demo</target>"));

  const xlf = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="en" target-language="vi" datatype="plaintext" original="locodeck">
    <body>
      <trans-unit id="hello.xliff">
        <source>Hello from xliff</source>
        <target>Xin chào từ xliff &amp; friends</target>
      </trans-unit>
    </body>
  </file>
</xliff>
`;
  const imp = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "xliff", data: xlf },
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.body.inserted, 1);
  const check = await api("/v1/projects/demo-app/translations?language=vi&q=hello.xliff", {
    token: state.token,
  });
  assert.equal(check.body.data[0].text, "Xin chào từ xliff & friends");

  const bad = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "xliff", data: "not xml at all" },
  });
  assert.equal(bad.status, 400);
});

test("review workflow: approve, reject, state filter", async () => {
  await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { namespace: "default", key: "home.start", language: "vi", text: "Bắt đầu" },
  });

  const approve = await api("/v1/projects/demo-app/translations/review", {
    method: "POST",
    token: state.token,
    body: { key: "home.start", language: "vi", action: "approve" },
  });
  assert.equal(approve.status, 200);
  assert.equal(approve.body.state, "reviewed");

  const reviewedOnly = await api("/v1/projects/demo-app/translations?language=vi&state=reviewed", {
    token: state.token,
  });
  assert.deepEqual(reviewedOnly.body.data.map((r) => r.key), ["home.start"]);
  assert.equal(reviewedOnly.body.data[0].state, "reviewed");

  const reject = await api("/v1/projects/demo-app/translations/review", {
    method: "POST",
    token: state.token,
    body: { key: "home.start", language: "vi", action: "reject" },
  });
  assert.equal(reject.body.state, "translated");
  const afterReject = await api("/v1/projects/demo-app/translations?language=vi&state=reviewed", {
    token: state.token,
  });
  assert.equal(afterReject.body.data.length, 0);

  const badAction = await api("/v1/projects/demo-app/translations/review", {
    method: "POST",
    token: state.token,
    body: { key: "home.start", language: "vi", action: "meh" },
  });
  assert.equal(badAction.status, 400);

  const empty = await api("/v1/projects/demo-app/translations/review", {
    method: "POST",
    token: state.token,
    body: { key: "hello.world", language: "en", action: "approve" },
  });
  assert.equal(empty.status, 409);

  const stats = await api("/v1/projects/demo-app/stats", { token: state.token });
  const vi = stats.body.languages.find((l) => l.tag === "vi");
  assert.equal(typeof vi.reviewed, "number");
});

test("screenshots upload, list, download, delete", async () => {
  // 1x1 transparent PNG
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const up = await fetch(
    `${BASE}/v1/projects/demo-app/keys/app.title/screenshots?namespace=default&filename=one.png`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${state.token}`, "content-type": "image/png" },
      body: png,
    },
  );
  const upBody = await up.json();
  assert.equal(up.status, 201);
  assert.equal(upBody.filename, "one.png");
  assert.equal(upBody.size, png.length);
  const shotId = upBody.id;

  const list = await api("/v1/projects/demo-app/keys/app.title/screenshots?namespace=default", {
    token: state.token,
  });
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].content_type, "image/png");

  const dl = await fetch(`${BASE}/v1/projects/demo-app/screenshots/${shotId}`, {
    headers: { authorization: `Bearer ${state.token}` },
  });
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get("content-type"), "image/png");
  const dlBuf = Buffer.from(await dl.arrayBuffer());
  assert.ok(dlBuf.equals(png));

  const badType = await fetch(
    `${BASE}/v1/projects/demo-app/keys/app.title/screenshots?namespace=default`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${state.token}`, "content-type": "text/plain" },
      body: "hello",
    },
  );
  assert.equal(badType.status, 400);

  const del = await api(`/v1/projects/demo-app/screenshots/${shotId}`, {
    method: "DELETE",
    token: state.token,
  });
  assert.equal(del.status, 200);
  const gone = await fetch(`${BASE}/v1/projects/demo-app/screenshots/${shotId}`, {
    headers: { authorization: `Bearer ${state.token}` },
  });
  assert.equal(gone.status, 404);
});

test("webhooks: crud, real delivery with valid HMAC signature", async () => {
  const { createServer } = await import("node:http");
  const { createHmac } = await import("node:crypto");
  const received = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ url: req.url, headers: req.headers, body });
      const moved = /^\/moved-(\d+)$/.exec(req.url);
      if (moved) res.writeHead(Number(moved[1]), { location: "http://127.0.0.1:8979/inside" }).end();
      else res.writeHead(200).end("ok");
    });
  });
  await new Promise((r) => server.listen(8979, "127.0.0.1", r));

  try {
    const created = await api("/v1/projects/demo-app/webhooks", {
      method: "POST",
      token: state.token,
      body: { url: "http://127.0.0.1:8979/hook", events: ["translation.updated"] },
    });
    assert.equal(created.status, 201);
    assert.ok(created.body.secret.startsWith("whsec_"));
    const whId = created.body.id;
    const secret = created.body.secret;

    const list = await api("/v1/projects/demo-app/webhooks", { token: state.token });
    assert.equal(list.body.data.length, 1);
    // same types as the create response: events is an array, active a boolean
    assert.equal(list.body.data[0].active, true);
    assert.deepEqual(list.body.data[0].events, ["translation.updated"]);
    assert.deepEqual(created.body.events, ["translation.updated"]);

    const badEvent = await api("/v1/projects/demo-app/webhooks", {
      method: "POST",
      token: state.token,
      body: { url: "http://127.0.0.1:8979/x", events: ["nope"] },
    });
    assert.equal(badEvent.status, 400);

    // trigger translation.updated
    await api("/v1/projects/demo-app/translations", {
      method: "PUT",
      token: state.token,
      body: { namespace: "default", key: "home.start", language: "vi", text: "Bắt đầu ngay" },
    });

    // delivery is async (waitUntil); poll the receiver
    let hit = null;
    for (let i = 0; i < 40 && !hit; i++) {
      hit = received.find((r) => r.headers["x-locodeck-event"] === "translation.updated");
      if (!hit) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(hit, "webhook was not delivered within 10s");
    const payload = JSON.parse(hit.body);
    assert.equal(payload.event, "translation.updated");
    assert.equal(payload.project, "demo-app");
    assert.equal(payload.data.key, "home.start");
    assert.equal(payload.data.language, "vi");
    const expectSig =
      "sha256=" + createHmac("sha256", secret).update(hit.body).digest("hex");
    assert.equal(hit.headers["x-locodeck-signature"], expectSig);

    const testPing = await api(`/v1/projects/demo-app/webhooks/${whId}/test`, {
      method: "POST",
      token: state.token,
    });
    assert.equal(testPing.body.ok, true);
    assert.equal(testPing.body.status, 200);

    // a redirect is reported and not followed: it may lead where a webhook URL may not
    for (const status of [302, 307]) {
      const moved = await api("/v1/projects/demo-app/webhooks", {
        method: "POST",
        token: state.token,
        body: { url: `http://127.0.0.1:8979/moved-${status}`, events: ["key.deleted"] },
      });
      const ping = await api(`/v1/projects/demo-app/webhooks/${moved.body.id}/test`, { method: "POST", token: state.token });
      assert.equal(ping.body.status, status);
      await api(`/v1/projects/demo-app/webhooks/${moved.body.id}`, { method: "DELETE", token: state.token });
    }
    assert.deepEqual(received.filter((r) => r.url === "/inside"), []);

    const deliveries = await api(`/v1/projects/demo-app/webhooks/${whId}/deliveries`, {
      token: state.token,
    });
    assert.ok(deliveries.body.data.length >= 1);

    const toggle = await api(`/v1/projects/demo-app/webhooks/${whId}`, {
      method: "PATCH",
      token: state.token,
      body: { active: false },
    });
    assert.equal(toggle.status, 200);
    const paused = await api("/v1/projects/demo-app/webhooks", { token: state.token });
    assert.equal(paused.body.data[0].active, false);

    // updates enforce the same 1000-character URL limit as creation
    const longUrl = `http://127.0.0.1:8979/${"a".repeat(1000)}`;
    const tooLong = await api(`/v1/projects/demo-app/webhooks/${whId}`, {
      method: "PATCH",
      token: state.token,
      body: { url: longUrl },
    });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.body.error.code, "validation");
    assert.equal(tooLong.body.error.details.field, "url");

    // a URL within the limit that grows past it once percent-encoded (each é becomes %C3%A9) is
    // refused too, on creation and on update, with a message that says the limit is on the encoded form
    const growsLong = `http://127.0.0.1:8979/${"é".repeat(200)}`;
    assert.ok(growsLong.length <= 1000 && new URL(growsLong).href.length > 1000);
    for (const [method, path] of [["POST", "/v1/projects/demo-app/webhooks"], ["PATCH", `/v1/projects/demo-app/webhooks/${whId}`]]) {
      const encodedTooLong = await api(path, { method, token: state.token, body: { url: growsLong, events: ["key.created"] } });
      assert.equal(encodedTooLong.status, 400, method);
      assert.deepEqual(encodedTooLong.body.error, {
        code: "validation",
        message: "Field too long: url (max 1000 characters once encoded)",
        details: { field: "url" },
      });
    }
    const unchanged = await api("/v1/projects/demo-app/webhooks", { token: state.token });
    assert.equal(unchanged.body.data.length, 1);
    assert.equal(unchanged.body.data[0].url, "http://127.0.0.1:8979/hook");

    const del = await api(`/v1/projects/demo-app/webhooks/${whId}`, {
      method: "DELETE",
      token: state.token,
    });
    assert.equal(del.status, 200);
    const afterList = await api("/v1/projects/demo-app/webhooks", { token: state.token });
    assert.equal(afterList.body.data.length, 0);
  } finally {
    server.close();
  }
});

test("state semantics: unchanged text keeps reviewed, changed text resets", async () => {
  // home.start vi currently 'Bắt đầu ngay' (set in the webhooks test)
  const approve = await api("/v1/projects/demo-app/translations/review", {
    method: "POST",
    token: state.token,
    body: { key: "home.start", language: "vi", action: "approve" },
  });
  assert.equal(approve.body.state, "reviewed");

  // re-PUT the same text without state: no change, approval survives
  const samePut = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { namespace: "default", key: "home.start", language: "vi", text: "Bắt đầu ngay" },
  });
  assert.equal(samePut.body.changed, false);
  let row = await api("/v1/projects/demo-app/translations?language=vi&q=home.start", { token: state.token });
  assert.equal(row.body.data[0].state, "reviewed");

  // re-import the same text: counted unchanged, approval survives
  const imp = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "flat-json", data: { "home.start": "Bắt đầu ngay" } },
  });
  assert.equal(imp.body.unchanged, 1);
  assert.equal(imp.body.updated, 0);
  row = await api("/v1/projects/demo-app/translations?language=vi&q=home.start", { token: state.token });
  assert.equal(row.body.data[0].state, "reviewed");

  // changing the text resets to translated (needs re-review)
  const editPut = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { namespace: "default", key: "home.start", language: "vi", text: "Bắt đầu ngay bây giờ" },
  });
  assert.equal(editPut.body.changed, true);
  row = await api("/v1/projects/demo-app/translations?language=vi&q=home.start", { token: state.token });
  assert.equal(row.body.data[0].state, "translated");
});

test("untranslated state filter includes keys with no translation row", async () => {
  await api("/v1/projects/demo-app/keys", {
    method: "POST",
    token: state.token,
    body: { key: "never.translated" },
  });
  const res = await api("/v1/projects/demo-app/translations?language=vi&state=untranslated&q=never.translated", {
    token: state.token,
  });
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].key, "never.translated");
});

test("xliff parsing edge cases: quoted ids, spacing, empty target", async () => {
  const xlf = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">
  <file source-language="en" target-language="vi" datatype="plaintext" original="locodeck">
    <body>
      <trans-unit id='hello.sq'><source>Single quoted</source><target>Nháy đơn</target></trans-unit>
      <trans-unit id = "hello.spaced"><source>Spaced</source><target>Cách spaced</target></trans-unit>
      <trans-unit id="hello.empty"><source>Empty target</source><target/></trans-unit>
    </body>
  </file>
</xliff>
`;
  const imp = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "xliff", data: xlf },
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.body.inserted + imp.body.updated, 3);

  const sq = await api("/v1/projects/demo-app/translations?language=vi&q=hello.sq", { token: state.token });
  assert.equal(sq.body.data[0].text, "Nháy đơn");
  const spaced = await api("/v1/projects/demo-app/translations?language=vi&q=hello.spaced", { token: state.token });
  assert.equal(spaced.body.data[0].text, "Cách spaced");
  // empty target must stay empty — not fall back to the source text
  const empty = await api("/v1/projects/demo-app/translations?language=vi&q=hello.empty", { token: state.token });
  assert.equal(empty.body.data[0].text, "");
  assert.equal(empty.body.data[0].state, "untranslated");
});

test("xliff export prefixes duplicate keys across namespaces", async () => {
  await api("/v1/projects/demo-app/keys", {
    method: "POST",
    token: state.token,
    body: { key: "dup.key", namespace: "errors" },
  });
  await api("/v1/projects/demo-app/keys", {
    method: "POST",
    token: state.token,
    body: { key: "dup.key" },
  });
  await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { namespace: "errors", key: "dup.key", language: "vi", text: "Lỗi trùng" },
  });
  await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { namespace: "default", key: "dup.key", language: "vi", text: "Trùng mặc định" },
  });
  const exp = await api("/v1/projects/demo-app/export?language=vi&format=xliff", {
    token: state.token,
    raw: true,
  });
  assert.ok(exp.text.includes('<trans-unit id="errors:dup.key">'));
  assert.ok(exp.text.includes('<trans-unit id="default:dup.key">'));
});

test("webhook security: scopes, private hosts, cross-project protection", async () => {
  // a write-only API key must not register webhooks (payloads carry content)
  const keyRes = await api("/v1/projects/demo-app/api-keys", {
    method: "POST",
    token: state.token,
    body: { name: "ci-upload", scopes: "write" },
  });
  assert.equal(keyRes.status, 201);
  const writeOnly = keyRes.body.key;
  const forbidden = await api("/v1/projects/demo-app/webhooks", {
    method: "POST",
    token: writeOnly,
    body: { url: "https://example.com/hook", events: ["translation.updated"] },
  });
  assert.equal(forbidden.status, 403);

  // a webhook's URL can be a credential in itself, and a key that only reads may sit in a public web
  // page: only one that reads and writes, which manages webhooks, lists them and their deliveries
  const keyWith = async (scopes) =>
    (await api("/v1/projects/demo-app/api-keys", { method: "POST", token: state.token, body: { name: `webhooks-${scopes}`, scopes } })).body.key;
  const [readOnly, translator, manager] = [await keyWith("read"), await keyWith("read,translate"), await keyWith("read,write")];
  const hooked = await api("/v1/projects/demo-app/webhooks", {
    method: "POST",
    token: manager,
    body: { url: "https://example.com/hook?token=secret", events: ["key.deleted"] },
  });
  assert.equal(hooked.status, 201);
  for (const path of ["/webhooks", `/webhooks/${hooked.body.id}/deliveries`]) {
    for (const [name, token, lacks] of [["read", readOnly, "write"], ["read,translate", translator, "write"], ["write", writeOnly, "read"]]) {
      const refused = await api(`/v1/projects/demo-app${path}`, { token });
      assert.equal(refused.status, 403, `${name} ${path}`);
      assert.deepEqual(refused.body.error, { code: "forbidden", message: `API key lacks the '${lacks}' scope` }, `${name} ${path}`);
    }
    assert.equal((await api(`/v1/projects/demo-app${path}`, { token: manager })).status, 200, path);
  }
  assert.equal((await api(`/v1/projects/demo-app/webhooks/${hooked.body.id}`, { method: "DELETE", token: manager })).status, 200);

  // link-local/metadata targets are always rejected, on creation and on update
  const moved = await api("/v1/projects/demo-app/webhooks", { method: "POST", token: state.token, body: { url: "https://example.com/hook", events: ["key.created"] } });
  for (const host of ["169.254.169.254", "[::ffff:169.254.169.254]"]) {
    for (const [method, path] of [["POST", ""], ["PATCH", `/${moved.body.id}`]]) {
      const metadata = await api(`/v1/projects/demo-app/webhooks${path}`, {
        method,
        token: state.token,
        body: { url: `http://${host}/latest/meta-data`, events: ["key.created"] },
      });
      assert.equal(metadata.status, 400, `${method} ${host}`);
    }
  }
  assert.equal((await api(`/v1/projects/demo-app/webhooks/${moved.body.id}`, { method: "DELETE", token: state.token })).status, 200);

  // a second user's webhook must be untouchable via the first user's project
  const signup2 = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: "second@example.com", password: "password123", name: "Second" },
  });
  const token2 = signup2.body.token;
  await api("/v1/projects", {
    method: "POST",
    token: token2,
    body: { name: "Other App", slug: "other-app", base_language: "en" },
  });
  const wh2 = await api("/v1/projects/other-app/webhooks", {
    method: "POST",
    token: token2,
    body: { url: "https://example.com/hook", events: ["key.created"] },
  });
  assert.equal(wh2.status, 201);

  const crossDelete = await api(`/v1/projects/demo-app/webhooks/${wh2.body.id}`, {
    method: "DELETE",
    token: state.token,
  });
  assert.equal(crossDelete.status, 404);
  const stillThere = await api("/v1/projects/other-app/webhooks", { token: token2 });
  assert.equal(stillThere.body.data.length, 1);

  // cleanup second user's project
  const delProj = await api("/v1/projects/other-app", { method: "DELETE", token: token2 });
  assert.equal(delProj.status, 200);
});

test("translations matrix: multi-language rows, filters", async () => {
  const res = await api("/v1/projects/demo-app/translations/matrix?languages=en,vi&limit=100", {
    token: state.token,
  });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.languages, ["en", "vi"]);
  const row = res.body.data.find((r) => r.key === "home.start");
  assert.ok(row.translations.en.text.length > 0);
  assert.equal(row.translations.vi.state, "translated");
  assert.ok(row.base_text.length > 0);

  // keys without rows appear in untranslated filtering across languages
  const unt = await api(
    "/v1/projects/demo-app/translations/matrix?languages=en,vi&state=untranslated&q=never.translated",
    { token: state.token },
  );
  assert.equal(unt.body.data.length, 1);
  assert.equal(unt.body.data[0].translations.vi, null);

  // missing filter: key missing in at least one selected language
  const miss = await api("/v1/projects/demo-app/translations/matrix?languages=en,vi&missing=1&q=never.translated", {
    token: state.token,
  });
  assert.equal(miss.body.data.length, 1);

  // tags match case-insensitively, like every other language lookup; the response uses the stored tags
  const mixedCase = await api("/v1/projects/demo-app/translations/matrix?languages=EN,Vi,vi&q=home.start", {
    token: state.token,
  });
  assert.equal(mixedCase.status, 200);
  assert.deepEqual(mixedCase.body.languages, ["en", "vi"]);
  const startRow = mixedCase.body.data.find((r) => r.key === "home.start");
  assert.deepEqual(Object.keys(startRow.translations), ["en", "vi"]);
  assert.equal(startRow.translations.vi.state, "translated");

  const badLang = await api("/v1/projects/demo-app/translations/matrix?languages=en,zz", { token: state.token });
  assert.equal(badLang.status, 404);
  assert.match(badLang.body.error.message, /'zz'/);
  const noLang = await api("/v1/projects/demo-app/translations/matrix", { token: state.token });
  assert.equal(noLang.status, 400);
});

test("translations matrix: search finds a text in the key name, the base text or a requested language", async () => {
  const slug = "search-demo";
  const made = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "Search demo", slug } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  for (const tag of ["vi", "ru"]) {
    assert.equal((await api(`/v1/projects/${slug}/languages`, { method: "POST", token: state.token, body: { tag } })).status, 201);
  }
  const longKey = "checkout.payment.errors.card_declined_insufficient_funds";
  const letters = "АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ абвгдежзийклмнопрстуфхцчшщъыьэюя ăâđêôơư ΟΔΟΣ οδος";
  const texts = {
    en: { "bus.next": "Next stop", "home.title": "Find your 100% electric bus", [longKey]: "Declined" },
    vi: { "bus.next": "Điểm dừng tới", "home.title": "Tìm xe đi Đông Âu và Bắc Âu" },
    ru: { "home.title": "Привет, Санкт-Петербург", letters, hello: "բարև".toUpperCase(), may: "μαΐου".toUpperCase() },
  };
  for (const [language, data] of Object.entries(texts)) {
    const res = await api(`/v1/projects/${slug}/import`, { method: "POST", token: state.token, body: { language, format: "flat-json", data } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  const keys = async (query, path = "/translations/matrix") => {
    const res = await api(`/v1/projects/${slug}${path}?${new URLSearchParams(query)}`, { token: state.token });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data.map((r) => r.key);
  };
  const find = (search, languages = "vi", more = {}) => keys({ languages, search, ...more });

  assert.deepEqual(await find("BUS"), ["bus.next", "home.title"], "key names and base texts, whatever the case of the letters");
  assert.deepEqual(await find("điểm"), ["bus.next"], "a sentence that starts with a letter outside ASCII");
  assert.deepEqual(await find("ПРИВЕТ", "ru"), ["home.title"]);
  for (const text of ["đông âu", "Đông âu", "ĐÔNG ÂU", "đÔNG Âu", "xe đi đông âu và bắc âu"]) assert.deepEqual(await find(text), ["home.title"], text);
  assert.deepEqual(await find("санкт-петербург", "ru"), ["home.title"], "capitals in the middle of a text");
  assert.deepEqual(await find("dong au"), [], "an accent is part of its letter");
  for (const text of ["ΟΔΟΣ ΟΔΟΣ", "οδος οδος"]) assert.deepEqual(await find(text, "ru"), ["letters"], "the two small forms of a sigma");
  for (const [text, key] of [["բարև", "hello"], ["Բարև", "hello"], ["μαΐου", "may"]]) assert.deepEqual(await find(text, "ru"), [key], "a letter whose capital is several");
  assert.deepEqual(await find(letters, "vi,ru", { missing: "1", state: "untranslated", q: "letter", namespace: "default" }), ["letters"], "more letters than one search folds");
  assert.deepEqual(await find("привет", "vi"), [], "only the requested languages");
  assert.deepEqual(await find("%"), ["home.title"], "no wildcards");
  assert.deepEqual(await find("bus_next"), []);
  assert.deepEqual(await find("bus", "vi,ru", { missing: "1" }), ["bus.next"], "together with a filter");
  assert.deepEqual(await find("e", "vi", { limit: "1" }), ["bus.next"], "page by page");
  assert.equal((await api(`/v1/projects/${slug}/translations/matrix?languages=vi&search=${"a".repeat(501)}`, { token: state.token })).status, 400);

  // a key name longer than a LIKE pattern may be is found all the same, wherever key names are searched
  for (const path of ["/keys", "/translations", "/translations/matrix"]) {
    assert.deepEqual(await keys({ language: "vi", languages: "vi", q: longKey.toUpperCase() }, path), [longKey], path);
    assert.deepEqual(await keys({ language: "vi", languages: "vi", q: "bus_next" }, path), ["bus.next"], path);
  }
  assert.equal((await api(`/v1/projects/${slug}`, { method: "DELETE", token: state.token })).status, 200);
});

test("ICU validation on write paths", async () => {
  await api("/v1/projects/demo-app/keys", { method: "POST", token: state.token, body: { key: "qa.icucheck" } });

  const badBrace = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "qa.icucheck", language: "en", text: "{count broken" },
  });
  assert.equal(badBrace.status, 400);

  const noOther = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "qa.icucheck", language: "en", text: "{count, plural, one{# item}}" },
  });
  assert.equal(noOther.status, 400);
  assert.match(noOther.body.error.message, /other/);

  const good = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "qa.icucheck", language: "en", text: "{count, plural, one{# item} other{# items}}" },
  });
  assert.equal(good.status, 200);

  const badImport = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "json", data: { "qa.icucheck": "{unbalanced" } },
  });
  assert.equal(badImport.status, 400);
});

test("QA endpoint flags placeholder mismatches", async () => {
  await api("/v1/projects/demo-app/keys", { method: "POST", token: state.token, body: { key: "qa.placeholders" } });
  await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "qa.placeholders", language: "en", text: "Bus {line} arrives in {minutes} minutes" },
  });
  await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "qa.placeholders", language: "vi", text: "Xe {line} den" },
  });

  const res = await api("/v1/projects/demo-app/qa?language=vi", { token: state.token });
  assert.equal(res.status, 200);
  const row = res.body.data.find((r) => r.key === "qa.placeholders");
  assert.ok(row);
  const codes = row.issues.map((i) => i.code);
  assert.ok(codes.includes("missing_placeholder"));
  assert.ok(row.issues.some((i) => i.detail === "{minutes} is missing"));

  // gaps are findings as well, unless they are left out
  await api("/v1/projects/demo-app/keys", { method: "POST", token: state.token, body: { key: "qa.gap" } });
  await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "qa.gap", language: "en", text: "Nothing here yet" },
  });
  const keysOf = async (query) => {
    const keys = [];
    for (let cursor = ""; cursor !== null; ) {
      const page = await api(`/v1/projects/demo-app/qa?language=vi${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { token: state.token });
      assert.equal(page.status, 200);
      keys.push(...page.body.data.map((r) => r.key));
      cursor = page.body.next_cursor;
    }
    return keys;
  };
  const all = await keysOf("");
  assert.ok(all.includes("qa.gap"));
  const written = await keysOf("&missing=0");
  assert.ok(written.includes("qa.placeholders"));
  assert.ok(!written.includes("qa.gap"));
  // page by page, however small, every key is checked once
  assert.deepEqual(await keysOf("&limit=1"), all);
  assert.deepEqual(await keysOf("&limit=1&missing=0"), written);

  const noLang = await api("/v1/projects/demo-app/qa", { token: state.token });
  assert.equal(noLang.status, 400);
  // the base language has findings of its own, for which nothing else is needed
  const ofBase = await api("/v1/projects/demo-app/qa?language=en&limit=200", { token: state.token });
  assert.equal(ofBase.status, 200);
  assert.ok(!ofBase.body.data.some((r) => ["qa.placeholders", "qa.gap"].includes(r.key)), "both have a good text");
});

// The runtime of the Worker brings the plural rules, so this asks the server and not Node.
test("the checks know the plural forms of each language", async () => {
  const project = "/v1/projects/plural-forms";
  assert.equal((await api("/v1/projects", { method: "POST", token: state.token, body: { slug: "plural-forms", name: "Plural forms" } })).status, 201);
  const tags = ["en", "pl", "ru", "ar", "cy", "fr", "pt-BR", "vi"];
  for (const tag of tags.slice(1)) assert.equal((await api(`${project}/languages`, { method: "POST", token: state.token, body: { tag } })).status, 201);
  const items = tags.flatMap((language) => [
    { key: "files", language, text: "{n, plural, one {# a} other {# b}}" },
    { key: "place", language, text: language === "en" ? "{n}" : "{n, selectordinal, other {#}}" },
    { key: "names", language, text: "{n, plural, one {# a} few {# b} many {# c} zero {# d} two {# e} other {# f}}".replace("few", language === "en" ? "few" : "kilka") },
  ]);
  const written = await api(`${project}/translations/batch`, { method: "PUT", token: state.token, body: { items } });
  assert.equal(written.status, 200, JSON.stringify(written.body));

  const issues = {};
  for (const tag of tags.slice(1)) {
    const res = await api(`${project}/qa?language=${tag}`, { token: state.token });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    issues[tag] = Object.fromEntries(res.body.data.map((row) => [row.key, row.issues.map((issue) => `${issue.code.split("_")[0]} ${/"([^"]+)"/.exec(issue.detail)[1]}`).join(", ")]));
  }
  assert.deepEqual(issues, {
    pl: { files: "missing few, missing many", names: "unknown kilka, missing few" },
    ru: { files: "missing few, missing many", names: "unknown kilka, missing few" },
    ar: { files: "missing zero, missing two, missing few, missing many", names: "unknown kilka, missing few" },
    cy: { files: "missing zero, missing two, missing few, missing many", place: "missing zero, missing one, missing two, missing few, missing many", names: "unknown kilka, missing few" },
    fr: { place: "missing one", names: "unknown kilka" },
    "pt-BR": { names: "unknown kilka" },
    vi: { place: "missing one", names: "unknown kilka" },
  });
});

test("project auto_mt flag roundtrip", async () => {
  const on = await api("/v1/projects/demo-app", {
    method: "PATCH",
    token: state.token,
    body: { auto_mt: true },
  });
  assert.equal(on.status, 200);
  const proj = await api("/v1/projects/demo-app", { token: state.token });
  assert.equal(proj.body.auto_mt, true);
  await api("/v1/projects/demo-app", { method: "PATCH", token: state.token, body: { auto_mt: false } });
  const proj2 = await api("/v1/projects/demo-app", { token: state.token });
  assert.equal(proj2.body.auto_mt, false);

  const bad = await api("/v1/projects/demo-app", {
    method: "PATCH",
    token: state.token,
    body: { auto_mt: "yes" },
  });
  assert.equal(bad.status, 400);
});

test("what a project says about its app is read and changed like its settings", async () => {
  const path = "/v1/projects/demo-app";
  const about = async () => (await api(path, { token: state.token })).body.about;
  const say = (text, token = state.token) => api(path, { method: "PATCH", token, body: { about: text } });
  assert.equal(await about(), "");
  assert.equal((await say("  A game about trains, for children.\n")).status, 200);
  assert.equal(await about(), "A game about trains, for children.");
  // another setting leaves it, and an empty text takes it away
  assert.equal((await api(path, { method: "PATCH", token: state.token, body: { auto_mt: false } })).status, 200);
  assert.equal(await about(), "A game about trains, for children.");
  assert.equal((await say("")).status, 200);
  assert.equal(await about(), "");

  assert.equal((await say("x".repeat(500))).status, 200);
  for (const text of ["x".repeat(501), 5]) {
    const refused = await say(text);
    assert.deepEqual([refused.status, refused.body.error.details], [400, { field: "about" }]);
  }
  assert.equal((await say("")).status, 200);
  // settings are for people, not for a key of the project
  assert.equal((await say("By a key", state.projectKey)).status, 401);
});

// ---------- glossary ----------

const GLOSSARY = "/v1/projects/words/glossary";
const changeGlossary = (body, token = state.token) => api(GLOSSARY, { method: "PATCH", token, body });
// the glossary without what differs from run to run
const words = (body) => body.data.map(({ id, updated_at, ...entry }) => entry);
const entry = (term, rest = {}) => ({ term, note: "", keep: false, translations: {}, ...rest });
async function refusedGlossary(body, status, code) {
  const before = (await api(GLOSSARY, { token: state.token })).body;
  const res = await changeGlossary(body);
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.deepEqual((await api(GLOSSARY, { token: state.token })).body, before, "nothing changed");
  return res.body.error;
}

test("a glossary is changed in one request, by term or by ID", async () => {
  assert.equal((await api("/v1/projects", { method: "POST", token: state.token, body: { name: "Words" } })).status, 201);
  for (const tag of ["vi", "pt-BR"]) {
    assert.equal((await api("/v1/projects/words/languages", { method: "POST", token: state.token, body: { tag } })).status, 201);
  }
  assert.deepEqual((await api(GLOSSARY, { token: state.token })).body, { data: [], limit: 500 });

  const made = await changeGlossary({
    set: [
      { term: " Station ", note: "Where trains  stop", translations: { VI: "ga", "pt-BR": "estação" } },
      { term: "locodeck", keep: true },
      { term: "driver" },
    ],
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual(words(made.body), [
    entry("driver"),
    entry("locodeck", { keep: true }),
    entry("Station", { note: "Where trains stop", translations: { "pt-BR": "estação", vi: "ga" } }),
  ]);
  assert.equal(made.body.limit, 500);
  assert.deepEqual((await api(GLOSSARY, { token: state.token })).body, made.body, "the answer is what GET answers");

  // by the term, whatever its case: what is left out stays, translations are merged, and the spelling stays
  const [driver, , station] = made.body.data;
  const merged = await changeGlossary({ set: [{ term: "STATION", translations: { vi: "trạm", "pt-BR": null } }] });
  assert.deepEqual(words(merged.body)[2], entry("Station", { note: "Where trains stop", translations: { vi: "trạm" } }));
  assert.equal(merged.body.data[2].id, station.id);
  assert.ok(merged.body.data[2].updated_at > station.updated_at);
  assert.equal(merged.body.data[0].updated_at, driver.updated_at, "the others are as they were");
  // the same again changes nothing
  assert.deepEqual((await changeGlossary({ set: [{ term: "Station", translations: { vi: "trạm" } }] })).body, merged.body);
  assert.deepEqual((await changeGlossary({ set: [] })).body, merged.body);

  // by the ID, the term too; two entries may trade theirs
  const renamed = await changeGlossary({ set: [{ id: driver.id, term: "Station" }, { id: station.id, term: "driver", note: "" }] });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.deepEqual(words(renamed.body), [entry("driver", { translations: { vi: "trạm" } }), entry("locodeck", { keep: true }), entry("Station")]);
  assert.deepEqual([renamed.body.data[0].id, renamed.body.data[2].id], [station.id, driver.id]);

  // terms and IDs are removed, one that is not there is passed over, and a term removed can be made anew
  const removed = await changeGlossary({ remove: ["nothing", "LOCODECK", station.id, "station"], set: [{ term: "Station", note: "New" }] });
  assert.deepEqual(words(removed.body), [entry("Station", { note: "New" })]);
  assert.notEqual(removed.body.data[0].id, driver.id);
});

test("a glossary change that cannot be done whole is not done", async () => {
  const { data } = (await changeGlossary({ set: [{ term: "Đường ray", translations: { vi: "ray" } }, { term: "Ὀδός" }] })).body;
  const good = { term: "ticket" };

  // letters of every script count as the same whatever their case
  assert.equal((await changeGlossary({ set: [{ term: "đƯỜNG RAY", note: "By another spelling" }] })).body.data.length, data.length);
  assert.equal((await changeGlossary({ set: [{ term: "ὈΔΌΣ", note: "At the end of a word" }] })).body.data.length, data.length);
  const idOf = (term) => data.find((e) => e.term === term).id;
  for (const [id, term, held] of [
    [idOf("Station"), "đường RAY", "Đường ray"],
    [idOf("Station"), "ὈΔΌΣ", "Ὀδός"],
    [idOf("Đường ray"), "station", "Station"],
  ]) {
    const clash = await refusedGlossary({ set: [good, { id, term }] }, 409, "conflict");
    assert.deepEqual([clash.message, clash.details], [`The glossary has '${held}' already`, { term }]);
  }

  // one that is only to be added, as someone else added it meanwhile
  const twice = await refusedGlossary({ set: [good, { term: "ĐƯỜNG  ray", note: "mine", new: true }] }, 409, "conflict");
  assert.deepEqual([twice.message, twice.details], ["The glossary has 'Đường ray' already", { term: "ĐƯỜNG ray" }]);
  await refusedGlossary({ set: [{ id: idOf("Station"), note: "x", new: true }] }, 400, "validation");
  await refusedGlossary({ set: [{ term: "platform", new: "yes" }] }, 400, "validation");
  const added = (await changeGlossary({ set: [{ term: "platform", new: true }] })).body.data;
  assert.equal(added.length, data.length + 1);
  await changeGlossary({ remove: ["platform"] });

  assert.equal((await refusedGlossary({ set: [good, { id: "no-such-entry", note: "x" }] }, 404, "not_found")).details.index, 1);
  assert.match((await refusedGlossary({ set: [good, { term: "x", translations: { fr: "y" } }] }, 404, "not_found")).message, /set\[1\].*'fr'/);
  for (const bad of [
    {},
    { set: "ticket" },
    { remove: [5] },
    { remove: [""] },
    { set: [good, "ticket"] },
    { set: [good, {}] },
    { set: [good, { term: "  " }] },
    { set: [good, { term: "x".repeat(101) }] },
    { set: [good, { term: "x", note: "x".repeat(201) }] },
    { set: [good, { term: "x", keep: "yes" }] },
    { set: [good, { term: "x", translations: ["ga"] }] },
    { set: [good, { term: "x", translations: { vi: "x".repeat(101) } }] },
    { set: [good, { term: "x", translations: { vi: 5 } }] },
    // the word of the base language is the term
    { set: [good, { term: "x", translations: { en: "x" } }] },
    // a term is translated or kept, not both
    { set: [good, { term: "x", keep: true, translations: { vi: "y" } }] },
    { set: Array.from({ length: 101 }, (_, i) => ({ term: `t${i}` })) },
    { remove: Array.from({ length: 101 }, (_, i) => `t${i}`) },
  ]) {
    await refusedGlossary(bad, 400, "validation");
  }
});

test("a term that is kept has no translations, and one that gets some is not kept any more", async () => {
  const one = async (change) => words((await changeGlossary({ set: [{ term: "Đường ray", ...change }] })).body).find((e) => e.term === "Đường ray");
  const { note } = await one({ note: "" });
  assert.deepEqual(await one({ keep: true }), entry("Đường ray", { note, keep: true }));
  // taking a translation away is no translation
  assert.deepEqual(await one({ translations: { vi: "" } }), entry("Đường ray", { note, keep: true }));
  assert.deepEqual(await one({ keep: true, translations: { vi: null } }), entry("Đường ray", { note, keep: true }));
  assert.deepEqual(await one({ translations: { vi: "đường sắt" } }), entry("Đường ray", { note, translations: { vi: "đường sắt" } }));
  assert.deepEqual(await one({ keep: false }), entry("Đường ray", { note, translations: { vi: "đường sắt" } }));
});

test("a language that leaves the project takes its glossary texts, and the base language has none", async () => {
  const rail = async () => (await api(GLOSSARY, { token: state.token })).body.data.find((e) => e.term === "Đường ray").translations;
  await changeGlossary({ set: [{ term: "Đường ray", translations: { vi: "đường sắt", "pt-BR": "trilho" } }] });
  const language = (method, tag, body) => api(`/v1/projects/words/languages${tag}`, { method, token: state.token, body });

  // while a language is the base one its texts wait
  assert.equal((await language("PATCH", "/vi", { is_base: true })).status, 200);
  assert.deepEqual(await rail(), { "pt-BR": "trilho" });
  assert.equal((await language("PATCH", "/en", { is_base: true })).status, 200);
  assert.deepEqual(await rail(), { "pt-BR": "trilho", vi: "đường sắt" });

  assert.equal((await language("DELETE", "/pt-BR")).status, 200);
  assert.deepEqual(await rail(), { vi: "đường sắt" });
  assert.equal((await language("POST", "", { tag: "pt-BR" })).status, 201);
  assert.deepEqual(await rail(), { vi: "đường sắt" });
});

test("a glossary follows the scopes of a credential, and holds 500 entries", async () => {
  const key = async (scopes) =>
    (await api("/v1/projects/words/api-keys", { method: "POST", token: state.token, body: { name: scopes, scopes } })).body.key;
  const [reads, writes, both] = [await key("read"), await key("write"), await key("read,write")];
  const get = (token) => api(GLOSSARY, { token });
  assert.equal((await get()).status, 401);
  assert.equal((await get(reads)).status, 200);
  assert.equal((await changeGlossary({ set: [{ term: "by a key" }] }, reads)).status, 403);
  assert.equal((await get(writes)).status, 403);
  // one that may only write changes the glossary, and is not told what it holds
  assert.deepEqual(await changeGlossary({ set: [{ term: "by a key" }] }, writes), { status: 200, body: { data: [], limit: 500 } });
  assert.ok((await changeGlossary({ set: [{ term: "by a key", note: "x" }] }, both)).body.data.some((e) => e.term === "by a key" && e.note === "x"));
  assert.equal((await api(GLOSSARY, { token: state.projectKey })).status, 403, "a key of another project");

  const terms = Array.from({ length: 500 }, (_, i) => `term ${i}`);
  await changeGlossary({ remove: (await get(reads)).body.data.map((e) => e.id) });
  for (let i = 0; i < 500; i += 100) assert.equal((await changeGlossary({ set: terms.slice(i, i + 100).map((term) => ({ term })) })).status, 200);
  assert.equal((await refusedGlossary({ set: [{ term: "one more" }] }, 400, "validation")).details.limit, 500);
  // in place of another one there is room
  assert.equal((await changeGlossary({ remove: ["term 0"], set: [{ term: "one more" }] })).body.data.length, 500);
  assert.equal((await api("/v1/projects/words", { method: "DELETE", token: state.token })).status, 200);
});

test("PUT translations accepts empty text (clearing a translation)", async () => {
  const res = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "home.start", language: "vi", text: "" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.changed, true);
  const matrix = await api("/v1/projects/demo-app/translations/matrix?languages=en,vi&q=home.start", {
    token: state.token,
  });
  assert.equal(matrix.body.data[0].translations.vi.text, "");
  assert.equal(matrix.body.data[0].translations.vi.state, "untranslated");
  // an explicit --state reviewed on empty text is clamped to untranslated
  const clamp = await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "home.start", language: "vi", text: "", state: "reviewed" },
  });
  assert.equal(clamp.status, 200);
  const matrix2 = await api("/v1/projects/demo-app/translations/matrix?languages=en,vi&q=home.start", {
    token: state.token,
  });
  assert.equal(matrix2.body.data[0].translations.vi.state, "untranslated");
  // restore for later tests
  await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { key: "home.start", language: "vi", text: "Bắt đầu" },
  });
});

test("screenshot oversize upload rejected before buffering", async () => {
  const big = Buffer.alloc(5 * 1024 * 1024 + 1, 1);
  const res = await fetch(`${BASE}/v1/projects/demo-app/keys/app.title/screenshots?namespace=default`, {
    method: "POST",
    headers: { authorization: `Bearer ${state.token}`, "content-type": "image/png" },
    body: big,
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error.message, /too large/);
});

test("import emptying a translation marks it untranslated", async () => {
  await api("/v1/projects/demo-app/translations", {
    method: "PUT",
    token: state.token,
    body: { namespace: "default", key: "hello.sq", language: "vi", text: "Tạm thời có text" },
  });
  const imp = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "flat-json", data: { "hello.sq": "" } },
  });
  assert.equal(imp.body.updated, 1);
  const row = await api("/v1/projects/demo-app/translations?language=vi&q=hello.sq", { token: state.token });
  assert.equal(row.body.data[0].text, "");
  assert.equal(row.body.data[0].state, "untranslated");
});

test("translation webhook carries the state actually saved", async () => {
  const { createServer } = await import("node:http");
  const received = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise((r) => server.listen(8978, "127.0.0.1", r));
  try {
    const created = await api("/v1/projects/demo-app/webhooks", {
      method: "POST",
      token: state.token,
      body: { url: "http://127.0.0.1:8978/hook", events: ["translation.updated"] },
    });
    assert.equal(created.status, 201);

    // PUT without an explicit state: payload must carry the state actually
    // saved — text changed here, so it resets to 'translated'
    await api("/v1/projects/demo-app/translations", {
      method: "PUT",
      token: state.token,
      body: { namespace: "default", key: "home.start", language: "vi", text: "Bắt đầu ngay bây giờ!" },
    });
    let hit = null;
    for (let i = 0; i < 40 && !hit; i++) {
      hit = received.find((r) => r.headers["x-locodeck-event"] === "translation.updated");
      if (!hit) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(hit, "webhook not delivered");
    const payload = JSON.parse(hit.body);
    assert.equal(payload.data.state, "translated");
    assert.equal(payload.data.text, "Bắt đầu ngay bây giờ!");

    await api(`/v1/projects/demo-app/webhooks/${created.body.id}`, { method: "DELETE", token: state.token });
  } finally {
    server.close();
  }
});

test("xliff id attribute containing '>' and decoy id in other attrs", async () => {
  const xlf = `<?xml version="1.0"?>
<xliff version="1.2"><file source-language="en" target-language="vi"><body>
  <trans-unit id="hello.gt&gt;key"><source>GT</source><target>Lớn hơn</target></trans-unit>
  <trans-unit resname="id='decoy'" id="hello.real"><source>Real</source><target>Thật</target></trans-unit>
</body></file></xliff>`;
  const imp = await api("/v1/projects/demo-app/import", {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "xliff", data: xlf },
  });
  assert.equal(imp.status, 200);
  assert.equal(imp.body.inserted + imp.body.updated, 2);
  const gt = await api("/v1/projects/demo-app/translations?language=vi&q=hello.gt", { token: state.token });
  assert.equal(gt.body.data[0].key, "hello.gt>key");
  assert.equal(gt.body.data[0].text, "Lớn hơn");
  const real = await api("/v1/projects/demo-app/translations?language=vi&q=hello.real", { token: state.token });
  assert.equal(real.body.data[0].text, "Thật");
});

test("public dns names that look like private prefixes are allowed", async () => {
  const ok1 = await api("/v1/projects/demo-app/webhooks", {
    method: "POST",
    token: state.token,
    body: { url: "https://10.example.com/hook", events: ["key.created"] },
  });
  assert.equal(ok1.status, 201);
  await api(`/v1/projects/demo-app/webhooks/${ok1.body.id}`, { method: "DELETE", token: state.token });
  // but the metadata ip literal itself is always rejected
  const meta = await api("/v1/projects/demo-app/webhooks", {
    method: "POST",
    token: state.token,
    body: { url: "http://169.254.169.254/latest", events: ["key.created"] },
  });
  assert.equal(meta.status, 400);
});

test("cors preflight for SDK cross-origin calls", async () => {
  const res = await fetch(`${BASE}/v1/projects/demo-app/keys`, {
    method: "OPTIONS",
    headers: {
      origin: "https://customer-site.example",
      "access-control-request-method": "GET",
      "access-control-request-headers": "authorization",
    },
  });
  assert.ok([200, 204].includes(res.status));
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
});

test("project slugs start and end with a letter or digit", async () => {
  for (const slug of ["-", "-a", "a-", "A", "a_b", "a b"]) {
    const bad = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "Slug check", slug } });
    assert.equal(bad.status, 400, `slug ${JSON.stringify(slug)}`);
    assert.equal(bad.body.error.code, "validation");
    assert.equal(bad.body.error.details.field, "slug");
  }

  // one letter or digit is a valid slug
  const single = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "Seven", slug: "7" } });
  assert.equal(single.status, 201);
  assert.equal(single.body.slug, "7");
  assert.equal((await api("/v1/projects/7", { method: "DELETE", token: state.token })).status, 200);

  // a slug derived from a long name never ends with the hyphen left where it was cut
  const long = await api("/v1/projects", {
    method: "POST",
    token: state.token,
    body: { name: `${"q".repeat(63)} tail` },
  });
  assert.equal(long.status, 201);
  assert.equal(long.body.slug, "q".repeat(63));
  assert.equal((await api(`/v1/projects/${long.body.slug}`, { method: "DELETE", token: state.token })).status, 200);
});

test("without an ID a project gets the one of its name, numbered when that is taken, also when requests race", async () => {
  const make = (body) => api("/v1/projects", { method: "POST", token: state.token, body });
  const slugs = [];
  const named = async (name) => {
    const res = await make({ name });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.name, name);
    slugs.push(res.body.slug);
    return res.body.slug;
  };
  assert.deepEqual([await named("Metro bus"), await named("Metro bus")], ["metro-bus", "metro-bus-2"]);
  // the project is there under its ID, with its base language
  const second = await api("/v1/projects/metro-bus-2", { token: state.token });
  assert.deepEqual(second.body.languages, [{ tag: "en", name: "en", is_base: true, checks: {}, note: "" }]);

  // ten at once, for two accounts: each its own number, and random digits once 2 to 9 are taken
  const other = await api("/v1/auth/signup", { method: "POST", body: { email: "numbered@example.com", password: "password123" } });
  const raced = await Promise.all(
    Array.from({ length: 10 }, (_, i) => api("/v1/projects", { method: "POST", token: i % 2 ? state.token : other.body.token, body: { name: "Metro bus" } })),
  );
  assert.deepEqual(raced.map((res) => res.status), Array(10).fill(201));
  const got = raced.map((res) => res.body.slug);
  assert.deepEqual(got.filter((slug) => /-\d$/.test(slug)).sort(), [3, 4, 5, 6, 7, 8, 9].map((n) => `metro-bus-${n}`));
  const random = got.filter((slug) => /^metro-bus-[1-9]\d{3}$/.test(slug));
  assert.equal(new Set(random).size, 3, String(got));
  for (const [i, slug] of got.entries()) assert.equal((await api(`/v1/projects/${slug}`, { method: "DELETE", token: i % 2 ? state.token : other.body.token })).status, 200);

  assert.equal(await named("Đặt xe"), "dat-xe");
  // names without anything an ID can hold
  assert.deepEqual([await named("東京"), await named("!?")], ["project", "project-2"]);
  // a long name is cut to make room for its number
  const long = `${"q".repeat(61)} tail`;
  assert.deepEqual([await named(long), await named(long)], [`${"q".repeat(61)}-ta`, `${"q".repeat(61)}-2`]);

  // an ID that is asked for is that one or none, also when two ask for it at once
  const taken = await make({ name: "Metro bus", slug: "metro-bus" });
  assert.deepEqual([taken.status, taken.body.error.code, taken.body.error.details], [409, "conflict", { slug: "metro-bus" }]);
  const wanted = await Promise.all(Array.from({ length: 5 }, () => make({ name: "Wanted", slug: "wanted" })));
  assert.deepEqual(wanted.map((res) => res.status).sort(), [201, 409, 409, 409, 409]);
  slugs.push("wanted");
  for (const slug of slugs) assert.equal((await api(`/v1/projects/${slug}`, { method: "DELETE", token: state.token })).status, 200, slug);
});

test("key lists are ordered by namespace and key, page after page", async () => {
  const slug = "order-app";
  const created = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "Order", slug } });
  assert.equal(created.status, 201);
  await api(`/v1/projects/${slug}/languages`, { method: "POST", token: state.token, body: { tag: "vi" } });
  // created out of order, in two namespaces, with keys a query string would mangle if a cursor carried them raw
  const keys = [
    ["default", "nav.home"],
    ["errors", "e.404"],
    ["default", "home.title"],
    ["default", "zürich.title"],
    ["default", "a+b c&d=1"],
    ["errors", "e.500"],
    ["default", "cart.items"],
  ];
  for (const [namespace, key] of keys) {
    const r = await api(`/v1/projects/${slug}/keys`, { method: "POST", token: state.token, body: { namespace, key } });
    assert.equal(r.status, 201, key);
  }
  const expected = [
    "default/a+b c&d=1",
    "default/cart.items",
    "default/home.title",
    "default/nav.home",
    "default/zürich.title",
    "errors/e.404",
    "errors/e.500",
  ];

  const walk = async (path) => {
    const seen = [];
    let cursor = null;
    for (let i = 0; i < 10; i++) {
      const sep = path.includes("?") ? "&" : "?";
      const res = await api(`${path}${sep}limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, {
        token: state.token,
      });
      assert.equal(res.status, 200, path);
      seen.push(...res.body.data.map((r) => `${r.namespace}/${r.key}`));
      cursor = res.body.next_cursor;
      if (!cursor) return seen;
    }
    throw new Error(`${path}: pagination did not end`);
  };
  assert.deepEqual(await walk(`/v1/projects/${slug}/keys`), expected);
  assert.deepEqual(await walk(`/v1/projects/${slug}/translations?language=vi`), expected);
  assert.deepEqual(await walk(`/v1/projects/${slug}/translations/matrix?languages=en,vi`), expected);

  for (const cursor of ["not-a-cursor", "%%%", "WyJvbmx5LW9uZSJd"]) {
    const bad = await api(`/v1/projects/${slug}/keys?cursor=${encodeURIComponent(cursor)}`, { token: state.token });
    assert.equal(bad.status, 400, cursor);
    assert.equal(bad.body.error.code, "validation");
  }

  assert.equal((await api(`/v1/projects/${slug}`, { method: "DELETE", token: state.token })).status, 200);
});

test("nested JSON export keeps object-member names as plain keys", async () => {
  const created = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "Proto check", slug: "proto-check" } });
  assert.equal(created.status, 201);
  const imported = await api("/v1/projects/proto-check/import", {
    method: "POST",
    token: state.token,
    body: { language: "en", format: "flat-json", data: { "__proto__.auto_mt": "on", "app.title": "Title" } },
  });
  assert.ok(imported.status < 300, JSON.stringify(imported.body));

  const exported = await api("/v1/projects/proto-check/export?language=en&format=json", { token: state.token, raw: true });
  assert.equal(exported.status, 200);
  const doc = JSON.parse(exported.text);
  assert.ok(Object.hasOwn(doc, "__proto__"), exported.text);
  assert.equal(doc.app.title, "Title");
  // the prototype every request in the isolate shares was left alone: a body without auto_mt
  // is not read as having one
  const renamed = await api("/v1/projects/proto-check", { method: "PATCH", token: state.token, body: { name: "Proto check 2" } });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal((await api("/v1/projects/proto-check", { token: state.token })).body.auto_mt, false);
  assert.equal((await api("/v1/projects/proto-check", { method: "DELETE", token: state.token })).status, 200);
});

test("imports far beyond 100 entries, and lists of 100 keys, stay within D1's parameter limit", async () => {
  const created = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "Bulk import", slug: "bulk-import" } });
  assert.equal(created.status, 201);
  assert.equal((await api("/v1/projects/bulk-import/languages", { method: "POST", token: state.token, body: { tag: "vi" } })).status, 201);
  const data = Object.fromEntries(Array.from({ length: 1100 }, (_, i) => [`bulk.k${String(i).padStart(4, "0")}`, `Text ${i}`]));
  const body = { language: "en", format: "flat-json", data };

  const first = await api("/v1/projects/bulk-import/import", { method: "POST", token: state.token, body });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.created_keys, 1100);
  assert.equal(first.body.inserted, 1100);
  const again = await api("/v1/projects/bulk-import/import", { method: "POST", token: state.token, body });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.created_keys, 0);
  assert.equal(again.body.unchanged, 1100);

  // the documented key length applies to imported keys too
  const long = await api("/v1/projects/bulk-import/import", {
    method: "POST",
    token: state.token,
    body: { language: "en", format: "flat-json", data: { ["k".repeat(501)]: "Too long" } },
  });
  assert.equal(long.status, 400);
  assert.match(long.body.error.message, /Key too long: 501 characters \(max 500\)/);

  // 100 keys plus the statement's other parameters: Workers AI may be unavailable locally
  const keys = Object.keys(data).slice(0, 100);
  const run = await api("/v1/projects/bulk-import/translate", {
    method: "POST",
    token: state.token,
    body: { language: "vi", keys, limit: 100 },
  });
  if (run.status === 200) assert.equal(run.body.translated + run.body.failed_keys.length, 100);
  else {
    assert.equal(run.status, 502, JSON.stringify(run.body));
    assert.equal(run.body.error.code, "mt_unavailable");
  }

  assert.equal((await api("/v1/projects/bulk-import", { method: "DELETE", token: state.token })).status, 200);
});

test("sign-in settings: no browser check unless the instance turns Turnstile on, no operator unless it names one", async () => {
  const config = await api("/v1/auth/config");
  assert.equal(config.status, 200);
  const { providers, ...rest } = config.body;
  assert.deepEqual(rest, { turnstile_site_key: null, billing: false, password_reset: true, email_code: true, site: null });
  assert.deepEqual(providers.map((p) => p.id), ["google", "github"]);
  // without Turnstile, a token sent anyway is ignored
  const signup = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: "stray-token@example.com", password: "password123", turnstile_token: "XXXX.DUMMY.TOKEN.XXXX" },
  });
  assert.equal(signup.status, 201, JSON.stringify(signup.body));
});

test("gettext plural entries are refused, and the context of an entry is part of its key", async () => {
  const created = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "PO edges", slug: "po-edges" } });
  assert.equal(created.status, 201);
  const po = [
    'msgid ""',
    'msgstr ""',
    '"Content-Type: text/plain; charset=UTF-8\\n"',
    "",
    'msgctxt "menu"',
    'msgid "po.open"',
    'msgstr "Open"',
    "",
    'msgctxt ""',
    '"toolbar"',
    'msgid ""',
    '"po.save"',
    'msgstr "Sa"',
    '"ve"',
    "",
  ].join("\n");
  const ok = await api("/v1/projects/po-edges/import", { method: "POST", token: state.token, body: { language: "en", format: "po", data: po } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const exported = await api("/v1/projects/po-edges/export?language=en&format=flat-json", { token: state.token, raw: true });
  assert.deepEqual(JSON.parse(exported.text), { "menu␄po.open": "Open", "toolbar␄po.save": "Save" });

  const plural = [
    'msgid "po.files"',
    'msgid_plural "po.files"',
    'msgstr[0] "{n} file"',
    'msgstr[1] "{n} files"',
    "",
    'msgid "po.ok"',
    'msgstr "OK"',
    "",
  ].join("\n");
  const refused = await api("/v1/projects/po-edges/import", { method: "POST", token: state.token, body: { language: "en", format: "po", data: plural } });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, "validation");
  assert.match(refused.body.error.message, /^Gettext plural entries are not supported \(1: "po\.files"\)\. Write each as one ICU plural message/);
  assert.equal(refused.body.error.details.plural_entries, 1);
  // nothing from the refused file was written
  const keys = await api("/v1/projects/po-edges/keys", { token: state.token });
  assert.deepEqual(keys.body.data.map((k) => k.key).sort(), ["menu␄po.open", "toolbar␄po.save"]);

  assert.equal((await api("/v1/projects/po-edges", { method: "DELETE", token: state.token })).status, 200);
});

test("PO and XLIFF imports name what is not translated yet, and keep what the project has for it", async () => {
  const at = "/v1/projects/left-out";
  const post = async (path, body) => {
    const res = await api(path, { method: "POST", token: state.token, body });
    assert.ok(res.status < 300, JSON.stringify(res.body));
    return res.body;
  };
  const texts = async (language) => (await api(`${at}/export?language=${language}&format=flat-json`, { token: state.token })).body;
  await post("/v1/projects", { name: "Left out", slug: "left-out", base_language: "en" });
  await post(`${at}/languages`, { tag: "vi" });
  await post(`${at}/import`, { language: "en", format: "flat-json", data: { open: "Open", shut: "Shut", old: "Old" } });
  await post(`${at}/import`, { language: "vi", format: "flat-json", data: { open: "Mở", shut: "Đóng" } });

  const po = '#, python-format, fuzzy\nmsgid "open"\nmsgstr "Mở?"\n\nmsgid "shut"\nmsgstr "Đóng lại"\n\n#, fuzzy\nmsgid "new"\nmsgstr "Mới?"\n';
  const poLeftOut = [
    { key: "open", language: "vi", reason: "is marked fuzzy" },
    { key: "new", language: "vi", reason: "is marked fuzzy" },
  ];
  const poDry = await post(`${at}/import`, { language: "vi", format: "po", data: po, dry_run: true });
  assert.deepEqual([poDry.new_keys, poDry.absent_keys, poDry.left_out], [[], ["old"], poLeftOut]);
  const poDone = await post(`${at}/import`, { language: "vi", format: "po", data: po });
  assert.deepEqual([poDone.total_entries, poDone.created_keys, poDone.updated, poDone.left_out], [1, 0, 1, poLeftOut]);
  assert.deepEqual(await texts("vi"), { open: "Mở", shut: "Đóng lại" });

  const xlf = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2"><file source-language="en" datatype="plaintext" original="ng"><body>
  <trans-unit id="open"><source>Open</source></trans-unit>
  <trans-unit id="hi"><source>Hi <x id="1" equiv-text="{{name}}"/></source></trans-unit>
</body></file></xliff>`;
  const xliffLeftOut = ["open", "hi"].map((key) => ({ key, language: "vi", reason: "has no <target>" }));
  const xliffDry = await post(`${at}/import`, { language: "vi", format: "xliff", data: xlf, dry_run: true });
  assert.deepEqual([xliffDry.total_entries, xliffDry.new_keys, xliffDry.absent_keys, xliffDry.left_out], [0, [], ["old", "shut"], xliffLeftOut]);
  const xliffDone = await post(`${at}/import`, { language: "vi", format: "xliff", data: xlf });
  assert.deepEqual([xliffDone.created_keys, xliffDone.updated, xliffDone.left_out], [0, 0, xliffLeftOut]);
  assert.deepEqual(await texts("vi"), { open: "Mở", shut: "Đóng lại" });
  // the same file brings the texts of the base language
  const base = await post(`${at}/import`, { language: "en", format: "xliff", data: xlf });
  assert.deepEqual([base.created_keys, base.unchanged, base.left_out], [1, 1, []]);
  assert.equal((await texts("en")).hi, 'Hi <x id="1" equiv-text="{{name}}"/>');

  // a text that no app could show stops the file, and the answer says which
  const broken = await api(`${at}/import`, { method: "POST", token: state.token, body: { language: "en", format: "flat-json", data: { fine: "Fine", who: "{g, select, male {He}}" } } });
  assert.equal(broken.status, 400);
  assert.deepEqual(broken.body.error, { code: "validation", message: "Text of 'who': Select block for 'g' must include an 'other' case", details: { key: "who" } });
  assert.ok(!("fine" in (await texts("en"))));

  // the answer for a format that leaves nothing out has no such list
  const csv = await post(`${at}/import`, { language: "vi", format: "csv", data: "key,text\nopen,Mở\n" });
  assert.ok(!("left_out" in csv));

  const later = await api(`${at}/import`, {
    method: "POST",
    token: state.token,
    body: { language: "vi", format: "xliff", data: '<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0"><file id="f"/></xliff>' },
  });
  assert.deepEqual([later.status, later.body.error.code], [400, "validation"]);
  assert.match(later.body.error.message, /XLIFF 2\.0, and only 1\.2 is read/);

  // both of two keys where one begins the other are in a nested file, and that file changes nothing
  await post(`${at}/import`, { language: "vi", format: "flat-json", data: { "open.all": "Mở hết" } });
  const nested = (await api(`${at}/export?language=vi&format=json`, { token: state.token })).body;
  assert.deepEqual(nested, { open: "Mở", "open.all": "Mở hết", shut: "Đóng lại" });
  const again = await post(`${at}/import`, { language: "vi", format: "json", data: nested });
  assert.deepEqual([again.created_keys, again.unchanged], [0, 3]);

  assert.equal((await api(at, { method: "DELETE", token: state.token })).status, 200);
});

test("translations batch: many languages and namespaces in one request", async () => {
  const created = await api("/v1/projects", { method: "POST", token: state.token, body: { name: "Batch", slug: "batch-demo", base_language: "en" } });
  assert.equal(created.status, 201);
  assert.equal((await api("/v1/projects/batch-demo/languages", { method: "POST", token: state.token, body: { tag: "vi" } })).status, 201);
  const items = [
    { key: "home.title", language: "en", text: "Find your bus" },
    { key: "home.title", language: "vi", text: "Tìm xe buýt" },
    { key: "home.go", language: "en", text: "Go" },
    { key: "e.404", namespace: "errors", language: "vi", text: "Không tìm thấy" },
    // the same key, namespace and language again: the last one wins
    { key: "home.go", language: "en", text: "Go!" },
  ];
  const batch = (body, token = state.token) => api("/v1/projects/batch-demo/translations/batch", { method: "PUT", token, body });

  const first = await batch({ items });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body, {
    results: [
      { language: "en", namespace: "default", total_entries: 2, created_keys: 2, inserted: 2, updated: 0, unchanged: 0 },
      { language: "vi", namespace: "default", total_entries: 1, created_keys: 0, inserted: 1, updated: 0, unchanged: 0 },
      { language: "vi", namespace: "errors", total_entries: 1, created_keys: 1, inserted: 1, updated: 0, unchanged: 0 },
    ],
    auto_mt: null,
    from_memory: 0,
  });
  const en = await api("/v1/projects/batch-demo/export?language=en&format=flat-json", { token: state.token, raw: true });
  assert.deepEqual(JSON.parse(en.text), { "home.go": "Go!", "home.title": "Find your bus" });

  // the same batch again changes nothing; a changed text is counted as updated and recorded
  const again = await batch({ items });
  assert.deepEqual(again.body.results.map((r) => [r.created_keys, r.inserted, r.updated, r.unchanged]), [
    [0, 0, 0, 2],
    [0, 0, 0, 1],
    [0, 0, 0, 1],
  ]);
  const edit = await batch({ items: [{ key: "home.title", language: "vi", text: "Tìm xe buýt nhanh" }] });
  assert.deepEqual(edit.body.results[0], { language: "vi", namespace: "default", total_entries: 1, created_keys: 0, inserted: 0, updated: 1, unchanged: 0 });
  const history = await api("/v1/projects/batch-demo/translations/history?key=home.title&language=vi", { token: state.token });
  assert.deepEqual(history.body.data.map((h) => h.new_text), ["Tìm xe buýt nhanh", "Tìm xe buýt"]);

  // a key that may only read cannot write
  const reader = await api("/v1/projects/batch-demo/api-keys", { method: "POST", token: state.token, body: { name: "reader", scopes: "read" } });
  const denied = await batch({ items }, reader.body.key);
  assert.equal(denied.status, 403);
});

test("translations batch: one bad item, an unknown language or too much work rejects the whole request", async () => {
  const batch = (items) => api("/v1/projects/batch-demo/translations/batch", { method: "PUT", token: state.token, body: { items } });
  const keyNames = async () => (await api("/v1/projects/batch-demo/keys?limit=200", { token: state.token })).body.data.map((k) => k.key);
  const before = await keyNames();

  const badIcu = await batch([
    { key: "batch.fine", language: "en", text: "Fine" },
    { key: "batch.broken", language: "en", text: "{count, plural, one {# stop}}" },
  ]);
  assert.equal(badIcu.status, 400);
  assert.match(badIcu.body.error.message, /^items\[1\]: /);
  assert.equal(badIcu.body.error.details.index, 1);
  const noText = await batch([{ key: "batch.fine", language: "en" }]);
  assert.equal(noText.status, 400);
  assert.equal(noText.body.error.message, "items[0]: Missing or invalid field: text");
  assert.deepEqual(noText.body.error.details, { field: "text", index: 0 });
  const unknown = await batch([
    { key: "batch.fine", language: "en", text: "Fine" },
    { key: "batch.fine", language: "fr", text: "Bien" },
  ]);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.message, "Language 'fr' not found");
  assert.deepEqual(await keyNames(), before, "a rejected batch writes nothing");

  for (const [items, message] of [
    [[], /items must be a non-empty array/],
    [Array.from({ length: 501 }, (_, i) => ({ key: `k${i}`, language: "en", text: "x" })), /max 500/],
    [Array.from({ length: 11 }, (_, i) => ({ key: "k", namespace: `ns${i}`, language: "en", text: "x" })), /max 10\)/],
  ]) {
    const res = await batch(items);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.error.message, message);
  }
});

test("translations batch: language tags match ignoring case, and one spelling names one cell", async () => {
  assert.equal((await api("/v1/projects/batch-demo/languages", { method: "POST", token: state.token, body: { tag: "pt-BR" } })).status, 201);
  const batch = (items) => api("/v1/projects/batch-demo/translations/batch", { method: "PUT", token: state.token, body: { items } });
  const res = await batch([
    { key: "case.title", language: "EN", text: "Title" },
    { key: "case.title", language: "pt-br", text: "Título" },
    // the same cell spelled differently: the last item wins
    { key: "case.title", language: "PT-BR", text: "Título novo" },
  ]);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  // results carry the project's spelling of each tag
  assert.deepEqual(res.body.results, [
    { language: "en", namespace: "default", total_entries: 1, created_keys: 1, inserted: 1, updated: 0, unchanged: 0 },
    { language: "pt-BR", namespace: "default", total_entries: 1, created_keys: 0, inserted: 1, updated: 0, unchanged: 0 },
  ]);
  const pt = await api("/v1/projects/batch-demo/export?language=pt-BR&format=flat-json", { token: state.token, raw: true });
  assert.equal(JSON.parse(pt.text)["case.title"], "Título novo");
  // an unknown language is still reported as the request spelled it
  const unknown = await batch([{ key: "case.title", language: "pt-PT", text: "Título" }]);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.message, "Language 'pt-PT' not found");
});

test("translations batch reports auto-MT only when it applies", async () => {
  const batch = (items, token = state.token) => api("/v1/projects/batch-demo/translations/batch", { method: "PUT", token, body: { items } });
  assert.equal((await api("/v1/projects/batch-demo", { method: "PATCH", token: state.token, body: { auto_mt: true } })).status, 200);
  try {
    // only target-language texts changed: nothing to machine translate, and no model call
    const targetOnly = await batch([{ key: "home.go", language: "vi", text: "Đi" }]);
    assert.equal(targetOnly.status, 200, JSON.stringify(targetOnly.body));
    assert.deepEqual(targetOnly.body.auto_mt, { queued_keys: 0, skipped_keys: 0 });
    // a key without the translate scope does not start machine translation
    const writer = await api("/v1/projects/batch-demo/api-keys", { method: "POST", token: state.token, body: { name: "writer", scopes: "read,write" } });
    const byKey = await batch([{ key: "home.go", language: "en", text: "Go now" }], writer.body.key);
    assert.equal(byKey.status, 200, JSON.stringify(byKey.body));
    assert.equal(byKey.body.auto_mt, null);
  } finally {
    await api("/v1/projects/batch-demo", { method: "PATCH", token: state.token, body: { auto_mt: false } });
  }
  assert.equal((await api("/v1/projects/batch-demo", { method: "DELETE", token: state.token })).status, 200);
});
