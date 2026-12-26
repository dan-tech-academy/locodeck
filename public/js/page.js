// What moves on a page that is only read (worker/pages/templates.ts): its copy buttons and hints, and the
// list of languages.
import { readTexts, startLanguage, t } from "./i18n.js";
import { installPageLanguages } from "./language-list.js";
import { announce, copyText, installGlobalUi } from "./ui/widgets.js";

installGlobalUi();
installPageLanguages();

// The page is read and its buttons work without these, also where they do not come.
const { lang } = document.documentElement;
const speaks = readTexts(lang, ["common"]).then(
  (texts) => (startLanguage(lang, texts), true),
  (err) => console.warn(err),
);

// The code beside the button is what it copies, so the page does not carry it twice.
for (const b of document.querySelectorAll("[data-copy-code]")) b.dataset.copy = b.parentElement.querySelector("code").textContent;

// The page as Markdown, to hand to an assistant. Safari lets a click write to the clipboard only when
// the write starts at once, so the text is given to it as a promise.
for (const b of document.querySelectorAll("[data-copy-page]")) {
  b.addEventListener("click", async () => {
    const text = fetch(b.dataset.copyPage).then((res) => (res.ok ? res.text() : Promise.reject(new Error(String(res.status)))));
    const word = b.querySelector("span");
    const idle = word.textContent;
    let ok = false;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
      ok = true;
    } catch {
      ok = await text.then(copyText, () => false);
    }
    if (!(await speaks)) return;
    word.textContent = t(ok ? "copy.done" : "copy.failed");
    announce(t(ok ? "copy.said" : "copy.openMarkdown"));
    setTimeout(() => (word.textContent = idle), 1600);
  });
}
