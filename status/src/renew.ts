// The script of the page. Every minute while the page is looked at, and when someone comes back to it,
// it puts the newest figures in place of the old ones. Reloading the whole page (a meta refresh) would
// interrupt a screen reader and take away the place someone reads at.
export const RENEW = `const EVERY = 60_000;
let last = Date.now();
async function renew() {
  if (document.hidden || Date.now() - last < EVERY - 1_000) return;
  last = Date.now();
  try {
    const page = new DOMParser().parseFromString(await (await fetch("/")).text(), "text/html");
    const now = page.querySelector("main");
    if (!now) throw new Error("another page");
    document.querySelector("main").replaceWith(now);
  } catch {
    // without an answer of this page the figures on the page would soon be untrue: let the browser say what is wrong
    location.reload();
  }
}
setInterval(renew, EVERY);
document.addEventListener("visibilitychange", renew);
`;
