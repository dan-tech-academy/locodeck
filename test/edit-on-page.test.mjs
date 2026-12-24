// A production build of an app with @locodeck/react, the address its strings come from and the window that
// opens on a press, all three as they are: nothing of the server and nothing of the package is played here.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { BASE } from "./strings-api.mjs";
import { newWorld, open, SKIP, until } from "./browser-dashboard.mjs";

const PACKAGE = new URL("../packages/react/", import.meta.url);
const inPackage = createRequire(new URL("package.json", PACKAGE));
const has = (name) => {
  try {
    return Boolean(inPackage.resolve(name));
  } catch {
    return false;
  }
};
const NOT_HERE = SKIP || (!["react", "esbuild"].every(has) && "needs the packages of packages/react (npm ci --prefix packages/react)");
const APP = `
  import { createRoot } from "react-dom/client";
  import { Locodeck, useLanguage, useT } from "./src/index.ts";
  function Page() {
    const t = useT();
    const checkout = useT("checkout");
    const { language, setLanguage } = useLanguage();
    return <main><h1>{t("title")}</h1><button id="pay" onClick={() => (window.paid = true)}>{t("pay", { amount: 12 })}</button>
      <p id="files">{t("files", { n: 3 })}</p><p id="total">{checkout("total")}</p><button id="to" onClick={() => setLanguage(language === "vi" ? "en" : "vi")}>{language}</button></main>;
  }
  createRoot(document.getElementById("root")).render(<Locodeck from={window.from} language="vi" fallback="en" editing={window.instance}><Page /></Locodeck>);
`;
let server;
let site;
before(async () => {
  if (NOT_HERE) return;
  const { build } = inPackage("esbuild");
  const { outputFiles } = await build({
    stdin: { contents: APP, resolveDir: PACKAGE.pathname, loader: "jsx" },
    bundle: true,
    splitting: true,
    minify: true,
    format: "esm",
    outdir: "/out",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    write: false,
  });
  const files = new Map(outputFiles.map(({ path, text }) => [path.replace("/out", ""), text]));
  // a real server, since a browser lets no page without one ask an address of this machine
  server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://x");
    const script = files.get(pathname);
    response.writeHead(200, { "content-type": script ? "text/javascript" : "text/html" }).end(
      script ??
        `<!doctype html><html lang="vi"><meta charset="utf-8"><title>Shop</title><style>main > * { display: block; margin: 24px }</style><div id="root"></div>
        <script>from = ${JSON.stringify(searchParams.get("from"))}; instance = ${JSON.stringify(BASE)}</script><script type="module" src="/stdin.js"></script></html>`,
    );
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  site = `http://localhost:${server.address().port}`;
});
after(() => server?.close());

// The page of the site for somebody who is signed in at locodeck in the same browser, or not
async function visit(user, w, delivery) {
  const dashboard = await open(user, w.slug, "#/device");
  const context = dashboard.page.context();
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${site}/?from=${encodeURIComponent(delivery.url)}`);
  const press = async (selector) => {
    const opened = context.waitForEvent("page");
    await page.keyboard.down("Alt");
    // the code that marks a text comes with the first move
    for (let i = 0; i < 100 && !(await page.evaluate(() => document.querySelector("locodeck-marks")?.shadowRoot.firstChild.firstChild.textContent)); i++) {
      await page.hover(selector, { position: { x: 12 + (i % 2), y: 8 }, force: true });
      await page.waitForTimeout(30);
    }
    await page.click(selector, { position: { x: 12, y: 8 }, force: true });
    await page.keyboard.up("Alt");
    const win = await opened;
    win.setDefaultTimeout(10_000);
    return win;
  };
  return {
    page,
    press,
    says: (selector, text) => page.waitForFunction(([at, wanted]) => document.querySelector(at)?.textContent === wanted, [selector, text]),
    async close() {
      await dashboard.close();
      assert.deepEqual(errors, []);
    },
  };
}

test("a text is changed on the page of a finished app, and the next visitor gets it from the address", { skip: NOT_HERE }, async () => {
  const w = await newWorld(
    {
      title: { en: "Find your bus", vi: "Tìm xe của bạn" },
      pay: { en: "Pay {amount, number, ::currency/EUR}", vi: "Trả {amount, number, ::currency/EUR}" },
      files: { en: "{n, plural, one {# file} other {# files}}", vi: "{n, plural, other {# tệp}}" },
      "checkout/total": { en: "Total" },
    },
    { name: "page" },
  );
  const delivery = await w.project.ok("POST", "/deliveries", {});
  const it = await visit(w.owner, w, delivery);
  await it.says("h1", "Tìm xe của bạn");
  await it.says("#total", "Total");

  const win = await it.press("#pay");
  assert.equal(await it.page.evaluate(() => window.paid), undefined, "the page sees nothing of the press");
  await win.getByRole("button", { name: "Yes, edit" }).waitFor();
  await win.waitForTimeout(550);
  await win.getByRole("button", { name: "Yes, edit" }).click();
  const area = win.locator("textarea");
  await area.waitFor();
  assert.equal(await area.inputValue(), "Trả {amount, number, ::currency/EUR}");
  await area.fill("Thanh toán {amount, number, ::currency/EUR}");
  await win.getByRole("button", { name: "Save" }).click();
  await it.page.waitForFunction(() => /^Thanh toán 12,00\s€$/.test(document.querySelector("#pay").textContent));

  // another press goes to the same window, which knows the site by now
  await it.page.bringToFront();
  await it.page.keyboard.down("Alt");
  await it.page.hover("#total", { position: { x: 12, y: 8 }, force: true });
  await it.page.waitForTimeout(100);
  await it.page.click("#total", { position: { x: 13, y: 8 }, force: true });
  await it.page.keyboard.up("Alt");
  await win.locator(".win__source").getByText("checkout · total").waitFor();
  assert.equal(await area.inputValue(), "", "there is no Vietnamese one yet");
  await win.waitForTimeout(550);
  await area.fill("Tổng cộng");
  await win.getByRole("button", { name: "Save" }).click();
  await it.says("#total", "Tổng cộng");

  // whoever comes next has them from the address, without anything of this browser
  const stored = await until(
    async () => [await (await fetch(`${delivery.url}/vi.json?${Math.random()}`)).json(), await (await fetch(`${delivery.url}/checkout/vi.json?${Math.random()}`)).json().catch(() => ({}))],
    ([texts, checkout]) => /^Thanh/.test(texts.pay) && checkout.total,
    150,
  );
  assert.equal(stored[0].pay, "Thanh toán {amount, number, ::currency/EUR}");
  assert.deepEqual(stored[1], { total: "Tổng cộng" });
  await it.close();
});

test("a visitor without an account can press, and learns only that locodeck wants a sign-in", { skip: NOT_HERE }, async () => {
  const w = await newWorld({ title: { en: "Find your bus", vi: "Tìm xe của bạn" }, pay: { en: "Pay" }, files: { en: "Files" }, "checkout/total": { en: "Total" } }, { name: "visitor" });
  const delivery = await w.project.ok("POST", "/deliveries", {});
  const it = await visit({ token: "" }, w, delivery);
  await it.says("h1", "Tìm xe của bạn");
  const win = await it.press("h1");
  await win.getByText("Log in to edit").waitFor();
  assert.doesNotMatch(await win.locator("body").innerText(), new RegExp(`Tìm xe|${w.slug}`));
  await it.close();
});
