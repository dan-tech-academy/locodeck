// The strings of a project as an app has them: files of JSON, one for each language and namespace, as
// `locodeck pull` writes them and as the project's address serves them.

// Nested by the dots of the keys, or flat with the dots in them.
export type Strings = { readonly [key: string]: string | Strings };
// By language (vi), and by namespace and language where it is not the default one (checkout/vi)
export type Files = { readonly [file: string]: Strings };

export const DEFAULT = "default";

export const fileOf = (namespace: string, language: string) => (namespace === DEFAULT ? language : `${namespace}/${language}`);

// The addresses of a file, the likely one first. The default namespace gets a folder of its own once a
// project has others, and an app that was built before that still has to find it.
export function addressesOf(from: string, file: string): string[] {
  // A language can come from the address of a page, so it must not lead out of the folder.
  if (/(^|\/)\.*(\/|$)/.test(file)) return [];
  const paths = file.includes("/") ? [file] : [file, `${DEFAULT}/${file}`];
  return paths.map((path) => `${from.replace(/\/+$/, "")}/${path.split("/").map(encodeURIComponent).join("/")}.json`);
}

// Longer than any tag in use
const MOST_LETTERS = 35;
const MOST_PARTS = 5;

// The languages a text is looked for in: vi-VN, then vi, then those to fall back to.
export function chainOf(language: string, fallback: string | readonly string[] = []): string[] {
  const all = [language, ...(typeof fallback === "string" ? [fallback] : fallback)].flatMap((tag) => {
    const parts = tag.split("-");
    // Each part is a file to ask for, and whoever opens a page can write any number of them into its address.
    if (tag.length > MOST_LETTERS || parts.length > MOST_PARTS) return [];
    return parts.map((_, i) => parts.slice(0, parts.length - i).join("-"));
  });
  return [...new Set(all)];
}

const flattened = new WeakMap<object, Map<string, string>>();

// Every text by its key, with dots. An empty text is none: the next language has it, or nobody.
export function flat(strings: Strings): Map<string, string> {
  let out = flattened.get(strings);
  if (!out) {
    flattened.set(strings, (out = new Map()));
    const add = (group: Strings, before: string) => {
      for (const [name, value] of Object.entries(group)) {
        if (typeof value === "string") value && out!.set(before + name, value);
        else if (value && typeof value === "object") add(value, `${before}${name}.`);
      }
    };
    add(strings, "");
  }
  return out;
}

export const sameTexts = (a: Map<string, string> | undefined, b: Map<string, string> | undefined) =>
  a === b || (!!a && a.size === b?.size && [...a].every(([key, text]) => b.get(key) === text));

// The strings in an answer. Anything but an object, such as the page that a server sends for every
// address it does not know, is an error.
export function parseStrings(raw: string): Strings {
  const strings: unknown = JSON.parse(raw);
  if (!strings || typeof strings !== "object" || Array.isArray(strings)) throw new Error("no strings in it");
  return strings as Strings;
}
