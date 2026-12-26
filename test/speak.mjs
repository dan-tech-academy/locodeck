// English for the tests that call modules of the dashboard in Node: those ask for their texts, and in a
// browser app.js has set the language by then. Import this before them.
import { readFileSync, readdirSync } from "node:fs";
import { useTexts } from "../public/js/i18n.js";

const LOCALES = new URL("../public/locales/", import.meta.url);

export const NAMESPACES = readdirSync(LOCALES);
export const textsOf = (namespace, language) => JSON.parse(readFileSync(new URL(`${namespace}/${language}.json`, LOCALES), "utf8"));
/** The texts of all namespaces of a language, on top of the English ones. */
export const allTexts = (language) => Object.assign({}, ...NAMESPACES.map((name) => textsOf(name, "en")), ...NAMESPACES.map((name) => textsOf(name, language)));

useTexts("en", allTexts("en"));
