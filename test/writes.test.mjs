// Writes of many translations at once (PUT /translations/batch and imports): a request writes all of
// its keys, translations and history or nothing, and a cell another request saves in between is
// updated rather than failing the request. Triggers added to the local test database stand in for
// a failure part way, a concurrent save and another request creating the same key, so this suite
// needs that database (npm test) and runs on its own, after the others.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const BASE = process.env.LOCODECK_TEST_BASE || "http://127.0.0.1:8788";
const STATE = process.env.LOCODECK_TEST_STATE;
const NEEDS_STATE = !STATE && "needs the local test database (run through npm test)";
const RUN = randomBytes(4).toString("hex");

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// Runs SQL on the test server's local database and returns the rows of every statement.
function d1(command) {
  const res = spawnSync(
    "npx",
    ["wrangler", "d1", "execute", "locodeck", "--local", "--persist-to", STATE, "--json", "--command", command],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return JSON.parse(res.stdout).flatMap((r) => r.results ?? []);
}

// a user and a project with English as the base language and the given other languages
async function project(name, languages = ["vi"]) {
  const signup = await api("/v1/auth/signup", {
    method: "POST",
    body: { email: `writes-${name}-${RUN}@example.com`, password: "password123", name },
  });
  assert.equal(signup.status, 201, JSON.stringify(signup.body));
  const token = signup.body.token;
  const slug = `writes-${name}-${RUN}`;
  assert.equal((await api("/v1/projects", { method: "POST", token, body: { name: slug, slug, base_language: "en" } })).status, 201);
  for (const tag of languages) {
    assert.equal((await api(`/v1/projects/${slug}/languages`, { method: "POST", token, body: { tag } })).status, 201);
  }
  const batch = (items) => api(`/v1/projects/${slug}/translations/batch`, { method: "PUT", token, body: { items } });
  const exported = async (language) =>
    (await api(`/v1/projects/${slug}/export?language=${language}&format=flat-json`, { token })).body;
  return { token, slug, batch, exported };
}

// keys, translations and history rows of a project
const stored = (slug) =>
  d1(
    `SELECT
       (SELECT COUNT(*) FROM keys k WHERE k.project_id = p.id) AS keys,
       (SELECT COUNT(*) FROM translations t JOIN keys k ON k.id = t.key_id WHERE k.project_id = p.id) AS translations,
       (SELECT COUNT(*) FROM translation_history h JOIN translations t ON t.id = h.translation_id
          JOIN keys k ON k.id = t.key_id WHERE k.project_id = p.id) AS history
     FROM projects p WHERE p.slug = '${slug}'`,
  )[0];

// a history row with this text fails, as any statement can fail part way through a write
const FAIL = `FAIL-${RUN}`;
function failingHistory() {
  d1(
    `CREATE TRIGGER fail_${RUN} BEFORE INSERT ON translation_history WHEN NEW.new_text = '${FAIL}'
     BEGIN SELECT RAISE(ABORT, 'forced failure'); END`,
  );
  return () => d1(`DROP TRIGGER IF EXISTS fail_${RUN}`);
}

test("a batch that fails part way writes nothing", { skip: NEEDS_STATE }, async () => {
  const p = await project("batch-fail");
  assert.equal((await p.batch([{ key: "seed", language: "en", text: "Old" }])).status, 200);
  const before = stored(p.slug);

  const drop = failingHistory();
  try {
    // a new key, a changed text and a new translation are written before the failing item
    const res = await p.batch([
      { key: "fresh", language: "en", text: "New key" },
      { key: "seed", language: "en", text: "Changed" },
      { key: "seed", language: "vi", text: FAIL },
    ]);
    assert.equal(res.status, 500, JSON.stringify(res.body));
  } finally {
    drop();
  }
  assert.deepEqual(stored(p.slug), before, "no key, translation or history row was left behind");
  assert.deepEqual(await p.exported("en"), { seed: "Old" });
  assert.deepEqual(await p.exported("vi"), {});
});

test("an import that fails part way writes nothing", { skip: NEEDS_STATE }, async () => {
  const p = await project("import-fail");
  assert.equal((await p.batch([{ key: "seed", language: "en", text: "Old" }])).status, 200);
  const before = stored(p.slug);

  const drop = failingHistory();
  try {
    const res = await api(`/v1/projects/${p.slug}/import`, {
      method: "POST",
      token: p.token,
      body: { language: "en", format: "flat-json", data: { fresh: "New key", seed: FAIL } },
    });
    assert.equal(res.status, 500, JSON.stringify(res.body));
  } finally {
    drop();
  }
  assert.deepEqual(stored(p.slug), before);
  assert.deepEqual(await p.exported("en"), { seed: "Old" });
});

test("a cell someone saves after the batch read it is updated, and its history keeps their text", { skip: NEEDS_STATE }, async () => {
  const p = await project("concurrent-save");
  assert.equal((await p.batch([{ key: "seed", language: "en", text: "Seed" }])).status, 200);

  // When the batch writes its first translation, a translator's save of the empty Vietnamese cell
  // lands: after the batch read the cell as missing, before it writes the cell.
  const row = `race-row-${RUN}`;
  d1(
    `CREATE TRIGGER race_${RUN} AFTER INSERT ON translations WHEN NEW.text = 'New-${RUN}'
     BEGIN
       INSERT INTO translations (id, key_id, language_id, text, state, mt)
       SELECT '${row}', k.id, l.id, 'Theirs', 'reviewed', 0
       FROM keys k JOIN languages l ON l.project_id = k.project_id
       WHERE k.project_id = (SELECT project_id FROM keys WHERE id = NEW.key_id)
         AND k.namespace = 'default' AND k.key = 'seed' AND l.tag = 'vi';
     END`,
  );
  let res;
  try {
    res = await p.batch([
      { key: "fresh", language: "en", text: `New-${RUN}` },
      { key: "seed", language: "vi", text: "Ours" },
    ]);
  } finally {
    d1(`DROP TRIGGER IF EXISTS race_${RUN}`);
  }
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.results, [
    { language: "en", namespace: "default", total_entries: 1, created_keys: 1, inserted: 1, updated: 0, unchanged: 0 },
    { language: "vi", namespace: "default", total_entries: 1, created_keys: 0, inserted: 0, updated: 1, unchanged: 0 },
  ]);
  // the translator's row now holds the batch's text, which needs review again
  assert.deepEqual(d1(`SELECT text, state FROM translations WHERE id = '${row}'`), [{ text: "Ours", state: "translated" }]);
  const history = await api(`/v1/projects/${p.slug}/translations/history?key=seed&language=vi`, { token: p.token });
  assert.deepEqual(
    history.body.data.map((h) => [h.old_text, h.new_text]),
    [["Theirs", "Ours"]],
  );
});

test("a new key that another request keeps creating first: 409, and nothing written", { skip: NEEDS_STATE }, async () => {
  const p = await project("key-race");
  assert.equal((await p.batch([{ key: "seed", language: "en", text: "Old" }])).status, 200);
  const before = stored(p.slug);

  // Each time the batch creates the key, the same key appears first, as if another request had
  // created it after the batch read the keys. The batch fails on the key's unique name, plans the
  // write again, and stops after three tries.
  const key = `dup-${RUN}`;
  d1(
    `CREATE TRIGGER dup_${RUN} BEFORE INSERT ON keys WHEN NEW.key = '${key}' AND NEW.id <> 'their-${RUN}'
     BEGIN
       INSERT INTO keys (id, project_id, namespace, key) VALUES ('their-${RUN}', NEW.project_id, NEW.namespace, NEW.key);
     END`,
  );
  let res;
  try {
    res = await p.batch([
      { key: "seed", language: "en", text: "Changed" },
      { key, language: "en", text: "New" },
    ]);
  } finally {
    d1(`DROP TRIGGER IF EXISTS dup_${RUN}`);
  }
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.error.code, "conflict");
  assert.deepEqual(stored(p.slug), before);
  assert.deepEqual(await p.exported("en"), { seed: "Old" });
});
