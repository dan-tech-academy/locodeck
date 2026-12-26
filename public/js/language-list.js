// The languages to read locodeck in, as a dropdown: at the foot of the public pages and of those in front of
// the app, and out of the account menu inside it.
import { keepLanguage, language, readerLanguage, speaks, t } from "./i18n.js";
import { LANGUAGES } from "./languages.js";
import { html, on } from "./ui/dom.js";
import { icon } from "./ui/icons.js";
import { langShape } from "./ui/look.js";
import { openMenu } from "./ui/menu.js";

// more languages than this can be searched
const AT_A_GLANCE = 8;

/** Opens the list at `trigger`. `onPick` gets the tag of another language than the one that is there already. */
export function openLanguages(trigger, { align = "start", onPick }) {
  const all = Object.entries(LANGUAGES);
  const english = new Intl.DisplayNames(["en"], { type: "language" });
  openMenu(trigger, {
    align,
    label: t("language.pick"),
    search: all.length > AT_A_GLANCE,
    items: all.map(([tag, name]) => ({
      label: name,
      keywords: `${english.of(tag)} ${tag}`,
      lead: langShape(tag),
      current: tag === language(),
      // one that was chosen before can still be on its way
      onSelect: () => (tag !== language() || tag !== readerLanguage()) && onPick(tag),
    })),
  });
}

/**
 * In the foot of a public page (site.js) the languages are links to the same page in each. This opens them as
 * a list that can be searched, keeps what is picked for the app too, and goes there, to the same place.
 */
export function installPageLanguages() {
  on(document, "click", ".tongues > summary", (e, summary) => {
    // the links open by themselves
    if (!speaks()) return;
    e.preventDefault();
    openLanguages(summary, {
      align: "end",
      onPick: (tag) => {
        keepLanguage(tag);
        const link = [...summary.parentElement.querySelectorAll("a")].find((a) => a.hreflang === tag);
        location.assign(link.href + (location.hash.startsWith("#/") ? "" : location.hash));
      },
    });
  });
}

/** The foot of a page in front of the app, with the language it is in. */
export const languageFoot = () => html`<footer class="foot foot--bare"><button type="button" class="btn btn--text btn--sm" data-languages aria-haspopup="menu" aria-expanded="false" aria-label="${t("language.pickNow", { language: LANGUAGES[language()] })}">${icon("globe")}<span>${LANGUAGES[language()]}</span>${icon("chevron-down")}</button></footer>`;
