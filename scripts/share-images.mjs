// The images a chat app or a social network shows beside a link: public/og/<page>.png, 1200 by 630, one
// for every public page, with its heading and its shape in the color of its kind. Run it after a heading
// changed or a page was added; a test compares site/share-images.json with the pages and says so. It
// draws the logo as a picture too, public/icon-512.png.
//
//   npm install --no-save playwright && npx playwright install chromium
//   node scripts/share-images.mjs
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname } from "node:path";
import { html } from "../public/js/ui/dom.js";
import { logoMark } from "../public/js/ui/icons.js";
import { signOf } from "../public/js/site.js";
import { KINDS, library } from "../worker/pages/library.ts";

const ROOT = new URL("../", import.meta.url);
export const RECORD = new URL("site/share-images.json", ROOT);

const at = (shape, size, right, top, look = {}) => ({ shape, size, right, top, ...look });
// The pages of the app, which have no file in site/.
const APP = {
  "/home": {
    palette: "coral",
    label: "Open source translation for apps",
    heading: "Your app, in every language.",
    shapes: [
      at("cookie9", 340, 36, 40, { palette: "coral", mark: "Xin chào", hello: true }),
      at("sunny", 218, 262, 300, { palette: "amber", mark: "¡Hola!", hello: true }),
      at("flower", 290, -36, 346, { palette: "pink", mark: "こんにちは", hello: true }),
    ],
  },
  "/pricing": { palette: "mint", label: "Pricing", heading: "Free to start.", shapes: [at("cookie12", 430, 40, 100, { mark: "20K" })] },
  "/terms": { palette: "peri", label: "Terms", heading: "Fair terms.", shapes: [at("square", 380, 60, 125, { icon: "file-text" })] },
  "/privacy": { palette: "sky", label: "Privacy", heading: "Who sees what?", shapes: [at("clover", 430, 30, 100, { icon: "eye-off" })] },
};

const monthOf = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

// What stands on each image, by the address of the image without its ending.
export function cards() {
  const site = library((file) => readFileSync(new URL(`site/${file}`, ROOT), "utf8"));
  const written = site.pages.map((page) => {
    const { name, palette } = KINDS[page.kind];
    const { shape, icon, mark } = page.look;
    const shapes =
      page.kind === "compare"
        ? [at("gem", 310, 168, 60, { mark: "or" }), at("cookie6", 260, 4, 312, { mark: "?", strong: true })]
        : [at(shape, 430, -10, 100, { icon, mark })];
    // a comparison names its rival in the heading, and says when it was checked
    const about = page.kind === "compare" ? monthOf(page.meta.checked) : page.label;
    return [page.path, { palette, label: page.hub ? name : `${name}, ${about}`, heading: page.heading, shapes }];
  });
  return { ...APP, ...Object.fromEntries(written) };
}

const shapeOf = ({ shape, size, right, top, palette, strong, hello, ...sign }) =>
  html`<span class="shape s-${shape}${palette ? ` l-${palette}` : ""}${strong ? " is-strong" : ""}${hello ? " is-hello" : ""}" style="--size:${size}px;right:${right}px;top:${top}px">${signOf(sign)}</span>`;

const cardOf = ({ palette, label, heading, shapes }) => html`<!doctype html><html lang="en"><head><meta charset="utf-8">
  <link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/base.css"><link rel="stylesheet" href="/css/components.css">
  <style>
    body { margin: 0; }
    .og { position: relative; overflow: hidden; width: 1200px; height: 630px; background: var(--l-bg); color: var(--l-on); }
    .og > div { position: absolute; inset: 0; z-index: 1; display: flex; flex-direction: column; padding: 64px; }
    .og .logo { gap: 16px; font-size: 38px; }
    .og .logo svg { width: 64px; height: 64px; }
    .og b { max-width: 730px; margin-block: auto 28px; font-size: ${heading.length > 34 ? 76 : 92}px; font-weight: 800; line-height: 1; letter-spacing: -0.045em; text-wrap: balance; }
    .og p { font-size: 32px; font-weight: 640; }
    .og .shape { position: absolute; background: var(--l-wave); color: var(--l-on); font-size: calc(var(--size) * 0.26); }
    .og .is-strong { background: var(--l-strong); color: var(--l-on-strong); }
    .og .is-hello { font-size: calc(var(--size) * 0.17); }
    .og .is-hello > span { rotate: -8deg; }
  </style></head><body><div class="og l-${palette}"><div><span class="logo">${logoMark()}<span>locodeck</span></span><b>${heading}</b><p>${label}</p></div>${shapes.map(shapeOf)}</div></body></html>`;

const iconPage = () => html`<!doctype html><style>body { margin: 0; background: #fff; } svg { display: block; width: 384px; height: 384px; padding: 64px; }</style>${logoMark()}`;

const TYPES = { ".css": "text/css", ".woff2": "font/woff2" };

async function draw() {
  const all = cards();
  const pages = { "/icon": iconPage(), ...Object.fromEntries(Object.entries(all).map(([path, card]) => [path, cardOf(card)])) };
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://localhost");
    if (pages[pathname]) return res.writeHead(200, { "content-type": "text/html" }).end(String(pages[pathname]));
    const type = TYPES[extname(pathname)];
    if (!type) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": type }).end(readFileSync(new URL(`public${pathname}`, ROOT)));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();

  const shoot = async (path, file, size, check) => {
    const page = await browser.newPage({ viewport: size, colorScheme: "light" });
    await page.goto(base + path, { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    if (check) await check(page);
    const to = new URL(file, ROOT);
    mkdirSync(dirname(to.pathname), { recursive: true });
    writeFileSync(to, await page.screenshot({ type: "png" }));
    await page.close();
  };
  // the heading must stay off the shapes on its right and the logo above it
  const fits = async (page) => {
    const bad = await page.evaluate(() => {
      const heading = document.querySelector(".og b");
      const range = document.createRange();
      range.selectNodeContents(heading);
      const { right } = range.getBoundingClientRect();
      return right > 800 || heading.getBoundingClientRect().top < 140;
    });
    if (bad) throw new Error(`The heading of ${page.url()} does not fit its image`);
  };
  try {
    const paths = Object.keys(all);
    for (let i = 0; i < paths.length; i += 5) await Promise.all(paths.slice(i, i + 5).map((path) => shoot(path, `public/og${path}.png`, { width: 1200, height: 630 }, fits)));
    await shoot("/icon", "public/icon-512.png", { width: 512, height: 512 });
  } finally {
    await browser.close();
    server.close();
  }
  writeFileSync(RECORD, `${JSON.stringify(all, null, 1)}\n`);
  console.log(`${Object.keys(all).length} images in public/og/`);
}

if (process.argv[1] === new URL(import.meta.url).pathname) await draw();
