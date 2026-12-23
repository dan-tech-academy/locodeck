// Tells Bing and the other search engines of IndexNow (https://www.indexnow.org) which pages to read
// again: every address in the sitemap, or only the paths named. Run it after a deploy that changed pages.
// The key is no secret: it is a file in public/, which shows that whoever sends this runs the site.
//
//   node scripts/indexnow.mjs https://locodeck.dantech.app [/docs/cli /blog]
import { readdirSync } from "node:fs";

const [site, ...paths] = process.argv.slice(2);
if (!site) {
  console.error("usage: node scripts/indexnow.mjs <address of the site> [path...]");
  process.exit(2);
}
const { origin, host } = new URL(site);
const key = readdirSync(new URL("../public/", import.meta.url)).map((name) => /^([0-9a-f]{32})\.txt$/.exec(name)?.[1]).find(Boolean);
const keyLocation = `${origin}/${key}.txt`;

async function read(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answers ${res.status}`);
  return res.text();
}
if ((await read(keyLocation)).trim() !== key) throw new Error(`${keyLocation} does not hold the key`);
const urlList = paths.length ? paths.map((path) => new URL(path, origin).href) : [...(await read(`${origin}/sitemap.xml`)).matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);

const res = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify({ host, key, keyLocation, urlList }),
});
// 200: taken, 202: taken, and the key is checked later
console.log(`${urlList.length} addresses, answer ${res.status} ${await res.text()}`);
if (!res.ok) process.exit(1);
