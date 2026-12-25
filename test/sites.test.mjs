// Editing on the page: the sites of a project, and what the window hears that a site opens.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE, call, join, newProject, signUp } from "./strings-api.mjs";

const owner = await signUp("sites");
const problem = ({ status, body }) => [status, body.error?.code];
const SITE = "https://shop.example";
const ask = (who, address, more = {}) => call(who?.token, "POST", "/v1/edit", { address, origin: SITE, languages: ["vi", "en"], strings: [{ key: "pay" }], ...more });

test("a project has a list of its sites", async () => {
  const p = await newProject(owner, "sites-list");
  assert.deepEqual((await p.ok("GET", "/sites")).data, []);
  assert.equal((await p.ok("POST", "/sites", { origin: "https://Shop.example/cart?x=1" })).origin, SITE);
  await p.ok("POST", "/sites", { origin: SITE });
  await p.ok("POST", "/sites", { origin: "http://localhost:3000" });
  assert.deepEqual((await p.ok("GET", "/sites")).data.map((it) => it.origin), ["http://localhost:3000", SITE]);
  for (const origin of ["http://shop.example", "shop.example", "null", "", "file:///x", "javascript:alert(1)", "https://", 7]) {
    assert.deepEqual(problem(await p.api("POST", "/sites", { origin })), [400, "validation"], String(origin));
  }
  const editor = await join(owner, p, "sites-editor", "edit");
  assert.equal((await p.ok("GET", "/sites", undefined, editor.token)).data.length, 2);
  // a key in a public page does not tell its visitors where the project is tried out
  assert.deepEqual(problem(await p.api("GET", "/sites", undefined, await p.key("read"))), [403, "forbidden"]);
  assert.equal((await p.ok("GET", "/sites", undefined, await p.key("read,write"))).data.length, 2);
  assert.deepEqual(problem(await p.api("POST", "/sites", { origin: "https://b.example" }, editor.token)), [403, "forbidden"]);
  assert.deepEqual(problem(await p.api("DELETE", `/sites?origin=${encodeURIComponent(SITE)}`, undefined, editor.token)), [403, "forbidden"]);
  assert.deepEqual(await p.ok("DELETE", `/sites?origin=${encodeURIComponent(SITE)}`), { ok: true });
  assert.deepEqual(problem(await p.api("DELETE", `/sites?origin=${encodeURIComponent(SITE)}`)), [404, "not_found"]);
  for (let i = 1; i < 20; i++) await p.ok("POST", "/sites", { origin: `https://s${i}.example` });
  assert.deepEqual(problem(await p.api("POST", "/sites", { origin: SITE })), [409, "limit_reached"]);
  // one that is on the list already is no new one
  await p.ok("POST", "/sites", { origin: "https://s1.example" });
});

test("the window hears about the strings of the press, and what the person may do", async () => {
  const p = await newProject(owner, "sites-window", ["vi", "de"]);
  await p.write({ "default/pay": { en: "Pay", vi: "Trả tiền" }, "checkout/pay": { en: "Pay now" } });
  await p.ok("PATCH", "/keys/pay", { description: "A button", max_length: 20 });
  const delivery = await p.ok("POST", "/deliveries", { namespaces: ["default"], state: "reviewed", languages: ["vi"] });
  const strings = [{ namespace: "checkout", key: "pay" }, { key: "gone" }, { key: "pay" }];

  const { status, body } = await ask(owner, `${delivery.url}/`, { strings });
  assert.equal(status, 200, JSON.stringify(body));
  const right = { may_write: true, may_review: true };
  assert.deepEqual(body, {
    project: { slug: p.slug, name: p.slug },
    site: { origin: SITE, listed: false },
    may_manage: true,
    delivery: { id: delivery.id, name: "Website", states: ["reviewed"], automatic: true, held: false },
    strings: [
      {
        namespace: "checkout", key: "pay", description: "", max_length: null,
        texts: [
          { language: "vi", is_base: false, text: "", state: "untranslated", ...right, delivered: false },
          { language: "en", is_base: true, text: "Pay now", state: "translated", ...right, delivered: false },
        ],
      },
      {
        namespace: "default", key: "pay", description: "A button", max_length: 20,
        texts: [
          { language: "vi", is_base: false, text: "Trả tiền", state: "translated", ...right, delivered: true },
          { language: "en", is_base: true, text: "Pay", state: "translated", ...right, delivered: false },
        ],
      },
    ],
  });
  await p.ok("POST", "/sites", { origin: SITE });
  assert.equal((await ask(owner, delivery.url)).body.site.listed, true);

  const translator = await join(owner, p, "sites-translator", "translate", ["vi"]);
  const seen = (await ask(translator, delivery.url, { languages: ["de", "VI"] })).body;
  assert.equal(seen.may_manage, false);
  assert.deepEqual(seen.strings[0].texts.map((it) => [it.language, it.may_write, it.may_review]), [["de", false, false], ["vi", true, false], ["en", false, false]]);
});

test("somebody without the project cannot tell its address from one that is none", async () => {
  const p = await newProject(owner, "sites-strangers");
  await p.write({ "default/pay": { en: "Pay" } });
  const { id, url } = await p.ok("POST", "/deliveries", {});
  const stranger = await signUp("sites-stranger");
  const none = await ask(stranger, `${BASE}/p/${"x".repeat(22)}`);
  assert.deepEqual(problem(none), [404, "not_found"]);
  assert.deepEqual(await ask(stranger, url), none);
  assert.deepEqual(await ask(owner, `${BASE}/projects/${p.slug}`), none);
  assert.deepEqual(problem(await ask(null, url)), [401, "unauthorized"]);
  assert.deepEqual(problem(await ask({ token: await p.key("write") }, url)), [401, "unauthorized"]);
  for (const more of [{ origin: "null" }, { strings: [] }, { strings: Array(21).fill({ key: "pay" }) }, { languages: [] }, { languages: "vi" }, { languages: Array(11).fill("vi") }]) {
    assert.deepEqual(problem(await ask(owner, url, more)), [400, "validation"], JSON.stringify(more));
  }
  // an address that was replaced is none any more
  await p.ok("PATCH", `/deliveries/${id}`, { new_address: true });
  assert.deepEqual(problem(await ask(owner, url)), [404, "not_found"]);
});
