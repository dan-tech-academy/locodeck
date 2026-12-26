// The languages locodeck speaks, each by its own name, English first. This is the one list of them: a new
// language is a line here and its texts in public/locales/<namespace>/<language>.json.
export const LANGUAGES = {
  en: "English",
  vi: "Tiếng Việt",
};

// What every text is written in first, and what shows where a language lacks one.
export const BASE = "en";

export const isLanguage = (tag) => Object.hasOwn(LANGUAGES, tag);

const RIGHT_TO_LEFT = /^(ar|ckb|dv|fa|he|ps|sd|ug|ur|yi)\b/;
export const directionOf = (tag) => (RIGHT_TO_LEFT.test(tag) ? "rtl" : "ltr");

/**
 * The first of `wanted` that locodeck speaks, or null. pt-BR takes pt where that is all there is, and pt
 * takes pt-BR.
 */
export function pickLanguage(wanted) {
  const known = Object.keys(LANGUAGES);
  for (const tag of wanted) {
    const asked = String(tag || "").toLowerCase();
    const [language] = asked.split("-");
    const found = known.find((own) => own.toLowerCase() === asked) ?? known.find((own) => own.toLowerCase() === language) ?? known.find((own) => own.toLowerCase().split("-")[0] === language);
    if (language && found) return found;
  }
  return null;
}

/**
 * The language of a public page by its address, and the address without it: /vi/docs/cli is /docs/cli in vi.
 * The addresses of English have none.
 */
export function placeOf(pathname) {
  const [, first, rest] = /^\/([^/]+)(\/.*)?$/.exec(pathname) ?? [];
  return first && first !== BASE && isLanguage(first) ? { language: first, path: rest || "/" } : { language: BASE, path: pathname };
}
/** The address of a public page in a language: /docs/cli is /vi/docs/cli in vi, and / is /vi. */
export const addressIn = (language, path) => (language === BASE ? path : path === "/" ? `/${language}` : `/${language}${path}`);

// The tags of an Accept-Language header, best first: "vi,en;q=0.8".
function askedFor(header) {
  const rated = String(header || "")
    .split(",")
    .map((part) => {
      const [tag, ...settings] = part.split(";").map((piece) => piece.trim());
      const q = settings.find((setting) => setting.startsWith("q="));
      return { tag, q: q ? Number(q.slice(2)) || 0 : 1 };
    });
  return rated.filter(({ tag, q }) => tag && tag !== "*" && q > 0).sort((a, b) => b.q - a.q).map(({ tag }) => tag);
}

/** The first language of an Accept-Language header that locodeck speaks, or null. */
export const pickFromHeader = (header) => pickLanguage(askedFor(header));

/** The one it asks for before all others, or null where locodeck does not speak that one. */
export const firstOfHeader = (header) => pickLanguage(askedFor(header).slice(0, 1));
